// Mundo: colisionadores, trazado de rayos y generación del mapa.
import * as THREE from 'three';
import { rng32, PLAYERS, ARENA, keep } from './util.js';
import { rayAABB, hitN, rampHeight } from './physics.js';
import { std, triplanar, wet, facade } from './materials.js';
import { lightSite, nearestSite } from './lights.js';
import { batchReach, batchVisible, batchCasts, batchDetail } from './cull.js';
import { PALETTE } from './mood.js';
import { heightAt, normalAt, isLand, biomeAt, coastRadius, terrainRaycast, createTerrain, urbanAt, ISLAND_SCALE, TERRAIN_EXTENT } from './terrain.js';
import { ColliderGrid } from './collider-grid.js';
import { addCitadel } from './citadel.js';
import { addStructures } from './structures.js';

const unitBox = keep(new THREE.BoxGeometry(1, 1, 1));

export class World {
  constructor(scene) {
    this.scene = scene;
    this.boxes = [];
    this.ramps = [];
    this.pods = [];      // posiciones para cápsulas de suministro
    this.spawns = [];
    this.landmarks = [];
    this.decor = [];     // chatarra tecnológica colocada: { name, x, z }
    // Luces del mapa: cualquier constructor añade aquí con `addLight`; js/lights.js
    // las dibuja todas en tres lotes y reparte las pocas luces reales.
    this.lights = [];
    // Lotes estáticos ya creados, para no dibujar los que tapa la niebla (`cull`).
    this.batches = [];
    // Estructuras de la v0.7 (js/structures.js): { kind, x, z, hx, hz, y, height, biome }.
    this.structures = [];
    // Emisores de ambiente: salidas de vapor y arcos eléctricos { x, y, z }.
    this.vents = [];
    this.arcs = [];
    this.emitT = 0;
    this.boxGrid = new ColliderGrid();
    this.rampGrid = new ColliderGrid();
  }

  groundHeight(x, z) { return heightAt(x, z); }
  groundNormal(x, z) { return normalAt(x, z); }
  isLand(x, z, margin = 0) { return isLand(x, z, margin); }
  queryBoxes(x0, z0, x1, z1) { return this.boxGrid.query(x0, z0, x1, z1); }
  queryRamps(x0, z0, x1, z1) { return this.rampGrid.query(x0, z0, x1, z1); }

  // Declara una luz en (x, y, z). `options`: { kind: 'lamp' | 'neon' | 'window' | 'beacon',
  // radius, intensity, flicker, cone, pool, halo, ground } (ver js/lights.js).
  addLight(x, y, z, color, options) {
    const site = lightSite(x, y, z, color, options);
    this.lights.push(site);
    return site;
  }

  // Rótulo o farola encendida más cercana (para el zumbido eléctrico), o null.
  nearestNeon(x, y, z) { return nearestSite(this.lights, x, y, z); }

  // Vapor y chispazos cercanos (cada 0,3 s desde `Game.update`). Solo sonido:
  // el azar no toca nada del juego.
  ambientFx(x, y, z, sfx) {
    this.emitT++;
    const pick = (list, reach) => {
      let best = null, bd = reach * reach;
      for (let i = 0; i < list.length; i++) {
        const s = list[i], d2 = (s.x - x) ** 2 + (s.y - y) ** 2 + (s.z - z) ** 2;
        if (d2 < bd) { bd = d2; best = s; }
      }
      return best;
    };
    if (this.emitT % 7 === 0) { const v = pick(this.vents, 14); if (v && Math.random() < 0.7) sfx.steamAt?.(v.x, v.y, v.z, 0.8); }
    if (this.emitT % 5 === 2) { const a = pick(this.arcs, 16); if (a && Math.random() < 0.5) sfx.sparkAt?.(a.x, a.y, a.z, 0.8); }
  }

  // Oculta los lotes que la niebla ya cubre y apaga las sombras de los que
  // quedan fuera de la caja de sombras. `aerial` 0..1: vista abierta de la caída.
  // `small` y `large` 0..1: recorte de alcance del nivel de calidad (QUALITY.reach / reachLarge).
  cull(cam, fogFar, aerial = 0, extent = 42, small = 1, large = 1) {
    const list = this.batches;
    for (let i = 0; i < list.length; i++) {
      const b = list[i], d = Math.hypot(b.x - cam.x, b.z - cam.z) - b.r;
      const visible = batchVisible(d, b.reach, fogFar, aerial, batchDetail(b.reach, b.prop, small, large));
      if (b.mesh.visible !== visible) b.mesh.visible = visible;
      const casts = b.casts && batchCasts(d, extent);
      if (b.mesh.castShadow !== casts) b.mesh.castShadow = casts;
    }
  }

  // Una costa continua sustituye las cuatro paredes invisibles del recinto.
  constrainPosition(b) {
    const angle = Math.atan2(b.z, b.x), d = Math.hypot(b.x, b.z);
    const limit = coastRadius(angle) - (b.r || 0.38) - 2.5;
    if (d > limit) {
      const nx = b.x / d, nz = b.z / d;
      b.x = nx * limit; b.z = nz * limit;
      const outward = b.vx * nx + b.vz * nz;
      if (outward > 0) { b.vx -= outward * nx; b.vz -= outward * nz; }
    }
  }

  // Material bajo los pies, para elegir el sonido de las pisadas.
  surfaceAt(b) {
    const s = b.support;
    if (s) return s.piece ? 'metal' : s.surface || 'concrete';
    const biome = biomeAt(b.x, b.z);
    if (biome === 'beach' || biome === 'desert') return 'sand';
    if (biome === 'snow') return 'snow';
    return biome === 'compound' || urbanAt(b.x, b.z) > 0.6 ? 'concrete' : 'grass';
  }

  // ¿Hay algo sólido por encima de ese punto (un techo, una pasarela, una pieza
  // construida)? `y` es la altura de la cabeza. Decide si la lluvia suena al
  // aire libre o repiqueteando en la cubierta.
  coveredAt(x, y, z, reach = 14) {
    for (const c of this.queryBoxes(x, z, x, z)) {
      if (c.min.y >= y - 0.4 && c.min.y <= y + reach && c.min.x <= x && c.max.x >= x && c.min.z <= z && c.max.z >= z) return true;
    }
    return false;
  }

  addBox(x0, y0, z0, x1, y1, z1, extra) {
    const c = { min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 }, piece: null, ...extra };
    this.boxes.push(c);
    this.boxGrid.insert(c, x0, z0, x1, z1);
    return c;
  }

  addRamp(x0, z0, x1, z1, y0, rise, dir, extra) {
    const rp = { x0, z0, x1, z1, y0, rise, dir, solid: false, piece: null, ...extra };
    this.ramps.push(rp);
    this.rampGrid.insert(rp, x0, z0, x1, z1);
    return rp;
  }

  remove(c) {
    let i = this.boxes.indexOf(c);
    if (i >= 0) { this.boxes.splice(i, 1); this.boxGrid.remove(c); return; }
    i = this.ramps.indexOf(c);
    if (i >= 0) { this.ramps.splice(i, 1); this.rampGrid.remove(c); }
  }

  // Devuelve { t, kind, collider, nx, ny, nz } del impacto más cercano o null.
  raycast(ox, oy, oz, dx, dy, dz, maxT) {
    let best = maxT, res = null;
    for (const c of this.boxGrid.ray(ox, oz, dx, dz, maxT)) {
      const t = rayAABB(ox, oy, oz, dx, dy, dz, c.min.x, c.min.y, c.min.z, c.max.x, c.max.y, c.max.z);
      if (t > 0 && t < best) { best = t; res = { t, kind: 'box', collider: c, nx: hitN[0], ny: hitN[1], nz: hitN[2] }; }
    }
    for (const rp of this.rampGrid.ray(ox, oz, dx, dz, best)) {
      const alongX = rp.dir % 2 === 0;
      const L = alongX ? rp.x1 - rp.x0 : rp.z1 - rp.z0;
      const ux = rp.dir === 0 ? 1 : rp.dir === 2 ? -1 : 0;
      const uz = rp.dir === 1 ? 1 : rp.dir === 3 ? -1 : 0;
      const px = rp.dir === 2 ? rp.x1 : rp.x0, pz = rp.dir === 3 ? rp.z1 : rp.z0;
      const k = rp.rise / L;
      const f0 = rp.y0 + k * ((ox - px) * ux + (oz - pz) * uz) - oy; // > 0: origen bajo la superficie
      const den = k * (dx * ux + dz * uz) - dy;
      if (Math.abs(den) > 1e-7) {
        const t = -f0 / den;
        if (t > 0 && t < best) {
          const hx = ox + dx * t, hz = oz + dz * t;
          if (hx >= rp.x0 && hx <= rp.x1 && hz >= rp.z0 && hz <= rp.z1) {
            const s = (f0 > 0 ? -1 : 1) / Math.hypot(k, 1);
            best = t;
            res = { t, kind: 'ramp', collider: rp, nx: -k * ux * s, ny: s, nz: -k * uz * s };
          }
        }
      }
      if (rp.solid) {
        const t = rayAABB(ox, oy, oz, dx, dy, dz, rp.x0, rp.y0, rp.z0, rp.x1, rp.y0 + rp.rise, rp.z1);
        if (t > 0 && t < best) {
          const ex = ox + dx * t, ey = oy + dy * t, ez = oz + dz * t;
          if (ey <= rampHeight(rp, ex, ez) + 0.01) {
            best = t;
            res = { t, kind: 'box', collider: rp, nx: hitN[0], ny: hitN[1], nz: hitN[2] };
          }
        }
      }
    }
    const terrain = terrainRaycast(ox, oy, oz, dx, dy, dz, best);
    return terrain || res;
  }

  // ¿Hay sitio libre para un personaje alrededor de (x, z)?
  isFree(x, z, margin = 1) {
    if (!isLand(x, z, margin + 3) || normalAt(x, z).y < 0.78) return false;
    const y = heightAt(x, z);
    for (const c of this.queryBoxes(x - margin, z - margin, x + margin, z + margin)) {
      if (c.max.y <= y + 0.08 || c.min.y >= y + 2.2) continue;
      if (x + margin > c.min.x && x - margin < c.max.x && z + margin > c.min.z && z - margin < c.max.z) return false;
    }
    for (const rp of this.queryRamps(x - margin, z - margin, x + margin, z + margin)) {
      if (x + margin > rp.x0 && x - margin < rp.x1 && z + margin > rp.z0 && z - margin < rp.z1) return false;
    }
    return true;
  }
}

