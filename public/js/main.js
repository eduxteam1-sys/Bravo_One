// BRAVO ONE — arranque, bucle principal y reglas de la partida.
import * as THREE from 'three';
import { Input, requestGamePointerLock } from './input.js';
import { World, buildArena } from './world.js';
import { BuildSystem } from './build.js';
import { Player } from './player.js';
import { Bot } from './bots.js';
import { Items } from './items.js';
import { Zone } from './zone.js';
import { FX } from './fx.js';
import { Hud } from './hud.js';
import { Sfx, matchTrack } from './audio.js';
import { Assets, MUSIC_TRACKS } from './assets.js';
import { makeIcons } from './icons.js';
import { biomeAt, coastRadius, urbanAt } from './terrain.js';
import { clamp, damp, PLAYERS, isShared, keep } from './util.js';
import { DROP } from './drop.js';
import { applyDamage } from './shield.js';
import { spawnNpcs, updateNpcs } from './npcs.js';
import { getDifficulty } from './difficulty.js';
import { soundLabel, SOUND_CHANNELS, SOUND_DEFAULTS, SOUND_LIMITS } from './sound-settings.js';
import { Weather } from './weather.js';
import { installHeightFog, makeSky, makeNightEnvironment } from './atmosphere.js';
import { MOOD, createMoodState, mixMood, visibilityRange, sightFactor } from './mood.js';
import { SkyFlash } from './skyflash.js';
import { getQuality } from './quality.js';
import { LightField } from './lights.js';
import { BlobShadows, SHADOW, shadowBasis, snapShadowCenter } from './shadows.js';
import { RainFX } from './rainfx.js';
import { FinishShader } from './finish.js';
import { WET, NEON } from './materials.js';
import { newStats, recordDamage, recordKill, recordDeath, summarize } from './stats.js';
import {
  normalizeSettings, normalizeRecords, updateRecords, pixelRatioFor, sliderLabel, isMobileLike,
  SETTINGS_KEY, RECORDS_KEY, SETTINGS_DEFAULTS, SLIDERS, TOGGLES, CROSS_COLORS, CROSS_LABELS, VERSION_LABEL,
  HUD_LAYOUT_DEFAULTS, cloneHudLayout,
} from './settings.js';
import { feedLine, milestone, nextStreak, pauseStatus, countUp, clock } from './hudlogic.js';
import { baseFov } from './camera-math.js';
import { warmOfflineCache, clearOfflineCache, hasOfflineCache, isCacheSupported, createPWAInstaller } from './offline.js';

// La niebla con altura sustituye a la de Three: antes de que se compile nada.
installHeightFog();

const $ = (id) => document.getElementById(id);
const canvas = $('game');
const params = new URLSearchParams(location.search);
const NO_LOCK = params.has('nolock'); // para pruebas automáticas sin captura de puntero
const NO_DROP = params.has('nodrop'); // todos empiezan ya en el suelo, sin lanzamiento

// Ajustes, recordados entre sesiones. Lo guardado puede venir de una versión
// antigua o de una escritura a medias: `normalizeSettings` (js/settings.js) lo
// valida campo a campo y rellena lo que falte.
//   quality: baja | equilibrio | alta (js/quality.js)   flashes: relámpagos que iluminan la escena
//   screenFx: lluvia en la lente, interferencias y sacudida de color   scale: % de resolución
//   fov, sens, adsSens, invertY: cámara y ratón   hudScale, cross, showFps, touchHud: interfaz
function readStored(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } // sin almacenamiento o dato roto
}
function writeStored(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sin almacenamiento */ }
}
const settings = normalizeSettings(readStored(SETTINGS_KEY));
// Cinemática (?cine): tamaño de lienzo fijo y fotogramas a paso constante; ver js/cinematic.js.
const CINE = params.has('cine');
let cineSize = null;
if (CINE) settings.quality = params.get('q') || 'alta';
const viewW = () => (cineSize ? cineSize.w : innerWidth), viewH = () => (cineSize ? cineSize.h : innerHeight);
const pxRatio = (tier) => (cineSize ? 1 : pixelRatioFor(devicePixelRatio, tier, settings.scale));
let records = normalizeRecords(readStored(RECORDS_KEY));
function saveSettings() { writeStored(SETTINGS_KEY, settings); }

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(pxRatio(getQuality(settings.quality).pixelRatio));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = MOOD.exposure;

const input = new Input();
input.freeLook = NO_LOCK;
const hud = new Hud();
const sfx = new Sfx();
sfx.setMix(settings.sound);
for (const [name, file] of Object.entries(MUSIC_TRACKS)) sfx.setMusic(name, `assets/audio/${file}.mp3`);
const assets = new Assets();
assets.textureSize = getQuality(settings.quality).texture; // se fija al cargar la página
const MOON_DIR = new THREE.Vector3(...MOOD.moonDir).normalize();
const MOON_BASIS = shadowBasis(MOOD.moonDir);
const _viewProj = new THREE.Matrix4(), _look = new THREE.Vector3(), _snap = [0, 0, 0];
const sRGB = THREE.SRGBColorSpace;
const paint = (color, rgb) => color.setRGB(rgb[0], rgb[1], rgb[2], sRGB);

// Entorno de neones para los reflejos del suelo mojado: se genera una vez y
// sirve para todas las partidas (no es de ningún material: nadie lo libera).
let nightEnvironment = null;
try { nightEnvironment = keep(makeNightEnvironment(renderer)); } catch (error) { console.warn('Sin entorno de reflejos:', error); }

// Posprocesado: la escena se dibuja en alto rango, un pase de resplandor hace
// brillar neones, trazadoras, chispas y la tormenta, y un pase final da el
// acabado (grano, viñeta, color, gotas en la lente). Si los módulos no cargan,
// se dibuja directamente y una viñeta de CSS hace de sustituto.
let post = null, postLib = null;
function buildPost(quality) {
  if (!postLib) return;
  if (post) { post.composer.dispose(); post.bloom.dispose(); post.finish.dispose(); post.output.dispose(); post = null; }
  const { EffectComposer, RenderPass, UnrealBloomPass, OutputPass, ShaderPass } = postLib;
  const target = new THREE.WebGLRenderTarget(viewW(), viewH(), { type: THREE.HalfFloatType, samples: quality.msaa });
  const composer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera());
  const bloom = new UnrealBloomPass(new THREE.Vector2(viewW(), viewH()), MOOD.bloom.strength, MOOD.bloom.radius, MOOD.bloom.threshold);
  const output = new OutputPass(), finish = new ShaderPass(FinishShader);
  finish.enabled = quality.finish;
  composer.addPass(renderPass);
  composer.addPass(bloom);
  composer.addPass(output);
  composer.addPass(finish);
  post = { composer, renderPass, bloom, output, finish, quality };
  window.__post = post;
  sizePost();
}
function sizePost() {
  if (!post) return;
  const ratio = renderer.getPixelRatio(), scale = post.quality.bloom;
  post.composer.setPixelRatio(ratio);
  post.composer.setSize(viewW(), viewH());
  // El resplandor a media resolución cuesta la cuarta parte y apenas se nota en halos anchos.
  if (scale !== 1) post.bloom.setSize(viewW() * ratio * scale, viewH() * ratio * scale);
}
Promise.all([
  import('../vendor/addons/postprocessing/EffectComposer.js'),
  import('../vendor/addons/postprocessing/RenderPass.js'),
  import('../vendor/addons/postprocessing/UnrealBloomPass.js'),
  import('../vendor/addons/postprocessing/OutputPass.js'),
  import('../vendor/addons/postprocessing/ShaderPass.js'),
]).then(([{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }, { ShaderPass }]) => {
  postLib = { EffectComposer, RenderPass, UnrealBloomPass, OutputPass, ShaderPass };
  buildPost(game ? game.quality : getQuality(settings.quality));
}).catch((error) => console.warn('Posprocesado no disponible:', error));

// El nivel de calidad se fija al empezar la partida: densidad de píxel y cadena de posprocesado.
function applyQuality(quality) {
  renderer.setPixelRatio(cineSize ? 1 : pixelRatioFor(devicePixelRatio, quality.pixelRatio, settings.scale));
  renderer.setSize(viewW(), viewH(), false);
  if (postLib && (!post || post.quality !== quality)) {
    try { buildPost(quality); } catch (error) { console.warn('Posprocesado no disponible:', error); post = null; }
  } else sizePost();
}

