// Ajustes del jugador: valores por defecto, validación de lo guardado y
// migración desde versiones anteriores. Lógica pura (sin DOM ni Three.js).
import { getDifficulty } from './difficulty.js';
import { migrateQuality, QUALITY_ORDER, QUALITY_DEFAULT } from './quality.js';
import { normalizeSoundSettings, SOUND_LIMITS } from './sound-settings.js';
import { CAM } from './camera-math.js';

export const PLAYER_COUNTS = Object.freeze([2, 10, 25, 50, 75, 100]);
export const normalizePlayerCount = (value) => (PLAYER_COUNTS.includes(Number(value)) ? Number(value) : 50);

export const isMobileLike = () => {
  if (typeof window === 'undefined') return false;
  return (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || (navigator.maxTouchPoints || 0) > 0;
};

export const VERSION = '1.8.6';
export const VERSION_LABEL = 'V: 1.8.6';
export const SETTINGS_KEY = 'anillo.ajustes';
export const RECORDS_KEY = 'anillo.marcas';

export const CROSS_COLORS = Object.freeze({
  blanco: '#ffffff', cian: '#22e6ff', lima: '#7dff9a', magenta: '#ff5ce1', ambar: '#ffc247',
});
export const CROSS_LABELS = Object.freeze({ blanco: 'Blanco', cian: 'Cian', lima: 'Lima', magenta: 'Magenta', ambar: 'Ámbar' });

export const HUD_ITEM_LABELS = Object.freeze({
  move: 'Joystick',
  fire: 'Disparar / Poner',
  ads: 'Mira',
  jump: 'Saltar / Trepar',
  crouch: 'Agachar / Deslizar',
  reload: 'Recargar',
  interact: 'Recoger / Abrir',
  build: 'Barra Forja',
  topActions: 'Mochila / Pausa',
  drop: 'Caída rápida / Frenar',
});

export const HUD_LAYOUT_DEFAULTS = Object.freeze({
  portrait: Object.freeze({
    move: { x: 18, y: 78, s: 0.92 },
    fire: { x: 86, y: 79, s: 0.92 },
    ads: { x: 69, y: 84, s: 0.92 },
    crouch: { x: 70, y: 72, s: 0.92 },
    jump: { x: 79, y: 63, s: 0.92 },
    reload: { x: 90, y: 66, s: 0.92 },
    interact: { x: 64, y: 56, s: 0.95 },
    build: { x: 74, y: 48, s: 0.92 },
    topActions: { x: 78, y: 14, s: 0.92 },
    drop: { x: 81, y: 76, s: 0.92 },
  }),
  landscape: Object.freeze({
    move: { x: 12, y: 74, s: 0.88 },
    fire: { x: 90, y: 77, s: 0.88 },
    ads: { x: 80, y: 83, s: 0.88 },
    crouch: { x: 80, y: 63, s: 0.88 },
    jump: { x: 87, y: 52, s: 0.88 },
    reload: { x: 94, y: 56, s: 0.88 },
    interact: { x: 70, y: 52, s: 0.9 },
    build: { x: 77, y: 34, s: 0.88 },
    topActions: { x: 71, y: 11, s: 0.88 },
    drop: { x: 87, y: 73, s: 0.88 },
  }),
});

export function cloneHudLayout(source) {
  const out = { portrait: {}, landscape: {} };
  for (const orient of ['portrait', 'landscape']) {
    const def = HUD_LAYOUT_DEFAULTS[orient];
    const src = source?.[orient] && typeof source[orient] === 'object' ? source[orient] : {};
    for (const [id, d] of Object.entries(def)) {
      const item = src[id];
      const x = Number.isFinite(item?.x) ? Math.max(5, Math.min(95, item.x)) : d.x;
      const y = Number.isFinite(item?.y) ? Math.max(6, Math.min(94, item.y)) : d.y;
      const s = Number.isFinite(item?.s) ? Math.max(0.65, Math.min(1.5, item.s)) : d.s;
      out[orient][id] = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, s: Math.round(s * 100) / 100 };
    }
  }
  return out;
}

