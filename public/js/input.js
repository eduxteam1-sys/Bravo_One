// Teclado, ratón y controles táctiles para navegador de escritorio y móvil.
// `pressed` / `mousePressed` / `virtualPressed` solo duran un fotograma.
const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'KeyC', 'ControlLeft', 'KeyR', 'KeyE',
  'KeyQ', 'KeyF', 'KeyZ', 'KeyG', 'KeyP', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Tab',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
]);

// La entrada sin aceleración evita los saltos que puede producir el cursor
// del sistema al recentrarse. Algunos navegadores solo admiten captura normal.
export async function requestGamePointerLock(target) {
  try {
    await target.requestPointerLock({ unadjustedMovement: true });
  } catch (error) {
    if (error.name !== 'NotSupportedError') throw error;
    await target.requestPointerLock();
  }
}

export class Input {
  constructor() {
    this.keys = new Set();
    this.pressed = new Set();
    this.virtualDown = new Set();
    this.virtualPressed = new Set();
    this.mouse = [false, false, false];
    this.mousePressed = [false, false, false];
    this.touchFire = false;
    this.touchFirePressed = false;
    this.touchAds = false;
    this.touchMoveX = 0;
    this.touchMoveZ = 0;
    this.touchSprint = false;
    this.touchDive = false;
    this.touchMode = false;
    this.dx = 0;
    this.dy = 0;
    this.wheel = 0;
    this.enabled = false;
    this.gameplayBlocked = false;
    this.locked = false;
    this.freeLook = false;
    this.skipMotion = false;

    addEventListener('keydown', (e) => {
      if (!this.enabled || this.gameplayBlocked) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('mousedown', (e) => {
      if (!this.enabled || this.gameplayBlocked || !(this.locked || this.freeLook) || e.button > 2) return;
      this.mouse[e.button] = true;
      this.mousePressed[e.button] = true;
    });
    addEventListener('mouseup', (e) => {
      if (e.button <= 2) this.mouse[e.button] = false;
    });
    addEventListener('mousemove', (e) => {
      if (!this.enabled || this.gameplayBlocked || !(this.locked || this.freeLook)) return;
      const dx = e.movementX, dy = e.movementY;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      if (this.skipMotion) {
        this.skipMotion = false;
        return;
      }
      if (Math.hypot(dx, dy) > 350) return;
      this.dx += dx;
      this.dy += dy;
    });
    addEventListener('wheel', (e) => {
      if (this.enabled && !this.gameplayBlocked) this.wheel += Math.sign(e.deltaY);
    }, { passive: true });
    addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('blur', () => this.clear());
  }

  down(code) { return this.keys.has(code) || this.virtualDown.has(code); }
  hit(code) { return this.pressed.has(code) || this.virtualPressed.has(code); }

  moveAxes() {
    let x = (this.down('KeyD') ? 1 : 0) - (this.down('KeyA') ? 1 : 0) + this.touchMoveX;
    let z = (this.down('KeyW') ? 1 : 0) - (this.down('KeyS') ? 1 : 0) + this.touchMoveZ;
    const len = Math.hypot(x, z);
    if (len > 1) { x /= len; z /= len; }
    return { x, z };
  }

  isFiring() { return this.mouse[0] || this.touchFire; }
  hitFire() { return this.mousePressed[0] || this.touchFirePressed; }
  isAds() { return this.mouse[2] || this.touchAds; }

  setTouchFire(active) {
    active = !!active;
    if (active && !this.touchFire) this.touchFirePressed = true;
    this.touchFire = active;
  }

  pressVirtual(code) {
    if (!this.enabled || this.gameplayBlocked) return;
    if (!this.virtualDown.has(code)) this.virtualPressed.add(code);
    this.virtualDown.add(code);
  }

  releaseVirtual(code) {
    this.virtualDown.delete(code);
  }

  tapVirtual(code) {
    if (!this.enabled || this.gameplayBlocked) return;
    this.virtualPressed.add(code);
  }

  addLookDelta(dx, dy) {
    if (!this.enabled || this.gameplayBlocked) return;
    if (Number.isFinite(dx)) this.dx += dx;
    if (Number.isFinite(dy)) this.dy += dy;
  }

  setGameplayBlocked(blocked) {
    this.gameplayBlocked = !!blocked;
    this.clear();
  }

  setLocked(locked) {
    if (this.locked === locked) return;
    this.locked = locked;
    this.clear();
  }

  clear() {
    this.keys.clear();
    this.pressed.clear();
    this.virtualDown.clear();
    this.virtualPressed.clear();
    this.mouse.fill(false);
    this.mousePressed.fill(false);
    this.touchFire = false;
    this.touchFirePressed = false;
    this.touchAds = false;
    this.touchMoveX = 0;
    this.touchMoveZ = 0;
    this.touchSprint = false;
    this.touchDive = false;
    this.dx = this.dy = this.wheel = 0;
    this.skipMotion = this.locked;
  }

  endFrame() {
    this.pressed.clear();
    this.virtualPressed.clear();
    this.mousePressed.fill(false);
    this.touchFirePressed = false;
    this.dx = this.dy = this.wheel = 0;
  }
}
