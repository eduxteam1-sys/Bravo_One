// Rivales controlados por la máquina.
import * as THREE from 'three';
import { Body, moveBody, canFit } from './physics.js';
import { Character } from './character.js';
import { WEAPONS, movePenalty } from './weapons.js';
import { clamp, damp, wrapAngle, ARENA } from './util.js';
import { shoot, spreadDir } from './combat.js';
import { COST } from './build.js';
import { newDrop, stepDrop } from './drop.js';
import { DIFFICULTIES, getDifficulty } from './difficulty.js';
import { accentFor, bodyFor, visorFor, glowLevel } from './palette.js';

// Un indicativo distinto para cada rival: las bajas del registro no se confunden.
export const BOT_NAMES = [
  'KRONO-7', 'VEGA', 'ÁTOMO', 'LINCE', 'NÉBULA', 'TALOS', 'ORCA', 'FARO', 'ZINC', 'DELTA', 'RAYO', 'ÓNIX', 'COBRE',
  'MIRLO', 'BRISA', 'QUASAR', 'HELIO', 'NOVA', 'ÍCARO', 'BORA', 'KAPPA', 'SÍLEX', 'TITÁN', 'ECO', 'PRISMA', 'AURA',
  'ARGÓN', 'BÓREAS', 'CIERZO', 'DRACO', 'ÉBANO', 'FÉNIX', 'GRAFO', 'HIDRA', 'IRIS', 'JASPE', 'KIRA', 'LUMEN', 'MAGMA',
  'NIMBO', 'ÓPALO', 'PÓLUX', 'CUARZO', 'RUNA', 'SIGMA', 'TUNDRA', 'UMBRA', 'VÉRTICE', 'WOLFRAMIO', 'XENÓN', 'YUNQUE', 'ZAFIRO',
  'ACERO', 'ALCOR', 'ALFA', 'ALUD', 'AMBAR', 'ANDRA', 'ANTARES', 'APOLO', 'ARCO', 'ARIES', 'ASTRA', 'AUSTRO',
  'AXIÓN', 'AZUR', 'BALTO', 'BETA', 'BISMUTO', 'CENIT', 'CERIO', 'CICLÓN', 'CIRRUS', 'CROMO', 'DORSAL', 'DUNA',
  'ELARA', 'ERIS', 'ESTELA', 'FERRUM', 'FUGAZ', 'GAMMA', 'GÉMINIS', 'HALO', 'ION', 'JUNO', 'KAIRÓS', 'LÁSER',
  'LYRA', 'MIZAR', 'NEXO', 'NIQUEL', 'OBSIDIA', 'OMEGA', 'ORIÓN', 'PLASMA', 'RADÓN', 'SIRIO', 'VULCANO', 'ZEUS',
];
const NAMES = BOT_NAMES;
const KINDS = ['rifle', 'smg', 'shotgun', 'rifle', 'smg', 'sniper', 'smg', 'rifle']; // uno de cada ocho es francotirador
export const MAX_HUNTERS = DIFFICULTIES.normal.maxPlayerAttackers; // referencia del nivel Normal

// Nivel de detalle: con 99 rivales, los lejanos o fuera de cámara piensan y se
// animan menos. Distancias a la cámara, en metros.
export const LOD = {
  ANIM: 150,      // más lejos no se anima (con la mira telescópica, ANIM_SCOPE)
  ANIM_SCOPE: 420,
  ANIM_HALF: 60,  // más lejos se anima un fotograma sí y otro no
  SIM_HALF: 140,  // fuera de cámara y más lejos: toda la lógica a media frecuencia
  THINK_FAR: 90,  // más lejos decide con menos frecuencia
  SHADOW: 80,     // fuera de cámara pero cerca sigue dibujándose: su sombra puede verse
  CAST: 45,       // más lejos no proyecta sombra real (queda la de contacto, js/shadows.js)
  FX: 220,        // más lejos no hay fogonazo completo ni explosión
  FLASH: 320,     // hasta aquí un disparo deja al menos un destello: de noche orienta
  PLAIN: 170,     // más lejos se apagan las piezas luminosas; queda un punto de su color (FX.updateActors)
  DYING: 120,     // más cerca y a la vista, el rival se derrumba un instante antes de estallar
  CASING: 30,     // más cerca saltan casquillos
};
export const DYING_TIME = 0.34; // s que dura el derrumbe
const ALERT_TIME = 0.6;         // s que el visor brilla de más al fijar un objetivo
const sq = (v) => v * v;

