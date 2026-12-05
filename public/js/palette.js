// Paleta de los participantes. De noche el color es la única pista fiable:
// el jugador es siempre cian y todo lo que le dispara brilla en tonos cálidos
// (rojo, naranja, ámbar, rosa). Lógica pura, sin Three.js: se prueba en Node.

export const PLAYER_ACCENT = 0x2de2c8;
export const PLAYER_VISOR = 0xa8fff2;
export const PLAYER_BODY = 0xe9e4ee;

// Acentos de los rivales: ninguno verde, azul ni blanco. Diez tonos cálidos
// bien separados entre sí para que dos rivales juntos no se confundan.
export const RIVAL_ACCENTS = [0xff5a4d, 0xffb347, 0xf4e04d, 0xff7ac8, 0xff3d2e, 0xff2e88, 0xff8f3c, 0xff6a9e, 0xff4d8d, 0xe9c46a];
export const RIVAL_BODIES = [0x364b58, 0x505264, 0x3f4f49, 0x554457, 0x354e4b, 0x697581, 0x574944, 0x454660, 0x58616a, 0x45535a];

// Trazadoras: las propias, cian pálido; las de un dron, rojo de alarma; las de
// un rival, su propio acento (la bala señala a quien la disparó).
export const TRACER = { player: 0xa8fff2, drone: 0xff3b6b, rival: 0xff8a5c };

const channels = (hex) => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

// Tono en grados (0 rojo, 120 verde, 240 azul). Un gris devuelve 0.
export function hueOf(hex) {
  const [r, g, b] = channels(hex), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 1e-6) return 0;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

export function saturationOf(hex) {
  const [r, g, b] = channels(hex), max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max <= 0 ? 0 : (max - min) / max;
}

// Cálido: del magenta rosado al amarillo pasando por el rojo, y con color de verdad.
export function isWarm(hex) {
  const h = hueOf(hex);
  return saturationOf(hex) > 0.3 && (h <= 62 || h >= 318);
}

// Frío: del verde azulado al azul (el cian del jugador y de su escudo).
export function isCool(hex) {
  const h = hueOf(hex);
  return saturationOf(hex) > 0.3 && h >= 150 && h <= 250;
}

export const accentFor = (index) => RIVAL_ACCENTS[((index % RIVAL_ACCENTS.length) + RIVAL_ACCENTS.length) % RIVAL_ACCENTS.length];

// Cuerpo y acento se combinan de forma distinta en cada decena.
export const bodyFor = (index) => RIVAL_BODIES[(index * 3 + Math.floor(index / 10)) % RIVAL_BODIES.length];

// Mezcla lineal de dos colores hexadecimales (por canal, en sRGB: es para luces de color).
export function mixHex(a, b, t) {
  const ca = channels(a), cb = channels(b);
  let out = 0;
  for (let i = 0; i < 3; i++) out = (out << 8) | Math.round((ca[i] + (cb[i] - ca[i]) * t) * 255);
  return out >>> 0;
}

// Visor de un rival: su acento aclarado hacia un blanco cálido. Sigue leyéndose
// como «de ese rival» y brilla más que las tiras del cuerpo.
export const visorFor = (accent) => mixHex(accent, 0xfff0dc, 0.42);

// Color de la trazadora de quien dispara.
export function tracerFor(shooter) {
  if (!shooter) return TRACER.rival;
  if (shooter.isPlayer) return TRACER.player;
  return shooter.tracer || shooter.char?.accent || TRACER.rival;
}

// Brillo de las tiras luminosas según la integridad: a plena carga 1; por
// debajo de 30 puntos parpadea (se lee «está tocado») sin apagarse nunca.
export function glowLevel(health, time = 0, alert = 0) {
  const h = Math.max(0, Math.min(100, health));
  let k = 0.72 + 0.28 * (h / 100);
  if (h < 30) k *= 0.62 + 0.38 * (Math.sin(time * 23) > -0.2 ? 1 : 0.25);
  return k + 0.9 * Math.max(0, Math.min(1, alert));
}

// Opacidad del destello lejano de un rival: de cerca mandan sus tiras de luz;
// de lejos (donde ya no se dibujan) queda un punto de su color.
export const FAR_GLOW = { FROM: 70, FULL: 150 };
export function farGlow(distance) {
  const t = (distance - FAR_GLOW.FROM) / (FAR_GLOW.FULL - FAR_GLOW.FROM);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}