// ---------------------------------------------------------------------------
// Generación del mapa
// ---------------------------------------------------------------------------

// Especies de árbol por zona, con su peso. Se eligen con la secuencia visual,
// así que el mapa jugable es el mismo sea cual sea el reparto.
// v0.7: páramo bajo la lluvia. Domina el árbol seco; `cy_tree` es el árbol
// muerto con guirnaldas de luz que alguien colgó antes de irse.
const FOREST_TREES = [['tree_dead', 40], ['cy_tree', 10], ['tree_spruce', 20], ['tree_oak', 16], ['tree_birch', 14]];
const MEADOW_TREES = [['tree_dead', 50], ['cy_tree', 14], ['tree_acacia', 18], ['tree_oak', 18]];
const NORTH_TREES = [['tree_dead', 36], ['cy_tree', 6], ['tree_pine', 34], ['tree_spruce', 24]];
const SNOW_TREES = [['tree_pine_snow', 38], ['tree_fir_snow', 32], ['tree_dead', 30]];
export const TREE_TARGET = 460;
// Altura de cada especie respecto a la altura base del árbol.
const TREE_SCALE = {
  tree_oak: 1.1, tree_maple: 1.1, tree_birch: 1.25, tree_acacia: 0.95, tree_dead: 0.95, cy_tree: 1.0,
  tree_pine: 1.3, tree_pine_snow: 1.3, tree_spruce: 1.7, tree_fir_snow: 0.9,
};
// Matices de follaje: apagados y fríos, de hoja mojada, ceniza y óxido.
const SHADES = [[0.62, 0.68, 0.66], [0.54, 0.62, 0.64], [0.7, 0.64, 0.56], [0.46, 0.54, 0.56], [0.66, 0.58, 0.62], [0.56, 0.64, 0.58]];

function weighted(table, r) {
  let total = 0;
  for (const [, w] of table) total += w;
  r *= total;
  for (const [value, w] of table) { r -= w; if (r <= 0) return value; }
  return table[0][0];
}

// Chatarra tecnológica. Por pieza: [alto del modelo en metros, semiancho X y
// semifondo Z de su caja de colisión, alto de la caja (0 = solo visual), extras].
// Son números fijos: la caja no depende de que el modelo esté cargado.
export const JUNK = {
  deco_mech: [5, 1.5, 1.5, 3.2, { noClimb: true }],
  deco_mech_fallen: [4.8, 1.25, 2.4, 1.65, { noClimb: true }],
  deco_dish: [4, 0.9, 0.9, 1.7, { noClimb: true }],
  deco_rack: [2.2, 0.6, 0.6, 2.1],
  deco_generator: [1.6, 0.8, 0.55, 1.3],
  deco_car: [1.6, 1.9, 1.0, 1.2],
  deco_billboard: [4.4, 2.4, 0.25, 4.3, { noClimb: true }], // dos postes y el panel en alto
  deco_spool: [1.5, 0.65, 0.7, 1.4, { surface: 'wood' }],
  deco_tower: [9, 1.3, 1.3, 3.4, { noClimb: true }],        // solo la base; el tramo caído no colisiona
  deco_scrap: [0.8, 0.7, 0.7, 0],
  deco_terminal: [1.7, 0.38, 0.33, 1.6, { noClimb: true }],
};
export const JUNK_MODELS = { deco_mech_fallen: 'deco_mech' };
const TOWER_BASE = 2.25; // m del centro del modelo de la torre a su base
// Emplazamientos: [pieza, desplazamiento local en X y en Z, cuartos de vuelta de más].
const SITES = {
  antena: [['deco_tower', 0, 0, 0], ['deco_generator', 3.6, 0.8, 1], ['deco_terminal', 2.9, -2.4, 0], ['deco_spool', -3.4, 1.6, 0]],
  coloso: [['deco_mech', 0, 0, 0], ['deco_scrap', 3.4, 1.2, 0], ['deco_scrap', -2.8, -3.2, 0], ['deco_spool', -3.6, 2.2, 1]],
  caido: [['deco_mech_fallen', 0, 0, 0], ['deco_scrap', 3.4, 1.5, 0], ['deco_generator', -3.2, 1.6, 1], ['deco_terminal', 3, -2.2, 0]],
  cementerio: [['deco_mech_fallen', -3.8, 0, 0], ['deco_mech_fallen', 3.3, 1.2, 1], ['deco_scrap', -0.3, 4.3, 0], ['deco_scrap', 0.1, -3.3, 0]],
  enlace: [['deco_dish', 0, 0, 0], ['deco_terminal', 2.6, 1.4, 1], ['deco_generator', -2.9, -1.6, 0]],
  siniestro: [['deco_car', 0, 0, 0], ['deco_car', 1.4, 4.6, 1], ['deco_scrap', -3.2, 2.4, 0]],
  arcen: [['deco_car', 0, 0, 0], ['deco_scrap', 3.1, 0.4, 0]],
  cartel: [['deco_billboard', 0, 0, 0], ['deco_scrap', 1.2, 2.2, 0]],
  reclamo: [['deco_billboard', 0, 0, 0], ['deco_car', 0.5, 3.6, 0], ['deco_scrap', -3, 2.6, 0]],
  servidores: [['deco_rack', -0.75, 0, 0], ['deco_rack', 0.75, 0, 0], ['deco_terminal', 2.3, 0.3, 0], ['deco_generator', -0.2, -2.4, 0]],
  acopio: [['deco_spool', 0, 0, 0], ['deco_spool', 1.9, 0.6, 1], ['deco_scrap', -1.6, 1.4, 0], ['deco_generator', 0.4, -2.6, 0]],
  desguace: [['deco_scrap', 0, 0, 0], ['deco_scrap', 2.2, 1, 0], ['deco_scrap', -1.4, 2, 0], ['deco_car', 0.6, -3.2, 0], ['deco_rack', -3.2, -0.6, 0]],
};
// Reparto: [emplazamiento, zona, biomas]. `recinto` es el distrito central, `via`
// el arcén de sus dos calles, `borde` su contorno e `isla` el resto, donde se
// busca primero el primer bioma de la lista, luego cualquiera de ella y al
// final cualquier sitio: así hay restos en todos los biomas.
const JUNK_PLAN = [
  ['servidores', 'recinto'], ['arcen', 'via'], ['cartel', 'recinto'], ['acopio', 'recinto'], ['arcen', 'via'], ['servidores', 'recinto'],
  ['desguace', 'borde'], ['desguace', 'borde'], ['cartel', 'borde'],
  ['antena', 'isla', ['snow', 'forest']], ['coloso', 'isla', ['forest', 'meadow']], ['enlace', 'isla', ['desert', 'beach']],
  ['siniestro', 'isla', ['beach', 'desert']], ['reclamo', 'isla', ['meadow', 'desert']],
  ['antena', 'isla', ['meadow', 'desert']], ['coloso', 'isla', ['snow', 'meadow']], ['enlace', 'isla', ['snow', 'forest']],
  ['siniestro', 'isla', ['desert', 'meadow']], ['reclamo', 'isla', ['desert', 'forest']],
  ['antena', 'isla', ['forest', 'snow']], ['coloso', 'isla', ['desert', 'forest']], ['enlace', 'isla', ['meadow', 'beach']],
  ['acopio', 'isla', ['beach', 'snow']],
];
// Más superficie y más densidad: tres cinturones de restos en los biomas,
// además de los emplazamientos reconocibles del distrito original.
const ISLAND_SALVAGE = JUNK_PLAN.filter(([, zone]) => zone === 'isla');
JUNK_PLAN.push(...ISLAND_SALVAGE, ...ISLAND_SALVAGE);
for (const biome of ['forest', 'snow', 'desert', 'meadow']) {
  JUNK_PLAN.push(['caido', 'isla', [biome]], ['cementerio', 'isla', [biome]]);
}

// Color por ejemplar: uno de los matices, con un punto de variación propia.
function shade(vr, amount = 1) {
  const s = SHADES[Math.floor(vr() * SHADES.length)], k = 0.92 + vr() * 0.16;
  return [1 + (s[0] * k - 1) * amount, 1 + (s[1] * k - 1) * amount, 1 + (s[2] * k - 1) * amount];
}