// Daño entre rivales (el jugador recibe siempre BOT_VS_PLAYER, le apuntaran o no). Con la isla
// llena se hacen más daño, para que el recuento baje pronto; con pocos en pie
// se hacen menos y es la tormenta la que decide el final.
export const BOT_VS_PLAYER = DIFFICULTIES.normal.playerDamage;
export const BOT_VS_NPC = 0.05; // contra drones y sabuesos: se defienden, pero tardan en quitárselos de encima
export function botDamageScale(alive) {
  return 0.04 + 0.1 * clamp((alive - 14) / 24, 0, 1);
}
// El factor lo decide a quién alcanza la bala, no a quién se apuntaba: un
// sabueso que se cruza no recibe el daño pensado para el jugador, ni al revés.
export const botHitScale = (victim, alive, difficulty = DIFFICULTIES.normal) => (victim.isPlayer ? difficulty.playerDamage : victim.npc ? BOT_VS_NPC : botDamageScale(alive));
export const SNIPER_AIM = DIFFICULTIES.normal.sniperAim; // referencia del nivel Normal
export const SNIPER_SNAP = 0.5; // contra una máquina sin bando, que se le echa encima

const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3(), _m = new THREE.Vector3();
const _sphere = new THREE.Sphere();
const _cand = [null, null, null], _score = [0, 0, 0]; // mejores candidatos de think()
const _steer = { x: 0, z: 0, dive: 0, brake: false };
// Estado de animación y origen del sonido, reutilizados: nada de objetos nuevos por fotograma.
const _pose = {
  speed: 0, fwd: 0, strafe: 0, grounded: true, vy: 0, jump: 0, crouch: false, slide: false, sprint: false,
  pitch: 0, kick: 0, reloadT: -1, build: false, drop: 0,
};
const _where = { x: 0, y: 0, z: 0 };
const targetable = (actor) => actor?.alive && !actor.flying && !actor.drop;

export class Bot {
  constructor(game, i, spawn) {
    this.game = game;
    this.difficulty = getDifficulty(game.difficulty?.id);
    this.isPlayer = false;
    this.index = i;
    this.name = NAMES[i % NAMES.length];
    this.body = new Body(spawn.x, spawn.y ?? game.world.groundHeight?.(spawn.x, spawn.z) ?? 0, spawn.z);
    this.yaw = Math.random() * 6.28;
    this.pitch = 0;
    this.health = 100;
    this.shield = [0, 25, 50][i % 3];
    this.alive = true;
    this.kills = 0;
    this.mats = 120;
    this.def = WEAPONS[KINDS[i % KINDS.length]];
    this.mag = this.def.mag;
    this.reloadT = -1;
    this.cooldown = 0;
    this.burst = Math.max(1, Math.round(3 * this.difficulty.burstScale));
    this.burstPause = 0;
    this.kick = 0;
    this.skill = (0.8 + Math.random() * 0.5) * this.difficulty.errorScale; // menos error = mejor puntería
    this.shotAlive = 0;
    this.hitScale = (victim) => botHitScale(victim, this.shotAlive, this.difficulty);

    // Paleta cálida (js/palette.js): el jugador es el único cian de la isla.
    const accent = accentFor(i);
    this.char = new Character({ body: bodyFor(i), accent, visor: visorFor(accent), assets: game.assets, gunShadow: false });
    this.char.addGun(this.def.kind);
    this.char.setGun(this.def.kind);
    game.scene.add(this.char.root);

    this.target = null;
    this.visible = false;       // línea de visión despejada con el objetivo
    this.blockPiece = false;    // tapado solo por una placa ajena
    this.seenT = 0;
    this.react = 0;
    this.dest = null;
    this.destT = 0;
    this.strafe = 1;
    this.strafeT = 0;
    this.thinkT = 0.04 + ((i * 0.61803398875) % 1) * 0.32;
    this.stuckT = 0;
    this.avoidT = 0;
    this.avoidDir = 1;
    this.probeT = Math.random() * 0.12; // el sondeo de obstáculos no es por fotograma
    this.jumpKind = 1;
    this.camD2 = 0;     // distancia² a la cámara, para el nivel de detalle
    this.inView = true;
    this.plain = false;
    this.simDt = 0;     // tiempo acumulado en los fotogramas que se salta
    this.animDt = 0;
    this.jumpNext = false;
    this.crouch = false;
    this.crouchT = 2 + Math.random() * 4;
    this.wallCd = 0;
    this.rampCd = 0;
    this.climb = 0;
    this.lastHitBy = null;
    this.aimT = 0;      // tiempo apuntando sin moverse (francotiradores)
    this.glintT = 0;
    this.lockT = 0;     // tiempo con el objetivo actual a la vista: afina la puntería
    this.truce = this.difficulty.truceMin + Math.random() * this.difficulty.truceRange;
    this.drop = null;   // lanzamiento inicial (ver drop.js)
    this.landing = null;
    this.dropDive = 0;
    this.unposed = false; // terminó el lanzamiento fuera de plano: le falta un fotograma de animación
    this.alertT = 0;      // el visor brilla de más un instante al fijar un objetivo: avisa a quien lo mira
    this.dying = 0;       // s que le quedan de derrumbe antes de estallar
  }

