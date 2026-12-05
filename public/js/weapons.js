// Datos de las armas. Ángulos de dispersión en grados.
//
// Precisión según el movimiento:
//   spread    dispersión mínima sin apuntar, estando quieto.
//   move      grados que se añaden al correr a tope (crece con la velocidad).
//   air       grados mínimos en el aire.   slide: al deslizarse.
//   crouch    factor al estar agachado (toda la dispersión: base, calentamiento
//             y movimiento).               still: factor tras quedarse quieto.
//             Agachado, además, el arma se calienta y cabecea menos (CROUCH_BLOOM,
//             CROUCH_KICK) y se asienta antes (SETTLE_CROUCH frente a SETTLE).
//   ads       factor de `spread` al apuntar (o `adsSpread` como valor fijo).
//   adsMove   cuánto pesan el movimiento y el calentamiento al apuntar.
//   zoom      campo de visión al apuntar.  scope: usa mira telescópica.

export const AMMO = {
  light: { name: 'Ligera', pack: 28, max: 280 },
  medium: { name: 'Media', pack: 30, max: 240 },
  shells: { name: 'Cartuchos', pack: 6, max: 48 },
  heavy: { name: 'Pesada', pack: 4, max: 32 },
};

export const WEAPONS = {
  rifle: {
    id: 'rifle', kind: 'rifle', name: 'Fusil Vesper', short: 'Fusil', ammo: 'medium',
    dmg: 23, head: 1.6, interval: 0.115, mag: 30, reload: 2.0,
    spread: 0.3, bloom: 0.3, bloomMax: 2.4, recover: 5.5, pellets: 1, kick: 0.011,
    move: 1.7, air: 2.4, slide: 1.3, crouch: 0.5, still: 0.55, ads: 0.45, adsMove: 0.5, zoom: 50,
    range: 260, fall0: 45, fall1: 110, fallMin: 0.6, struct: 1.0,
    ideal: 22, botRange: 60, sight: 46, burst: [3, 6],
  },
  shotgun: {
    id: 'shotgun', kind: 'shotgun', name: 'Escopeta Tajo', short: 'Escopeta', ammo: 'shells',
    dmg: 11, head: 1.35, interval: 0.82, mag: 6, reload: 2.3,
    spread: 3.4, bloom: 0, bloomMax: 0, recover: 5, pellets: 9, kick: 0.05,
    move: 0.7, air: 1.0, slide: 0.5, crouch: 0.76, still: 1, ads: 0.82, adsMove: 0.8, zoom: 58,
    range: 60, fall0: 9, fall1: 28, fallMin: 0.2, struct: 0.9,
    ideal: 7, botRange: 18, sight: 46, burst: [1, 2],
  },
  smg: {
    id: 'smg', kind: 'smg', name: 'Subfusil Chispa', short: 'Subfusil', ammo: 'light',
    dmg: 15, head: 1.5, interval: 0.075, mag: 28, reload: 1.6,
    spread: 0.8, bloom: 0.2, bloomMax: 3.0, recover: 7, pellets: 1, kick: 0.008,
    move: 0.9, air: 1.5, slide: 0.7, crouch: 0.58, still: 0.8, ads: 0.6, adsMove: 0.6, zoom: 55,
    range: 160, fall0: 18, fall1: 50, fallMin: 0.45, struct: 0.8,
    ideal: 12, botRange: 34, sight: 46, burst: [5, 9],
  },
  sniper: {
    id: 'sniper', kind: 'sniper', name: 'Francotirador Céfiro', short: 'Francotirador', ammo: 'heavy',
    dmg: 105, head: 2.0, interval: 1.4, mag: 4, reload: 2.9,
    spread: 3.2, bloom: 0, bloomMax: 0, recover: 5, pellets: 1, kick: 0.075,
    move: 6, air: 8, slide: 5, crouch: 0.56, still: 0.8, adsSpread: 0, adsMove: 0.55, zoom: 16, scope: true,
    range: 600, fall0: 300, fall1: 600, fallMin: 0.85, struct: 1.6,
    ideal: 55, botRange: 120, sight: 110, burst: [1, 1],
  },
};

export const ORDER = ['smg', 'rifle', 'shotgun', 'sniper'];

export function falloff(def, dist) {
  if (dist <= def.fall0) return 1;
  if (dist >= def.fall1) return def.fallMin;
  return 1 + (def.fallMin - 1) * ((dist - def.fall0) / (def.fall1 - def.fall0));
}

// Grados que aporta el movimiento en este instante (antes de suavizar).
export function movePenalty(def, { speed = 0, grounded = true, sliding = false }) {
  let penalty = def.move * Math.pow(Math.min(speed / 8.5, 1.3), 1.15);
  if (sliding) penalty = Math.max(penalty, def.slide);
  if (!grounded) penalty = Math.max(penalty, def.air);
  return penalty;
}

// Postura firme: agachado, en el suelo y sin deslizarse.
export const braced = ({ crouching = false, grounded = true, sliding = false }) => crouching && grounded && !sliding;
export const CROUCH_BLOOM = 0.7;    // cada disparo calienta menos el arma agachado
export const CROUCH_KICK = 0.65;    // y el retroceso sube menos la mira
export const SETTLE = 0.35, SETTLE_CROUCH = 0.18; // segundos quieto hasta asentar la puntería

// Calentamiento que añade un disparo y retroceso que da a la cámara.
export const bloomPerShot = (def, state) => def.bloom * (braced(state) ? CROUCH_BLOOM : 1);
export const kickPerShot = (def, state) => def.kick * (state.ads ? 0.7 : 1) * (braced(state) ? CROUCH_KICK : 1);

// Dispersión total. `moveSpread` es movePenalty ya suavizada en el tiempo y
// `settled` indica que lleva un momento quieto y en el suelo. `fatigue` (0 a 1)
// es el cansancio: abre la base y añade un temblor, también con la mira puesta.
export function spreadFor(def, { ads = false, crouching = false, grounded = true, sliding = false, bloom = 0, moveSpread = 0, settled = false, fatigue = 0 }) {
  const stance = crouching && grounded && !sliding ? def.crouch : 1; // postura firme (ver `braced`)
  const base = (ads ? def.adsSpread ?? def.spread * def.ads : def.spread) * (settled ? def.still : 1) * (1 + 0.5 * fatigue);
  return (base + (bloom + moveSpread + def.move * 0.3 * fatigue) * (ads ? def.adsMove : 1)) * stance;
}
