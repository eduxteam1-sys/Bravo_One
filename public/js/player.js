// Jugador: movimiento (correr, saltar, trepar, agacharse, deslizarse, volar),
// cámara, inventario, armas y construcción.
import * as THREE from 'three';
import { Body, moveBody, canFit, findLedge, MANTLE_MIN, STEP } from './physics.js';
import { Character, RIM_PLAYER } from './character.js';
import { WEAPONS, ORDER, movePenalty, spreadFor, braced, bloomPerShot, kickPerShot, SETTLE, SETTLE_CROUCH } from './weapons.js';
import { Inventory, SLOTS, CONSUMABLES, weaponItem } from './inventory.js';
import { clamp, damp, lerp, DIRS, ARENA } from './util.js';
import { shoot, spreadDir } from './combat.js';
import { COST } from './build.js';
import { DROP, newDrop, stepDrop } from './drop.js';
import { STAMINA, newStamina, spendStamina, stepStamina, fatigueOf, mantleCost } from './stamina.js';
import { CAM, shakeAt, baseFov, mouseScale, pitchSign, fovTarget, addKick, followHeight, stepDip, landDip } from './camera-math.js';
import { PLAYER_ACCENT, PLAYER_BODY, PLAYER_VISOR, glowLevel } from './palette.js';

const RUN = 5.6, SPRINT = 8.5, CROUCH = 2.9, ADS = 3.4, USING = 3.2;
const GRAV_UP = 24, GRAV_DOWN = 32, JUMP = 8.8;
const STAND_H = 1.8, CROUCH_H = 1.15;
const RUN_JUMP_SPEED = 6.4; // por encima, el salto es una zancada en carrera
const SLOT_KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'];
const NO_GAME_INPUT = Object.freeze({
  down: () => false, hit: () => false, moveAxes: () => ({ x: 0, z: 0 }),
  isFiring: () => false, hitFire: () => false, isAds: () => false,
  touchSprint: false, touchAds: false, touchDive: false, dx: 0, dy: 0, wheel: 0,
  mouse: Object.freeze([false, false, false]), mousePressed: Object.freeze([false, false, false]),
});
const playerInput = (game) => game.inventoryOpen ? NO_GAME_INPUT : game.input;
// Sonidos repartidos por la recarga: [fracción del tiempo, sonido].
const RELOAD_CUES = {
  shotgun: [[0.1, 'shell'], [0.28, 'shell'], [0.46, 'shell'], [0.64, 'shell'], [0.84, 'pump']],
  sniper: [[0.04, 'reloadOut'], [0.6, 'reloadIn'], [0.86, 'bolt']],
  default: [[0.02, 'reloadOut'], [0.68, 'reloadIn']],
};
const smooth = (t) => t * t * (3 - 2 * t);

const _dir = new THREE.Vector3(), _right = new THREE.Vector3(), _pivot = new THREE.Vector3();
const _shoulder = new THREE.Vector3(), _muzzle = new THREE.Vector3(), _d = new THREE.Vector3();
const _steer = { x: 0, z: 0, dive: 0, brake: false };
const _shake = { pitch: 0, yaw: 0, roll: 0, x: 0, y: 0 };
const _fov = { zoom: 0, scoped: false, sliding: false, sprinting: false, kick: 0, dip: 0, air: 0 };
// Estados que se pasan cada fotograma a la fatiga, la puntería y la animación:
// se reutilizan en vez de crear un objeto nuevo cada vez.
const _stam = { sprinting: false, grounded: true, crouching: false, speed: 0, busy: false };
const _aim = { ads: false, crouching: false, grounded: true, sliding: false, bloom: 0, moveSpread: 0, settled: false, fatigue: 0, speed: 0 };
const _pose = {
  speed: 0, fwd: 0, strafe: 0, grounded: true, crouch: false, slide: false, sprint: false, pitch: 0, kick: 0, reloadT: -1,
  build: false, vy: 0, jump: 0, climb: -1, fly: false, climbRise: 0, ads: false, drop: 0,
};

export class Player {
  constructor(game, spawn) {
    this.game = game;
    this.isPlayer = true;
    this.name = 'TÚ';
    this.body = new Body(spawn.x, spawn.y ?? game.world.groundHeight?.(spawn.x, spawn.z) ?? 0, spawn.z);
    this.yaw = Math.atan2(spawn.x, spawn.z); // mirando al centro del mapa
    this.pitch = 0;
    this.recoil = 0;
    this.shake = 0;
    this.health = 100;
    this.shield = 50;
    this.alive = true;
    this.kills = 0;
    this.mats = 150;

    // Empieza con un subfusil; el resto se encuentra en cápsulas y rivales.
    this.inv = new Inventory();
    this.inv.slots[0] = weaponItem('smg');
    this.inv.ammo.light = 84;
    this.cooldown = 0;
    this.reloading = false;
    this.reloadT = 0;
    this.reloadCues = [];
    this.followUp = null;   // sonido del cerrojo o la corredera tras disparar
    this.using = null;      // consumible en uso: { t, def }
    this.bloom = 0;
    this.moveSpread = 0;
    this.stillT = 0;
    this.kick = 0;
    this.ads = false;
    this.adsT = 0;
    this.scoped = false;
    this.spread = 1;
    this.braced = false;   // agachado y firme: la mira lo refleja

    this.buildType = null;
    this.buildCd = 0;

    this.crouching = false;
    this.touchCrouch = false;
    this.sliding = false;
    this.sprinting = false;
    this.slideT = 0;
    this.slideCd = 0;
    this.slideBuf = 0;
    this.jumpBuf = 0;
    this.coyote = 0;
    this.airT = 0;
    this.noSprint = 0;
    this.jumpKind = 0;     // 0 en el suelo o cayendo, 1 salto normal, 2 salto en carrera
    this.climb = null;     // trepando: { t, dur, x0, y0, z0, x1, y1, z1, box, fx, fz }
    this.climbCd = 0;
    this.flying = false;
    this.flySpeed = 30;
    this.dustT = 0;
    this.drop = null;      // lanzamiento inicial: { phase: 'fall' | 'brake', t, height, vyLand }
    this.thrustT = 0;
    this.stam = newStamina(); // fatiga: { value 0-100, delay, exhausted }
    this.ventT = 0;

    // El único cian de la isla (js/palette.js): los rivales brillan en tonos cálidos.
    this.char = new Character({ body: PLAYER_BODY, accent: PLAYER_ACCENT, visor: PLAYER_VISOR, assets: game.assets, rim: RIM_PLAYER });
    for (const id of ORDER) this.char.addGun(WEAPONS[id].kind);
    for (const id in CONSUMABLES) this.char.addHeld(id, CONSUMABLES[id].model, 0.26);
    this.syncHeld();
    game.scene.add(this.char.root);

    this.eyeH = 1.62;
    this.camDist = 3.5;
    this.camDir = new THREE.Vector3(0, 0, -1);
    this.aimOrigin = new THREE.Vector3();
    this.deadT = 0;
    this.deadD = 0;        // distancia de la cámara de derrota (se acorta ante un muro)
    // Cámara: hombro y altura amortiguados, pivote que sigue al cuerpo sin
    // tirones, golpe de campo de visión al disparar y hundimiento al aterrizar.
    this.camSide = 0.72; this.camLift = 0.22; this.camY = NaN;
    this.fovKick = 0;
    this.dip = { v: 0, x: 0 };
    this.jetT = 0;
  }

