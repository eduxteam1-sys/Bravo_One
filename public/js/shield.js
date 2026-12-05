// Escudo de energía: reparto del daño y estado de la envoltura visible de cada
// androide. Lógica pura (sin Three.js) para poder probarla en Node.
export const SHIELD_MAX = 100;
export const SHELL = {
  RISE: 4,      // 1/s: ritmo al que la envoltura crece al recargar o al tomar tierra
  PULSE: 4.5,   // 1/s: lo que tarda en apagarse la onda de un impacto
  BREAK: 0.3,   // s: estallido de la envoltura al agotarse
  OFFSET: 0.018, // m: separación de la energía respecto de cada placa del cuerpo
  BREAK_SPREAD: 0.055, // m: expansión local al romperse, sin convertirla en una burbuja
  FLOOR: 0.3,   // nivel mínimo visible con cualquier resto de escudo: se lee «tiene» o «no tiene»
};

// Reparte un golpe: primero lo encaja el escudo y el resto pasa a la integridad.
// Devuelve cuánto absorbió el escudo, cuánto llegó al cuerpo y si el escudo cayó.
export function applyDamage(victim, amount) {
  const had = victim.shield > 0;
  const absorbed = Math.max(0, Math.min(victim.shield, amount));
  victim.shield -= absorbed;
  const toHealth = Math.max(0, amount - absorbed);
  victim.health -= toHealth;
  return { absorbed, toHealth, had, broke: had && victim.shield <= 0, dead: victim.health <= 0 };
}

// Brillo de la envoltura (0 a 1) para una cantidad de escudo. La raíz hace que
// 25 y 50 puntos se distingan bien entre sí y de un escudo completo.
export function shellLevel(shield) {
  if (!(shield > 0)) return 0;
  return SHELL.FLOOR + (1 - SHELL.FLOOR) * Math.sqrt(Math.min(1, shield / SHIELD_MAX));
}

// Estado animado de las envolturas, una por actor, en vectores planos.
export class ShellState {
  constructor(count) {
    this.count = count;
    this.level = new Float32Array(count); // brillo mostrado
    this.pulse = new Float32Array(count); // 1 al encajar un impacto, cae a 0
    this.burst = new Float32Array(count); // 1 al romperse, cae a 0 en SHELL.BREAK
  }

  hit(i) { this.pulse[i] = 1; }
  shatter(i) { this.burst[i] = 1; this.pulse[i] = 0; this.level[i] = 0; }

  // Avanza un actor: el brillo baja al instante con el daño y sube poco a poco.
  step(i, shield, dt) {
    const want = shellLevel(shield), have = this.level[i];
    this.level[i] = want > have ? Math.min(want, have + SHELL.RISE * dt) : want;
    if (this.pulse[i] > 0) this.pulse[i] = Math.max(0, this.pulse[i] - SHELL.PULSE * dt);
    if (this.burst[i] > 0) this.burst[i] = Math.max(0, this.burst[i] - dt / SHELL.BREAK);
  }

  // Lo que se dibuja: durante el estallido la envoltura entera brilla y se desvanece.
  shown(i) { return this.burst[i] > 0 ? 1 : this.level[i]; }
  fade(i) { return this.burst[i] > 0 ? this.burst[i] : 1; }
  swell(i) { return this.burst[i] > 0 ? 1 + 0.4 * (1 - this.burst[i]) : 1; }
  offset(i) { return SHELL.OFFSET + (this.burst[i] > 0 ? SHELL.BREAK_SPREAD * (1 - this.burst[i]) : 0); }
}
