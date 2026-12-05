// Índice horizontal para las colisiones de una isla poblada. Cada consulta
// devuelve su propia lista: las pruebas anidadas de física no la sobrescriben.
export class ColliderGrid {
  constructor(size = 32) {
    this.size = size; this.cells = new Map(); this.membership = new Map();
    this.order = new WeakMap(); this.nextOrder = 0;
  }

  insert(item, x0, z0, x1, z1) {
    this.order.set(item, this.nextOrder++);
    const keys = [];
    for (let z = Math.floor(z0 / this.size); z <= Math.floor(z1 / this.size); z++) {
      for (let x = Math.floor(x0 / this.size); x <= Math.floor(x1 / this.size); x++) {
        const key = `${x},${z}`;
        if (!this.cells.has(key)) this.cells.set(key, new Set());
        this.cells.get(key).add(item); keys.push(key);
      }
    }
    this.membership.set(item, keys);
  }

  remove(item) {
    for (const key of this.membership.get(item) || []) {
      const cell = this.cells.get(key); cell.delete(item);
      if (!cell.size) this.cells.delete(key);
    }
    this.membership.delete(item);
  }

  query(x0, z0, x1, z1) {
    const found = new Set();
    for (let z = Math.floor(z0 / this.size); z <= Math.floor(z1 / this.size); z++) {
      for (let x = Math.floor(x0 / this.size); x <= Math.floor(x1 / this.size); x++) {
        for (const item of this.cells.get(`${x},${z}`) || []) found.add(item);
      }
    }
    return [...found].sort((a, b) => this.order.get(a) - this.order.get(b));
  }

  // Recorre solo las celdas atravesadas por el rayo. Las balas largas no
  // necesitan comprobar todos los árboles de un rectángulo de cientos de m.
  ray(ox, oz, dx, dz, maxT) {
    if (!(maxT > 0)) return [];
    const found = new Set(), s = this.size;
    let x = Math.floor(ox / s), z = Math.floor(oz / s);
    const sx = Math.sign(dx), sz = Math.sign(dz);
    const tx = sx ? s / Math.abs(dx) : Infinity, tz = sz ? s / Math.abs(dz) : Infinity;
    let nx = sx ? ((x + (sx > 0 ? 1 : 0)) * s - ox) / dx : Infinity;
    let nz = sz ? ((z + (sz > 0 ? 1 : 0)) * s - oz) / dz : Infinity;
    const count = Number.isFinite(maxT) ? Math.ceil((Math.abs(dx) + Math.abs(dz)) * maxT / s) + 3 : 10000;
    for (let i = 0; i < count; i++) {
      for (const item of this.cells.get(`${x},${z}`) || []) found.add(item);
      if (Math.min(nx, nz) > maxT || (!sx && !sz)) break;
      if (nx <= nz) { x += sx; nx += tx; } else { z += sz; nz += tz; }
    }
    return [...found].sort((a, b) => this.order.get(a) - this.order.get(b));
  }
}