  // Empieza en el aire en (x, y, z) y cae hacia `landing`; cada uno pica a su
  // manera, así que no tocan suelo todos a la vez.
  startDrop(x, y, z, landing) {
    const b = this.body;
    b.x = x; b.y = y; b.z = z;
    b.vx = b.vy = b.vz = 0;
    b.grounded = false;
    this.drop = newDrop();
    this.drop.height = y;
    this.landing = landing;
    this.dropDive = 0.15 + Math.random() * 0.75;
    this.yaw = Math.atan2(-(landing.x - x), -(landing.z - z));
  }

  updateDrop(dt) {
    const g = this.game, b = this.body, d = this.drop, ch = this.char, to = this.landing;
    const cam = g.camera.position;
    const camD2 = this.camD2 = sq(b.x - cam.x) + sq(b.y - cam.y) + sq(b.z - cam.z);
    _sphere.center.set(b.x, b.y + 0.9, b.z); _sphere.radius = 1.8;
    const inView = this.inView = g.frustum ? g.frustum.intersectsSphere(_sphere) : true;

    // Se dirige a su punto de aterrizaje; lejos de él cae plano para llegar, encima pica.
    const dx = to.x - b.x, dz = to.z - b.z, dist = Math.hypot(dx, dz);
    const k = dist > 0.01 ? Math.min(1, dist / 5) / dist : 0;
    _steer.x = dx * k; _steer.z = dz * k;
    _steer.dive = dist > 9 ? 0.1 : this.dropDive;
    _steer.brake = false;
    if (dist > 3) this.yaw += clamp(wrapAngle(Math.atan2(-dx, -dz) - this.yaw), -3 * dt, 3 * dt);
    const landed = stepDrop(b, d, g.world, dt, _steer);
    const near = camD2 < sq(LOD.FX);
    if (landed) {
      this.drop = null;
      this.thinkT = 0.04 + ((this.index * 0.61803398875) % 1) * 0.36;
      if (near) {
        g.fx.dust(b.x, b.y, b.z, g.world.surfaceAt(b), 8, 1.1);
        g.sfx.at('land_heavy', b.x, b.y, b.z, 0.8, 34, { every: 0.12, jitter: 0.08 });
      }
    } else if (near && inView && ((g.frame + this.index) & 3) === 0) {
      // Estela: se ve desde el aire dónde va a caer cada rival.
      g.fx.spark(b.x, b.y + 0.9, b.z, 0, d.phase === 'brake' ? -5 : 2, 0, ch.accent, d.phase === 'brake' ? 0.1 : 0.07, 0.35, 0);
    }

    ch.root.position.set(b.x, b.y, b.z);
    ch.root.rotation.y = this.yaw;
    ch.root.visible = inView;
    const plain = camD2 > sq(LOD.PLAIN);
    if (plain !== this.plain) { this.plain = plain; ch.setPlain(plain); }
    // De lejos la postura apenas se distingue: se anima uno de cada cuatro fotogramas.
    this.animDt += dt;
    if (!inView || (camD2 > sq(LOD.ANIM_HALF) && !landed && ((g.frame + this.index) & 3))) {
      if (this.animDt > 0.2) this.animDt = 0.2;
      return;
    }
    const adt = this.animDt;
    this.animDt = 0;
    const s = _pose;
    s.speed = s.fwd = s.strafe = s.jump = s.pitch = s.kick = 0;
    s.crouch = s.slide = s.sprint = s.build = false;
    s.grounded = landed; s.vy = Math.max(b.vy, -8.8); s.reloadT = -1;
    s.drop = landed ? 0 : d.phase === 'brake' ? 2 : 1;
    ch.update(adt, s);
  }

  los(a) {
    const b = this.body, t = a.body;
    const ox = b.x, oy = b.y + (this.crouch ? 1.0 : 1.5), oz = b.z;
    const dx = t.x - ox, dy = t.y + t.h * 0.65 - oy, dz = t.z - oz;
    const dist = Math.hypot(dx, dy, dz) || 0.001;
    const hit = this.game.world.raycast(ox, oy, oz, dx / dist, dy / dist, dz / dist, dist - 0.2);
    if (!hit) return 1;
    const piece = hit.collider && hit.collider.piece;
    return piece && piece.owner !== this ? 2 : 0;
  }

