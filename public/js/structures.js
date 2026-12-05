// Estructuras ciberpunk de la v0.7: torres de fachada encendida, agujas menores,
// colmenas de contenedores, mercados, monorraíl, industria, aparcamientos…
// Todo es geometría procedural fundida por material (js/world.js), con las
// texturas nuevas, rótulos del atlas de neón, anuncios holográficos y los
// modelos `cy_*` como atrezo. Reglas:
//  · Secuencia aleatoria propia: no consume la del resto del mapa.
//  · Las colisiones salen de tablas y parámetros, nunca de un modelo cargado.
//  · Solo cajas alineadas a los ejes: los giros son cuartos de vuelta.
//  · Salas con dos salidas de 3 m o más y rampas de pendiente <= 0,7: los
//    rivales no planifican rutas.
import * as THREE from 'three';
import { rng32 } from './util.js';
import { std, wet, windowTex, hologram } from './materials.js';
import { heightAt, normalAt, isLand, biomeAt, routeDistance, routePoint, DISTRICT_PADS, LANDMARK_PADS, ISLAND_SCALE, TERRAIN_EXTENT } from './terrain.js';
import { addSpire } from './citadel.js';
const S_SCALE = ISLAND_SCALE / 1.5;

// Formas propias (se funden con el resto de la arquitectura).
const BOX = new THREE.BoxGeometry(1, 1, 1);
const PIPE = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
const HOOP = new THREE.TorusGeometry(1, 0.012, 5, 40); HOOP.userData.tiny = true;
const DOME = new THREE.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, Math.PI * 0.6);
// Torre de refrigeración: hiperboloide de radio 1 en la base y alto 1.
export const COOLING_PROFILE = [[1, 0], [0.9, 0.16], [0.76, 0.36], [0.66, 0.56], [0.62, 0.72], [0.65, 0.88], [0.72, 1]];
const COOLING = new THREE.LatheGeometry(COOLING_PROFILE.map(([r, h]) => new THREE.Vector2(r, h)), 18);
// Pisos de la colisión de una torre de refrigeración de radio 6 y altura 16:
// [y0, y1, largo y ancho de las dos barras en cruz, semilado del cuadrado central].
export const COOLING_TIERS = [[0, 3, 5.5, 2.3, 4.0], [3, 8, 4.6, 1.9, 3.3], [8, 14, 3.7, 1.5, 2.7], [14, 16, 4.0, 1.6, 2.9]];
// Parte de las estructuras menores que trae cápsula, y su sorteo por posición (0..1).
export const POD_CHANCE = 0.36;
export function podLuck(x, z, seed = 0) {
  const h = Math.sin(x * 12.9898 + z * 78.233 + (seed % 1009) * 0.37) * 43758.5453;
  return h - Math.floor(h);
}
export const coolingRadius = (t) => {
  for (let i = 1; i < COOLING_PROFILE.length; i++) {
    const [r0, h0] = COOLING_PROFILE[i - 1], [r1, h1] = COOLING_PROFILE[i];
    if (t <= h1) return r0 + (r1 - r0) * (t - h0) / (h1 - h0);
  }
  return COOLING_PROFILE[COOLING_PROFILE.length - 1][0];
};

// Atrezo `cy_*`. Por pieza: [alto del modelo (m), semiancho X, semifondo Z de
// su caja de colisión, alto de la caja (0 = solo visual), extras]. Números
// fijos: la caja es la misma con o sin modelo cargado.
export const CY = {
  cy_vending: [2.1, 0.65, 0.78, 2.0, { noClimb: true }],
  cy_kiosk: [2.4, 0.64, 0.68, 2.3, { noClimb: true }],
  cy_ac: [1.5, 0.8, 0.42, 1.4, { surface: 'metal' }],
  cy_stall: [3.0, 1.7, 0.93, 2.9, { noClimb: true }],
  cy_cart: [2.6, 1.38, 0.82, 2.5, { noClimb: true }],
  cy_transformer: [2.8, 1.45, 1.24, 2.7, { surface: 'metal' }],
  cy_dumpster: [1.6, 0.8, 0.53, 1.5, { surface: 'metal' }],
  cy_radome: [6.0, 2.7, 2.7, 5.6, { noClimb: true }],
  cy_tank: [5.5, 1.9, 1.9, 5.3, { noClimb: true }],
  cy_screen: [8.0, 0.45, 0.45, 7.6, { noClimb: true, trunk: true }], // solo el poste; la pantalla va en alto
  cy_hovercar: [1.75, 2.1, 1.05, 1.3, { surface: 'metal' }],
  cy_booth: [2.5, 1.0, 0.9, 2.4, { noClimb: true }],
  cy_pipes: [3.0, 1.6, 0.62, 2.6, { noClimb: true }],
  cy_barrier: [2.6, 1.7, 0.45, 1.1],
  cy_holo: [5.0, 0.9, 0.9, 1.2],
  cy_crates: [1.5, 0.56, 0.72, 1.45],
  cy_sign_tall: [3.2, 0.9, 1.1, 0],
  cy_sign_wide: [2.5, 1.66, 0.34, 0],
};

// Iconos del atlas de neón (4 × 4, fila 0 arriba) y el color de cada uno.
export const SIGN = { target: 0, arrows: 1, bowl: 2, cat: 3, bolt: 4, gem: 5, wrench: 6, eye: 7, wave: 8, peak: 9, ring: 10, up: 11, palm: 12, robot: 13, heart: 14, gear: 15 };
const SIGN_HUE = ['magenta', 'cyan', 'amber', 'green', 'green', 'magenta', 'cyan', 'amber', 'cyan', 'green', 'magenta', 'cyan', 'amber', 'green', 'magenta', 'amber'];
const NORMALS = [[1, 0], [0, 1], [-1, 0], [0, -1]]; // 0:+x 1:+z 2:-x 3:-z, como las rampas

// Cuántas estructuras de cada tipo se intenta repartir fuera de los barrios, por bioma.
export const SCATTER = {
  meadow: [['aguja', 3], ['pilon', 4], ['bloque', 3], ['antenas', 2], ['subestacion', 2], ['colmena', 2]],
  forest: [['aguja', 2], ['pilon', 3], ['colmena', 2], ['tuberias', 1], ['subestacion', 2]],
  desert: [['aguja', 2], ['pilon', 3], ['chatarrero', 3], ['antenas', 2], ['colmena', 2]],
  snow: [['cumbre', 3], ['pilon', 3]],
  beach: [['muelle', 4]],
};