  // Arma en la mano, o null si el hueco está vacío o tiene un consumible.
  get weapon() {
    const it = this.inv.current;
    return it && it.type === 'weapon' ? it : null;
  }

  syncHeld() {
    const it = this.inv.current;
    this.char.setGun(it ? (it.type === 'weapon' ? it.def.kind : it.id) : null);
  }

  // Lo que hay en la mano ha cambiado: se cancela lo que estuviera haciendo.
  heldChanged(sound = true) {
    this.reloading = false;
    this.using = null;
    this.followUp = null;
    this.bloom = 0;
    this.cooldown = Math.max(this.cooldown, 0.22);
    this.syncHeld();
    if (sound) this.game.sfx.switchWeapon();
  }

  addShake(amount) { this.shake = Math.min(1, this.shake + amount); }

  setInventoryOpen(open) {
    if (!open) return;
    this.reloading = false; this.using = null; this.followUp = null;
    this.ads = this.scoped = this.sprinting = false; this.adsT = 0;
    this.buildType = null; this.jumpBuf = this.slideBuf = 0;
    this.touchCrouch = false;
    if (this.sliding) this.endSlide();
    this.body.vx = this.body.vz = 0;
    if (this.flying) this.body.vy = 0;
    this.game.build?.hideGhost();
    this.game.hud.prompt('');
  }

  setBuildType(type) {
    if (!this.game.build || !this.alive || this.drop || this.flying) return;
    this.buildType = type || null;
    if (this.buildType) {
      this.using = null;
      if (this.game.input) this.game.input.touchAds = false;
    }
  }

  moveInventoryItem(from, to) {
    if (!this.game.inventoryOpen || !this.alive || !this.inv.slots[from]) return false;
    if (!this.inv.swap(from, to)) return false;
    this.syncHeld();
    this.game.sfx.ui();
    return true;
  }

