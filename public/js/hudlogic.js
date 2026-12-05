// Lógica pura de la interfaz: textos, avisos y geometría del minimapa.
// Sin DOM: se prueba en Node (tests/ui-v07.test.mjs).

const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Rumbo en grados (0 = norte, 90 = este) a partir del giro del jugador.
// Con giro 0 se mira hacia -Z (norte del minimapa) y el giro positivo va al oeste.
export function heading(yaw) {
  const deg = (-(Number.isFinite(yaw) ? yaw : 0) * 180 / Math.PI) % 360;
  return deg < 0 ? deg + 360 : deg + 0; // + 0: nunca -0
}

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
// Punto cardinal más cercano a un rumbo.
export const cardinal = (degrees) => POINTS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];

// Marcas de la cinta de la brújula: una cada `step` grados; las de 45° llevan letra.
export function compassMarks(step = 15) {
  const marks = [];
  for (let d = 0; d < 360; d += step) marks.push({ deg: d, label: d % 45 === 0 ? POINTS[d / 45] : '', major: d % 90 === 0 });
  return marks;
}

// m:ss
export function clock(seconds) {
  const s = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Línea del registro de bajas, en español correcto también cuando interviene el
// jugador («Eliminaste a X», «X te eliminó»), y su tipo para el color:
//   'kill' la baja es del jugador · 'lost' el jugador cae · '' es cosa de otros
export function feedLine(attacker, victim) {
  const v = `<b>${esc(victim?.name)}</b>`;
  if (!attacker) {
    return victim?.isPlayer ? { html: 'Caíste en la tormenta', kind: 'lost' } : { html: `${v} cayó en la tormenta`, kind: '' };
  }
  const a = `<b>${esc(attacker.name)}</b>`;
  if (attacker.isPlayer) return { html: `Eliminaste a ${v}`, kind: 'kill' };
  if (victim?.isPlayer) return { html: `${a} te eliminó`, kind: 'lost' };
  return { html: `${a} eliminó a ${v}`, kind: '' };
}

// Avisos de «quedan N»: solo al cruzar el umbral hacia abajo.
const MILESTONES = [50, 25, 10, 5, 3, 2];
export function milestone(before, after) {
  if (!(after < before)) return null;
  for (const n of MILESTONES) {
    if (before > n && after <= n) {
      if (n === 2) return { title: 'DUELO FINAL', sub: 'Solo quedáis dos' };
      return { title: `QUEDAN ${n}`, sub: n <= 10 ? 'El anillo se estrecha' : 'androides en pie' };
    }
  }
  return null;
}

// Racha de bajas seguidas (cada una antes de `window` segundos de la anterior).
export const STREAK_WINDOW = 5;
const STREAKS = ['', 'BAJA', 'DOBLE BAJA', 'TRIPLE BAJA', 'RACHA ×4', 'IMPARABLE'];
export function nextStreak(streak, lastTime, now) {
  return now - lastTime <= STREAK_WINDOW ? (streak || 0) + 1 : 1;
}
export const streakLabel = (n) => STREAKS[Math.max(1, Math.min(STREAKS.length - 1, n | 0))];

// Aviso de fuera de zona: metros hasta la zona segura (0 si se está dentro).
export const safeDistance = (margin) => (margin < 0 ? Math.ceil(-margin) : 0);

// Fracción restante de la fase de la tormenta (1 al empezar, 0 al acabar).
export function phaseLeft(timer, total) {
  return total > 0 && Number.isFinite(timer) ? Math.max(0, Math.min(1, timer / total)) : 0;
}

// Punto de un círculo más cercano a (x, z): hacia dónde correr para entrar.
export function nearestOnCircle(out, x, z, cx, cz, radius) {
  const dx = x - cx, dz = z - cz, d = Math.hypot(dx, dz);
  if (d < 1e-6) { out.x = cx + radius; out.z = cz; return out; }
  out.x = cx + dx / d * radius; out.z = cz + dz / d * radius;
  return out;
}

// Coloca los rótulos del minimapa sin que se pisen. `points`: [{ x, y, w, h }]
// con (x, y) el punto marcado; cada rótulo prueba debajo, encima, a la derecha
// y a la izquierda (ajustado a los bordes), y se descarta si pisa a otro. Devuelve [{ index, x, y }] con la
// esquina superior izquierda de cada rótulo colocado.
export function placeLabels(points, size, gap = 4) {
  const placed = [], boxes = [];
  const fits = (x, y, w, h) => x >= 1 && y >= 1 && x + w <= size - 1 && y + h <= size - 1 &&
    boxes.every((b) => x + w <= b.x || b.x + b.w <= x || y + h <= b.y || b.y + b.h <= y);
  points.forEach((p, index) => {
    const tries = [
      [p.x - p.w / 2, p.y + gap], [p.x - p.w / 2, p.y - gap - p.h],
      [p.x + gap + 1, p.y - p.h / 2], [p.x - gap - 1 - p.w, p.y - p.h / 2],
    ];
    if (p.w > size - 2 || p.h > size - 2) return;
    for (const [tx, ty] of tries) {
      // Junto al borde el rótulo se mete hacia dentro en vez de perderse.
      const x = Math.max(1, Math.min(size - 1 - p.w, tx)), y = Math.max(1, Math.min(size - 1 - p.h, ty));
      if (!fits(x, y, p.w, p.h)) continue;
      boxes.push({ x, y, w: p.w, h: p.h });
      placed.push({ index, x, y });
      return;
    }
  });
  return placed;
}

// Valor de un contador animado (pantalla final): arranca rápido y frena.
export function countUp(target, t) {
  const k = Math.max(0, Math.min(1, t)), e = 1 - (1 - k) ** 3;
  return Math.round(target * e);
}

// Texto de la línea de estado de la pausa.
export function pauseStatus({ mode, difficulty, alive, kills, time }) {
  return `${mode === 'build' ? 'FORJA' : 'ASALTO'} · ${difficulty} · ${alive} en pie · ${kills} ${kills === 1 ? 'baja' : 'bajas'} · ${clock(time)}`;
}

// «1 baja», «3 bajas»
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
