// Máquinas sin bando: drones y sabuesos que atacan, con torpeza, a cualquiera
// que se les acerque. Se pueden destruir y sueltan algo de botín, pero no son
// participantes: no cuentan como supervivientes, ni como bajas, ni para ganar.
import * as THREE from 'three';
import { Body, moveBody } from './physics.js';
import { clamp, damp, wrapAngle, keep } from './util.js';
import { shoot, spreadDir } from './combat.js';
import { useItem } from './inventory.js';
import { neonGlow, rimLight } from './materials.js';

export const NPC = {
  FX_FAR: 420,   // m: más lejos, una máquina destruida no gasta efectos
  FALL: 2.4,     // s como mucho que tarda un dron derribado en estrellarse
  DRONES: 10, DOGS: 12,
  WAKE: 8,                // s de partida (desde que el jugador toma tierra) hasta que despiertan
  MIN_R: 26, MAX_R: 340,  // corona de la isla en la que se reparten
  SPAWN_GAP: [16, 12, 8], // m a cualquier punto de aterrizaje; se relaja si no queda sitio
  PLAYER_GAP: 34,         // m al punto de aterrizaje del jugador
  GAP: 14,                // m entre máquinas
  FAR: 160,               // m a la cámara: más lejos y fuera de plano, lógica a media frecuencia
};

export const DRONE = {
  HEALTH: 60, SIGHT: 34, RANGE: 30,
  ALT: [4, 7],            // m sobre el suelo
  SPEED: 4.6, WANDER: 2.2, FLEE: 3.2, ACCEL: 5, // acelera poco: se pasa de frenada y corrige tarde
  WINDUP: 1.1,            // s de aviso (punto rojo que crece en el cañón) antes de cada ráfaga
  BURST: 3, BURST_GAP: 0.24, PAUSE: [2.6, 4.2],
  SPREAD: 5, SPREAD_MOVE: 3.5, // grados de error; más si el objetivo se mueve
  TRACK: 2.2,             // 1/s: el punto de mira sigue al objetivo con retraso
};
// Descarga de energía: poco daño y sin cabeza que valga.
export const DRONE_GUN = { kind: 'smg', dmg: 8, head: 1, range: 48, fall0: 14, fall1: 44, fallMin: 0.5, struct: 0.35, pellets: 1 };

export const DOG = {
  HEALTH: 90, SIGHT: 26, HEAR: 8, LOSE: 34,
  WALK: 2.6, RUN: 7.4, FLEE: 4.5, TURN: 3, // rad/s: gira poco, así que se pasa de largo y da rodeos
  LEAP_AT: 4.2,           // m: a esta distancia se agazapa para saltar
  WINDUP: 0.4, LEAP: 9.5, LEAP_UP: 6.2, LEAP_CD: 2.6,
  LEAP_ERR: 0.32,         // rad: salta más o menos hacia donde apuntaba
  BITE: 10, BITE_R: 1,
  RECOVER: [2, 3],         // s parado tras morder
  TRIP: 0.1,              // probabilidad por segundo de tropezar solo al correr
};

// Aspecto: modelo, tamaño en metros y giro extra (rad) por si el modelo no mira
// a -Z. El giro de base de cada GLB está en MODELS (js/assets.js).
export const NPC_LOOK = {
  drone: { model: 'npc_drone', length: 1.5, turn: 0 },
  dog: { model: 'npc_dog', height: 1.1, turn: 0 },
};
// Rotores del modelo del dron: [x, y, z] del centro de cada uno, en metros desde
// la base del casco (morro hacia -Z). El modelo vuela algo picado de morro:
// los discos llevan esa misma inclinación.
export const DRONE_ROTORS = {
  spots: [[-0.45, 0.345, 0.525], [0.45, 0.345, 0.525], [-0.465, 0.165, -0.18], [0.465, 0.165, -0.18]],
  radius: 0.21, tilt: -0.25, gap: 0.07,
};

const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3(), _m = new THREE.Vector3();
const _sphere = new THREE.Sphere();
const sq = (v) => v * v;
const usable = (a) => a.alive && !a.flying && !a.drop;
const HOME_MARGIN = 8; // m que la zona de ronda guarda con el borde de la tormenta

// ¿Hay algún bloque que suba por encima de `y` a menos de `r` metros de (x, z)?
function roofed(world, x, y, z, r) {
  for (const c of world.boxes || []) {
    if (c.max.y > y && x + r > c.min.x && x - r < c.max.x && z + r > c.min.z && z - r < c.max.z) return true;
  }
  return false;
}

// Reparte las máquinas por la isla: en tierra firme, lejos de los puntos de
// aterrizaje (y más aún del del jugador, `own`) y separadas entre sí.
export function npcSpots(world, own = null, rand = Math.random, drones = NPC.DRONES, dogs = NPC.DOGS) {
  const spots = [], total = drones + dogs;
  const far = (x, z, list, gap) => {
    for (const p of list) if (Math.hypot(p.x - x, p.z - z) < gap) return false;
    return true;
  };
  for (let i = 0; i < 6000 && spots.length < total; i++) {
    const kind = spots.length < drones ? 'drone' : 'dog';
    const a = rand() * Math.PI * 2, d = NPC.MIN_R + Math.sqrt(rand()) * (NPC.MAX_R - NPC.MIN_R);
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (kind === 'dog' ? !world.isFree(x, z, 1.5) : !world.isLand(x, z, 8)) continue;
    const y = world.groundHeight(x, z);
    // Un dron no nace dentro de un edificio: nada alto en la vertical de su punto.
    if (kind === 'drone' && roofed(world, x, y + 1.2, z, 1)) continue;
    if (!far(x, z, world.spawns, NPC.SPAWN_GAP[Math.min(2, Math.floor(i / 2000))]) || !far(x, z, spots, NPC.GAP)) continue;
    if (own && Math.hypot(own.x - x, own.z - z) < NPC.PLAYER_GAP) continue;
    if (kind === 'dog' && !far(x, z, world.pods, 5)) continue;
    spots.push({ kind, x, y, z });
  }
  return spots;
}

// --- Aspecto ----------------------------------------------------------------
const shapes = new Map();
const shape = (key, make) => {
  if (!shapes.has(key)) shapes.set(key, keep(make()));
  return shapes.get(key);
};
const paint = (mats, color, extra) => {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.3, flatShading: true, ...extra });
  mats.push(m);
  return m;
};
const part = (group, geometry, material, x, y, z) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
};