  update(dt) {
    if (!this.alive) { this.updateDeadCamera(dt); return; }
    const g = this.game, inp = playerInput(g), b = this.body, world = g.world;
    if (g.inventoryOpen) b.vx = b.vz = 0;

    if (inp.hit('KeyP') && !this.drop) this.toggleFly();

    // --- Mirar: con zoom la sensibilidad baja en la misma proporción ---
    const sens = mouseScale(g.settings, g.camera.fov, this.ads);
    this.yaw -= inp.dx * sens;
    this.pitch = clamp(this.pitch - inp.dy * sens * pitchSign(g.settings), -1.35, 1.35);
    const keyYaw = (inp.down('ArrowLeft') ? 1 : 0) - (inp.down('ArrowRight') ? 1 : 0);
    const keyPitch = (inp.down('ArrowUp') ? 1 : 0) - (inp.down('ArrowDown') ? 1 : 0);
    if (keyYaw) this.yaw += keyYaw * 2.4 * dt;
    if (keyPitch) this.pitch = clamp(this.pitch + keyPitch * 1.7 * dt * pitchSign(g.settings), -1.35, 1.35);
    this.recoil = damp(this.recoil, 0, 9, dt);
    this.shake = Math.max(0, this.shake - dt * 4);

    this.cooldown -= dt; this.buildCd -= dt; this.slideCd -= dt; this.noSprint -= dt;
    this.jumpBuf -= dt; this.slideBuf -= dt; this.coyote -= dt; this.climbCd -= dt;
    this.kick = Math.max(0, this.kick - dt * 9);
    this.fovKick = Math.max(0, this.fovKick - CAM.KICK_DECAY * dt);
    this.char.setGlow(glowLevel(this.health, g.time || 0, 0)); // las tiras de luz acusan el daño

    if (this.drop) { this.updateDrop(dt); return; }
    if (this.flying) { this.updateFly(dt); return; }

    // --- Dirección deseada (teclado + joystick táctil) ---
    const axes = inp.moveAxes ? inp.moveAxes() : {
      x: (inp.down('KeyD') ? 1 : 0) - (inp.down('KeyA') ? 1 : 0),
      z: (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0),
    };
    let ix = axes.x, iz = axes.z;
    const il = Math.hypot(ix, iz);
    if (il > 1) { ix /= il; iz /= il; }
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const wx = fx * iz + rx * ix, wz = fz * iz + rz * ix;
    if (inp.hit('VirtualCrouch')) {
      if (!this.sliding && b.grounded && this.slideCd <= 0 && Math.hypot(b.vx, b.vz) > 6.2 && !this.stam.exhausted) {
        this.touchCrouch = false;
      } else {
        this.touchCrouch = !this.touchCrouch;
      }
    }
    const crouchHeld = g.inventoryOpen ? this.crouching : (inp.down('KeyC') || inp.down('ControlLeft') || this.touchCrouch);
    const crouchHit = inp.hit('KeyC') || inp.hit('ControlLeft') || inp.hit('VirtualCrouch');
    const st = this.stam, tired = st.exhausted; // agotado: ni esprinta ni se desliza y salta menos
    const wantSprint = (inp.down('ShiftLeft') || inp.touchSprint) && iz > 0.1 && !this.ads && !this.using && this.noSprint <= 0 && !tired;
    if (wantSprint && this.touchCrouch && inp.touchSprint) this.touchCrouch = false;
    let speedH = Math.hypot(b.vx, b.vz);

    if (this.climb) this.stepClimb(dt);
    else {
      if (inp.hit('Space')) { this.jumpBuf = 0.13; this.touchCrouch = false; }
      if (crouchHit) this.slideBuf = 0.2;
      if (b.grounded) { this.coyote = 0.1; this.airT = 0; } else this.airT += dt;

      // --- Deslizamiento ---
      if (!this.sliding && this.slideBuf > 0 && b.grounded && this.slideCd <= 0 && speedH > 6.2 && !tired) {
        this.sliding = true;
        spendStamina(st, STAMINA.SLIDE);
        this.slideT = 0;
        this.slideBuf = 0;
        const s = Math.min(speedH + 3.4, 12.5) / speedH;
        b.vx *= s; b.vz *= s;
        g.sfx.slide();
      }
      if (this.sliding) {
        this.slideT += dt;
        let sp = Math.hypot(b.vx, b.vz) || 0.001;
        let dx = b.vx / sp, dz = b.vz / sp;
        if (il > 0) { // un poco de control de dirección
          dx += wx * 1.6 * dt; dz += wz * 1.6 * dt;
          const n = Math.hypot(dx, dz); dx /= n; dz /= n;
        }
        let acc = -6.5;
        if (b.ramp) { // cuesta abajo acelera, cuesta arriba frena
          const u = DIRS[b.ramp.dir];
          const run = b.ramp.dir % 2 === 0 ? b.ramp.x1 - b.ramp.x0 : b.ramp.z1 - b.ramp.z0;
          acc -= (dx * u.x + dz * u.z) * (b.ramp.rise / run) * 18;
        } else if (b.grounded && world.groundNormal && b.y <= world.groundHeight(b.x, b.z) + 0.1) {
          const normal = world.groundNormal(b.x, b.z);
          acc += (dx * normal.x + dz * normal.z) / Math.max(0.35, normal.y) * 18;
        }
        sp = clamp(sp + acc * dt, 0, 15);
        b.vx = dx * sp; b.vz = dz * sp;
        this.dustT -= dt;
        if (this.dustT <= 0 && b.grounded) { this.dustT = 0.05; g.fx.dust(b.x, b.y, b.z, world.surfaceAt(b), 2, 0.3); }
        if (sp < 3 || (!crouchHeld && this.slideT > 0.3) || this.airT > 0.15 || b.hitWall) this.endSlide();
      }

      // --- Agacharse / correr ---
      if (!this.sliding) {
        this.crouching = crouchHeld;
        if (!this.crouching && b.h < STAND_H && !canFit(b, world, STAND_H)) this.crouching = true; // no cabe de pie
        this.sprinting = wantSprint && !this.crouching && il > 0;
        let target = this.crouching ? CROUCH : this.ads ? ADS : this.sprinting ? SPRINT : RUN;
        if (this.using) target = Math.min(target, USING);
        if (b.grounded) {
          const tx = wx * target, tz = wz * target;
          const ex = tx - b.vx, ez = tz - b.vz, e = Math.hypot(ex, ez), a = (il > 0 ? 55 : 45) * dt;
          if (e <= a) { b.vx = tx; b.vz = tz; } else { b.vx += (ex / e) * a; b.vz += (ez / e) * a; }
        } else if (il > 0) {
          const cap = Math.max(speedH, target);
          b.vx += wx * 20 * dt; b.vz += wz * 20 * dt;
          const n = Math.hypot(b.vx, b.vz);
          if (n > cap) { b.vx *= cap / n; b.vz *= cap / n; }
        }
      } else this.sprinting = false;

      // --- Salto: normal si va andando, zancada si viene en carrera ---
      if (this.jumpBuf > 0 && this.coyote > 0 && canFit(b, world, STAND_H)) {
        if (this.sliding) this.endSlide();
        this.crouching = false;
        this.jumpKind = speedH > RUN_JUMP_SPEED ? 2 : 1;
        b.vy = JUMP * (tired ? STAMINA.WEAK_JUMP : 1);
        spendStamina(st, this.jumpKind === 2 ? STAMINA.RUN_JUMP : STAMINA.JUMP);
        b.grounded = false;
        this.jumpBuf = 0; this.coyote = 0;
        g.sfx.jump();
      }

      // --- Salto-trepar: en el aire y empujando hacia un borde al alcance ---
      if (!b.grounded && this.airT > 0.05 && this.climbCd <= 0 && iz > 0.1 && b.vy > -16) {
        const ledge = findLedge(world, b, fx, fz);
        // Un bordillo que también valdría como escalón solo se trepa si de verdad
        // va por el aire (salto o caída), no por un bote al correr cuesta abajo.
        if (ledge && (ledge.rise > STEP || this.airT > 0.12)) this.startClimb(ledge, fx, fz);
      }
    }

    if (!this.climb) {
      if (g.inventoryOpen) b.vx = b.vz = 0;
      b.h = this.crouching || this.sliding ? CROUCH_H : STAND_H;
      b.vy = Math.max(-45, b.vy - (b.vy > 0 ? GRAV_UP : GRAV_DOWN) * dt);
      const wasGrounded = b.grounded, vyIn = b.vy;
      moveBody(b, world, dt);
      if (b.grounded) this.jumpKind = 0;
      if (!wasGrounded && b.grounded && vyIn < -9) {
        const hard = Math.min(1, -vyIn / 22);
        g.sfx.land(hard);
        g.fx.dust(b.x, b.y, b.z, world.surfaceAt(b), 6 + Math.round(hard * 8), 0.7);
        this.addShake(hard * 0.25);
        landDip(this.dip, hard);
      }
    }
    speedH = Math.hypot(b.vx, b.vz);

    // --- Fatiga: al agotarse el reactor se sobrecalienta y suelta vapor por la espalda ---
    _stam.sprinting = this.sprinting && speedH > RUN + 0.5; _stam.grounded = b.grounded;
    _stam.crouching = this.crouching; _stam.speed = speedH; _stam.busy = !!this.climb || this.sliding;
    stepStamina(st, dt, _stam);
    if (st.exhausted && !tired) { g.sfx.overheat(); this.ventT = 0; g.hud.toast('Reactor sobrecalentado', 'warn'); }
    if (st.exhausted && (this.ventT -= dt) <= 0) {
      this.ventT = 0.07;
      const bx = b.x - fx * 0.32, bz = b.z - fz * 0.32, by = b.y + (this.crouching || this.sliding ? 0.8 : 1.3);
      for (let side = -1; side <= 1; side += 2) {
        g.fx.puff(bx + rx * side * 0.13, by, bz + rz * side * 0.13, -fx * 1.1 + rx * side * 0.5, 1.3 + Math.random() * 0.6, -fz * 1.1 + rz * side * 0.5, 0xf2f6ff, 0.12, 0.55 + Math.random() * 0.3, 0.42, 1.3);
      }
      if (Math.random() < 0.3) g.fx.spark(bx, by, bz, -fx * 1.5, 1.2, -fz * 1.5, 0xff7a3c, 0.05, 0.3, 4);
    }

    this.updateCamera(dt);
    this.updateAccuracy(dt, speedH);
    this.updateActions(dt);

    // --- Animación ---
    const ch = this.char, w = this.weapon;
    ch.root.position.set(b.x, b.y, b.z);
    ch.root.rotation.y = this.yaw;
    ch.root.visible = this.camDist > 0.75;
    const mvF = speedH > 0.1 ? (b.vx * fx + b.vz * fz) / speedH : 0;
    const mvS = speedH > 0.1 ? (b.vx * rx + b.vz * rz) / speedH : 0;
    const s = _pose;
    s.speed = speedH; s.fwd = mvF; s.strafe = mvS; s.grounded = b.grounded || this.airT < 0.08;
    s.crouch = this.crouching; s.slide = this.sliding; s.sprint = this.sprinting;
    s.pitch = this.pitch + this.recoil; s.kick = this.kick;
    s.reloadT = this.reloading && w ? this.reloadT / w.def.reload : -1; s.build = !!this.buildType;
    s.vy = b.vy; s.jump = this.jumpKind; s.climb = this.climb ? Math.min(1, this.climb.t) : -1; s.fly = false;
    s.climbRise = this.climb ? this.climb.rise : 0; s.ads = this.ads; s.drop = 0;
    ch.update(dt, s);
    if (ch.stepped) {
      const surface = world.surfaceAt(b);
      g.sfx.step(surface, this.crouching ? 0.45 : this.sprinting ? 1 : 0.8);
      // Polvo al esprintar; con lluvia cada paso salpica (FX.dust elige).
      if (this.sprinting || g.fx.wet > 0.15) g.fx.dust(b.x, b.y, b.z, surface, this.sprinting ? 2 : 1, 0.25);
    }
  }