  think() {
    const g = this.game, b = this.body, tuning = this.difficulty;
    if (this.target && (!targetable(this.target) || (!this.visible && this.seenT > tuning.pursuitMemory))) {
      if (targetable(this.target)) { this.dest = { x: this.target.body.x, z: this.target.body.z }; this.destT = 6; }
      this.target = null; this.visible = this.blockPiece = false;
      this.lockT = this.aimT = 0;
    }
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    let best = null, n = 0, hunters = -1, player = null, previousLos = 0;
    // De noche, con lluvia y niebla, los rivales tampoco ven tan lejos (js/mood.js).
    const sight = Math.min(this.def.sight * tuning.sightScale * (g.sightK ?? 1), g.visibility ?? Infinity);
    for (const a of g.actors) {
      if (a === this || !targetable(a)) continue; // en vuelo o cayendo no se le ataca
      const dx = a.body.x - b.x, dz = a.body.z - b.z, d2 = dx * dx + dz * dz;
      const range = a.isPlayer ? sight : Math.min(60, sight * 0.6);
      if (d2 > range * range) continue; // descartar los lejanos sin raíz cuadrada ni rayos
      const d = Math.sqrt(d2);
      // Las máquinas sin bando solo importan si amenazan: encima, a por él o tras un golpe.
      if (a.npc && a !== this.lastHitBy && a.target !== this && d > 12) continue;
      const facing = (dx * fx + dz * fz) / (d || 1) > -0.2;
      if (!facing && d > 10 && a !== this.lastHitBy) continue;
      // Con 99 rivales no pueden ir todos a por el jugador: como mucho unos pocos
      // lo acosan a la vez, salvo que lo tengan encima o que él les haya disparado.
      if (a.isPlayer && a !== this.target && a !== this.lastHitBy && d > 12) {
        if (hunters < 0) {
          hunters = 0;
          for (const o of g.bots) {
            if (o !== this && targetable(o) && o.target === a &&
                (o.visible || o.seenT <= (o.difficulty?.pursuitMemory ?? tuning.pursuitMemory))) hunters++;
          }
        }
        const limit = Math.max(1, tuning.maxPlayerAttackers - ((g.matchT ?? g.time) < 30 ? 1 : 0));
        if (hunters >= limit) continue; // el arranque es más tranquilo
      }
      // Se guardan los tres mejores por puntuación y solo a esos se les traza
      // la línea de visión: tres rayos como mucho en lugar de uno por rival.
      const score = d * (a.isPlayer ? tuning.playerPriority : a.npc ? 1.4 : 1) * (a === this.target ? 0.7 : 1);
      if (a.isPlayer) player = a;
      if (n === 3 && score >= _score[2]) continue;
      let k = n < 3 ? n++ : 2;
      while (k > 0 && _score[k - 1] > score) { _cand[k] = _cand[k - 1]; _score[k] = _score[k - 1]; k--; }
      _cand[k] = a; _score[k] = score;
    }
    // El jugador nunca se queda sin comprobar por tener tres rivales más cerca.
    if (player && n === 3 && _cand[0] !== player && _cand[1] !== player) _cand[2] = player;
    for (let i = 0; i < n; i++) {
      if (!best) {
        const line = this.los(_cand[i]);
        if (_cand[i] === this.target) previousLos = line;
        if (line === 1) best = _cand[i];
      }
      _cand[i] = null;
    }
    if (best) {
      if (best !== this.target) { this.react = tuning.reactionMin + Math.random() * tuning.reactionRange; this.lockT = 0; this.aimT = 0; this.alertT = ALERT_TIME; }
      this.target = best;
      this.visible = true;
      this.blockPiece = false;
      this.seenT = 0;
    } else if (this.target) {
      this.visible = false;
      this.blockPiece = targetable(this.target) && previousLos === 2;
      if (!targetable(this.target) || this.seenT > tuning.pursuitMemory) {
        if (targetable(this.target)) { this.dest = { x: this.target.body.x, z: this.target.body.z }; this.destT = 6; }
        this.target = null;
        this.blockPiece = false;
        this.lockT = this.aimT = 0;
      }
    }
  }