const WEATHER_MIX = { rain: 0, snow: 0, wind: 0, cover: 0 }; // se reutiliza en cada actualización del clima sonoro
const FX_ENV = { biome: 'meadow', storm: 0, ambient: 1, wet: 0 }; // lo que FX necesita saber del fotograma

// Mezcla de sonido ambiente según dónde está el jugador y lo cerca que tiene la tormenta.
function ambienceAt(x, z, zone) {
  const biome = biomeAt(x, z);
  const inland = coastRadius(Math.atan2(z, x)) - Math.hypot(x, z);
  return {
    ocean: Math.max(0, Math.min(1, 1 - inland / 50)),
    // El bosque no tiene bucle propio: suena el viento del prado, algo más contenido.
    meadow: biome === 'meadow' ? 1 : biome === 'forest' ? 0.85 : biome === 'compound' ? 0.3 : 0,
    snow: biome === 'snow' ? 1 : 0,
    desert: biome === 'desert' ? 1 : 0,
    compound: biome === 'compound' ? 1 : 0,
    // Rumor de ciudad: se oye en toda la isla y sube entre edificios.
    city: Math.max(biome === 'snow' ? 0.3 : 0.5, urbanAt(x, z)),
    storm: Math.max(0, Math.min(1, 1 - zone.margin(x, z) / 38)),
  };
}

class Game {
  constructor(mode, playerCount = settings.playerCount) {
    this.mode = mode;
    this.difficulty = getDifficulty(settings.difficulty);
    this.inventoryOpen = false;
    this.assets = assets;
    this.input = input;
    this.hud = hud;
    this.sfx = sfx;
    this.time = 0;
    this.matchT = 0; // tiempo de partida: empieza a contar cuando el jugador toma tierra
    this.dropT = 0;  // segundos que lleva el jugador cayendo
    this.over = false;
    this.overT = 0;
    this.ambientT = 0;
    this.coverK = 0;   // 0 al aire libre, 1 bajo techo (se suaviza): cambia cómo suena la lluvia
    this.wasLow = false; // ¿ya estaba la integridad baja? El aviso suena al cruzar el umbral
    this.skyFlash = new SkyFlash(); // relámpagos en el cielo y su trueno
    this.lensRain = 0; // 0..1: gotas sobre la lente (pase final)
    this.pulse = 0;    // 0..1: sacudida de color al recibir daño
    this.stormK = 0; // 0 a salvo, 1 dentro de la tormenta (se suaviza)
    this.frame = 0;  // contador de fotogramas: reparte el trabajo de los rivales lejanos
    this.frustum = new THREE.Frustum(); // lo que ve la cámara, para su nivel de detalle
    this.settings = settings; // la cámara lee `fov` y `sens` si existen (js/camera-math.js)
    // Estadísticas del jugador para la pantalla final (js/stats.js).
    this.stats = newStats();
    this.streak = 0; this.lastKillT = -99; // racha de bajas seguidas del jugador
    this.killHead = false;                 // ¿el golpe que se está resolviendo fue a la cabeza?

    // Calidad y ambientación: toda la paleta sale de js/mood.js.
    const quality = this.quality = getQuality(settings.quality);
    const mood = this.mood = mixMood(createMoodState(), 0, NO_DROP ? 0 : 1, 0);
    const scene = this.scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x000000, mood.fogNear, mood.fogFar);
    paint(scene.fog.color, mood.fog);
    scene.environment = nightEnvironment;
    scene.environmentIntensity = mood.env;
    this.camera = new THREE.PerspectiveCamera(baseFov(settings), viewW() / viewH(), 0.1, 2400);
    this.sky = makeSky(scene.fog.color);
    scene.add(this.sky);
    this.hemi = new THREE.HemisphereLight(MOOD.clear.hemiSky, MOOD.clear.hemiGround, mood.hemi);
    scene.add(this.hemi);
    // La luna: única luz con sombras. Se llama `sun` por compatibilidad.
    const sun = this.sun = new THREE.DirectionalLight(MOOD.clear.moonColor, mood.moon);
    sun.castShadow = quality.shadow > 0;
    sun.shadow.mapSize.set(quality.shadow || 512, quality.shadow || 512);
    const sc = sun.shadow.camera, extent = quality.extent;
    sc.left = -extent; sc.right = extent; sc.top = extent; sc.bottom = -extent; sc.near = 1; sc.far = SHADOW.FAR;
    sun.shadow.bias = SHADOW.BIAS;
    sun.shadow.normalBias = SHADOW.NORMAL_BIAS;
    sun.shadow.intensity = SHADOW.INTENSITY; // nunca negro del todo: se lee dentro de los edificios
    sun.shadow.autoUpdate = quality.shadowEvery <= 1;
    scene.add(sun, sun.target);
    this.visibility = visibilityRange(MOOD.clear.fogNear, MOOD.clear.fogFar, 0.8); // m: tope de visión de rivales y máquinas
    this.sightK = sightFactor(0.8, 0);
    this.fogFar = mood.fogFar;

    this.world = new World(scene);
    buildArena(this.world, scene, (Math.random() * 1e9) | 0, mode, assets);
    this.fx = new FX(scene, this.camera, $('floaters'), this.world);
    this.fx.flashes = settings.flashes;
    this.fx.detail = quality.fx ?? 1;              // reparto de partículas según la calidad
    this.fx.pixelRatio = renderer.getPixelRatio(); // los puntos se miden en píxeles reales
    this.actors = [];
    this.build = mode === 'build' ? new BuildSystem(this) : null;

    // El jugador empieza en el punto más apartado de los demás: unos segundos
    // para orientarse antes del primer tiroteo.
    const spawns = this.world.spawns.slice(0, playerCount);
    let own = 0, room = -1;
    spawns.forEach((s, i) => {
      let nearest = Infinity;
      spawns.forEach((o, j) => { if (i !== j) nearest = Math.min(nearest, Math.hypot(s.x - o.x, s.z - o.z)); });
      if (nearest > room) { room = nearest; own = i; }
    });
    this.player = new Player(this, spawns[own]);
    this.actors.push(this.player);
    this.bots = [];
    spawns.forEach((spawn, i) => {
      if (i === own) return;
      const bot = new Bot(this, this.bots.length, spawn);
      this.bots.push(bot);
      this.actors.push(bot);
    });
    // Lanzamiento: nadie llega en vehículo. Todos aparecen en caída libre, cada
    // uno cerca de la vertical de su punto de aterrizaje y a distinta altura.
    if (!NO_DROP) {
      const at = { x: 0, z: 0, r: 0.38, vx: 0, vz: 0 };
      const above = (spot, far) => {
        const a = Math.random() * Math.PI * 2, d = far * (0.3 + 0.7 * Math.random());
        at.x = spot.x + Math.cos(a) * d; at.z = spot.z + Math.sin(a) * d;
        this.world.constrainPosition(at); // nunca sobre el mar
        return at;
      };
      const ps = spawns[own];
      above(ps, 12);
      this.player.startDrop(at.x, DROP.ALT, at.z);
      for (const bot of this.bots) {
        const spot = { x: bot.body.x, z: bot.body.z };
        above(spot, 40);
        bot.startDrop(at.x, DROP.ALT + (Math.random() * 2 - 1) * DROP.ALT_SPREAD, at.z, spot);
      }
    }
    this.items = new Items(this);
    this.weather = new Weather(scene, this.camera, this.world);
    this.weather.density = quality.rain;
    this.rainfx = new RainFX(scene, this.weather, { splashes: quality.splashes, sheets: quality.sheets });
    // Luces del mapa (halos, suelo iluminado, haces y el reparto de luces reales)
    // y sombras de contacto bajo todos los personajes.
    this.lights = new LightField(scene, this.world.lights, { ground: (x, z) => this.world.groundHeight(x, z), lights: quality.lights, cones: quality.cones });
    this.blobs = new BlobShadows(scene, this.world);
    // Máquinas sin bando: van al final de `actors` (se les puede disparar y la
    // tormenta las quema), pero nunca entran en `bots` ni en el recuento.
    this.npcsAwake = false;
    this.npcs = spawnNpcs(this, spawns[own]);
    for (const npc of this.npcs) this.actors.push(npc);
    this.zone = new Zone(this, (Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30);
    hud.start(this);
    this.player.updateCamera(0.016);
    this.world.cull(this.camera.position, mood.fogFar, NO_DROP ? 0 : 1, quality.extent, quality.reach, quality.reachLarge);
  }

  // El jugador sigue en el aire: la tormenta y la tregua de los rivales esperan.
  get dropping() { return !!this.player.drop && this.dropT < DROP.CAP; }