  endSlide() {
    this.sliding = false;
    this.slideCd = 0.45;
  }

  // --- Salto-trepar ---------------------------------------------------------
  startClimb(ledge, fx, fz) {
    const b = this.body, high = clamp((ledge.rise - MANTLE_MIN) / 1.8, 0, 1);
    this.climb = {
      t: 0, dur: (0.26 + 0.28 * high) * (this.stam.exhausted ? STAMINA.SLOW_CLIMB : 1), rise: ledge.rise,
      x0: b.x, y0: b.y, z0: b.z, x1: ledge.x, y1: ledge.top, z1: ledge.z, box: ledge.box, fx, fz,
    };
    b.vx = b.vy = b.vz = 0;
    this.sliding = false; this.crouching = false; this.sprinting = false;
    this.using = null;
    this.jumpKind = 0;
    spendStamina(this.stam, mantleCost(high)); // agotado trepa igual, pero más despacio
    this.game.sfx.mantle();
  }

  // Sube primero y avanza después, como al auparse a un muro.
  stepClimb(dt) {
    const b = this.body, c = this.climb, world = this.game.world;
    if (!world.boxes.includes(c.box)) { this.climb = null; return; } // el apoyo ya no existe
    c.t += dt / c.dur;
    const t = Math.min(1, c.t);
    const up = smooth(clamp(t / 0.62, 0, 1)), forward = smooth(clamp((t - 0.42) / 0.58, 0, 1));
    b.x = lerp(c.x0, c.x1, forward); b.y = lerp(c.y0, c.y1, up); b.z = lerp(c.z0, c.z1, forward);
    b.vx = b.vy = b.vz = 0;
    b.grounded = false;
    this.airT = 0;
    if (t >= 1) {
      this.climb = null;
      this.climbCd = 0.3;
      b.grounded = true;
      b.vx = c.fx * 2.6; b.vz = c.fz * 2.6;
      this.crouching = !canFit(b, world, STAND_H);
      b.h = this.crouching ? CROUCH_H : STAND_H;
      this.game.fx.dust(b.x, b.y, b.z, world.surfaceAt(b), 4, 0.4);
    }
  }

