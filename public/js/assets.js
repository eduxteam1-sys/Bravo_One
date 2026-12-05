// Recursos generados con Higgsfield: modelos GLB, texturas de superficie y sonidos.
// El juego sigue funcionando con primitivas si alguno no llega a cargarse.
import * as THREE from 'three';
import { nearFade, neonGlow, clonePatched } from './materials.js';
import { keep } from './util.js';
import { batchReach, CULL } from './cull.js';

// `yaw` alinea cada modelo con el eje que espera el juego (el eje largo en X,
// o el cañón de un arma hacia -Z). `shadow: false` evita sombras de detalle.
// `foliage` hace que se desvanezca junto a la cámara. `glow` enciende las zonas
// de neón de la textura (pantallas, carteles, ojos) con esa intensidad.
export const MODELS = {
  crate: {},
  stone_block: {},
  pod: { yaw: Math.PI / 2 },
  rock_grey: {},
  rock_sand: {},
  rock_snow: {},
  tree_oak: { foliage: true },
  tree_pine: { foliage: true },
  tree_pine_snow: { foliage: true },
  tree_birch: { foliage: true },
  tree_maple: { foliage: true },
  tree_spruce: { foliage: true },
  tree_dead: { foliage: true },
  tree_acacia: { foliage: true },
  tree_fir_snow: { foliage: true },
  palm: { foliage: true },
  cactus: { foliage: true },
  bush: { shadow: false, foliage: true },
  flowers: { shadow: false },
  barrier: {},
  container: {},
  solar_panel: {},
  pickup_ammo: {},
  pickup_shield: {},
  pickup_med: {},
  pickup_mats: {},
  gun_rifle: { yaw: Math.PI },
  gun_shotgun: { yaw: Math.PI },
  gun_smg: { yaw: Math.PI },
  gun_sniper: { yaw: Math.PI },
  build_tool: { yaw: Math.PI },
  // Chatarra tecnológica repartida por la isla (js/world.js).
  deco_mech: {},
  deco_dish: {},
  deco_rack: { glow: 2.0 },
  deco_generator: {},
  deco_car: {},
  deco_billboard: { yaw: Math.PI / 2, glow: 2.6, flicker: true }, // el panel, a lo largo de X
  deco_spool: {},
  deco_tower: {}, // la base queda hacia +Z y la punta caída hacia -Z
  deco_scrap: { shadow: false },
  deco_terminal: { glow: 2.0, flicker: true },
  // Mobiliario y remates ciberpunk de la v0.7 (js/structures.js). Los alargados
  // llevan `yaw` para que su eje largo quede en X; la farola, con el brazo hacia -X.
  cy_sign_tall: { glow: 3.0, flicker: true, shadow: false },
  cy_sign_wide: { yaw: Math.PI / 2, glow: 3.0, shadow: false },
  cy_vending: { glow: 2.4 },
  cy_lamp: { yaw: Math.PI / 2, glow: 2.6 },
  cy_kiosk: { glow: 2.4, flicker: true },
  cy_ac: { yaw: Math.PI / 2 },
  cy_stall: { yaw: Math.PI / 2, glow: 2.0 },
  cy_cart: { yaw: Math.PI / 2, glow: 2.0 },
  cy_transformer: { yaw: Math.PI / 2, glow: 2.0 },
  cy_dumpster: { yaw: Math.PI / 2 },
  cy_radome: { glow: 1.8 },
  cy_tank: {},
  cy_screen: { yaw: Math.PI / 2, glow: 2.8, flicker: true },
  cy_hovercar: { glow: 1.6 },
  cy_booth: { glow: 2.2 },
  cy_pipes: { yaw: Math.PI / 2, glow: 1.6 },
  cy_barrier: { yaw: Math.PI / 2, glow: 2.2 },
  cy_holo: { glow: 3.0, flicker: true },
  cy_crates: { glow: 1.8 },
  cy_tree: { yaw: Math.PI / 2, glow: 2.2 },
  // Máquinas sin bando (js/npcs.js): el morro y el cañón miran a -Z. Si alguna
  // sale de lado o de espaldas, se corrige aquí con `yaw` (en cuartos de vuelta).
  npc_drone: { yaw: Math.PI / 2, glow: 3.5 },
  npc_dog: { yaw: 0, glow: 3.5 },
};

export const TEXTURES = [
  'grass', 'forest_floor', 'sand', 'snow', 'rock', 'dirt',
  'wall_ivory', 'metal_dark', 'metal_painted', 'sandstone', 'stone_ruin', 'wood_planks', 'asphalt', 'concrete_dark',
  // v0.7: chapa remachada, pared de contenedor (gris, para teñir), losas mojadas,
  // rejilla de acero y fachada nocturna con ventanas (mapa de color y de luz).
  'panels', 'container', 'pavement', 'grating', 'facade',
];