  setInventoryOpen(open) {
    open = !!open;
    if (open && (state !== 'playing' || !this.player.alive || this.over)) return;
    if (this.inventoryOpen === open) return;
    this.inventoryOpen = open;
    input.setGameplayBlocked(open);
    this.player.setInventoryOpen(open);
    hud.setInventoryOpen(open);
    document.body.classList.toggle('inventory-open', open);
    if (open) {
      if (document.pointerLockElement) {
        inventoryUnlockPending = true;
        document.exitPointerLock();
      }
    } else if (state === 'playing') lockPointer();
  }

  // Participantes en pie: los drones y los sabuesos no cuentan.
  get aliveCount() {
    let n = 0;
    for (const a of this.actors) if (a.alive && !a.npc) n++;
    return n;
  }

  update(dt) {
    this.time += dt;
    this.world.update?.(dt, this.time);
    this.player.update(dt);
    if (this.dropping) this.dropT += dt; else this.matchT += dt;
    this.frame++;
    this.camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(_viewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    for (const b of this.bots) b.update(dt);
    updateNpcs(this, dt);
    if (this.build) this.build.update(dt);
    this.items.update(dt);
    this.zone.update(dt);

    // Ambientación del fotograma: noche despejada, tormenta (la niebla se cierra
    // y todo se tiñe de rojo), vista aérea de la caída y relámpagos.
    const cam = this.camera.position, p = this.player.body, quality = this.quality;
    this.stormK = damp(this.stormK, this.zone.outside(cam.x, cam.z) ? 1 : 0, 2.2, dt);
    const k = this.stormK, fog = this.scene.fog, biome = biomeAt(cam.x, cam.z);
    const altitude = Math.max(0, cam.y - this.world.groundHeight(cam.x, cam.z));
    const aerialView = clamp((altitude - 35) / 200, 0, 1);
    const sf = this.skyFlash.update(dt, this.weather.rain), sky = this.sky.material.uniforms;
    if (sf.started) sky.flashDir.value.set(sf.dirX, sf.dirZ);
    if (sf.thunder > 0) sfx.thunderFar?.(sf.thunder); // llega después, según lo lejos que cayó
    // Sin «Destellos» el relámpago solo se adivina en las nubes: nada parpadea.
    const flash = settings.flashes ? sf.level : 0;
    const m = mixMood(this.mood, k, aerialView, flash);
    paint(fog.color, m.fog);
    fog.near = m.fogNear; fog.far = m.fogFar;
    paint(this.hemi.color, m.hemiSky); paint(this.hemi.groundColor, m.hemiGround);
    this.hemi.intensity = m.hemi;
    paint(this.sun.color, m.moonColor);
    this.sun.intensity = m.moon;
    this.scene.environmentIntensity = m.env;
    paint(sky.skyTop.value, m.skyTop); paint(sky.skyMid.value, m.skyMid);
    paint(sky.glowA.value, m.glowA); paint(sky.glowB.value, m.glowB); paint(sky.cloudColor.value, m.cloud);
    sky.storm.value = k;
    sky.time.value = this.time;
    sky.flash.value = settings.flashes ? sf.level : sf.level * 0.2;
    this.fogFar = fog.far;
    this.visibility = visibilityRange(fog.near, Math.min(fog.far, MOOD.clear.fogFar), this.weather.rain);
    this.sightK = sightFactor(this.weather.rain, k);

    FX_ENV.biome = biome; FX_ENV.storm = k; FX_ENV.ambient = m.ambient; FX_ENV.wet = this.weather.rain;
    this.fx.update(dt, FX_ENV);
    this.weather.update(dt, { biome, storm: k, falling: !!this.player.drop });
    paint(this.weather.uniforms.tint.value, m.rain);
    this.weather.uniforms.flash.value = flash;
    this.rainfx.update(this.camera, this.coverK);
    // Mojado: sube y baja despacio con la lluvia; las ondas de los charcos, con las gotas.
    WET.amount.value = damp(WET.amount.value, 0.5 + 0.5 * this.weather.rain, 0.4, dt);
    WET.rain.value = quality.ripples ? this.weather.rain : 0;
    WET.time.value = this.time;
    NEON.time.value = this.time;
    this.fx.updateShields(this.actors, dt, this.player.scoped);
    this.fx.updateActors(this.actors); // punto de color de los rivales lejanos, ojos de las máquinas, toberas
    if (this.player.alive && !this.over) this.stats.timeAlive = this.matchT;
    this.lights.update(dt, this.camera, this.time, fog, renderer.domElement.height);
    this.blobs.update(this.actors, this.camera, fog);
    if (this.frame % 8 === 0) this.world.cull(cam, fog.far, aerialView, quality.extent, quality.reach, quality.reachLarge);
    hud.update(dt);

    // Sombras: la caja se adelanta hacia donde mira la cámara y se ajusta a la
    // rejilla de téxeles para que los bordes no repten al andar. Durante la
    // caída se centra en el suelo que hay debajo, no en el cielo.
    this.camera.getWorldDirection(_look);
    this.lensRain = this.weather.rain * (1 - this.coverK) * (this.player.scoped ? 0 : 1) * clamp(0.4 + _look.y * 1.3, 0.12, 1) * 0.6;
    this.pulse = Math.max(0, this.pulse - dt * 2.6);
    if (quality.shadow > 0 && this.frame % quality.shadowEvery === 0) {
      const flat = Math.hypot(_look.x, _look.z) || 1, lead = this.player.drop ? 0 : SHADOW.LEAD * quality.extent / 42;
      const sy = this.player.drop ? this.world.groundHeight(p.x, p.z) : p.y;
      snapShadowCenter(_snap, p.x + _look.x / flat * lead, sy, p.z + _look.z / flat * lead, MOON_BASIS, 2 * quality.extent / quality.shadow);
      this.sun.target.position.set(_snap[0], _snap[1], _snap[2]);
      this.sun.position.set(_snap[0] + MOON_DIR.x * SHADOW.DISTANCE, _snap[1] + MOON_DIR.y * SHADOW.DISTANCE, _snap[2] + MOON_DIR.z * SHADOW.DISTANCE);
      if (!this.sun.shadow.autoUpdate) this.sun.shadow.needsUpdate = true;
    }
    this.sky.position.copy(cam);

    sfx.listener(cam.x, cam.y, cam.z, this.player.yaw);
    this.ambientT -= dt;
    if (this.ambientT <= 0) {
      this.ambientT = 0.3;
      sfx.ambience(ambienceAt(p.x, p.z, this.zone));
      // Bajo techo la lluvia pasa a repiquetear en la cubierta.
      this.coverK += ((this.world.coveredAt(cam.x, cam.y + 0.3, cam.z) ? 1 : 0) - this.coverK) * 0.45;
      WEATHER_MIX.rain = this.weather.rain; WEATHER_MIX.snow = this.weather.snow;
      WEATHER_MIX.wind = this.stormK * 0.5; WEATHER_MIX.cover = this.coverK;
      sfx.weather(WEATHER_MIX);
      // Zumbido del neón más cercano, si el mapa sabe dónde están.
      if (this.world.nearestNeon) sfx.neonBuzz(this.world.nearestNeon(cam.x, cam.y, cam.z));
      // Vapor de las rejillas y chispazos de las subestaciones cercanas.
      this.world.ambientFx?.(cam.x, cam.y, cam.z, sfx);
      this.fx.cityLife(this.world.vents, this.world.arcs);
      applyMusic(); // la pista intensa entra con la tercera fase o con pocos en pie
    }
    const low = this.player.alive && this.player.health <= 30 && !this.over;
    if (low) sfx.lowHealth(!this.wasLow);
    this.wasLow = low;

    if (this.over) {
      this.overT += dt;
      if (this.overT > 1.4 && !this.shown) { this.shown = true; showEnd(this); }
    }
  }

  // --- Reglas ---
  damageActor(victim, amount, attacker, head, point) {
    if (!victim.alive || victim.flying || victim.drop || (this.over && victim.isPlayer)) return; // en la caída nadie recibe daño
    const healthBefore = Math.max(0, victim.health);
    const { absorbed, toHealth, had: hadShield, broke, dead } = applyDamage(victim, amount);
    const mine = !!attacker && attacker.isPlayer, b = victim.body;
    recordDamage(this.stats, absorbed + Math.min(toHealth, healthBefore), mine, victim.isPlayer); // sin contar lo que sobra del golpe final
    // El escudo se ve encajar el golpe (onda en la envoltura) y estalla al agotarse.
    if (broke) this.fx.shieldBreak(victim);
    else if (absorbed > 0) this.fx.shieldHit(victim, point);
    if (mine) {
      hud.hitmarker(head, dead, absorbed > 0, broke);
      if (point) this.fx.damageNumber(point, amount, head, hadShield);
      if (!victim.isPlayer) hud.enemy(victim); // barras del rival sobre su cabeza unos segundos
    }
    if (victim.isPlayer) {
      let angle = null;
      if (attacker) {
        const dx = attacker.body.x - b.x, dz = attacker.body.z - b.z, y = victim.yaw;
        angle = Math.atan2(dx * Math.cos(y) - dz * Math.sin(y), -dx * Math.sin(y) - dz * Math.cos(y));
      }
      hud.hurt(amount, angle, absorbed, broke, toHealth);
      this.pulse = Math.min(1, this.pulse + amount * 0.035);
      this.player.addShake(Math.min(0.5, amount * 0.02));
      if (!attacker) sfx.zoneBurn();
      else if (toHealth > 0) sfx.hurt();
      if (broke) sfx.shieldDown();
      else if (absorbed > 0 && attacker) sfx.shieldHit();
    } else {
      victim.onDamaged(attacker, toHealth <= 0);
      // El impacto suena donde ocurre: fuerte de cerca, apagado y con retardo de lejos.
      // El escudo chasquea; el blindaje suena a metal solo si el golpe llegó al cuerpo.
      const vol = mine ? 1 : 0.6;
      if (point && toHealth > 0) sfx.hitAt(head, point.x, point.y, point.z, vol);
      if (broke) sfx.shieldDownAt(b.x, b.y + b.h * 0.5, b.z, vol);
      else if (absorbed > 0 && point) sfx.shieldHitAt(point.x, point.y, point.z, vol);
    }
    if (dead) { this.killHead = !!head; this.kill(victim, attacker); this.killHead = false; }
  }

  kill(victim, attacker) {
    victim.alive = false;
    victim.health = 0;
    victim.die();
    const b = victim.body;
    if (victim.npc) {
      // Una máquina sin bando no es una baja: ni puntúa, ni cambia el recuento,
      // ni puede decidir la partida. Solo se anuncia si la destruye el jugador.
      if (attacker && attacker.isPlayer) { hud.feed(`Destruiste ${victim.feedName}`, true); recordKill(this.stats, true); }
      victim.dropLoot(this.items);
      sfx.npcDestroyAt(b.x, b.y + b.h * 0.5, b.z, attacker && attacker.isPlayer ? 1 : 0.8);
      const pb = this.player.body, near = Math.hypot(pb.x - b.x, pb.z - b.z);
      if (near < 12) { this.player.addShake(0.35 * (1 - near / 12)); this.pulse = Math.min(1, this.pulse + 0.2 * (1 - near / 12)); }
      return;
    }
    if (attacker) {
      if (!attacker.npc) attacker.kills++;
      if (attacker.isPlayer && !victim.isPlayer) {
        // Pancarta de baja, con la racha si van seguidas.
        this.streak = nextStreak(this.streak, this.lastKillT, this.time);
        this.lastKillT = this.time;
        hud.killBanner(victim.name, attacker.kills, this.killHead, this.streak);
      }
    }
    const line = feedLine(attacker, victim);
    hud.feed(line.html, line.kind);
    // Estadísticas: la baja más lejana del jugador y, si cae él, quién fue y cuánto aguantó.
    if (attacker && attacker.isPlayer && !victim.isPlayer) {
      const ab = attacker.body;
      recordKill(this.stats, false, Math.hypot(ab.x - b.x, ab.y - b.y, ab.z - b.z));
    }
    if (victim.isPlayer) recordDeath(this.stats, attacker, this.matchT);
    if (!victim.isPlayer) {
      // El rival suelta su arma, munición y a veces un consumible.
      this.items.dropLoot(b.x, b.y, b.z, { weapon: { id: victim.def.id, mag: Math.max(1, victim.mag) } });
      sfx.killAt(b.x, b.y + 1, b.z, attacker && attacker.isPlayer ? 1 : 0.85);
      const pb = this.player.body, near = Math.hypot(pb.x - b.x, pb.z - b.z);
      if (near < 16) { this.player.addShake(0.5 * (1 - near / 16)); this.pulse = Math.min(1, this.pulse + 0.3 * (1 - near / 16)); }
    }
    const alive = this.aliveCount;
    // «Quedan 10», «quedan 5», duelo final: solo mientras el jugador sigue en la partida.
    const call = !victim.isPlayer && this.player.alive && alive > 1 ? milestone(alive + 1, alive) : null;
    if (call) hud.banner(call.title, call.sub, 'alert', 2.4);
    if (victim.isPlayer) this.finish(false, alive + 1);
    else if (alive === 1 && this.player.alive) this.finish(true, 1);
  }

  finish(win, rank) {
    if (this.over) return;
    this.over = true;
    this.setInventoryOpen(false);
    this.win = win;
    this.rank = rank;
    applyMusic(); // la música calla para que se oiga el desenlace
    if (win) sfx.win(); else sfx.lose();
  }

  onBuilt(piece) {
    const m = piece.mesh.position;
    sfx.buildAt(m.x, m.y, m.z);
    this.fx.sparkle(m.x, m.y, m.z, 0xb48cff, 5);
  }

  onBroken(piece) {
    const m = piece.mesh.position;
    sfx.breakAt(m.x, m.y, m.z);
  }

  // Libera lo que es de esta partida. Lo compartido (modelos y texturas de
  // `Assets`, formas y materiales en caché: ver `keep` en util.js) se queda en
  // la GPU: la partida siguiente lo usa tal cual, sin volver a subirlo ni a
  // compilar sus programas.
  dispose() {
    this.fx.clear();
    this.weather.dispose();
    this.rainfx.dispose();
    const geometries = new Set(), materials = new Set(), textures = new Set();
    this.scene.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();
      if (o.geometry && !isShared(o.geometry)) geometries.add(o.geometry);
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!isShared(m)) materials.add(m);
          for (const value of Object.values(m)) if (value?.isTexture && !isShared(value)) textures.add(value);
        }
      }
    });
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    for (const geometry of geometries) geometry.dispose();
    this.sun.shadow.dispose();
  }
}