  // --- Lanzamiento inicial ---------------------------------------------------
  // Empieza en el aire sobre (x, z), en caída libre y mirando a la isla.
  startDrop(x, y, z) {
    const b = this.body;
    b.x = x; b.y = y; b.z = z;
    b.vx = b.vy = b.vz = 0;
    b.grounded = false; b.ramp = null; b.support = null;
    this.drop = newDrop();
    this.drop.height = y;
    this.pitch = -0.55;
    this.airT = 1;
    this.thrustT = 0;
    this.game.hud.prompt(''); // en el aire no hay nada que recoger
  }

  // WASD dirige, mirar abajo o Mayús pica, y el propulsor frena solo cerca del
  // suelo (Espacio lo enciende antes). Sin armas, sin construir y sin recoger nada.
  updateDrop(dt) {
    const g = this.game, inp = playerInput(g), b = this.body, d = this.drop, ch = this.char;
    const axes = inp.moveAxes ? inp.moveAxes() : {
      x: (inp.down('KeyD') ? 1 : 0) - (inp.down('KeyA') ? 1 : 0),
      z: (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0),
    };
    let ix = axes.x, iz = axes.z;
    const il = Math.hypot(ix, iz);
    if (il > 1) { ix /= il; iz /= il; }
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    _steer.x = fx * iz + rx * ix; _steer.z = fz * iz + rz * ix;
    _steer.dive = (inp.down('ShiftLeft') || inp.touchDive) ? 1 : clamp((-this.pitch - 0.45) / 0.7, 0, 1);
    _steer.brake = inp.hit('Space');
    if (_steer.brake && inp.touchDive) inp.touchDive = false;
    const falling = d.phase === 'fall';
    const landed = stepDrop(b, d, g.world, dt, _steer);
    const speed = Math.hypot(b.vx, b.vy, b.vz);

    if (d.phase === 'brake') {
      // El propulsor ruge mientras frena y deja una estela de brasas.
      if (falling) { this.thrustT = 0; this.addShake(0.2); }
      if ((this.thrustT -= dt) <= 0) { this.thrustT = 1.7; g.sfx.thruster(1); }
      g.fx.spark(b.x - fx * 0.25, b.y + 0.9, b.z - fz * 0.25, (Math.random() - 0.5) * 2, -6 - Math.random() * 4, (Math.random() - 0.5) * 2, PLAYER_ACCENT, 0.09, 0.3, 0);
      // Las llamas alumbran al androide y lo que tenga cerca; en la lluvia dejan vapor.
      if ((this.jetT -= dt) <= 0) {
        this.jetT = 0.07;
        g.fx.flashLight?.(b.x - fx * 0.45, b.y + 0.8, b.z - fz * 0.45, PLAYER_ACCENT, 4.5, 0.16, 10);
        if (g.fx.wet > 0.15) g.fx.puff?.(b.x - fx * 0.3, b.y + 0.4, b.z - fz * 0.3, (Math.random() - 0.5) * 1.5, -2, (Math.random() - 0.5) * 1.5, 0xdfe8f2, 0.3, 0.7, 0.22, 1.6);
      }
    }
    g.sfx.windFall(landed ? 0 : Math.round(clamp(speed / DROP.DIVE_VY, 0.2, 1) * 20) / 20);

    if (landed) {
      const hard = clamp(-d.vyLand / 12, 0.5, 1);
      this.drop = null;
      if (g.input) g.input.touchDive = false;
      this.airT = 0; this.jumpKind = 0; this.coyote = 0; this.jumpBuf = 0;
      g.sfx.landHeavy(hard);
      g.fx.dust(b.x, b.y, b.z, g.world.surfaceAt(b), 18, 1.6);
      g.fx.ring(b.x, b.y, b.z, PLAYER_ACCENT, 4.5, 0.5);
      g.fx.ring(b.x, b.y, b.z, 0xdffcf6, 7, 0.7, 0.8, 1, 0.08, 0.12);
      this.addShake(0.3 * hard);
      landDip(this.dip, 1);
      if (g.hud.banner) g.hud.banner('EN TIERRA', 'La tormenta empieza a contar', 'info', 2.6);
      else g.hud.toast('En tierra: la tormenta empieza a contar');
    }

    this.updateCamera(dt);
    ch.root.position.set(b.x, b.y, b.z);
    ch.root.rotation.y = this.yaw;
    ch.root.visible = true;
    const s = _pose;
    s.speed = s.fwd = s.strafe = s.pitch = s.kick = s.jump = s.climbRise = 0;
    s.crouch = s.slide = s.sprint = s.build = s.fly = s.ads = false;
    s.grounded = landed; s.reloadT = -1; s.climb = -1; s.vy = Math.max(b.vy, -8.8);
    s.drop = landed ? 0 : d.phase === 'brake' ? 2 : 1;
    ch.update(dt, s);
  }

  // --- Modo vuelo (P): inspección libre de la isla ---------------------------
  toggleFly() {
    const g = this.game, b = this.body;
    this.flying = !this.flying;
    if (this.flying) {
      this.sliding = this.crouching = this.sprinting = false;
      this.climb = null; this.reloading = false; this.using = null; this.buildType = null;
      this.ads = this.scoped = false;
      b.vx = b.vy = b.vz = 0;
      b.h = STAND_H;
      if (g.build) g.build.hideGhost();
      g.hud.prompt('');
    } else {
      b.vy = 0;
      b.grounded = false;
      this.airT = 0.2;
    }
    g.sfx.ui();
  }

