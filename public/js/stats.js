// Estadísticas de la partida del jugador, para la pantalla final. Lógica pura.
//   damageDealt / damageTaken: puntos que de verdad se quitaron (escudo + integridad)
//   shots / hits / headshots: proyectiles disparados y los que alcanzaron a alguien
//   longestKill: baja más lejana (m)    machines: drones y sabuesos destruidos
//   killer: quién eliminó al jugador (null si sigue en pie)   timeAlive: s desde que tomó tierra

export function newStats() {
  return { damageDealt: 0, damageTaken: 0, shots: 0, hits: 0, headshots: 0, longestKill: 0, machines: 0, killer: null, timeAlive: 0 };
}

// Un proyectil del jugador: `hit` si alcanzó a alguien, `head` si fue en la cabeza.
export function recordShot(stats, hit = false, head = false) {
  if (!stats) return;
  stats.shots++;
  if (hit) { stats.hits++; if (head) stats.headshots++; }
}

// Un golpe ya repartido. `mine`: lo causó el jugador; `toPlayer`: lo recibió él.
// `amount` = lo absorbido por el escudo más lo que llegó a la integridad.
export function recordDamage(stats, amount, mine, toPlayer) {
  if (!stats || !(amount > 0)) return;
  if (toPlayer) stats.damageTaken += amount;
  else if (mine) stats.damageDealt += amount;
}

// Una baja del jugador. Las máquinas sin bando cuentan aparte y no dan distancia.
export function recordKill(stats, npc, distance = 0) {
  if (!stats) return;
  if (npc) { stats.machines++; return; }
  if (distance > stats.longestKill) stats.longestKill = distance;
}

// El jugador cae: quién fue (un nombre, o la tormenta) y cuánto aguantó.
export function recordDeath(stats, attacker, time) {
  if (!stats) return;
  stats.killer = attacker ? attacker.name || 'Un rival' : 'La tormenta';
  stats.timeAlive = Math.max(0, time || 0);
}

// Puntería 0..1 (0 sin disparos).
export const accuracy = (stats) => (stats && stats.shots > 0 ? Math.min(1, stats.hits / stats.shots) : 0);

// Resumen listo para mostrar: números redondeados y tiempo en m:ss.
export function summarize(stats, kills = 0) {
  const s = stats || newStats(), t = Math.max(0, Math.round(s.timeAlive));
  return {
    kills,
    damageDealt: Math.round(s.damageDealt),
    damageTaken: Math.round(s.damageTaken),
    accuracy: Math.round(accuracy(s) * 100),
    headshots: s.headshots,
    longestKill: Math.round(s.longestKill),
    machines: s.machines,
    killer: s.killer,
    timeAlive: `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`,
  };
}
