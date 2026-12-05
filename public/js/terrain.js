// Isla de 840 m: la misma triangulación alimenta el dibujo, las pisadas y los rayos.
import * as THREE from 'three';
import { patch, inject, declare, WET } from './materials.js';

export const ISLAND_SCALE = 2.5;
export const TERRAIN_EXTENT = 168 * ISLAND_SCALE;
export const TERRAIN_STEP = 2 * ISLAND_SCALE;
export const WATER_LEVEL = 0.5;
const CELLS = TERRAIN_EXTENT * 2 / TERRAIN_STEP;
const ROW = CELLS + 1;
const S = ISLAND_SCALE / 1.5;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (lo, hi, x) => { const t = clamp((x - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
const hill = (x, z, cx, cz, sx, sz) => Math.exp(-(((x - cx) / sx) ** 2 + ((z - cz) / sz) ** 2));

export function coastRadius(angle) {
  return ISLAND_SCALE * (143 + 8 * Math.sin(angle * 3 + 0.4) + 6 * Math.cos(angle * 5 - 0.7) + 3 * Math.sin(angle * 9));
}

function rawHeight(x, z) {
  const inland = coastRadius(Math.atan2(z, x)) - Math.hypot(x, z);
  if (inland < -27 * S) return -6;
  const shore = inland < 0 ? mix(-6, 0.8, smooth(-27 * S, 0, inland)) : 0.8;
  const rolling = 5.2 + 1.8 * Math.sin(x * 0.028 + z * 0.014) * Math.cos(z * 0.032) +
    0.8 * Math.sin(x * 0.065 - z * 0.05);
  const westernPeak = hill(x, z, 18 * S, -174 * S, 43 * S, 36 * S), easternPeak = hill(x, z, 103 * S, -137 * S, 43 * S, 39 * S);
  const crags = (westernPeak + easternPeak) *
    (3.7 * Math.sin(x * 0.16 + z * 0.055) + 2.8 * Math.cos(z * 0.19 - x * 0.06));
  const relief = rolling + 43 * westernPeak + 35 * easternPeak + crags +
    13 * hill(x, z, -131 * S, -38 * S, 51 * S, 70 * S) + 17 * hill(x, z, 137 * S, 32 * S, 42 * S, 65 * S) +
    8 * hill(x, z, -42 * S, 143 * S, 63 * S, 40 * S);
  // El litoral occidental alterna playas bajas con dos escalones de basalto.
  // La franja seca exterior se conserva; las terrazas no cercan toda la isla.
  const cliffSector = smooth(85 * S, 140 * S, -x) * smooth(25 * S, 85 * S, z);
  const shelves = cliffSector * (14 * smooth(4 * S, 14 * S, inland) + 7 * smooth(22 * S, 32 * S, inland)) *
    (1 - smooth(60 * S, 85 * S, inland));
  const h = shore + relief * smooth(0, 37.5 * S, inland) + shelves;
  // El antiguo recinto ocupa exactamente 96 × 96 m; sus accesos siguen a escala humana.
  return mix(4, h, smooth(48, 96, Math.max(Math.abs(x), Math.abs(z))));
}

// Explanadas de los cuatro barrios nuevos (v0.7). Van aparte de LANDMARK_PADS:
// no generan carretera ni son absolutas; solo allanan el relieve natural en
// los cuatro llanos más amplios de la isla, lejos de todas las rutas.
export const DISTRICT_PADS = [
  { name: 'norte', x: Math.round(-76 * S), z: Math.round(-130 * S), radius: 24, y: 7 },
  { name: 'sur', x: Math.round(38 * S), z: Math.round(80 * S), radius: 24, y: 5.2 },
  { name: 'refineria', x: Math.round(128 * S), z: Math.round(-64 * S), radius: 22, y: 9 },
  { name: 'oeste', x: Math.round(-94 * S), z: Math.round(62 * S), radius: 20, y: 7.2 },
];

export const LANDMARK_PADS = [
  { name: 'forest', x: -82 * ISLAND_SCALE, z: -32 * ISLAND_SCALE, radius: 14, y: 18 },
  { name: 'desert', x: 86 * ISLAND_SCALE, z: 26 * ISLAND_SCALE, radius: 16, y: 20 },
  { name: 'observatory', x: 22 * ISLAND_SCALE, z: -94 * ISLAND_SCALE, radius: 15, y: 25 },
  { name: 'harbor', x: -20 * ISLAND_SCALE, z: 112 * ISLAND_SCALE, radius: 14, y: 10 },
  { name: 'citadel', x: 35, z: -83, radius: 22, y: 12 },
];

// Aceleración suave en los extremos, pendiente constante en el centro: deja
// más espacio para subir que un smoothstep y evita taludes al llegar a un pad.
function roadEase(t) {
  t = clamp(t, 0, 1);
  if (t < 0.2) return t * t / 0.32;
  if (t > 0.8) return 1 - (1 - t) * (1 - t) / 0.32;
  return (t - 0.1) / 0.8;
}

// Cada carretera describe el perfil de su eje. Si cruza otra explanada,
// atraviesa esa explanada a su misma altura antes de continuar al destino.
const ROUTES = LANDMARK_PADS.map((destination) => {
  const length = Math.hypot(destination.x, destination.z), dx = destination.x / length, dz = destination.z / length;
  const start = 48 / Math.max(Math.abs(dx), Math.abs(dz));
  const stops = [{ start, end: start, y: 4 }];
  for (const p of LANDMARK_PADS) {
    const along = p.x * dx + p.z * dz, cross = Math.abs(p.x * dz - p.z * dx);
    if (cross >= p.radius || along < start || along > length + 1e-6) continue;
    const half = Math.sqrt(p.radius * p.radius - cross * cross);
    stops.push({ start: along - half, end: along + half, y: p.y });
  }
  stops.sort((a, b) => a.start - b.start);
  return { dx, dz, length, start, stops, destination };
});

// Distancia en planta al eje de la carretera más cercana (de la salida del
// distrito a su explanada). Para no construir encima de un acceso.
export function routeDistance(x, z) {
  let best = Infinity;
  for (const route of ROUTES) {
    const along = clamp(x * route.dx + z * route.dz, route.start, route.length);
    best = Math.min(best, Math.hypot(x - route.dx * along, z - route.dz * along));
  }
  return best;
}
// Punto del eje de una carretera a `along` metros del centro, con su rumbo.
export function routePoint(name, along) {
  const route = ROUTES.find((r) => r.destination.name === name);
  return { x: route.dx * along, z: route.dz * along, dx: route.dx, dz: route.dz, length: route.length, start: route.start };
}

// 0..1: cuánto de «ciudad» tiene un punto (distrito central y barrios nuevos).
export function urbanAt(x, z) {
  let k = 1 - smooth(48, 70, Math.max(Math.abs(x), Math.abs(z)));
  for (const p of DISTRICT_PADS) k = Math.max(k, 1 - smooth(p.radius, p.radius + 22, Math.hypot(x - p.x, z - p.z)));
  return k;
}

function roadHeight(route, along) {
  const stops = route.stops;
  for (let i = 1; i < stops.length; i++) {
    const previous = stops[i - 1], next = stops[i];
    if (along < next.start) return mix(previous.y, next.y, roadEase((along - previous.end) / (next.start - previous.end)));
    if (along <= next.end) return next.y;
  }
  return stops[stops.length - 1].y;
}

function sampleHeight(x, z) {
  let h = rawHeight(x, z);
  for (const p of LANDMARK_PADS) {
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < p.radius + 30) h = mix(p.y, h, smooth(p.radius, p.radius + 30, d));
  }
  for (const p of DISTRICT_PADS) {
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < p.radius + 26) h = mix(p.y, h, smooth(p.radius, p.radius + 26, d));
  }
  if (Math.max(Math.abs(x), Math.abs(z)) <= 48) return 4;
  let roadTotal = 0, roadWeight = 0, strongest = 0;
  for (const route of ROUTES) {
    const along = x * route.dx + z * route.dz;
    if (along < route.start - 8 || along > route.length + 24) continue;
    const cross = Math.abs(x * route.dz - z * route.dx);
    const weight = (1 - smooth(9, 22, cross)) * (1 - smooth(route.length + 8, route.length + 24, along));
    if (weight <= 0) continue;
    roadTotal += roadHeight(route, along) * weight; roadWeight += weight;
    strongest = Math.max(strongest, weight);
  }
  if (roadWeight) h = mix(h, roadTotal / roadWeight, strongest);
  // Las explanadas son absolutas: el cruce de dos accesos nunca deforma un edificio.
  for (const p of LANDMARK_PADS) if (Math.hypot(x - p.x, z - p.z) <= p.radius) h = p.y;
  return h;
}

const heights = new Float32Array(ROW * ROW);
for (let j = 0; j <= CELLS; j++) {
  for (let i = 0; i <= CELLS; i++) heights[j * ROW + i] = sampleHeight(i * TERRAIN_STEP - TERRAIN_EXTENT, j * TERRAIN_STEP - TERRAIN_EXTENT);
}

export function heightAt(x, z) {
  const gx = clamp((x + TERRAIN_EXTENT) / TERRAIN_STEP, 0, CELLS - 1e-9);
  const gz = clamp((z + TERRAIN_EXTENT) / TERRAIN_STEP, 0, CELLS - 1e-9);
  const i = Math.floor(gx), j = Math.floor(gz), u = gx - i, v = gz - j, n = j * ROW + i;
  const a = heights[n], b = heights[n + 1], c = heights[n + ROW], d = heights[n + ROW + 1];
  return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

export function normalAt(x, z) {
  const gx = clamp((x + TERRAIN_EXTENT) / TERRAIN_STEP, 0, CELLS - 1e-9);
  const gz = clamp((z + TERRAIN_EXTENT) / TERRAIN_STEP, 0, CELLS - 1e-9);
  const i = Math.floor(gx), j = Math.floor(gz), n = j * ROW + i;
  const a = heights[n], b = heights[n + 1], c = heights[n + ROW], d = heights[n + ROW + 1];
  const first = gx - i + gz - j <= 1;
  const sx = (first ? b - a : d - c) / TERRAIN_STEP, sz = (first ? c - a : d - b) / TERRAIN_STEP;
  const inv = 1 / Math.hypot(sx, 1, sz);
  return { x: -sx * inv, y: inv, z: -sz * inv };
}

export function isLand(x, z, margin = 0) {
  return Math.hypot(x, z) <= coastRadius(Math.atan2(z, x)) - Math.max(0, margin);
}

export function biomeAt(x, z) {
  if (!isLand(x, z)) return 'ocean';
  const h = heightAt(x, z);
  if (h < 2.5) return 'beach';
  if (Math.max(Math.abs(x), Math.abs(z)) <= 48) return 'compound';
  if (z < -85.5 * S && h > 20) return 'snow';
  if (x > 82.5 * S && z > -82.5 * S) return 'desert';
  if (x < -79.5 * S) return 'forest';
  return 'meadow';
}

function mixHex(a, b, t) {
  const r = Math.round(mix(a >> 16 & 255, b >> 16 & 255, t));
  const g = Math.round(mix(a >> 8 & 255, b >> 8 & 255, t));
  const bl = Math.round(mix(a & 255, b & 255, t));
  return r << 16 | g << 8 | bl;
}

export function biomeColor(x, z) {
  const h = heightAt(x, z);
  // Páramo de noche bajo la lluvia: musgo ceniciento, barro negro, polvo de
  // óxido, basalto mojado y nieve sucia. El minimapa lo aclara por su cuenta.
  if (!isLand(x, z)) return h > -2 ? 0x16323a : 0x0a1a24;
  let color = 0x3f493c;
  color = mixHex(color, 0x222f2b, smooth(-72 * S, -120 * S, x));
  const sand = smooth(73.5 * S, 111 * S, x) * smooth(-93 * S, -52.5 * S, z);
  color = mixHex(color, 0x5e4937, sand);
  if (z < -72 * S) {
    color = mixHex(color, 0x3c4448, smooth(16, 25, h));
    color = mixHex(color, 0x9aa6ad, smooth(24, 38, h));
  }
  const compound = 1 - smooth(45, 55, Math.max(Math.abs(x), Math.abs(z)));
  color = mixHex(color, 0x2c3036, compound);
  // Los barrios nuevos pisan hormigón mojado, como el distrito central.
  for (const p of DISTRICT_PADS) color = mixHex(color, 0x2c3036, 1 - smooth(p.radius - 4, p.radius + 6, Math.hypot(x - p.x, z - p.z)));
  color = mixHex(0x4b463c, color, smooth(1.5, 4.0, h));
  const grain = Math.sin(x * 0.22 + z * 0.12) * Math.cos(z * 0.18 - x * 0.08) * 0.045;
  return mixHex(color, grain > 0 ? 0x8fa0a8 : 0x0c1114, Math.abs(grain));
}

// Peso de cada textura de suelo en un punto: [hierba, bosque, arena] y
// [nieve, roca, tierra]. Sigue las mismas transiciones que `biomeColor`.
const SPLAT = ['grass', 'forest_floor', 'sand', 'snow', 'rock', 'dirt'];
export function splatWeights(x, z) {
  const w = [1, 0, 0, 0, 0, 0], h = heightAt(x, z);
  const blend = (layer, t) => {
    if (t <= 0) return;
    for (let i = 0; i < 6; i++) w[i] *= 1 - t;
    w[layer] += t;
  };
  blend(1, smooth(-72 * S, -120 * S, x));
  blend(2, smooth(73.5 * S, 111 * S, x) * smooth(-93 * S, -52.5 * S, z));
  if (z < -72 * S) { blend(4, smooth(16, 25, h)); blend(3, smooth(24, 38, h)); }
  blend(5, 1 - smooth(45, 55, Math.max(Math.abs(x), Math.abs(z))));
  for (const p of DISTRICT_PADS) blend(5, 1 - smooth(p.radius - 4, p.radius + 6, Math.hypot(x - p.x, z - p.z)));
  blend(2, 1 - smooth(1.5, 4.0, h));
  blend(4, 1 - smooth(0.72, 0.9, normalAt(x, z).y)); // las laderas empinadas muestran roca
  return w;
}

// DDA sobre la rejilla. Cada celda prueba sus dos planos y valida el triángulo.
// Evita un Raycaster sobre 56 448 caras para cada disparo y cada bot.
export function terrainRaycast(ox, oy, oz, dx, dy, dz, maxT) {
  if (!(maxT > 0)) return null;
  let enter = 0, exit = maxT;
  for (let axis = 0; axis < 2; axis++) {
    const o = axis ? oz : ox, d = axis ? dz : dx;
    if (Math.abs(d) < 1e-12) { if (o < -TERRAIN_EXTENT || o > TERRAIN_EXTENT) return null; }
    else {
      let lo = (-TERRAIN_EXTENT - o) / d, hi = (TERRAIN_EXTENT - o) / d;
      if (lo > hi) { const t = lo; lo = hi; hi = t; }
      enter = Math.max(enter, lo); exit = Math.min(exit, hi);
    }
  }
  if (enter > exit) return null;
  const x = ox + dx * (enter + 1e-8), z = oz + dz * (enter + 1e-8);
  let i = clamp(Math.floor((x + TERRAIN_EXTENT) / TERRAIN_STEP), 0, CELLS - 1);
  let j = clamp(Math.floor((z + TERRAIN_EXTENT) / TERRAIN_STEP), 0, CELLS - 1);
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0, stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const deltaX = stepX ? TERRAIN_STEP / Math.abs(dx) : Infinity;
  const deltaZ = stepZ ? TERRAIN_STEP / Math.abs(dz) : Infinity;
  let nextX = stepX ? ((i + (stepX > 0 ? 1 : 0)) * TERRAIN_STEP - TERRAIN_EXTENT - ox) / dx : Infinity;
  let nextZ = stepZ ? ((j + (stepZ > 0 ? 1 : 0)) * TERRAIN_STEP - TERRAIN_EXTENT - oz) / dz : Infinity;
  for (let visits = 0; visits <= CELLS * 2 + 2 && i >= 0 && i < CELLS && j >= 0 && j < CELLS; visits++) {
    const end = Math.min(nextX, nextZ, exit), n = j * ROW + i;
    const a = heights[n], b = heights[n + 1], c = heights[n + ROW], d = heights[n + ROW + 1];
    const x0 = i * TERRAIN_STEP - TERRAIN_EXTENT, z0 = j * TERRAIN_STEP - TERRAIN_EXTENT;
    let hit = Infinity, hitX = 0, hitZ = 0;
    for (let tri = 0; tri < 2; tri++) {
      const sx = (tri ? d - c : b - a) / TERRAIN_STEP;
      const sz = (tri ? d - b : c - a) / TERRAIN_STEP;
      const base = tri ? b + c - d : a;
      const denom = dy - sx * dx - sz * dz;
      if (Math.abs(denom) < 1e-10) continue;
      const t = (base + sx * (ox - x0) + sz * (oz - z0) - oy) / denom;
      if (t <= 1e-6 || t < enter - 1e-6 || t > end + 1e-6 || t >= hit) continue;
      const u = (ox + dx * t - x0) / TERRAIN_STEP, v = (oz + dz * t - z0) / TERRAIN_STEP;
      if (u < -1e-6 || u > 1 + 1e-6 || v < -1e-6 || v > 1 + 1e-6) continue;
      if (tri ? u + v < 1 - 1e-6 : u + v > 1 + 1e-6) continue;
      hit = t; hitX = sx; hitZ = sz;
    }
    if (hit < Infinity) {
      const inv = 1 / Math.hypot(hitX, 1, hitZ);
      return { t: hit, kind: 'ground', collider: null, nx: -hitX * inv, ny: inv, nz: -hitZ * inv };
    }
    if (end >= exit) break;
    enter = end;
    if (nextX <= nextZ) { i += stepX; nextX += deltaX; }
    else { j += stepZ; nextZ += deltaZ; }
  }
  return null;
}

// `textures` (opcional): mapas de suelo por bioma; sin ellos queda el color por vértice.
export function createTerrain(scene, textures = null) {
  const textured = !!textures && SPLAT.every((name) => textures[name]);
  const positions = new Float32Array(ROW * ROW * 3), colors = new Float32Array(positions.length);
  const splatA = textured ? new Float32Array(positions.length) : null;
  const splatB = textured ? new Float32Array(positions.length) : null;
  const indices = new Uint32Array(CELLS * CELLS * 6), color = new THREE.Color();
  for (let j = 0; j <= CELLS; j++) {
    for (let i = 0; i <= CELLS; i++) {
      const n = j * ROW + i, x = i * TERRAIN_STEP - TERRAIN_EXTENT, z = j * TERRAIN_STEP - TERRAIN_EXTENT;
      positions[n * 3] = x; positions[n * 3 + 1] = heights[n]; positions[n * 3 + 2] = z;
      color.setHex(biomeColor(x, z)); color.toArray(colors, n * 3);
      if (textured) {
        const w = splatWeights(x, z);
        splatA.set([w[0], w[1], w[2]], n * 3);
        splatB.set([w[3], w[4], w[5]], n * 3);
      }
    }
  }
  let k = 0;
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) {
    const n = j * ROW + i;
    indices[k++] = n; indices[k++] = n + ROW; indices[k++] = n + 1;
    indices[k++] = n + 1; indices[k++] = n + ROW; indices[k++] = n + ROW + 1;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (textured) {
    geometry.setAttribute('splatA', new THREE.BufferAttribute(splatA, 3));
    geometry.setAttribute('splatB', new THREE.BufferAttribute(splatB, 3));
  }
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  const groundMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, flatShading: true });
  // Polvo, motas de grava y manchas suaves dan escala al suelo a la altura
  // del jugador. Se atenúan a distancia para evitar parpadeos en el horizonte.
  patch(groundMaterial, textured ? 'soil:tex' : 'soil', (shader) => {
    declare(shader, 'vertex', 'varying vec2 vSoilXZ;\nvarying vec3 vSoilPos;');
    inject(shader, 'vertex', '#include <begin_vertex>', ' vSoilXZ = position.xz; vSoilPos = position;');
    if (textured) {
      SPLAT.forEach((name, i) => { shader.uniforms[`soil${i}`] = { value: textures[name] }; });
      declare(shader, 'vertex', 'attribute vec3 splatA;\nattribute vec3 splatB;\nvarying vec3 vSplatA;\nvarying vec3 vSplatB;');
      inject(shader, 'vertex', '#include <begin_vertex>', ' vSplatA = splatA; vSplatB = splatB;');
      declare(shader, 'fragment', 'varying vec3 vSplatA;\nvarying vec3 vSplatB;\n' + SPLAT.map((_, i) => `uniform sampler2D soil${i};`).join('\n'));
    }
    declare(shader, 'fragment', `varying vec2 vSoilXZ;
      varying vec3 vSoilPos;
      float soilHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float soilNoise(vec2 p) {
        vec2 cell = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(soilHash(cell), soilHash(cell + vec2(1.0, 0.0)), f.x),
          mix(soilHash(cell + vec2(0.0, 1.0)), soilHash(cell + vec2(1.0)), f.x), f.y);
      }`);
    inject(shader, 'fragment', '#include <color_fragment>', `
      float dust = soilNoise(vSoilXZ * 0.28);
      float fine = soilHash(floor(vSoilXZ * 15.0));
      float detail = 1.0 - smoothstep(0.045, 0.22, length(fwidth(vSoilXZ)));
      float compound = 1.0 - smoothstep(46.0, 55.0, max(abs(vSoilXZ.x), abs(vSoilXZ.y)));
      float soilSnow = 0.0;
      diffuseColor.rgb *= 0.88 + dust * 0.17 + (fine - 0.5) * detail * 0.16;
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.8, 0.85, 0.92), smoothstep(0.55, 0.85, dust) * compound * 0.5);` +
      (textured ? `
      // Cada capa se muestrea a dos escalas para que la repetición no se note de lejos.
      vec2 soilNear = vSoilXZ * 0.19, soilFar = vSoilXZ * 0.043 + 7.3;
      vec3 soil = vec3(0.0);
      soil += (texture2D(soil0, soilNear).rgb * 0.6 + texture2D(soil0, soilFar).rgb * 0.4) * vSplatA.x;
      soil += (texture2D(soil1, soilNear).rgb * 0.6 + texture2D(soil1, soilFar).rgb * 0.4) * vSplatA.y;
      soil += (texture2D(soil2, soilNear).rgb * 0.6 + texture2D(soil2, soilFar).rgb * 0.4) * vSplatA.z;
      soil += (texture2D(soil3, soilNear).rgb * 0.6 + texture2D(soil3, soilFar).rgb * 0.4) * vSplatB.x;
      soil += (texture2D(soil4, soilNear).rgb * 0.6 + texture2D(soil4, soilFar).rgb * 0.4) * vSplatB.y;
      soil += (texture2D(soil5, soilNear).rgb * 0.6 + texture2D(soil5, soilFar).rgb * 0.4) * vSplatB.z;
      diffuseColor.rgb = mix(diffuseColor.rgb, soil * (0.9 + dust * 0.2), 0.72);
      soilSnow = vSplatB.x;` : ''));
  });
  // Suelo mojado: todo se oscurece y se pule un poco, y en lo llano se forman
  // charcos que reflejan el entorno, con ondas de gota cerca de la cámara. El
  // distrito (asfalto y tierra apisonada) se encharca más; la nieve, casi nada.
  patch(groundMaterial, 'soil-wet', (shader) => {
    shader.uniforms.uWet = WET.amount;
    shader.uniforms.uWetTime = WET.time;
    shader.uniforms.uWetRain = WET.rain;
    declare(shader, 'fragment', `uniform float uWet;
      uniform float uWetTime;
      uniform float uWetRain;
      vec2 wetRipple(vec2 p, float t) {
        vec2 cell = floor(p), f = fract(p) - 0.5;
        float h = soilHash(cell), age = fract(t * 0.9 + h), d = length(f);
        float w = sin((d - age * 0.45) * 42.0) * (1.0 - age) * smoothstep(0.06, 0.0, abs(d - age * 0.45));
        return normalize(f + 1e-4) * w;
      }`);
    inject(shader, 'fragment', '#include <color_fragment>', `
      vec3 wetFace = normalize(cross(dFdx(vSoilPos), dFdy(vSoilPos)));
      float wetFlat = smoothstep(0.93, 0.992, abs(wetFace.y));
      float wetK = uWet * (1.0 - 0.85 * soilSnow);
      float wetMask = soilNoise(vSoilXZ * 0.11) * 0.65 + soilNoise(vSoilXZ * 0.37 + 9.1) * 0.35;
      float wetPuddle = smoothstep(mix(0.55, 0.44, compound), mix(0.65, 0.56, compound), wetMask) * wetFlat * wetK;
      wetPuddle *= 1.0 - 0.75 * smoothstep(70.0, 240.0, length(vViewPosition)); // de lejos (y desde el aire) no deslumbran
      float wetFilm = wetK * 0.75;
      diffuseColor.rgb *= mix(1.0, 0.6, max(wetFilm * 0.7, wetPuddle));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3), wetPuddle * 0.85);`);
    inject(shader, 'fragment', '#include <roughnessmap_fragment>', `
      roughnessFactor = mix(roughnessFactor, 0.5, wetFilm * (1.0 - wetPuddle));
      roughnessFactor = mix(roughnessFactor, 0.09, wetPuddle);`);
    inject(shader, 'fragment', '#include <metalnessmap_fragment>', `
      metalnessFactor = mix(metalnessFactor, 0.7, wetPuddle);`);
    inject(shader, 'fragment', '#include <normal_fragment_maps>', `
      if (wetPuddle > 0.01) {
        // El agua es plana aunque el terreno tenga facetas; las gotas la rizan cerca.
        float wetNear = (1.0 - smoothstep(14.0, 34.0, length(vViewPosition))) * uWetRain;
        vec2 wetRip = (wetRipple(vSoilXZ / 0.6, uWetTime) + wetRipple(vSoilXZ / 0.37 + 3.7, uWetTime * 1.3)) * wetNear;
        vec3 wetUp = normalize((viewMatrix * vec4(wetRip.x * 0.10, 1.0, wetRip.y * 0.10, 0.0)).xyz);
        normal = normalize(mix(normal, wetUp, wetPuddle));
      }`);
  });
  const ground = new THREE.Mesh(geometry, groundMaterial);
  ground.name = 'Isla · terreno transitable'; ground.receiveShadow = true;
  scene.add(ground);

  // Desde el lanzamiento a 340 m el antiguo cuadrado mostraba sus esquinas.
  // El océano llega mucho más allá del horizonte de niebla, sin más vértices.
  const seaGeometry = new THREE.PlaneGeometry(5200, 5200, 100, 100);
  seaGeometry.rotateX(-Math.PI / 2);
  const seaColors = new Float32Array(seaGeometry.attributes.position.count * 3);
  for (let n = 0; n < seaGeometry.attributes.position.count; n++) {
    const x = seaGeometry.attributes.position.getX(n), z = seaGeometry.attributes.position.getZ(n);
    const shoreDistance = Math.hypot(x, z) - coastRadius(Math.atan2(z, x));
    color.setHex(mixHex(0x1c5560, 0x06131f, smooth(0, 120 * S, shoreDistance))).toArray(seaColors, n * 3);
  }
  seaGeometry.setAttribute('color', new THREE.BufferAttribute(seaColors, 3));
  // De noche el mar es un espejo oscuro: refleja el entorno de neones y la luna.
  const seaMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.14, metalness: 0.62 });
  const waveTime = { value: 0 };
  patch(seaMaterial, 'sea', (shader) => {
    shader.uniforms.islandTime = waveTime;
    declare(shader, 'vertex', 'uniform float islandTime;\nvarying vec2 vSeaXZ;');
    inject(shader, 'vertex', '#include <begin_vertex>', `
      transformed.y += sin(position.x * 0.12 + islandTime * 0.6) * 0.065 + cos(position.z * 0.16 - islandTime * 0.45) * 0.045;
      vSeaXZ = position.xz;`);
    // Oleaje fino en la normal: rompe el reflejo en vetas en vez de un espejo perfecto.
    declare(shader, 'fragment', 'uniform float islandTime;\nvarying vec2 vSeaXZ;');
    inject(shader, 'fragment', '#include <normal_fragment_maps>', `
      vec2 seaWave = vec2(sin(vSeaXZ.x * 0.9 + islandTime * 1.3) + sin(vSeaXZ.y * 1.7 - islandTime * 0.9 + vSeaXZ.x * 0.6),
        cos(vSeaXZ.y * 1.1 + islandTime * 1.1) + sin(vSeaXZ.x * 2.1 + islandTime * 0.7 - vSeaXZ.y * 0.4));
      float seaNear = 1.0 - smoothstep(60.0, 260.0, length(vViewPosition));
      normal = normalize(normal + (viewMatrix * vec4(seaWave.x, 0.0, seaWave.y, 0.0)).xyz * 0.045 * seaNear);`);
  });
  const sea = new THREE.Mesh(seaGeometry, seaMaterial);
  sea.name = 'Océano'; sea.position.y = WATER_LEVEL;
  sea.onBeforeRender = () => { waveTime.value = performance.now() * 0.001; };
  scene.add(sea);

  // Dos líneas discontinuas de espuma ayudan a leer el litoral desde tierra y desde arriba.
  const foamPositions = [], foamIndices = [];
  for (let band = 0; band < 2; band++) for (let n = 0; n < 240; n++) {
    if ((n + band * 4) % 13 > 8) continue;
    const a = n / 240 * Math.PI * 2, b = (n + 1) / 240 * Math.PI * 2;
    const ra = coastRadius(a) + 2.5 + band * 3.5, rb = coastRadius(b) + 2.5 + band * 3.5;
    const base = foamPositions.length / 3, width = band ? 0.24 : 0.45;
    foamPositions.push(Math.cos(a) * ra, WATER_LEVEL + 0.13, Math.sin(a) * ra,
      Math.cos(a) * (ra + width), WATER_LEVEL + 0.13, Math.sin(a) * (ra + width),
      Math.cos(b) * rb, WATER_LEVEL + 0.13, Math.sin(b) * rb,
      Math.cos(b) * (rb + width), WATER_LEVEL + 0.13, Math.sin(b) * (rb + width));
    foamIndices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  }
  const foamGeo = new THREE.BufferGeometry();
  foamGeo.setAttribute('position', new THREE.Float32BufferAttribute(foamPositions, 3));
  foamGeo.setIndex(foamIndices);
  const foam = new THREE.Mesh(foamGeo, new THREE.MeshBasicMaterial({ color: 0x6f9aa8, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide }));
  foam.name = 'Espuma costera'; scene.add(foam);

  // Dos arroyos bajan por las terrazas de basalto. Cada vértice se apoya en
  // heightAt: el agua nace en la cornisa real y termina a nivel del océano.
  const waterfallTime = { value: 0 };
  const cascadeMaterial = new THREE.MeshStandardMaterial({ color: 0x3f98a2, emissive: 0x0e5a66,
    emissiveIntensity: 0.6, roughness: 0.28, metalness: 0.1, side: THREE.DoubleSide, transparent: true, opacity: 0.94 });
  cascadeMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.cascadeTime = waterfallTime;
    shader.vertexShader = 'varying vec2 vCascade;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vCascade = uv;');
    shader.fragmentShader = 'varying vec2 vCascade;\nuniform float cascadeTime;\n' + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      float streams = sin(vCascade.x * 34.0 + sin(vCascade.y * 24.0) * 1.7) * 0.5 + 0.5;
      float rush = pow(sin(vCascade.y * 118.0 - cascadeTime * 9.0 + vCascade.x * 7.0) * 0.5 + 0.5, 5.0);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.98, 1.0), streams * 0.28 + rush * 0.4);
      diffuseColor.a *= smoothstep(0.0, 0.1, vCascade.x) * (1.0 - smoothstep(0.9, 1.0, vCascade.x));`);
  };
  const waterfalls = [];
  for (const [number, angle] of [2.38, 2.61].entries()) {
    const verts = [], uv = [], triangles = [], segments = 48;
    const radial = coastRadius(angle), width = number ? 2.6 : 3.8;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, radius = radial - 39 * S + t * (39 * S + 8);
      const bend = Math.sin(t * Math.PI * 2) * 0.7;
      for (const side of [-1, 1]) {
        const offset = bend + side * width * (0.38 + t * 0.25);
        const x = Math.cos(angle) * radius - Math.sin(angle) * offset;
        const z = Math.sin(angle) * radius + Math.cos(angle) * offset;
        verts.push(x, Math.max(WATER_LEVEL + 0.16, heightAt(x, z) + 0.14), z);
        uv.push((side + 1) / 2, t);
      }
      if (i < segments) { const n = i * 2; triangles.push(n, n + 2, n + 1, n + 1, n + 2, n + 3); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(triangles); geo.computeVertexNormals();
    const cascade = new THREE.Mesh(geo, cascadeMaterial);
    cascade.name = `Cascada costera ${number + 1}`;
    cascade.onBeforeRender = () => { waterfallTime.value = performance.now() * 0.001; };
    scene.add(cascade); waterfalls.push(cascade);
    const pool = new THREE.Mesh(new THREE.CircleGeometry(width * 1.7, 24),
      new THREE.MeshBasicMaterial({ color: 0x7fa6b0, transparent: true, opacity: 0.32, depthWrite: false }));
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(Math.cos(angle) * (radial + 7), WATER_LEVEL + 0.17, Math.sin(angle) * (radial + 7));
    pool.name = 'Espuma al pie de cascada'; scene.add(pool);
  }
  return { ground, sea, foam, waterfalls };
}