// Atlas de imágenes sobre negro que no se repiten: se cargan sin espejo.
//   neon_signs: 4 × 4 iconos de neón · holo_ads: 4 anuncios holográficos en columna
export const ATLASES = ['neon_signs', 'holo_ads'];

export const SOUNDS = [
  'step_grass', 'step_sand', 'step_snow', 'step_concrete', 'step_wood', 'step_metal', 'step_wet',
  'jump', 'land', 'slide', 'mantle', 'reload_out', 'reload_in', 'shell_insert', 'bolt_action', 'dry_fire', 'weapon_switch',
  'shot_shotgun', 'shot_sniper',
  'hit_body', 'hit_head', 'kill', 'hurt_2', 'shield_break', 'low_health',
  'impact_dirt', 'impact_metal', 'impact_energy', 'whiz', 'build_place', 'build_break',
  'pickup_ammo', 'pickup_shield', 'pickup_heal', 'pickup_mats', 'pod_open', 'item_drop', 'use_shield', 'use_repair',
  'zone_alarm', 'zone_burn', 'thunder_1', 'thunder_2', 'win', 'lose', 'ui_click', 'ui_deny', 'match_start',
  'shield_hit', 'shield_down', 'land_heavy', 'thruster', 'overheat',
  'drone_shot', 'dog_bark', 'dog_bite', 'dog_run', 'npc_destroy',
  'drone_hum', 'wind_fall',
  // Lluvia y ciudad: dos lechos de lluvia (al aire libre y bajo cubierta), el
  // rumor grave de la ciudad, el zumbido de los neones, truenos lejanos, vapor
  // y chispazos. Ninguno contiene fauna, voces ni tonos musicales.
  'rain_bed', 'rain_roof', 'city_hum', 'neon_buzz', 'thunder_far_1', 'thunder_far_2', 'steam_vent', 'elec_spark',
];

// Deja la malla en una caja unidad con la base en y = 0 y centrada en XZ.
// Así `escala = tamaño final en metros`, igual que los bloques del mapa;
// `size` conserva las proporciones originales para no deformar al colocar.
const FOLIAGE_TINT = new THREE.Color(0x8f9cab);
export function prepareModel(root, { yaw = 0, shadow = true, foliage = false, glow = 0, flicker = false } = {}, name = '') {
  root.updateMatrixWorld(true);
  const parts = [], box = new THREE.Box3(), turn = new THREE.Matrix4().makeRotationY(yaw);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const geometry = o.geometry.clone().applyMatrix4(o.matrixWorld).applyMatrix4(turn);
    geometry.computeBoundingBox();
    box.union(geometry.boundingBox);
    const src = Array.isArray(o.material) ? o.material[0] : o.material;
    // Mojado por la lluvia: algo más pulido que en seco, para que recoja los reflejos de neón.
    const material = new THREE.MeshStandardMaterial({ map: src.map || null, color: src.map ? 0xffffff : src.color, roughness: foliage ? 0.7 : 0.6, metalness: foliage ? 0 : 0.08 });
    if (material.map) material.map.anisotropy = 4;
    // De noche el follaje no puede brillar más que el suelo: se baja y se enfría un punto.
    if (foliage) { material.color.multiply(FOLIAGE_TINT); nearFade(material); }
    if (glow) neonGlow(material, glow, flicker);
    // Se reutilizan en todas las partidas: no se liberan al acabar una.
    keep(geometry); keep(material); keep(material.map);
    parts.push({ geometry, material });
  });
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  const fit = new THREE.Matrix4().makeScale(1 / size.x, 1 / size.y, 1 / size.z)
    .multiply(new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z));
  for (const p of parts) {
    p.geometry.applyMatrix4(fit);
    p.geometry.computeBoundingBox();
    p.geometry.computeBoundingSphere();
    p.geometry.userData.noShadow = !shadow;
    p.geometry.userData.model = name; // para el descarte por distancia (js/cull.js)
  }
  return { parts, size };
}

// Cada GLB trae su propia textura de 2048 px: sin comprimir y con mipmaps son
// unos 22 MB de memoria gráfica por modelo, más de 1 GB entre todos. Se
// reducen al cargar: `tier` es el lado máximo del nivel de calidad (QUALITY.texture);
// las armas, que se ven de cerca, no bajan de 1024, y el atrezo pequeño y los
// objetos del suelo se quedan en la mitad.
export function textureLimit(name = '', tier = 1024) {
  if (/^gun_/.test(name)) return Math.max(1024, tier);
  return batchReach(name) === CULL.SMALL || /^pickup_/.test(name) ? Math.max(256, tier / 2) : tier;
}