// ---------------------------------------------------------------------------
// Estados: menú → jugando ⇄ pausa → fin
// ---------------------------------------------------------------------------
let game = null;
let state = 'menu';
let lastMode = 'build';

function show(id, on) { $(id)?.classList.toggle('hidden', !on); }
const getOrient = () => (viewW() >= viewH() ? 'landscape' : 'portrait');

function isFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}
function requestFullscreenSafe() {
  if (isFullscreen()) return;
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!req) return;
  try {
    const res = req.call(el, { navigationUI: 'hide' });
    res?.catch?.(() => {});
  } catch { /* iOS Safari o iframe sin permiso */ }
}
function toggleFullscreen() {
  if (isFullscreen()) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    try { exit?.call(document)?.catch?.(() => {}); } catch { /* sin acción */ }
  } else {
    requestFullscreenSafe();
  }
}
function updateFullscreenBtn() {
  const btn = $('menu-fullscreen');
  const lbl = $('menu-fs-label');
  if (!btn || !lbl) return;
  const on = isFullscreen();
  btn.setAttribute('aria-pressed', String(on));
  lbl.textContent = on ? 'Salir pantalla completa' : 'Pantalla completa';
}

const skipPointerLock = () => NO_LOCK || settings.touchHud || isMobileLike();
let pointerLockPending = false;
let inventoryUnlockPending = false;
async function lockPointer() {
  if (skipPointerLock() || input.locked || pointerLockPending || game?.inventoryOpen || game?.over || state !== 'playing') return;
  pointerLockPending = true;
  try {
    await requestGamePointerLock(canvas);
  } catch {
    if (!game?.inventoryOpen && !skipPointerLock()) pause(); // En escritorio evita jugar sin control.
  } finally {
    pointerLockPending = false;
  }
}

// Música según el estado: la del menú, la de la partida (que pasa a la intensa
// al final) y silencio en la pantalla de resultado. Obedece al ajuste «Música».
function applyMusic() {
  let track = null;
  if (settings.music) {
    if (state === 'menu') track = 'menu';
    else if (game && !game.over && state !== 'ended') track = matchTrack(game.zone.phase, game.aliveCount);
  }
  sfx.music(track);
}

