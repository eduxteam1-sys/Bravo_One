// Inventario: cinco huecos para armas y consumibles, y la munición por tipo.
import { WEAPONS, AMMO } from './weapons.js';

export const SLOTS = 5;

export const CONSUMABLES = {
  shield: { id: 'shield', name: 'Célula de escudo', short: 'Escudo', stack: 3, time: 2.0, amount: 25, stat: 'shield', cap: 100, model: 'pickup_shield' },
  med: { id: 'med', name: 'Kit de reparación', short: 'Reparación', stack: 3, time: 3.0, amount: 35, stat: 'health', cap: 100, model: 'pickup_med' },
};

export const weaponItem = (id, mag = WEAPONS[id].mag) => ({ type: 'weapon', id, def: WEAPONS[id], mag });
export const useItem = (id, count = 1) => ({ type: 'use', id, def: CONSUMABLES[id], count });

export class Inventory {
  constructor() {
    this.slots = new Array(SLOTS).fill(null);
    this.selected = 0;
    this.ammo = { light: 0, medium: 0, shells: 0, heavy: 0 };
  }

  get current() { return this.slots[this.selected]; }

  has(id) { return this.slots.some((s) => s && s.id === id); }

  firstFree() { return this.slots.indexOf(null); }

  // ¿Cabe sin soltar nada? Hueco libre o, para consumibles, una pila con sitio.
  fits(item) {
    if (item.type === 'use' && this.slots.some((s) => s && s.id === item.id && s.count < s.def.stack)) return true;
    return this.firstFree() >= 0;
  }

  // Guarda lo que quepa. Devuelve cuántas unidades se quedaron fuera (0 = todo dentro).
  add(item) {
    if (item.type === 'use') {
      let left = item.count;
      for (const s of this.slots) {
        if (!left || !s || s.id !== item.id) continue;
        const n = Math.min(left, s.def.stack - s.count);
        s.count += n; left -= n;
      }
      while (left > 0) {
        const i = this.firstFree();
        if (i < 0) break;
        const n = Math.min(left, item.def.stack);
        this.slots[i] = useItem(item.id, n);
        left -= n;
      }
      return left;
    }
    const i = this.firstFree();
    if (i < 0) return 1;
    this.slots[i] = item;
    return 0;
  }

  // Pone un objeto en el hueco y devuelve el que había.
  replace(index, item) {
    const old = this.slots[index];
    this.slots[index] = item;
    return old;
  }

  remove(index) { return this.replace(index, null); }

  swap(a, b) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= SLOTS || b >= SLOTS || a === b) return false;
    if (!this.slots[a] && !this.slots[b]) return false;
    const t = this.slots[a];
    this.slots[a] = this.slots[b];
    this.slots[b] = t;
    // Reordenar no equipa otro objeto ni recrea el arma: conserva cargador y pila.
    if (this.selected === a) this.selected = b;
    else if (this.selected === b) this.selected = a;
    return true;
  }

  // Gasta una unidad del consumible del hueco; el hueco se vacía al agotarse.
  consume(index) {
    const s = this.slots[index];
    if (!s || s.type !== 'use') return false;
    if (--s.count <= 0) this.slots[index] = null;
    return true;
  }

  // Suma munición respetando el máximo. Devuelve cuánta entró de verdad.
  addAmmo(type, amount) {
    const before = this.ammo[type];
    this.ammo[type] = Math.min(AMMO[type].max, before + amount);
    return this.ammo[type] - before;
  }

  // Siguiente hueco ocupado en la dirección dada (para la rueda del ratón).
  next(dir) {
    for (let k = 1; k <= SLOTS; k++) {
      const i = (((this.selected + dir * k) % SLOTS) + SLOTS) % SLOTS;
      if (this.slots[i]) return i;
    }
    return this.selected;
  }
}