// Reduce los mapas de color de un modelo recién cargado a `limit` px de lado.
// Devuelve cuántos cambió. Si el navegador no puede, se quedan como venían.
export async function shrinkMaps(root, limit) {
  const maps = new Set();
  root.traverse((o) => {
    for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) if (m.map?.image) maps.add(m.map);
  });
  let changed = 0;
  for (const map of maps) {
    const image = map.image, side = Math.max(image.width || 0, image.height || 0);
    if (!(side > limit)) continue;
    const w = Math.max(1, Math.round(image.width * limit / side)), h = Math.max(1, Math.round(image.height * limit / side));
    try {
      let small = null;
      if (typeof createImageBitmap === 'function') {
        // Mismas opciones que el cargador: sin voltear, sin premultiplicar y sin convertir el color.
        small = await createImageBitmap(image, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      } else if (typeof document !== 'undefined') {
        small = document.createElement('canvas');
        small.width = w; small.height = h;
        small.getContext('2d').drawImage(image, 0, 0, w, h);
      }
      if (!small) continue;
      map.image = small;
      map.needsUpdate = true;
      image.close?.(); // libera ya la imagen grande
      changed++;
    } catch (error) { console.warn('No se pudo reducir una textura:', error); }
  }
  return changed;
}

// Música: no entra en la carga inicial; `Sfx` la pide cuando hace falta.
export const MUSIC_TRACKS = { menu: 'menu_music', game: 'game_music_1', final: 'game_music_2' };

// Versión Bravo: geometría procedural optimizada sin depender de .glb externos.
// En tu versión Alfa local con los modelos en assets/models/, cambia esto a true.
const LOAD_GLB_MODELS = false;

export class Assets {
  constructor(base = 'assets/') {
    this.base = base;
    this.models = {};
    this.textures = {};
    this.audio = {};
    this.failed = [];
    this.tints = new Map();
    this.textureSize = 1024; // lado máximo de las texturas de los modelos (QUALITY.texture)
  }

  model(name) { return this.models[name] || null; }

  // Tamaño final que conserva las proporciones del modelo para una altura dada.
  natural(name, height) {
    const s = this.models[name].size;
    return [s.x / s.y * height, height, s.z / s.y * height];
  }

  // Las mismas piezas con el material teñido; un material por color.
  tinted(name, hex) {
    const key = `${name}:${hex}`;
    if (!this.tints.has(key)) {
      this.tints.set(key, this.models[name].parts.map((p) => {
        const material = keep(clonePatched(p.material));
        material.color.setHex(hex);
        return { geometry: p.geometry, material };
      }));
    }
    return this.tints.get(key);
  }

  async load(onProgress = () => {}) {
    const gltf = LOAD_GLB_MODELS ? new (await import('../vendor/addons/loaders/GLTFLoader.js')).GLTFLoader() : null;
    const textures = new THREE.TextureLoader();
    const total = (LOAD_GLB_MODELS ? Object.keys(MODELS).length : 0) + TEXTURES.length + ATLASES.length + SOUNDS.length;
    let done = 0;
    const track = (label, promise) => promise
      .catch((error) => { this.failed.push(label); console.warn(`No se pudo cargar ${label}:`, error); })
      .finally(() => onProgress(++done / total));

    const jobs = [];
    if (LOAD_GLB_MODELS && gltf) {
      for (const [name, options] of Object.entries(MODELS)) {
        jobs.push(track(`modelo ${name}`, fetch(`${this.base}models/${name}.glb`).then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.arrayBuffer();
          const head = new Uint8Array(data, 0, Math.min(4, data.byteLength));
          const isGlb = head.length === 4 && head[0] === 0x67 && head[1] === 0x6c && head[2] === 0x54 && head[3] === 0x46;
          if (!isGlb) throw new Error('GLB pendiente');
          const file = await gltf.parseAsync(data, `${this.base}models/`);
          await shrinkMaps(file.scene, textureLimit(name, this.textureSize));
          this.models[name] = prepareModel(file.scene, options, name);
        })));
      }
    }
    for (const name of TEXTURES) {
      jobs.push(track(`textura ${name}`, textures.loadAsync(`${this.base}textures/${name}.jpg`).then((texture) => {
        texture.colorSpace = THREE.SRGBColorSpace;
        // El reflejo en cada repetición oculta las juntas de una textura que no sea perfectamente continua.
        texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
        texture.anisotropy = 8;
        this.textures[name] = keep(texture);
      })));
    }
    for (const name of ATLASES) {
      jobs.push(track(`atlas ${name}`, textures.loadAsync(`${this.base}textures/${name}.jpg`).then((texture) => {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.anisotropy = 4;
        this.textures[name] = keep(texture);
      })));
    }
    for (const name of SOUNDS) {
      jobs.push(track(`sonido ${name}`, fetch(`${this.base}audio/${name}.mp3`).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      }).then((data) => { this.audio[name] = data; })));
    }
    await Promise.all(jobs);
    return this;
  }
}
