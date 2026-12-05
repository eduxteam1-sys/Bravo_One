// Interfaz en pantalla.
import { ARENA } from './util.js';
import { onMinimap } from './cull.js';
import { biomeAt, biomeColor, heightAt, isLand } from './terrain.js';
import { AMMO } from './weapons.js';
import { SLOTS } from './inventory.js';
import { ITEM_COLOR } from './items.js';
import { DROP, brakeHeight } from './drop.js';
import { PHASES } from './zone.js';
import { PLAYERS } from './util.js';
import { heading, compassMarks, clock, safeDistance, phaseLeft, nearestOnCircle, placeLabels, streakLabel } from './hudlogic.js';
import { HUD_ITEM_LABELS, HUD_LAYOUT_DEFAULTS, cloneHudLayout } from './settings.js';

const $ = (id) => document.getElementById(id);
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const MAP_LIFT = 1.9; // la isla es oscura de noche: el minimapa aclara su paleta para que se lea
const NPC_MARK = 48; // m: a esta distancia del jugador, drones y sabuesos salen en el minimapa
const BIOMES = { compound: 'Distrito Cero', forest: 'Arboleda Negra', snow: 'Cumbres Boreales', desert: 'Dunas de Chatarra', beach: 'Costa de Marea', meadow: 'Barrios Bajos', ocean: 'Costa de Marea' };
const MAP = 200;          // lado del minimapa en píxeles de CSS; el lienzo tiene el doble para que se vea nítido
const MAP_PX = MAP * 2;
const MAP_K = MAP / (ARENA * 2); // píxeles de minimapa por metro
const DEG_PX = 3;         // píxeles de cinta de brújula por grado
const TOAST_TIME = 2.2, FEED_TIME = 6, FADE = 0.3, HINT_TIME = 26;
const _near = { x: 0, z: 0 };

export class Hud {
  constructor() {
    this.el = $('hud');
    this.cross = $('crosshair');
    this.hitEl = $('hitmarker');
    this.actionBar = $('reloadbar');
    this.actionLabel = $('actionlabel');
    this.vig = $('vignette');
    this.storm = $('stormtint');
    this.dmgDir = $('dmgdir');
    this.promptEl = $('prompt');
    this.toastEl = $('toast');
    this.feedEl = $('feed');
    this.scopeEl = $('scope');
    this.flyEl = $('flybar');
    this.dropEl = $('dropbar');
    this.stamEl = $('staminafill');
    this.bagEl = $('bag');
    this.map = $('minimap').getContext('2d');
    this.mapBg = null;
    this.shieldVig = $('shieldvig');
    this.shieldBar = $('shieldbar');
    this.enemyEl = $('enemybar');
    this.enemyShield = $('enemyshield');
    this.enemyHealth = $('enemyhealth');
    this.enemyRef = null; this.enemyT = 0;
    this.shVigT = 0; this.shHitT = 0; this.shBreakT = 0; this.shUpT = 0;
    this.hitT = 0; this.vigT = 0; this.dirT = 0; this.toastT = 0; this.dirAngle = 0;
    this.promptText = '';
    this.last = {};
    this.icons = {};
    this.invSig = '';
    this.inventorySource = null;
    this.inventoryDrag = null;
    // Avisos: pancarta central (con cola), pancarta de baja, pila de mensajes y registro.
    this.bannerEl = $('banner'); this.bannerTitle = $('bannertitle'); this.bannerSub = $('bannersub');
    this.bannerQ = []; this.bannerT = 0; this.bannerOut = false;
    this.killEl = $('killbanner'); this.killT = 0;
    this.toasts = []; this.feeds = [];
    this.rainEl = $('rainfx');
    this.keysEl = $('keys');
    this.touchHudEl = $('touch-hud');
    this.touchLookEl = $('touch-look');
    this.touchMoveEl = $('touch-move');
    this.touchKnobEl = $('touch-knob');
    this.touchDropEl = $('touch-drop');
    this.touchDiveEl = $('touch-dive');
    this.touchBrakeEl = $('touch-brake');
    this.touchFlyEl = $('touch-fly');
    this.touchBuildEl = $('touch-build');
    this.touchBuildExitEl = $('touch-build-exit');
    this.touchCombatEl = $('touch-combat');
    this.touchInteractEl = $('touch-interact');
    this.touchInteractLabelEl = $('touch-interact-label');
    this.touchAdsEl = $('touch-ads');
    this.touchCrouchEl = $('touch-crouch');
    this.touchReloadEl = $('touch-reload');
    this.touchFireEl = $('touch-fire');
    this.touchFireLabelEl = $('touch-fire-label');
    this.touchPieceEls = [...document.querySelectorAll('#touch-build [data-build]')];
    this.touchJumpEl = $('touch-jump');
    this.touchHudItems = [...document.querySelectorAll('#touch-hud [data-hud-item]')];
    this.hudEditor = null;
    this.systemActions = {};
    this.mapTick = 0;
    this.hatch = null;
    this.buildCompass();
    this.makeRainTile();
    this.bindInventory();
    this.bindTouchControls();
    this.bindHudEditorControls();
  }

  isEditingHud() {
    return document.body.classList.contains('hud-editing');
  }

  applyLayout(hudLayout, orient = innerWidth >= innerHeight ? 'landscape' : 'portrait') {
    const o = orient === 'landscape' ? 'landscape' : 'portrait';
    const def = HUD_LAYOUT_DEFAULTS[o];
    const map = hudLayout?.[o] || def;
    for (const el of this.touchHudItems) {
      const id = el.dataset.hudItem;
      const cfg = map[id] || def[id];
      if (!cfg) continue;
      el.style.setProperty('--hx', `${cfg.x}%`);
      el.style.setProperty('--hy', `${cfg.y}%`);
      el.style.setProperty('--hs', String(cfg.s));
    }
  }

  bindSystemActions(actions = {}) {
    this.systemActions = actions || {};
  }

  bindTouchControls() {
    const inp = () => this.game?.input;
    const player = () => this.game?.player;

    // Selección táctil directa en los huecos de la barra inferior
    const slotsEl = $('slots');
    if (slotsEl) {
      slotsEl.addEventListener('pointerdown', (e) => {
        if (this.isEditingHud()) return;
        const slotEl = e.target.closest?.('.slot[data-slot-index]');
        const p = player();
        if (!slotEl || !p || !p.alive || this.game?.inventoryOpen) return;
        e.preventDefault();
        e.stopPropagation();
        p.select(Number(slotEl.dataset.slotIndex));
      });
    }

    // Joystick analógico izquierdo (#touch-move) con auto-esprint arriba
    if (this.touchMoveEl && this.touchKnobEl) {
      let movePid = null;
      const updateJoy = (clientX, clientY) => {
        const i = inp();
        if (!i) return;
        const rect = this.touchMoveEl.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const maxR = Math.max(34, rect.width * 0.36);
        let dx = clientX - cx;
        let dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > maxR) {
          dx = (dx / dist) * maxR;
          dy = (dy / dist) * maxR;
        }
        this.touchKnobEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
        let nx = dx / maxR;
        let nz = -dy / maxR;
        const norm = Math.hypot(nx, nz);
        if (norm < 0.14) { nx = 0; nz = 0; }
        i.touchMoveX = nx;
        i.touchMoveZ = nz;
        const sprint = nz > 0.72 && norm > 0.8;
        i.touchSprint = sprint;
        this.touchMoveEl.classList.toggle('sprinting', sprint);
      };
      const resetJoy = () => {
        movePid = null;
        this.touchKnobEl.style.transform = 'translate3d(0, 0, 0)';
        this.touchMoveEl.classList.remove('active', 'sprinting');
        const i = inp();
        if (i) { i.touchMoveX = 0; i.touchMoveZ = 0; i.touchSprint = false; }
      };
      this.touchMoveEl.addEventListener('pointerdown', (e) => {
        if (this.isEditingHud() || !inp()?.enabled || movePid !== null) return;
        e.preventDefault();
        movePid = e.pointerId;
        this.touchMoveEl.setPointerCapture?.(e.pointerId);
        this.touchMoveEl.classList.add('active');
        updateJoy(e.clientX, e.clientY);
      });
      this.touchMoveEl.addEventListener('pointermove', (e) => {
        if (e.pointerId !== movePid) return;
        e.preventDefault();
        updateJoy(e.clientX, e.clientY);
      });
      this.touchMoveEl.addEventListener('pointerup', (e) => { if (e.pointerId === movePid) resetJoy(); });
      this.touchMoveEl.addEventListener('pointercancel', (e) => { if (e.pointerId === movePid) resetJoy(); });
      this.touchMoveEl.addEventListener('lostpointercapture', (e) => { if (e.pointerId === movePid) resetJoy(); });
    }

