// Mezcla guardable. Cada categoría va de 0 a 1 y el ambiente queda
// deliberadamente suave. El volumen general admite refuerzo: de 0 a 1 es el
// recorrido normal y hasta `SOUND_LIMITS.master` (300 %) amplifica la salida.
export const SOUND_DEFAULTS = Object.freeze({
  master: 0.45, music: 0.8, effects: 1, ambience: 0.18, weather: 0.45, ui: 0.7,
});

// Tope de cada canal.
export const SOUND_LIMITS = Object.freeze({ master: 3, music: 1, effects: 1, ambience: 1, weather: 1, ui: 1 });

export const SOUND_CHANNELS = Object.freeze([
  { id: 'master', label: 'Volumen general' },
  { id: 'music', label: 'Música' },
  { id: 'effects', label: 'Disparos y efectos' },
  { id: 'ambience', label: 'Ambiente, ciudad y máquinas' },
  { id: 'weather', label: 'Lluvia, viento y truenos' },
  { id: 'ui', label: 'Interfaz' },
].map((channel) => Object.freeze({ ...channel, max: SOUND_LIMITS[channel.id] })));

// Texto del valor de un deslizador (0..300): por encima de 100 es refuerzo.
export function soundLabel(percent) {
  const value = Math.round(Number.isFinite(+percent) ? +percent : 0);
  return value > 100 ? `${value} % · amplificado` : `${value} %`;
}

export function normalizeSoundSettings(value, legacy = {}) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const previous = legacy && typeof legacy === 'object' ? legacy : {};
  const result = { ...SOUND_DEFAULTS };
  if (Number.isFinite(previous.volume)) result.master = Math.max(0, Math.min(SOUND_LIMITS.master, previous.volume / 100));
  if (previous.music === false) result.music = 0;
  for (const key of Object.keys(result)) {
    if (Number.isFinite(input[key])) result[key] = Math.max(0, Math.min(SOUND_LIMITS[key], input[key]));
  }
  return result;
}