  updateFly(dt) {
    const g = this.game, inp = playerInput(g), b = this.body;
    if (inp.wheel) this.flySpeed = clamp(this.flySpeed * (inp.wheel < 0 ? 1.25 : 0.8), 4, 320);
    const cy = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cy, fy = Math.sin(this.pitch), fz = -Math.cos(this.yaw) * cy;
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const axes = inp.moveAxes ? inp.moveAxes() : {
      x: (inp.down('KeyD') ? 1 : 0) - (inp.down('KeyA') ? 1 : 0),
      z: (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0),
    };
    const ix = axes.x;
    const iz = axes.z;
    const iy = (inp.down('Space') ? 1 : 0) - (inp.down('KeyC') || inp.down('ControlLeft') ? 1 : 0);
    const sp = this.flySpeed * (inp.down('ShiftLeft') ? 3 : 1);
    b.vx = damp(b.vx, (fx * iz + rx * ix) * sp, 9, dt);
    b.vy = damp(b.vy, (fy * iz + iy) * sp, 9, dt);
    b.vz = damp(b.vz, (fz * iz + rz * ix) * sp, 9, dt);
    b.x = clamp(b.x + b.vx * dt, -ARENA - 120, ARENA + 120);
    b.z = clamp(b.z + b.vz * dt, -ARENA - 120, ARENA + 120);
    // Atraviesa construcciones, pero no se hunde en el terreno ni en el mar.
    b.y = clamp(b.y + b.vy * dt, Math.max(0.6, g.world.groundHeight(b.x, b.z)) + 0.05, 400);
    b.grounded = false; b.ramp = null; b.support = null;
    this.airT = 1;

    this.updateCamera(dt);
    const speed = Math.hypot(b.vx, b.vy, b.vz), ch = this.char;
    ch.root.position.set(b.x, b.y, b.z);
    ch.root.rotation.y = this.yaw;
    ch.root.visible = true;
    const s = _pose;
    s.speed = Math.min(speed, 8.5); s.fwd = 1; s.strafe = s.kick = s.vy = s.climbRise = s.drop = 0;
    s.grounded = s.crouch = s.slide = s.build = s.ads = false; s.sprint = speed > 12;
    s.pitch = this.pitch; s.reloadT = -1; s.jump = 2; s.climb = -1; s.fly = true;
    ch.update(dt, s);
  }

  updateCamera(dt) {
    const g = this.game, b = this.body, cam = g.camera, world = g.world, w = this.weapon;
    this.eyeH = damp(this.eyeH, this.sliding ? 0.95 : this.crouching ? 1.15 : 1.62, 12, dt);
    // Sacudida: ruido suave que decae, no un temblor aleatorio por fotograma.
    const sh = shakeAt(_shake, g.time || 0, this.shake);
    const vp = clamp(this.pitch + this.recoil + sh.pitch, -1.45, 1.45), cy = Math.cos(vp);
    const yaw = this.yaw + sh.yaw;
    _dir.set(-Math.sin(yaw) * cy, Math.sin(vp), -Math.cos(yaw) * cy);
    _right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    const scoped = this.scoped;
    // Hombro y altura cambian con suavidad al apuntar; la mira telescópica entra más deprisa.
    const side = this.camSide = damp(this.camSide, scoped ? 0 : this.ads ? 0.85 : 0.72, scoped ? 26 : CAM.SIDE, dt);
    const lift = this.camLift = damp(this.camLift, scoped ? 0.02 : 0.22, scoped ? 26 : CAM.LIFT, dt);
    // En la caída la cámara se aleja; cerca del suelo vuelve a tener en cuenta los obstáculos.
    const drop = this.drop, aerial = this.flying || (!!drop && drop.height > 10);
    const want = drop ? (drop.phase === 'fall' ? 8.5 : 6) : this.flying ? 5.6 : scoped ? 0 : this.ads ? 2.3 : this.buildType ? 4.3 : this.sliding ? 3.9 : 3.5;
    // El pivote sigue al cuerpo: un bordillo o un escalón no dan un tirón; trepar,
    // caer del cielo o volar lo llevan pegado.
    this.camY = this.climb || drop || this.flying ? b.y : followHeight(this.camY, b.y, b.grounded, dt);
    const dip = stepDip(this.dip, dt);
    _pivot.set(b.x, this.camY + this.eyeH - dip, b.z);

    // Hombro: no atravesar paredes hacia el lado.
    let s = side;
    if (!aerial && side > 0.02) {
      const hs = world.raycast(_pivot.x, _pivot.y, _pivot.z, _right.x, 0, _right.z, side + 0.25);
      if (hs) s = Math.max(0, hs.t - 0.25);
    }
    _shoulder.copy(_pivot).addScaledVector(_right, s);
    _shoulder.y += lift;

    // Hacia atrás: acercar la cámara si hay algo detrás (en vuelo no hay obstáculos).
    let maxD = want;
    if (!aerial && want > 0) {
      const hb = world.raycast(_shoulder.x, _shoulder.y, _shoulder.z, -_dir.x, -_dir.y, -_dir.z, want + 0.3);
      if (hb) maxD = Math.max(0.3, hb.t - 0.3);
    }
    this.camDist = maxD < this.camDist ? damp(this.camDist, maxD, scoped ? 22 : 60, dt) : damp(this.camDist, maxD, 8, dt);
    cam.position.copy(_shoulder).addScaledVector(_dir, -this.camDist);
    // El golpe también desplaza un poco la cámara (nunca con la mira puesta).
    if (!scoped && this.camDist > 0.6) { cam.position.addScaledVector(_right, sh.x); cam.position.y += sh.y; }
    cam.rotation.set(vp, yaw, sh.roll, 'YXZ');

    // Campo de visión: el elegido en los ajustes, más carrera, deslizamiento,
    // golpe del disparo y hundimiento del aterrizaje; el zoom lo pone el arma.
    const f = _fov, speed = drop || this.flying ? Math.hypot(b.vx, b.vy, b.vz) : 0;
    f.air = drop ? Math.min(14, speed * 0.3) : this.flying ? Math.min(16, speed * 0.12) : 0;
    f.zoom = this.ads && w ? w.def.zoom : 0; f.scoped = !!(w && w.def.scope);
    f.sliding = this.sliding; f.sprinting = this.sprinting; f.kick = this.fovKick; f.dip = dip / CAM.DIP_MAX;
    const fov = fovTarget(baseFov(g.settings), f);
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov = damp(cam.fov, fov, scoped ? 16 : this.fovKick > 0.3 ? 22 : 10, dt); cam.updateProjectionMatrix(); }