// Entre el clic y la partida hay que construir el mundo entero, y eso bloquea
// el hilo: primero se pinta un telón, y la construcción empieza un par de
// fotogramas después. El temporizador cubre las pestañas en segundo plano, donde
// no hay fotogramas.
const TIPS = [
  'Agachado y quieto es cuando mejor se apunta.',
  'La tormenta quema más en cada fase: no apures el borde.',
  'El dron avisa de cada ráfaga con un punto rojo que crece.',
  'Bajo techo no te moja la lluvia y se oye llegar a los rivales.',
  'Las cápsulas de suministro salen en ámbar en el minimapa.',
  'La línea cian del minimapa marca el camino más corto a la zona segura.',
  'Salta contra un borde manteniendo W para trepar.',
  'Esprintar gasta energía: a cero, el reactor se sobrecalienta.',
];
const curtain = $('curtain');
let launching = false, curtainTimer = 0;
function launch(mode) {
  if (launching) return;
  launching = true;
  if (isMobileLike() || settings.touchHud) requestFullscreenSafe();
  try { sfx.init(); } catch { /* sin audio */ }
  $('curtain-title').textContent = mode === 'build' ? 'DESPLEGANDO · FORJA' : 'DESPLEGANDO · ASALTO';
  $('curtain-tip').textContent = TIPS[(Math.random() * TIPS.length) | 0];
  clearTimeout(curtainTimer);
  curtain.classList.remove('hidden', 'out');
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    try {
      startMatch(mode);
      // El primer dibujo compila todos los programas y sube texturas y mallas:
      // se hace aquí, con el telón todavía puesto, y no en el primer fotograma visible.
      try { game.update(1 / 60); renderFrame(1 / 60); } catch (error) { console.warn('Primer fotograma:', error); }
    } finally {
      launching = false;
      last = performance.now(); // la construcción no cuenta como tiempo de partida
      let lifted = false;
      const lift = () => {
        if (lifted) return;
        lifted = true;
        curtain.classList.add('out');
        curtainTimer = setTimeout(() => curtain.classList.add('hidden'), 500);
      };
      requestAnimationFrame(lift);
      setTimeout(lift, 120); // pestaña en segundo plano: sin fotogramas
    }
  };
  requestAnimationFrame(() => requestAnimationFrame(go));
  setTimeout(go, 160);
}

function startMatch(mode, playerCount = settings.playerCount) {
  lastMode = mode;
  sfx.init();
  sfx.stopLoops();
  sfx.stopOneShots(); // ni la fanfarria ni la alarma de la partida anterior
  sfx.gameAudio(true);
  if (game) game.dispose();
  applyQuality(getQuality(settings.quality));
  input.setGameplayBlocked(false);
  document.body.classList.remove('inventory-open');
  inventoryUnlockPending = false;
  game = new Game(mode, playerCount);
  // La primera vez las muestras aún se están decodificando.
  const started = game;
  sfx.decoding?.then(() => { if (game === started && started.time < 4) sfx.start(); });
  window.__game = game;
  show('menu', false); show('end', false); show('pause', false);
  document.body.classList.remove('ended');
  endAnim = null;
  applySettings();
  showSettings();
  input.clear();
  input.enabled = true;
  state = 'playing';
  applyMusic();
  lockPointer();
}

let quitArmed = false;
function pause() {
  if (state !== 'playing' || game?.over) return; // con la partida decidida ya viene la pantalla final
  state = 'paused';
  game?.setInventoryOpen(false);
  sfx.gameAudio(false); // calla el mundo entero, colas largas incluidas; la música y los clics siguen
  input.enabled = false;
  input.clear();
  if (game) {
    $('pause-status').textContent = pauseStatus({
      mode: game.mode, difficulty: game.difficulty.label, alive: game.aliveCount, kills: game.player.kills, time: game.matchT,
    });
  }
  quitArmed = false;
  $('quit').textContent = 'Salir al menú';
  show('pause', true);
  $('resume').focus({ preventScroll: true });
}

function resume() {
  if (state !== 'paused') return;
  if (isMobileLike() || settings.touchHud) requestFullscreenSafe();
  show('pause', false);
  input.clear();
  input.enabled = true;
  state = 'playing';
  sfx.gameAudio(true);
  if (game) game.ambientT = 0;
  lockPointer();
}

function toMenu() {
  state = 'menu';
  game?.setInventoryOpen(false);
  sfx.gameAudio(false);
  sfx.stopLoops();
  sfx.stopOneShots();
  sfx.ambience(null);
  applyMusic();
  input.enabled = false;
  hud.hide();
  document.body.classList.remove('ended');
  endAnim = null;
  show('pause', false); show('end', false); show('menu', true);
  showSettings();
  if (document.pointerLockElement) document.exitPointerLock();
}

// Pantalla final: puesto, estadísticas (js/stats.js) y marcas personales. Los
// números suben desde cero; `stepEnd` los mueve desde el bucle principal.
const endStatEls = [...document.querySelectorAll('#endstats dd')];
let endAnim = null;
function showEnd(g) {
  state = 'ended';
  g.setInventoryOpen(false);
  input.enabled = false;
  input.clear();
  if (document.pointerLockElement) document.exitPointerLock();
  const total = g.bots.length + 1, stats = summarize(g.stats, g.player.kills);
  const t = $('endtitle');
  t.textContent = g.win ? 'VICTORIA' : 'ELIMINADO';
  t.className = g.win ? 'win' : 'lose';
  $('endkicker').textContent = g.win ? 'Último androide en pie' : 'Partida terminada';
  $('endsub').textContent = `${g.mode === 'build' ? 'Forja' : 'Asalto'} · dificultad ${g.difficulty.label.toLowerCase()}`;
  $('endof').textContent = `de ${total}`;
  $('endkiller').textContent = g.win ? 'Nadie más queda en pie en Distrito Cero.'
    : stats.killer === 'La tormenta' ? 'Te alcanzó la tormenta.'
      : stats.killer ? `Eliminado por ${stats.killer}.` : '';
  const result = updateRecords(records, { rank: g.rank, kills: g.player.kills, win: !!g.win });
  records = result.records;
  writeStored(RECORDS_KEY, records);
  const fresh = result.fresh.map((kind) => (kind === 'rank' ? 'mejor puesto' : 'más bajas'));
  $('endrecord').textContent = fresh.length ? `Nueva marca personal: ${fresh.join(' y ')}` : '';
  show('endrecord', fresh.length > 0);
  endAnim = { start: performance.now(), rank: g.rank, total, stats, seconds: Math.round(g.stats.timeAlive) };
  stepEnd(endAnim.start);
  document.body.classList.add('ended'); // el HUD se retira detrás del resultado
  show('end', true);
  $('again').focus({ preventScroll: true });
}

function stepEnd(now) {
  const a = endAnim, elapsed = (now - a.start) / 1000;
  $('endplace').textContent = a.total - countUp(a.total - a.rank, (elapsed - 0.25) / 0.9);
  endStatEls.forEach((el, i) => {
    const key = el.dataset.stat, k = (elapsed - 0.5 - i * 0.07) / 0.7;
    el.textContent = key === 'timeAlive' ? clock(countUp(a.seconds, k)) : countUp(a.stats[key] || 0, k) + (el.dataset.unit || '');
  });
  if (elapsed > 0.5 + endStatEls.length * 0.07 + 0.8) endAnim = null;
}

// --- Menú: modos, ajustes y carga ---
const modeButtons = [...document.querySelectorAll('.mode')];
modeButtons.forEach((b) => b.addEventListener('click', () => launch(b.dataset.mode)));
// Clic de interfaz en cualquier botón, también en los que se crean después.
document.addEventListener('click', (e) => { if (e.target.closest?.('button, a.chip')) sfx.ui(); });
$('version').textContent = VERSION_LABEL;

const QUALITY_HINTS = {
  baja: 'Máxima fluidez en móviles modestos: sin sombras dinámicas ni lluvia densa.',
  equilibrio: 'Equilibrio entre luces neón, sombras y FPS estables en móvil.',
  alta: 'Sombras nítidas, reflejos completos, lluvia densa y máximo detalle.',
};

