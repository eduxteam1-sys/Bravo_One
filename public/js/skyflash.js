// Relámpagos en el cielo: un destello doble cada 7–18 s que ilumina nubes,
// luz ambiente y sombras un instante, y su trueno, que llega después según lo
// lejos que haya caído. Lógica pura: no toca la escena ni el audio.

export const FLASH = { MIN_GAP: 7, MAX_GAP: 18, NEAR: 500, FAR: 2600, SOUND_SPEED: 343 };

// Envolvente del destello: [segundo, nivel]. Dos pulsos y una caída suave;
// nunca hay un fotograma en blanco puro ni parpadeo rápido sostenido.
const ENVELOPE = [[0, 0], [0.05, 1], [0.13, 0.22], [0.2, 0.75], [0.34, 0.3], [0.7, 0]];
export const FLASH_LENGTH = ENVELOPE[ENVELOPE.length - 1][0];

export function flashLevel(t) {
  if (!(t > 0) || t >= FLASH_LENGTH) return 0;
  for (let i = 1; i < ENVELOPE.length; i++) {
    const [t1, v1] = ENVELOPE[i];
    if (t <= t1) {
      const [t0, v0] = ENVELOPE[i - 1];
      return v0 + (v1 - v0) * ((t - t0) / (t1 - t0));
    }
  }
  return 0;
}

export function flashDelay(random = Math.random()) {
  const r = Number.isFinite(random) ? Math.max(0, Math.min(1, random)) : 0.5;
  return FLASH.MIN_GAP + r * (FLASH.MAX_GAP - FLASH.MIN_GAP);
}

export class SkyFlash {
  constructor(random = Math.random) {
    this.random = random;
    this.wait = 4 + flashDelay(random()) * 0.5; // el primero no tarda tanto
    this.clock = -1;      // segundos desde que empezó el destello; < 0: ninguno en curso
    this.level = 0;       // 0..1, brillo actual
    this.dirX = 1; this.dirZ = 0; // acimut del destello
    this.distance = 0;    // m hasta donde cayó
    this.started = false; // true solo el fotograma en que empieza un destello
    this.thunder = 0;     // > 0 solo el fotograma en que llega el trueno: su volumen 0..1
    this.thunderIn = -1;  // s que faltan para el trueno pendiente
    this.thunderVol = 0;
  }

  // `active`: 0..1, cuánta tormenta eléctrica hay (lluvia). Sin lluvia no hay relámpagos.
  update(dt, active = 1) {
    this.started = false;
    this.thunder = 0;
    if (!(dt > 0) || !Number.isFinite(dt)) return this;
    if (this.thunderIn >= 0) {
      this.thunderIn -= dt;
      if (this.thunderIn < 0) this.thunder = this.thunderVol;
    }
    if (this.clock >= 0) {
      this.clock += dt;
      this.level = flashLevel(this.clock);
      if (this.clock >= FLASH_LENGTH) { this.clock = -1; this.level = 0; }
    }
    this.wait -= dt;
    if (this.wait <= 0 && this.clock < 0) {
      this.wait = flashDelay(this.random());
      if (active > 0.15) {
        const angle = this.random() * Math.PI * 2, near = this.random();
        this.dirX = Math.cos(angle); this.dirZ = Math.sin(angle);
        this.distance = FLASH.NEAR + near * near * (FLASH.FAR - FLASH.NEAR);
        this.clock = 0;
        this.started = true;
        // Solo se guarda un trueno pendiente: el de un destello nuevo sustituye al anterior.
        this.thunderIn = this.distance / FLASH.SOUND_SPEED;
        this.thunderVol = Math.max(0.3, Math.min(1, 1.05 - this.distance / FLASH.FAR * 0.7));
      }
    }
    return this;
  }
}
