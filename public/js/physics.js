// Física de personajes: cápsula aproximada por una caja alineada a los ejes,
// contra cajas estáticas, rampas y la superficie real de la isla.
import { clamp, ARENA } from './util.js';

export const STEP = 0.45;       // escalón que se sube andando
export const RAMP_STEP = 0.6;   // margen para engancharse a una rampa
export const RAMP_THICK = 0.25; // grosor de la rampa por debajo
const EPS = 0.001;
const MAX_SLOPE = 1.05; // pendiente máxima transitable, algo más de 45°
const MIN_GROUND_NORMAL_Y = 1 / Math.hypot(1, MAX_SLOPE);

const groundAt = (world, x, z) => world.groundHeight ? world.groundHeight(x, z) : 0;

// La rejilla espacial devuelve candidatos en el mismo orden que las listas
// completas. Los mundos pequeños y las pruebas conservan la ruta sin índice.
const boxesWithin = (world, x0, z0, x1, z1) => world.queryBoxes ? world.queryBoxes(x0, z0, x1, z1) : world.boxes;
const boxesAt = (world, x, z, r) => boxesWithin(world, x - r, z - r, x + r, z + r);
const rampsAt = (world, x, z, r) => world.queryRamps ? world.queryRamps(x - r, z - r, x + r, z + r) : world.ramps;

function walkable(world, x, z) {
  return !world.groundNormal || world.groundNormal(x, z).y >= MIN_GROUND_NORMAL_Y;
}

// Eleva los pies al andar cuesta arriba; saltar no permite trepar paredes de terreno.
function terrainStep(b, world, x, z, grounded, dt) {
  const floor = groundAt(world, x, z);
  if (floor <= b.y + EPS) return b.y;
  // El salto y el avance ocurren juntos. Sin esta previsión, el primer paso
  // cuesta arriba frenaba todo el impulso antes de aplicar la velocidad vertical.
  const clearsWithJump = b.vy > 0 && floor <= b.y + b.vy * dt + EPS;
  const distance = Math.hypot(x - b.x, z - b.z);
  if (!clearsWithJump && (!grounded || b.vy > 0 || !walkable(world, x, z) ||
      floor - b.y > distance * MAX_SLOPE + 0.025)) return null;
  for (const c of boxesAt(world, x, z, b.r)) {
    if (overlap(b, c, x, floor + EPS, z, b.h - EPS)) return null;
  }
  return clearsWithJump ? b.y : floor;
}

export class Body {
  constructor(x, y, z) {
    this.x = x; this.y = y; this.z = z; // y = pies
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.r = 0.38;
    this.h = 1.8;
    this.grounded = false;
    this.ramp = null;     // rampa sobre la que está apoyado
    this.support = null;  // caja o rampa que pisa; null sobre el terreno
    this.hitWall = false;
  }
}

export function rampHeight(rp, x, z) {
  let t;
  switch (rp.dir) {
    case 0: t = (x - rp.x0) / (rp.x1 - rp.x0); break;
    case 2: t = (rp.x1 - x) / (rp.x1 - rp.x0); break;
    case 1: t = (z - rp.z0) / (rp.z1 - rp.z0); break;
    default: t = (rp.z1 - z) / (rp.z1 - rp.z0);
  }
  return rp.y0 + rp.rise * clamp(t, 0, 1);
}

function overlap(b, c, x, y, z, h) {
  return x + b.r > c.min.x && x - b.r < c.max.x &&
    z + b.r > c.min.z && z - b.r < c.max.z &&
    y + h > c.min.y && y < c.max.y;
}

// ¿Una rampa corta el cuerpo de lado o por debajo en (x, z)?
function rampBlocks(b, ramps, x, z, h) {
  const m = b.r * 0.5;
  for (const rp of ramps) {
    if (x < rp.x0 - m || x > rp.x1 + m || z < rp.z0 - m || z > rp.z1 + m) continue;
    const hs = rampHeight(rp, x, z);
    if (b.y < hs - RAMP_STEP && (rp.solid || b.y + h > hs - RAMP_THICK)) return true;
  }
  return false;
}