// Lo que se puede aplicar en el acto: escala del HUD, color de la mira, efectos
// de pantalla, contador de FPS, destellos y escala de resolución. El campo de
// visión y la sensibilidad los lee la cámara cada fotograma (js/camera-math.js).
function applySettings() {
  const root = document.documentElement.style;
  root.setProperty('--hud-scale', String(settings.hudScale / 100));
  root.setProperty('--hud-alpha', String((settings.hudAlpha ?? 90) / 100));
  root.setProperty('--cross', CROSS_COLORS[settings.cross]);
  input.touchMode = !!settings.touchHud;
  document.body.classList.toggle('touch-mode', !!settings.touchHud);
  document.body.classList.toggle('calm', !settings.screenFx);
  document.body.classList.toggle('no-flash', !settings.flashes); // tampoco relampaguea la portada
  // Con el HUD ampliado en una ventana estrecha, la barra de construcción sube sobre el inventario.
  document.body.classList.toggle('hud-big', innerWidth < 1180 * settings.hudScale / 100);
  hud.applyLayout(settings.hudLayout, getOrient());
  if ($('coarse-note')) {
    const showCoarseTip = isMobileLike() && !settings.touchHud;
    $('coarse-note').textContent = showCoarseTip
      ? 'Controles táctiles desactivados. Actívalos en Controles si juegas desde móvil.'
      : '';
    show('coarse-note', showCoarseTip);
  }
  show('fps', settings.showFps);
  if (game) game.fx.flashes = settings.flashes;
  const ratio = pxRatio((game ? game.quality : getQuality(settings.quality)).pixelRatio);
  if (Math.abs(renderer.getPixelRatio() - ratio) > 1e-3) {
    renderer.setPixelRatio(ratio);
    renderer.setSize(viewW(), viewH(), false);
    sizePost();
    if (game) game.fx.pixelRatio = ratio;
  }
}

const toggleButtons = [...document.querySelectorAll('[data-toggle]')];
const qualityButtons = [...document.querySelectorAll('[data-quality]')];
const difficultyButtons = [...document.querySelectorAll('[data-difficulty]')];
$('player-count').addEventListener('change', event => {
  settings.playerCount = normalizeSettings({ playerCount: event.target.value }).playerCount;
  showSettings(); saveSettings();
});
const crossButtons = [];
const pressed = (button, on) => button.setAttribute('aria-pressed', String(!!on));
function showSettings() {
  $('player-count').value = String(settings.playerCount);
  $('player-count-note').textContent = `Tú y ${settings.playerCount - 1} bots. Se aplica al empezar la partida.`;
  for (const button of toggleButtons) pressed(button, settings[button.dataset.toggle]);
  for (const button of qualityButtons) pressed(button, button.dataset.quality === settings.quality);
  for (const button of difficultyButtons) pressed(button, button.dataset.difficulty === settings.difficulty);
  for (const button of crossButtons) pressed(button, button.dataset.cross === settings.cross);
  if ($('menu-mute') && $('menu-mute-label')) {
    pressed($('menu-mute'), !settings.music);
    $('menu-mute-label').textContent = settings.music ? 'Música: ON' : 'Música: OFF';
  }
  updateFullscreenBtn();
  $('difficulty-description').textContent = getDifficulty(settings.difficulty).description;
  const qualityHint = document.querySelector('.quality-hint');
  if (qualityHint) qualityHint.textContent = QUALITY_HINTS[settings.quality] || QUALITY_HINTS.equilibrio;
  const running = game && state !== 'menu' ? game.quality.id : null;
  $('quality-note').textContent = running && running !== settings.quality
    ? `Esta partida sigue en calidad ${getQuality(running).label}; la ${getQuality(settings.quality).label} se aplicará al empezar la próxima.`
    : 'Sombras, luces, lluvia, posprocesado y distancia de dibujado. Se aplica al empezar la próxima partida; la resolución de las texturas, al recargar la página.';
  $('records-line').textContent = records.matches
    ? `Tus marcas: ${records.matches} ${records.matches === 1 ? 'partida' : 'partidas'} · ${records.wins} ${records.wins === 1 ? 'victoria' : 'victorias'} · mejor puesto n.º ${records.bestRank} · ${records.mostKills} bajas en una partida`
    : 'Aún no has terminado ninguna partida.';
}
for (const button of toggleButtons) {
  button.addEventListener('click', () => {
    const key = button.dataset.toggle;
    if (!(key in TOGGLES)) return;
    settings[key] = !settings[key];
    if (key === 'music') { sfx.init(); applyMusic(); }
    applySettings(); showSettings(); saveSettings();
  });
}
// La calidad se aplica al empezar la partida: cambia luces y muestras (js/quality.js).
for (const button of qualityButtons) {
  button.addEventListener('click', () => { settings.quality = getQuality(button.dataset.quality).id; showSettings(); saveSettings(); });
}
for (const button of difficultyButtons) {
  button.addEventListener('click', () => { settings.difficulty = getDifficulty(button.dataset.difficulty).id; showSettings(); saveSettings(); });
}
for (const [id, color] of Object.entries(CROSS_COLORS)) {
  const button = document.createElement('button');
  button.type = 'button'; button.dataset.cross = id;
  button.style.setProperty('--c', color);
  button.title = CROSS_LABELS[id]; button.setAttribute('aria-label', `Mira en ${CROSS_LABELS[id].toLowerCase()}`);
  button.addEventListener('click', () => { settings.cross = id; applySettings(); showSettings(); saveSettings(); });
  $('cross-options').append(button);
  crossButtons.push(button);
}

// Deslizadores. `--p` pinta el tramo recorrido de la pista (css/style.css).
const fillTrack = (slider) => {
  const min = Number(slider.min), max = Number(slider.max);
  slider.style.setProperty('--p', `${((Number(slider.value) - min) / (max - min) * 100).toFixed(1)}%`);
};
const settingSliders = new Map();
for (const row of SLIDERS) {
  const el = document.createElement('label');
  el.className = 'sound-row';
  el.htmlFor = `set-${row.key}`;
  el.innerHTML = `<span>${row.label}${row.hint ? `<small>${row.hint}</small>` : ''}</span><output></output><input id="set-${row.key}" type="range" min="${row.min}" max="${row.max}" step="${row.step}">`;
  const slider = el.querySelector('input'), output = el.querySelector('output');
  const showValue = () => { output.value = sliderLabel(row, slider.value); fillTrack(slider); };
  slider.addEventListener('input', () => {
    settings[row.key] = Number(slider.value);
    showValue(); applySettings(); saveSettings();
  });
  settingSliders.set(row.key, { slider, showValue });
  $(`${row.tab}-sliders`).append(el);
}

// Mezcla por categorías, disponible desde la portada y la pausa.
let soundReturnFocus = null;
const soundMenu = $('sound-menu');
const soundSliders = new Map();
for (const channel of SOUND_CHANNELS) {
  const row = document.createElement('label');
  row.className = 'sound-row';
  row.htmlFor = `sound-${channel.id}`;
  // El volumen general llega al 300 %: lo que pasa de 100 es refuerzo, con su tramo marcado.
  const top = Math.round(channel.max * 100), marks = top > 100 ? ` list="sound-${channel.id}-marks"` : '';
  row.innerHTML = `<span>${channel.label}</span><output></output><input id="sound-${channel.id}" type="range" min="0" max="${top}" step="1"${marks}>`
    + (marks ? `<datalist id="sound-${channel.id}-marks"><option value="100"></option><option value="200"></option></datalist>`
      + '<div class="boost-scale" aria-hidden="true"><i>0</i><i>100 %</i><i>200 %</i><i>300 %</i><b>amplificado</b></div>' : '');
  if (marks) row.classList.add('master');
  const slider = row.querySelector('input'), output = row.querySelector('output');
  const showValue = () => { output.value = soundLabel(slider.value); row.classList.toggle('boost', Number(slider.value) > 100); fillTrack(slider); };
  slider.addEventListener('input', () => {
    settings.sound[channel.id] = Number(slider.value) / 100;
    if (channel.id === 'master') settings.volume = Math.min(SOUND_LIMITS.master * 100, Number(slider.value));
    if (channel.id === 'music' && Number(slider.value) > 0) settings.music = true;
    sfx.setMix(settings.sound);
    showValue();
    applyMusic(); showSettings(); saveSettings();
  });
  // Al soltar el deslizador suena un clic: se oye el nivel elegido.
  slider.addEventListener('change', () => { sfx.init(); sfx.ui(); });
  soundSliders.set(channel.id, { slider, showValue });
  $('sound-sliders').append(row);
}
function refreshSoundSettings() {
  for (const [id, { slider, showValue }] of soundSliders) {
    slider.value = Math.round(settings.sound[id] * 100);
    showValue();
  }
  for (const [key, { slider, showValue }] of settingSliders) {
    slider.value = settings[key];
    showValue();
  }
}