    // Zona derecha para apuntar y girar la cámara deslizando el dedo
    if (this.touchLookEl) {
      let lookPid = null;
      let lastX = 0, lastY = 0;
      const clearLook = () => { lookPid = null; };
      this.touchLookEl.addEventListener('pointerdown', (e) => {
        if (this.isEditingHud() || !inp()?.enabled || lookPid !== null) return;
        e.preventDefault();
        lookPid = e.pointerId;
        lastX = e.clientX;
        lastY = e.clientY;
        this.touchLookEl.setPointerCapture?.(e.pointerId);
      });
      this.touchLookEl.addEventListener('pointermove', (e) => {
        if (e.pointerId !== lookPid) return;
        e.preventDefault();
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        inp()?.addLookDelta(dx * 1.45, dy * 1.45);
      });
      this.touchLookEl.addEventListener('pointerup', (e) => { if (e.pointerId === lookPid) clearLook(); });
      this.touchLookEl.addEventListener('pointercancel', (e) => { if (e.pointerId === lookPid) clearLook(); });
      this.touchLookEl.addEventListener('lostpointercapture', (e) => { if (e.pointerId === lookPid) clearLook(); });
    }

    // Botón principal de disparo / construcción con arrastre integrado para seguir apuntando
    if (this.touchFireEl) {
      let firePid = null;
      let fireX = 0, fireY = 0;
      const stopFire = () => {
        firePid = null;
        this.touchFireEl.classList.remove('pressed');
        inp()?.setTouchFire(false);
      };
      this.touchFireEl.addEventListener('pointerdown', (e) => {
        const i = inp();
        if (this.isEditingHud() || !i?.enabled || firePid !== null) return;
        e.preventDefault();
        e.stopPropagation();
        firePid = e.pointerId;
        fireX = e.clientX;
        fireY = e.clientY;
        this.touchFireEl.setPointerCapture?.(e.pointerId);
        this.touchFireEl.classList.add('pressed');
        i.setTouchFire(true);
      });
      this.touchFireEl.addEventListener('pointermove', (e) => {
        if (e.pointerId !== firePid) return;
        e.preventDefault();
        const dx = e.clientX - fireX;
        const dy = e.clientY - fireY;
        fireX = e.clientX;
        fireY = e.clientY;
        inp()?.addLookDelta(dx * 1.35, dy * 1.35);
      });
      this.touchFireEl.addEventListener('pointerup', (e) => { if (e.pointerId === firePid) stopFire(); });
      this.touchFireEl.addEventListener('pointercancel', (e) => { if (e.pointerId === firePid) stopFire(); });
      this.touchFireEl.addEventListener('lostpointercapture', (e) => { if (e.pointerId === firePid) stopFire(); });
    }

    const bindHold = (el, code) => {
      if (!el) return;
      let pid = null;
      const release = () => {
        pid = null;
        el.classList.remove('pressed');
        inp()?.releaseVirtual(code);
      };
      el.addEventListener('pointerdown', (e) => {
        const i = inp();
        if (this.isEditingHud() || !i?.enabled || pid !== null) return;
        e.preventDefault();
        e.stopPropagation();
        pid = e.pointerId;
        el.setPointerCapture?.(e.pointerId);
        el.classList.add('pressed');
        i.pressVirtual(code);
      });
      el.addEventListener('pointerup', (e) => { if (e.pointerId === pid) release(); });
      el.addEventListener('pointercancel', (e) => { if (e.pointerId === pid) release(); });
      el.addEventListener('lostpointercapture', (e) => { if (e.pointerId === pid) release(); });
    };

    const bindTap = (el, fn) => {
      if (!el) return;
      el.addEventListener('pointerdown', (e) => {
        if (this.isEditingHud() || !inp()?.enabled) return;
        e.preventDefault();
        e.stopPropagation();
        fn();
      });
    };

    bindHold(this.touchJumpEl || $('touch-jump'), 'Space');
    bindTap(this.touchDiveEl, () => {
      const i = inp();
      if (i) i.touchDive = !i.touchDive;
    });
    bindHold(this.touchBrakeEl, 'Space');
    this.touchBrakeEl?.addEventListener('pointerdown', () => {
      const i = inp();
      if (i && !this.isEditingHud() && i.enabled) i.touchDive = false;
    });
    bindHold($('touch-fly-up'), 'Space');
    bindHold($('touch-fly-down'), 'KeyC');

    bindTap(this.touchCrouchEl, () => inp()?.tapVirtual('VirtualCrouch'));
    bindTap(this.touchReloadEl, () => inp()?.tapVirtual('KeyR'));
    bindTap(this.touchInteractEl, () => inp()?.tapVirtual('KeyE'));
    bindTap(this.touchAdsEl, () => {
      const i = inp(), p = player();
      if (!i || !p) return;
      if (p.using) { i.tapVirtual('VirtualCancel'); return; }
      if (p.weapon && !p.buildType) i.touchAds = !i.touchAds;
    });

    // Botonera estilo Fortnite / Free Fire para Forja
    for (const btn of this.touchPieceEls) {
      bindTap(btn, () => {
        const p = player();
        if (!p) return;
        const type = btn.dataset.build;
        p.setBuildType(p.buildType === type ? null : type);
      });
    }
    bindTap(this.touchBuildExitEl, () => player()?.setBuildType(null));