// Malla del modelo GLB a su tamaño, con materiales propios (para el destello
// al recibir un golpe). Devuelve null si el modelo no está cargado.
function modelGroup(assets, look, mats) {
  const model = assets?.model?.(look.model);
  if (!model) return null;
  const s = model.size, k = look.length ? look.length / s.z : look.height / s.y, group = new THREE.Group();
  for (const p of model.parts) {
    const material = p.material.clone();
    if (p.material.userData.glow) neonGlow(material, p.material.userData.glow);
    rimLight(material, 0.3); // contraluz frío: la silueta se despega de la noche
    mats.push(material);
    const mesh = new THREE.Mesh(p.geometry, material);
    mesh.scale.set(s.x * k, s.y * k, s.z * k);
    mesh.castShadow = true;
    group.add(mesh);
  }
  group.rotation.y = look.turn;
  return group;
}

// Discos de rotor en una sola malla. Las UV son polares (u = ángulo, v = radio):
// desplazar la textura los hace girar a todos a la vez, sin tocar la geometría.
function rotorGeometry({ spots, radius, tilt, gap }) {
  const N = 14, pos = [], uv = [], m = new THREE.Matrix4(), v = new THREE.Vector3();
  for (const [cx, cy, cz] of spots) {
    for (const side of gap ? [-gap, gap] : [0]) { // una cara sobre las palas y otra debajo
      m.makeRotationX(tilt);
      v.set(0, side, 0).applyMatrix4(m);
      m.setPosition(cx + v.x, cy + v.y, cz + v.z);
      for (let i = 0; i < N; i++) {
        for (const [r, a, u] of [[0, 0, i + 0.5], [radius, i, i], [radius, i + 1, i + 1]]) {
          v.set(Math.cos(a / N * Math.PI * 2) * r, 0, Math.sin(a / N * Math.PI * 2) * r).applyMatrix4(m);
          pos.push(v.x, v.y, v.z);
          uv.push(u / N * 3, r ? 1 : 0);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geo;
}

// Textura de barrido: franjas claras y oscuras a lo largo del ángulo.
let rotorTex = null;
function rotorMaterial() {
  return shape('rotor:mat', () => {
    const W = 32, data = new Uint8Array(W * 4);
    for (let i = 0; i < W; i++) {
      const k = 0.5 + 0.5 * Math.cos(i / W * Math.PI * 2);
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 70 + 150 * k;
      data[i * 4 + 3] = 70 + 110 * k;
    }
    rotorTex = keep(new THREE.DataTexture(data, W, 1, THREE.RGBAFormat));
    rotorTex.wrapS = THREE.RepeatWrapping;
    rotorTex.magFilter = rotorTex.minFilter = THREE.LinearFilter;
    rotorTex.needsUpdate = true;
    return new THREE.MeshBasicMaterial({ map: rotorTex, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  });
}

class Npc {
  constructor(game, index, spot, kind) {
    this.game = game;
    this.npc = true;
    this.kind = kind;
    this.isPlayer = false;
    this.index = index;
    this.alive = true;
    this.kills = 0;
    this.shield = 0;
    this.yaw = Math.random() * 6.28;
    this.target = null;
    this.seenT = 0;       // tiempo sin ver al objetivo
    this.thinkT = Math.random() * 0.5;
    this.home = { x: spot.x, z: spot.z };
    this.dest = null;
    this.destT = 0;
    this.hurtT = 0;
    this.flashed = false;
    this.phase = Math.random() * 6.28;
    this.camD2 = 0;
    this.inView = true;
    this.simDt = 0;
    this.mats = [];
    this.root = new THREE.Group();
    this.root.rotation.order = 'YXZ';
    this.pivot = new THREE.Group();
    this.root.add(this.pivot);
  }

  // Guarda el color de cada material para poder destellar y volver a él.
  ready() {
    for (const m of this.mats) m.userData.base = m.color.clone();
    this.root.position.set(this.body.x, this.body.y, this.body.z);
    this.root.rotation.y = this.yaw;
  }

  // Nivel de detalle. Devuelve el paso a simular, o 0 si este fotograma se salta.
  lod(dt, canSkip) {
    const g = this.game, b = this.body, cam = g.camera.position;
    this.camD2 = sq(b.x - cam.x) + sq(b.y - cam.y) + sq(b.z - cam.z);
    _sphere.center.set(b.x, b.y + b.h * 0.5, b.z); _sphere.radius = 1.4;
    this.inView = g.frustum ? g.frustum.intersectsSphere(_sphere) : true;
    if (canSkip && !this.inView && this.camD2 > sq(NPC.FAR) && this.simDt === 0 && (((g.frame || 0) + this.index) & 1)) {
      this.simDt = dt;
      return 0;
    }
    dt = Math.min(dt + this.simDt, 1 / 15);
    this.simDt = 0;
    return dt;
  }

  sees(a, eye) {
    const b = this.body, t = a.body, oy = b.y + eye;
    const dx = t.x - b.x, dy = t.y + t.h * 0.6 - oy, dz = t.z - b.z, dist = Math.hypot(dx, dy, dz) || 0.001;
    return !this.game.world.raycast(b.x, oy, b.z, dx / dist, dy / dist, dz / dist, dist - 0.3);
  }

  // ¿Puede atacar a `a`? Cada tipo pone sus límites.
  reaches() { return true; }

  // Su zona de ronda sigue al círculo seguro: si la tormenta (o el próximo
  // cierre) la alcanza, se desplaza hacia dentro. Así no vuelve a meterse en ella.
  rehome(zone) {
    if (!zone) return;
    const h = this.home, dx = h.x - zone.x, dz = h.z - zone.z, d = Math.hypot(dx, dz);
    const max = Math.max(0, Math.min(zone.radius, zone.nextRadius ?? zone.radius) - HOME_MARGIN);
    if (d > max) { const k = max / (d || 1); h.x = zone.x + dx * k; h.z = zone.z + dz * k; }
  }

  // El objetivo válido más cercano dentro de `range`: cualquiera que no sea de
  // su mismo tipo. Solo se traza una línea de visión, la del mejor candidato;
  // a menos de `hear` metros basta con oírlo.
  scan(range, hear, eye) {
    const b = this.body, zone = this.game.zone;
    // La lluvia y la niebla acortan también la vista de las máquinas.
    range = Math.min(range * (this.game.sightK ?? 1), this.game.visibility ?? Infinity);
    let best = null, bd = range, real = 0;
    for (const a of this.game.actors) {
      if (a === this || a.kind === this.kind || !usable(a) || !this.reaches(a)) continue;
      if (zone && zone.outside(a.body.x, a.body.z)) continue; // no sigue a nadie dentro de la tormenta
      const d = Math.hypot(a.body.x - b.x, a.body.z - b.z);
      // Prefiere a los androides antes que a otras máquinas, y a quien ya persigue.
      const score = d * (a.npc ? 1.6 : 1) * (a === this.target ? 0.75 : 1);
      if (d < range && score < bd) { bd = score; best = a; real = d; }
    }
    if (!best) return null;
    return real < hear || this.sees(best, eye) ? best : null;
  }

  flash() {
    const on = this.hurtT > 0;
    if (!on && !this.flashed) return;
    this.flashed = on;
    // Con el resplandor nocturno, más de 2,2 quemaría el casco entero en blanco.
    const k = 1 + 1.2 * Math.max(0, this.hurtT) / 0.25;
    for (const m of this.mats) m.color.copy(m.userData.base).multiplyScalar(k);
  }

  onDamaged(attacker) {
    this.hurtT = 0.25;
    if (!attacker || !attacker.alive || attacker === this || attacker.kind === this.kind) return;
    if (!this.target || Math.random() < 0.6) {
      if (this.target !== attacker) this.aggro(attacker);
      this.target = attacker;
      this.seenT = 0;
    }
  }

  aggro() {}

  // 0..1 mientras carga un ataque (su ojo se pone al rojo): lo lee FX.updateActors.
  windup() { return 0; }

  die() { this.explode(0.8, 4); }

  explode(size = 1, parts = 6) {
    const b = this.body;
    this.root.visible = false;
    if (this.camD2 < sq(NPC.FX_FAR)) this.game.fx.explosion(b.x, b.y + b.h * 0.5, b.z, this.color, size, parts);
  }

  // Botín pequeño: algo de munición, a veces un consumible; nunca un arma.
  dropLoot(items) {
    const b = this.body, t = this.loot, world = this.game.world;
    // Un dron cae desde el aire: el botín queda en lo que haya debajo.
    const under = world.raycast(b.x, b.y + 0.2, b.z, 0, -1, 0, 80);
    const y = under ? b.y + 0.2 - under.t : world.groundHeight(b.x, b.z);
    items.dropAmmo(t.ammo[Math.floor(Math.random() * t.ammo.length)], 0.5, b.x + 0.5, y, b.z);
    if (Math.random() < t.chance) items.drop({ kind: 'use', item: useItem(t.use, 1) }, b.x - 0.5, y, b.z + 0.4);
    if (this.game.mode === 'build') items.drop({ kind: 'mats', amount: 15 }, b.x - 0.3, y, b.z - 0.6);
  }
}

// ---------------------------------------------------------------------------
// Dron: ronda a 4-7 m de altura, se acerca derivando y dispara ráfagas lentas
// que avisan antes de salir. Se bambolea, choca con las cosas y se despista.
// ---------------------------------------------------------------------------
export class Drone extends Npc {
  constructor(game, index, spot) {
    super(game, index, spot, 'drone');
    this.name = 'Un dron';
    this.feedName = 'un dron';
    this.health = this.maxHealth = DRONE.HEALTH;
    this.hitR = 0.6;
    this.color = 0xffb02e;
    this.eye = 0xffa030;  // sensor: ámbar de ronda, rojo al cargar la ráfaga
    this.tracer = 0xff3b6b;
    this.falling = 0;     // derribado: segundos que le quedan de caída
    this.loot = { ammo: ['medium', 'heavy', 'light'], use: 'shield', chance: 0.25 };
    this.alt = DRONE.ALT[0] + Math.random() * (DRONE.ALT[1] - DRONE.ALT[0]);
    const b = this.body = new Body(spot.x, spot.y + this.alt, spot.z); // y = base del casco
    b.r = 0.5; b.h = 0.6;
    this.lift = 0;        // altura extra tras un choque: acaba pasando por encima
    this.roof = -Infinity; // azotea que tiene debajo (ver `blocked`)
    this.orbit = Math.random() * 6.28;
    this.orbitDir = Math.random() < 0.5 ? -1 : 1;
    this.orbitR = 9 + Math.random() * 4;
    this.aim = new THREE.Vector3();
    this.aimSet = false;
    this.fire = 'cool';   // cool → windup → burst
    this.fireT = 2 + Math.random() * 2;
    this.burst = 0;
    this.glowT = 0;
    this.confT = 0;       // desorientado tras un choque
    this.spin = 0;
    this.probeT = Math.random() * 0.16;
    this.pitch = 0;
    this.roll = 0;
    this.build();
    this.ready();
  }

  build() {
    const assets = this.game.assets, mats = this.mats, p = this.pivot;
    const model = modelGroup(assets, NPC_LOOK.drone, mats);
    let rotors;
    if (model) {
      p.add(model);
      rotors = shape('rotor:model', () => rotorGeometry(DRONE_ROTORS));
      rotors = new THREE.Mesh(rotors, rotorMaterial());
      rotors.rotation.y = NPC_LOOK.drone.turn;
    } else {
      // Sin modelo: casco, cuatro aros con su brazo, cañón y ojo rojo.
      const dark = paint(mats, 0x2c3138), accent = paint(mats, 0xd8a12a);
      const eye = paint(mats, 0xff3040, { emissive: 0xff2030, emissiveIntensity: 2.2 });
      const ring = shape('drone:ring', () => new THREE.TorusGeometry(0.24, 0.035, 5, 12).rotateX(Math.PI / 2));
      const spots = [[-0.48, 0.34, 0.36], [0.48, 0.34, 0.36], [-0.48, 0.34, -0.36], [0.48, 0.34, -0.36]];
      part(p, shape('drone:hull', () => new THREE.BoxGeometry(0.5, 0.24, 0.9)), dark, 0, 0.3, 0);
      part(p, shape('drone:top', () => new THREE.BoxGeometry(0.3, 0.08, 0.5)), accent, 0, 0.46, 0.05);
      for (const z of [-0.36, 0.36]) part(p, shape('drone:arm', () => new THREE.BoxGeometry(0.96, 0.05, 0.08)), dark, 0, 0.32, z);
      for (const [x, y, z] of spots) part(p, ring, accent, x, y, z);
      part(p, shape('drone:barrel', () => new THREE.CylinderGeometry(0.035, 0.045, 0.4, 6).rotateX(Math.PI / 2)), dark, 0, 0.16, -0.6);
      part(p, shape('drone:eye', () => new THREE.IcosahedronGeometry(0.07, 1)), eye, 0, 0.3, -0.46);
      rotors = new THREE.Mesh(shape('rotor:plain', () => rotorGeometry({ spots, radius: 0.22, tilt: 0, gap: 0 })), rotorMaterial());
    }
    p.add(rotors);
    this.rotors = rotors;
  }

  windup() { return this.fire === 'windup' ? 1 - Math.max(0, this.fireT) / DRONE.WINDUP : this.fire === 'burst' ? 1 : 0; }

  // Derribado no estalla en el aire: cae girando, echando humo y chispas, y
  // revienta contra lo que haya debajo.
  die() {
    if (this.camD2 < sq(NPC.FX_FAR)) { this.falling = NPC.FALL; this.spin = (Math.random() < 0.5 ? -1 : 1) * (5 + Math.random() * 4); this.body.vy = 1.5; this.glowT = 0; }
    else this.root.visible = false;
  }

  updateFall(dt) {
    const g = this.game, b = this.body, r = this.root, cam = g.camera.position;
    this.falling -= dt;
    this.camD2 = sq(b.x - cam.x) + sq(b.y - cam.y) + sq(b.z - cam.z);
    b.vy = Math.max(-30, b.vy - 22 * dt);
    const drag = Math.max(0, 1 - 0.9 * dt), fall = Math.max(0, -b.vy * dt);
    b.vx *= drag; b.vz *= drag;
    const hit = fall > 0 && g.world.raycast ? g.world.raycast(b.x, b.y + 0.3, b.z, 0, -1, 0, fall + 0.3) : null;
    b.x += b.vx * dt; b.z += b.vz * dt; b.y += b.vy * dt;
    const floor = g.world.groundHeight ? g.world.groundHeight(b.x, b.z) : 0;
    r.position.set(b.x, b.y, b.z);
    r.rotation.y += this.spin * dt; r.rotation.z += this.spin * 0.55 * dt; r.rotation.x += this.spin * 0.3 * dt;
    if ((this.glowT -= dt) <= 0) {
      this.glowT = 0.045;
      g.fx.spark(b.x, b.y + 0.3, b.z, (Math.random() - 0.5) * 3, 1 + Math.random() * 2, (Math.random() - 0.5) * 3, Math.random() < 0.5 ? this.color : 0xffd9a0, 0.07, 0.35, 6);
      g.fx.puff?.(b.x, b.y + 0.35, b.z, (Math.random() - 0.5) * 0.6, 0.8, (Math.random() - 0.5) * 0.6, 0x3a3640, 0.4, 0.9, 0.5, 1.3);
    }
    if (hit || b.y <= floor + 0.05 || this.falling <= 0) {
      if (hit) b.y = b.y - b.vy * dt + 0.3 - hit.t;
      else if (b.y < floor) b.y = floor;
      this.falling = 0;
      this.explode(1, 6);
    }
  }

  // Boca del cañón, en el morro.
  muzzle(out) {
    const b = this.body;
    return out.set(b.x - Math.sin(this.yaw) * 0.75, b.y + 0.12, b.z - Math.cos(this.yaw) * 0.75);
  }

  // ¿El casco se mete en algún bloque? Devuelve ese bloque (o null) y, de paso,
  // anota en `roof` la azotea más alta que tiene justo debajo.
  blocked(world) {
    const b = this.body, r = b.r, feet = b.y + 0.05, top = b.y + b.h;
    let roof = -Infinity, hit = null;
    for (const c of world.boxes || []) {
      if (b.x + r <= c.min.x || b.x - r >= c.max.x || b.z + r <= c.min.z || b.z - r >= c.max.z) continue;
      if (c.max.y <= feet) { if (c.max.y > roof) roof = c.max.y; } else if (c.min.y < top) hit = c;
    }
    this.roof = roof;
    return hit;
  }

  // Choca: rebota, gana altura, gira desorientado y a veces pierde al objetivo.
  bump() {
    const b = this.body, g = this.game;
    b.vx *= -0.6; b.vz *= -0.6; b.vy = 2.5;
    this.lift = Math.min(this.lift + 2.5, 14);
    this.confT = 0.5 + Math.random() * 0.5;
    this.spin = (Math.random() < 0.5 ? -1 : 1) * (3 + Math.random() * 3);
    this.orbitDir *= -1;
    this.dest = null;
    this.fire = 'cool';
    this.fireT = Math.max(this.fireT, 1);
    if (Math.random() < 0.5) this.target = null;
    if (this.camD2 < sq(60)) {
      for (let i = 0; i < 5; i++) g.fx.spark(b.x, b.y + 0.3, b.z, (Math.random() - 0.5) * 5, 1 + Math.random() * 2, (Math.random() - 0.5) * 5, 0xffc070, 0.06, 0.25, 9);
    }
  }

  onDamaged(attacker) {
    const before = this.target;
    super.onDamaged(attacker);
    // Si el golpe le hace cambiar de objetivo, la ráfaga en curso se cancela:
    // al nuevo hay que encararlo y avisarle como a cualquiera.
    if (this.target !== before) { this.aimSet = false; this.fire = 'cool'; this.fireT = Math.max(this.fireT, 0.8); }
    // El golpe lo empuja y lo deja bamboleándose.
    if (attacker && attacker !== this) {
      const b = this.body, dx = b.x - attacker.body.x, dz = b.z - attacker.body.z, d = Math.hypot(dx, dz) || 1;
      b.vx += dx / d * 1.5; b.vz += dz / d * 1.5;
    }
  }

  update(dt) {
    if (!this.alive) { if (this.falling > 0) this.updateFall(dt); return; }
    const g = this.game, b = this.body, world = g.world;
    if (!(dt = this.lod(dt, true))) return;
    const awake = g.npcsAwake ?? true;
    this.hurtT -= dt;
    this.seenT += dt;
    const zone = g.zone;
    let t = this.target;
    if (t && !usable(t)) t = this.target = null;
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = 0.45 + Math.random() * 0.25;
      this.rehome(zone);
      if (t && zone && zone.outside(t.body.x, t.body.z)) t = this.target = null;
      const found = awake ? this.scan(DRONE.SIGHT, 0, 0.2) : null;
      if (found) {
        if (found !== t) { this.aimSet = false; this.fire = 'cool'; this.fireT = Math.max(this.fireT, 0.8); }
        this.target = t = found;
        this.seenT = 0;
      } else if (t) {
        if (this.sees(t, 0.2)) this.seenT = 0;
        else if (this.seenT > 3) t = this.target = null;
      }
    }

    // Rumbo: fuera de la tormenta, en torno al objetivo o de ronda por su zona.
    const outside = !!zone && zone.outside(b.x, b.z);
    let wx = 0, wz = 0, speed = DRONE.WANDER;
    if (outside) { wx = zone.x - b.x; wz = zone.z - b.z; speed = DRONE.FLEE; }
    else if (t) {
      // Ronda al objetivo en un anillo; nunca acierta del todo con la distancia.
      this.orbit += this.orbitDir * 0.35 * dt;
      wx = t.body.x + Math.cos(this.orbit) * this.orbitR - b.x;
      wz = t.body.z + Math.sin(this.orbit) * this.orbitR - b.z;
      speed = DRONE.SPEED;
    } else {
      this.destT -= dt;
      if (!this.dest || this.destT <= 0 || Math.hypot(this.dest.x - b.x, this.dest.z - b.z) < 2) {
        const a = Math.random() * 6.28, d = 4 + Math.random() * 18, h = this.home;
        const dest = this.dest || (this.dest = { x: 0, z: 0 });
        dest.x = h.x + Math.cos(a) * d; dest.z = h.z + Math.sin(a) * d;
        if (zone && zone.outside(dest.x, dest.z)) { dest.x = h.x; dest.z = h.z; } // nunca hacia la tormenta
        this.destT = 5 + Math.random() * 4;
      }
      wx = this.dest.x - b.x; wz = this.dest.z - b.z;
    }
    const wl = Math.hypot(wx, wz);
    let tx = 0, tz = 0;
    if (wl > 0.05 && this.confT <= 0) { const k = speed * Math.min(1, wl / 3) / wl; tx = wx * k; tz = wz * k; }
    const ex = tx - b.vx, ez = tz - b.vz, e = Math.hypot(ex, ez), acc = DRONE.ACCEL * dt;
    if (e <= acc) { b.vx = tx; b.vz = tz; } else { b.vx += ex / e * acc; b.vz += ez / e * acc; }

    // Altura: sobre lo que tenga debajo (suelo o azotea), con un vaivén, y por
    // encima de quien persigue.
    const ground = world.groundHeight(b.x, b.z), floor = Math.max(ground, this.roof);
    this.lift = Math.max(0, this.lift - 0.6 * dt);
    let wantY = floor + this.alt + this.lift + Math.sin(g.time * 1.9 + this.phase) * 0.3;
    if (t) wantY = Math.min(Math.max(wantY, t.body.y + 3), floor + 16);
    b.vy = damp(b.vy, clamp((wantY - b.y) * 2, -3, 3.5), 4, dt);

    // Un solo rayo por delante cada poco: si hay algo, choca.
    const sp = Math.hypot(b.vx, b.vz);
    this.probeT -= dt;
    if (sp > 0.6 && this.probeT <= 0) {
      this.probeT = 0.16;
      if (world.raycast(b.x, b.y + 0.3, b.z, b.vx / sp, 0, b.vz / sp, 1.6 + sp * 0.2)) this.bump();
    }
    const px = b.x, py = b.y, pz = b.z;
    b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
    world.constrainPosition?.(b);
    if (b.y < ground + 1.2) { b.y = ground + 1.2; if (b.vy < 0) b.vy = 0; }
    // El casco es sólido: si este paso lo mete en un bloque, no lo da y rebota.
    // Dentro de un edificio nadie podría darle y él seguiría viendo a través.
    if (this.blocked(world)) {
      b.x = px; b.y = py; b.z = pz;
      const still = this.blocked(world); // ya estaba dentro (le han construido encima): sale por arriba
      if (still) { b.y = still.max.y + 0.06; this.blocked(world); }
      this.bump();
    }

    if (this.confT > 0) { this.confT -= dt; this.yaw += this.spin * dt; }
    else {
      const want = t ? Math.atan2(-(t.body.x - b.x), -(t.body.z - b.z)) : sp > 0.5 ? Math.atan2(-b.vx, -b.vz) : this.yaw;
      this.yaw += clamp(wrapAngle(want - this.yaw), -2.6 * dt, 2.6 * dt);
    }
    if (t && this.confT <= 0 && !outside) this.tickFire(dt, t);
    else if (this.fire !== 'cool') { this.fire = 'cool'; this.fireT = 1.2; }

    // Se inclina hacia donde va y se bambolea; más si acaba de recibir un golpe.
    const r = this.root;
    r.position.set(b.x, b.y, b.z);
    r.visible = this.inView || this.camD2 < sq(80);
    if (!this.inView) return;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), hurt = Math.max(0, this.hurtT) / 0.25;
    const vf = b.vx * fx + b.vz * fz, vr = b.vx * Math.cos(this.yaw) - b.vz * Math.sin(this.yaw);
    this.pitch = damp(this.pitch, clamp(-vf * 0.07, -0.4, 0.4), 5, dt);
    this.roll = damp(this.roll, clamp(-vr * 0.07, -0.4, 0.4), 5, dt);
    const wob = Math.sin(g.time * 7 + this.phase) * 0.04 + Math.sin(g.time * 41) * 0.3 * hurt;
    r.rotation.set(this.pitch + wob * 0.6, this.yaw, this.roll + wob);
    this.flash();
  }

  tickFire(dt, t) {
    const g = this.game, b = this.body, tb = t.body;
    // El punto de mira va con retraso: quien no se queda quieto lo deja atrás.
    _e.set(tb.x, tb.y + tb.h * 0.55, tb.z);
    if (!this.aimSet) { this.aim.copy(_e); this.aimSet = true; } else this.aim.lerp(_e, 1 - Math.exp(-DRONE.TRACK * dt));
    this.fireT -= dt;
    if (this.fire === 'cool') {
      if (this.fireT > 0 || this.seenT > 0.9 || Math.hypot(tb.x - b.x, tb.z - b.z) > DRONE.RANGE) return;
      if (Math.abs(wrapAngle(Math.atan2(-(tb.x - b.x), -(tb.z - b.z)) - this.yaw)) > 0.4) return;
      this.fire = 'windup';
      this.fireT = DRONE.WINDUP;
      this.glowT = 0;
      return;
    }
    this.muzzle(_m);
    const near = this.camD2 < sq(160);
    if (this.fire === 'windup') {
      // Aviso: un punto rojo crece en el cañón antes de cada ráfaga.
      this.glowT -= dt;
      if (this.glowT <= 0 && near) {
        this.glowT = 0.06;
        g.fx.spark(_m.x, _m.y, _m.z, 0, 0, 0, 0xff2244, 0.15 + 0.5 * (1 - Math.max(0, this.fireT) / DRONE.WINDUP), 0.09, 0, 2.6);
      }
      if (this.fireT <= 0) { this.fire = 'burst'; this.burst = DRONE.BURST; this.fireT = 0; }
      return;
    }
    if (this.fireT > 0) return;
    _o.set(b.x, b.y + 0.3, b.z);
    _e.copy(this.aim).sub(_o).normalize();
    const moving = Math.hypot(tb.vx || 0, tb.vz || 0) > 4;
    spreadDir(_e, DRONE.SPREAD + (moving ? DRONE.SPREAD_MOVE : 0), _d);
    shoot(g, this, _o, _d, DRONE_GUN, _m, 1);
    if (near) g.fx.muzzle(_m, _d, 'smg');
    g.sfx.droneShotAt?.(_m.x, _m.y, _m.z);
    if (--this.burst > 0) this.fireT = DRONE.BURST_GAP;
    else { this.fire = 'cool'; this.fireT = DRONE.PAUSE[0] + Math.random() * (DRONE.PAUSE[1] - DRONE.PAUSE[0]); }
  }
}

// ---------------------------------------------------------------------------
// Sabueso: patrulla su zona, carga contra el más cercano, se agazapa, salta y
// muerde. Gira mal, se pasa de largo, tropieza y se queda parado tras cada salto.
// ---------------------------------------------------------------------------
export class Dog extends Npc {
  constructor(game, index, spot) {
    super(game, index, spot, 'dog');
    this.name = 'Un sabueso';
    this.feedName = 'un sabueso';
    this.health = this.maxHealth = DOG.HEALTH;
    this.hitR = 0.5;
    this.color = 0xff7a2e;
    this.eye = 0xff3040;  // ojos rojos: se ven venir en la oscuridad
    this.loot = { ammo: ['light', 'medium', 'shells'], use: 'med', chance: 0.2 };
    const b = this.body = new Body(spot.x, spot.y, spot.z);
    b.r = 0.42; b.h = 0.95;
    this.state = 'idle';  // idle, wander, chase, windup, leap, stumble, recover
    this.stateT = 1 + Math.random() * 3;
    this.stateMax = 1;
    this.leapCd = 0;
    this.airT = 0;
    this.bit = false;
    this.side = 1;
    this.barkT = 0;
    this.stepT = 0;
    this.glowT = 0;
    this.stuckT = 0;
    this.avoidT = 0;
    this.jumped = false;
    this.jumpNext = false;
    this.gait = 0;
    this.squash = 0;
    this.aPitch = 0; this.aRoll = 0; this.aSy = 1;
    this.build();
    this.ready();
  }

  build() {
    const mats = this.mats, p = this.pivot;
    const model = modelGroup(this.game.assets, NPC_LOOK.dog, mats);
    if (model) { p.add(model); return; }
    // Sin modelo: tronco, cabeza con visor, cuatro patas y antena de cola.
    const dark = paint(mats, 0x34373d), accent = paint(mats, 0xd8742a);
    const eye = paint(mats, 0xff3040, { emissive: 0xff2030, emissiveIntensity: 2.2 });
    part(p, shape('dog:torso', () => new THREE.BoxGeometry(0.36, 0.34, 0.9)), dark, 0, 0.62, 0);
    part(p, shape('dog:back', () => new THREE.BoxGeometry(0.38, 0.08, 0.4)), accent, 0, 0.8, 0.1);
    part(p, shape('dog:head', () => new THREE.BoxGeometry(0.26, 0.26, 0.34)), dark, 0, 0.86, -0.52);
    part(p, shape('dog:snout', () => new THREE.BoxGeometry(0.16, 0.12, 0.2)), dark, 0, 0.8, -0.76);
    part(p, shape('dog:visor', () => new THREE.BoxGeometry(0.27, 0.06, 0.08)), eye, 0, 0.92, -0.66);
    for (const x of [-0.16, 0.16]) for (const z of [-0.33, 0.33]) part(p, shape('dog:leg', () => new THREE.BoxGeometry(0.1, 0.5, 0.12)), dark, x, 0.25, z);
    part(p, shape('dog:tail', () => new THREE.BoxGeometry(0.03, 0.4, 0.03)), accent, 0, 0.95, 0.5).rotation.x = -0.5;
  }

  windup() { return this.state === 'windup' ? 1 - Math.max(0, this.stateT) / DOG.WINDUP : this.state === 'leap' ? 1 : 0; }

  // No alcanza a quien está muy por encima (un dron, alguien en una azotea).
  reaches(a) { return a.body.y - this.body.y < 2.5; }

  set(state, time) { this.state = state; this.stateT = this.stateMax = time; }

  aggro() {
    const b = this.body;
    if (this.state === 'idle' || this.state === 'wander') this.set('chase', 0);
    if (this.barkT <= 0) { this.barkT = 4 + Math.random() * 4; this.game.sfx.dogBarkAt?.(b.x, b.y + 0.7, b.z); }
  }

  stumble() {
    const b = this.body, g = this.game;
    this.set('stumble', 1.3 + Math.random() * 0.7);
    this.side = Math.random() < 0.5 ? -1 : 1;
    b.vx *= 0.35; b.vz *= 0.35;
    if (this.camD2 < sq(70)) {
      for (let i = 0; i < 6; i++) g.fx.spark(b.x, b.y + 0.4, b.z, (Math.random() - 0.5) * 4, 1 + Math.random() * 2.5, (Math.random() - 0.5) * 4, 0xffc070, 0.06, 0.3, 10);
      g.fx.dust?.(b.x, b.y, b.z, g.world.surfaceAt?.(b), 4, 0.8);
    }
  }

  update(dt) {
    if (!this.alive) return;
    const g = this.game, b = this.body, world = g.world;
    if (!(dt = this.lod(dt, b.grounded))) return;
    const awake = g.npcsAwake ?? true;
    this.hurtT -= dt; this.stateT -= dt; this.leapCd -= dt; this.barkT -= dt;
    this.seenT += dt;
    let t = this.target;
    if (t && !usable(t)) t = this.target = null;
    const zone = g.zone;
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = 0.3 + Math.random() * 0.2;
      this.rehome(zone);
      if (t && zone && zone.outside(t.body.x, t.body.z)) t = this.target = null;
      const found = awake ? this.scan(DOG.SIGHT, DOG.HEAR, 0.7) : null;
      if (found) {
        if (!t) this.aggro(found);
        this.target = t = found;
        this.seenT = 0;
      } else if (t) {
        if (this.sees(t, 0.7)) this.seenT = 0;
        if (this.seenT > 4 || Math.hypot(t.body.x - b.x, t.body.z - b.z) > DOG.LOSE) t = this.target = null;
      }
    }

    const outside = !!zone && zone.outside(b.x, b.z);
    let speed = 0, wantYaw = this.yaw, turn = DOG.TURN;
    const fx0 = -Math.sin(this.yaw), fz0 = -Math.cos(this.yaw);
    switch (this.state) {
      case 'stumble': case 'recover':
        if (this.stateT <= 0) this.set(t ? 'chase' : 'idle', t ? 0 : 0.5 + Math.random());
        break;
      case 'windup':
        if (!t) { this.set('idle', 0.6); break; }
        wantYaw = Math.atan2(-(t.body.x - b.x), -(t.body.z - b.z)); turn = 5;
        // Aviso: el visor chisporrotea mientras se agazapa.
        this.glowT -= dt;
        if (this.glowT <= 0 && this.camD2 < sq(60)) {
          this.glowT = 0.07;
          g.fx.spark(b.x + fx0 * 0.6, b.y + 0.8, b.z + fz0 * 0.6, 0, 0, 0, 0xff2a2a, 0.3, 0.09, 0, 2.4);
        }
        if (this.stateT <= 0 && b.grounded) {
          // Salta en línea recta, con algo de desvío: la dirección queda fijada al despegar.
          this.set('leap', 2);
          this.airT = 0; this.bit = false;
          this.yaw += (Math.random() * 2 - 1) * DOG.LEAP_ERR;
          b.vx = -Math.sin(this.yaw) * DOG.LEAP; b.vz = -Math.cos(this.yaw) * DOG.LEAP; b.vy = DOG.LEAP_UP;
          b.grounded = false;
        }
        break;
      case 'leap':
        this.airT += dt;
        if (t && !this.bit) {
          const tb = t.body;
          if (Math.hypot(tb.x - b.x, tb.z - b.z) < DOG.BITE_R && b.y < tb.y + tb.h && b.y + b.h > tb.y - 0.2) {
            this.bit = true;
            _o.set(tb.x - fx0 * 0.3, Math.min(tb.y + tb.h * 0.6, b.y + 0.8), tb.z - fz0 * 0.3);
            g.damageActor(t, DOG.BITE, this, false, _o);
            g.sfx.dogBiteAt?.(b.x, b.y + 0.6, b.z);
            b.vx *= 0.25; b.vz *= 0.25;
          }
        }
        if (b.grounded && this.airT > 0.1) {
          this.squash = 1;
          this.leapCd = DOG.LEAP_CD;
          if (this.bit) this.set('recover', DOG.RECOVER[0] + Math.random() * (DOG.RECOVER[1] - DOG.RECOVER[0])); // se queda saboreándolo
          else this.stumble();                                          // falló: rueda por el suelo
        }
        break;
      default: {
        if (outside) { wantYaw = Math.atan2(-(zone.x - b.x), -(zone.z - b.z)); speed = DOG.FLEE; }
        else if (t) {
          this.state = 'chase';
          const dx = t.body.x - b.x, dz = t.body.z - b.z, dist = Math.hypot(dx, dz);
          wantYaw = Math.atan2(-dx, -dz);
          const off = Math.abs(wrapAngle(wantYaw - this.yaw));
          // Derrapa en los giros cerrados; con la presa encima y sin encararla, se para
          // a girar sobre sí mismo (si no, daría vueltas a su alrededor sin fin).
          speed = dist < 2.4 && off > 0.4 ? 0 : dist < 5 && off > 0.6 ? 1.5 : off > 1.2 ? DOG.RUN * 0.55 : DOG.RUN;
          if (this.barkT <= 0) { this.barkT = 4 + Math.random() * 4; g.sfx.dogBarkAt?.(b.x, b.y + 0.7, b.z); }
          if (dist < DOG.LEAP_AT && off < 0.45 && b.grounded && this.leapCd <= 0 && Math.abs(t.body.y - b.y) < 1.8) this.set('windup', DOG.WINDUP);
          else if (Math.random() < DOG.TRIP * dt && Math.hypot(b.vx, b.vz) > 5) this.stumble();
        } else if (this.state === 'wander') {
          const dx = this.dest.x - b.x, dz = this.dest.z - b.z;
          if (this.stateT <= 0 || Math.hypot(dx, dz) < 1.2 || (zone && zone.outside(this.dest.x, this.dest.z))) this.set('idle', 1 + Math.random() * 2.5);
          else { wantYaw = Math.atan2(-dx, -dz); speed = DOG.WALK; }
        } else {
          this.state = 'idle';
          if (this.stateT <= 0 && awake) {
            // Patrulla: un punto libre cerca de su zona, nunca dentro de la tormenta.
            const a = Math.random() * 6.28, d = 4 + Math.random() * 13, x = this.home.x + Math.cos(a) * d, z = this.home.z + Math.sin(a) * d;
            if (world.isFree(x, z, 1) && !(zone && zone.outside(x, z))) { this.dest = { x, z }; this.set('wander', 7); } else this.stateT = 0.4;
          }
        }
      }
    }

    // Movimiento: corre hacia donde mira, y gira despacio.
    if (this.avoidT > 0) { this.avoidT -= dt; wantYaw = this.yaw; }
    if (this.state !== 'leap') this.yaw += clamp(wrapAngle(wantYaw - this.yaw), -turn * dt, turn * dt);
    if (b.grounded && this.state !== 'leap') {
      const tx = -Math.sin(this.yaw) * speed, tz = -Math.cos(this.yaw) * speed;
      const ex = tx - b.vx, ez = tz - b.vz, e = Math.hypot(ex, ez), acc = 28 * dt;
      if (e <= acc) { b.vx = tx; b.vz = tz; } else { b.vx += ex / e * acc; b.vz += ez / e * acc; }
      if (this.jumpNext) { b.vy = 6.5; this.jumpNext = false; }
    }
    b.vy = Math.max(-45, b.vy - 30 * dt);
    const px = b.x, pz = b.z, fast = Math.hypot(b.vx, b.vz) > 6;
    moveBody(b, world, dt);
    if (speed > 1 && this.state !== 'leap') {
      const moved = Math.hypot(b.x - px, b.z - pz);
      if (b.hitWall && fast && this.state === 'chase' && Math.random() < 0.35) this.stumble(); // se estampa
      else if (b.hitWall || moved < speed * dt * 0.25) this.stuckT += dt;
      else { this.stuckT = Math.max(0, this.stuckT - dt * 2); if (this.stuckT === 0) this.jumped = false; }
      if (this.stuckT > 0.3 && b.grounded && !this.jumped) { this.jumpNext = this.jumped = true; }
      if (this.stuckT > 0.9) {
        // No sabe rodear: sale corriendo en otra dirección y lo vuelve a intentar.
        this.stuckT = 0; this.jumped = false;
        this.yaw += (Math.random() < 0.5 ? -1 : 1) * (1.2 + Math.random());
        this.avoidT = 0.7;
      }
    }

    // Zancadas: solo se oyen cerca del jugador.
    const sp = Math.hypot(b.vx, b.vz);
    if (this.state === 'chase' && b.grounded && sp > 4) {
      this.stepT -= dt;
      if (this.stepT <= 0) {
        this.stepT = 0.24;
        const pb = g.player.body;
        if (Math.abs(pb.x - b.x) < 30 && Math.abs(pb.z - b.z) < 30) g.sfx.dogRunAt?.(b.x, b.y, b.z);
      }
    }

    this.animate(dt, sp);
  }

  // El modelo es rígido: se anima entero. Bota al correr, se agazapa antes de
  // saltar, levanta el morro en el aire, se aplasta al caer y rueda al tropezar.
  animate(dt, sp) {
    const g = this.game, b = this.body, r = this.root, p = this.pivot;
    r.position.set(b.x, b.y, b.z);
    r.rotation.y = this.yaw;
    r.visible = this.inView || this.camD2 < sq(80);
    this.squash = Math.max(0, this.squash - dt * 5);
    if (!this.inView) return;
    this.gait += dt * (3 + sp * 2.1);
    const run = Math.min(1, sp / DOG.RUN), hurt = Math.max(0, this.hurtT) / 0.25;
    let bob = b.grounded ? Math.abs(Math.sin(this.gait)) * 0.1 * run : 0;
    let pitch = b.grounded ? Math.sin(this.gait * 2) * 0.07 * run : clamp(b.vy * 0.07, -0.5, 0.5);
    let roll = Math.sin(g.time * 45) * 0.08 * hurt, sy = 1 + Math.sin(g.time * 2.2 + this.phase) * 0.012;
    if (this.state === 'windup') {
      const k = 1 - Math.max(0, this.stateT) / DOG.WINDUP;
      sy -= 0.24 * k; pitch = -0.2 * k;
    } else if (this.state === 'stumble') {
      // Cae de costado, patalea y se reincorpora.
      const k = Math.min(1, (this.stateMax - this.stateT) / 0.2, Math.max(0, this.stateT) / 0.3);
      roll = this.side * 1.45 * k + Math.sin(g.time * 30) * 0.06 * k;
      pitch = 0;
    } else if (this.state === 'recover') pitch = -0.08 + Math.sin(g.time * 9) * 0.04; // sacude la presa
    sy *= 1 - 0.28 * this.squash;
    this.aPitch = damp(this.aPitch, pitch, 16, dt);
    this.aRoll = damp(this.aRoll, roll, 16, dt);
    this.aSy = damp(this.aSy, sy, 18, dt);
    const wide = 1 + (1 - this.aSy) * 0.5;
    p.position.y = bob + Math.abs(Math.sin(this.aRoll)) * 0.27;
    p.rotation.set(this.aPitch, 0, this.aRoll);
    p.scale.set(wide, this.aSy, wide);
    this.flash();
  }
}

// Crea las máquinas de la partida. `own`: punto de aterrizaje del jugador.
export function spawnNpcs(game, own = null) {
  const list = [];
  for (const spot of npcSpots(game.world, own)) {
    const npc = spot.kind === 'drone' ? new Drone(game, list.length, spot) : new Dog(game, list.length, spot);
    game.scene.add(npc.root);
    list.push(npc);
  }
  return list;
}

// Paso de todas las máquinas. Duermen hasta que todos han tomado tierra y la
// partida lleva unos segundos; después, el zumbido sale del dron más cercano.
export function updateNpcs(game, dt) {
  if (!game.npcsAwake && !game.dropping && game.matchT > NPC.WAKE) {
    let falling = false;
    for (const b of game.bots) if (b.alive && b.drop) { falling = true; break; }
    if (!falling) game.npcsAwake = true;
  }
  let near = null, nd = Infinity;
  for (const n of game.npcs) {
    n.update(dt);
    if (n.alive && n.kind === 'drone' && n.camD2 < nd) { nd = n.camD2; near = n.body; }
  }
  if (rotorTex) rotorTex.offset.x = (rotorTex.offset.x + dt * 7) % 1;
  game.sfx.droneHum?.(near);
}
