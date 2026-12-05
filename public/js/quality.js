// Niveles de calidad gráfica: Baja, Equilibrio y Alta.
// Se eligen en el menú o ajustes y se aplican al empezar la partida.
export const QUALITY = {
  baja: {
    id: 'baja', label: 'Baja', pixelRatio: 1, msaa: 0, bloom: 0.5, finish: false, lens: false, aberration: 0,
    shadow: 0, extent: 28, shadowEvery: 1, rain: 0.25, splashes: false, sheets: false, lights: 0, cones: false, ripples: false, fx: 0.45,
    reach: 0.5, reachLarge: 0.65, texture: 512,
  },
  equilibrio: {
    id: 'equilibrio', label: 'Equilibrio', pixelRatio: 1.25, msaa: 0, bloom: 0.5, finish: true, lens: false, aberration: 0,
    shadow: 1024, extent: 34, shadowEvery: 2, rain: 0.55, splashes: true, sheets: true, lights: 3, cones: true, ripples: true, fx: 0.75,
    reach: 0.75, reachLarge: 0.85, texture: 1024,
  },
  alta: {
    id: 'alta', label: 'Alta', pixelRatio: 1.5, msaa: 4, bloom: 1, finish: true, lens: true, aberration: 1,
    shadow: 2048, extent: 42, shadowEvery: 1, rain: 0.85, splashes: true, sheets: true, lights: 6, cones: true, ripples: true, fx: 1,
    reach: 1, reachLarge: 1, texture: 1024,
  },
};

export const QUALITY_ORDER = ['baja', 'equilibrio', 'alta'];
export const QUALITY_DEFAULT = 'equilibrio';

export function getQuality(id) {
  return QUALITY[id] || QUALITY[QUALITY_DEFAULT];
}

export function nextQuality(id) {
  return QUALITY_ORDER[(QUALITY_ORDER.indexOf(getQuality(id).id) + 1) % QUALITY_ORDER.length];
}

// Migra configuraciones guardadas de versiones anteriores (media -> equilibrio, ultra -> alta).
export function migrateQuality(saved) {
  if (saved && QUALITY[saved.quality]) return saved.quality;
  if (saved?.quality === 'media') return 'equilibrio';
  if (saved?.quality === 'ultra') return 'alta';
  return saved && saved.fx === false ? 'baja' : QUALITY_DEFAULT;
}
