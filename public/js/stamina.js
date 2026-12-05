// Fatiga del androide: correr, saltar, deslizarse y trepar gastan energía; al
// agotarse el reactor se sobrecalienta y hay que dejarlo recuperar. Reglas
// puras, sin Three.js, para poder probarlas.
import { clamp } from './util.js';

export const STAMINA = {
  MAX: 100,
  SPRINT: 12,        // por segundo esprintando (unos 8 s seguidos)
  JUMP: 9,
  RUN_JUMP: 13,      // la zancada en carrera cuesta más
  SLIDE: 15,
  MANTLE: 6,         // trepar un bordillo…
  MANTLE_HIGH: 10,   // …más esto para el borde más alto
  DELAY: 0.9,        // s sin gastar antes de empezar a recuperar
  REGEN_STILL: 30,   // por segundo, quieto
  REGEN_CROUCH: 34,  // agachado
  REGEN_WALK: 18,    // andando
  RECOVER: 25,       // el sobrecalentamiento dura hasta volver a este nivel
  TIRED: 35,         // por debajo, la puntería empieza a resentirse
  WEAK_JUMP: 0.86,   // factor del salto estando agotado
  SLOW_CLIMB: 1.35,  // y de lo que tarda en trepar
};

export const newStamina = () => ({ value: STAMINA.MAX, delay: 0, exhausted: false });

// Coste de trepar según lo alto del borde (`k` de 0, un bordillo, a 1, el más alto).
export const mantleCost = (k) => STAMINA.MANTLE + STAMINA.MANTLE_HIGH * clamp(k, 0, 1);

// Gasto puntual (salto, deslizamiento, trepar). Nunca impide la acción: quien
// llega sin energía la hace igual, pero queda agotado.
export function spendStamina(st, cost) {
  st.value = Math.max(0, st.value - cost);
  st.delay = STAMINA.DELAY;
  if (st.value <= 0) st.exhausted = true;
  return st.exhausted;
}

// Un paso de tiempo. `busy`: en plena acción (trepando o deslizándose), sin recuperar.
export function stepStamina(st, dt, { sprinting = false, grounded = true, crouching = false, speed = 0, busy = false } = {}) {
  if (sprinting && grounded && !st.exhausted) {
    st.value = Math.max(0, st.value - STAMINA.SPRINT * dt);
    st.delay = STAMINA.DELAY;
    if (st.value <= 0) st.exhausted = true;
  } else if (st.delay > 0) st.delay -= dt;
  else if (grounded && !busy && st.value < STAMINA.MAX) {
    const rate = speed > 0.6 ? STAMINA.REGEN_WALK : crouching ? STAMINA.REGEN_CROUCH : STAMINA.REGEN_STILL;
    st.value = Math.min(STAMINA.MAX, st.value + rate * dt);
  }
  if (st.exhausted && st.value >= STAMINA.RECOVER) st.exhausted = false;
  return st.exhausted;
}

// Cansancio de 0 a 1 para la puntería: crece por debajo de TIRED y es total agotado.
export const fatigueOf = (st) => (st.exhausted ? 1 : clamp(1 - st.value / STAMINA.TIRED, 0, 1));
