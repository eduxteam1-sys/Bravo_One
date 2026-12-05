// Constantes y utilidades compartidas.
export const G = 4;        // lado de una celda de construcción (m)
export const H = 3;        // altura de un nivel de construcción (m)
export const ARENA = 420;  // isla de 840 × 840 m; el distrito central conserva sus 96 × 96 m
export const PLAYERS = 100; // participantes por partida: el jugador y 99 rivales

// Recursos de GPU que sobreviven a la partida (modelos, texturas y formas en
// caché): `Game.dispose()` no los libera, así la siguiente no los vuelve a subir.
const SHARED = new WeakSet();
export const keep = (resource) => { if (resource) SHARED.add(resource); return resource; };
export const isShared = (resource) => SHARED.has(resource);

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Generador pseudoaleatorio con semilla (mulberry32).
export function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Direcciones de subida de una rampa: 0:+x 1:+z 2:-x 3:-z
export const DIRS = [
  { x: 1, z: 0 },
  { x: 0, z: 1 },
  { x: -1, z: 0 },
  { x: 0, z: -1 },
];