// Pestañas de la ventana: Sonido, Vídeo, Controles y Juego.
const tabButtons = [...document.querySelectorAll('#settings-tabs [data-tab]')];
const tabPanels = [...document.querySelectorAll('#sound-menu [data-panel]')];
function selectTab(name, focus = false) {
  const tab = tabButtons.find((b) => b.dataset.tab === name) || tabButtons[0];
  for (const b of tabButtons) {
    b.setAttribute('aria-selected', String(b === tab));
    b.tabIndex = b === tab ? 0 : -1;
  }
  for (const panel of tabPanels) panel.classList.toggle('hidden', panel.dataset.panel !== tab.dataset.tab);
  if (focus) tab.focus();
}
tabButtons.forEach((b, i) => {
  b.addEventListener('click', () => selectTab(b.dataset.tab));
  b.addEventListener('keydown', (e) => {
    const step = e.code === 'ArrowRight' ? 1 : e.code === 'ArrowLeft' ? -1 : 0;
    if (!step && e.code !== 'Home' && e.code !== 'End') return;
    e.preventDefault();
    const to = e.code === 'Home' ? 0 : e.code === 'End' ? tabButtons.length - 1 : (i + step + tabButtons.length) % tabButtons.length;
    selectTab(tabButtons[to].dataset.tab, true);
  });
});
function openSoundSettings(tab = 'sound') {
  soundReturnFocus = document.activeElement;
  refreshSoundSettings();
  showSettings();
  selectTab(tab);
  soundMenu.classList.remove('hidden');
  $('sound-close').focus();
}
function closeSoundSettings() {
  soundMenu.classList.add('hidden');
  soundReturnFocus?.focus();
}
for (const button of document.querySelectorAll('[data-open-settings]')) {
  button.addEventListener('click', () => openSoundSettings(button.dataset.openSettings));
}
$('sound-close').addEventListener('click', closeSoundSettings);
soundMenu.addEventListener('pointerdown', (e) => { if (e.target === soundMenu) closeSoundSettings(); }); // clic fuera del panel
$('sound-reset').addEventListener('click', () => {
  settings.sound = { ...SOUND_DEFAULTS }; settings.music = true; settings.volume = Math.round(settings.sound.master * 100);
  sfx.setMix(settings.sound); refreshSoundSettings(); showSettings(); applyMusic(); saveSettings();
});
$('settings-reset').addEventListener('click', () => {
  for (const row of SLIDERS) settings[row.key] = row.def;
  for (const key of Object.keys(TOGGLES)) if (key !== 'music' && key !== 'offlineMode') settings[key] = TOGGLES[key];
  settings.quality = SETTINGS_DEFAULTS.quality; settings.cross = SETTINGS_DEFAULTS.cross;
  refreshSoundSettings(); applySettings(); showSettings(); saveSettings();
});

// Botones rápidos de portada: silenciar música, pantalla completa, modo offline e instalar app
$('menu-mute')?.addEventListener('click', () => {
  settings.music = !settings.music;
  sfx.init();
  applyMusic();
  applySettings();
  showSettings();
  saveSettings();
});

$('menu-fullscreen')?.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => { updateFullscreenBtn(); resize(); });
document.addEventListener('webkitfullscreenchange', () => { updateFullscreenBtn(); resize(); });

let offlineBusy = false;
function updateOfflineBtn(progress = null) {
  const btn = $('menu-offline'), lbl = $('menu-offline-label');
  if (!btn || !lbl) return;
  pressed(btn, !!settings.offlineMode);
  btn.classList.toggle('offline-ready', !!settings.offlineMode && !offlineBusy);
  if (offlineBusy) {
    lbl.textContent = `Caché ${Math.round((progress || 0) * 100)} %`;
  } else {
    lbl.textContent = settings.offlineMode ? 'Offline: ON' : 'Modo Offline';
  }
}
$('menu-offline')?.addEventListener('click', async () => {
  if (offlineBusy) return;
  if (!isCacheSupported()) {
    const lbl = $('menu-offline-label');
    if (lbl) lbl.textContent = 'Sin caché local';
    return;
  }
  if (settings.offlineMode) {
    settings.offlineMode = false;
    await clearOfflineCache();
    saveSettings();
    updateOfflineBtn();
    return;
  }
  offlineBusy = true;
  updateOfflineBtn(0);
  try {
    await warmOfflineCache((p) => updateOfflineBtn(p));
    settings.offlineMode = true;
    saveSettings();
  } catch (err) {
    console.warn('Error al guardar caché offline:', err);
  } finally {
    offlineBusy = false;
    updateOfflineBtn();
  }
});
hasOfflineCache().then((ready) => {
  if (ready && !settings.offlineMode) { settings.offlineMode = true; saveSettings(); }
  updateOfflineBtn();
});

const updateOnlineStatus = () => show('offline-badge', !navigator.onLine);
addEventListener('online', updateOnlineStatus);
addEventListener('offline', updateOnlineStatus);
updateOnlineStatus();

const pwaInstaller = createPWAInstaller(() => updateInstallBtn());
function updateInstallBtn() {
  const btn = $('menu-install');
  if (!btn) return;
  const showBtn = (pwaInstaller.canPrompt || pwaInstaller.isIOS) && !pwaInstaller.isStandalone;
  btn.classList.toggle('hidden', !showBtn);
}
updateInstallBtn();
$('menu-install')?.addEventListener('click', async () => {
  if (pwaInstaller.canPrompt) {
    await pwaInstaller.install();
    updateInstallBtn();
  } else if (pwaInstaller.isIOS) {
    show('ios-install-modal', true);
  }
});
$('ios-install-close')?.addEventListener('click', () => show('ios-install-modal', false));
$('ios-install-modal')?.addEventListener('pointerdown', (e) => {
  if (e.target === $('ios-install-modal')) show('ios-install-modal', false);
});

const creditsModal = $('credits-modal');
const exitModal = $('exit-modal');
function openCredits() {
  soundMenu.classList.add('hidden');
  creditsModal?.classList.remove('hidden');
  $('credits-close')?.focus({ preventScroll: true });
}
function closeCredits() {
  creditsModal?.classList.add('hidden');
  openSoundSettings('game');
}
$('open-credits')?.addEventListener('click', openCredits);
$('credits-close')?.addEventListener('click', closeCredits);
creditsModal?.addEventListener('pointerdown', (e) => {
  if (e.target === creditsModal) closeCredits();
});

function exitApp() {
  if (isFullscreen()) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    try { exit?.call(document)?.catch?.(() => {}); } catch { /* sin acción */ }
  }
  toMenu();
  sfx.music(null);
  try { window.close(); } catch { /* el navegador puede bloquear el cierre */ }
  exitModal?.classList.remove('hidden');
  $('exit-cancel')?.focus({ preventScroll: true });
}
function closeExitModal() {
  exitModal?.classList.add('hidden');
  applyMusic();
}
$('menu-exit')?.addEventListener('click', exitApp);
$('end-exit')?.addEventListener('click', exitApp);
$('exit-cancel')?.addEventListener('click', closeExitModal);
exitModal?.addEventListener('pointerdown', (e) => {
  if (e.target === exitModal) closeExitModal();
});

