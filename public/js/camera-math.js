// Matemáticas de la cámara: sacudida con ruido suave, campo de visión y ajustes
// del jugador (campo de visión base y sensibilidad). Lógica pura, sin Three.js.

export const CAM = {
  FOV_BASE: 72, FOV_MIN: 60, FOV_MAX: 100,   // grados; el ajuste `settings.fov`
  SENS_MIN: 0.2, SENS_MAX: 3,                // multiplicador; el ajuste `settings.sens`
  ADS_MIN: 0.3, ADS_MAX: 1.5,                // multiplicador extra al apuntar; `settings.adsSens`
  MOUSE: 0.0022,                             // rad por píxel de ratón con sensibilidad 1
  SHAKE_HZ: 17,                              // frecuencia de la sacudida
  SHAKE_ANGLE: 0.034, SHAKE_ROLL: 0.022, SHAKE_MOVE: 0.05, // amplitud a sacudida 1 (rad, rad, m)
  KICK_MAX: 3.4, KICK_DECAY: 11,             // golpe de campo de visión al disparar (grados, 1/s)
  DIP_MAX: 0.2, DIP_STIFF: 150, DIP_DAMP: 15, // hundimiento al aterrizar (m) y su muelle
  SIDE: 14, LIFT: 14,                        // 1/s: lo que tardan hombro y altura en cambiar
  FOLLOW: 20, FOLLOW_AIR: 70, SNAP: 1.6,     // seguimiento vertical del pivote (1/s) y salto máximo (m)
  SPRINT: 5, SLIDE: 8,                       // grados extra al esprintar y al deslizarse
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

// Ruido de valor en una dimensión, continuo y con derivada continua, en -1..1.
// `seed` separa los canales (cabeceo, giro, balanceo) para que no vayan a la par.
export function smoothNoise(t, seed = 0) {
  const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  const a = hash(i + seed * 57.31), b = hash(i + 1 + seed * 57.31);
  return (a + (b - a) * u) * 2 - 1;
}

// Sacudida de la cámara en el instante `time` con intensidad `shake` (0..1):
// dos octavas de ruido suave por canal y respuesta cuadrática, así un golpe
// pequeño apenas mueve y uno grande se nota. Escribe en `out` y lo devuelve.
export function shakeAt(out, time, shake) {
  const k = clamp(shake, 0, 1), a = k * k, t = time * CAM.SHAKE_HZ;
  if (a <= 0) { out.pitch = out.yaw = out.roll = out.x = out.y = 0; return out; }
  out.pitch = octaves(t, 1) * a * CAM.SHAKE_ANGLE;
  out.yaw = octaves(t, 2) * a * CAM.SHAKE_ANGLE;
  out.roll = octaves(t, 3) * a * CAM.SHAKE_ROLL;
  out.x = octaves(t, 4) * a * CAM.SHAKE_MOVE;
  out.y = octaves(t, 5) * a * CAM.SHAKE_MOVE;
  return out;
}
const octaves = (t, seed) => smoothNoise(t, seed) * 0.68 + smoothNoise(t * 2.3, seed + 11) * 0.32;

// Campo de visión base elegido por el jugador (grados), con valor seguro.
export function baseFov(settings) {
  const v = Number(settings?.fov);
  return Number.isFinite(v) && v > 0 ? clamp(v, CAM.FOV_MIN, CAM.FOV_MAX) : CAM.FOV_BASE;
}

// Multiplicador de sensibilidad del ratón, con valor seguro.
export function sensitivity(settings) {
  const v = Number(settings?.sens);
  return Number.isFinite(v) && v > 0 ? clamp(v, CAM.SENS_MIN, CAM.SENS_MAX) : 1;
}

// Multiplicador extra de sensibilidad mientras se apunta, con valor seguro.
export function adsSensitivity(settings) {
  const v = Number(settings?.adsSens);
  return Number.isFinite(v) && v > 0 ? clamp(v, CAM.ADS_MIN, CAM.ADS_MAX) : 1;
}

// Signo del cabeceo: -1 con «invertir eje Y».
export const pitchSign = (settings) => (settings?.invertY === true ? -1 : 1);

// Radianes por píxel de ratón. Con zoom baja en la misma proporción que el
// campo de visión, para que la mira se mueva igual de rápido en pantalla.
export function mouseScale(settings, fov, ads) {
  const base = baseFov(settings);
  return CAM.MOUSE * sensitivity(settings) * (ads ? Math.max(0.2, fov / base) * adsSensitivity(settings) : 1);
}

// Campo de visión al que tiende la cámara. `s`:
//   zoom: campo del arma al apuntar (pensado para una base de 72), 0 si no apunta
//   scoped: mira telescópica (no se escala con la base: el aumento es del arma)
//   sliding, sprinting, kick (grados del golpe al disparar), dip (0..1 aterrizaje),
//   air: grados extra en la caída o el vuelo
export function fovTarget(base, s) {
  if (s.air > 0) return clamp(base + s.air, 20, 120);
  if (s.zoom > 0) return s.scoped ? s.zoom : clamp(s.zoom * base / CAM.FOV_BASE, 12, base);
  let fov = base + (s.sliding ? CAM.SLIDE : s.sprinting ? CAM.SPRINT : 0);
  fov += Math.min(CAM.KICK_MAX, Math.max(0, s.kick || 0)) - 2.2 * clamp(s.dip || 0, 0, 1);
  return clamp(fov, 20, 120);
}

// Golpe de campo de visión que deja un disparo: crece con el retroceso del arma
// y se acumula con tope (una ráfaga no abre la vista sin fin).
export function addKick(current, weaponKick) {
  return Math.min(CAM.KICK_MAX, current + clamp(weaponKick * 42, 0.25, 2.2));
}

// Altura del pivote que sigue al cuerpo: los escalones y bordillos no dan un
// tirón, pero un cambio grande (teletransporte, trepar, caída) salta de golpe.
export function followHeight(current, target, grounded, dt) {
  if (!Number.isFinite(current) || Math.abs(target - current) > CAM.SNAP) return target;
  return current + (target - current) * (1 - Math.exp(-(grounded ? CAM.FOLLOW : CAM.FOLLOW_AIR) * dt));
}

// Muelle amortiguado del hundimiento al aterrizar. `state`: { v, x } (x en m, hacia abajo).
export function stepDip(state, dt) {
  const h = Math.min(dt, 1 / 30);
  state.v += (-CAM.DIP_STIFF * state.x - CAM.DIP_DAMP * state.v) * h;
  state.x += state.v * h;
  if (Math.abs(state.x) < 1e-4 && Math.abs(state.v) < 1e-3) state.x = state.v = 0;
  return state.x;
}

// Empujón al muelle por un aterrizaje de dureza `hard` (0..1).
export function landDip(state, hard) {
  state.v += clamp(hard, 0, 1) * 2.6;
  return state;
}
