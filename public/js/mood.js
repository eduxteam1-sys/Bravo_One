// Ambientación: una sola tabla con la paleta de la noche, su variante dentro
// de la tormenta y la vista aérea del lanzamiento. Luces, niebla, cielo, lluvia
// y posprocesado leen de aquí; nada de esto depende de Three (se prueba en Node).
// Colores en hexadecimal sRGB; las mezclas se devuelven como [r, g, b] sRGB 0..1.

export const PALETTE = { cyan: 0x2de2c8, magenta: 0xff2a92, amber: 0xffa34d, violet: 0x6a5cff, ice: 0x7fd4ff, hot: 0xff5a2a, white: 0xdfe8ff };

export const MOOD = {
  exposure: 1.2,
  moonDir: [0.48, 0.77, 0.42],            // dirección hacia la luna (se normaliza al usarla)
  cityDir: [0.39, -0.92],                 // acimut (x, z) del resplandor de la ciudad: hacia la Aguja
  bloom: { strength: 0.52, radius: 0.55, threshold: 1.0 },
  clear: {
    hemiSky: 0x7391da, hemiGround: 0x3d2450, hemi: 0.62,
    moonColor: 0xa9c8ff, moon: 1.1,
    fog: 0x2c3d66, fogNear: 30, fogFar: 420,
    skyTop: 0x04060e, skyMid: 0x0d1630, glowA: 0x8a1f6c, glowB: 0x145a66, cloud: 0x252b45,
    rain: 0x6f8fb8,   // color de las gotas con la luz ambiente
    env: 0.4,         // fuerza de los reflejos del entorno
    ambient: 0.34,    // cuánto se ve lo que no recibe luz (humo, polvo, cascotes)
    saturation: 1.1, shadowTint: [0.0, 0.035, 0.055], aberration: 1,
  },
  storm: {
    hemiSky: 0xb5503c, hemiGround: 0x3a141c, hemi: 0.56,
    moonColor: 0xff9c84, moon: 0.45,
    fog: 0x64202a, fogNear: 22, fogFar: 170,
    skyTop: 0x16040a, skyMid: 0x4a0f12, glowA: 0x7a1408, glowB: 0x5a1010, cloud: 0x3d1214,
    rain: 0xd9785c,
    env: 0.22,
    ambient: 0.42,
    saturation: 0.9, shadowTint: [0.06, 0.0, 0.004], aberration: 2,
  },
  // Durante la caída solo se abre la niebla: toda la isla de 840 × 840 m se distingue desde arriba.
  aerial: { fogNear: 300, fogFar: 1850 },
  flash: { hemi: 1.5, moon: 2.4, fog: 0.06 }, // cuánto sube cada cosa con un relámpago a tope
};

const channel = (hex, shift) => ((hex >> shift) & 255) / 255;
const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

// Mezcla dos colores hexadecimales en espacio lineal (como la luz) y deja el
// resultado sRGB 0..1 en `out`.
export function mixColor(out, a, b, t) {
  for (let i = 0; i < 3; i++) {
    const shift = 16 - i * 8;
    out[i] = toSrgb(mix(toLinear(channel(a, shift)), toLinear(channel(b, shift)), t));
  }
  return out;
}

// Luminancia lineal de un color hexadecimal o de un [r, g, b] sRGB.
export function luminance(color) {
  const r = typeof color === 'number' ? channel(color, 16) : color[0];
  const g = typeof color === 'number' ? channel(color, 8) : color[1];
  const b = typeof color === 'number' ? channel(color, 0) : color[2];
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function createMoodState() {
  return {
    hemiSky: [0, 0, 0], hemiGround: [0, 0, 0], hemi: 0, moonColor: [0, 0, 0], moon: 0,
    fog: [0, 0, 0], fogNear: 0, fogFar: 0,
    skyTop: [0, 0, 0], skyMid: [0, 0, 0], glowA: [0, 0, 0], glowB: [0, 0, 0], cloud: [0, 0, 0], rain: [0, 0, 0],
    env: 0, ambient: 0, saturation: 1, shadowTint: [0, 0, 0], aberration: 1, storm: 0, flash: 0,
  };
}

const COLORS = ['hemiSky', 'hemiGround', 'moonColor', 'fog', 'skyTop', 'skyMid', 'glowA', 'glowB', 'cloud', 'rain'];
const SCALARS = ['hemi', 'moon', 'env', 'ambient', 'saturation', 'aberration'];

// Estado de la ambientación para este fotograma, sin reservar memoria.
//   storm 0..1: cuánto está la cámara dentro de la tormenta
//   aerial 0..1: cuánto se ha abierto la vista (caída, vuelo)
//   flash 0..1: relámpago en el cielo
export function mixMood(out, storm = 0, aerial = 0, flash = 0) {
  const k = clamp01(storm), a = clamp01(aerial), f = clamp01(flash), C = MOOD.clear, S = MOOD.storm, A = MOOD.aerial;
  for (const name of COLORS) mixColor(out[name], C[name], S[name], k);
  for (const name of SCALARS) out[name] = mix(C[name], S[name], k);
  for (let i = 0; i < 3; i++) out.shadowTint[i] = mix(C.shadowTint[i], S.shadowTint[i], k);
  out.fogNear = mix(mix(C.fogNear, A.fogNear, a), S.fogNear, k);
  out.fogFar = mix(mix(C.fogFar, A.fogFar, a), S.fogFar, k);
  // El relámpago levanta un instante la luz del cielo, la luna (sombras duras) y la niebla.
  out.hemi *= 1 + MOOD.flash.hemi * f;
  out.moon *= 1 + MOOD.flash.moon * f;
  for (let i = 0; i < 3; i++) out.fog[i] = Math.min(1, out.fog[i] + MOOD.flash.fog * f);
  out.storm = k; out.flash = f;
  return out;
}

// Hasta dónde se distingue a alguien (m): la niebla y la lluvia recortan la
// vista de los rivales igual que la del jugador.
export function visibilityRange(fogNear, fogFar, rain = 0) {
  return (fogNear + (fogFar - fogNear) * 0.6) * (1 - 0.15 * clamp01(rain));
}

// Factor sobre el alcance de visión de rivales y máquinas: de noche y con
// lluvia ven algo menos; nunca por debajo del 70 %.
export function sightFactor(rain = 0, storm = 0) {
  return Math.max(0.7, 0.92 - 0.14 * clamp01(rain) - 0.06 * clamp01(storm));
}

// Rachas: la lluvia sube y baja despacio con el tiempo. Devuelve 0.86..1.
export function gustAt(time) {
  return 0.93 + 0.07 * Math.sin(time * 0.23) * Math.sin(time * 0.071 + 1.7);
}