export const SLIDERS = Object.freeze([
  { key: 'scale', tab: 'video', label: 'Escala de resolución', min: 50, max: 100, step: 5, def: 100, unit: '%', hint: 'Menos resolución, más fluidez.' },
  { key: 'fov', tab: 'video', label: 'Campo de visión', min: CAM.FOV_MIN, max: CAM.FOV_MAX, step: 1, def: CAM.FOV_BASE, unit: '°' },
  { key: 'sens', tab: 'controls', label: 'Sensibilidad cámara / ratón', min: CAM.SENS_MIN, max: CAM.SENS_MAX, step: 0.05, def: 1, unit: 'x' },
  { key: 'adsSens', tab: 'controls', label: 'Sensibilidad apuntando', min: CAM.ADS_MIN, max: CAM.ADS_MAX, step: 0.05, def: 1, unit: 'x' },
  { key: 'hudAlpha', tab: 'hud', label: 'Opacidad de los mandos táctiles', min: 35, max: 100, step: 5, def: 90, unit: '%' },
  { key: 'hudScale', tab: 'game', label: 'Escala del HUD', min: 80, max: 130, step: 5, def: 100, unit: '%' },
].map((row) => Object.freeze(row)));

export const TOGGLES = Object.freeze({
  music: true, flashes: true, screenFx: true, invertY: false, showFps: false, touchHud: true, offlineMode: false,
});

export const SETTINGS_DEFAULTS = Object.freeze({
  music: true,
  quality: QUALITY_DEFAULT,
  flashes: true,
  screenFx: true,
  volume: 45,
  difficulty: 'normal',
  playerCount: 50,
  scale: 100,
  fov: CAM.FOV_BASE,
  sens: 1,
  adsSens: 1,
  invertY: false,
  hudAlpha: 90,
  hudScale: 100,
  cross: 'blanco',
  showFps: false,
  touchHud: isMobileLike(),
  offlineMode: false,
  hudLayout: HUD_LAYOUT_DEFAULTS,
});

const number = (value, row) => {
  const v = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof v !== 'number' || !Number.isFinite(v)) return row.def;
  const stepped = Math.round(v / row.step) * row.step;
  return Math.round(Math.max(row.min, Math.min(row.max, stepped)) * 1000) / 1000;
};

export function sliderLabel(row, value) {
  const v = number(value, row);
  if (row.unit === 'x') return `×${v.toFixed(2).replace('.', ',')}`;
  return row.unit === '°' ? `${v}°` : `${v} %`;
}

export function normalizeSettings(saved) {
  const input = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  const out = { ...SETTINGS_DEFAULTS };
  for (const key of Object.keys(TOGGLES)) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
    else if (key === 'music' && key in input) out[key] = !!input[key];
  }
  if (!('touchHud' in input)) out.touchHud = isMobileLike();
  out.playerCount = 'playerCount' in input ? normalizePlayerCount(input.playerCount) : (isMobileLike() ? 25 : 100);
  out.quality = migrateQuality(input);
  out.difficulty = getDifficulty(typeof input.difficulty === 'string' ? input.difficulty : undefined).id;
  for (const row of SLIDERS) out[row.key] = number(input[row.key], row);
  out.cross = Object.hasOwn(CROSS_COLORS, input.cross) ? input.cross : SETTINGS_DEFAULTS.cross;
  const volume = Number(input.volume);
  out.volume = typeof input.volume !== 'boolean' && input.volume !== null && Number.isFinite(volume)
    ? Math.max(0, Math.min(SOUND_LIMITS.master * 100, volume)) : SETTINGS_DEFAULTS.volume;
  out.sound = normalizeSoundSettings(input.sound, { volume: out.volume });
  out.volume = Math.round(out.sound.master * 100);
  out.hudLayout = cloneHudLayout(input.hudLayout);
  return out;
}

export const isQuality = (id) => QUALITY_ORDER.includes(id);

export function pixelRatioFor(deviceRatio, qualityCap, scalePercent) {
  const device = Number.isFinite(deviceRatio) && deviceRatio > 0 ? deviceRatio : 1;
  const scale = Number.isFinite(scalePercent) ? Math.max(50, Math.min(100, scalePercent)) / 100 : 1;
  return Math.max(0.5, Math.min(device, qualityCap) * scale);
}

export function normalizeRecords(saved) {
  const input = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  const whole = (v, min) => (Number.isInteger(v) && v >= min ? v : 0);
  return { matches: whole(input.matches, 0), wins: whole(input.wins, 0), bestRank: whole(input.bestRank, 1), mostKills: whole(input.mostKills, 0) };
}

export function updateRecords(saved, result) {
  const before = normalizeRecords(saved), next = { ...before }, fresh = [];
  const rank = Number.isInteger(result?.rank) && result.rank >= 1 ? result.rank : 0;
  const kills = Number.isInteger(result?.kills) && result.kills >= 0 ? result.kills : 0;
  next.matches++;
  if (result?.win) next.wins++;
  if (rank && (!before.bestRank || rank < before.bestRank)) { next.bestRank = rank; if (before.matches > 0) fresh.push('rank'); }
  if (kills > before.mostKills) { next.mostKills = kills; if (before.matches > 0) fresh.push('kills'); }
  return { records: next, fresh };
}