// ¿Cabe el cuerpo con altura h en su posición actual?
export function canFit(b, world, h) {
  for (const c of boxesAt(world, b.x, b.z, b.r)) if (overlap(b, c, b.x, b.y + 0.01, b.z, h - 0.01)) return false;
  return !rampBlocks(b, rampsAt(world, b.x, b.z, b.r), b.x, b.z, h);
}

export function moveBody(b, world, dt) {
  const r = b.r;
  const wasGrounded = b.grounded;
  b.hitWall = false;

  // 1. Si algo apareció encima (una pieza recién construida), salir de ello.
  let boxes = boxesAt(world, b.x, b.z, r);
  // Un solapamiento inicial puede expulsar al cuerpo fuera de su celda y contra
  // otra caja. Este caso raro mantiene el recorrido completo y su orden original.
  if (boxes !== world.boxes && boxes.some(c => overlap(b, c, b.x, b.y, b.z, b.h))) boxes = world.boxes;
  for (const c of boxes) {
    if (!overlap(b, c, b.x, b.y, b.z, b.h)) continue;
    const up = c.max.y - b.y;
    if (up <= 1.3) { b.y = c.max.y; if (b.vy < 0) b.vy = 0; continue; }
    const a = b.x + r - c.min.x, bb = c.max.x - (b.x - r);
    const cc = b.z + r - c.min.z, d = c.max.z - (b.z - r);
    const m = Math.min(a, bb, cc, d);
    if (m === a) b.x -= a + EPS;
    else if (m === bb) b.x += bb + EPS;
    else if (m === cc) b.z -= cc + EPS;
    else b.z += d + EPS;
  }

  const stuckInRamp = rampBlocks(b, rampsAt(world, b.x, b.z, r), b.x, b.z, b.h);

  // 2. Eje X
  if (b.vx !== 0) {
    const pos = b.vx > 0;
    let nx = b.x + b.vx * dt;
    const terrainY = terrainStep(b, world, nx, b.z, wasGrounded, dt);
    if (terrainY === null) { nx = b.x; b.vx = 0; b.hitWall = true; }
    else b.y = terrainY;
    const x0 = Math.min(b.x, nx) - r, x1 = Math.max(b.x, nx) + r;
    boxes = boxesWithin(world, x0, b.z - r, x1, b.z + r);
    for (let i = 0; i < boxes.length; i++) {
      const c = boxes[i];
      if (!overlap(b, c, nx, b.y, b.z, b.h)) continue;
      if (wasGrounded && c.max.y - b.y <= STEP) { b.y = c.max.y; continue; }
      nx = pos ? c.min.x - r - EPS : c.max.x + r + EPS;
      b.vx = 0; b.hitWall = true;
      // Una caja alta descubierta al subir un escalón puede expulsar mucho más
      // lejos de lo previsto. Continúa desde ella en la lista global, sin repetirla.
      if (boxes !== world.boxes && (nx - r < x0 || nx + r > x1)) { i = world.boxes.indexOf(c); boxes = world.boxes; }
    }
    if (!stuckInRamp && rampBlocks(b, rampsAt(world, nx, b.z, r), nx, b.z, b.h)) { nx = b.x; b.vx = 0; b.hitWall = true; }
    b.x = nx;
  }

  // 3. Eje Z
  if (b.vz !== 0) {
    const pos = b.vz > 0;
    let nz = b.z + b.vz * dt;
    const terrainY = terrainStep(b, world, b.x, nz, wasGrounded, dt);
    if (terrainY === null) { nz = b.z; b.vz = 0; b.hitWall = true; }
    else b.y = terrainY;
    const z0 = Math.min(b.z, nz) - r, z1 = Math.max(b.z, nz) + r;
    boxes = boxesWithin(world, b.x - r, z0, b.x + r, z1);
    for (let i = 0; i < boxes.length; i++) {
      const c = boxes[i];
      if (!overlap(b, c, b.x, b.y, nz, b.h)) continue;
      if (wasGrounded && c.max.y - b.y <= STEP) { b.y = c.max.y; continue; }
      nz = pos ? c.min.z - r - EPS : c.max.z + r + EPS;
      b.vz = 0; b.hitWall = true;
      if (boxes !== world.boxes && (nz - r < z0 || nz + r > z1)) { i = world.boxes.indexOf(c); boxes = world.boxes; }
    }
    if (!stuckInRamp && rampBlocks(b, rampsAt(world, b.x, nz, r), b.x, nz, b.h)) { nz = b.z; b.vz = 0; b.hitWall = true; }
    b.z = nz;
  }

  // Resolver la costa antes de buscar el suelo: al volver al borde seco cambia su altura.
  const lim = ARENA - r - 0.5;
  b.x = clamp(b.x, -lim, lim);
  b.z = clamp(b.z, -lim, lim);
  if (world.constrainPosition) world.constrainPosition(b);

  // 4. Eje Y
  const py = b.y;
  let ny = b.y + b.vy * dt;
  b.grounded = false;
  b.ramp = null;
  b.support = null;
  // La costa también puede cambiar x/z: los candidatos verticales se consultan
  // en la posición definitiva, nunca en la que tenía el cuerpo antes del límite.
  for (const c of boxesAt(world, b.x, b.z, r)) {
    if (b.x + r <= c.min.x || b.x - r >= c.max.x || b.z + r <= c.min.z || b.z - r >= c.max.z) continue;
    if (ny >= c.max.y || ny + b.h <= c.min.y) continue;
    if (b.vy <= 0 && py >= c.max.y - 0.02) { ny = c.max.y; b.vy = 0; b.grounded = true; b.support = c; }
    else if (b.vy > 0 && py + b.h <= c.min.y + 0.02) { ny = c.min.y - b.h - EPS; b.vy = 0; }
  }
  for (const rp of rampsAt(world, b.x, b.z, Math.max(r, 0.05))) {
    if (b.x < rp.x0 - 0.05 || b.x > rp.x1 + 0.05 || b.z < rp.z0 - 0.05 || b.z > rp.z1 + 0.05) continue;
    const hs = rampHeight(rp, b.x, b.z);
    if (b.vy <= 0 || ny < hs - 0.02) {
      const snap = wasGrounded && b.vy <= 0 ? 0.4 : 0;
      if (ny <= hs + snap && (ny >= hs - RAMP_STEP - 0.15 || py >= hs - 0.02)) {
        ny = hs; b.vy = 0; b.grounded = true; b.ramp = rp; b.support = rp;
        continue;
      }
    }
    // Cabezazo contra la cara inferior.
    if (b.vy > 0 && !rp.solid && py + b.h <= hs - RAMP_THICK + 0.05 && ny + b.h > hs - RAMP_THICK) {
      ny = hs - RAMP_THICK - b.h; b.vy = 0;
    }
  }
  const floor = groundAt(world, b.x, b.z);
  const followSlope = wasGrounded && b.vy <= 0 && py >= floor && py - floor <= STEP && walkable(world, b.x, b.z);
  if (ny <= floor || followSlope && !b.grounded) {
    ny = floor;
    if (b.vy < 0) b.vy = 0;
    b.grounded = true;
    b.ramp = null;
    b.support = null;
  }
  b.y = ny;
}