    this.camDir.copy(_dir);
    this.aimOrigin.copy(cam.position).addScaledVector(_dir, this.camDist);
  }

  // Derrotado: la cámara gira despacio alrededor de donde cayó, sin meterse en los muros.
  updateDeadCamera(dt) {
    this.deadT += dt;
    const g = this.game, cam = g.camera, b = this.body, a = this.yaw + this.deadT * 0.25;
    const tx = b.x, ty = b.y + 1.2, tz = b.z, len = Math.hypot(7, 3.3);
    const dx = Math.sin(a) * 7 / len, dy = 3.3 / len, dz = Math.cos(a) * 7 / len;
    const hit = g.world.raycast ? g.world.raycast(tx, ty, tz, dx, dy, dz, len + 0.4) : null;
    const want = hit ? Math.max(1.2, hit.t - 0.4) : len;
    this.deadD = this.deadD > 0 ? damp(this.deadD, want, want < this.deadD ? 30 : 3, dt) : want;
    cam.position.set(tx + dx * this.deadD, ty + dy * this.deadD, tz + dz * this.deadD);
    cam.lookAt(b.x, b.y + 1, b.z);
    const fov = baseFov(g.settings);
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov = fov; cam.updateProjectionMatrix(); }
  }

  // Precisión: el movimiento abre la mira de forma gradual y quedarse quieto la cierra.
  updateAccuracy(dt, speedH) {
    const b = this.body, w = this.weapon;
    if (!w) { this.spread = 0.6; this.bloom = 0; this.braced = false; return; }
    const def = w.def, grounded = b.grounded || this.airT < 0.08;
    this.stillT = grounded && speedH < 0.6 && !this.sliding ? this.stillT + dt : 0;
    const a = _aim;
    a.ads = this.ads; a.crouching = this.crouching; a.grounded = grounded; a.sliding = this.sliding; a.speed = speedH;
    const target = this.climb ? def.air : movePenalty(def, a);
    this.moveSpread = damp(this.moveSpread, target, target > this.moveSpread ? 16 : 7, dt);
    this.bloom = Math.max(0, this.bloom - def.recover * dt);
    this.braced = braced(a) && !this.climb;
    a.bloom = this.bloom; a.moveSpread = this.moveSpread;
    a.settled = this.stillT > (this.crouching ? SETTLE_CROUCH : SETTLE); // agachado se asienta antes
    a.fatigue = fatigueOf(this.stam); // sin aliento el arma tiembla
    this.spread = spreadFor(def, a);
  }

  select(i) {
    if (i === this.inv.selected && !this.buildType) return;
    this.buildType = null;
    if (i !== this.inv.selected) {
      this.inv.selected = i;
      this.heldChanged();
    }
  }

  // Suelta delante lo que lleva en la mano.
  dropCurrent(allowInBag = false) {
    if (this.game.inventoryOpen && !allowInBag) return;
    const g = this.game, b = this.body, it = this.inv.current;
    if (!it) { g.sfx.deny(); return; }
    this.inv.remove(this.inv.selected);
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    g.items.drop({ kind: it.type, item: it }, b.x + fx * 1.3, b.y, b.z + fz * 1.3, { manual: true });
    this.inv.selected = this.inv.next(1);
    this.heldChanged(false);
    g.sfx.drop();
  }

  startReload() {
    if (this.game.inventoryOpen) return;
    const w = this.weapon;
    if (!w || this.reloading || w.mag >= w.def.mag || this.inv.ammo[w.def.ammo] <= 0) return;
    this.reloading = true;
    this.reloadT = 0;
    this.reloadCues = [...(RELOAD_CUES[w.def.kind] || RELOAD_CUES.default)];
  }

  updateActions(dt) {
    const g = this.game, inp = g.input, b = this.body;
    if (g.inventoryOpen) { g.hud.prompt(''); return; }
    const busy = !!this.climb;

    // --- En partida, 1-5 y rueda eligen; el panel gestiona la reorganización ---
    for (let i = 0; i < SLOTS; i++) {
      if (!inp.hit(SLOT_KEYS[i])) continue;
      this.select(i);
    }
    if (inp.wheel) this.select(this.inv.next(inp.wheel > 0 ? 1 : -1));
    if (inp.hit('KeyG')) this.dropCurrent();
    if (g.build) {
      if (inp.hit('KeyQ')) this.setBuildType('wall');
      if (inp.hit('KeyF')) this.setBuildType('ramp');
      if (inp.hit('KeyZ')) this.setBuildType('floor');
      if (this.buildType && inp.mousePressed[2]) this.buildType = null;
    }
    if (this.buildType) this.using = null;

    const w = this.weapon, def = w ? w.def : null, cur = this.inv.current;
    const fireHeld = inp.isFiring ? inp.isFiring() : inp.mouse[0];
    const fireHit = inp.hitFire ? inp.hitFire() : inp.mousePressed[0];
    const adsHeld = inp.isAds ? inp.isAds() : inp.mouse[2];
    this.ads = adsHeld && !!w && !this.buildType && !this.sliding && !busy;
    if (!w || this.buildType) inp.touchAds = false;
    this.adsT = this.ads ? this.adsT + dt : 0;
    this.scoped = this.ads && !!def.scope && this.adsT > 0.14;

    // --- Recarga (sigue aunque se construya) ---
    if (this.reloading && w) {
      this.reloadT += dt;
      while (this.reloadCues.length && this.reloadT >= this.reloadCues[0][0] * def.reload) g.sfx[this.reloadCues.shift()[1]]();
      if (this.reloadT >= def.reload) {
        const n = Math.min(def.mag - w.mag, this.inv.ammo[def.ammo]);
        w.mag += n;
        this.inv.ammo[def.ammo] -= n;
        this.reloading = false;
      }
    }
    // Cerrojo o corredera después de cada disparo.
    if (this.followUp) {
      this.followUp.t -= dt;
      if (this.followUp.t <= 0) { g.sfx[this.followUp.sound](); this.followUp = null; }
    }

    // --- Interacción: cápsulas y objetos que piden la tecla E / botón táctil ---
    const pod = g.items.nearestPod(b), loot = g.items.nearestLoot(b, this.inv);
    const podD = pod ? Math.hypot(pod.x - b.x, pod.z - b.z) : 99;
    const lootD = loot ? Math.hypot(loot.x - b.x, loot.z - b.z) : 99;
    const useTouchLabel = !!inp.touchMode;
    if (loot && lootD <= podD) {
      const full = this.inv.firstFree() < 0;
      const actionText = full && cur
        ? `Cambiar ${cur.def.short} por ${loot.item.def.name}`
        : `Recoger ${loot.item.def.name}`;
      g.hud.prompt(useTouchLabel ? actionText : `<kbd>E</kbd> ${actionText}`, actionText);
      if (inp.hit('KeyE')) g.items.take(loot);
    } else if (pod) {
      const actionText = 'Abrir cápsula de suministro';
      g.hud.prompt(useTouchLabel ? actionText : `<kbd>E</kbd> ${actionText}`, 'Abrir cápsula');
      if (inp.hit('KeyE')) g.items.openPod(pod);
    } else g.hud.prompt('', '');

    // --- Construcción ---
    if (this.buildType) {
      const pl = g.build.computePlacement(this.buildType, b.x, b.y, b.z, this.yaw, this.pitch, b.ramp);
      const ok = pl.valid && this.mats >= COST && !busy;
      g.build.showGhost(pl, ok);
      if ((fireHeld || inp.hit('VirtualPlace')) && ok && this.buildCd <= 0) {
        g.build.place(pl, this);
        this.mats -= COST;
        this.buildCd = 0.12;
      }
      return;
    }
    if (g.build) g.build.hideGhost();
    if (busy) return;

    // --- Consumible en la mano: clic/disparo para usarlo, clic derecho cancela ---
    if (cur && cur.type === 'use') {
      const use = cur.def;
      if (this.using) {
        this.using.t += dt;
        if (inp.mousePressed[2] || inp.hit('VirtualCancel')) this.using = null;
        else if (this.using.t >= use.time) {
          this[use.stat] = Math.min(use.cap, this[use.stat] + use.amount);
          this.inv.consume(this.inv.selected);
          this.using = null;
          g.hud.toast(`+${use.amount} ${use.stat === 'shield' ? 'Escudo' : 'Integridad'}`);
          g.fx.sparkle(b.x, b.y + 1.1, b.z, use.stat === 'shield' ? 0x5ab8ff : 0x3ddc84, 14);
          if (use.stat === 'shield') { g.fx.shieldPulse?.(this); g.hud.shieldUp?.(); }
          if (!this.inv.current) { this.inv.selected = this.inv.next(1); this.heldChanged(false); }
        }
      } else if (fireHeld) {
        if (this[use.stat] >= use.cap) {
          if (fireHit) { g.hud.toast(`${use.stat === 'shield' ? 'Escudo' : 'Integridad'} al máximo`); g.sfx.deny(); }
        } else {
          this.using = { t: 0, def: use };
          g.sfx.use(use.id);
        }
      }
      return;
    }
    this.using = null;
    if (!w) return;

    // --- Disparo y recarga ---
    if (inp.hit('KeyR')) this.startReload();
    if (fireHeld && this.cooldown <= 0 && !this.reloading) {
      if (w.mag > 0) this.fire(w, def);
      else if (this.inv.ammo[def.ammo] > 0) this.startReload();
      else if (fireHit) g.sfx.dry();
    }
  }

  fire(w, def) {
    const g = this.game;
    w.mag--;
    this.cooldown = def.interval;
    this.noSprint = 0.25;
    this.char.muzzleWorld(_muzzle);
    for (let i = 0; i < def.pellets; i++) {
      spreadDir(this.camDir, this.spread, _d);
      shoot(g, this, this.aimOrigin, _d, def, _muzzle, 1);
    }
    // Agachado y firme el arma se calienta menos y cabecea menos.
    const stance = { ads: this.ads, crouching: this.crouching, grounded: this.body.grounded, sliding: this.sliding };
    const kick = kickPerShot(def, stance), steady = kick / kickPerShot(def, { ads: this.ads });
    this.bloom = Math.min(def.bloomMax, this.bloom + bloomPerShot(def, stance));
    this.recoil += kick;
    this.yaw += (Math.random() - 0.5) * def.kick * 0.5 * steady;
    this.kick = 1;
    this.fovKick = addKick(this.fovKick, def.kick * steady);
    this.addShake(def.kick * 5 * steady);
    this.char.flash();
    // Las armas gordas dan además un golpe de color en la imagen.
    if ((def.kind === 'shotgun' || def.kind === 'sniper') && g.pulse !== undefined) g.pulse = Math.min(1, g.pulse + 0.14);
    g.fx.muzzle(_muzzle, this.camDir, def.kind, true);
    g.fx.casing(_muzzle, this.camDir, def.kind);
    g.sfx.shot(def.kind, 1);
    if (def.kind === 'shotgun') this.followUp = { t: 0.32, sound: 'pump' };
    else if (def.kind === 'sniper') this.followUp = { t: 0.45, sound: 'bolt' };
    if (w.mag === 0 && this.inv.ammo[def.ammo] > 0) this.startReload();
  }

  die() {
    const b = this.body;
    this.char.root.visible = false;
    this.game.fx.explosion?.(b.x, b.y + 1, b.z, PLAYER_ACCENT);
    this.flying = false;
    this.drop = null;
    this.scoped = this.ads = false;
    this.using = null;
    if (this.game.build) this.game.build.hideGhost();
  }
}