// Editor visual de mandos estilo Free Fire / PUBG
$('open-hud-editor')?.addEventListener('click', () => {
  soundMenu.classList.add('hidden');
  hud.openHudEditor({
    settings,
    orient: getOrient,
    onAlphaChange: (alpha) => {
      document.documentElement.style.setProperty('--hud-alpha', String(alpha / 100));
    },
    onSave: (nextLayout, nextAlpha) => {
      settings.hudLayout = cloneHudLayout(nextLayout);
      settings.hudAlpha = nextAlpha;
      refreshSoundSettings();
      applySettings();
      saveSettings();
      openSoundSettings('hud');
    },
    onCancel: () => {
      applySettings();
      openSoundSettings('hud');
    },
  });
});
$('hud-reset-all')?.addEventListener('click', () => {
  settings.hudLayout = cloneHudLayout(HUD_LAYOUT_DEFAULTS);
  settings.hudAlpha = SETTINGS_DEFAULTS.hudAlpha;
  refreshSoundSettings();
  applySettings();
  saveSettings();
});
const visible = (el) => el.offsetParent !== null && el.tabIndex >= 0 && !el.disabled;
soundMenu.addEventListener('keydown', (event) => {
  if (event.code !== 'Tab') return;
  const focusable = [...soundMenu.querySelectorAll('button, input')].filter(visible);
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
applySettings();
showSettings();

// El menú se recorre también con las flechas.
addEventListener('keydown', (e) => {
  if (state !== 'menu' || !soundMenu.classList.contains('hidden') || !e.code.startsWith('Arrow')) return;
  if (document.activeElement?.tagName === 'INPUT') return;
  const items = [...document.querySelectorAll('.menu-main button, .menu-main a')].filter(visible);
  if (!items.length) return;
  const at = items.indexOf(document.activeElement), step = e.code === 'ArrowDown' || e.code === 'ArrowRight' ? 1 : -1;
  e.preventDefault();
  items[at < 0 ? 0 : (at + step + items.length) % items.length].focus();
});

// El navegador puede no dejar sonar nada hasta el primer gesto: la música del
// menú se pide y se va cargando ya, y si hace falta arranca con el primer clic o tecla.
applyMusic();
try { sfx.init(); } catch { /* sin audio hasta el primer gesto */ }
const firstGesture = () => { sfx.init(); };
addEventListener('pointerdown', firstGesture, { once: true });
addEventListener('keydown', firstGesture, { once: true });

// Modelos, texturas y sonidos se cargan antes de poder empezar. Si alguno
// falla, el juego arranca igualmente con sus formas básicas.
const loadingEl = $('loading'), loadFill = $('loadfill'), loadText = $('loadtext');
modeButtons.forEach((b) => { b.disabled = true; });
assets.load((progress) => {
  loadFill.style.width = `${Math.round(progress * 100)}%`;
  loadText.textContent = `Cargando recursos… ${Math.round(progress * 100)} %`;
})
  .catch((error) => console.warn('No se pudieron cargar los recursos:', error))
  .then(() => {
    sfx.setSources(assets.audio);
    if (settings.music) sfx.preloadMusic('game', 'final'); // listas antes de la primera partida
    if (sfx.ctx) sfx.init(); // ya hubo un gesto: empezar a decodificar
    try { hud.setIcons(makeIcons(assets)); } catch (error) { console.warn('No se pudieron crear los iconos:', error); }
    modeButtons.forEach((b) => { b.disabled = false; });
    loadingEl.classList.add('done', 'hidden');
    loadText.textContent = '';
    window.__assets = assets;
    if (CINE) {
      import('./cinematic.js').then((m) => m.runCinematic({
        params, renderer, canvas, settings,
        game: () => game,
        size(w, h) { cineSize = { w, h }; resize(); },
        start(mode) { startMatch(mode, PLAYERS); document.body.classList.add('cine'); },
        step(dt) { game.update(dt); renderFrame(dt); input.endFrame(); },
      })).catch((error) => { console.error('Cinemática:', error); document.title = 'CINE ERROR'; });
    }
  });

hud.bindSystemActions({
  onPause: () => { if (state === 'playing') pause(); },
  onToggleBag: () => { if (state === 'playing' && game) game.setInventoryOpen(!game.inventoryOpen); },
});

$('resume').addEventListener('click', resume);
// Salir pide confirmación: el primer clic arma el botón.
$('quit').addEventListener('click', () => {
  if (quitArmed) { toMenu(); return; }
  quitArmed = true;
  $('quit').textContent = '¿Seguro? Pulsa otra vez para salir';
});
$('again').addEventListener('click', () => launch(lastMode));
$('tomenu').addEventListener('click', toMenu);
canvas.addEventListener('click', () => {
  if (!skipPointerLock() && state === 'playing' && !game?.inventoryOpen && !input.locked) lockPointer();
});

document.addEventListener('pointerlockchange', () => {
  input.setLocked(document.pointerLockElement === canvas);
  if (input.locked && game?.inventoryOpen) {
    inventoryUnlockPending = true;
    document.exitPointerLock();
    return;
  }
  if (!input.locked && inventoryUnlockPending) {
    inventoryUnlockPending = false;
    if (!game?.inventoryOpen && state === 'playing') lockPointer();
    return;
  }
  if (!input.locked && state === 'playing' && !game?.inventoryOpen && !skipPointerLock()) pause();
});
document.addEventListener('pointerlockerror', () => {
  // Las versiones antiguas informan errores por evento, sin devolver Promise.
  if (!pointerLockPending && !input.locked && !game?.inventoryOpen && !skipPointerLock()) pause();
});
addEventListener('keydown', (e) => {
  if (hud.isEditingHud()) {
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); hud.closeHudEditor(false); }
    return;
  }
  if (creditsModal && !creditsModal.classList.contains('hidden')) {
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeCredits(); }
    return;
  }
  if (exitModal && !exitModal.classList.contains('hidden')) {
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeExitModal(); }
    return;
  }
  if (!soundMenu.classList.contains('hidden')) {
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeSoundSettings(); }
    return;
  }
  if ((e.code === 'Tab' && state === 'playing') || (e.code === 'Escape' && game?.inventoryOpen)) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (!e.repeat) game.setInventoryOpen(e.code === 'Tab' ? !game.inventoryOpen : false);
    return;
  }
  if (e.code !== 'Escape') return;
  if (state === 'playing' && skipPointerLock()) pause();
  else if (state === 'paused') {
    // Esc no vale como gesto para volver a capturar el ratón (el navegador lo
    // rechazaría y la pausa parpadearía): solo reanuda en las pruebas sin
    // captura. En juego normal deja el foco en «Continuar»: Intro o un clic sí valen.
    if (skipPointerLock()) resume();
    else { e.preventDefault(); $('resume').focus({ preventScroll: true }); }
  }
}, { capture: true });
addEventListener('blur', () => { if (!skipPointerLock()) pause(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'playing') pause();
});

function resize() {
  document.body.classList.toggle('hud-big', innerWidth < 1180 * settings.hudScale / 100);
  hud.applyLayout(settings.hudLayout, getOrient());
  if (hud.isEditingHud()) hud.refreshHudEditorOrient();
  renderer.setSize(viewW(), viewH(), false);
  sizePost();
  if (game) { game.camera.aspect = viewW() / viewH(); game.camera.updateProjectionMatrix(); }
}
addEventListener('resize', resize);

let last = performance.now(), postSize = '', graded = null;
const fpsEl = $('fps');
let fpsFrames = 0, fpsSince = last;
function frame(now) {
  if (cineSize) { requestAnimationFrame(frame); return; } // la cinemática avanza fotograma a fotograma por su cuenta
  const dt = Math.min((now - last) / 1000, 1 / 30);
  last = now;
  fpsFrames++;
  if (now - fpsSince >= 500) {
    if (settings.showFps && game) fpsEl.textContent = `${Math.round(fpsFrames * 1000 / (now - fpsSince))} FPS`;
    fpsFrames = 0; fpsSince = now;
  }
  if (endAnim) stepEnd(now);
  // Tras el menú (opaco) la partida anterior no se ve: ni se actualiza ni se dibuja.
  if (game && state !== 'menu') {
    if (state === 'playing' || state === 'ended') game.update(dt);
    renderFrame(dt);
  }
  input.endFrame();
  requestAnimationFrame(frame);
}

// Dibuja la partida: cadena de posprocesado o, si no cargó, directamente.
function renderFrame(dt) {
  {
    if (post) {
      const size = `${viewW()}x${viewH()}x${renderer.getPixelRatio()}`;
      if (size !== postSize) { postSize = size; sizePost(); }
      post.renderPass.scene = game.scene;
      post.renderPass.camera = game.camera;
      if (post.finish.enabled) {
        const u = post.finish.uniforms, q = game.quality, mood = game.mood;
        u.uTime.value = game.time;
        u.uRes.value.set(renderer.domElement.width, renderer.domElement.height);
        u.uLensRain.value = q.lens && settings.screenFx ? game.lensRain : 0; // «Efectos de pantalla» quita las gotas y la sacudida de color
        u.uAberration.value = 0.0016 * q.aberration * mood.aberration;
        u.uSaturation.value = mood.saturation;
        u.uShadowTint.value.fromArray(mood.shadowTint);
        u.uPulse.value = settings.screenFx ? game.pulse : 0;
        u.uSharpen.value = q.msaa >= 4 ? 0.18 : 0.08;
      }
      post.composer.render(dt);
    } else renderer.render(game.scene, game.camera);
    // Sin pase final (calidad baja o posprocesado caído) una viñeta de CSS hace de acabado.
    const finished = !!(post && post.finish.enabled);
    if (finished !== graded) { graded = finished; document.body.classList.toggle('no-finish', !finished); }
  }
}

resize();
requestAnimationFrame(frame);
window.__state = () => state;
window.__renderer = renderer; // para medir rendimiento desde la consola
window.__settings = settings;
