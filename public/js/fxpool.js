// Reservas fijas de los efectos visuales. Nada de esto crea objetos durante la
// partida: cada efecto ocupa un hueco de una lista de tamaño fijo y, si no
// queda ninguno libre, se recicla el más antiguo. Lógica pura, sin Three.js.

// Tamaño de cada reserva (un dibujo instanciado por reserva).
export const FXQ = {
  TRACERS: 96,      // trazadoras que viajan
  DECALS: 96,       // marcas de impacto y quemaduras
  RINGS: 24,        // ondas en el suelo (explosiones, salpicaduras, aterrizajes)
  STARS: 12,        // estrellas de fogonazo
  WRECKS: 48,       // restos de androides y máquinas destruidos
  SMOKERS: 8,       // columnas de humo en marcha
  ARCS: 8, ARC_SEGMENTS: 8, // arcos eléctricos cortos
  TRACER_SPEED: 330, TRACER_TAIL: 18, // m/s y m
};

// Reparto circular: `take()` devuelve el siguiente hueco; al dar la vuelta se
// pisa el más antiguo.
export class Slots {
  constructor(count) { this.count = Math.max(1, count | 0); this.next = 0; this.used = 0; }
  take() {
    const i = this.next;
    this.next = (i + 1) % this.count;
    if (this.used < this.count) this.used++;
    return i;
  }
}

// Lo que tarda una trazadora en recorrer `length` metros con su estela: nunca
// tan corta que no se vea ni tan larga que parezca un láser lento.
export function tracerTime(length) {
  const t = (Math.max(0, length) + Math.min(length, FXQ.TRACER_TAIL)) / FXQ.TRACER_SPEED;
  return t < 0.05 ? 0.05 : t > 0.2 ? 0.2 : t;
}

// Cantidad de partículas de un efecto según el nivel de detalle (0.5 a 1):
// nunca menos de una, para que el efecto exista en cualquier calidad.
export const scaled = (count, detail = 1) => Math.max(1, Math.round(count * detail));

// Columnas de humo: cada una suelta una bocanada cada `every` segundos durante
// `life` segundos. `step` llama a `emit(x, y, z, age01)` por cada bocanada.
export class Smokers {
  constructor(count = FXQ.SMOKERS) {
    this.items = [];
    for (let i = 0; i < count; i++) this.items.push({ life: 0, max: 1, every: 0.12, next: 0, x: 0, y: 0, z: 0 });
    this.slots = new Slots(count);
    this.active = 0;
  }

  add(x, y, z, life = 2.8, every = 0.12) {
    const s = this.items[this.slots.take()];
    s.x = x; s.y = y; s.z = z; s.life = s.max = life; s.every = every; s.next = 0;
    return s;
  }

  step(dt, emit) {
    let active = 0;
    for (const s of this.items) {
      if (s.life <= 0) continue;
      s.life -= dt; s.next -= dt;
      if (s.next <= 0) { s.next += s.every; emit(s.x, s.y, s.z, 1 - Math.max(0, s.life) / s.max); }
      if (s.life > 0) active++;
    }
    this.active = active;
    return active;
  }
}

// Restos sólidos: salen despedidos, rebotan, ruedan hasta pararse y se quedan
// un rato en el suelo antes de encogerse. `step` devuelve cuántos hay que
// volver a colocar este fotograma (0 = no hay nada que subir a la GPU).
export class Wrecks {
  constructor(count = FXQ.WRECKS) {
    this.items = [];
    for (let i = 0; i < count; i++) {
      this.items.push({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, rz: 0, spin: 0, sx: 0.1, sy: 0.1, sz: 0.1, rest: false, k: 0, dirty: false });
    }
    this.slots = new Slots(count);
  }

  // Devuelve el índice del hueco usado.
  spawn(x, y, z, vx, vy, vz, sx, sy, sz, life = 22, random = Math.random) {
    const i = this.slots.take(), w = this.items[i];
    w.x = x; w.y = y; w.z = z; w.vx = vx; w.vy = vy; w.vz = vz;
    w.sx = sx; w.sy = sy; w.sz = sz;
    w.rx = random() * 6.28; w.ry = random() * 6.28; w.rz = random() * 6.28;
    w.spin = (random() - 0.5) * 16;
    w.life = w.max = life; w.rest = false; w.k = 1; w.dirty = true;
    return i;
  }

  step(dt, ground) {
    let dirty = 0;
    for (const w of this.items) {
      if (w.life <= 0) continue;
      w.life -= dt;
      if (w.life <= 0) { w.k = 0; w.dirty = true; dirty++; continue; }
      const fade = w.life < 1.5;
      if (!w.rest) {
        w.vy -= 22 * dt;
        w.x += w.vx * dt; w.y += w.vy * dt; w.z += w.vz * dt;
        w.rx += w.spin * dt; w.rz += w.spin * 0.7 * dt;
        const floor = ground(w.x, w.z) + w.sy * 0.45;
        if (w.y < floor) {
          w.y = floor;
          if (Math.abs(w.vy) < 2.2 && Math.hypot(w.vx, w.vz) < 0.8) { w.rest = true; w.vx = w.vy = w.vz = 0; }
          else { w.vy *= -0.32; w.vx *= 0.55; w.vz *= 0.55; w.spin *= 0.5; }
        }
        w.dirty = true;
      } else if (fade) w.dirty = true;
      if (fade) w.k = Math.max(0, w.life / 1.5);
      if (w.dirty) dirty++;
    }
    return dirty;
  }
}