function wedgeGeometry() {
  // Prisma triangular unitario: sube de x=-0.5 (y=0) a x=+0.5 (y=1), z en [-0.5, 0.5].
  const a = [-0.5, 0, -0.5], b = [0.5, 0, -0.5], c = [0.5, 1, -0.5];
  const d = [-0.5, 0, 0.5], e = [0.5, 0, 0.5], f = [0.5, 1, 0.5];
  const tris = [
    a, c, b, d, e, f,       // laterales
    a, d, f, a, f, c,       // pendiente
    b, c, f, b, f, e,       // trasera
    a, b, e, a, e, d,       // base
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  geo.computeVertexNormals();
  return geo;
}

// `assets` (opcional) aporta modelos GLB y texturas; sin él se dibuja con primitivas.
export function buildArena(world, scene, seed, mode, assets = null) {
  const rng = rng32(seed), dense = mode === 'nobuild';
  // La variación puramente visual usa su propia secuencia: colisiones, suministros
  // y apariciones son idénticos con o sin recursos cargados.
  const vr = rng32(seed ^ 0x5bd1e995);
  const T = assets?.textures || {};
  createTerrain(scene, T);
  // Con textura, el color del material pasa a ser un tinte claro sobre ella.
  // Todo lo construido está mojado: `pool` es cuánto se encharcan sus caras superiores.
  const tex = (name, plain, tint, scale, extra, pool = 0.45) => wet(triplanar(std(T[name] ? tint : plain, extra), T[name], scale), { pool });
  // Tira o panel de luz: brilla por encima del umbral del resplandor, no recibe ni da sombra.
  const neon = (hex, intensity = 3.4) => {
    const material = std(hex, { emissive: hex, emissiveIntensity: intensity, roughness: 0.4 });
    material.userData.neon = true;
    return material;
  };
  const M = {
    ivory: tex('wall_ivory', 0x6f787f, 0xa9b2b9, 0.3), dark: tex('concrete_dark', 0x2e363b, 0x8a959b, 0.45),
    metal: tex('metal_dark', 0x1f2f3a, 0xaebccb, 0.5, { metalness: 0.6, roughness: 0.4 }),
    teal: tex('metal_painted', 0x1c5f66, 0x2a8a8f, 0.4), orange: tex('metal_painted', 0x9c4a22, 0xc2683a, 0.4),
    yellow: tex('metal_painted', 0x8f7426, 0xbd9c40, 0.4), stone: tex('stone_ruin', 0x4a5357, 0x97a2a6, 0.4),
    sandstone: tex('sandstone', 0x6a5140, 0xb09680, 0.3), timber: tex('wood_planks', 0x3b2c25, 0x93806f, 0.5),
    trunk: std(0x33291f), road: tex('asphalt', 0x1c2126, 0xb4bdc2, 0.25, { roughness: 0.5 }, 0.95),
    forest: std(0x1f3a33), pine: std(0x1c3434), snow: std(0x9aa6ad), grass: std(0x34443a),
    glow: neon(0x44cdb9, 3.6), amber: neon(PALETTE.amber, 3.0),
    cyan: neon(PALETTE.cyan, 3.6), magenta: neon(PALETTE.magenta, 3.6), violet: neon(PALETTE.violet, 4.2),
    hot: neon(PALETTE.hot, 3.2), ice: neon(PALETTE.ice, 3.0), white: neon(PALETTE.white, 2.2),
    solar: std(0x254f70, { metalness: 0.55, roughness: 0.23 }),
    rust: tex('metal_dark', 0x8f583d, 0xbf8660, 0.65, { metalness: 0.35, roughness: 0.95 }),
  };
  // Fachadas con ventanas encendidas para bloques altos (torres, bloques de pisos).
  M.tower = facade(tex('concrete_dark', 0x2b3440, 0x7d8894, 0.4, undefined, 0.2), { cellX: 1.7, cellY: 3, lit: 0.34, intensity: 1.7 });
  M.towerMetal = facade(tex('metal_dark', 0x1c2a36, 0x8496a8, 0.5, { metalness: 0.4, roughness: 0.45 }, 0.2), { cellX: 2.4, cellY: 3, lit: 0.26, intensity: 1.9 });
  M.towerWarm = facade(tex('wall_ivory', 0x6f685f, 0x9a9388, 0.3, undefined, 0.2), { cellX: 1.3, cellY: 3, lit: 0.42, intensity: 1.6 });
  const wedgeGeo = wedgeGeometry(), rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const coneGeo = new THREE.ConeGeometry(1, 1, 7), trunkGeo = new THREE.CylinderGeometry(0.7, 1, 1, 7);
  const sphereGeo = new THREE.IcosahedronGeometry(1, 0);
  const batches = new Map(), occupied = [];
  const dummy = new THREE.Object3D(), tintColor = new THREE.Color();
  // Los modelos se agrupan además por sector de 56 m: cada lote tiene su propia
  // esfera envolvente y la cámara descarta los bosques que quedan fuera de vista.
  // `tone`: color [r, g, b] propio de ese ejemplar (multiplica al del material).
  // Las primitivas (cajas, cuñas, conos: toda la arquitectura) no se instancian:
  // se funden en una sola malla por material y sector de 168 m. Un edificio
  // nuevo con los materiales de siempre no añade ni un dibujo.
  const inst = (geo, material, x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0, chunked = true, tone = null) => {
    const fused = geo.userData.noShadow === undefined && !tone; // los modelos GLB siempre definen noShadow
    const size = fused ? 168 : 56;
    const chunk = chunked ? `${Math.floor((x + TERRAIN_EXTENT) / size)},${Math.floor((z + TERRAIN_EXTENT) / size)}` : '';
    // El neón nunca da sombra y tiene que verse de lejos: no se separa en lote «pequeño».
    const tiny = !!geo.userData.tiny && !material.userData.neon;
    const key = fused ? `fused:${tiny ? 1 : 0}:${material.uuid}:${chunk}` : `${geo.uuid}:${material.uuid}:${chunk}`;
    if (!batches.has(key)) batches.set(key, { geo, material, transforms: [], fused, tiny });
    batches.get(key).transforms.push([x, y, z, sx, sy, sz, rx, ry, rz, tone, geo]);
  };
  const mark = (x0, z0, x1, z1) => occupied.push({ x0, z0, x1, z1 });
  // ¿Queda libre ese rectángulo exacto? (`clear` prueba un cuadrado alrededor de un punto).
  const free = (x0, z0, x1, z1) => !occupied.some(o => x1 > o.x0 && x0 < o.x1 && z1 > o.z0 && z0 < o.z1);
  const clear = (x, z, r = 2) => !occupied.some(o => x + r > o.x0 && x - r < o.x1 && z + r > o.z0 && z - r < o.z1);
  const block = (x0, y0, z0, x1, y1, z1, material, collide = true) => {
    inst(unitBox, material, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, x1 - x0, y1 - y0, z1 - z0);
    if (collide) world.addBox(x0, y0, z0, x1, y1, z1, material === M.timber ? { surface: 'wood' } : undefined);
  };
  const wedge = (x0, z0, x1, z1, y, rise, dir, material = M.dark) => {
    const along = dir % 2 === 0 ? x1 - x0 : z1 - z0, across = dir % 2 === 0 ? z1 - z0 : x1 - x0;
    inst(wedgeGeo, material, (x0 + x1) / 2, y, (z0 + z1) / 2, along, rise, across, 0, [0, -Math.PI / 2, Math.PI, Math.PI / 2][dir]);
    world.addRamp(x0, z0, x1, z1, y, rise, dir, { solid: true, surface: material === M.timber ? 'wood' : undefined });
  };
  const pod = (x, z, y = heightAt(x, z)) => { world.pods.push({ x, y, z }); mark(x - 1.2, z - 1.2, x + 1.2, z + 1.2); };
  const landmark = (name, x, z, color) => world.landmarks.push({ name, x, z, color });
  // Luz del mapa (ver World.addLight) y farola completa: poste con colisión
  // fina, brazo hacia (dx, dz), lámpara que brilla y su haz. No ocupa sitio en
  // el reparto de cápsulas ni de chatarra.
  const light = (x, y, z, color, options) => world.addLight(x, y, z, color, options);
  const LAMP_GLOW = { [PALETTE.cyan]: 'cyan', [PALETTE.magenta]: 'magenta', [PALETTE.amber]: 'amber', [PALETTE.violet]: 'violet', [PALETTE.ice]: 'ice' };
  const lamp = (x, z, color = PALETTE.cyan, dx = 1, dz = 0, height = 5, base = heightAt(x, z)) => {
    block(x - 0.09, base - 0.3, z - 0.09, x + 0.09, base + height, z + 0.09, M.metal, false);
    world.addBox(x - 0.16, base - 0.3, z - 0.16, x + 0.16, base + height, z + 0.16, { noClimb: true, trunk: true });
    const ax = x + dx * 1.3, az = z + dz * 1.3;
    block(Math.min(x, ax) - 0.06, base + height - 0.14, Math.min(z, az) - 0.06, Math.max(x, ax) + 0.06, base + height, Math.max(z, az) + 0.06, M.metal, false);
    block(ax - 0.28 - Math.abs(dx) * 0.12, base + height - 0.24, az - 0.28 - Math.abs(dz) * 0.12, ax + 0.28 + Math.abs(dx) * 0.12, base + height - 0.14, az + 0.28 + Math.abs(dz) * 0.12, M[LAMP_GLOW[color] || 'white'], false);
    return light(ax, base + height - 0.3, az, color, { kind: 'lamp', ground: base + 0.04 });
  };
  // --- Modelos 3D, con las primitivas de siempre como alternativa ---
  const modelName = (name) => JUNK_MODELS[name] || name;
  const has = (name) => !!assets?.model?.(modelName(name));
  const natural = (name, height) => assets.natural(modelName(name), height);
  const prop = (name, x, y, z, w, h, d, ry = 0, tint, tone = null) => {
    name = modelName(name);
    const parts = tint === undefined ? assets.model(name).parts : assets.tinted(name, tint);
    for (const p of parts) inst(p.geometry, p.material, x, y, z, w, h, d, 0, ry, 0, true, tone);
  };
  const tintOf = (material, amount) => new THREE.Color(0xffffff).lerp(material.color, amount).getHex();
  const quarter = () => Math.floor(vr() * 4) * Math.PI / 2;
  // Barrera de hormigón: tramos de unos 2 m para no deformar el modelo.
  const barrier = (x0, y0, z0, x1, y1, z1) => {
    const alongX = x1 - x0 >= z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const length = alongX ? x1 - x0 : z1 - z0, half = 0.42;
    if (alongX) { z0 = cz - half; z1 = cz + half; } else { x0 = cx - half; x1 = cx + half; }
    if (!has('barrier')) { block(x0, y0, z0, x1, y1, z1, M.dark); return; }
    world.addBox(x0, y0, z0, x1, y1, z1);
    const n = Math.max(1, Math.round(length / 2)), step = length / n;
    for (let k = 0; k < n; k++) {
      const off = -length / 2 + step * (k + 0.5);
      prop('barrier', alongX ? cx + off : cx, y0, alongX ? cz : cz + off, step, y1 - y0, half * 2 + 0.16, alongX ? 0 : Math.PI / 2);
    }
  };
  const crate = (x, y, z, color = M.orange, size = 1.3) => {
    const name = color === M.stone ? 'stone_block' : 'crate';
    if (has(name)) {
      world.addBox(x - size / 2, y, z - size / 2, x + size / 2, y + size, z + size / 2);
      prop(name, x, y, z, size, size, size, quarter(), name === 'crate' ? tintOf(color, 0.4) : undefined);
      return;
    }
    block(x - size / 2, y, z - size / 2, x + size / 2, y + size, z + size / 2, color);
    block(x - size / 2 - 0.015, y + 0.2, z - size / 2 - 0.015, x + size / 2 + 0.015, y + 0.28, z + size / 2 + 0.015, M.metal, false);
    block(x - size / 2 - 0.015, y + size - 0.28, z - size / 2 - 0.015, x + size / 2 + 0.015, y + size - 0.2, z + size / 2 + 0.015, M.metal, false);
  };

  // El antiguo recinto de 192 m ahora ocupa 96 m: se conserva su relé y sus
  // cuatro puestos, pero las rutas salen hacia la isla, sin muros perimetrales.
  landmark('RELÉ CERO', 0, 0, '#eacb8e');
  const y = 4;
  block(-48, y + 0.012, -3.2, 48, y + 0.035, 3.2, M.road, false);
  block(-3.2, y + 0.014, -48, 3.2, y + 0.037, 48, M.road, false);
  for (let s = -44; s < 48; s += 8) {
    if (Math.abs(s) < 12) continue;
    block(s, y + 0.04, -0.08, s + 3.2, y + 0.055, 0.08, M.yellow, false);
    block(-0.08, y + 0.04, s, 0.08, y + 0.055, s + 3.2, M.yellow, false);
  }
  block(-7, y, -7, 7, y + 3, 7, M.ivory);
  wedge(7, -2, 12, 2, y, 3, 2);
  wedge(-12, -2, -7, 2, y, 3, 0);
  wedge(-2, 7, 2, 12, y, 3, 3);
  for (const sx of [-1, 1]) {
    const x0 = sx < 0 ? -7 : 3;
    block(x0, y + 3, -7, x0 + 4, y + 4, -6.6, M.dark);
    block(x0, y + 3, 6.6, x0 + 4, y + 4, 7, M.dark);
    block(x0, y + 3.72, -7.02, x0 + 4, y + 3.8, -6.98, M.glow, false);
  }
  block(-0.65, y + 3, -0.65, 0.65, y + 15, 0.65, M.metal);
  block(-2.5, y + 11.5, -0.25, 2.5, y + 11.9, 0.25, M.ivory, false);
  block(-0.4, y + 14.9, -0.4, 0.4, y + 15.6, 0.4, M.amber, false);
  const relayRing = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.1, 6, 32), M.glow);
  relayRing.position.set(0, y + 10.5, 0); relayRing.rotation.x = Math.PI / 2; scene.add(relayRing);
  mark(-13, -9, 13, 13); pod(4, -3, y + 3);
  light(0, y + 15.3, 0, PALETTE.amber, { kind: 'beacon', radius: 20, halo: 1.8, intensity: 1.3 });
  light(0, y + 10.5, 0, PALETTE.cyan, { kind: 'neon', radius: 14, halo: 2.6, ground: y + 3.02 });
  for (const sx of [-5, 5]) light(sx, y + 3.7, -7.5, PALETTE.cyan, { kind: 'neon', radius: 8, halo: 1.1 });
  // Farolas de las dos vías, alternando acera y color.
  const HUES = [PALETTE.cyan, PALETTE.magenta, PALETTE.amber];
  [-24, -16, 16, 24].forEach((s, i) => lamp(s, (i % 2 ? 1 : -1) * 4, HUES[i % 3], 0, i % 2 ? -1 : 1, 5, y));
  [-40, -32, -24, -16, 16, 24, 32, 40].forEach((s, i) => lamp((i % 2 ? 1 : -1) * 4, s, HUES[(i + 1) % 3], i % 2 ? -1 : 1, 0, 5, y));

  const outpost = (cx, cz, color) => {
    const by = heightAt(cx, cz), flip = cz < 0 ? 1 : -1;
    const B = (x0, y0, z0, x1, y1, z1, mat, collide = true) => {
      const za = cz + z0 * flip, zb = cz + z1 * flip;
      block(cx + x0, by + y0, Math.min(za, zb), cx + x1, by + y1, Math.max(za, zb), mat, collide);
    };
    B(-7, 0, -5.5, 7, 3.8, -5, M.ivory);
    B(-7, 0, -5, -6.5, 3.8, 4, M.ivory);
    B(6.5, 0, -5, 7, 3.8, 1, M.ivory);
    B(-7.3, 3.8, -5.8, 0, 4.15, 1, color);
    B(-0.4, 0, 0.2, 0, 3.8, 0.7, M.metal);
    B(-6.8, 2.4, -4.98, 6.8, 2.55, -4.95, color, false);
    B(-7.05, 0.8, 3.8, -6.45, 2.2, 4.3, color);
    const ba = cz + 3.5 * flip, bb = cz + 4.1 * flip;
    barrier(cx + 2.4, by, Math.min(ba, bb), cx + 6, by + 1.1, Math.max(ba, bb));
    B(-7.1, 3.5, -5.6, -0.2, 3.65, -5.3, M.glow, false);
    crate(cx - 4.7, by, cz - 3 * flip, color);
    const za = cz - 4.7 * flip, zb = cz - 0.7 * flip;
    wedge(cx, Math.min(za, zb), cx + 6, Math.max(za, zb), by, 4.15, 2, M.dark);
    mark(cx - 8, cz - 7, cx + 8, cz + 6);
    pod(cx - 4, cz + 1.8 * flip, by);
    light(cx - 3.6, by + 3.3, cz - 4.7 * flip, PALETTE.cyan, { kind: 'neon', radius: 9, halo: 1.2, ground: by + 0.04 });
    light(cx + 3, by + 3.2, cz + 1.4 * flip, color === M.teal ? PALETTE.cyan : PALETTE.amber, { kind: 'lamp', radius: 11, cone: false, ground: by + 0.04, flicker: color === M.yellow ? 0.6 : 0 });
  };
  outpost(-28, -27, M.teal); outpost(28, -27, M.orange);
  outpost(-28, 27, M.yellow); outpost(28, 27, M.teal);

  // Mesetas pequeñas con rampas: cobertura vertical del mapa original.
  for (const sx of [-1, 1]) {
    const cx = sx * 34;
    block(cx - 6, y, -5, cx + 6, y + 3, 5, M.sandstone);
    block(cx - 5, y + 3, -4, cx, y + 5.5, 1, M.stone);
    wedge(cx - 2, 5, cx + 2, 10, y, 3, 3, M.dark);
    wedge(cx, -4, cx + 5, 0, y + 3, 2.5, 2, M.stone);
    mark(cx - 7, -6, cx + 7, 11); pod(cx + 3.2, 2, y + 3);
  }

  // Depósitos de carga junto a la pista, con nervaduras y puertas.
  for (const [cx, cz, color] of [[-17, 16, M.teal], [17, -17, M.orange], [17, 16, M.yellow], [-17, -17, M.teal]]) {
    if (has('container')) {
      world.addBox(cx - 1.5, y, cz - 3.5, cx + 1.5, y + 2.7, cz + 3.5);
      prop('container', cx, y, cz, 7, 2.7, 3, Math.PI / 2, tintOf(color, 0.8));
    } else {
      block(cx - 1.5, y, cz - 3.5, cx + 1.5, y + 2.7, cz + 3.5, color);
      for (let rz = -3; rz <= 3; rz += 0.7) {
        block(cx - 1.54, y + 0.15, cz + rz, cx - 1.5, y + 2.55, cz + rz + 0.1, M.ivory, false);
        block(cx + 1.5, y + 0.15, cz + rz, cx + 1.54, y + 2.55, cz + rz + 0.1, M.ivory, false);
      }
      block(cx - 1.35, y + 0.1, cz + 3.5, cx + 1.35, y + 2.6, cz + 3.55, M.metal, false);
    }
    mark(cx - 2, cz - 4, cx + 2, cz + 4);
  }

  // BOSQUE: arcos de un observatorio antiguo invadido por vegetación.
  const forestX = -82 * ISLAND_SCALE, forestZ = -32 * ISLAND_SCALE, fy = heightAt(forestX, forestZ);
  landmark('RUINAS VERDES', forestX, forestZ, '#69bea0');
  mark(forestX - 14, forestZ - 14, forestX + 14, forestZ + 14);
  for (const x of [-8, 0, 8]) {
    for (const z of [-6, 6]) {
      const h = x === 8 && z === 6 ? 2.2 : 5;
      block(forestX + x - 0.7, fy - 0.4, forestZ + z - 0.7, forestX + x + 0.7, fy + h, forestZ + z + 0.7, M.stone);
      block(forestX + x - 1, fy + h - 0.25, forestZ + z - 1, forestX + x + 1, fy + h, forestZ + z + 1, M.ivory);
    }
  }
  block(forestX - 8.8, fy + 4.7, forestZ - 6.8, forestX + 8.8, fy + 5.4, forestZ - 5.2, M.ivory);
  block(forestX - 8.8, fy + 4.7, forestZ + 5.2, forestX + 0.8, fy + 5.4, forestZ + 6.8, M.ivory);
  block(forestX - 8.8, fy + 4.7, forestZ - 5.2, forestX - 7.2, fy + 5.4, forestZ + 5.2, M.ivory);
  block(forestX - 2.7, fy, forestZ - 2.7, forestX + 2.7, fy + 0.4, forestZ + 2.7, M.stone);
  const relic = new THREE.Mesh(new THREE.OctahedronGeometry(1.3), M.glow);
  relic.position.set(forestX, fy + 2.4, forestZ); scene.add(relic);
  block(forestX - 0.8, fy + 0.4, forestZ - 0.8, forestX + 0.8, fy + 1.4, forestZ + 0.8, M.metal);
  pod(forestX + 4, forestZ + 2, fy);
  light(forestX, fy + 2.4, forestZ, PALETTE.cyan, { kind: 'neon', radius: 13, halo: 2.2 });
  for (let i = 0; i < 7; i++) {
    const x = forestX - 11 + rng() * 22, z = forestZ + 9 + rng() * 2;
    crate(x, fy, z, M.stone, 0.7 + rng() * 0.5);
  }

  // DESIERTO: estación energética y paneles, silueta cálida frente al mar.
  const dx = 86 * ISLAND_SCALE, dz = 26 * ISLAND_SCALE, dy = heightAt(dx, dz);
  landmark('DUNA SOLAR', dx, dz, '#e4b16a');
  mark(dx - 16, dz - 15, dx + 16, dz + 15);
  block(dx - 6, dy - 0.4, dz - 5, dx + 6, dy + 3.8, dz - 4.5, M.sandstone);
  block(dx - 6, dy - 0.4, dz - 4.5, dx - 5.5, dy + 3.8, dz + 4, M.sandstone);
  block(dx + 5.5, dy - 0.4, dz - 4.5, dx + 6, dy + 3.8, dz + 4, M.sandstone);
  block(dx - 6.5, dy + 3.8, dz - 5.5, dx + 6.5, dy + 4.15, dz + 4.5, M.orange);
  block(dx - 2, dy + 0.05, dz - 4.45, dx + 2, dy + 1.8, dz - 3.5, M.metal);
  block(dx - 1.6, dy + 0.9, dz - 3.51, dx + 1.6, dy + 1.5, dz - 3.47, M.glow, false);
  for (const sx of [-1, 1]) {
    for (const zz of [-8, 0, 8]) {
      const x = dx + sx * 11, z = dz + zz;
      if (has('solar_panel')) {
        world.addBox(x - 0.2, dy - 0.3, z - 0.2, x + 0.2, dy + 1.9, z + 0.2);
        const [w, h, d] = assets.natural('solar_panel', 4.2);
        prop('solar_panel', x, dy - 0.05, z, w, h, d, Math.PI); // de cara al centro de la isla
      } else {
        block(x - 0.2, dy - 0.3, z - 0.2, x + 0.2, dy + 1.9, z + 0.2, M.metal);
        inst(unitBox, M.solar, x, dy + 2, z, 5, 0.14, 5, -0.27, 0, 0);
        for (let n = -2; n <= 2; n++) inst(unitBox, M.ivory, x + n, dy + 2.1, z, 0.025, 0.025, 5, -0.27, 0, 0);
      }
    }
  }
  wedge(dx - 5, dz + 4.5, dx - 1, dz + 11.5, dy, 4.15, 3, M.dark);
  pod(dx + 3, dz + 1.5, dy); pod(dx + 1, dz - 1, dy + 4.15);
  light(dx, dy + 1.2, dz - 3.2, PALETTE.cyan, { kind: 'neon', radius: 9, halo: 1.3 });
  light(dx, dy + 3.5, dz + 4.9, PALETTE.amber, { kind: 'lamp', radius: 12, cone: false });

  // CUMBRE: puesto blanco con pasarela elevada y antena parabólica.
  const nx = 22 * ISLAND_SCALE, nz = -94 * ISLAND_SCALE, ny = heightAt(nx, nz);
  landmark('CUMBRE BOREAL', nx, nz, '#cee8ef');
  mark(nx - 15, nz - 14, nx + 15, nz + 14);
  block(nx - 6, ny - 1, nz - 6, nx + 6, ny + 0.3, nz + 6, M.dark);
  block(nx - 6, ny + 0.3, nz - 6, nx + 6, ny + 4.5, nz - 5.5, M.ivory);
  block(nx - 6, ny + 0.3, nz - 5.5, nx - 5.5, ny + 4.5, nz + 5, M.ivory);
  block(nx + 5.5, ny + 0.3, nz - 5.5, nx + 6, ny + 4.5, nz + 5, M.ivory);
  block(nx - 6.4, ny + 4.5, nz - 6.4, nx + 6.4, ny + 4.85, nz + 6, M.teal);
  block(nx - 5.5, ny + 0.3, nz + 5, nx - 2, ny + 3.3, nz + 5.5, M.ivory);
  block(nx + 2, ny + 0.3, nz + 5, nx + 5.5, ny + 3.3, nz + 5.5, M.ivory);
  block(nx - 2, ny + 3.3, nz + 5, nx + 2, ny + 4.5, nz + 5.5, M.ivory);
  wedge(nx - 2.5, nz + 6, nx + 2.5, nz + 9, ny, 0.3, 3, M.dark);
  wedge(nx + 6.5, nz - 4, nx + 10.5, nz + 6, ny, 4.85, 3, M.dark);
  block(nx + 6, ny + 4.5, nz - 6, nx + 10.5, ny + 4.85, nz - 4, M.dark);
  block(nx - 0.4, ny + 4.85, nz - 0.4, nx + 0.4, ny + 8, nz + 0.4, M.metal);
  const dish = new THREE.Mesh(new THREE.SphereGeometry(3.3, 20, 8, 0, Math.PI * 2, 0, Math.PI * 0.42), std(0xe4eae4, { side: THREE.DoubleSide }));
  dish.position.set(nx, ny + 9, nz); dish.rotation.z = 0.48; dish.rotation.x = Math.PI; scene.add(dish);
  inst(trunkGeo, M.metal, nx, ny + 10.3, nz, 0.08, 5, 0.08, 0, 0, 0.48);
  pod(nx - 3, nz + 1.5, ny + 0.3); pod(nx + 3, nz - 2, ny + 4.85);
  light(nx, ny + 12.6, nz, PALETTE.ice, { kind: 'beacon', radius: 18, halo: 1.6 });
  light(nx, ny + 3.9, nz + 5.9, PALETTE.ice, { kind: 'lamp', radius: 10, cone: false, intensity: 0.8 });

  // PUERTO: muelles, casas de servicio y una baliza costera.
  const hx = -20 * ISLAND_SCALE, hz = 112 * ISLAND_SCALE, hy = heightAt(hx, hz);
  landmark('PUERTO MAREA', hx, hz, '#72cccf');
  mark(hx - 14, hz - 13, hx + 14, hz + 19);
  for (const sx of [-1, 1]) {
    const cx = hx + sx * 9;
    block(cx - 3.5, hy - 0.5, hz - 7, cx + 3.5, hy + 3.3, hz - 6.6, M.teal);
    block(cx - 3.5, hy - 0.5, hz - 6.6, cx - 3.1, hy + 3.3, hz, M.ivory);
    block(cx + 3.1, hy - 0.5, hz - 6.6, cx + 3.5, hy + 3.3, hz, M.ivory);
    block(cx - 3.8, hy + 3.3, hz - 7.3, cx + 3.8, hy + 3.55, hz + 0.3, M.orange);
    crate(cx + 1, hy, hz - 3, M.yellow);
  }
  const deckY = Math.max(hy + 0.25, 2.3);
  block(hx - 3, deckY - 0.35, hz + 1, hx + 3, deckY, hz + 19, M.timber);
  wedge(hx - 3, hz - 3, hx + 3, hz + 1, hy, deckY - hy, 1, M.timber);
  if (!T.wood_planks) for (let z = hz + 1; z < hz + 19; z += 0.9) block(hx - 3, deckY, z, hx + 3, deckY + 0.025, z + 0.08, M.dark, false);
  for (const x of [hx - 2.7, hx + 2.7]) {
    for (let z = hz + 3; z < hz + 20; z += 4) block(x - 0.16, -1, z - 0.16, x + 0.16, deckY + 0.8, z + 0.16, M.timber);
  }
  block(hx + 6, hy, hz + 8, hx + 9, hy + 9, hz + 11, M.ivory);
  for (const yy of [2.5, 5.5]) block(hx + 5.98, hy + yy, hz + 7.98, hx + 9.02, hy + yy + 0.8, hz + 11.02, M.orange, false);
  block(hx + 5.6, hy + 9, hz + 7.6, hx + 9.4, hy + 9.3, hz + 11.4, M.metal, false);
  block(hx + 6.3, hy + 9.3, hz + 8.3, hx + 8.7, hy + 10.7, hz + 10.7, M.amber, false);
  inst(coneGeo, M.teal, hx + 7.5, hy + 11.7, hz + 9.5, 2.5, 2, 2.5);
  pod(hx - 9, hz - 1.6, hy); pod(hx + 0.7, hz + 15, deckY + 0.025);
  light(hx + 7.5, hy + 10, hz + 9.5, PALETTE.amber, { kind: 'beacon', radius: 22, halo: 2.4, intensity: 1.5 });
  for (const [px, pz, hue] of [[hx - 2.7, hz + 7, 'amber'], [hx + 2.7, hz + 15, 'cyan']]) {
    block(px - 0.13, deckY + 0.8, pz - 0.13, px + 0.13, deckY + 0.96, pz + 0.13, M[hue], false);
    light(px, deckY + 1.05, pz, PALETTE[hue], { kind: 'lamp', radius: 8, cone: false, intensity: 0.8, ground: deckY + 0.04 });
  }

  // Caja de herramientas para los constructores de distritos (js/citadel.js y
  // los que se añadan): todo lo que colocan pasa por aquí, así comparten lotes,
  // materiales, luces y reglas de reparto.
  const kit = { world, scene, assets, T, M, rng, vr, block, wedge, inst, mark, clear, free, pod, landmark, light, lamp, tex, neon,
    prop, has, natural, crate, barrier, heightAt, PALETTE, seed, mode };
  addCitadel(kit);
  // --- v0.7: los nuevos distritos y estructuras se llaman aquí, con `kit` ---
  // Usan su propia secuencia aleatoria: el resto del reparto no depende de ellas
  // más que por el sitio que ocupan.
  const firstBox = world.boxes.length;
  const signs = addStructures(kit);
  world.structureBoxes = [firstBox, world.boxes.length]; // tramo de `boxes` que es suyo (pruebas y depuración)

  // Cobertura y cápsulas distribuidas en cada bioma, evitando las rutas.
  for (let i = 0, placed = 0; i < 6500 && placed < (dense ? 240 : 165); i++) {
    const x = (rng() - 0.5) * 260 * ISLAND_SCALE, z = (rng() - 0.5) * 260 * ISLAND_SCALE;
    if (!isLand(x, z, 10) || !clear(x, z, 3) || normalAt(x, z).y < 0.93 || Math.abs(x) < 5 || Math.abs(z) < 5) continue;
    const yy = heightAt(x, z), biome = biomeAt(x, z), width = 1.8 + rng() * 2.2, h = 1.1 + rng() * 1.5;
    if (Math.max(Math.abs(x), Math.abs(z)) < 45) {
      if (placed % 2) crate(x, yy, z, placed % 3 ? M.orange : M.teal);
      else barrier(x - 2, yy - 0.1, z - 0.3, x + 2, yy + 1.1, z + 0.3);
    } else {
      const mat = biome === 'desert' ? M.sandstone : biome === 'snow' ? M.snow : M.stone;
      const name = biome === 'desert' ? 'rock_sand' : biome === 'snow' ? 'rock_snow' : 'rock_grey', spin = rng() * 6.28;
      // El modelo se ajusta a la caja de colisión; solo gira media vuelta para no salirse de ella.
      if (has(name)) prop(name, x, yy - h * 0.12, z, width * 1.5, h * 1.2, width * 1.18, vr() < 0.5 ? 0 : Math.PI, undefined, shade(vr, 0.5));
      else inst(rockGeo, mat, x, yy + h * 0.35, z, width, h, width * 0.8, 0, spin);
      // Las rocas no tienen un borde recto al que agarrarse: se saltan, no se trepan.
      world.addBox(x - width * 0.65, yy, z - width * 0.5, x + width * 0.65, yy + h * 0.95, z + width * 0.5, { noClimb: true });
    }
    mark(x - 2.5, z - 2.5, x + 2.5, z + 2.5); placed++;
  }
  for (let i = 0, placed = 0; i < 4000 && placed < 44; i++) {
    const x = (rng() - 0.5) * 260 * ISLAND_SCALE, z = (rng() - 0.5) * 260 * ISLAND_SCALE;
    if (!isLand(x, z, 15) || !clear(x, z, 4) || normalAt(x, z).y < 0.96) continue;
    // Con las cápsulas de las estructuras nuevas basta la mitad de las sueltas; el hueco
    // de las otras se reserva igual para que el resto del mapa no cambie.
    if (placed % 2 === 0) pod(x, z); else mark(x - 1.2, z - 1.2, x + 1.2, z + 1.2);
    placed++;
  }

  // --- Chatarra tecnológica ---------------------------------------------------
  // Restos de antes de la tormenta, agrupados en pequeños emplazamientos: una
  // torre caída con su generador, un coloso oxidado, coches en el arcén…
  // Posición, giro y cajas salen de la secuencia de juego y de la tabla JUNK,
  // nunca del modelo: el mapa jugable es el mismo con o sin recursos cargados.
  const junk = (name, x, z, q) => {
    const [height, hx, hz, top, extra] = JUNK[name], yy = heightAt(x, z), odd = q % 2 === 1;
    const ax = odd ? hz : hx, az = odd ? hx : hz, ry = q * Math.PI / 2, cos = Math.cos(ry), sin = Math.sin(ry);
    const at = (lx, lz) => [x + lx * cos + lz * sin, z - lx * sin + lz * cos];
    world.decor.push({ name, x, z });
    if (name === 'deco_billboard') {
      // El rótulo alumbra por sus dos caras; uno de cada tres parpadea.
      const n = world.decor.length, hue = n % 2 ? PALETTE.magenta : PALETTE.cyan;
      for (const face of [-0.7, 0.7]) {
        const [lx, lz] = at(0, face);
        light(lx, yy + 3.1, lz, hue, { kind: 'neon', radius: 12, halo: 1.9, flicker: n % 3 === 0 ? 0.7 : 0, ground: yy + 0.05 });
      }
    } else if (name === 'deco_terminal') light(x, yy + 1.25, z, PALETTE.cyan, { kind: 'window', radius: 5 });
    else if (name === 'deco_rack') light(x, yy + 1.4, z, PALETTE.amber, { kind: 'window', radius: 4 });
    if (name === 'deco_billboard') {
      // Se pasa por debajo entre los postes; el panel, en alto, sí para las balas.
      for (const side of [-1.8, 1.8]) {
        const [px, pz] = at(side, 0);
        world.addBox(px - 0.3, yy - 0.3, pz - 0.3, px + 0.3, yy + 1.95, pz + 0.3, { noClimb: true, trunk: true });
      }
      world.addBox(x - ax, yy + 1.95, z - az, x + ax, yy + top, z + az, extra);
    } else if (top) world.addBox(x - ax, yy - 0.3, z - az, x + ax, yy + top, z + az, extra);
    mark(x - ax - 1, z - az - 1, x + ax + 1, z + az + 1);
    if (name === 'deco_tower') { // bajo el tramo caído no crecen árboles
      const [ex, ez] = at(0, -7);
      mark(Math.min(x, ex) - 2, Math.min(z, ez) - 2, Math.max(x, ex) + 2, Math.max(z, ez) + 2);
    }
    if (has(name)) {
      const tone = shade(vr, 0.35);
      if (name === 'deco_mech_fallen') {
        // El mismo coloso yace boca arriba: su altura se convierte en longitud.
        // La rotación Z, aplicada antes de tumbarlo, conserva el giro en planta.
        const parts = assets.tinted('deco_mech', 0xb78562);
        const px = x - Math.sin(ry) * 2.4, pz = z - Math.cos(ry) * 2.4;
        for (const p of parts) inst(p.geometry, p.material, px, yy + 0.8, pz, 2.4, 4.8, 1.7, Math.PI / 2, 0, -ry, true, tone);
      } else if (!top) { // montón suelto: tamaño y giro cualesquiera
        const [w, h, d] = natural(name, height * (0.7 + vr() * 0.5));
        prop(name, x, yy - 0.06, z, w, h, d, vr() * 6.28, undefined, tone);
      } else if (name === 'deco_tower') {
        const [w, h, d] = natural(name, height), [mx, mz] = at(0, -TOWER_BASE);
        prop(name, mx, yy - 0.15, mz, w, h, d, ry, undefined, tone);
      } else {
        const [w, h, d] = natural(name, height);
        prop(name, x, yy - 0.12, z, w, h, d, ry + (vr() < 0.5 ? Math.PI : 0), undefined, tone);
      }
      return;
    }
    // Sin modelo: la misma silueta con primitivas, sin más colisiones.
    const B = (material, lx, y, lz, w, h, d, rx = 0, rz = 0, geo = unitBox) => {
      const [px, pz] = at(lx, lz);
      inst(geo, material, px, yy + y, pz, w, h, d, rx, ry, rz);
    };
    if (name === 'deco_mech_fallen') {
      B(M.rust, 0, 0.8, 0, 2.1, 1.5, 1.8, 0.05, 0.08);
      B(M.dark, 0, 0.6, -1.65, 1, 0.9, 1);
      B(M.rust, -0.72, 0.48, 1.65, 0.65, 0.85, 1.5);
      B(M.rust, 0.72, 0.48, 1.65, 0.65, 0.85, 1.5);
      B(M.rust, -1.1, 0.4, -0.5, 0.4, 0.55, 1.8, 0, -0.16);
      B(M.metal, 1.05, 0.5, 0.4, 0.4, 0.6, 1.5, 0, 0.2);
    } else if (name === 'deco_mech') {
      B(M.metal, 0, 1.9, 0, 2.6, 2.2, 2.2, 0.2, 0.08);
      B(M.dark, 0, 3.4, -0.5, 1.1, 0.9, 1);
      B(M.glow, 0, 3.45, -1.02, 0.7, 0.12, 0.06);
      for (const sx of [-0.9, 0.9]) B(M.dark, sx, 0.6, 0.4, 1.1, 1.2, 1.7);
      B(M.metal, 1.75, 1.4, -0.6, 0.45, 2.8, 0.45, 0.5, 0, trunkGeo);
    } else if (name === 'deco_dish') {
      B(M.metal, 0, 0.85, 0, 0.8, 1.7, 0.8, 0, 0, trunkGeo);
      B(M.ivory, 0, 2.6, 0, 1.7, 0.4, 1.7, 0.7, 0, sphereGeo);
      B(M.dark, 0, 3.1, -0.5, 0.07, 1.6, 0.07, 0.7, 0, trunkGeo);
    } else if (name === 'deco_rack') {
      B(M.metal, 0, 1.05, 0, 1.2, 2.1, 1.2);
      for (let i = 0; i < 3; i++) B(i % 2 ? M.amber : M.glow, 0, 0.6 + i * 0.5, 0.61, 0.8, 0.05, 0.04);
    } else if (name === 'deco_generator') {
      B(M.metal, 0, 0.1, 0, 1.8, 0.2, 1.2);
      B(M.orange, 0, 0.75, 0, 1.6, 1.1, 1.1);
      B(M.dark, 0.55, 1.55, 0, 0.1, 0.6, 0.1, 0, 0, trunkGeo);
    } else if (name === 'deco_car') {
      B(M.teal, 0, 0.55, 0, 3.8, 0.7, 2, 0, 0.04);
      B(M.dark, -0.3, 1.1, 0, 1.8, 0.55, 1.7, 0, 0.04);
    } else if (name === 'deco_billboard') {
      for (const side of [-1.8, 1.8]) B(M.metal, side, 1, 0, 0.3, 2, 0.3);
      B(M.dark, 0, 3.1, 0, 4.8, 2.3, 0.3);
      for (const face of [-0.17, 0.17]) {
        B(M.glow, -0.9, 3.4, face, 2.2, 0.5, 0.04);
        B(M.amber, 0.8, 2.7, face, 2, 0.35, 0.04);
      }
    } else if (name === 'deco_spool') {
      B(M.timber, 0, 0.7, 0, 0.55, 1.1, 0.55, 0, Math.PI / 2, trunkGeo);
      for (const side of [-0.6, 0.6]) B(M.dark, side, 0.7, 0, 0.72, 0.1, 0.72, 0, Math.PI / 2, trunkGeo);
    } else if (name === 'deco_tower') {
      // El tramo superior cuelga hacia el lado contrario a la base.
      B(M.orange, 0, 1.7, 0, 1.1, 3.4, 1.1, 0, 0, trunkGeo);
      B(M.orange, 0, 5.4, -2.4, 0.5, 6.5, 0.5, [-0.65, 0, 0.65, 0][q], [0, 0.65, 0, -0.65][q], trunkGeo);
      B(M.amber, 0, 8.2, -4.6, 0.3, 0.3, 0.3);
    } else if (name === 'deco_terminal') {
      B(M.metal, 0, 0.8, 0, 0.7, 1.6, 0.6);
      B(M.glow, 0, 1.2, 0.31, 0.5, 0.35, 0.03);
    } else {
      for (let i = 0; i < 3; i++) {
        const r = 0.25 + vr() * 0.25;
        B(i ? M.metal : M.dark, (vr() - 0.5) * 0.9, r * 0.5, (vr() - 0.5) * 0.9, r, r * 0.7, r * 1.2, 0, vr() * 3, rockGeo);
      }
    }
  };
  // Coloca un emplazamiento entero o nada: todas sus piezas en terreno llano,
  // sin pisar edificios, cápsulas, coberturas ni las dos vías del distrito.
  const site = (pieces, cx, cz, q) => {
    const cy = heightAt(cx, cz), turn = q * Math.PI / 2, cos = Math.cos(turn), sin = Math.sin(turn), spots = [];
    for (const [name, lx, lz, extra] of pieces) {
      const x = cx + lx * cos + lz * sin, z = cz - lx * sin + lz * cos, pq = (q + extra) % 4;
      const [, hx, hz] = JUNK[name], ax = pq % 2 ? hz : hx, az = pq % 2 ? hx : hz;
      if (!isLand(x, z, 8) || normalAt(x, z).y < 0.9 || Math.abs(heightAt(x, z) - cy) > 1.5) return false;
      if (Math.abs(x) - ax < 3.8 || Math.abs(z) - az < 3.8) return false;
      if (!clear(x, z, Math.max(ax, az) + 1.3)) return false;
      if (name === 'deco_tower') { // el tramo caído tampoco puede quedar sobre nada
        const a = pq * Math.PI / 2;
        for (const k of [3.5, 7]) {
          const ex = x - Math.sin(a) * k, ez = z - Math.cos(a) * k;
          if (!clear(ex, ez, 2.5) || !isLand(ex, ez, 4)) return false;
        }
      }
      spots.push([name, x, z, pq]);
    }
    for (const [name, x, z, pq] of spots) junk(name, x, z, pq);
    return true;
  };
  for (const [kind, where, biomes] of JUNK_PLAN) {
    for (let i = 0; i < 600; i++) {
      const a = rng(), b = rng(), c = rng();
      let x, z, q;
      if (where === 'via') {
        // En el arcén de una de las dos vías, paralelo a ella.
        const along = (a - 0.5) * 84, side = (b < 0.5 ? -1 : 1) * (5.4 + ((b * 2) % 1) * 1.2);
        q = c < 0.5 ? 0 : 1;
        x = q ? side : along; z = q ? along : side;
      } else {
        const span = where === 'recinto' ? 90 : where === 'borde' ? 170 : 272 * ISLAND_SCALE;
        x = (a - 0.5) * span; z = (b - 0.5) * span; q = Math.floor(c * 4);
      }
      const reach = Math.max(Math.abs(x), Math.abs(z));
      if (where === 'borde' && (reach < 50 || reach > 84)) continue;
      if (where === 'isla') {
        const biome = biomeAt(x, z);
        if (reach < 56 || (i < 300 ? biome !== biomes[0] : i < 450 && !biomes.includes(biome))) continue;
      }
      if (site(SITES[kind], x, z, q)) break;
    }
  }

  // Pequeños refugios derruidos enlazan los grandes puntos de interés. Sus
  // muros cortados sirven de cobertura y siempre dejan dos salidas anchas.
  let ruinCount = 0;
  for (let i = 0; i < 5500 && ruinCount < 28; i++) {
    const x = (rng() - 0.5) * 260 * ISLAND_SCALE, z = (rng() - 0.5) * 260 * ISLAND_SCALE;
    if (Math.max(Math.abs(x), Math.abs(z)) < 65 || Math.abs(x) < 10 || Math.abs(z) < 10 ||
        !isLand(x, z, 20) || !clear(x, z, 7) || normalAt(x, z).y < 0.985) continue;
    const yy = heightAt(x, z), mat = biomeAt(x, z) === 'desert' ? M.sandstone : M.stone;
    block(x - 5, yy - 0.8, z - 3.8, x - 0.8, yy + 2.7, z - 3.2, mat);
    block(x + 1.8, yy - 0.8, z - 3.8, x + 5, yy + 1.4, z - 3.2, mat);
    block(x - 5, yy - 0.8, z - 3.2, x - 4.4, yy + 2.7, z + 1.4, mat);
    block(x - 4.7, yy + 2.7, z - 3.6, x - 2.7, yy + 3.1, z - 3.2, M.dark);
    barrier(x + 1, yy - 0.2, z + 2.9, x + 5, yy + 1, z + 3.6);
    crate(x - 2.8, yy, z - 1.3, M.orange, 0.9);
    mark(x - 6, z - 5, x + 6, z + 5); ruinCount++;
  }

  // Madera y vigas arrastradas por la marea, por debajo de la altura de paso.
  let driftwood = 0;
  for (let i = 0; i < 1200 && driftwood < 55; i++) {
    const a = rng() * Math.PI * 2, d = coastRadius(a) - 4 - rng() * 13;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (!clear(x, z, 2.5) || normalAt(x, z).y < 0.95) continue;
    const yy = heightAt(x, z), q = rng() * Math.PI * 2, length = 2.1 + rng() * 3.5;
    inst(trunkGeo, driftwood % 3 ? M.timber : M.rust, x, yy + 0.14, z, 0.18, length, 0.18, Math.PI / 2, 0, q);
    inst(trunkGeo, M.timber, x + 0.5, yy + 0.11, z + 0.6, 0.09, length * 0.6, 0.09, Math.PI / 2, 0, q + 0.5);
    driftwood++;
  }

  // Vegetación por lotes: bosques amplios sin cientos de draw calls.
  const treeSpots = [];
  for (let i = 0; i < 10000 && treeSpots.length < TREE_TARGET; i++) {
    const x = (rng() - 0.5) * 290 * ISLAND_SCALE, z = (rng() - 0.5) * 290 * ISLAND_SCALE, b = biomeAt(x, z);
    if (!isLand(x, z, 6) || !clear(x, z, 3.5) || Math.max(Math.abs(x), Math.abs(z)) < 53 || normalAt(x, z).y < 0.84) continue;
    if (b === 'desert' || b === 'beach' || b === 'ocean' || (b === 'meadow' && rng() < 0.8)) continue;
    if (treeSpots.some(p => Math.hypot(p.x - x, p.z - z) < 5)) continue;
    treeSpots.push({ x, z });
    const yy = heightAt(x, z), h = 5 + rng() * 4, r = 1.9 + rng() * 1.3;
    const conifer = b === 'snow' || z < -50 * ISLAND_SCALE, trunk = conifer ? 0.26 : 0.4;
    const spins = [rng() * 6.28, rng() * 6.28, conifer ? rng() * 6.28 : 0];
    world.addBox(x - trunk, yy, z - trunk, x + trunk, yy + h * 0.7, z + trunk, { noClimb: true, trunk: true });
    // Diversidad: especie según la zona y, en cada ejemplar, altura, anchura y matiz propios.
    const species = b === 'snow' ? SNOW_TREES : conifer ? NORTH_TREES : b === 'forest' ? FOREST_TREES : MEADOW_TREES;
    let name = weighted(species, vr());
    if (!has(name)) name = b === 'snow' ? 'tree_pine_snow' : conifer ? 'tree_pine' : 'tree_oak';
    if (has(name)) {
      const [w, th, d] = assets.natural(name, h * TREE_SCALE[name] * (0.85 + vr() * 0.35));
      const girth = 0.88 + vr() * 0.26;
      // El árbol de las guirnaldas conserva su color: sus luces no se tiñen.
      prop(name, x, yy - 0.15, z, w * girth, th, d * girth, spins[0], undefined, name === 'cy_tree' ? null : shade(vr));
      if (name === 'cy_tree') light(x, yy + th * 0.6, z, PALETTE.amber, { kind: 'window', radius: 7, halo: 1.6, intensity: 0.8 });
      continue;
    }
    inst(trunkGeo, M.trunk, x, yy + h * 0.35, z, 0.32, h * 0.7, 0.32);
    if (conifer) {
      for (let layer = 0; layer < 3; layer++) {
        const rr = r * (1 - layer * 0.22);
        inst(coneGeo, M.pine, x, yy + h * (0.44 + layer * 0.2), z, rr, h * 0.5, rr, 0, spins[layer]);
        if (b === 'snow') inst(coneGeo, M.snow, x, yy + h * (0.53 + layer * 0.2), z, rr * 0.73, h * 0.34, rr * 0.73, 0, 0);
      }
    } else {
      inst(sphereGeo, M.forest, x, yy + h * 0.75, z, r * 1.1, h * 0.4, r, 0, spins[0]);
      inst(sphereGeo, M.grass, x + r * 0.45, yy + h * 0.9, z - r * 0.25, r * 0.8, h * 0.24, r * 0.8, 0, spins[1]);
    }
  }
  // Palmeras y cactus hacen reconocibles la costa y el sector árido.
  for (let i = 0, n = 0; i < 3200 && n < 84; i++) {
    const x = (rng() - 0.5) * 285 * ISLAND_SCALE, z = (rng() - 0.5) * 285 * ISLAND_SCALE, b = biomeAt(x, z);
    if (!isLand(x, z, 4) || !clear(x, z, 4) || (b !== 'desert' && b !== 'beach')) continue;
    const yy = heightAt(x, z);
    if (b === 'desert') {
      // En el desierto, sobre todo cactus; de vez en cuando una acacia o un árbol seco.
      const pick = vr(), dry = pick < 0.7 ? 'cactus' : pick < 0.86 ? 'tree_acacia' : 'tree_dead';
      const plant = has(dry) ? dry : 'cactus';
      if (has(plant)) {
        const [w, h, d] = assets.natural(plant, plant === 'cactus' ? 3 + vr() * 2 : 4.2 + vr() * 2.4);
        prop(plant, x, yy - 0.05, z, w, h, d, vr() * 6.28, undefined, shade(vr, 0.6));
      } else {
        inst(trunkGeo, M.forest, x, yy + 1.65, z, 0.3, 3.3, 0.3);
        inst(trunkGeo, M.forest, x + 0.6, yy + 1.7, z, 0.18, 1.25, 0.18, 0, 0, Math.PI / 2);
        inst(trunkGeo, M.forest, x + 1.15, yy + 2.05, z, 0.19, 0.9, 0.19);
      }
    } else {
      const h = 5 + rng() * 2;
      if (has('palm')) {
        const [w, ph, d] = assets.natural('palm', h * (0.95 + vr() * 0.45));
        prop('palm', x, yy - 0.1, z, w, ph, d, vr() * 6.28, undefined, shade(vr, 0.6));
      } else {
        inst(trunkGeo, M.trunk, x, yy + h / 2, z, 0.25, h, 0.25);
        for (let j = 0; j < 6; j++) {
          const a = j * Math.PI / 3, len = 2.8;
          inst(sphereGeo, M.forest, x + Math.cos(a) * 1.2, yy + h + 0.1, z + Math.sin(a) * 1.2, len, 0.16, 0.65, 0, -a, -0.15);
        }
      }
    }
    world.addBox(x - 0.22, yy, z - 0.22, x + 0.22, yy + 3.3, z + 0.22, { noClimb: true, trunk: true }); n++;
  }
  // Matorrales y flores bajos no bloquean al jugador.
  for (let i = 0; i < 1000; i++) {
    const x = (rng() - 0.5) * 275 * ISLAND_SCALE, z = (rng() - 0.5) * 275 * ISLAND_SCALE, b = biomeAt(x, z);
    if (!isLand(x, z, 5) || !clear(x, z, 1) || Math.max(Math.abs(x), Math.abs(z)) < 50 || !['forest', 'meadow'].includes(b)) continue;
    const yy = heightAt(x, z), r = 0.3 + rng() * 0.6, spin = rng() * 6.28;
    if (i % 16 === 0 && has('flowers')) {
      const [w, h, d] = assets.natural('flowers', 0.55 + r * 0.5);
      prop('flowers', x, yy - 0.03, z, w, h, d, spin);
    } else if (has('bush')) {
      prop('bush', x, yy - r * 0.15, z, r * 2.3, r * (1.2 + vr() * 0.7), r * 2.3, spin, undefined, shade(vr));
    } else {
      inst(sphereGeo, M.grass, x, yy + r * 0.45, z, r, r * 0.7, r, 0, spin);
      if (i % 8 === 0) inst(sphereGeo, M.yellow, x + 0.2, yy + r * 0.9, z, 0.1, 0.12, 0.1);
    }
  }

  // Hierbas bajas y grava en los bordes del distrito rompen el plano vacío
  // sin añadir obstáculos ni tapar las líneas de tiro entre edificios.
  const tuftGeo = new THREE.ConeGeometry(0.14, 0.4, 3), gravelGeo = rockGeo.clone();
  tuftGeo.userData.tiny = gravelGeo.userData.tiny = true; // demasiado pequeñas para dar sombra o verse de lejos
  for (let i = 0; i < 160; i++) {
    const x = (rng() - 0.5) * 92, z = (rng() - 0.5) * 92;
    if (Math.abs(x) < 5 || Math.abs(z) < 5 || !clear(x, z, 0.7)) continue;
    if (i % 3 === 0 && Math.max(Math.abs(x), Math.abs(z)) > 30) {
      for (let j = 0; j < 4; j++) inst(tuftGeo, M.grass, x + j * 0.16, 4.15, z + (j % 2) * 0.16, 1, 0.6 + rng() * 0.5, 1, 0, rng() * 6.28);
    } else {
      const r = 0.055 + rng() * 0.08;
      inst(gravelGeo, M.stone, x, 4 + r * 0.3, z, r, r * 0.6, r * 1.3, 0, rng() * 6.28);
    }
  }

  // Las cápsulas se ven de lejos por su baliza; se apaga al abrirlas (js/items.js).
  for (const p of world.pods) p.light = light(p.x, p.y + 1.1, p.z, PALETTE.amber, { kind: 'beacon', radius: 9, halo: 0.9, intensity: 0.9 });

  const flats = new Map(), point = new THREE.Vector3(), normalMatrix = new THREE.Matrix3();
  const flat = (geo) => {
    if (!flats.has(geo)) {
      const source = geo.index ? geo.toNonIndexed() : geo;
      if (!source.attributes.normal) source.computeVertexNormals();
      flats.set(geo, { position: source.attributes.position.array, normal: source.attributes.normal.array });
    }
    return flats.get(geo);
  };
  for (const { geo, material, transforms, fused, tiny } of batches.values()) {
    let mesh, top = 0;
    if (fused) {
      let count = 0;
      for (const t of transforms) count += flat(t[10]).position.length;
      const positions = new Float32Array(count), normals = new Float32Array(count);
      let k = 0;
      top = -Infinity;
      for (const t of transforms) {
        dummy.position.set(t[0], t[1], t[2]); dummy.scale.set(t[3], t[4], t[5]); dummy.rotation.set(t[6], t[7], t[8]);
        dummy.updateMatrix(); normalMatrix.getNormalMatrix(dummy.matrix);
        const source = flat(t[10]), ground = heightAt(t[0], t[2]); // la altura cuenta desde el suelo de cada pieza
        for (let i = 0; i < source.position.length; i += 3, k += 3) {
          point.fromArray(source.position, i).applyMatrix4(dummy.matrix).toArray(positions, k);
          if (point.y - ground > top) top = point.y - ground;
          point.fromArray(source.normal, i).applyMatrix3(normalMatrix).normalize().toArray(normals, k);
        }
      }
      const merged = new THREE.BufferGeometry();
      merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      merged.computeBoundingSphere();
      mesh = new THREE.Mesh(merged, material);
      mesh.name = 'Arquitectura fundida';
      mesh.castShadow = !tiny && !material.userData.neon;
      mesh.receiveShadow = !material.userData.neon;
    } else {
      mesh = new THREE.InstancedMesh(geo, material, transforms.length);
      const toned = transforms.some((t) => t[9]);
      transforms.forEach((t, i) => {
        dummy.position.set(t[0], t[1], t[2]); dummy.scale.set(t[3], t[4], t[5]); dummy.rotation.set(t[6], t[7], t[8]);
        dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
        if (toned) mesh.setColorAt(i, t[9] ? tintColor.setRGB(t[9][0], t[9][1], t[9][2]) : tintColor.setRGB(1, 1, 1));
      });
      mesh.castShadow = !geo.userData.noShadow;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      for (const t of transforms) top = Math.max(top, t[1] + t[4] - heightAt(t[0], t[2])); // los modelos miden 1 de alto con la base en 0
    }
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    scene.add(mesh);
    const sphere = fused ? mesh.geometry.boundingSphere : mesh.boundingSphere;
    world.batches.push({
      mesh, x: sphere.center.x, z: sphere.center.z, r: sphere.radius, casts: mesh.castShadow,
      prop: !fused && !!geo.userData.model, // modelo repetido: los niveles bajos de calidad lo recortan antes
      reach: batchReach(tiny ? 'tuft' : geo.userData.model || '', top),
    });
  }
  signs.flush();
  world.environment = { trees: treeSpots.length, ruins: ruinCount, driftwood, structures: world.structures.length,
    fallenRobots: world.decor.filter(p => p.name === 'deco_mech_fallen').length,
    salvage: world.decor.length, staticBatches: batches.size, lights: world.lights.length,
    fusedBatches: world.batches.filter((b) => !b.mesh.isInstancedMesh).length };

  // Primera vista hacia el relé, las ruinas y las montañas; rivales en toda
  // la isla, siempre en suelo seco y libre, sin el antiguo fallback en paredes.
  const spawn = (x, z, gap) => {
    if (!world.isFree(x, z, 1.5) || world.pods.some(p => Math.hypot(p.x - x, p.z - z) < 3)) return false;
    if (world.decor.some(p => Math.hypot(p.x - x, p.z - z) < 3)) return false; // tampoco sobre un montón de chatarra
    if (world.spawns.some(p => Math.hypot(p.x - x, p.z - z) < gap)) return false;
    world.spawns.push({ x, y: heightAt(x, z), z }); return true;
  };
  spawn(-10, 40, 0);
  // Cien aterrizajes distribuidos por la isla ampliada. Los intentos tardíos
  // reducen un poco la separación, nunca la seguridad de la posición.
  for (let i = 0; i < 20000 && world.spawns.length < PLAYERS; i++) {
    const a = rng() * Math.PI * 2, d = 20 + Math.sqrt(rng()) * (coastRadius(a) - 35);
    spawn(Math.cos(a) * d, Math.sin(a) * d, i < 12000 ? 25 : 20);
  }
  for (let z = -(ARENA - 32); z <= ARENA - 32 && world.spawns.length < PLAYERS; z += 10) {
    for (let x = -(ARENA - 32); x <= ARENA - 32 && world.spawns.length < PLAYERS; x += 10) spawn(x, z, 16);
  }
}
