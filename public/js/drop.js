// Lanzamiento inicial: todos empiezan en caída libre sobre la isla, con un
// propulsor dorsal que frena solo cerca del suelo. Reglas puras (sin Three.js)
// para poder probarlas; jugador y rivales comparten este paso.
import { moveBody, rampHeight } from './physics.js';
import { clamp, damp, lerp } from './util.js';

export const DROP = {
  ALT: 340,        // altura de salida sobre el nivel del mar; el doble del lanzamiento anterior
  ALT_SPREAD: 40,  // rivales entre 300 y 380 m; también se duplica la variación del lanzamiento
  FALL_VY: 28,     // caída plana, vientre abajo (m/s)
  DIVE_VY: 72,     // caída rápida / en picado (m/s) con subpasos seguros
  FALL_H: 18,      // velocidad horizontal al dirigir la caída plana
  DIVE_H: 7,       // en picado apenas se avanza
  BRAKE_H: 10,     // con el propulsor encendido
  BRAKE_ACC: 55,   // deceleración del propulsor (m/s²)
  LAND_VY: 7,      // velocidad de toma de tierra
  MARGIN: 4,       // metros de sobra al calcular cuándo frenar
  CAP: 35,         // s: pasado este tiempo la partida arranca aunque el jugador siga en el aire
};

export const newDrop = () => ({ phase: 'fall', t: 0, height: DROP.ALT, vyLand: 0 });

// Altura de lo que hay debajo del cuerpo: terreno, techo o rampa bajo los pies.
export function groundBelow(world, b) {
  let top = world.groundHeight ? world.groundHeight(b.x, b.z) : 0;
  const r = b.r, feet = b.y + 0.05;
  // Cien rivales pueden caer a la vez: consultar solo la columna del cuerpo.
  const boxes = world.queryBoxes ? world.queryBoxes(b.x - r, b.z - r, b.x + r, b.z + r) : world.boxes || [];
  for (const c of boxes) {
    if (c.max.y <= top || c.max.y > feet) continue;
    if (b.x + r > c.min.x && b.x - r < c.max.x && b.z + r > c.min.z && b.z - r < c.max.z) top = c.max.y;
  }
  const ramps = world.queryRamps ? world.queryRamps(b.x - 0.05, b.z - 0.05, b.x + 0.05, b.z + 0.05) : world.ramps || [];
  for (const rp of ramps) {
    // La misma huella que usa moveBody al aterrizar sobre una rampa.
    if (b.x < rp.x0 - 0.05 || b.x > rp.x1 + 0.05 || b.z < rp.z0 - 0.05 || b.z > rp.z1 + 0.05) continue;
    const surface = rampHeight(rp, b.x, b.z);
    if (surface > top && surface <= feet) top = surface;
  }
  return top;
}

// Altura a la que hay que encender el propulsor para llegar a LAND_VY cayendo a `vy`.
export function brakeHeight(vy) {
  const v = Math.abs(vy);
  return Math.max(0, v * v - DROP.LAND_VY * DROP.LAND_VY) / (2 * DROP.BRAKE_ACC) + DROP.MARGIN;
}

// Un paso de la caída. `steer`: { x, z } dirección horizontal (unitaria o cero),
// `dive` de 0 (plano) a 1 (picado) y `brake` para encender ya el propulsor.
// Devuelve true el fotograma en que toca suelo; `drop.vyLand` guarda con qué velocidad.
export function stepDrop(b, drop, world, dt, steer) {
  drop.t += dt;
  const height = drop.height = b.y - groundBelow(world, b);
  if (drop.phase === 'fall' && (steer.brake || height <= brakeHeight(b.vy))) drop.phase = 'brake';

  let h;
  if (drop.phase === 'fall') {
    const dive = clamp(steer.dive || 0, 0, 1);
    const target = -lerp(DROP.FALL_VY, DROP.DIVE_VY, dive);
    // Acelera con la gravedad hasta su velocidad límite; si iba más rápido, el aire lo frena.
    b.vy = b.vy > target ? Math.max(target, b.vy - 32 * dt) : damp(b.vy, target, 2.5, dt);
    h = lerp(DROP.FALL_H, DROP.DIVE_H, dive);
  } else {
    b.vy = Math.min(-DROP.LAND_VY, b.vy + DROP.BRAKE_ACC * dt);
    h = DROP.BRAKE_H;
  }
  b.vy = Math.max(-DROP.DIVE_VY, b.vy);
  b.vx = damp(b.vx, (steer.x || 0) * h, 3, dt);
  b.vz = damp(b.vz, (steer.z || 0) * h, 3, dt);
  b.h = 1.8;
  const vyIn = b.vy;
  const steps = Math.max(1, Math.ceil(Math.abs(b.vy) * dt / 1.1));
  const subDt = dt / steps;
  for (let i = 0; i < steps && !b.grounded; i++) moveBody(b, world, subDt);
  if (!b.grounded) return false;
  drop.vyLand = vyIn;
  drop.height = 0;
  return true;
}