export function addStructures(k) {
  const { world, scene, T, M, tex, neon, block, wedge, inst, mark, free, light, has, natural, PALETTE, seed } = k;
  const sr = rng32(seed ^ 0x2f6e2b1);   // posiciones y todo lo que afecta a colisiones
  const sv = rng32(seed ^ 0x6c1d5a37);  // variación solo visual
  const metal = { surface: 'metal' }, solid = { noClimb: true }, post = { noClimb: true, trunk: true };
  const HUE = { cyan: PALETTE.cyan, magenta: PALETTE.magenta, amber: PALETTE.amber, violet: PALETTE.violet, ice: PALETTE.ice, hot: PALETTE.hot, white: PALETTE.white, green: 0x4dff7a, glow: PALETTE.cyan };
  const HUES = ['cyan', 'magenta', 'amber', 'violet'];
  const pick = (list, r = sv()) => list[Math.floor(r * list.length) % list.length];

  // Pocos materiales para todo: cada uno es, como mucho, un dibujo por sector.
  const S = {
    plinth: tex('pavement', 0x2b3338, 0xa7b2ba, 0.22, { roughness: 0.6 }, 0.75),
    panel: tex('panels', 0x262d34, 0xa3aebb, 0.3, { metalness: 0.5, roughness: 0.5 }, 0.3),
    grate: tex('grating', 0x2c343b, 0xb1bcc6, 0.6, { metalness: 0.65, roughness: 0.45 }, 0.15),
    // Pared de contenedor teñida: verde azulado, óxido y mostaza.
    boxes: [[0x1d5a61, 0x4fb3bb], [0x7a3b22, 0xc8693f], [0x80621c, 0xcfa23c]]
      .map(([plain, tint]) => tex('container', plain, tint, 0.36, { metalness: 0.35, roughness: 0.6 }, 0.25)),
    glass: M.solar, // cristal oscuro de escaparate: el mismo material pulido de los paneles
    // Bloques de pisos: la textura de fachada es a la vez color y luz de las ventanas.
    flats: T.facade ? wet(windowTex(std(0xffffff, { roughness: 0.6, metalness: 0.1 }), T.facade), { pool: 0.2 }) : M.towerWarm,
    green: neon(0x4dff7a, 3.2),
  };
  const glowOf = (hue) => (hue === 'green' ? S.green : M[hue] || M.cyan);

  // --- Rótulos e hologramas -------------------------------------------------
  // Con el atlas cargado son cuadros con UV en una sola malla (un dibujo para
  // toda la isla); sin él, barras de neón fundidas con el resto.
  const signQuads = [], holoQuads = [];
  const bar = (x, y, z, w, h, face, material, depth = 0.05) => {
    const alongZ = face % 2 === 0;
    inst(BOX, material, x, y, z, alongZ ? depth : w, h, alongZ ? w : depth);
  };
  const signAt = (x, y, z, w, h, face, cell) => {
    const [nx, nz] = NORMALS[face];
    bar(x + nx * 0.02, y, z + nz * 0.02, w + 0.24, h + 0.24, face, S.panel, 0.07);
    if (T.neon_signs) { signQuads.push([x + nx * 0.07, y, z + nz * 0.07, w, h, face, cell % 4 / 4, 1 - (Math.floor(cell / 4) + 1) / 4, 0.25, 0.25]); return; }
    const material = glowOf(SIGN_HUE[cell]);
    bar(x + nx * 0.08, y, z + nz * 0.08, w * 0.72, h * 0.14, face, material);
    bar(x + nx * 0.08, y, z + nz * 0.08, w * 0.14, h * 0.72, face, material);
  };
  const holoAt = (x, y, z, w, h, face, column) => {
    if (T.holo_ads) { holoQuads.push([x, y, z, w, h, face, (column % 4) / 4 + 0.006, 0.006, 0.238, 0.988]); return; }
    const material = column % 2 ? M.magenta : M.cyan, [nx, nz] = NORMALS[face];
    for (const side of [-0.5, 0.5]) bar(x - nz * w * side, y, z + nx * w * side, 0.1, h, face, material, 0.1);
    bar(x, y + h * 0.5, z, w, 0.1, face, material, 0.1);
    bar(x, y - h * 0.5, z, w, 0.1, face, material, 0.1);
  };
  const quadMesh = (quads, material, name) => {
    const position = new Float32Array(quads.length * 12), uv = new Float32Array(quads.length * 8), index = [];
    quads.forEach(([x, y, z, w, h, face, u0, v0, du, dv], i) => {
      const [nx, nz] = NORMALS[face], rx = nz, rz = -nx; // derecha de quien lo mira de frente
      const corners = [[-0.5, -0.5, 0, 0], [0.5, -0.5, 1, 0], [0.5, 0.5, 1, 1], [-0.5, 0.5, 0, 1]];
      corners.forEach(([a, b, s, t], c) => {
        position.set([x + rx * w * a, y + h * b, z + rz * w * a], i * 12 + c * 3);
        uv.set([u0 + du * s, v0 + dv * t], i * 8 + c * 2);
      });
      index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(index);
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    scene.add(mesh);
    return mesh;
  };
  const flush = () => {
    world.signage = { signs: signQuads.length, holograms: holoQuads.length };
    if (signQuads.length) {
      const material = new THREE.MeshBasicMaterial({ map: T.neon_signs });
      material.color.setRGB(2.6, 2.6, 2.6); // por encima del umbral del resplandor; el fondo negro sigue negro
      quadMesh(signQuads, material, 'Rótulos de neón');
    }
    if (holoQuads.length) {
      const material = hologram(new THREE.MeshBasicMaterial({ map: T.holo_ads, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      material.color.setRGB(2.0, 2.0, 2.0);
      quadMesh(holoQuads, material, 'Hologramas').renderOrder = 2;
    }
  };

  // --- Marco local: todo se describe con el frente hacia +z y se gira a cuartos ---
  const frame = (cx, cz, y, q) => {
    const P = (lx, lz) => (q === 0 ? [cx + lx, cz + lz] : q === 1 ? [cx - lz, cz + lx] : q === 2 ? [cx - lx, cz - lz] : [cx + lz, cz - lx]);
    const rect = (x0, z0, x1, z1) => {
      const a = P(x0, z0), b = P(x1, z1);
      return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    };
    const f = {
      x: cx, z: cz, y, q, P, doors: [],
      // Altura del terreno en un punto local, relativa al suelo terminado.
      G: (lx, lz) => { const [px, pz] = P(lx, lz); return heightAt(px, pz) - y; },
      V(x0, y0, z0, x1, y1, z1, material) { const [a, b, c, d] = rect(x0, z0, x1, z1); block(a, y + y0, b, c, y + y1, d, material, false); },
      D(x0, y0, z0, x1, y1, z1, material) { const [a, b, c, d] = rect(x0, z0, x1, z1); inst(BOX, material, (a + c) / 2, y + (y0 + y1) / 2, (b + d) / 2, c - a, y1 - y0, d - b); },
      C(x0, y0, z0, x1, y1, z1, extra) { const [a, b, c, d] = rect(x0, z0, x1, z1); return world.addBox(a, y + y0, b, c, y + y1, d, extra); },
      B(x0, y0, z0, x1, y1, z1, material, extra) { f.V(x0, y0, z0, x1, y1, z1, material); return f.C(x0, y0, z0, x1, y1, z1, extra); },
      // Cuña maciza (rampa con el volumen de debajo relleno).
      W(x0, z0, x1, z1, y0, rise, dir, material = S.plinth) { const [a, b, c, d] = rect(x0, z0, x1, z1); wedge(a, b, c, d, y + y0, rise, (dir + q) % 4, material); },
      // Escalera ligera: una losa inclinada por la que se pasa por debajo.
      R(x0, z0, x1, z1, y0, rise, dir, material = S.grate) {
        const [a, b, c, d] = rect(x0, z0, x1, z1), wd = (dir + q) % 4, alongX = wd % 2 === 0;
        world.addRamp(a, b, c, d, y + y0, rise, wd, metal);
        const run = alongX ? c - a : d - b, angle = Math.atan2(rise, run), length = Math.hypot(run, rise);
        inst(BOX, material, (a + c) / 2, y + y0 + rise / 2 - 0.11, (b + d) / 2, alongX ? length : c - a, 0.2, alongX ? d - b : length,
          alongX ? 0 : (wd === 1 ? -angle : angle), 0, alongX ? (wd === 0 ? angle : -angle) : 0);
      },
      L(lx, ly, lz, hue, options) { const [px, pz] = P(lx, lz); return light(px, y + ly, pz, HUE[hue] ?? hue, options); },
      // Cápsula de suministro. Solo las obras mayores (`sure`) la tienen siempre: en el resto sale
      // algo menos de la mitad de las veces, para que el botín no se duplique con tanta estructura.
      // El sorteo depende solo de la posición (igual con o sin modelos) y el hueco se reserva igual.
      pod(lx, lz, ly = 0, sure = false) {
        const [px, pz] = P(lx, lz);
        if (sure || podLuck(px, pz, seed) < POD_CHANCE) k.pod(px, pz, y + ly);
        else mark(px - 1.2, pz - 1.2, px + 1.2, pz + 1.2);
      },
      door(lx, lz, ly = 0) { const [px, pz] = P(lx, lz); f.doors.push({ x: px, y: y + ly, z: pz }); },
      walk(points) { return points.map(([lx, ly, lz]) => { const [px, pz] = P(lx, lz); return { x: px, y: y + ly, z: pz }; }); },
      // Rótulo del atlas en una pared (`face`: hacia dónde mira, en local). `lit`: declara su luz.
      sign(lx, ly, lz, w, h, face, cell, lit = false, ground) {
        const [px, pz] = P(lx, lz), wf = (face + q) % 4, [nx, nz] = NORMALS[wf];
        signAt(px, y + ly, pz, w, h, wf, cell);
        if (lit) light(px + nx * 0.4, y + ly, pz + nz * 0.4, HUE[SIGN_HUE[cell]], { kind: 'neon', radius: 5 + w * 1.2, halo: Math.max(0.9, w * 0.5), intensity: 0.6, ground, pool: ground !== undefined, flicker: sv() < 0.25 ? 0.6 : 0 });
      },
      holo(lx, ly, lz, w, h, face, column) { const [px, pz] = P(lx, lz); holoAt(px, y + ly, pz, w, h, (face + q) % 4, column); },
      // Tubo a lo largo de un eje local ('x', 'y' o 'z').
      cyl(material, lx, ly, lz, d, length, axis = 'x') {
        const [px, pz] = P(lx, lz), alongX = (axis === 'x') === (q % 2 === 0);
        inst(PIPE, material, px, y + ly, pz, d, length, d, axis === 'y' || alongX ? 0 : Math.PI / 2, 0, axis !== 'y' && alongX ? Math.PI / 2 : 0);
      },
      // Atrezo con su caja de la tabla CY. `turn`: cuartos de vuelta en local.
      prop(name, lx, lz, ly = 0, turn = 0, scale = 1, hue = 'cyan') {
        const [height, hx, hz, top, extra] = CY[name], [px, pz] = P(lx, lz), wq = (turn + q) % 4, odd = wq % 2 === 1;
        const ax = (odd ? hz : hx) * scale, az = (odd ? hx : hz) * scale, by = y + ly;
        if (top) world.addBox(px - ax, by, pz - az, px + ax, by + top * scale, pz + az, extra);
        if (has(name)) {
          const [w, h, d] = natural(name, height * scale);
          k.prop(name, px, by - 0.03, pz, w, h, d, -wq * Math.PI / 2);
        } else if (name === 'cy_radome') {
          inst(DOME, M.ivory, px, by + top * scale * 0.42, pz, ax, top * scale * 0.58, az);
          block(px - ax * 0.5, by, pz - az * 0.5, px + ax * 0.5, by + top * scale * 0.45, pz + az * 0.5, S.panel, false);
        } else if (name === 'cy_tank') {
          inst(PIPE, M.rust, px, by + top * scale * 0.68, pz, ax * 1.8, top * scale * 0.6, az * 1.8);
          for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) inst(BOX, M.metal, px + sx * ax * 0.6, by + top * scale * 0.2, pz + sz * az * 0.6, 0.14, top * scale * 0.4, 0.14);
        } else if (top) {
          block(px - ax * 0.94, by, pz - az * 0.94, px + ax * 0.94, by + top * scale * 0.96, pz + az * 0.94, name === 'cy_hovercar' || name === 'cy_dumpster' ? M.rust : S.panel, false);
          inst(BOX, glowOf(hue), px, by + top * scale * 0.72, pz, ax * 1.92, 0.07, az * 1.92);
        } else {
          inst(BOX, S.panel, px, by + height * scale * 0.5, pz, ax * 0.5, height * scale, az * 0.5);
          inst(BOX, glowOf(hue), px, by + height * scale * 0.5, pz, ax * 0.56, height * scale * 0.8, az * 0.2);
        }
      },
    };
    return f;
  };

  // --- Solares ---------------------------------------------------------------
  const onRoad = (x0, z0, x1, z1) => (x1 > -3.8 && x0 < 3.8 && z1 > -50 && z0 < 50) || (z1 > -3.8 && z0 < 3.8 && x1 > -50 && x0 < 50);
  // Dentro del distrito los accesos siguen en línea recta hasta el relé: ese
  // pasillo (4,6 m a cada lado del eje) también se deja libre.
  const lanes = LANDMARK_PADS.map((p) => routePoint(p.name, 0));
  const onLane = (x0, z0, x1, z1, gap = 4.6) => lanes.some((r) => {
    for (let along = 14; along <= r.start + 14; along += 1.5) {
      const px = r.dx * along, pz = r.dz * along;
      if (Math.hypot(Math.max(x0 - px, 0, px - x1), Math.max(z0 - pz, 0, pz - z1)) < gap) return true;
    }
    return false;
  });
  // Cota del suelo terminado, o null si el solar tiene demasiado desnivel, cae
  // cerca del agua o pisa algo. El zócalo iguala el terreno.
  const lot = (x, z, ax, az, tol, coast, margin) => {
    let lo = Infinity, hi = -Infinity;
    const nx = Math.max(1, Math.ceil(ax)), nz = Math.max(1, Math.ceil(az));
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const h = heightAt(x - ax + 2 * ax * i / nx, z - az + 2 * az * j / nz);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
    if (hi - lo > tol || !isLand(x, z, Math.hypot(ax, az) + coast)) return null;
    if (!free(x - ax - margin, z - az - margin, x + ax + margin, z + az + margin)) return null;
    return { lo, hi };
  };
  // Construye una estructura en (x, z) si el solar vale. `build(f)` devuelve su altura.
  //   tol: desnivel admitido · routes: distancia mínima a un acceso (0 = no importa)
  //   plinth: material del zócalo (null: sin zócalo, la obra salva el desnivel) · road: puede cruzar una vía
  const place = (kind, x, z, hx, hz, q, build, { tol = 1.3, routes = 9, plinth = S.plinth, coast = 12, margin = 1.5, apron = 2, road = false, link = false } = {}) => {
    const odd = q % 2 === 1, ax = odd ? hz : hx, az = odd ? hx : hz, reach = Math.max(ax, az);
    if (routes && routeDistance(x, z) < reach + routes) return null;
    if (!road && (onRoad(x - ax, z - az, x + ax, z + az) || onLane(x - ax, z - az, x + ax, z + az))) return null;
    for (const p of LANDMARK_PADS) if (Math.hypot(x - p.x, z - p.z) < p.radius + 6 + reach) return null;
    const g = lot(x, z, ax, az, tol, coast, margin);
    if (!g) return null;
    const y = plinth ? g.hi + 0.12 : g.hi;
    if (plinth) block(x - ax, g.lo - 0.8, z - az, x + ax, y, z + az, plinth);
    mark(x - ax - apron, z - az - apron, x + ax + apron, z + az + apron);
    const f = frame(x, z, y, q), height = build(f) || 0;
    const entry = { kind, x, z, hx: ax, hz: az, y, height, biome: biomeAt(x, z), doors: f.doors, link };
    world.structures.push(entry);
    return entry;
  };

  // Farola: poste con colisión fina, brazo hacia (dx, dz) y su luz.
  world.lamps = [];
  const streetLamp = (x, z, hue, dx, dz, base = heightAt(x, z)) => {
    world.addBox(x - 0.16, base - 0.4, z - 0.16, x + 0.16, base + 5.4, z + 0.16, post);
    if (has('cy_lamp')) {
      const [w, h, d] = natural('cy_lamp', 5.6);
      k.prop('cy_lamp', x + dx * 0.33 * w, base - 0.08, z + dz * 0.33 * w, w, h, d, Math.atan2(dz, -dx));
    } else {
      block(x - 0.09, base - 0.4, z - 0.09, x + 0.09, base + 5.4, z + 0.09, M.metal, false);
      const ax = x + dx * 2.6, az = z + dz * 2.6;
      inst(BOX, M.metal, (x + ax) / 2, base + 5.33, (z + az) / 2, Math.abs(ax - x) + 0.12, 0.12, Math.abs(az - z) + 0.12);
      inst(BOX, glowOf(hue), ax, base + 5.2, az, 0.5 + Math.abs(dx) * 0.3, 0.1, 0.5 + Math.abs(dz) * 0.3);
    }
    const site = light(x + dx * 2.6, base + 5.0, z + dz * 2.6, HUE[hue], { kind: 'lamp', ground: base + 0.04, pool: normalAt(x + dx * 2.6, z + dz * 2.6).y > 0.985, flicker: sv() < 0.15 ? 0.6 : 0 });
    world.lamps.push(site);
    return site;
  };

  // Sala con dos puertas enfrentadas de `door` m (en las caras x si axis = 'x') y azotea pisable.
  const hut = (f, x0, z0, x1, z1, h, wall, roof, axis = 'z', door = 3) => {
    const t = 0.3, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, d = door / 2;
    if (axis === 'z') {
      f.B(x0, 0, z0, x0 + t, h, z1, wall); f.B(x1 - t, 0, z0, x1, h, z1, wall);
      for (const [a, b] of [[z0, z0 + t], [z1 - t, z1]]) {
        if (cx - d - (x0 + t) > 0.25) { f.B(x0 + t, 0, a, cx - d, h, b, wall); f.B(cx + d, 0, a, x1 - t, h, b, wall); }
        f.D(cx - d, h - 0.3, a, cx + d, h - 0.2, b, M.cyan);
      }
      f.door(cx, z0 - 0.9); f.door(cx, z1 + 0.9);
    } else {
      f.B(x0, 0, z0, x1, h, z0 + t, wall); f.B(x0, 0, z1 - t, x1, h, z1, wall);
      for (const [a, b] of [[x0, x0 + t], [x1 - t, x1]]) {
        if (cz - d - (z0 + t) > 0.25) { f.B(a, 0, z0 + t, b, h, cz - d, wall); f.B(a, 0, cz + d, b, h, z1 - t, wall); }
        f.D(a, h - 0.3, cz - d, b, h - 0.2, cz + d, M.cyan);
      }
      f.door(x0 - 0.9, cz); f.door(x1 + 0.9, cz);
    }
    f.B(x0 - 0.3, h, z0 - 0.3, x1 + 0.3, h + 0.25, z1 + 0.3, roof, metal);
  };
  // Guirnalda de farolillos entre dos puntos locales a la misma altura.
  const lanterns = (f, x0, z0, x1, z1, ly, lit = true) => {
    const n = Math.max(3, Math.round(Math.hypot(x1 - x0, z1 - z0) / 0.7));
    for (let i = 1; i < n; i++) {
      const t = i / n, sag = Math.sin(t * Math.PI) * 0.28, lx = x0 + (x1 - x0) * t, lz = z0 + (z1 - z0) * t;
      f.D(lx - 0.09, ly - sag - 0.2, lz - 0.09, lx + 0.09, ly - sag, lz + 0.09, i % 2 ? M.amber : M.magenta);
    }
    if (lit) f.L((x0 + x1) / 2, ly - 0.3, (z0 + z1) / 2, 'amber', { kind: 'window', radius: 7, halo: 1.5, intensity: 0.9 });
  };

  // --- Arquetipos -------------------------------------------------------------
  world.walks = {}; // recorridos reales para las pruebas de locomoción
  const BUILD = {
    // Megatorre: núcleo de fachada encendida, soportal abierto, podio a 6 m con
    // dos escaleras macizas y retranqueos. Solar 10 × 7.
    megatorre(f, { h = 48, material = M.tower, hue = 'cyan', icon = SIGN.target, ad = 0 } = {}) {
      const h1 = Math.round(h * 0.62 / 3) * 3, h2 = Math.round(h * 0.86 / 3) * 3, glow = glowOf(hue);
      f.B(-4, 0, -4, 4, h1, 4, material);
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) f.B(sx * 5.6 - 0.7, 0, sz * 5.6 - 0.7, sx * 5.6 + 0.7, 5.65, sz * 5.6 + 0.7, S.plinth, solid);
      f.B(-7, 5.65, -7, 7, 6, -4, S.plinth); f.B(-7, 5.65, 4, 7, 6, 7, S.plinth);
      f.B(-7, 5.65, -4, -4, 6, 4, S.plinth); f.B(4, 5.65, -4, 7, 6, 4, S.plinth);
      // Antepechos con huecos de tiro y los dos accesos libres.
      f.B(-7, 6, -7, 7, 7, -6.7, S.panel); f.B(-7, 6, 6.7, -2, 7, 7, S.panel); f.B(2, 6, 6.7, 7, 7, 7, S.panel);
      f.B(6.7, 6, -7, 7, 7, 4.2, S.panel); f.B(-7, 6, -4.2, -6.7, 7, 7, S.panel);
      f.W(7, -4.5, 10, 4.5, 0, 6, 1); f.B(7, 5.65, 4.5, 10, 6, 7, S.grate, metal);
      f.W(-10, -4.5, -7, 4.5, 0, 6, 3); f.B(-10, 5.65, -7, -7, 6, -4.5, S.grate, metal);
      f.B(-3.2, h1, -3.2, 3.2, h2, 3.2, material); f.B(-2.2, h2, -2.2, 2.2, h, 2.2, material);
      // Nervios de luz en las aristas, cornisas y escaparate.
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) f.D(sx * 4.02 - 0.1, 6.3, sz * 4.02 - 0.1, sx * 4.02 + 0.1, h1, sz * 4.02 + 0.1, glow);
      f.D(-3.32, h1 + 0.1, -3.32, 3.32, h1 + 0.32, 3.32, glow); f.D(-2.3, h2 + 0.1, -2.3, 2.3, h2 + 0.3, 2.3, glow);
      for (const s of [-1, 1]) {
        f.V(-3, 0.4, s * 4.0 - 0.03, 3, 3.3, s * 4.0 + 0.03, S.glass);
        f.D(-3.2, 3.5, s * 4.06 - 0.04, 3.2, 3.64, s * 4.06 + 0.04, glow);
        f.D(-3.5, 5.52, s * 5.4 - 0.1, 3.5, 5.6, s * 5.4 + 0.1, M.white);
        f.L(0, 5.2, s * 5.4, 'white', { kind: 'lamp', cone: false, radius: 11, ground: f.y + 0.02 });
        f.L(0, 2.4, s * 4.6, hue, { kind: 'neon', radius: 9, halo: 1.4, ground: f.y + 0.02 });
      }
      f.sign(0, 12, 4.02, 4.6, 4.6, 1, icon, true); f.sign(0, 12, -4.02, 4.6, 4.6, 3, (icon + 5) % 16, true);
      f.holo(4.5, 17, 0, 3.2, 12.8, 0, ad); f.holo(-4.5, 17, 0, 3.2, 12.8, 2, ad + 1);
      f.L(5, 17, 0, ad % 2 ? 'magenta' : 'cyan', { kind: 'neon', radius: 14, halo: 3.2, pool: false });
      for (const yy of [h1 * 0.55, h1 * 0.85]) { f.L(0, yy, 4.3, 'amber', { kind: 'window', radius: 6, halo: 1.2 }); f.L(0, yy, -4.3, 'amber', { kind: 'window', radius: 6, halo: 1.2 }); }
      // Azotea: depósito, mástil y baliza roja; en el podio, máquinas de aire.
      f.prop('cy_tank', -0.9, 0.8, h, 0, 0.42);
      f.V(0.9, h, -1.2, 1.2, h + 7, -0.9, M.metal); f.D(0.86, h + 7, -1.24, 1.24, h + 7.4, -0.86, M.hot);
      f.L(1.05, h + 7.2, -1.05, 'hot', { kind: 'beacon', radius: 18, halo: 1.6, intensity: 1.2 });
      // Las máquinas de aire, lejos de las dos bocas de escalera del podio (z < -4,2 al oeste, z > 4,2 al este).
      f.prop('cy_ac', -5.4, 5.6, 6, 0); f.prop('cy_ac', -5.5, 1.6, 6, 1);
      f.pod(5.4, -5.4, 6);
      f.door(0, 8.2); f.door(0, -8.2);
      world.walks.megatorre ||= f.walk([[8.5, 0, -6], [8.5, 6, 5.6], [5.4, 6, 5.6], [5.4, 6, -2]]);
      world.walks.megatorreOeste ||= f.walk([[-8.5, 0, 6], [-8.5, 6, -5.6], [-5.4, 6, -5.6], [-5.4, 6, -1]]);
      return h + 7.4;
    },
    // Aguja menor: la silueta de la portada a media escala. Solar 5,5 × 5,5.
    aguja(f, { h = 28, ring = 5, hue = 'glow' } = {}) {
      return addSpire(k, f.x, f.z, f.y, { h, ring, hue });
    },
    // Colmena de contenedores: paso cubierto en la planta baja, dos escaleras
    // ligeras, terraza y azotea. Solar 4 × 5,5.
    colmena(f, { levels = 3, v = 0 } = {}) {
      const c = (i) => S.boxes[(v + i) % S.boxes.length];
      f.B(-3.5, 0, -5.3, 3.5, 2.7, -2.3, c(0), metal);
      f.B(-3.5, 0, 0.7, 3.5, 2.7, 3.7, c(1), metal);
      f.B(-3.5, 2.45, -2.3, 3.5, 2.7, 0.7, S.grate, metal);
      f.B(-3.5, 2.7, -5.3, 3.5, 5.4, -2.3, c(2), metal);
      f.B(0.5, 2.7, -2.3, 3.5, 5.4, 3.7, c(3), metal);
      f.R(-1, 3.7, 3.5, 5.3, 0, 2.7, 2); f.B(-3.5, 2.45, 3.7, -1, 2.7, 5.3, S.grate, metal);
      f.R(-1.1, -0.8, 0.5, 3.1, 2.7, 2.7, 3); f.B(-1.1, 5.15, -2.3, 0.5, 5.4, -0.8, S.grate, metal);
      if (levels > 2) f.B(-3.5, 5.4, -5.3, 3.5, 8.1, -2.3, c(4), metal);
      // Barandillas (cobertura baja) y puertas de chapa.
      f.B(-3.5, 2.7, -2.3, -3.3, 3.7, 3.7, S.panel); f.B(3.3, 5.4, -2.3, 3.5, 6.4, 3.7, S.panel); f.B(0.5, 5.4, 3.5, 3.5, 6.4, 3.7, S.panel);
      for (const [x0, y0, z0, z1] of [[3.5, 0.15, -5.1, -2.5], [3.5, 0.15, 0.9, 3.5], [3.5, 2.85, -5.1, -2.5], [-3.56, 0.15, -5.1, -2.5], [-3.56, 0.15, 0.9, 3.5]]) {
        f.V(x0, y0, z0, x0 + 0.06, y0 + 2.4, z1, S.panel);
        f.D(x0 - 0.02, y0 + 2.42, z0, x0 + 0.08, y0 + 2.5, z1, pick([M.cyan, M.amber, M.magenta]));
      }
      f.sign(3.58, 4.0, 0.7, 1.7, 1.7, 0, pick([SIGN.cat, SIGN.bowl, SIGN.heart, SIGN.robot, SIGN.gem]), true);
      f.sign(-3.58, 1.5, 2.2, 1.5, 1.5, 2, pick([SIGN.wrench, SIGN.gear, SIGN.eye, SIGN.bolt]), true, f.y + 0.02);
      f.L(3.2, 2.2, -0.8, 'amber', { kind: 'lamp', cone: false, radius: 8, ground: f.y + 0.02 });
      f.L(-3.2, 2.2, -0.8, 'amber', { kind: 'lamp', cone: false, radius: 8, ground: f.y + 0.02 });
      f.L(-2.2, 4.6, 1.5, 'cyan', { kind: 'neon', radius: 7, halo: 0.9, ground: f.y + 2.72 });
      f.prop('cy_ac', -2.5, -1.5, 2.7, 1);
      const top = levels > 2 ? 8.1 : 5.4;
      f.V(-2.6, top, -4.4, -2.45, top + 4, -4.25, M.metal); f.D(-2.65, top + 4, -4.45, -2.4, top + 4.25, -4.2, M.hot);
      f.L(-2.52, top + 4.1, -4.32, 'hot', { kind: 'beacon', radius: 12, halo: 1.0 });
      f.pod(2, 1.6, 5.4);
      f.door(4.4, -0.8); f.door(-4.4, -0.8);
      world.walks.colmena ||= f.walk([[3.3, 0.1, 4.5], [-2.2, 2.7, 4.5], [-2.2, 2.7, 3.35], [-0.3, 2.7, 3.35], [-0.3, 5.4, -1.5], [2, 5.4, 0.6]]);
      return top + 4.2;
    },
    // Pasarela elevada con una rampa maciza en cada extremo. Sin zócalo: sus
    // patas y rampas bajan hasta el terreno. Solar (len / 2 + 10) × 2,2.
    pasarela(f, { len = 20, hue = 'magenta' } = {}) {
      const a = len / 2, top = 6, n = Math.max(1, Math.round(len / 8)), glow = glowOf(hue);
      for (let i = 0; i < n; i++) {
        const x0 = -a + len * i / n, x1 = -a + len * (i + 1) / n;
        f.B(x0, top - 0.4, -2, x1, top, 2, S.grate, metal);
        f.B(x0, top, -2, x1, top + 1, -1.78, S.panel); f.B(x0, top, 1.78, x1, top + 1, 2, S.panel);
        f.D(x0 + 0.2, top - 0.5, -2.04, x1 - 0.2, top - 0.4, -1.92, glow); f.D(x0 + 0.2, top - 0.5, 1.92, x1 - 0.2, top - 0.4, 2.04, glow);
      }
      for (const s of [-1, 1]) {
        const g0 = Math.min(f.G(s * (a - 0.6), -1.4), f.G(s * (a - 0.6), 1.4)) - 0.6;
        for (const z of [-1.4, 1.4]) f.B(s * (a - 0.6) - 0.5, g0, z - 0.5, s * (a - 0.6) + 0.5, top - 0.4, z + 0.5, S.plinth, solid);
        const foot = Math.min(f.G(s * (a + 9.5), 0), f.G(s * (a + 5), 0), 0) - 0.15;
        if (s > 0) f.W(a, -2, a + 9.6, 2, foot, top - foot, 2); else f.W(-a - 9.6, -2, -a, 2, foot, top - foot, 0);
        f.D(s * (a + 0.2) - 0.15, top + 0.02, -1.9, s * (a + 0.2) + 0.15, top + 0.06, 1.9, M.amber);
        f.L(s * (a - 1.5), top + 1.4, 0, hue, { kind: 'neon', radius: 10, halo: 1.3, ground: f.y + top + 0.02 });
        f.L(s * (a - 3), top - 0.7, 0, hue, { kind: 'lamp', cone: false, radius: 10, intensity: 0.8 });
      }
      f.sign(0, top + 0.5, 2.03, 0.9, 0.9, 1, SIGN.up); f.sign(0, top + 0.5, -2.03, 0.9, 0.9, 3, SIGN.up);
      f.pod(0, 0, top);
      return top + 1;
    },
    // Pilón de neón o torre holográfica: lo más barato para llenar el horizonte. Solar 3,2 × 2,2.
    pilon(f, { h = 16, holo = false, hue = 'magenta', icon = SIGN.gem } = {}) {
      f.B(-2, 0, -2, 2, 1.2, 2, S.plinth);
      f.B(-0.65, 1.2, -0.65, 0.65, h, 0.65, M.metal, solid);
      f.D(-2.02, 1.02, -2.02, 2.02, 1.12, 2.02, glowOf(hue));
      if (holo) {
        const y0 = h * 0.56;
        f.holo(0, y0, 1.25, 3.2, 12.4, 1, icon); f.holo(0, y0, -1.25, 3.2, 12.4, 3, icon + 1);
        for (const yy of [y0 - 6.4, y0 + 6.4]) f.D(-1.9, yy - 0.08, -1.5, 1.9, yy + 0.08, 1.5, M.violet);
        f.L(0, y0, 1.7, icon % 2 ? 'magenta' : 'cyan', { kind: 'neon', radius: 15, halo: 3.4, ground: f.y + 1.22 });
        f.L(0, y0, -1.7, icon % 2 ? 'cyan' : 'magenta', { kind: 'neon', radius: 15, halo: 3.4, pool: false });
      } else {
        const y0 = h - 7.6, y1 = h - 0.4;
        f.B(-3.1, y0, -0.3, 3.1, y1, 0.3, S.panel, solid);
        f.sign(0, (y0 + y1) / 2, 0.32, 5.2, 5.2, 1, icon, true, f.y + 1.22); f.sign(0, (y0 + y1) / 2, -0.32, 5.2, 5.2, 3, (icon + 3) % 16, true);
        for (const s of [-1, 1]) f.D(s * 3.06 - 0.08, y0, -0.36, s * 3.06 + 0.08, y1, 0.36, glowOf(hue));
      }
      f.D(-0.25, h, -0.25, 0.25, h + 0.5, 0.25, M.hot);
      f.L(0, h + 0.4, 0, 'hot', { kind: 'beacon', radius: 14, halo: 1.2 });
      return h + 0.5;
    },
    // Mercado nocturno: puestos con mostrador, trasera y toldo (resguardan de la
    // lluvia) a uno o dos lados de una calle de 5 m. Solar (2,1 n + 4) × 5,4, o
    // (2,1 n + 0,6) × 3,4 con una sola fila.
    mercado(f, { n = 4, double = true } = {}) {
      const pitch = 4.2, x0 = -(n * pitch) / 2, zo = double ? 0 : -3.6;
      if (double) f.V(x0 - 3.6, 0, -2.5, -x0 + 3.6, 0.03, 2.5, M.road);
      for (let i = 0; i < n; i++) for (const s of double ? [-1, 1] : [1]) {
        const cx = x0 + pitch * (i + 0.5), Z = (a, b) => [Math.min(s * a, s * b) + zo, Math.max(s * a, s * b) + zo];
        const cloth = pick([M.teal, M.orange, M.yellow]), [c0, c1] = Z(2.6, 3.3), [w0, w1] = Z(4.8, 5.0), [s0, s1] = Z(3.3, 4.8), [a0, a1] = Z(1.9, 5.1);
        f.B(cx - 1.5, 0, c0, cx + 1.5, 1.0, c1, S.panel);
        f.B(cx - 1.6, 0, w0, cx + 1.6, 2.5, w1, pick(S.boxes));
        f.B(cx - 1.6, 0, s0, cx - 1.45, 2.5, s1, S.panel);
        f.B(cx - 1.8, 2.5, a0, cx + 1.8, 2.62, a1, cloth, metal);
        f.D(cx - 1.8, 2.4, s > 0 ? a0 : a1 - 0.08, cx + 1.8, 2.5, s > 0 ? a0 + 0.08 : a1, pick([M.amber, M.magenta, M.cyan]));
        f.V(cx + 1.62, 0, s > 0 ? a0 + 0.1 : a1 - 0.2, cx + 1.72, 2.5, s > 0 ? a0 + 0.2 : a1 - 0.1, M.metal);
        f.sign(cx, 3.35, s * 1.92 + zo, 1.3, 1.3, s > 0 ? 3 : 1, pick([SIGN.bowl, SIGN.cat, SIGN.heart, SIGN.gem, SIGN.robot, SIGN.eye, SIGN.palm, SIGN.wave]));
        if (i % 2 === 0) f.L(cx, 2.2, s * 2.9 + zo, 'amber', { kind: 'lamp', cone: false, radius: 8, ground: f.y + 0.03 });
      }
      if (double) {
        for (let i = 0; i <= n; i++) lanterns(f, x0 + pitch * i, -1.9, x0 + pitch * i, 1.9, 3.5, i % 2 === 0);
        f.prop('cy_cart', -x0 + 2.1, 3.4, 0, 0); f.prop('cy_vending', x0 - 2.4, -3.6, 0, 1);
        f.prop('cy_crates', x0 - 2.6, 3.6, 0, 0); f.prop('cy_dumpster', -x0 + 2.6, -3.9, 0, 0);
        f.pod(0, 0, 0.03);
        f.door(x0 - 4.4, 0); f.door(-x0 + 4.4, 0);
      } else lanterns(f, x0, -1.75, -x0, -1.75, 2.9, true);
      return 3.6;
    },
    // Granja de antenas: caseta de control, mástiles con baliza y un radomo. Solar 7,5 × 7.
    antenas(f) {
      hut(f, -6.3, -2.5, -1.5, 2.5, 2.8, S.panel, M.teal, 'x');
      for (const [mx, mz, mh] of [[2, -4.5, 16], [5.5, -1, 12], [3, 3.5, 19], [6.3, 5.2, 10], [-0.2, 5.6, 14]]) {
        f.B(mx - 0.18, 0, mz - 0.18, mx + 0.18, mh, mz + 0.18, M.metal, post);
        for (const t of [0.55, 0.8]) f.D(mx - 1.1, mh * t, mz - 0.06, mx + 1.1, mh * t + 0.1, mz + 0.06, M.metal);
        f.D(mx - 0.2, mh, mz - 0.2, mx + 0.2, mh + 0.35, mz + 0.2, M.hot);
        f.L(mx, mh + 0.2, mz, 'hot', { kind: 'beacon', radius: 12, halo: 1.0, intensity: 0.9 });
      }
      f.prop('cy_radome', -4.4, 4.8, 0, 0, 0.72);
      f.prop('cy_crates', 0.4, -3.2, 0, 0);
      f.B(-7.5, 0, -7, -2, 1.1, -6.6, S.plinth); f.B(2.5, 0, -7, 7.5, 1.1, -6.6, S.plinth); f.B(7.1, 0, -6.6, 7.5, 1.1, -1, S.plinth);
      f.L(-0.9, 2.3, 0, 'cyan', { kind: 'neon', radius: 8, halo: 1.0, ground: f.y + 0.02 });
      f.L(-3.9, 2.2, 0, 'amber', { kind: 'lamp', cone: false, radius: 7, ground: f.y + 0.02 });
      f.sign(-3.9, 1.9, -2.53, 1.2, 1.2, 3, SIGN.target);
      f.pod(-4, 0);
      return 19.4;
    },
    // Dos torres de refrigeración unidas por una pasarela con su tubería. Solar 14,5 × 8,5.
    torres(f) {
      const R = 6, H = 16, [ex, ez] = [f.q % 2 ? 0 : 1, f.q % 2 ? 1 : 0];
      for (const s of [-1, 1]) {
        const [px, pz] = f.P(s * 8, 1.5);
        inst(COOLING, M.dark, px, f.y, pz, R, H, R);
        // Colisión que sigue la silueta: cuatro pisos, cada uno una cruz de dos barras más un cuadrado.
        for (const [y0, y1, a, b, c] of COOLING_TIERS) {
          f.C(s * 8 - a, y0, 1.5 - b, s * 8 + a, y1, 1.5 + b, solid);
          f.C(s * 8 - b, y0, 1.5 - a, s * 8 + b, y1, 1.5 + a, solid);
          f.C(s * 8 - c, y0, 1.5 - c, s * 8 + c, y1, 1.5 + c, solid);
        }
        for (const [t, material] of [[0.1, M.amber], [0.93, M.hot], [0.99, M.hot]]) inst(HOOP, material, px, f.y + H * t, pz, R * coolingRadius(t) + 0.04, R * coolingRadius(t) + 0.04, 12, Math.PI / 2);
        for (const a of [0.6, 2.7, 4.8]) light(px + Math.cos(a) * R * 0.72, f.y + H + 0.2, pz + Math.sin(a) * R * 0.72, HUE.hot, { kind: 'beacon', radius: 12, halo: 1.1, intensity: 0.9 });
        world.vents.push({ x: px, y: f.y + H, z: pz, big: true });
        light(px - ex * s * 5.8, f.y + 2.6, pz - ez * s * 5.8, HUE.amber, { kind: 'lamp', cone: false, radius: 11, ground: f.y + 0.02 });
      }
      f.B(-3.8, 4.75, 0.7, 3.8, 5, 2.3, S.grate, metal);
      f.B(-3.8, 5, 2.1, 3.8, 6, 2.3, S.panel);
      f.cyl(M.orange, 0, 3.7, 1.5, 1.2, 7.6, 'x'); f.cyl(M.metal, 0, 2.6, 0.9, 0.5, 7.6, 'x');
      f.R(-0.8, -7.4, 0.8, 0.7, 0, 5, 1);
      for (const [vx, vz] of [[-2.5, -4.5], [3, -5.5]]) {
        f.V(vx - 0.6, 0, vz - 0.6, vx + 0.6, 0.06, vz + 0.6, S.grate);
        const [px, pz] = f.P(vx, vz); world.vents.push({ x: px, y: f.y + 0.2, z: pz });
      }
      f.prop('cy_pipes', 5.5, -5.6, 0, 0);
      f.sign(0, 5.5, 2.32, 0.9, 0.9, 1, SIGN.bolt);
      f.pod(2.6, 1.5, 5);
      world.walks.torres ||= f.walk([[0, 0, -7.2], [0, 5, 1.5], [2.6, 5, 1.5]]);
      return H;
    },
    // Puente de tuberías con pasarela de rejilla encima y una escalera en cada punta. Solar (len / 2) × 3,4.
    tuberias(f, { len = 24 } = {}) {
      const a = len / 2;
      for (let x = -a + 0.3; x <= a - 0.2; x += (len - 0.6) / Math.round(len / 6)) {
        for (const z of [-2.7, 2.7]) f.B(x - 0.2, 0, z - 0.2, x + 0.2, 4.8, z + 0.2, M.rust, post);
        f.V(x - 0.15, 2.9, -2.7, x + 0.15, 3.1, 2.7, M.rust); f.V(x - 0.15, 4.5, -2.7, x + 0.15, 4.75, 2.7, M.rust);
        f.D(x - 0.12, 4.2, -2.95, x + 0.12, 4.36, -2.85, M.amber);
      }
      f.cyl(M.orange, 0, 3.65, -1.7, 1.0, len, 'x'); f.cyl(M.metal, 0, 3.45, 1.9, 0.6, len, 'x'); f.cyl(M.teal, 0, 3.4, -0.6, 0.5, len, 'x');
      const n = Math.round(len / 8);
      for (let i = 0; i < n; i++) {
        f.B(-a + len * i / n, 4.75, -0.8, -a + len * (i + 1) / n, 5, 0.8, S.grate, metal);
        f.B(-a + len * i / n, 5, -0.8, -a + len * (i + 1) / n, 5.9, -0.66, S.panel);
      }
      f.R(-a, 0.8, -a + 7.6, 2.3, 0, 5, 0); f.B(-a + 7.6, 4.75, 0.8, -a + 9.2, 5, 2.3, S.grate, metal);
      f.R(a - 7.6, 0.8, a, 2.3, 0, 5, 2); f.B(a - 9.2, 4.75, 0.8, a - 7.6, 5, 2.3, S.grate, metal);
      f.L(0, 2.6, 0, 'amber', { kind: 'lamp', cone: false, radius: 12, ground: f.y + 0.02 });
      for (const s of [-1, 1]) f.L(s * (a - 2), 4.3, -2.9, 'amber', { kind: 'window', radius: 5 });
      f.D(-0.3, 3.0, -1.9, 0.3, 3.2, -1.5, M.cyan);
      const [vx, vz] = f.P(0, -1.7); world.vents.push({ x: vx, y: f.y + 3, z: vz });
      // La cápsula, en un balcón propio: en mitad de la pasarela (1,6 m) la cerraba entera.
      f.B(-1.7, 4.75, 0.8, 1.7, 5, 2.5, S.grate, metal); f.B(-1.7, 5, 2.36, 1.7, 5.9, 2.5, S.panel);
      f.pod(0, 1.6, 5);
      world.walks.tuberias ||= f.walk([[-a + 0.4, 0.2, 1.55], [-a + 8.4, 5, 1.55], [-a + 8.4, 5, 0], [0, 5, 0]]);
      world.walks.tuberiasCruce ||= f.walk([[-a + 8.4, 5, 0], [a - 8.4, 5, 0], [a - 8.4, 5, 1.55], [a - 0.4, 0.2, 1.55]]);
      return 6;
    },
    // Aparcamiento de dos plantas, abierto por los cuatro lados, con rampas
    // ligeras en pozos opuestos. Solar 11,3 × 7,3.
    aparcamiento(f) {
      f.B(-11, 2.65, -7, 11, 3, 3, S.plinth); f.B(4.5, 2.65, 3, 11, 3, 7, S.plinth); f.B(-11, 2.65, 3, -4.5, 3, 7, S.plinth);
      f.B(-11, 5.65, -3, 11, 6, 7, S.plinth); f.B(-11, 5.65, -7, -4.5, 6, -3, S.plinth); f.B(4.5, 5.65, -7, 11, 6, -3, S.plinth);
      f.R(-4.5, 3, 4.5, 7, 0, 3, 0, S.plinth); f.R(-4.5, -7, 4.5, -3, 3, 3, 2, S.plinth);
      for (const [cx, cz] of [[-10.5, -6.7], [10.5, -6.7], [-10.5, 6.7], [10.5, 6.7], [-10.5, 0], [-3.5, 0], [3.5, 0], [10.5, 0]]) f.B(cx - 0.3, 0, cz - 0.3, cx + 0.3, 5.65, cz + 0.3, M.dark, solid);
      for (const [lvl, list] of [[3, [[-11, -7, 11, -6.75], [-11, 6.75, -4.5, 7], [4.5, 6.75, 11, 7], [-11, -6.75, -10.75, 6.75], [10.75, -6.75, 11, 6.75]]],
        [6, [[-11, 6.75, 11, 7], [-11, -7, -4.5, -6.75], [4.5, -7, 11, -6.75], [-11, -6.75, -10.75, 6.75], [10.75, -6.75, 11, 6.75]]]]) {
        for (const [x0, z0, x1, z1] of list) f.B(x0, lvl, z0, x1, lvl + 0.9, z1, S.panel);
      }
      for (const lvl of [0, 3]) {
        for (const x of [-7.5, 7.5]) {
          f.D(x - 1.6, lvl + 2.52, -0.12, x + 1.6, lvl + 2.6, 0.12, M.white);
          f.L(x, lvl + 2.3, 0, 'white', { kind: 'lamp', cone: false, radius: 10, ground: f.y + lvl + 0.02, flicker: lvl ? 0 : 0.5 });
        }
        for (let x = -9; x <= 9; x += 3) f.D(x - 0.05, lvl + 0.01, -6.4, x + 0.05, lvl + 0.04, -3.6, M.yellow);
      }
      f.sign(-11.03, 4.4, 5, 1.6, 1.6, 2, SIGN.arrows, true); f.sign(11.03, 4.4, -5, 1.6, 1.6, 0, SIGN.arrows, true);
      f.D(-11.05, 5.7, -7, -10.98, 5.9, 7, M.amber); f.D(10.98, 5.7, -7, 11.05, 5.9, 7, M.amber);
      f.prop('cy_hovercar', 7.6, -5, 0, 0); f.prop('cy_hovercar', -7.6, 0.8, 3, 0); f.prop('cy_crates', -9.6, 5.4, 6, 0);
      f.L(0, 7.2, 2, 'cyan', { kind: 'beacon', radius: 10, halo: 0.9 });
      f.pod(8, 4, 6, true);
      f.door(-12.4, 0); f.door(12.4, 0); f.door(0, 8.4); f.door(0, -8.4);
      world.walks.aparcamiento ||= f.walk([[-5.6, 0, 5], [5.6, 3, 5], [5.6, 3, -5], [-5.6, 6, -5], [-5.6, 6, 2]]);
      return 6.9;
    },
    // Subestación: tres transformadores, pórtico con aisladores y arcos. Solar 7 × 6.
    subestacion(f) {
      for (const x of [-4.2, 0, 4.2]) f.prop('cy_transformer', x, -1.6, 0, 1, 0.8);
      for (const s of [-1, 1]) {
        f.B(s * 6 - 0.2, 0, 2.8, s * 6 + 0.2, 6, 3.2, M.metal, post);
        f.D(s * 3 - 0.15, 5.2, 2.85, s * 3 + 0.15, 5.7, 3.15, M.cyan);
        const [ax, az] = f.P(s * 3, 3); world.arcs.push({ x: ax, y: f.y + 5.4, z: az });
        f.L(s * 3, 5.4, 3, 'cyan', { kind: 'neon', radius: 9, halo: 1.3, flicker: 0.8, ground: f.y + 0.02 });
      }
      f.V(-6.2, 5.7, 2.8, 6.2, 6.0, 3.2, M.metal);
      f.B(-7, 0, -6, -1.8, 1.1, -5.6, S.plinth); f.B(1.8, 0, -6, 7, 1.1, -5.6, S.plinth);
      f.B(-7, 0, 5.6, -1.8, 1.1, 6, S.plinth); f.B(1.8, 0, 5.6, 7, 1.1, 6, S.plinth);
      f.D(-6.9, 1.1, -5.9, -1.9, 1.16, -5.7, M.amber); f.D(1.9, 1.1, -5.9, 6.9, 1.16, -5.7, M.amber);
      f.sign(0, 4.6, 3.22, 1.5, 1.5, 1, SIGN.bolt, true, f.y + 0.02);
      f.L(0, 2.4, -3.2, 'amber', { kind: 'lamp', cone: false, radius: 10, ground: f.y + 0.02 });
      f.pod(0, 1.4);
      return 6;
    },
    // Bloque con tienda en el bajo (dos puertas enfrentadas), escalera exterior
    // por la trasera y azotea con antepecho. Solar 8,5 × 7.
    bloque(f, { storeys = 3, hue = 'magenta', icon = SIGN.bowl } = {}) {
      const H = storeys * 3, glow = glowOf(hue);
      for (const s of [-1, 1]) {
        const z0 = s > 0 ? 4.6 : -5, z1 = s > 0 ? 5 : -4.6;
        f.B(-6.5, 0, z0, -1.7, 2.7, z1, S.panel); f.B(1.7, 0, z0, 6.5, 2.7, z1, S.panel);
        f.B(s * 6.3 - 0.2, 0, -4.6, s * 6.3 + 0.2, 2.7, 4.6, S.panel);
      }
      f.B(-6.5, 2.7, -5, 6.5, 3, 5, S.plinth);
      f.B(-6.5, 3, -5, 6.5, H, 5, S.flats);
      f.B(-4.6, 0, -1.2, -1.4, 1.05, -0.4, S.panel); f.D(-4.6, 1.05, -1.2, -1.4, 1.1, -0.4, glow);
      f.R(-6.5, -6.8, 6.5, -5, 0, H, 0); f.B(6.5, H - 0.25, -6.8, 8.3, H, -3, S.grate, metal);
      f.V(8.05, 0, -3.25, 8.3, H - 0.25, -3, M.metal); f.V(8.05, 0, -6.8, 8.3, H - 0.25, -6.55, M.metal);
      f.B(-6.5, H, 4.7, 6.5, H + 0.9, 5, S.panel); f.B(-6.5, H, -4.7, -6.2, H + 0.9, 4.7, S.panel);
      f.B(-6.5, H, -5, 6.5, H + 0.9, -4.7, S.panel); f.B(6.2, H, -3, 6.5, H + 0.9, 4.7, S.panel);
      // Marquesina (resguarda de la lluvia), escaparates y rótulos.
      f.B(-3, 2.75, 5, 3, 2.95, 6.6, S.panel, metal);
      f.D(-3, 2.62, 6.5, 3, 2.75, 6.62, glow);
      for (const s of [-1, 1]) f.V(s * 4.1 - 1.9, 0.5, 5.0, s * 4.1 + 1.9, 2.4, 5.04, S.glass);
      f.sign(0, 4.4, 5.03, 2.3, 2.3, 1, icon, true, f.y + 0.02);
      f.prop('cy_sign_tall', 5.6, 6.0, 3.2, 0, 1, hue);
      f.prop('cy_vending', -4.6, 5.85, 0, 0);
      f.L(0, 2.4, 0, 'amber', { kind: 'lamp', cone: false, radius: 9, ground: f.y + 0.02 });
      f.L(0, 2.4, 6.3, hue, { kind: 'neon', radius: 10, halo: 1.4, ground: f.y + 0.02 });
      for (const x of [-4, 4]) f.L(x, H * 0.7, 5.3, 'amber', { kind: 'window', radius: 6, halo: 1.1 });
      f.prop('cy_tank', -3.6, 1.6, H, 0, 0.6); f.prop('cy_ac', 2.2, 2.6, H, 0); f.prop('cy_ac', 3.2, -2.8, H, 1);
      f.prop('cy_sign_wide', 3, 4.85, H + 0.9, 0, 1, hue);
      f.L(3, H + 2.2, 5.3, hue, { kind: 'neon', radius: 12, halo: 2.0, pool: false });
      f.pod(0.6, -1.6, H);
      f.door(0, 7.6); f.door(0, -7.8);
      world.walks.bloque ||= f.walk([[-6.2, 0.1, -5.9], [6.3, H, -5.9], [7.4, H, -5.9], [7.4, H, -3.8], [4.5, H, -3.8]]);
      return H + 0.9;
    },
    // Arco de control sobre una vía: dos torres y un dintel con rótulos. La
    // calzada queda libre 11 m. `booth`: garita y barrera a un lado. Solar 8,8 × 1,6 (11,5 × 5,2 con garita).
    arco(f, { booth = false } = {}) {
      const g = Math.min(f.G(-7, 0), f.G(7, 0), 0) - 0.8;
      f.B(-8.5, g, -1.5, -5.5, 7, 1.5, S.panel, solid); f.B(5.5, g, -1.5, 8.5, 7, 1.5, S.panel, solid);
      f.B(-5.5, 5.6, -1, 5.5, 6.8, 1, M.metal);
      for (const s of [-1, 1]) {
        for (const x of [-4, -2, 0, 2, 4]) f.sign(x, 6.2, s * 1.03, 1.0, 1.0, s > 0 ? 1 : 3, x === 0 ? SIGN.target : s * x > 0 ? SIGN.arrows : SIGN.up);
        f.D(-8.52, 0.4, s * 1.52 - 0.04, -5.48, 0.5, s * 1.52 + 0.04, M.amber); f.D(5.48, 0.4, s * 1.52 - 0.04, 8.52, 0.5, s * 1.52 + 0.04, M.amber);
        f.D(-5.3, 5.46, s * 0.9 - 0.06, -0.4, 5.58, s * 0.9 + 0.06, M.hot); f.D(0.4, 5.46, s * 0.9 - 0.06, 5.3, 5.58, s * 0.9 + 0.06, S.green);
        f.L(0, 6.2, s * 1.5, 'cyan', { kind: 'neon', radius: 13, halo: 2.4, pool: !booth });
      }
      f.L(-2.8, 5.3, 0, 'hot', { kind: 'lamp', cone: false, radius: 9, intensity: 0.8, pool: false });
      f.L(2.8, 5.3, 0, 'green', { kind: 'lamp', cone: false, radius: 9, intensity: 0.8, pool: false });
      for (const s of [-1, 1]) { f.D(s * 7 - 0.3, 7, -0.3, s * 7 + 0.3, 7.5, 0.3, M.hot); f.L(s * 7, 7.4, 0, 'hot', { kind: 'beacon', radius: 10, halo: 0.9 }); }
      if (booth) { f.prop('cy_booth', 10.3, 2.6, f.G(10.3, 2.6), 0); f.prop('cy_barrier', -10, 3.2, f.G(-10, 3.2), 1); }
      f.door(0, 3); f.door(0, -3);
      return 7.5;
    },
    // Muelle: tablado sobre pilotes en la playa con dos casetas, farolillos y
    // una escalera hacia el lado que más cae. Sin zócalo. Solar 8 × 5.
    muelle(f) {
      f.B(-8, -0.1, -5, 8, 0.3, 5, M.timber, { surface: 'wood' });
      for (const x of [-7.6, -2.6, 2.6, 7.6]) for (const z of [-4.6, 4.6]) f.V(x - 0.18, Math.min(f.G(x, z), 0) - 1.2, z - 0.18, x + 0.18, 1.3, z + 0.18, M.timber);
      const up = { y: f.y + 0.3 }, deck = frame(f.x, f.z, up.y, f.q);
      hut(deck, -7.5, -4.5, -2.5, -0.5, 2.5, S.boxes[1], M.orange, 'x');
      hut(deck, 2.5, 0.5, 7.5, 4.5, 2.5, S.boxes[0], M.teal, 'x');
      f.doors.push(...deck.doors.filter((_, i) => i === 1 || i === 2)); // las dos que dan al tablado
      lanterns(deck, -2.5, -2.5, 2.5, 2.5, 2.9, true);
      deck.prop('cy_crates', -1, 3.6, 0, 0); deck.prop('cy_stall', 0.6, -3.7, 0, 0);
      deck.B(-7.7, 0, 4.4, -7.4, 4.2, 4.7, M.timber, post); deck.D(-7.85, 4.2, 4.25, -7.25, 4.5, 4.85, M.amber);
      deck.L(-7.55, 4.4, 4.55, 'amber', { kind: 'lamp', cone: false, radius: 12, ground: up.y + 0.02 });
      deck.sign(-2.48, 1.6, -2.5, 1.2, 1.2, 0, SIGN.wave, true, up.y + 0.02); deck.sign(2.48, 1.6, 2.5, 1.2, 1.2, 2, SIGN.palm, true, up.y + 0.02);
      deck.pod(0, 0);
      // Escalera hacia el lado más bajo, si la caída no se puede andar.
      let side = null, drop = 0.8;
      for (const [lx, lz, dir] of [[12, 0, 2], [-12, 0, 0], [0, 9, 3], [0, -9, 1]]) { const d = 0.3 - f.G(lx, lz); if (d > drop) { drop = d; side = [lx, lz, dir]; } }
      if (side) {
        const [lx, lz, dir] = side, run = Math.min(6.5, Math.max(3, drop / 0.62)), foot = 0.3 - drop - 0.1;
        if (lx > 0) f.R(8, -1, 8 + run, 1, foot, 0.3 - foot, dir, M.timber);
        else if (lx < 0) f.R(-8 - run, -1, -8, 1, foot, 0.3 - foot, dir, M.timber);
        else if (lz > 0) f.R(-1, 5, 1, 5 + run, foot, 0.3 - foot, dir, M.timber);
        else f.R(-1, -5 - run, 1, -5, foot, 0.3 - foot, dir, M.timber);
      }
      return 4.5;
    },
    // Puesto de cumbre: búnker con dos puertas, azotea con radomo y baliza. Solar 6 × 5,4.
    cumbre(f) {
      hut(f, -5, -3, 2, 3.5, 3, S.panel, M.teal, 'x');
      f.W(-5, -5, 0, -3.3, 0, 3.25, 0, M.dark); f.B(0, 3, -5, 2, 3.25, -3.3, S.grate, metal);
      f.B(-5.3, 3.25, 3.5, 2.3, 4.15, 3.8, S.panel); f.B(-5.3, 3.25, -3.3, -5, 4.15, 3.5, S.panel);
      f.prop('cy_radome', -2.6, 1, 3.25, 0, 0.5);
      f.B(0.9, 3.25, 1.9, 1.2, 9, 2.2, M.metal, post); f.D(0.8, 9, 1.8, 1.3, 9.4, 2.3, M.ice);
      f.L(1.05, 9.2, 2.05, 'ice', { kind: 'beacon', radius: 18, halo: 1.6, intensity: 1.2 });
      f.L(-1.5, 2.4, 0.2, 'amber', { kind: 'lamp', cone: false, radius: 8, ground: f.y + 0.02 });
      f.L(2.6, 2.5, 0.2, 'ice', { kind: 'neon', radius: 8, halo: 1.0, pool: false });
      f.sign(2.02, 2.0, -2.1, 1.1, 1.1, 0, SIGN.peak);
      f.prop('cy_crates', -3.6, -1.4, 0, 0);
      f.pod(0.6, 0.6, 3.25);
      return 9.4;
    },
    // Chatarrero de las dunas: dos contenedores en L, toldo sobre postes,
    // mostrador y un deslizador desguazado. Solar 7 × 5,5.
    chatarrero(f) {
      f.B(-6.5, 0, -5, 0.5, 2.7, -2, S.boxes[1], metal);
      f.B(3.5, 0, -5, 6.5, 2.7, 2, S.boxes[2], metal);
      world.walks.chatarrero ||= f.walk([[2, 0, -5.2], [2, 0, 0], [1, 0, 5.2]]);
      f.B(-6.5, 2.9, -2, 3.5, 3.05, 3.6, M.orange, metal);
      for (const [x, z] of [[-6.3, 3.4], [-1.5, 3.4], [3.3, 3.4]]) f.B(x - 0.12, 0, z - 0.12, x + 0.12, 2.9, z + 0.12, M.metal, post);
      f.B(-4.4, 0, 0.6, -1.2, 1.0, 1.3, S.panel);
      f.sign(-3, 1.8, -1.97, 1.6, 1.6, 1, SIGN.wrench, true, f.y + 0.02); f.sign(3.47, 1.8, -1.4, 1.5, 1.5, 2, SIGN.gear, true, f.y + 0.02);
      lanterns(f, -6.3, 3.5, 3.3, 3.5, 2.85, true);
      f.L(-1.5, 2.5, 0.8, 'amber', { kind: 'lamp', cone: false, radius: 9, ground: f.y + 0.02 });
      f.prop('cy_hovercar', -2.7, 4.4, 0, 0, 1, 'amber'); f.prop('cy_crates', 5, 3.2, 0, 0); f.prop('cy_dumpster', -6.1, 4.7, 0, 0);
      f.D(-6.45, 2.7, -4.95, 0.45, 2.78, -4.85, M.amber);
      f.pod(1.6, 0.6);
      f.door(2, -5.2); f.door(1, 5.2);
      return 3.1;
    },
    // Apeadero del monorraíl: andén a 4 m con dos escaleras, marquesina y la
    // rampa que sube a la viga. Solar 6,5 × 5,3.
    estacion(f, { beam = 14, run = 16 } = {}) {
      for (const [x, z] of [[-5.4, -2.4], [5.4, -2.4], [-5.4, 2.4], [5.4, 2.4]]) f.B(x - 0.3, 0, z - 0.3, x + 0.3, 3.7, z + 0.3, S.plinth, solid);
      f.B(-6, 3.7, -3, 6, 4, 3, S.plinth);
      f.W(-6, 3, 0, 5, 0, 4, 0); f.B(0, 3.7, 3, 2.2, 4, 5, S.plinth);
      f.W(0, -5, 6, -3, 0, 4, 2); f.B(-2.2, 3.7, -5, 0, 4, -3, S.plinth);
      for (const [x, z] of [[-5.7, -2.8], [5.7, -2.8], [-5.7, 2.8], [5.7, 2.8]]) f.B(x - 0.12, 4, z - 0.12, x + 0.12, 7.2, z + 0.12, M.metal, post);
      f.B(-6.5, 7.2, -3.5, 6.5, 7.45, 3.5, M.teal, metal);
      f.D(-6.5, 7.1, 3.42, 6.5, 7.2, 3.52, M.magenta); f.D(-6.5, 7.1, -3.52, 6.5, 7.2, -3.42, M.magenta);
      f.R(-6 - run, -1.1, -6, 1.1, 4, beam - 4, 2);
      for (const [x, cell] of [[-3, SIGN.wave], [-1.5, SIGN.palm], [1.5, SIGN.arrows], [3, SIGN.ring]]) f.sign(x, 6.55, 3.53, 1.0, 1.0, 1, cell);
      f.B(-3.4, 4, -2.7, -0.8, 4.5, -2.2, S.panel); f.B(3.2, 4, 2.2, 5.3, 4.5, 2.7, S.panel);
      f.prop('cy_vending', 4.6, -1.9, 4, 1);
      for (const x of [-3, 3]) f.L(x, 6.8, 0, 'white', { kind: 'lamp', cone: false, radius: 10, ground: f.y + 4.02 });
      f.L(0, 6.6, 3.9, 'magenta', { kind: 'neon', radius: 11, halo: 1.8, ground: f.y + 0.02 });
      f.L(0, 3.2, 0, 'amber', { kind: 'lamp', cone: false, radius: 9, ground: f.y + 0.02, flicker: 0.5 });
      f.pod(2.6, 0.6, 4, true);
      f.door(-3, 6); f.door(3, -6);
      world.walks.estacion = f.walk([[-5.6, 0.1, 4], [1, 4, 4], [1, 4, 0], [-5, 4, 0], [-6 - run - 1.5, beam, 0]]);
      return 7.45;
    },
  };
  // Tamaño del solar de cada arquetipo: [semiancho, semifondo].
  const SIZE = {
    megatorre: [10, 7], tuberias: [12, 3.4], pasarela: [20, 2.2], mercado: [12.4, 5.4], arco: [8.8, 1.6], aguja: [5.5, 5.5], colmena: [4, 5.5], pilon: [3.2, 2.2], antenas: [7.5, 7], torres: [14.5, 8.5],
    aparcamiento: [11.3, 7.3], subestacion: [7, 6], bloque: [8.5, 7], cumbre: [6, 5.4], chatarrero: [7, 5.5], muelle: [8, 5], estacion: [6.5, 5.3],
  };
  const put = (kind, x, z, q, options, rules) => place(kind, x, z, SIZE[kind][0], SIZE[kind][1], q, (f) => BUILD[kind](f, options), rules);

  // --- 1. El distrito central se convierte en una pequeña ciudad de neón -------
  const city = { routes: 0, margin: 0, apron: 0.5, tol: 0.8 };
  const TOWER_MATS = [M.tower, M.towerMetal, M.tower, M.towerMetal];
  [[38, -41, 48, 'cyan', SIGN.target], [-38, -41, 60, 'magenta', SIGN.gem], [38, 41, 42, 'amber', SIGN.eye], [-38, 41, 54, 'violet', SIGN.ring]]
    .forEach(([x, z, h, hue, icon], i) => put('megatorre', x, z, 0, { h, hue, icon, material: TOWER_MATS[i], ad: i }, city));
  // Arcos sobre la vía este-oeste; la norte-sur queda libre: por ahí salen tres accesos en diagonal.
  for (const [x, z, q] of [[45, 0, 1], [-45, 0, 1]]) place('arco', x, z, 8.8, 1.6, q, (f) => BUILD.arco(f), { ...city, road: true, plinth: null });
  place('mercado', -18.4, -40, 9, 3.4, 0, (f) => BUILD.mercado(f, { n: 4, double: false }), city);
  place('mercado', 18.4, 40, 9, 3.4, 2, (f) => BUILD.mercado(f, { n: 4, double: false }), city);
  put('pilon', -11.5, -14, 1, { h: 18, holo: true, icon: 1 }, city);
  put('pilon', 12, 17, 1, { h: 16, hue: 'cyan', icon: SIGN.cat }, city);
  put('pilon', 22, -9, 1, { h: 15, hue: 'amber', icon: SIGN.bowl }, city);
  put('pilon', -22, 9, 1, { h: 19, holo: true, icon: 2 }, city);
  put('colmena', -42, 17.5, 0, { levels: 3, v: 1 }, city);
  put('aguja', 41.6, -15.6, 0, { h: 24, ring: 4.4, hue: 'magenta' }, city);
  put('colmena', 42, 24.5, 2, { levels: 2, v: 0 }, city);
  put('pilon', -42, -26.5, 0, { h: 17, hue: 'violet', icon: SIGN.heart }, city);
  // Mobiliario de calle junto a los puestos originales.
  const dress = frame(0, 0, 4, 0);
  for (const [name, x, z, turn] of [['cy_kiosk', 14.6, 9.5, 0], ['cy_vending', -14.6, 8.5, 1], ['cy_dumpster', 20.5, -19, 0], ['cy_crates', -20.5, 20, 0],
    ['cy_vending', 20.5, 18.4, 1], ['cy_kiosk', -9, -24, 0], ['cy_dumpster', -20.5, -19.4, 1], ['cy_crates', 9, 24, 0], ['cy_holo', 15.2, -9.5, 0], ['cy_holo', -9.5, 15.6, 0],
    ['cy_screen', -11, 28, 1], ['cy_screen', -13, -31, 1], ['cy_stall', 9.5, 31, 1], ['cy_cart', -26, 15.6, 1]]) {
    const [, hx, hz] = CY[name], r = Math.max(hx, hz);
    if (!free(x - r - 0.4, z - r - 0.4, x + r + 0.4, z + r + 0.4) || onRoad(x - r, z - r, x + r, z + r) || onLane(x - r, z - r, x + r, z + r)) continue;
    dress.prop(name, x, z, 0, turn);
    mark(x - 1.4, z - 1.4, x + 1.4, z + 1.4);
    if (name === 'cy_holo') light(x, 7, z, HUE.magenta, { kind: 'neon', radius: 9, halo: 1.6, ground: 4.02 });
    if (name === 'cy_screen') light(x, 9.5, z, HUE.cyan, { kind: 'neon', radius: 16, halo: 3.0, ground: 4.02, flicker: 0.4 });
  }

  // --- 2. Cuatro barrios temáticos sobre las explanadas nuevas -----------------
  const pad = (name) => DISTRICT_PADS.find((p) => p.name === name);
  const town = { routes: 0, margin: 0.5, apron: 0.5, tol: 2.6 };
  const district = (name, title, color, list) => {
    const p = pad(name);
    k.landmark(title, p.x, p.z, color);
    for (const [kind, dx, dz, q, options, size] of list) {
      if (size) place(kind, p.x + dx, p.z + dz, size[0], size[1], q, (f) => BUILD[kind](f, options), { ...town, ...(kind === 'pasarela' ? { plinth: null, tol: 3 } : null) });
      else put(kind, p.x + dx, p.z + dz, q, options, town);
    }
    // Cuatro farolas en la plaza y sus accesos.
    [[-1, 0], [1, 0], [0, -1], [0, 1]].forEach(([sx, sz], i) => {
      const x = p.x + sx * (p.radius + 3), z = p.z + sz * (p.radius + 3);
      if (free(x - 0.6, z - 0.6, x + 0.6, z + 0.6)) streetLamp(x, z, HUES[i % 3], -sx, -sz);
    });
  };
  district('norte', 'NODO NORTE', '#8fd8ff', [
    ['megatorre', -11, -10, 0, { h: 54, hue: 'cyan', icon: SIGN.robot, material: M.towerMetal, ad: 2 }],
    ['megatorre', 12, 9.5, 0, { h: 42, hue: 'violet', icon: SIGN.eye, material: M.tower, ad: 3 }],
    ['antenas', 11, -12.5, 0],
    ['bloque', -12, 12.5, 0, { storeys: 3, hue: 'cyan', icon: SIGN.cat }],
    ['aguja', -28.5, 5, 0, { h: 22, ring: 4, hue: 'ice' }],
    ['pilon', 26, -3, 1, { h: 20, holo: true, icon: 3 }],
  ]);
  district('sur', 'ZOCO NEÓN', '#ff7ac8', [
    ['mercado', 0, 0, 0, { n: 4, double: true }, [12.4, 5.4]],
    ['bloque', -9, -14.5, 2, { storeys: 3, hue: 'magenta', icon: SIGN.bowl }],
    ['bloque', 10, 14.5, 0, { storeys: 2, hue: 'amber', icon: SIGN.heart }],
    ['colmena', 11.5, -13, 1, { levels: 3, v: 0 }],
    ['colmena', -13, 13, 3, { levels: 2, v: 2 }],
    ['pilon', 20.5, 0, 1, { h: 17, holo: true, icon: 0 }],
    ['aguja', -21, 0, 0, { h: 26, ring: 4.6, hue: 'magenta' }],
  ]);
  district('refineria', 'REFINERÍA ÁMBAR', '#ffb060', [
    ['torres', 0, -9, 0],
    ['tuberias', 0, 5.6, 0, { len: 24 }, [12, 3.4]],
    ['subestacion', -9, 16.5, 0],
    ['antenas', 9.5, 17.5, 2],
    ['pilon', 20, 5, 1, { h: 18, hue: 'amber', icon: SIGN.bolt }],
  ]);
  district('oeste', 'COLMENA OESTE', '#7be8dc', [
    ['aparcamiento', 0, -9.5, 0],
    ['colmena', -11, 6, 0, { levels: 3, v: 2 }],
    ['colmena', 0, 6, 2, { levels: 2, v: 4 }],
    ['colmena', 11, 6, 0, { levels: 3, v: 0 }],
    ['pasarela', 0, 16.5, 0, { len: 14, hue: 'cyan' }, [17, 2.2]],
    ['pilon', 18, -3.5, 1, { h: 16, hue: 'magenta', icon: SIGN.gear }],
  ]);

  // --- 3. Obras lineales: monorraíl, pasarela y arcos sobre los accesos --------
  {
    // Una viga recta de oeste a este por el borde sur de la ciudad: el extremo
    // oeste se desplomó y es la rampa de subida; el este acaba sobre el apeadero.
    const zl = 53, xs = 70, xw = -58;
    let top = -Infinity;
    for (let x = xw; x <= xs; x += 6) top = Math.max(top, heightAt(x, zl));
    top = Math.round(top + 11);
    const line = world.monorail = { z: zl, top, pylons: 0, west: xw, east: xs - 6, ramp: false };
    const station = place('estacion', xs, zl, 6.5, 5.3, 0, (f) => {
      const beam = top - f.y, run = Math.ceil((beam - 4) / 0.62);
      line.east = xs - 6 - run;
      return BUILD.estacion(f, { beam, run });
    }, { tol: 3, routes: 0 });
    if (station) k.landmark('APEADERO SUR', xs, zl, '#ff9ad6');
    for (let x = xw; x < line.east - 0.01; x += 24) {
      const x1 = Math.min(line.east, x + 24);
      block(x, top - 1.6, zl - 1.1, x1, top, zl + 1.1, S.panel, false);
      world.addBox(x, top - 1.6, zl - 1.1, x1, top, zl + 1.1, metal);
      for (const s of [-1, 1]) inst(BOX, M.cyan, (x + x1) / 2, top - 0.8, zl + s * 1.13, x1 - x - 0.6, 0.12, 0.05);
    }
    // Pilas en T cada 24 m; se omite la que caería sobre un acceso o sobre algo ya construido.
    for (let x = xw + 12; x < line.east - 4; x += 24) {
      if (routeDistance(x, zl) < 8 || !free(x - 3.5, zl - 3.5, x + 3.5, zl + 3.5)) continue;
      const g = heightAt(x, zl);
      block(x - 1, g - 1, zl - 1.5, x + 1, top - 2.8, zl + 1.5, S.plinth, false);
      world.addBox(x - 1, g - 1, zl - 1.5, x + 1, top - 2.8, zl + 1.5, solid);
      block(x - 1.4, top - 2.8, zl - 3, x + 1.4, top - 1.6, zl + 3, S.plinth);
      for (const s of [-1, 1]) {
        inst(BOX, M.hot, x, top - 2.2, zl + s * 3.03, 0.5, 0.3, 0.06);
        inst(BOX, M.cyan, x + s * 1.02, g + 4, zl, 0.05, 5, 0.12);
      }
      light(x, top - 2.2, zl + 3.3, HUE.hot, { kind: 'beacon', radius: 10, halo: 0.9 });
      light(x + 1.4, g + 4, zl, HUE.cyan, { kind: 'neon', radius: 8, halo: 1.0 });
      line.pylons++;
    }
    // Tramo desplomado: una cuña maciza del suelo a la viga y, al pie, un vagón descarrilado.
    let foot = Infinity;
    for (let x = xw - 40; x <= xw; x += 3) foot = Math.min(foot, heightAt(x, zl));
    const rise = top - foot + 0.3, run = Math.max(20, Math.ceil(rise / 0.64));
    if (isLand(xw - run, zl, 14) && free(xw - run, zl - 2, xw, zl + 2) && routeDistance(xw - run / 2, zl) > run / 2 + 6) {
      wedge(xw - run, zl - 1.1, xw, zl + 1.1, foot - 0.3, rise, 0, S.panel);
      line.ramp = true;
      world.walks.monorrail = [{ x: xw - run - 1.5, y: heightAt(xw - run - 1.5, zl), z: zl }, { x: xw + 3, y: top, z: zl }];
      const cx = xw - run + 7, cz = zl + 4.2;
      if (free(cx - 5.5, cz - 1.5, cx + 5.5, cz + 1.5)) {
        const g = Math.min(heightAt(cx - 5, cz), heightAt(cx + 5, cz)) - 0.4, t = Math.max(heightAt(cx - 5, cz), heightAt(cx + 5, cz)) + 2.7;
        block(cx - 5.5, g, cz - 1.5, cx + 5.5, t, cz + 1.5, S.boxes[0], false);
        world.addBox(cx - 5.5, g, cz - 1.5, cx + 5.5, t, cz + 1.5, metal);
        inst(BOX, M.white, cx, t - 0.9, cz + 1.52, 9.6, 0.5, 0.05);
        inst(BOX, M.cyan, cx, t - 2.0, cz + 1.52, 10.4, 0.1, 0.05);
        light(cx, t - 0.9, cz + 1.9, HUE.white, { kind: 'lamp', cone: false, radius: 10, intensity: 0.8 });
      }
    }
    mark((line.ramp ? xw - run : xw) - 1, zl - 3.5, xs, zl + 3.5);
    world.structures.push({ kind: 'monorrail', x: (xw + line.east) / 2, z: zl, hx: (line.east - xw) / 2, hz: 1.5, y: top, height: top,
      biome: biomeAt((xw + line.east) / 2, zl), doors: [], link: true });
  }
  const over = { routes: 0, road: true, plinth: null, link: true };
  {
    const p = routePoint('harbor', Math.round(95 * S_SCALE));
    place('pasarela', p.x, p.z, 20, 2.2, 0, (f) => BUILD.pasarela(f, { len: 20, hue: 'cyan' }), { ...over, tol: 3.5 });
  }
  for (const [name, along] of [['forest', Math.round(72 * S_SCALE)], ['desert', Math.round(72 * S_SCALE)], ['harbor', Math.round(128 * S_SCALE)], ['observatory', Math.round(112 * S_SCALE)]]) {
    const p = routePoint(name, along);
    place('arco', p.x, p.z, 11.5, 5.2, Math.abs(p.dx) > Math.abs(p.dz) ? 1 : 0, (f) => BUILD.arco(f, { booth: true }), { ...over, tol: 5.5 });
  }

  // --- 4. Puestos sueltos por bioma -----------------------------------------------
  const OPTIONS = {
    aguja: () => ({ h: 22 + Math.floor(sr() * 5) * 3, ring: 4 + sr() * 1.6, hue: pick(['glow', 'magenta', 'violet', 'ice'], sr()) }),
    pilon: () => ({ h: 14 + Math.floor(sr() * 7), holo: sr() < 0.45, hue: pick(HUES, sr()), icon: Math.floor(sr() * 16) }),
    bloque: () => ({ storeys: 2 + Math.floor(sr() * 2), hue: pick(HUES, sr()), icon: Math.floor(sr() * 16) }),
    colmena: () => ({ levels: 2 + Math.floor(sr() * 2), v: Math.floor(sr() * 5) }),
    tuberias: () => ({ len: 24 }),
  };
  const RULES = { muelle: { tol: 3.2, coast: 3, plinth: null }, cumbre: { tol: 2.3 }, pilon: { tol: 1.6 }, aguja: { tol: 1.6 }, chatarrero: { tol: 1.8 }, colmena: { tol: 1.6 } };
  // Todos los puntos de una rejilla de 10 m, por bioma y barajados: el llano
  // escasea fuera de las explanadas y a ciegas casi nunca se acierta.
  const spots = {};
  for (let z = -(TERRAIN_EXTENT - 14); z <= TERRAIN_EXTENT - 14; z += 10) for (let x = -(TERRAIN_EXTENT - 14); x <= TERRAIN_EXTENT - 14; x += 10) {
    if (Math.max(Math.abs(x), Math.abs(z)) < 66 || !isLand(x, z, 6)) continue;
    if (DISTRICT_PADS.some((p) => Math.hypot(x - p.x, z - p.z) < p.radius + 30)) continue;
    (spots[biomeAt(x, z)] ||= []).push([x, z]);
  }
  for (const list of Object.values(spots)) for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(sr() * (i + 1)), t = list[i]; list[i] = list[j]; list[j] = t; }
  const placed = [];
  for (const [biome, list] of Object.entries(SCATTER)) {
    const candidates = spots[biome] || [];
    for (const [kind, count] of list) {
      for (let n = 0; n < count; n++) {
        const options = OPTIONS[kind]?.(), q0 = Math.floor(sr() * 4), from = Math.floor(sr() * candidates.length);
        for (let i = 0; i < candidates.length; i++) {
          const [cx, cz] = candidates[(from + i) % candidates.length], x = cx + (sr() - 0.5) * 4, z = cz + (sr() - 0.5) * 4;
          // Repartidas: ninguna a menos de 34 m de otra suelta.
          if (placed.some((p) => Math.hypot(p.x - x, p.z - z) < 34)) continue;
          const s = put(kind, x, z, q0, options, RULES[kind]) || put(kind, x, z, (q0 + 1) % 4, options, RULES[kind]);
          if (s) { placed.push(s); break; }
        }
      }
    }
  }

  // --- 5. Farolas a lo largo de los cinco accesos, alternando acera y color -------
  for (const target of LANDMARK_PADS) {
    const r = routePoint(target.name, 0);
    for (let along = r.start + 12, i = 0; along < r.length - target.radius - 6; along += 20, i++) {
      const side = i % 2 ? 1 : -1, x = r.dx * along - r.dz * side * 6.5, z = r.dz * along + r.dx * side * 6.5;
      if (!isLand(x, z, 8) || !free(x - 0.8, z - 0.8, x + 0.8, z + 0.8)) continue;
      const ax = r.dz * side, az = -r.dx * side; // hacia el eje
      if (Math.abs(ax) > Math.abs(az)) streetLamp(x, z, HUES[i % 3], Math.sign(ax), 0);
      else streetLamp(x, z, HUES[i % 3], 0, Math.sign(az));
      mark(x - 0.8, z - 0.8, x + 0.8, z + 0.8);
    }
  }
  return { flush };
}