    const bagBtn = $('touch-bag');
    if (bagBtn) bagBtn.addEventListener('pointerdown', (e) => { if (this.isEditingHud()) return; e.preventDefault(); e.stopPropagation(); this.systemActions.onToggleBag?.(); });
    const pauseBtn = $('touch-pause');
    if (pauseBtn) pauseBtn.addEventListener('pointerdown', (e) => { if (this.isEditingHud()) return; e.preventDefault(); e.stopPropagation(); this.systemActions.onPause?.(); });
  }

  bindHudEditorControls() {
    const bar = $('hud-editor-bar');
    const sizeSlider = $('hud-ed-size');
    const alphaSlider = $('hud-ed-alpha');
    if (!bar) return;

    const currentOrient = () => (this.hudEditor?.orient ? this.hudEditor.orient() : (innerWidth >= innerHeight ? 'landscape' : 'portrait'));

    const paintActive = () => {
      const ed = this.hudEditor;
      if (!ed) return;
      const o = currentOrient();
      const cfg = ed.draft[o][ed.activeId];
      for (const el of this.touchHudItems) el.classList.toggle('hud-ed-active', el.dataset.hudItem === ed.activeId);
      if ($('hud-ed-selected')) $('hud-ed-selected').textContent = HUD_ITEM_LABELS[ed.activeId] || ed.activeId;
      if ($('hud-ed-orient')) $('hud-ed-orient').textContent = o === 'landscape' ? 'HORIZONTAL' : 'VERTICAL';
      if (sizeSlider && cfg) {
        const pct = Math.round(cfg.s * 100);
        sizeSlider.value = String(pct);
        if ($('hud-ed-size-out')) $('hud-ed-size-out').textContent = `${pct} %`;
      }
      if (alphaSlider) {
        alphaSlider.value = String(ed.draftAlpha);
        if ($('hud-ed-alpha-out')) $('hud-ed-alpha-out').textContent = `${ed.draftAlpha} %`;
      }
    };
    this._paintHudEditor = paintActive;

    // Arrastrar cada control por la pantalla durante la edición
    for (const el of this.touchHudItems) {
      let pid = null, sx = 0, sy = 0, ox = 0, oy = 0;
      el.addEventListener('pointerdown', (e) => {
        const ed = this.hudEditor;
        if (!ed || !this.isEditingHud()) return;
        e.preventDefault();
        e.stopPropagation();
        const id = el.dataset.hudItem;
        ed.activeId = id;
        const o = currentOrient();
        const cfg = ed.draft[o][id];
        pid = e.pointerId;
        sx = e.clientX;
        sy = e.clientY;
        ox = cfg.x;
        oy = cfg.y;
        el.setPointerCapture?.(e.pointerId);
        paintActive();
      });
      el.addEventListener('pointermove', (e) => {
        const ed = this.hudEditor;
        if (!ed || e.pointerId !== pid) return;
        e.preventDefault();
        const o = currentOrient();
        const cfg = ed.draft[o][ed.activeId];
        const w = Math.max(240, innerWidth), h = Math.max(240, innerHeight);
        const nx = Math.max(5, Math.min(95, ox + ((e.clientX - sx) / w) * 100));
        const ny = Math.max(6, Math.min(94, oy + ((e.clientY - sy) / h) * 100));
        cfg.x = Math.round(nx * 10) / 10;
        cfg.y = Math.round(ny * 10) / 10;
        this.applyLayout(ed.draft, o);
      });
      const stopDrag = (e) => { if (e.pointerId === pid) pid = null; };
      el.addEventListener('pointerup', stopDrag);
      el.addEventListener('pointercancel', stopDrag);
      el.addEventListener('lostpointercapture', stopDrag);
    }

    // Permitir arrastrar la barra flotante del editor para que nunca tape botones
    const head = bar.querySelector('.hud-ed-head');
    if (head) {
      let bpid = null, bx = 0, by = 0, bl = 0, bt = 0;
      head.addEventListener('pointerdown', (e) => {
        if (!this.isEditingHud() || e.target.closest('button, input')) return;
        e.preventDefault();
        const rect = bar.getBoundingClientRect();
        bpid = e.pointerId;
        bx = e.clientX;
        by = e.clientY;
        bl = rect.left;
        bt = rect.top;
        bar.style.transform = 'none';
        bar.style.left = `${bl}px`;
        bar.style.top = `${bt}px`;
        head.setPointerCapture?.(e.pointerId);
      });
      head.addEventListener('pointermove', (e) => {
        if (e.pointerId !== bpid) return;
        const maxL = Math.max(8, innerWidth - bar.offsetWidth - 8);
        const maxT = Math.max(8, innerHeight - bar.offsetHeight - 8);
        bar.style.left = `${Math.max(8, Math.min(maxL, bl + e.clientX - bx))}px`;
        bar.style.top = `${Math.max(8, Math.min(maxT, bt + e.clientY - by))}px`;
      });
      const stopBar = (e) => { if (e.pointerId === bpid) bpid = null; };
      head.addEventListener('pointerup', stopBar);
      head.addEventListener('pointercancel', stopBar);
      head.addEventListener('lostpointercapture', stopBar);
    }

    sizeSlider?.addEventListener('input', () => {
      const ed = this.hudEditor;
      if (!ed) return;
      const o = currentOrient();
      const pct = Number(sizeSlider.value);
      ed.draft[o][ed.activeId].s = Math.round(pct) / 100;
      if ($('hud-ed-size-out')) $('hud-ed-size-out').textContent = `${pct} %`;
      this.applyLayout(ed.draft, o);
    });

    alphaSlider?.addEventListener('input', () => {
      const ed = this.hudEditor;
      if (!ed) return;
      ed.draftAlpha = Number(alphaSlider.value);
      if ($('hud-ed-alpha-out')) $('hud-ed-alpha-out').textContent = `${ed.draftAlpha} %`;
      ed.onAlphaChange?.(ed.draftAlpha);
    });

    $('hud-ed-reset')?.addEventListener('click', () => {
      const ed = this.hudEditor;
      if (!ed) return;
      const o = currentOrient();
      ed.draft[o] = cloneHudLayout(HUD_LAYOUT_DEFAULTS)[o];
      this.applyLayout(ed.draft, o);
      paintActive();
    });

    $('hud-ed-cancel')?.addEventListener('click', () => this.closeHudEditor(false));
    $('hud-ed-save')?.addEventListener('click', () => this.closeHudEditor(true));
  }

  openHudEditor({ settings, orient, onAlphaChange, onSave, onCancel }) {
    if (this.hudEditor) return;
    const previewEls = [
      this.touchHudEl, this.touchCombatEl, this.touchBuildEl,
      this.touchBuildExitEl, this.touchDropEl, this.touchInteractEl,
      this.touchAdsEl, this.touchReloadEl,
    ].filter(Boolean);
    const prevHidden = new Map(previewEls.map((el) => [el, el.classList.contains('hidden')]));
    const flyWasHidden = this.touchFlyEl?.classList.contains('hidden') ?? true;

    this.hudEditor = {
      draft: cloneHudLayout(settings.hudLayout),
      draftAlpha: settings.hudAlpha ?? 90,
      activeId: 'fire',
      orient,
      onAlphaChange,
      onSave,
      onCancel,
      prevHidden,
      flyWasHidden,
    };

    document.body.classList.add('hud-editing');
    for (const el of previewEls) el.classList.remove('hidden');
    if (this.touchFlyEl) this.touchFlyEl.classList.add('hidden');
    const bar = $('hud-editor-bar');
    if (bar) {
      bar.style.left = '';
      bar.style.top = '';
      bar.style.transform = '';
      bar.classList.remove('hidden');
    }
    const o = orient();
    this.applyLayout(this.hudEditor.draft, o);
    this._paintHudEditor?.();
  }

  refreshHudEditorOrient() {
    const ed = this.hudEditor;
    if (!ed) return;
    const o = ed.orient();
    this.applyLayout(ed.draft, o);
    this._paintHudEditor?.();
  }

  closeHudEditor(save) {
    const ed = this.hudEditor;
    if (!ed) return;
    this.hudEditor = null;
    document.body.classList.remove('hud-editing');
    $('hud-editor-bar')?.classList.add('hidden');
    for (const el of this.touchHudItems) el.classList.remove('hud-ed-active');
    for (const [el, wasHidden] of ed.prevHidden) {
      el.classList.toggle('hidden', wasHidden);
      delete this.last[el.id + ':hidden'];
    }
    if (this.touchFlyEl) {
      this.touchFlyEl.classList.toggle('hidden', ed.flyWasHidden);
      delete this.last[this.touchFlyEl.id + ':hidden'];
    }
    if (save) ed.onSave?.(ed.draft, ed.draftAlpha);
    else ed.onCancel?.();
  }

  // Tesela de lluvia para el menú y para la lluvia en pantalla: trazos verticales
  // que casan por los cuatro lados. El CSS la inclina y la hace caer (--rain-tile).
  makeRainTile() {
    try {
      const size = 256, tile = document.createElement('canvas');
      tile.width = tile.height = size;
      const g = tile.getContext('2d');
      g.lineCap = 'round';
      let seed = 7;
      const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (let i = 0; i < 16; i++) {
        const x = rand() * size, y = rand() * size, len = 26 + rand() * 60;
        g.strokeStyle = `rgba(200,228,255,${(0.07 + rand() * 0.16).toFixed(3)})`;
        g.lineWidth = 0.8 + rand() * 0.7;
        for (const oy of [-size, 0, size]) { g.beginPath(); g.moveTo(x, y + oy); g.lineTo(x, y + oy + len); g.stroke(); }
      }
      document.documentElement.style.setProperty('--rain-tile', `url(${tile.toDataURL()})`);
    } catch { /* sin lienzo 2D: no hay lluvia en pantalla */ }
  }

  // Cinta de la brújula: tres vueltas seguidas de marcas para que nunca se vea el corte.
  buildCompass() {
    this.tapeEl = $('compasstape');
    if (!this.tapeEl) return;
    let html = '';
    for (let turn = 0; turn < 3; turn++) for (const m of compassMarks(15)) {
      html += `<i class="${m.major ? 'major' : m.label ? 'mid' : ''}" style="left:${(turn * 360 + m.deg) * DEG_PX}px">${m.label}</i>`;
    }
    this.tapeEl.innerHTML = html;
  }

  // Iconos de los objetos (imágenes generadas a partir de los modelos 3D).
  setIcons(icons) { this.icons = icons || {}; }

  start(game) {
    this.game = game;
    this.el.classList.remove('hidden');
    $('buildbar').classList.toggle('hidden', game.mode !== 'build');
    this.feedEl.innerHTML = '';
    this.last = {};
    this.invSig = '';
    this.hitT = this.vigT = this.dirT = 0;
    this.toastEl.innerHTML = ''; this.toasts.length = 0; this.feeds.length = 0;
    this.bannerQ.length = 0; this.bannerT = 0; this.bannerOut = false; this.bannerEl.className = '';
    this.killT = 0; this.killEl.className = '';
    this.mapTick = 0;
    this.slotIds = [];
    this.shVigT = this.shHitT = this.shBreakT = this.shUpT = this.enemyT = 0;
    this.enemyRef = null;
    this.enemyEl.style.opacity = 0;
    const slots = $('slots');
    slots.innerHTML = '';
    for (let i = 0; i < SLOTS; i++) {
      const d = document.createElement('div');
      d.className = 'slot empty';
      d.dataset.slotIndex = String(i);
      d.setAttribute('role', 'button');
      d.setAttribute('aria-label', `Hueco ${i + 1}`);
      d.innerHTML = `<kbd>${i + 1}</kbd><img alt=""><span class="qty"></span>`;
      slots.appendChild(d);
    }
    this.slotEls = [...slots.children];
    this.createInventoryPanel();
    this.setInventoryOpen(false);
    const difficulty = $('difficultystat');
    if (difficulty) difficulty.textContent = game.difficulty?.label || 'Normal';
    this.pieceEls = [...document.querySelectorAll('#buildbar .piece')];
    // Recordatorio de teclas: solo al principio de la partida, luego se retira.
    this.keysEl.innerHTML = (game.mode === 'build' ? '<kbd>Q</kbd><kbd>F</kbd><kbd>Z</kbd> construir · ' : '') +
      '<kbd>Tab</kbd> inventario · <kbd>G</kbd> soltar · <kbd>C</kbd> agacharse · <kbd>Mayús</kbd>+<kbd>C</kbd> deslizarse · salta contra un borde para trepar';
    this.keysEl.className = '';
    this.bakeMap(game.world);
    this.banner('DESPLIEGUE', `${game.actors.length} androides · ${game.mode === 'build' ? 'FORJA' : 'ASALTO'} · ${game.difficulty?.label || 'Normal'}`, 'info', 3);
  }

  hide() { this.el.classList.add('hidden'); }

  createInventoryPanel() {
    this.bagEl.setAttribute('role', 'dialog');
    this.bagEl.setAttribute('aria-modal', 'true');
    this.bagEl.setAttribute('aria-labelledby', 'bag-title');
    this.bagEl.innerHTML = '<header class="bag-header"><h3 id="bag-title">Inventario</h3>' +
      '<div class="bag-actions"><button type="button" data-inventory-drop aria-label="Soltar objeto seleccionado">Soltar</button>' +
      '<button type="button" data-inventory-close aria-label="Cerrar inventario">Cerrar <kbd>Tab</kbd></button></div></header>' +
      '<ul></ul><div class="ammo"></div><p id="bag-status" role="status" aria-live="polite">Toca o arrastra un objeto a otro hueco para reorganizarlo.</p>' +
      '<p class="bag-help"><kbd>1</kbd>–<kbd>5</kbd>: origen y destino · <kbd>Tab</kbd> / <kbd>Esc</kbd>: cerrar<br>La partida continúa mientras organizas el equipo.</p>';
    const list = this.bagEl.querySelector('ul');
    this.bagSlotEls = [];
    for (let i = 0; i < SLOTS; i++) {
      const row = document.createElement('li');
      row.className = 'inventory-slot'; row.dataset.slot = String(i);
      row.setAttribute('role', 'button'); row.tabIndex = 0;
      row.innerHTML = `<kbd>${i + 1}</kbd><img alt="" draggable="false"><span><b></b><em></em></span>`;
      list.appendChild(row); this.bagSlotEls.push(row);
    }
    const ammo = this.bagEl.querySelector('.ammo');
    this.bagAmmoEls = {};
    for (const type of Object.keys(AMMO)) {
      const el = document.createElement('span');
      el.style.setProperty('--c', hex(ITEM_COLOR[type]));
      el.innerHTML = `<b>0</b>${AMMO[type].name}`;
      ammo.appendChild(el); this.bagAmmoEls[type] = el.firstElementChild;
    }
    this.bagStatus = this.bagEl.querySelector('#bag-status');
  }

  setInventoryOpen(open) {
    this.inventorySource = null;
    this.inventoryDrag = null;
    this.toggle(this.bagEl, 'hidden', !open);
    this.bagEl.setAttribute('aria-hidden', String(!open));
    this.markInventorySlots();
    if (open && this.game) {
      this.drawInventory(this.game.player);
      this.bagStatus.textContent = 'Arrastra un objeto a otro hueco, o haz clic en el origen y después en el destino.';
      this.bagSlotEls[this.game.player.inv.selected]?.focus({ preventScroll: true });
    } else if (this.bagEl.contains(document.activeElement)) document.activeElement.blur();
  }

  markInventorySlots(target = null) {
    for (let i = 0; i < (this.bagSlotEls?.length || 0); i++) {
      const el = this.bagSlotEls[i];
      el.classList.toggle('moving', i === this.inventorySource || i === this.inventoryDrag?.index);
      el.classList.toggle('drop-target', i === target);
      el.setAttribute('aria-pressed', String(i === this.inventorySource));
    }
  }

  activateInventorySlot(index) {
    const p = this.game?.player;
    if (!this.game?.inventoryOpen || !p?.alive || !Number.isInteger(index) || index < 0 || index >= SLOTS) return;
    if (this.inventorySource === null) {
      if (!p.inv.slots[index]) return;
      this.inventorySource = index;
      this.bagStatus.textContent = `${p.inv.slots[index].def.name}: elige el hueco de destino.`;
    } else if (this.inventorySource === index) {
      this.inventorySource = null;
      this.bagStatus.textContent = 'Selección cancelada. Elige un objeto para moverlo.';
    } else this.moveInventory(this.inventorySource, index);
    this.markInventorySlots();
  }

  moveInventory(from, to) {
    if (!this.game?.inventoryOpen) return false;
    const moved = this.game.player.moveInventoryItem(from, to);
    this.inventorySource = null;
    this.inventoryDrag = null;
    this.markInventorySlots();
    if (moved) {
      this.bagStatus.textContent = `Objeto movido al hueco ${to + 1}.`;
      this.invSig = '';
      this.drawInventory(this.game.player);
    }
    return moved;
  }

  bindInventory() {
    const slotAt = (event) => {
      const row = event.target.closest?.('[data-slot]');
      return row && this.bagEl.contains(row) ? Number(row.dataset.slot) : null;
    };
    this.bagEl.addEventListener('click', (e) => {
      if (!this.game?.inventoryOpen) return;
      if (e.target.closest?.('[data-inventory-close]')) { this.game.setInventoryOpen(false); return; }
      if (e.target.closest?.('[data-inventory-drop]')) {
        const p = this.game.player;
        if (p?.alive) {
          p.dropCurrent(true);
          this.inventorySource = null;
          this.invSig = '';
          this.drawInventory(p);
          this.markInventorySlots();
          this.bagStatus.textContent = 'Objeto soltado al suelo.';
        }
        return;
      }
      const i = slotAt(e);
      if (i !== null) this.activateInventorySlot(i);
    });
    this.bagEl.addEventListener('keydown', (e) => {
      if (!this.game?.inventoryOpen) return;
      const i = slotAt(e);
      if (i !== null && (e.code === 'Enter' || e.code === 'Space')) {
        e.preventDefault(); this.activateInventorySlot(i);
      } else if (i !== null && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
        this.bagSlotEls[(i + (e.code === 'ArrowUp' || e.code === 'ArrowLeft' ? SLOTS - 1 : 1)) % SLOTS].focus();
      }
    });
    addEventListener('keydown', (e) => {
      if (!this.game?.inventoryOpen || e.repeat || !/^Digit[1-5]$/.test(e.code)) return;
      e.preventDefault(); this.activateInventorySlot(Number(e.code.slice(-1)) - 1);
    });
    this.bagEl.addEventListener('dragstart', (e) => {
      const i = slotAt(e), item = i === null ? null : this.game?.player.inv.slots[i];
      if (!this.game?.inventoryOpen || !item) { e.preventDefault(); return; }
      this.inventorySource = null;
      this.inventoryDrag = { index: i, item };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(i));
      this.bagStatus.textContent = `${item.def.name}: arrastra al hueco de destino.`;
      this.markInventorySlots();
    });
    this.bagEl.addEventListener('dragover', (e) => {
      const i = slotAt(e);
      if (!this.game?.inventoryOpen || !this.inventoryDrag || i === null) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move'; this.markInventorySlots(i);
    });
    this.bagEl.addEventListener('dragleave', (e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) this.markInventorySlots();
    });
    this.bagEl.addEventListener('drop', (e) => {
      const i = slotAt(e), drag = this.inventoryDrag;
      if (!this.game?.inventoryOpen || !drag || i === null) return;
      e.preventDefault();
      // Solo aceptamos un arrastre de esta partida y del mismo objeto.
      if (this.game.player.inv.slots[drag.index] === drag.item) this.moveInventory(drag.index, i);
      else { this.inventoryDrag = null; this.markInventorySlots(); }
    });
    this.bagEl.addEventListener('dragend', () => { this.inventoryDrag = null; this.markInventorySlots(); });
  }

  set(id, value) {
    if (this.last[id] === value) return;
    this.last[id] = value;
    $(id).textContent = value;
  }

  toggle(el, name, on) {
    const key = el.id + ':' + name;
    if (this.last[key] === on) return;
    this.last[key] = on;
    el.classList.toggle(name, on);
  }

  // Fondo fijo del minimapa: isla oscura con la costa en cian, cuadrícula,
  // edificios y los nombres de los sitios. Se hornea una vez por partida.
  bakeMap(world) {
    const N = MAP, k = MAP_K;
    const low = document.createElement('canvas');
    low.width = low.height = N;
    const lg = low.getContext('2d'), pixels = lg.createImageData(N, N), land = new Uint8Array(N * N);
    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      land[py * N + px] = isLand((px + 0.5) / k - ARENA, (py + 0.5) / k - ARENA) ? 1 : 0;
    }
    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      const x = (px + 0.5) / k - ARENA, z = (py + 0.5) / k - ARENA, at = py * N + px, i = at * 4;
      let r = 5, gr = 10, b = 18;
      if (land[at]) {
        const color = biomeColor(x, z), shade = MAP_LIFT * (0.7 + Math.min(heightAt(x, z), 40) / 150) * 0.52;
        // Bioma atenuado sobre azul noche: se distinguen las zonas sin que el mapa deslumbre.
        r = Math.min(255, ((color >> 16) & 255) * shade + 7);
        gr = Math.min(255, ((color >> 8) & 255) * shade + 13);
        b = Math.min(255, (color & 255) * shade + 22);
        const coast = !(px > 0 && land[at - 1]) || !(px < N - 1 && land[at + 1]) || !(py > 0 && land[at - N]) || !(py < N - 1 && land[at + N]);
        if (coast) { r = r * 0.25 + 26; gr = gr * 0.25 + 150; b = b * 0.25 + 178; }
      }
      pixels.data[i] = r; pixels.data[i + 1] = gr; pixels.data[i + 2] = b; pixels.data[i + 3] = 255;
    }
    lg.putImageData(pixels, 0, 0);

    const c = document.createElement('canvas');
    c.width = c.height = MAP_PX;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.drawImage(low, 0, 0, MAP_PX, MAP_PX);
    g.scale(2, 2);
    // Cuadrícula de 50 m
    g.strokeStyle = 'rgba(120,220,255,0.055)'; g.lineWidth = 0.5;
    g.beginPath();
    for (let m = -ARENA + (ARENA % 50); m < ARENA; m += 50) {
      const v = (m + ARENA) * k;
      g.moveTo(v, 0); g.lineTo(v, N); g.moveTo(0, v); g.lineTo(N, v);
    }
    g.stroke();
    for (const b of world.boxes) {
      // Las torres altas también salen; lo que flota en alto (aros, brazos de antena) no.
      if (!onMinimap(b, heightAt((b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2))) continue;
      const tall = b.max.y - b.min.y;
      g.fillStyle = tall >= 12 ? 'rgba(111,214,255,0.82)' : tall >= 2.5 ? 'rgba(70,122,150,0.85)' : 'rgba(52,84,104,0.7)';
      g.fillRect((b.min.x + ARENA) * k, (b.min.z + ARENA) * k, Math.max(0.9, (b.max.x - b.min.x) * k), Math.max(0.9, (b.max.z - b.min.z) * k));
    }
    // Sitios con nombre: rombo de su color y rótulo donde quepa.
    const points = world.landmarks || [];
    g.font = "600 6.5px 'Bahnschrift', 'Segoe UI', 'Trebuchet MS', sans-serif";
    g.textBaseline = 'top';
    for (const point of points) {
      const x = (point.x + ARENA) * k, y = (point.z + ARENA) * k;
      g.beginPath(); g.moveTo(x, y - 3); g.lineTo(x + 3, y); g.lineTo(x, y + 3); g.lineTo(x - 3, y); g.closePath();
      g.fillStyle = 'rgba(4,8,14,0.85)'; g.fill();
      g.strokeStyle = point.color || '#e8f8ff'; g.lineWidth = 1; g.stroke();
    }
    const labels = placeLabels(points.map((point) => ({ x: (point.x + ARENA) * k, y: (point.z + ARENA) * k, w: g.measureText(point.name || '').width + 2, h: 8 })), N);
    g.lineJoin = 'round';
    for (const label of labels) {
      const point = points[label.index];
      g.strokeStyle = 'rgba(3,6,12,0.9)'; g.lineWidth = 2.2; g.strokeText(point.name, label.x + 1, label.y + 1);
      g.fillStyle = point.color || '#e8f8ff'; g.fillText(point.name, label.x + 1, label.y + 1);
    }
    // Trama de la tormenta: rayas diagonales
    const tile = document.createElement('canvas');
    tile.width = tile.height = 6;
    const tg = tile.getContext('2d');
    tg.strokeStyle = 'rgba(255,70,110,0.5)'; tg.lineWidth = 1.2;
    tg.beginPath(); tg.moveTo(-1, 7); tg.lineTo(7, -1); tg.moveTo(-4, 4); tg.lineTo(4, -4); tg.moveTo(2, 10); tg.lineTo(10, 2); tg.stroke();
    this.hatch = this.map.createPattern(tile, 'repeat');
    this.mapBg = c;
  }

  // Marca de impacto: azul si lo encajó el escudo, grande y azul al romperlo.
  hitmarker(head, kill, shield = false, broke = false) {
    this.hitT = kill ? 0.4 : broke ? 0.32 : 0.18;
    this.hitEl.className = kill ? 'kill' : broke ? 'break' : shield ? 'shield' : head ? 'head' : '';
  }

  // Daño al jugador. Si el escudo lo encaja todo, el borde de la pantalla
  // destella en azul en vez de en rojo; la barra de escudo parpadea y, al
  // agotarse, late y avisa.
  hurt(amount, angle, absorbed = 0, broke = false, toHealth = amount) {
    if (toHealth > 0) this.vigT = Math.min(1, this.vigT + 0.35 + toHealth * 0.02);
    if (absorbed > 0) {
      this.shVigT = Math.min(1, this.shVigT + 0.3 + absorbed * 0.02);
      this.shHitT = 0.22;
    }
    if (broke) { this.shVigT = 1; this.shBreakT = 1.2; this.shUpT = 0; this.toast('Escudo roto', 'warn'); }
    if (angle !== null) { this.dirT = 1; this.dirAngle = angle; }
  }

  // El jugador recarga su escudo con una célula: la barra late.
  shieldUp() { this.shUpT = 0.7; this.shBreakT = 0; }

  // Último rival dañado por el jugador: sus barras se muestran sobre él ~2 s.
  enemy(actor) {
    this.enemyRef = actor;
    this.enemyT = actor.alive ? 2 : 0.6;
  }

  prompt(html, touchLabel = '') {
    if (html !== this.promptText) {
      this.promptText = html;
      if (html) this.promptEl.innerHTML = html;
      this.promptEl.classList.toggle('on', !!html);
    }
    if (this.touchInteractEl && this.touchInteractLabelEl) {
      const label = touchLabel || (html ? html.replace(/<[^>]+>/g, '').trim() : '');
      if (label && this.touchInteractLabelEl.textContent !== label) this.touchInteractLabelEl.textContent = label;
      this.toggle(this.touchInteractEl, 'hidden', !html);
    }
  }

  // Mensaje breve. Se apilan hasta tres; repetir el último solo lo renueva.
  //   kind: 'loot' (ámbar: lo recogido), 'warn' (coral: avisos), '' (neutro)
  toast(text, kind = '') {
    text = String(text);
    const lastOne = this.toasts[this.toasts.length - 1];
    if (lastOne && lastOne.text === text && !lastOne.out) { lastOne.t = TOAST_TIME; return; }
    const el = document.createElement('div');
    el.className = kind || (text[0] === '+' ? 'loot' : '');
    el.textContent = text;
    this.toastEl.appendChild(el);
    this.toasts.push({ el, text, t: TOAST_TIME, out: false });
    while (this.toasts.length > 3) this.toasts.shift().el.remove();
  }

  // Registro de bajas. `mine`: true o 'kill' (baja del jugador, cian), 'lost' (cae el jugador, coral).
  feed(html, mine) {
    const d = document.createElement('div');
    d.innerHTML = html;
    d.className = mine === 'lost' ? 'lost' : mine ? 'me' : '';
    this.feedEl.prepend(d);
    this.feeds.push({ el: d, t: FEED_TIME, out: false });
    while (this.feeds.length > 5) this.feeds.shift().el.remove();
  }

  // Pancarta central: fase de la tormenta, «quedan 10», inicio de partida…
  // Van en cola, de una en una. kind: 'info' | 'storm' | 'alert'
  banner(title, sub = '', kind = 'info', seconds = 2.6) {
    if (this.bannerQ.length >= 4) this.bannerQ.shift();
    this.bannerQ.push({ title, sub, kind, seconds });
  }

  // Baja del jugador: nombre del rival, recuento y racha.
  killBanner(name, kills, head = false, streak = 1) {
    $('killtag').textContent = head ? `${streakLabel(streak)} · A LA CABEZA` : streakLabel(streak);
    $('killname').textContent = name;
    $('killcount').textContent = kills === 1 ? '1 baja' : `${kills} bajas`;
    this.killEl.className = '';
    void this.killEl.offsetWidth; // reinicia la animación si ya había una en pantalla
    this.killEl.className = head ? 'on head' : 'on';
    this.killT = 2;
  }

  // Temporizadores de avisos: con el tiempo de la partida, así la pausa los detiene.
  updateNotices(dt) {
    this.tickList(this.toasts, dt);
    this.tickList(this.feeds, dt);
    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= FADE && !this.bannerOut) { this.bannerOut = true; this.bannerEl.className += ' out'; }
      if (this.bannerT <= 0) this.bannerEl.className = '';
    } else if (this.bannerQ.length) {
      const next = this.bannerQ.shift();
      this.bannerTitle.textContent = next.title;
      this.bannerSub.textContent = next.sub;
      this.bannerEl.className = 'on ' + next.kind;
      this.bannerT = next.seconds; this.bannerOut = false;
    }
    if (this.killT > 0) {
      this.killT -= dt;
      if (this.killT <= 0) this.killEl.className = '';
    }
  }

  tickList(list, dt) {
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      n.t -= dt;
      if (n.t <= FADE && !n.out) { n.out = true; n.el.className += ' out'; }
      if (n.t <= 0) { n.el.remove(); list.splice(i, 1); }
    }
  }

  // Huecos del inventario: solo se redibujan cuando cambia su contenido.
  drawInventory(p) {
    const inv = p.inv;
    const sig = inv.slots.map((s) => (s ? `${s.id}:${s.type === 'weapon' ? s.mag : s.count}` : '-')).join('|') +
      `#${inv.selected}#${p.buildType || ''}#${Object.values(inv.ammo).join(',')}#${p.mats}`;
    if (sig === this.invSig) return;
    this.invSig = sig;
    inv.slots.forEach((s, i) => {
      const el = this.slotEls[i], img = el.children[1], qty = el.children[2];
      // Un objeto recién llegado al hueco da un destello.
      const ids = this.slotIds || (this.slotIds = []), fresh = !!s && ids[i] !== undefined && ids[i] !== s.id;
      ids[i] = s ? s.id : null;
      el.className = 'slot' + (s ? '' : ' empty') + (i === inv.selected && !p.buildType ? ' on' : '') + (fresh ? ' new' : '');
      if (s) {
        el.style.setProperty('--c', hex(ITEM_COLOR[s.id]));
        const icon = this.icons[s.id];
        if (icon && img.getAttribute('src') !== icon) img.src = icon;
        img.style.visibility = icon ? 'visible' : 'hidden';
        img.alt = s.def.name;
        qty.textContent = s.type === 'weapon' ? s.mag : '×' + s.count;
      } else {
        img.style.visibility = 'hidden';
        img.alt = '';
        qty.textContent = '';
      }
    });
    // Las filas se conservan durante toda la partida: actualizar datos no rompe
    // el arrastre nativo, el foco del teclado ni los destinos de los eventos.
    inv.slots.forEach((s, i) => {
      const row = this.bagSlotEls[i], img = row.children[1], title = row.children[2].children[0], info = row.children[2].children[1];
      row.classList.toggle('on', i === inv.selected);
      row.classList.toggle('empty', !s);
      row.draggable = !!s;
      row.style.setProperty('--c', s ? hex(ITEM_COLOR[s.id]) : 'var(--line)');
      const icon = s && this.icons[s.id];
      if (icon && img.getAttribute('src') !== icon) img.src = icon;
      img.style.visibility = icon ? 'visible' : 'hidden';
      title.textContent = s ? s.def.name : 'Vacío';
      title.classList.toggle('none', !s);
      row.setAttribute('aria-label', `Hueco ${i + 1}: ${s ? s.def.name : 'vacío'}${i === inv.selected ? ', equipado' : ''}`);
      if (!s) { info.textContent = 'Destino disponible'; return; }
      const detail = s.type === 'weapon'
        ? `${s.mag} / ${s.def.mag} · munición ${AMMO[s.def.ammo].name.toLowerCase()} · daño ${s.def.dmg}${s.def.pellets > 1 ? ' × ' + s.def.pellets : ''}`
        : `×${s.count} · +${s.def.amount} ${s.def.stat === 'shield' ? 'escudo' : 'integridad'} en ${s.def.time} s`;
      info.textContent = detail;
    });
    for (const type of Object.keys(AMMO)) this.bagAmmoEls[type].textContent = inv.ammo[type];
  }

  update(dt) {
    const g = this.game, p = g.player, w = p.weapon, cur = p.inv.current;
    const biome = biomeAt(p.body.x, p.body.z);
    this.set('biomename', BIOMES[biome] || biome);
    this.set('healthnum', Math.ceil(Math.max(0, p.health)));
    this.set('shieldnum', Math.ceil(p.shield));
    // Las barras solo tocan el DOM al cambiar; la «sombra» las sigue con retraso (CSS).
    const hp = Math.round(Math.max(0, Math.min(100, p.health)) * 2) / 2, sh = Math.round(Math.max(0, Math.min(100, p.shield)) * 2) / 2;
    if (this.last.hp !== hp) { this.last.hp = hp; $('healthfill').style.width = hp + '%'; $('healthghost').style.width = hp + '%'; }
    if (this.last.sh !== sh) { this.last.sh = sh; $('shieldfill').style.width = sh + '%'; $('shieldghost').style.width = sh + '%'; }
    this.toggle($('healthfill').parentElement, 'low', p.health <= 30);
    // Energía: la barra parpadea en rojo mientras el reactor está sobrecalentado.
    const stam = Math.round(p.stam.value);
    if (this.last.stam !== stam) { this.last.stam = stam; this.stamEl.style.width = stam + '%'; }
    this.toggle(this.stamEl.parentElement, 'out', p.stam.exhausted);
    this.toggle(this.stamEl.parentElement, 'full', stam >= 100);

    // Munición y objeto en la mano
    if (p.buildType) { this.set('ammomag', p.mats); this.set('ammores', 'placas'); this.set('weaponname', 'Emisor de placas'); }
    else if (w) { this.set('ammomag', w.mag); this.set('ammores', '/ ' + p.inv.ammo[w.def.ammo]); this.set('weaponname', w.def.name); }
    else if (cur) { this.set('ammomag', '×' + cur.count); this.set('ammores', g.input.touchMode ? 'toca USAR' : 'clic para usar'); this.set('weaponname', cur.def.name); }
    else { this.set('ammomag', '–'); this.set('ammores', ''); this.set('weaponname', 'Manos vacías'); }
    this.toggle($('ammo'), 'empty', !!w && !p.buildType && w.mag === 0);
    this.toggle($('ammo'), 'low', !!w && !p.buildType && w.mag > 0 && w.mag <= w.def.mag * 0.25);
    this.drawInventory(p);
    this.toggle(this.bagEl, 'hidden', !(g.inventoryOpen && p.alive));

    this.set('alive', g.aliveCount);
    this.set('kills', p.kills);
    if (g.mode === 'build') {
      this.set('matsnum', p.mats);
      this.toggle($('mats'), 'low', p.mats < 10);
      this.pieceEls.forEach((el) => el.classList.toggle('on', el.dataset.type === p.buildType));
    }

    // Controles táctiles (Forja, combate, caída libre y vuelo)
    const editing = this.isEditingHud();
    const touchOn = editing || (!!g.input.touchMode && !g.inventoryOpen && p.alive && !g.over);
    if (this.touchHudEl) this.toggle(this.touchHudEl, 'hidden', !touchOn);
    if (touchOn && !editing) {
      const dropping = !!p.drop;
      const flying = !!p.flying;
      const canBuild = g.mode === 'build' && !dropping && !flying;
      if (this.touchDropEl) this.toggle(this.touchDropEl, 'hidden', !dropping);
      if (!dropping && g.input.touchDive) g.input.touchDive = false;
      if (this.touchDiveEl) this.toggle(this.touchDiveEl, 'active', !!(dropping && g.input.touchDive));
      if (this.touchFlyEl) this.toggle(this.touchFlyEl, 'hidden', !flying);
      if (this.touchBuildEl) this.toggle(this.touchBuildEl, 'hidden', !canBuild);
      if (this.touchCombatEl) this.toggle(this.touchCombatEl, 'hidden', dropping || flying);
      if (canBuild) {
        this.set('touch-matsnum', p.mats);
        this.toggle(this.touchBuildEl, 'low-mats', p.mats < 10);
        for (const btn of this.touchPieceEls) btn.classList.toggle('on', btn.dataset.build === p.buildType);
        if (this.touchBuildExitEl) this.toggle(this.touchBuildExitEl, 'hidden', !p.buildType);
      }
      if (this.touchAdsEl) {
        this.toggle(this.touchAdsEl, 'active', !!(p.ads || g.input.touchAds));
        this.toggle(this.touchAdsEl, 'hidden', !w || !!p.buildType);
      }
      if (this.touchCrouchEl) this.toggle(this.touchCrouchEl, 'active', !!(p.crouching || p.sliding));
      if (this.touchReloadEl) this.toggle(this.touchReloadEl, 'hidden', !!p.buildType || !w);
      if (this.touchFireEl && this.touchFireLabelEl) {
        const isBuild = !!p.buildType;
        const isUse = !isBuild && !!cur && cur.type === 'use';
        this.toggle(this.touchFireEl, 'build-mode', isBuild);
        const fireLabel = isBuild ? 'PONER' : isUse ? 'USAR' : 'FUEGO';
        if (this.touchFireLabelEl.textContent !== fireLabel) this.touchFireLabelEl.textContent = fireLabel;
      }
    }

    // Mira: se abre y se cierra con la dispersión real del arma
    this.toggle(this.cross, 'build', !!p.buildType);
    this.toggle(this.cross, 'item', !p.buildType && !w);
    this.toggle(this.cross, 'hidden', g.inventoryOpen || p.scoped || p.flying || !!p.drop);
    this.toggle(this.scopeEl, 'hidden', g.inventoryOpen || !p.scoped);
    const pxPerDeg = innerHeight / g.camera.fov;
    // Agachado y firme: trazos más cortos, juntos y de otro color.
    const firm = !!p.braced && !!w && !p.buildType;
    this.toggle(this.cross, 'braced', firm);
    this.cross.style.setProperty('--gap', ((firm ? 2.5 : 4) + p.spread * pxPerDeg).toFixed(1) + 'px');
    this.hitT = Math.max(0, this.hitT - dt);
    if (this.hitT > 0 || this.last.hitOn) {
      // La marca salta al acertar y se encoge mientras se apaga.
      this.last.hitOn = this.hitT > 0;
      this.hitEl.style.opacity = Math.min(1, this.hitT * 8);
      this.hitEl.style.transform = `rotate(45deg) scale(${(1 + this.hitT * 1.7).toFixed(2)})`;
    }
    if (p.using) {
      this.actionBar.style.opacity = 1;
      this.actionBar.firstElementChild.style.width = (100 * p.using.t / p.using.def.time) + '%';
      this.set('actionlabel', 'Usando ' + p.using.def.name.toLowerCase());
    } else if (p.reloading && w && !p.buildType) {
      this.actionBar.style.opacity = 1;
      this.actionBar.firstElementChild.style.width = (100 * p.reloadT / w.def.reload) + '%';
      this.set('actionlabel', 'Recargando');
    } else {
      this.actionBar.style.opacity = 0;
      // Cargador vacío: recordatorio bajo la mira.
      const dry = !!w && !p.buildType && w.mag === 0;
      this.set('actionlabel', !dry ? '' : p.inv.ammo[w.def.ammo] > 0 ? (g.input.touchMode ? 'Recargar' : 'R · Recargar') : 'Sin munición');
    }

    // Modo vuelo
    this.toggle(this.flyEl, 'hidden', !p.flying);
    if (p.flying) {
      const b = p.body, boost = g.input.down('ShiftLeft') ? 3 : 1;
      this.set('flyinfo', `${Math.round(p.flySpeed * boost)} m/s · X ${Math.round(b.x)} · Z ${Math.round(b.z)} · altura ${Math.round(b.y)} m`);
    }

    // Lanzamiento: altura sobre lo que hay debajo y aviso del propulsor
    this.toggle(this.dropEl, 'hidden', !p.drop);
    if (p.drop) {
      const h = Math.max(0, Math.round(p.drop.height));
      const brake = Math.round(brakeHeight(p.body.vy));
      this.set('dropinfo', p.drop.phase === 'brake' ? `PROPULSOR · ${h} m`
        : `${h} m · ${Math.round(-p.body.vy)} m/s · frena a ${brake} m`);
      const fill = Math.round(Math.min(100, h * 100 / DROP.ALT)), mark = Math.round(Math.min(100, brake * 100 / DROP.ALT));
      if (this.last.dropFill !== fill) { this.last.dropFill = fill; $('dropfill').style.width = fill + '%'; }
      if (this.last.dropMark !== mark) { this.last.dropMark = mark; $('dropbrake').style.left = mark + '%'; }
      this.toggle(this.dropEl, 'brake', p.drop.phase === 'brake');
    }

    // Daño
    this.vigT = Math.max(0, this.vigT - dt * 1.4);
    const low = p.alive && p.health <= 30 ? 0.25 + 0.1 * Math.sin(performance.now() * 0.006) : 0;
    const vig = Math.round(Math.max(this.vigT, low) * 50) / 50;
    if (this.last.vig !== vig) { this.last.vig = vig; this.vig.style.opacity = vig; }
    this.shVigT = Math.max(0, this.shVigT - dt * 2.2);
    this.shieldVig.style.opacity = this.shVigT * 0.8;
    this.shHitT = Math.max(0, this.shHitT - dt);
    this.shBreakT = Math.max(0, this.shBreakT - dt);
    this.shUpT = Math.max(0, this.shUpT - dt);
    this.toggle(this.shieldBar, 'hit', this.shHitT > 0);
    this.toggle(this.shieldBar, 'broken', this.shBreakT > 0);
    this.toggle(this.shieldBar, 'charge', this.shUpT > 0);
    this.toggle(this.shieldBar, 'empty', p.shield <= 0);
    this.drawEnemy(dt);
    this.dirT = Math.max(0, this.dirT - dt * 1.2);
    this.dmgDir.style.opacity = this.dirT;
    if (this.dirT > 0) this.dmgDir.style.transform = `rotate(${this.dirAngle}rad)`;

    this.updateNotices(dt);
    if (g.time > HINT_TIME || g.input.touchMode) this.toggle(this.keysEl, 'gone', true);

    // Brújula: la cinta se desplaza con el rumbo.
    const hd = Math.round(heading(p.yaw) * 2) / 2;
    if (this.last.heading !== hd && this.tapeEl) {
      this.last.heading = hd;
      this.tapeEl.style.transform = `translate3d(${(-(360 + hd) * DEG_PX).toFixed(1)}px,0,0)`;
      this.set('compassdeg', String(Math.round(hd) % 360).padStart(3, '0'));
    }
    this.toggle($('compass'), 'hidden', !!p.drop || p.flying || p.scoped);

    // Lluvia en pantalla: sigue a la lluvia real y se apaga bajo techo y con la mira.
    const wet = p.scoped ? 0 : Math.round(Math.min(1, (g.weather?.rain || 0) * (1 - (g.coverK || 0)) * (p.drop ? 1.25 : 1)) * 20) / 20;
    if (this.last.wet !== wet) {
      this.last.wet = wet;
      this.rainEl.style.opacity = (wet * 0.85).toFixed(2);
      this.rainEl.classList.toggle('off', wet <= 0);
    }

    // Tormenta
    const z = g.zone, out = p.alive && !p.flying && !p.drop && z.outside(p.body.x, p.body.z);
    this.toggle($('zonewarn'), 'on', out);
    if (out) this.set('zonedist', `Zona segura a ${safeDistance(z.margin(p.body.x, p.body.z))} m · −${z.dps} por segundo`);
    const tint = Math.round((g.stormK || 0) * 40) / 40;
    if (this.last.tint !== tint) { this.last.tint = tint; this.storm.style.opacity = tint * 0.5; }
    this.toggle(this.vig, 'critical', p.alive && p.health <= 30);
    this.toggle($('zoneinfo'), 'closing', z.closing);
    this.set('zonelabel', z.done ? 'Tormenta cerrada' : z.closing ? 'La tormenta avanza' : g.dropping ? 'Tormenta en espera' : 'Avanza en');
    this.set('zonetime', z.done ? '' : clock(z.timer));
    const ph = PHASES[z.phase], left = z.done || !ph ? 0 : Math.round(phaseLeft(z.timer, z.closing ? ph.shrink : ph.hold) * 100);
    if (this.last.zoneLeft !== left) { this.last.zoneLeft = left; $('zonebar').style.width = left + '%'; }

    if ((this.mapTick++ & 1) === 0) this.drawMap(); // el minimapa se redibuja un fotograma sí y otro no
  }

  // Barras de escudo e integridad sobre el último rival dañado. Siguen su cabeza
  // en pantalla y solo tocan el DOM cuando cambia algún valor.
  drawEnemy(dt) {
    const el = this.enemyEl, a = this.enemyRef;
    if (!a || this.enemyT <= 0) {
      if (a) { this.enemyRef = null; el.style.opacity = 0; }
      return;
    }
    if (!a.alive) this.enemyT = Math.min(this.enemyT, 0.6);
    this.enemyT -= dt;
    const b = a.body, s = this.game.fx.toScreen(b.x, b.y + b.h + 0.42, b.z);
    if (s.z > 1 || this.enemyT <= 0) { el.style.opacity = 0; return; }
    el.style.opacity = Math.min(1, this.enemyT * 4);
    el.style.left = ((s.x * 0.5 + 0.5) * innerWidth).toFixed(1) + 'px';
    el.style.top = ((-s.y * 0.5 + 0.5) * innerHeight).toFixed(1) + 'px';
    // Las máquinas sin bando tienen menos integridad: la barra va en proporción a la suya.
    const sh = Math.round(Math.max(0, Math.min(100, a.shield))), hp = Math.round(Math.max(0, Math.min(100, a.health * 100 / (a.maxHealth || 100))));
    if (this.last.enemySh !== sh) { this.last.enemySh = sh; this.enemyShield.style.width = sh + '%'; }
    if (this.last.enemyHp !== hp) { this.last.enemyHp = hp; this.enemyHealth.style.width = hp + '%'; }
    this.toggle(el, 'bare', sh <= 0);
    this.toggle(el, 'low', hp <= 30);
  }

  drawMap() {
    const g = this.game, c = this.map, k = MAP_K, p = g.player, z = g.zone;
    const px = (p.body.x + ARENA) * k, py = (p.body.z + ARENA) * k, zx = (z.x + ARENA) * k, zy = (z.z + ARENA) * k;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(this.mapBg, 0, 0);
    c.setTransform(2, 0, 0, 2, 0, 0);
    if (g.build) {
      c.fillStyle = '#b48cff';
      for (const pc of g.build.pieces.values()) c.fillRect((pc.mesh.position.x + ARENA) * k - 1, (pc.mesh.position.z + ARENA) * k - 1, 2, 2);
    }
    // Cápsulas sin abrir: rombos ámbar
    c.fillStyle = 'rgba(255,194,71,0.85)';
    c.beginPath();
    for (const pod of g.items.pods) {
      if (pod.open) continue;
      const x = (pod.x + ARENA) * k, y = (pod.z + ARENA) * k;
      c.moveTo(x, y - 1.6); c.lineTo(x + 1.6, y); c.lineTo(x, y + 1.6); c.lineTo(x - 1.6, y);
    }
    c.fill();
    // Tormenta: rayado fuera del anillo y borde coral
    const r = Math.max(0.5, z.radius * k);
    c.beginPath();
    c.rect(0, 0, MAP, MAP);
    c.arc(zx, zy, r, 0, Math.PI * 2, true);
    c.fillStyle = 'rgba(255,40,85,0.22)';
    c.fill('evenodd');
    if (this.hatch) { c.fillStyle = this.hatch; c.fill('evenodd'); }
    c.beginPath(); c.arc(zx, zy, r, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(255,61,90,0.3)'; c.lineWidth = 4; c.stroke();
    c.strokeStyle = '#ff5d78'; c.lineWidth = 1.4; c.stroke();
    if (!z.done) {
      // Siguiente círculo y, si el jugador está fuera de él, la línea más corta para entrar.
      const nr = Math.max(0.5, z.nextRadius * k);
      c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = 1; c.setLineDash([3, 3]);
      c.beginPath(); c.arc(zx, zy, nr, 0, Math.PI * 2); c.stroke();
      c.setLineDash([]);
      if (Math.hypot(px - zx, py - zy) > nr + 1.5) {
        nearestOnCircle(_near, px, py, zx, zy, nr);
        c.strokeStyle = 'rgba(34,230,255,0.75)'; c.lineWidth = 1;
        c.beginPath(); c.moveTo(px, py); c.lineTo(_near.x, _near.z); c.stroke();
      }
    }
    // Máquinas sin bando cercanas: rombo hueco (dron) o punto rojo (sabueso).
    for (const n of g.npcs || []) {
      if (!n.alive) continue;
      const dx = n.body.x - p.body.x, dz = n.body.z - p.body.z;
      if (dx * dx + dz * dz > NPC_MARK * NPC_MARK) continue;
      const mx = (n.body.x + ARENA) * k, my = (n.body.z + ARENA) * k;
      c.beginPath();
      if (n.kind === 'drone') {
        c.moveTo(mx, my - 3.2); c.lineTo(mx + 3.2, my); c.lineTo(mx, my + 3.2); c.lineTo(mx - 3.2, my); c.closePath();
        c.strokeStyle = '#ff4d6d'; c.lineWidth = 1.3; c.stroke();
      } else {
        c.arc(mx, my, 2, 0, Math.PI * 2);
        c.fillStyle = '#ff5a4d'; c.fill();
        c.strokeStyle = '#2a0f10'; c.lineWidth = 0.8; c.stroke();
      }
    }
    // Jugador: cono de visión y flecha
    c.translate(px, py);
    c.rotate(-p.yaw);
    c.fillStyle = 'rgba(34,230,255,0.16)';
    c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, 26, -Math.PI / 2 - 0.56, -Math.PI / 2 + 0.56); c.closePath(); c.fill();
    c.fillStyle = '#22e6ff'; c.strokeStyle = '#03141a'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(0, -6); c.lineTo(4.5, 5); c.lineTo(0, 2.5); c.lineTo(-4.5, 5); c.closePath();
    c.fill(); c.stroke();
    c.setTransform(1, 0, 0, 1, 0, 0);
  }
}