  pickDest() {
    const z = this.game.zone, r = Math.max(4, Math.min(z.radius, z.nextRadius + 20) * 0.85);
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * 6.28, d = Math.sqrt(Math.random()) * r;
      const x = clamp(z.x + Math.cos(a) * d, -ARENA + 6, ARENA - 6), zz = clamp(z.z + Math.sin(a) * d, -ARENA + 6, ARENA - 6);
      if (this.game.world.isFree(x, zz, 1)) { this.dest = { x, z: zz }; break; }
    }
    if (!this.dest) this.dest = { x: z.x, z: z.z };
    this.destT = 14;
  }

  update(dt) {
    if (!this.alive) { if (this.dying > 0) this.updateDying(dt); return; }
    if (this.drop) { this.updateDrop(dt); return; }
    const g = this.game, b = this.body, world = g.world, tuning = this.difficulty;
    // Ni la cadencia de pensamiento ni el LOD deben mantener un objetivo muerto o en vuelo.
    if (this.target && !targetable(this.target)) {
      this.target = null; this.visible = this.blockPiece = false;
      this.lockT = this.aimT = 0;
      this.thinkT = Math.min(this.thinkT, 0.04 + ((this.index * 0.61803398875) % 1) * 0.12);
    }

    // Nivel de detalle según la cámara.
    const cam = g.camera.position;
    const camD2 = this.camD2 = sq(b.x - cam.x) + sq(b.y - cam.y) + sq(b.z - cam.z);
    _sphere.center.set(b.x, b.y + 0.9, b.z); _sphere.radius = 1.6;
    const inView = this.inView = g.frustum ? g.frustum.intersectsSphere(_sphere) : true;
    // Lejos y fuera de plano: toda la lógica un fotograma sí y otro no, con el
    // paso doble (solo en el suelo: una caída no se alarga para no atravesar nada).
    if (!inView && camD2 > sq(LOD.SIM_HALF) && b.grounded && this.simDt === 0 && ((g.frame + this.index) & 1)) {
      this.simDt = dt;
      return;
    }
    dt = Math.min(dt + this.simDt, 1 / 15);
    this.simDt = 0;

    this.cooldown -= dt; this.wallCd -= dt; this.rampCd -= dt; this.climb -= dt; this.destT -= dt;
    this.seenT += dt;
    if (this.visible) this.lockT += dt;
    this.kick = Math.max(0, this.kick - dt * 9);
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = camD2 > sq(LOD.THINK_FAR) ? 0.55 + Math.random() * 0.3 : 0.2 + Math.random() * 0.1;
      this.think();
    }

    let wx = 0, wz = 0, speed = 0, wantJump = this.jumpNext;
    this.jumpNext = false;
    const zone = g.zone;
    const zx = zone.x - b.x, zz = zone.z - b.z, zd = Math.hypot(zx, zz) || 0.001;
    const outside = zd > zone.radius - 4;
    const t = this.target;

    if (t && t.alive) {
      const dx = t.body.x - b.x, dz = t.body.z - b.z;
      const dist = Math.hypot(dx, dz) || 0.001;
      const dy = t.body.y + t.body.h * 0.6 - (b.y + 1.45);
      const wantYaw = Math.atan2(-dx, -dz);
      this.yaw += clamp(wrapAngle(wantYaw - this.yaw), -tuning.turnRate * dt, tuning.turnRate * dt);
      this.pitch = damp(this.pitch, Math.atan2(dy, dist), 10, dt);

      const nx = dx / dist, nz = dz / dist;
      const ideal = this.def.ideal * tuning.idealRangeScale;
      let radial = dist > ideal + 3 ? 1 : dist < ideal - 3 ? -0.8 : 0;
      this.strafeT -= dt;
      if (this.strafeT <= 0) {
        this.strafeT = 0.6 + Math.random() * 1.3;
        this.strafe = Math.random() < 0.15 ? 0 : Math.random() < 0.5 ? -1 : 1;
      }
      let strafe = this.strafe;

      // En modo construcción: rampa para alcanzar a quien está más alto.
      if (g.build && !t.npc && t.body.y - b.y > 2.2 && dist < 16 && b.grounded) {
        if (this.rampCd <= 0 && this.mats >= COST) {
          const pl = g.build.computePlacement('ramp', b.x, b.y, b.z, wantYaw, 0, b.ramp);
          if (pl.valid) { g.build.place(pl, this); this.mats -= COST; this.climb = 1.6; }
          this.rampCd = 0.8;
        }
      }
      if (this.climb > 0) { radial = 1; strafe = 0; }

      wx = nx * radial - nz * strafe * 0.9;
      wz = nz * radial + nx * strafe * 0.9;

      // El francotirador se planta, se agacha y apunta: un destello rojo en su
      // mira avisa de que está a punto de disparar.
      const sniping = !!this.def.scope && this.visible && dist > 16 && dist < this.def.botRange && this.climb <= 0;
      if (sniping) {
        wx = wz = 0;
        this.crouch = true;
        this.aimT += dt;
        this.glintT -= dt;
        if (this.glintT <= 0 && this.aimT > 0.35 && t.isPlayer) {
          this.glintT = 0.1;
          this.char.muzzleWorld(_m);
          g.fx.glint(_m.x, _m.y + 0.12, _m.z);
        }
      } else {
        // A una máquina que se le echa encima no puede plantarse a apuntar: le
        // dispara sobre la marcha tras encararla un instante.
        if (this.def.scope && t.npc && this.visible) this.aimT += dt; else this.aimT = 0;
        this.crouchT -= dt;
        if (this.crouchT <= 0) {
          this.crouch = !this.crouch && dist > 14 && Math.random() < 0.5;
          this.crouchT = this.crouch ? 1 + Math.random() * 1.5 : 2 + Math.random() * 4;
        }
      }
      speed = this.crouch ? 2.6 : 5;
      if (b.grounded && !this.crouch && Math.random() < 0.22 * dt) wantJump = true;
      this.tryShoot(dt, t, dist, wantYaw);
    } else {
      this.crouch = false;
      this.aimT = 0;
      if (!this.dest || this.destT <= 0 || Math.hypot(this.dest.x - b.x, this.dest.z - b.z) < 2.5) this.pickDest();
      wx = this.dest.x - b.x; wz = this.dest.z - b.z;
      speed = 5.4;
      this.pitch = damp(this.pitch, 0, 6, dt);
      if (this.reloadT >= 0) this.tickReload(dt);
      else if (this.mag < this.def.mag * 0.5) this.reloadT = 0;
      if (this.seenT > 6 && !outside) this.health = Math.min(100, this.health + 4 * dt); // se repara fuera de combate
    }

    if (outside) { wx = zx / zd; wz = zz / zd; speed = 7.5; this.crouch = false; }

    const wl = Math.hypot(wx, wz);
    if (wl > 0.01) { wx /= wl; wz /= wl; } else speed = 0;

    // Esquivar obstáculos
    if (this.avoidT > 0) {
      this.avoidT -= dt;
      const a = this.avoidDir * 1.25, c = Math.cos(a), s = Math.sin(a);
      const x = wx * c - wz * s; wz = wx * s + wz * c; wx = x;
    } else if (speed > 0 && b.grounded && (this.probeT -= dt) <= 0) {
      this.probeT = 0.12; // a 7,5 m/s avanza 0,9 m entre sondeos: menos que el alcance del rayo
      const hit = world.raycast(b.x, b.y + 0.5, b.z, wx, 0, wz, 1.5);
      if (hit && hit.kind === 'box') {
        const top = hit.collider.max ? hit.collider.max.y - b.y : 99;
        if (top < 1.4) wantJump = true;
        else { this.avoidT = 0.45 + Math.random() * 0.4; this.avoidDir = Math.random() < 0.5 ? -1 : 1; }
      }
    }
    if (!(t && t.alive) && speed > 0) {
      this.yaw += clamp(wrapAngle(Math.atan2(-wx, -wz) - this.yaw), -5 * dt, 5 * dt);
    }

    // Movimiento
    const stand = !this.crouch;
    if (stand && b.h < 1.8 && !canFit(b, world, 1.8)) this.crouch = true;
    b.h = this.crouch ? 1.15 : 1.8;
    if (b.grounded) {
      const tx = wx * speed, tz = wz * speed, ex = tx - b.vx, ez = tz - b.vz, e = Math.hypot(ex, ez), a = 40 * dt;
      if (e <= a) { b.vx = tx; b.vz = tz; } else { b.vx += (ex / e) * a; b.vz += (ez / e) * a; }
      if (wantJump && !this.crouch) { b.vy = 8.6; this.jumpKind = Math.hypot(b.vx, b.vz) > 5.2 ? 2 : 1; } // a la carrera, zancada
    }
    b.vy = Math.max(-45, b.vy - (b.vy > 0 ? 24 : 32) * dt);
    const px = b.x, pz = b.z;
    moveBody(b, world, dt);
    const moved = Math.hypot(b.x - px, b.z - pz);
    if (speed > 1 && moved < speed * dt * 0.25) this.stuckT += dt; else this.stuckT = Math.max(0, this.stuckT - dt * 2);
    if (this.stuckT > 0.35) this.jumpNext = true;
    if (this.stuckT > 0.8) { this.stuckT = 0; this.avoidT = 0.7; this.avoidDir = Math.random() < 0.5 ? -1 : 1; }

    // Animación
    const ch = this.char, sp = Math.hypot(b.vx, b.vz);
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    ch.root.position.set(b.x, b.y, b.z);
    ch.root.rotation.y = this.yaw;
    // Fuera de plano no se dibuja (salvo cerca, por la sombra) ni se anima; lejos
    // se anima a medias y pierde las piezas luminosas, que a esa distancia no se ven.
    const scoped = !!g.player.scoped;
    // Lo que la niebla ya tapa por completo no se dibuja.
    ch.root.visible = (inView || camD2 < sq(LOD.SHADOW)) && camD2 < sq((g.fogFar ?? 1e6) * (b.y > 16 ? 1.62 : 1.03) + 5);
    const plain = camD2 > sq(LOD.PLAIN) && !scoped;
    if (plain !== this.plain) { this.plain = plain; ch.setPlain(plain); }
    const casts = camD2 < sq(LOD.CAST);
    if (casts !== this.casts) { this.casts = casts; ch.setCast?.(casts); }
    this.animDt += dt;
    // La postura del lanzamiento no puede quedarse congelada por el nivel de
    // detalle: fuera de plano se da por terminada (propulsor apagado) y, a la
    // vista, se anima a cualquier distancia hasta que el cuerpo queda de pie.
    if (!inView && ch.dropPose) { ch.settleDrop(); this.unposed = true; }
    const settling = inView && (this.unposed || ch.dropPose);
    if (!settling && (!inView || camD2 > sq(scoped ? LOD.ANIM_SCOPE : LOD.ANIM) ||
        (camD2 > sq(LOD.ANIM_HALF) && this.animDt < 0.03 && ((g.frame + this.index) & 1)))) {
      ch.stepped = false;
      if (this.animDt > 0.1) this.animDt = 0.1; // al volver a plano no da un salto
    } else {
      const adt = this.animDt, s = _pose;
      this.animDt = 0;
      this.unposed = false;
      s.speed = sp; s.fwd = sp > 0.1 ? (b.vx * fx + b.vz * fz) / sp : 0; s.strafe = sp > 0.1 ? (b.vx * rx + b.vz * rz) / sp : 0;
      s.grounded = b.grounded; s.vy = b.vy; s.jump = this.jumpKind; s.crouch = this.crouch; s.slide = false; s.sprint = !t && sp > 5;
      s.pitch = this.pitch; s.kick = this.kick; s.build = false; s.drop = 0;
      s.reloadT = this.reloadT >= 0 ? this.reloadT / (this.def.reload * 1.15) : -1;
      ch.update(adt, s);
      // Tiras y visor: se apagan y parpadean con el daño; un destello al fijar objetivo.
      if (this.alertT > 0) this.alertT -= adt;
      if (!plain) ch.setGlow(glowLevel(this.health, g.time + this.index, this.alertT > 0 ? this.alertT / ALERT_TIME : 0));
      if (ch.stepped) { // pisadas de rivales cercanos (y su salpicadura si llueve)
        const pb = g.player.body;
        if (Math.abs(pb.x - b.x) < 30 && Math.abs(pb.z - b.z) < 30) {
          const surface = g.world.surfaceAt(b);
          g.sfx.stepAt(surface, b.x, b.y, b.z);
          if (g.fx.wet > 0.15) g.fx.dust(b.x, b.y, b.z, surface, 1, 0.2);
        }
      }
    }
  }

  tickReload(dt) {
    this.reloadT += dt;
    if (this.reloadT >= this.def.reload * 1.15) { this.mag = this.def.mag; this.reloadT = -1; }
  }

  tryShoot(dt, t, dist, wantYaw) {
    const g = this.game, b = this.body, def = this.def, tuning = this.difficulty;
    if (!targetable(t) || this.drop) return;
    if (this.reloadT >= 0) { this.tickReload(dt); return; }
    if (this.react > 0) { this.react -= dt; return; }
    if ((g.matchT ?? g.time) < this.truce) return; // tregua inicial: cuenta desde que el jugador toma tierra
    if (!this.visible && !this.blockPiece) return;
    if (dist > def.botRange) return;
    if (Math.abs(wrapAngle(wantYaw - this.yaw)) > 0.2) return;
    if (this.burstPause > 0) { this.burstPause -= dt; return; }
    if (this.cooldown > 0) return;
    if (def.scope && this.aimT < (t.npc ? SNIPER_SNAP : tuning.sniperAim)) return; // siempre hay aviso antes del disparo
    if (this.mag <= 0) { this.reloadT = 0; return; }

    this.mag--;
    this.cooldown = def.interval * tuning.fireInterval;
    this.aimT = 0;
    _o.set(b.x, b.y + (this.crouch ? 1.0 : 1.5), b.z);
    const tb = t.body;
    _e.set(tb.x, tb.y + tb.h * (0.5 + Math.random() * 0.38), tb.z).sub(_o).normalize();
    // Error: crece con la velocidad del objetivo y con el movimiento propio.
    const tSpeed = Math.hypot(tb.vx, tb.vz), own = Math.hypot(b.vx, b.vz);
    const base = def.scope ? 0.55 : 2.3;
    // Las primeras ráfagas contra un objetivo nuevo salen desviadas: da tiempo a reaccionar.
    const settle = 1 + 1.4 * Math.max(0, 1 - this.lockT / tuning.settleTime);
    const err = (base + 1.6 * Math.min(1, tSpeed / 8) + (tb.grounded ? 0 : 1) + (t.sliding ? 1.2 : 0)) * this.skill * (this.crouch ? 0.75 : 1) * settle +
      movePenalty(def, { speed: own, grounded: b.grounded }) * 0.6;
    spreadDir(_e, err, _e);
    this.char.muzzleWorld(_m);
    this.shotAlive = g.aliveCount;
    for (let i = 0; i < def.pellets; i++) {
      spreadDir(_e, def.pellets > 1 ? def.spread : 0, _d);
      shoot(g, this, _o, _d, def, _m, this.hitScale);
    }
    this.kick = 1;
    if (this.camD2 < sq(LOD.FX)) {
      this.char.flash();
      g.fx.muzzle(_m, _e, def.kind);
      if (this.camD2 < sq(LOD.CASING)) g.fx.casing?.(_m, _e, def.kind);
    } else if (this.camD2 < sq(LOD.FLASH)) g.fx.star?.(_m.x, _m.y, _m.z, 0xffd9a0, 0.55, 0.05, 4); // de lejos, solo el destello
    _where.x = b.x; _where.y = b.y + 1.4; _where.z = b.z;
    g.sfx.shot(def.kind, 0.7, _where);
    if (--this.burst <= 0) {
      this.burst = Math.max(1, Math.round((def.burst[0] + Math.floor(Math.random() * (def.burst[1] - def.burst[0] + 1))) * tuning.burstScale));
      this.burstPause = tuning.pauseMin + Math.random() * tuning.pauseRange;
    }
  }

  // `shielded`: el escudo lo encajó todo, así que el blindaje no destella.
  onDamaged(attacker, shielded = false) {
    if (!targetable(attacker) || attacker === this) return;
    this.lastHitBy = attacker;
    if (!shielded) this.char.flashHit();
    const tuning = this.difficulty;
    if (!this.target || Math.random() < tuning.retaliationChance) {
      if (this.target !== attacker) { this.react = tuning.hitReaction; this.lockT = this.aimT = 0; }
      this.target = attacker;
      this.seenT = 0;
      this.visible = true;
    }
    // En modo construcción: muro de emergencia hacia quien dispara.
    const g = this.game, b = this.body;
    if (g.build && this.wallCd <= 0 && this.mats >= COST && Math.random() < tuning.buildChance) {
      const yaw = Math.atan2(-(attacker.body.x - b.x), -(attacker.body.z - b.z));
      const pl = g.build.computePlacement('wall', b.x, b.y, b.z, yaw, 0);
      if (pl.valid) { g.build.place(pl, this); this.mats -= COST; }
      this.wallCd = 4 + Math.random() * 3;
    }
  }

  // Destruido. Cerca y a la vista se derrumba un instante (chispas, luces que
  // fallan) y luego estalla; de lejos estalla sin más, y muy lejos solo desaparece.
  die() {
    if (this.inView && !this.drop && this.camD2 < sq(LOD.DYING)) { this.dying = DYING_TIME; return; }
    this.explode();
  }

  explode() {
    const b = this.body;
    this.dying = 0;
    this.char.root.visible = false;
    if (this.camD2 < sq(LOD.FX * 1.5)) this.game.fx.explosion(b.x, b.y + 1, b.z, this.char.accent);
  }

  updateDying(dt) {
    const g = this.game, b = this.body, ch = this.char, s = _pose;
    this.dying -= dt;
    const k = 1 - Math.max(0, this.dying) / DYING_TIME;
    s.speed = s.fwd = s.strafe = s.vy = s.jump = s.kick = 0;
    s.grounded = true; s.crouch = true; s.slide = s.sprint = s.build = false;
    s.pitch = this.pitch; s.reloadT = -1; s.drop = 0;
    ch.update(dt, s);
    ch.collapse(k * k);
    ch.setGlow(Math.random() < 0.45 ? 0.12 : 1.7); // las luces fallan
    g.fx.spark(b.x + (Math.random() - 0.5) * 0.4, b.y + 0.7 + Math.random() * 0.6, b.z + (Math.random() - 0.5) * 0.4,
      (Math.random() - 0.5) * 4, 1 + Math.random() * 3, (Math.random() - 0.5) * 4, Math.random() < 0.5 ? ch.accent : 0xffc070, 0.06, 0.3, 9);
    if (k > 0.3 && Math.random() < dt * 14) g.fx.electric?.(b.x, b.y + 1, b.z, ch.accent, 1, 0.8);
    if (this.dying <= 0) this.explode();
  }
}
