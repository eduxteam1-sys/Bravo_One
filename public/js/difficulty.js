// La dificultad cambia cómo detectan, reaccionan y disparan los rivales.
// Su integridad, escudos y reglas de movimiento son los mismos en los tres niveles.
export const DIFFICULTIES = Object.freeze({
  easy: Object.freeze({
    id: 'easy', label: 'Fácil', description: 'Más tiempo para reaccionar, puntería menos precisa y menos rivales persiguiéndote.',
    reactionMin: 0.9, reactionRange: 0.75, errorScale: 1.45,
    playerDamage: 0.30, fireInterval: 1.55, burstScale: 0.7, pauseMin: 0.8, pauseRange: 1.1,
    sightScale: 0.85, playerPriority: 1.15, idealRangeScale: 1.1, maxPlayerAttackers: 2,
    pursuitMemory: 2, turnRate: 5.5, settleTime: 3.2, sniperAim: 1.65,
    truceMin: 13, truceRange: 8, hitReaction: 0.35, retaliationChance: 0.4, buildChance: 0.35,
  }),
  normal: Object.freeze({
    id: 'normal', label: 'Normal', description: 'Combate equilibrado, con rivales atentos y margen para reaccionar.',
    reactionMin: 0.55, reactionRange: 0.6, errorScale: 1,
    playerDamage: 0.42, fireInterval: 1.25, burstScale: 1, pauseMin: 0.45, pauseRange: 0.8,
    sightScale: 1, playerPriority: 0.9, idealRangeScale: 1, maxPlayerAttackers: 3,
    pursuitMemory: 3, turnRate: 7, settleTime: 2.6, sniperAim: 1.25,
    truceMin: 10, truceRange: 8, hitReaction: 0.25, retaliationChance: 0.6, buildChance: 0.55,
  }),
  hard: Object.freeze({
    id: 'hard', label: 'Difícil', description: 'Rivales más atentos, rápidos y precisos, con ráfagas más sostenidas.',
    reactionMin: 0.3, reactionRange: 0.35, errorScale: 0.72,
    playerDamage: 0.54, fireInterval: 1.05, burstScale: 1.2, pauseMin: 0.25, pauseRange: 0.5,
    sightScale: 1.15, playerPriority: 0.78, idealRangeScale: 0.9, maxPlayerAttackers: 4,
    pursuitMemory: 4.5, turnRate: 8, settleTime: 1.9, sniperAim: 1,
    truceMin: 8, truceRange: 8, hitReaction: 0.18, retaliationChance: 0.8, buildChance: 0.7,
  }),
});

export function getDifficulty(id = 'normal') {
  return Object.hasOwn(DIFFICULTIES, id) ? DIFFICULTIES[id] : DIFFICULTIES.normal;
}