// Rayo contra caja. Devuelve la distancia de entrada o -1. Deja la normal en hitN.
export const hitN = [0, 0, 0];
export function rayAABB(ox, oy, oz, dx, dy, dz, x0, y0, z0, x1, y1, z1) {
  let tmin = 0, tmax = Infinity, axis = -1, sign = 0;
  if (Math.abs(dx) < 1e-9) { if (ox < x0 || ox > x1) return -1; }
  else {
    const inv = 1 / dx; let t1 = (x0 - ox) * inv, t2 = (x1 - ox) * inv, s = -1;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 0; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (Math.abs(dy) < 1e-9) { if (oy < y0 || oy > y1) return -1; }
  else {
    const inv = 1 / dy; let t1 = (y0 - oy) * inv, t2 = (y1 - oy) * inv, s = -1;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 1; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (Math.abs(dz) < 1e-9) { if (oz < z0 || oz > z1) return -1; }
  else {
    const inv = 1 / dz; let t1 = (z0 - oz) * inv, t2 = (z1 - oz) * inv, s = -1;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = 2; sign = s; }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (axis < 0) return -1; // el origen está dentro
  hitN[0] = axis === 0 ? sign : 0;
  hitN[1] = axis === 1 ? sign : 0;
  hitN[2] = axis === 2 ? sign : 0;
  return tmin;
}

// ---------------------------------------------------------------------------
// Salto-trepar
// ---------------------------------------------------------------------------
// Mínimo un 25 % más bajo que antes (0,55 m). Queda por debajo de STEP, pero no
// chocan: el escalón solo actúa andando por el suelo y trepar solo en el aire.
export const MANTLE_MIN = 0.4125; // por debajo basta con el escalón o el salto
export const MANTLE_MAX = 2.35;  // alcance de los brazos sobre los pies
export const MANTLE_PIECE = 1.2; // en placas construidas: un muro entero no se salta desde el suelo

// ¿Hay alguna caja ocupando un cuerpo de radio r y altura h en (x, y, z)?
function occupied(world, x, y, z, r, h) {
  for (const c of boxesAt(world, x, z, r)) {
    if (x + r > c.min.x && x - r < c.max.x && z + r > c.min.z && z - r < c.max.z &&
        y + h > c.min.y + 0.01 && y < c.max.y - 0.01) return true;
  }
  return false;
}

// Busca justo delante (dirección fx, fz) una caja a cuyo borde superior se
// pueda trepar: al alcance de los brazos, con hueco para subir y sitio encima.
// Devuelve { box, top, rise, x, z } con el punto de llegada, o null.
export function findLedge(world, b, fx, fz) {
  const reach = b.r + 0.55;
  let best = null, bestT = reach;
  const endX = b.x + fx * reach, endZ = b.z + fz * reach;
  for (const c of boxesWithin(world, Math.min(b.x, endX) - EPS, Math.min(b.z, endZ) - EPS,
    Math.max(b.x, endX) + EPS, Math.max(b.z, endZ) + EPS)) {
    if (c.noClimb) continue;
    const top = c.max.y, rise = top - b.y;
    if (rise < MANTLE_MIN || rise > (c.piece ? MANTLE_PIECE : MANTLE_MAX)) continue;
    // Rayo horizontal a una altura que caiga dentro de la caja (sirve también
    // para suelos finos que quedan por encima de los pies).
    const y = clamp(b.y + 0.9, c.min.y + 0.02, top - 0.02);
    const t = rayAABB(b.x, y, b.z, fx, 0, fz, c.min.x, c.min.y, c.min.z, c.max.x, c.max.y, c.max.z);
    if (t < 0 || t > bestT) continue;
    const x = b.x + fx * (t + b.r + 0.14), z = b.z + fz * (t + b.r + 0.14);
    if (groundAt(world, x, z) > top + 0.05) continue;         // el terreno tapa el saliente
    if (occupied(world, b.x, top, b.z, b.r * 0.9, 1.15)) continue; // sin hueco para subir
    if (occupied(world, x, top, z, b.r * 0.9, 1.15)) continue;     // sin sitio encima
    bestT = t;
    best = { box: c, top, rise, x, z };
  }
  return best;
}
