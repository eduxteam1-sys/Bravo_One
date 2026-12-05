// Cinemáticas fuera de línea (?cine): la partida avanza a paso fijo (1/fps) con
// una cámara guionizada y cada fotograma se envía como JPEG a un receptor local
// que lo codifica (tools/cine/receiver.py). No depende de la velocidad real:
// tarde lo que tarde cada fotograma, el vídeo sale a `fps` exactos.
//   ?cine            paseo por la ciudad          ?cine=combate   un protagonista contra tres oleadas
//   ?cine=guerra     dos ejércitos en campo abierto
//   &nolock&nodrop&w=1920&h=1080&fps=60&q=ultra&sink=http://127.0.0.1:8141
//   &shot=N   solo ese plano        &every=K   un fotograma de cada K (pruebas)
import * as THREE from 'three';
import { FXQ } from './fxpool.js';
import { MOOD } from './mood.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const smooth = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
const ease = (t) => mix(t, smooth(t), 0.6);

// Planos del paseo: `dur` en segundos, `fov` (o [de, a]), y de dónde a dónde van
// cámara y mirada. `follow`: órbita alrededor de un androide en combate.
const TOUR = [
  { name: 'isla', dur: 7.5, fov: [50, 46], pos: [V(-190, 150, 260), V(-70, 62, 150)], look: [V(10, 10, -10), V(20, 18, 0)] },
  { name: 'calle', dur: 6.5, fov: 58, pos: [V(38.6, 6.4, 75), V(37.6, 7.6, 57)], look: [V(38, 12, 40), V(38, 21, 40)] },
  { name: 'mercado', dur: 6, fov: 50, pos: [V(4, 6.4, 50.5), V(31, 6.9, 49)], look: [V(9, 6.2, 40), V(27, 6.6, 40)] },
  { name: 'torre', dur: 7, fov: 55, pos: [V(64, 7.5, -18), V(72, 46, -8)], look: [V(38, 16, -41), V(36, 42, -52)] },
  { name: 'refineria', dur: 6, fov: 52, pos: [V(154, 17, -36), V(108, 11, -42)], look: [V(128, 11, -70), V(128, 13, -70)] },
  { name: 'estacion', dur: 6, fov: 50, pos: [V(38, 19, 70), V(78, 10.5, 69)], look: [V(64, 10, 53), V(68, 9, 53)] },
  { name: 'combate', dur: 8, fov: 60, follow: true },
  { name: 'final', dur: 9, fov: [56, 44], pos: [V(6, 9, 30), V(-80, 110, 190)], look: [V(20, 18, -10), V(15, 12, -15)] },
];

export async function runCinematic(api) {
  const P = api.params;
  const W = +P.get('w') || 1920, H = +P.get('h') || 1080, FPS = +P.get('fps') || 60;
  const sink = P.get('sink') || 'http://127.0.0.1:8141';
  const only = P.has('shot') ? +P.get('shot') : -1, every = Math.max(1, +P.get('every') || 1);
  const film = ['combate', 'guerra'].includes(P.get('cine')) ? P.get('cine') : 'paseo';
  const dt = 1 / FPS;

  // Reloj simulado: el mar y las cascadas leen performance.now().
  const real = performance.now.bind(performance);
  let simMs = real();
  performance.now = () => simMs;

  if (film === 'guerra') { FXQ.TRACERS = 420; FXQ.RINGS = 64; FXQ.STARS = 48; FXQ.WRECKS = 120; } // cien androides a la vez
  api.size(W, H);
  api.start('nobuild');
  const g = api.game(), p = g.player, cam = g.camera, b = p.body;
  const post = (path, body) => fetch(sink + path, { method: 'POST', body }).then((r) => r.text());
  await post(`/begin?w=${W}&h=${H}&fps=${FPS}`, '');

  // El jugador es solo el soporte de la cámara: vuela, no cuenta como objetivo y no se dibuja.
  p.flying = true; p.drop = null;
  const HIDDEN = 7; // capa que la cámara no dibuja
  const hidePlayer = () => p.char?.root?.traverse((o) => { if (o.layers.mask !== 1 << HIDDEN) o.layers.set(HIDDEN); });
  // La cámara sale del anillo en los planos aéreos: que eso no cierre la niebla roja de la tormenta.
  const outside = g.zone.outside.bind(g.zone);
  g.zone.outside = (x, z) => (x === cam.position.x && z === cam.position.z ? false : outside(x, z));
  const pos = V(0, 60, 0), look = V(0, 0, -1), dir = V(0, 0, -1);
  const rig = { fov: 55, scale: 1 };
  const applyCamera = () => {
    cam.position.copy(pos);
    cam.up.set(0, 1, 0);
    cam.lookAt(look);
    if (Math.abs(cam.fov - rig.fov) > 1e-4) { cam.fov = rig.fov; cam.updateProjectionMatrix(); }
    p.camDist = 0;
    p.camDir?.copy(dir);
    p.aimOrigin?.copy(pos);
    hidePlayer();
  };
  p.updateCamera = applyCamera;
  p.updateDeadCamera = applyCamera;
  const place = () => {
    dir.copy(look).sub(pos).normalize();
    p.yaw = Math.atan2(-dir.x, -dir.z); p.pitch = Math.asin(dir.y);
    b.x = pos.x - dir.x * 5; b.z = pos.z - dir.z * 5; b.y = pos.y - 2.5;
    b.vx = b.vy = b.vz = 0;
    p.health = 100;
  };
  // Ceder el hilo sin temporizadores (una pestaña en segundo plano los frena).
  const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  // Un paso de simulación; `scale` < 1 es cámara lenta (el vídeo sigue a `fps`).
  const tick = (render, scale = 1) => {
    place();
    const step = dt * scale;
    simMs += step * 1000;
    if (render) api.step(step); else { g.update(step); g.input.endFrame?.(); }
  };
  const settle = async (seconds, each) => {
    for (let i = 0; i < seconds * FPS; i++) {
      each?.();
      tick(false);
      if (i % 120 === 0) { document.title = `CINE preparando ${i}`; await breathe(); }
    }
  };
  // Cámara que no atraviesa muros: desde `focus` hacia `want`, se acorta si hay algo en medio.
  const _ray = V(0, 0, 0);
  const clearOf = (focus, want, out) => {
    _ray.copy(want).sub(focus);
    const len = _ray.length() || 1e-3;
    _ray.multiplyScalar(1 / len);
    const hit = g.world.raycast(focus.x, focus.y, focus.z, _ray.x, _ray.y, _ray.z, len + 0.5);
    const d = hit ? Math.max(1.2, hit.t - 0.5) : len;
    return out.copy(focus).addScaledVector(_ray, d);
  };

  // --- Sonido: se anota qué suena y cuándo; el receptor lo mezcla después -----
  const sounds = [];
  let frameNo = 0;
  const _right = V(0, 0, 0);
  const note = (name, kind, x, y, z, vol = 1) => {
    if (sounds.length > 20000 || !Number.isFinite(x)) return;
    const dx = x - cam.position.x, dy = y - cam.position.y, dz = z - cam.position.z, d = Math.hypot(dx, dy, dz);
    if (d > 150) return;
    _right.set(1, 0, 0).applyQuaternion(cam.quaternion);
    const pan = d > 0.5 ? (dx * _right.x + dz * _right.z) / d : 0;
    sounds.push({ t: +(frameNo / FPS).toFixed(3), n: name, k: kind || '', d: +d.toFixed(1), p: +pan.toFixed(2), v: +vol.toFixed(2), s: +rig.scale.toFixed(2) });
  };
  const tap = (owner, method, fn) => {
    const original = owner[method]?.bind(owner);
    if (!original) return;
    owner[method] = (...args) => { try { fn(...args); } catch { /* solo anota */ } return original(...args); };
  };
  tap(g.sfx, 'shot', (kind, vol, where) => { if (where) note('shot', kind, where.x, where.y, where.z, vol); });
  tap(g.sfx, 'hitAt', (head, x, y, z) => note(head ? 'hit_head' : 'hit_body', '', x, y, z));
  tap(g.sfx, 'shieldHitAt', (x, y, z) => note('shield_hit', '', x, y, z));
  tap(g.sfx, 'shieldDownAt', (x, y, z) => note('shield_down', '', x, y, z));
  tap(g.sfx, 'droneShotAt', (x, y, z) => note('drone_shot', '', x, y, z));
  tap(g.sfx, 'npcDestroyAt', (x, y, z) => note('npc_destroy', '', x, y, z));
  tap(g.fx, 'explosion', (x, y, z) => note('explosion', '', x, y, z));

  // --- Captura ----------------------------------------------------------------
  let sent = 0;
  const t0 = real();
  const capture = async (n, total, name, fades) => {
    frameNo = n;
    const shoot = n % every === 0;
    tick(shoot, rig.scale);
    if (!shoot) return;
    const blob = await new Promise((r) => api.canvas.toBlob(r, 'image/jpeg', 0.95));
    const dim = fades ? Math.min(1, (n + 1) / (FPS * 0.8), (total - n) / (FPS * 2.6)) : 1;
    const title = fades ? clamp01((n - (total - FPS * 4.2)) / (FPS * 1.2)) : 0;
    // text/plain: petición «simple», sin comprobación previa de CORS por fotograma.
    await post(`/frame?i=${sent++}&dim=${dim.toFixed(4)}&title=${title.toFixed(4)}&shot=${name}`, new Blob([blob], { type: 'text/plain' }));
    if (sent % 30 === 0) document.title = `CINE ${n + 1}/${total} · ${((real() - t0) / sent).toFixed(0)} ms/f`;
  };
  const finish = async () => {
    await post('/audio', JSON.stringify({ film, events: sounds }));
    await post(`/end?frames=${sent}`, '');
    document.title = 'CINE DONE';
  };

  const kit = { api, P, g, p, cam, pos, look, rig, FPS, only, tick, settle, clearOf, capture, finish, note };
  if (film === 'guerra') await war(kit); else if (film === 'combate') await battle(kit); else await tour(kit);
}

// ---------------------------------------------------------------------------
// Paseo por la ciudad
// ---------------------------------------------------------------------------
async function tour({ g, cam, pos, look, rig, FPS, only, settle, capture, finish, P }) {
  pos.copy(TOUR[0].pos[0]); look.copy(TOUR[0].look[0]);
  await settle(P.has('pre') ? +P.get('pre') : 15); // que acabe la tregua y empiecen los combates

  // Androide con pelea cerca del centro, para el plano de combate.
  const pickFighter = () => {
    let best = null, bestScore = -1e9;
    for (const a of g.actors) {
      if (!a.alive || a.isPlayer || a.kills === undefined || !a.body) continue;
      const t = a.target, d = Math.hypot(a.body.x - 10, a.body.z - 10);
      let score = -d * 0.4;
      if (t && t.alive && t.body) score += 80 - Math.hypot(t.body.x - a.body.x, t.body.z - a.body.z);
      if (score > bestScore) { bestScore = score; best = a; }
    }
    return best;
  };

  const shots = only >= 0 ? [TOUR[only]] : TOUR;
  const total = shots.reduce((n, s) => n + Math.round(s.dur * FPS), 0);
  const centre = V(0, 0, 0), _c = V(0, 0, 0);
  let n = 0;
  for (const shot of shots) {
    const frames = Math.round(shot.dur * FPS);
    let fighter = null, angle = 0;
    if (shot.follow) {
      fighter = pickFighter();
      if (fighter) { centre.set(fighter.body.x, fighter.body.y + 1.25, fighter.body.z); angle = Math.atan2(cam.position.x - centre.x, cam.position.z - centre.z); }
    }
    for (let f = 0; f < frames; f++, n++) {
      const t = frames > 1 ? f / (frames - 1) : 0, e = ease(t);
      rig.fov = Array.isArray(shot.fov) ? mix(shot.fov[0], shot.fov[1], e) : shot.fov;
      if (shot.follow && fighter) {
        // Si cae, la cámara se queda mirando dónde cayó (la explosión también es plano).
        if (fighter.body) { _c.set(fighter.body.x, fighter.body.y + 1.25, fighter.body.z); centre.lerp(_c, fighter.alive ? 0.12 : 0.02); }
        const a = angle + t * 1.5, r = mix(5.2, 7.2, e), up = mix(1.1, 2.6, e);
        let dx = Math.sin(a) * r, dy = up, dz = Math.cos(a) * r;
        const len = Math.hypot(dx, dy, dz); dx /= len; dy /= len; dz /= len;
        const hit = g.world.raycast(centre.x, centre.y, centre.z, dx, dy, dz, len + 0.5);
        const d = hit ? Math.max(1.4, hit.t - 0.5) : len;
        _c.set(centre.x + dx * d, centre.y + dy * d, centre.z + dz * d);
        if (f === 0) pos.copy(_c); else pos.lerp(_c, 0.25);
        look.copy(centre);
      } else if (shot.pos) {
        pos.lerpVectors(shot.pos[0], shot.pos[1], e);
        look.lerpVectors(shot.look[0], shot.look[1], e);
      }
      const floor = g.world.groundHeight(pos.x, pos.z) + 1.3;
      if (pos.y < floor) pos.y = floor;
      await capture(n, total, shot.name, only < 0);
    }
  }
  await finish();
}

// ---------------------------------------------------------------------------
// Batalla dirigida: un androide protagonista contra tres oleadas
// ---------------------------------------------------------------------------
async function battle({ g, cam, pos, look, rig, FPS, only, settle, clearOf, capture, finish }) {
  const world = g.world;
  const free = (x, z) => {
    for (let r = 0; r < 14; r += 0.9) for (let a = 0; a < 6.28; a += 0.7) {
      const fx = x + Math.cos(a) * r, fz = z + Math.sin(a) * r;
      if (world.isFree(fx, fz, 1.2)) return [fx, fz];
    }
    return [x, z];
  };
  const put = (a, x, z) => {
    const [fx, fz] = free(x, z);
    a.body.x = fx; a.body.z = fz; a.body.y = world.groundHeight(fx, fz) + 0.3;
    a.body.vx = a.body.vy = a.body.vz = 0;
    a.anchor = { x: fx, z: fz };
  };

  // Sin botín al caer: las cajas y sus haces tapan el plano.
  g.items.dropLoot = () => {};
  // Atrezo sin colisión (ramas, matorrales, puestos): la cámara se aparta de lo que tenga a menos de 2 m.
  const props = [];
  for (const batch of world.batches) {
    const mesh = batch.mesh;
    if (!batch.prop || !mesh?.instanceMatrix) continue;
    const m = mesh.instanceMatrix.array;
    for (let i = 0; i < mesh.count; i++) {
      const x = m[i * 16 + 12], z = m[i * 16 + 14];
      if (x > -40 && x < 70 && z > 30 && z < 90 && !props.some((q) => Math.abs(q[0] - x) + Math.abs(q[1] - z) < 0.5)) props.push([x, z]);
    }
  }
  const avoidProps = (v, ground) => {
    if (v.y - ground > 7) return;
    for (const [x, z] of props) {
      const dx = v.x - x, dz = v.z - z, d = Math.hypot(dx, dz);
      if (d < 2.2 && d > 1e-3) { const k = (2.2 - d) / d * 0.6; v.x += dx * k; v.z += dz * k; }
    }
  };

  // Reparto: un protagonista con fusil y veinte rivales; el resto de la isla se retira.
  const bots = g.bots.filter((a) => a.alive);
  const hero = bots.find((a) => a.def.kind === 'rifle');
  const cast = bots.filter((a) => a !== hero && a.def.kind !== 'sniper' && a.char.accent !== hero.char.accent).slice(0, 20);
  for (const a of bots) {
    if (a === hero || cast.includes(a)) continue;
    a.alive = false; a.char.root.visible = false; a.body.x = 9999; a.body.z = 9999;
  }
  // El protagonista es el único cian: sus luces comparten material solo con androides ya retirados.
  const HERO = 0x22e0ff;
  const old = new THREE.Color(hero.char.accent), tint = new THREE.Color(HERO);
  const like = (c) => c && Math.abs(c.r - old.r) + Math.abs(c.g - old.g) + Math.abs(c.b - old.b) < 0.12;
  const seen = new Set();
  hero.char.root.traverse((o) => {
    const m = o.material;
    if (!m || Array.isArray(m) || seen.has(m)) return;
    seen.add(m);
    if (m.emissive && (like(m.emissive) || m.emissive.r + m.emissive.g + m.emissive.b > 0.05)) m.emissive.copy(tint);
    if (like(m.color)) m.color.copy(tint);
    else if (m.isMeshBasicMaterial && m.toneMapped === false && !m.map) m.color.copy(tint).multiplyScalar(2.1);
  });
  hero.char.accent = HERO;
  // Luz principal suave que acompaña al protagonista, como en un rodaje.
  const key = new THREE.PointLight(0xa8d8ff, 26, 15, 1.7);
  g.scene.add(key);
  // Callejón (x ≈ 41) que desemboca en la avenida bajo el monorraíl (z ≈ 50).
  const ROUTE = [[41, 69], [41, 57.5], [21, 50], [1, 49.5]];
  const GROUPS = [
    { at: [41, 50.5], spread: [5, 1.6], n: 6 },
    { at: [15, 48.5], spread: [5, 3], n: 6 },
    { at: [-9, 50], spread: [5, 3], n: 8 },
  ];
  put(hero, ROUTE[0][0], ROUTE[0][1]);
  let next = 0;
  GROUPS.forEach((group, gi) => {
    group.members = [];
    for (let i = 0; i < group.n; i++, next++) {
      const a = cast[next];
      if (!a) break;
      const col = i % 3 - 1, row = Math.floor(i / 3) - 0.5;
      put(a, group.at[0] + col * group.spread[0] * 0.8, group.at[1] + row * group.spread[1]);
      a.group = gi; a.active = false; a.truce = 1e9;
      group.members.push(a);
    }
  });
  hero.truce = 1e9; hero.active = false;
  hero.health = 100; hero.shield = 50; hero.skill = 0.28;
  hero.hitScale = () => 2.4;

  const chest = (a, out) => out.set(a.body.x, a.body.y + 1.3, a.body.z);
  const living = (group) => group.members.filter((a) => a.alive);
  const enemies = () => cast.filter((a) => a.alive && a.active);
  // Los rivales del reparto solo tienen ojos para el protagonista.
  for (const a of cast) {
    a.think = function think() {
      if (!hero.alive) return;
      const line = this.los(hero);
      if (this.target !== hero) { this.react = 0.25; this.lockT = 0; }
      this.target = hero; this.visible = line === 1; this.blockPiece = false;
      if (this.visible) this.seenT = 0;
    };
  }
  hero.think = function think() {
    let best = null, bestD = 1e9, seen = false;
    for (const a of enemies()) {
      const d = Math.hypot(a.body.x - this.body.x, a.body.z - this.body.z), line = this.los(a) === 1;
      const score = d + (line ? 0 : 40) - (a === this.target ? 4 : 0);
      if (score < bestD) { bestD = score; best = a; seen = line; }
    }
    if (best !== this.target) { this.react = 0.12; this.lockT = 1; }
    this.target = best; this.visible = !!best && seen; this.blockPiece = false;
    if (this.visible) this.seenT = 0;
  };
  // El protagonista encaja los golpes (el escudo destella) pero no cae.
  const damage = g.damageActor.bind(g);
  g.damageActor = (victim, amount, attacker, head, point) => damage(victim, victim === hero ? amount * 0.07 : amount, attacker, head, point);
  const _pt = V(0, 0, 0);
  const strike = (victim) => { if (victim?.alive) damage(victim, 400, hero, true, chest(victim, _pt)); };
  const activate = (gi) => {
    for (const a of GROUPS[gi].members) { a.active = true; a.truce = 0; a.anchor = null; }
    hero.active = true; hero.truce = 0; hero.anchor = null;
  };
  const stage = (list, ahead, near, far, arc) => {
    const base = Math.atan2(ahead[0] - hero.body.x, ahead[1] - hero.body.z);
    list.forEach((a, i) => {
      const k = list.length > 1 ? i / (list.length - 1) - 0.5 : 0, r = mix(near, far, (i * 0.618) % 1), ang = base + k * arc;
      put(a, hero.body.x + Math.sin(ang) * r, hero.body.z + Math.cos(ang) * r);
      a.anchor = null;
      a.yaw = Math.atan2(-(hero.body.x - a.body.x), -(hero.body.z - a.body.z));
    });
  };
  let leg = 1; // siguiente punto de la ruta del protagonista
  const upkeep = () => {
    if (hero.health < 60) hero.health = 100;
    hero.mag = hero.def.mag; hero.reloadT = -1; hero.burstPause = Math.min(hero.burstPause, 0.12);
    for (const a of [hero, ...cast]) {
      if (!a.alive || !a.anchor) continue;
      a.body.x = a.anchor.x; a.body.z = a.anchor.z; a.body.vx = a.body.vz = 0;
      a.dest = { x: a.anchor.x, z: a.anchor.z }; a.destT = 5;
    }
    if (hero.active && !hero.anchor && !hero.target) {
      const [wx, wz] = ROUTE[Math.min(leg, ROUTE.length - 1)];
      hero.dest = { x: wx, z: wz }; hero.destT = 5;
    }
    // La luz principal va del lado de la cámara, algo por encima del protagonista.
    _k.set(cam.position.x - hero.body.x, 0, cam.position.z - hero.body.z);
    if (_k.lengthSq() > 1e-4) _k.normalize();
    key.position.set(hero.body.x + _k.x * 2.6, hero.body.y + 3.1, hero.body.z + _k.z * 2.6);
  };
  const _k = V(0, 0, 0);
  const fwd = V(0, 0, -1), right = V(1, 0, 0), _a = V(0, 0, 0), _b = V(0, 0, 0), want = V(0, 0, 0), focus = V(0, 0, 0);
  const heroAxes = (k = 0.08) => {
    _a.set(-Math.sin(hero.yaw), 0, -Math.cos(hero.yaw));
    fwd.lerp(_a, k).normalize();
    right.set(-fwd.z, 0, fwd.x);
  };
  const centroid = (list, out) => {
    if (!list.length) return chest(hero, out);
    out.set(0, 0, 0);
    for (const a of list) { out.x += a.body.x; out.y += a.body.y + 1.2; out.z += a.body.z; }
    return out.multiplyScalar(1 / list.length);
  };

  pos.set(hero.body.x, hero.body.y + 2, hero.body.z - 6); look.set(hero.body.x, hero.body.y + 1.3, hero.body.z);
  const faceFirst = () => { hero.yaw = Math.atan2(-(GROUPS[0].at[0] - hero.body.x), -(GROUPS[0].at[1] - hero.body.z)); };
  await settle(1.5, () => { upkeep(); faceFirst(); });
  heroAxes(1);

  const openAngle = (radius, rise, prefer = 0) => {
    chest(hero, focus);
    let best = prefer, bestD = -1;
    for (let i = 0; i < 12; i++) {
      const a = prefer + i * Math.PI / 6;
      _a.set(focus.x + Math.sin(a) * radius, focus.y + rise, focus.z + Math.cos(a) * radius);
      const d = clearOf(focus, _a, _b).distanceTo(focus) - (i === 0 ? 0 : 0.4 + Math.min(i, 12 - i) * 0.05);
      if (d > bestD) { bestD = d; best = a; }
    }
    return best;
  };

  // Cada plano: `enter` una vez, `frame(t, f)` por fotograma (deja pos/look/fov/scale).
  let victim = null, killT = -1, beat = 0, orbit = 0;
  const SHOTS = [
    { name: 'protagonista', dur: 4.2,
      frame(t) {
        const e = smooth(t);
        chest(hero, focus);
        want.copy(focus).addScaledVector(fwd, mix(4.6, 2.6, e)).addScaledVector(right, mix(-1.4, 0.5, e)); want.y = hero.body.y + mix(0.45, 1.25, e);
        pos.copy(want); look.copy(focus).y += mix(0.1, 0.32, e);
        rig.fov = mix(38, 34, e); rig.scale = 1;
      } },
    { name: 'frente', dur: 3.6,
      frame(t) {
        const e = smooth(t);
        chest(hero, focus);
        want.copy(focus).addScaledVector(fwd, -mix(2.6, 1.9, e)).addScaledVector(right, 0.85); want.y += 0.55;
        pos.copy(want);
        centroid(living(GROUPS[0]), _b); look.lerpVectors(focus, _b, 0.82);
        rig.fov = mix(52, 44, e); rig.scale = 1;
      },
      leave() { activate(0); } },
    { name: 'tiroteo', dur: 6,
      enter() { heroAxes(1); },
      frame(t, f) {
        // Bajo y por detrás del hombro: las trazadoras cruzan el callejón hacia el fondo.
        heroAxes(0.04);
        chest(hero, focus);
        _a.copy(focus).addScaledVector(fwd, -mix(3.4, 2.4, t)).addScaledVector(right, 1.25); _a.y = hero.body.y + mix(0.75, 1.2, t);
        clearOf(focus, _a, _b);
        if (f === 0) pos.copy(_b); else pos.lerp(_b, 0.1);
        if (hero.target) { chest(hero.target, _a); _a.lerp(focus, 0.25); } else _a.copy(focus).addScaledVector(fwd, 8);
        if (f === 0) look.copy(_a); else look.lerp(_a, 0.08);
        rig.fov = 54; rig.scale = 1;
      } },
    { name: 'camara-lenta', dur: 5.2,
      enter() { heroAxes(1); orbit = Math.atan2(right.x * 0.8 + fwd.x, right.z * 0.8 + fwd.z); },
      frame(t, f) {
        chest(hero, focus);
        const a = orbit + smooth(t) * 2.0;
        _a.set(focus.x + Math.sin(a) * 2.7, focus.y + mix(-0.5, 0.5, t), focus.z + Math.cos(a) * 2.7);
        clearOf(focus, _a, _b);
        if (f === 0) pos.copy(_b); else pos.lerp(_b, 0.2);
        look.copy(focus); look.y += 0.15;
        rig.fov = 40; rig.scale = mix(0.5, 0.16, smooth(Math.min(1, t * 4))) + 0.5 * smooth((t - 0.85) / 0.15);
      } },
    { name: 'baja', dur: 4.2,
      enter() {
        victim = hero.target?.alive ? hero.target : living(GROUPS[0])[0] || enemies()[0]; killT = -1;
        if (victim) { chest(victim, focus); orbit = Math.atan2(hero.body.x - victim.body.x, hero.body.z - victim.body.z) + 2.3; }
      },
      frame(t, f) {
        if (victim?.body) { chest(victim, _a); if (victim.alive) focus.lerp(_a, 0.2); }
        if (victim?.alive && t > 0.34) strike(victim);
        if (victim && !victim.alive && killT < 0) killT = t;
        const a = orbit + t * 1.1;
        _a.set(focus.x + Math.sin(a) * 5.6, focus.y + 0.5 + t * 0.9, focus.z + Math.cos(a) * 5.6);
        clearOf(focus, _a, _b);
        if (f === 0) pos.copy(_b); else pos.lerp(_b, 0.15);
        look.copy(focus);
        rig.fov = 44; rig.scale = killT < 0 ? 0.8 : mix(0.2, 1, smooth((t - killT - 0.5) / 0.15));
      },
      leave() { for (const a of living(GROUPS[0])) strike(a); leg = 2; activate(1); } },
    { name: 'avance', dur: 7,
      enter() { stage(living(GROUPS[1]), ROUTE[2], 11, 18, 1.3); heroAxes(1); beat = 0; },
      frame(t, f) {
        heroAxes(0.05);
        chest(hero, focus);
        _a.copy(focus).addScaledVector(fwd, -4.4).addScaledVector(right, 1.1); _a.y += 0.9;
        clearOf(focus, _a, _b);
        if (f === 0) pos.copy(_b); else pos.lerp(_b, 0.28);
        _a.copy(focus).addScaledVector(fwd, 9); _a.y += 0.1;
        if (f === 0) look.copy(_a); else look.lerp(_a, 0.1);
        rig.fov = 62; rig.scale = 1;
        if (t - beat > 0.3) { beat = t; strike(hero.target); }
      } },
    { name: 'avenida', dur: 6,
      enter() { beat = 0; orbit = openAngle(8.5, 0.4, Math.atan2(cam.position.x - hero.body.x, cam.position.z - hero.body.z) + 1.2); },
      frame(t, f) {
        // Plano general bajo, de lado: el protagonista y sus rivales con la ciudad de fondo.
        chest(hero, focus);
        centroid(enemies(), _a); _a.lerp(focus, 0.55);
        const a = orbit + t * 0.35;
        want.set(focus.x + Math.sin(a) * 8.5, hero.body.y + mix(0.7, 1.8, t), focus.z + Math.cos(a) * 8.5);
        clearOf(focus, want, _b);
        if (f === 0) { pos.copy(_b); look.copy(_a); } else { pos.lerp(_b, 0.5); look.lerp(_a, 0.08); }
        rig.fov = 50; rig.scale = 1;
        if (t - beat > 0.34) { beat = t; strike(hero.target); }
      },
      leave() { for (const a of living(GROUPS[1])) strike(a); leg = 3; activate(2); } },
    { name: 'final', dur: 9.5,
      enter() { stage(living(GROUPS[2]), [hero.body.x, hero.body.z + 1], 6.5, 11, 5.6); beat = 0; orbit = Math.atan2(cam.position.x - hero.body.x, cam.position.z - hero.body.z); },
      frame(t, f) {
        chest(hero, focus);
        const a = orbit + smooth(t) * 3.6, r = mix(5.5, 7.5, t);
        _a.set(focus.x + Math.sin(a) * r, focus.y + mix(0.2, 1.6, t), focus.z + Math.cos(a) * r);
        clearOf(focus, _a, _b);
        if (f === 0) pos.copy(_b); else pos.lerp(_b, 0.55); // pegada a la órbita: no cruza muros al interpolar
        if (f === 0) look.copy(focus); else look.lerp(focus, 0.2);
        rig.fov = 56;
        rig.scale = mix(1, 0.3, smooth(t * 5)) + 0.7 * smooth((t - 0.9) / 0.1);
        if (t > 0.12 && t - beat > 0.085) { beat = t; strike(hero.target || enemies()[0]); }
      },
      leave() { for (const a of cast) strike(a); g.skyFlash.wait = 0.9; } },
    { name: 'vencedor', dur: 7.5,
      enter() {
        hero.anchor = { x: hero.body.x, z: hero.body.z }; hero.truce = 1e9;
        orbit = openAngle(26, 28, Math.atan2(-Math.sin(hero.yaw), -Math.cos(hero.yaw)));
      },
      frame(t) {
        // De su cara a toda la ciudad: la cámara se aleja y sube por el lado despejado.
        const e = smooth(t), far = e * e;
        chest(hero, focus);
        const r = mix(3.2, 26, far);
        pos.set(focus.x + Math.sin(orbit) * r, hero.body.y + mix(1.1, 30, far), focus.z + Math.cos(orbit) * r);
        look.copy(focus); look.y += mix(0.2, 4, e);
        rig.fov = mix(40, 50, e); rig.scale = 1;
      } },
  ];

  const shots = only >= 0 ? [SHOTS[only]] : SHOTS;
  const total = shots.reduce((n, s) => n + Math.round(s.dur * FPS), 0);
  let n = 0;
  if (only > 1) activate(0);
  for (const shot of shots) {
    const frames = Math.round(shot.dur * FPS);
    shot.enter?.();
    for (let f = 0; f < frames; f++, n++) {
      upkeep();
      shot.frame(frames > 1 ? f / (frames - 1) : 0, f);
      const ground = world.groundHeight(pos.x, pos.z);
      avoidProps(pos, ground);
      if (pos.y < ground + 0.35) pos.y = ground + 0.35;
      await capture(n, total, shot.name, only < 0);
    }
    shot.leave?.();
  }
  await finish();
}

// ---------------------------------------------------------------------------
// Guerra: dos ejércitos (azul contra rojo) en un campo despejado
// ---------------------------------------------------------------------------
async function war({ g, cam, pos, look, rig, FPS, only, settle, clearOf, capture, finish }) {
  const world = g.world;
  const CX = 36, CZ = 124, FIELD = 41;      // centro y radio del campo que se despeja
  const groundAt = (x, z) => world.groundHeight(x, z);
  const inField = (x, z, r = FIELD) => Math.hypot(x - CX, z - CZ) < r;

  // --- Despejar el campo: fuera árboles, rocas, atrezo, cápsulas y sus colisiones.
  // Los edificios se quedan (hacen de fondo) y conservan sus colisiones.
  const [s0, s1] = world.structureBoxes || [0, 0];
  const keep = new Set(world.boxes.slice(s0, s1));
  for (let i = world.boxes.length - 1; i >= 0; i--) {
    const box = world.boxes[i];
    if (keep.has(box) || !inField((box.min.x + box.max.x) / 2, (box.min.z + box.max.z) / 2)) continue;
    world.boxes.splice(i, 1);
    world.boxGrid.remove(box);
  }
  const roots = new Set(g.actors.map((a) => a.char?.root || a.root).filter(Boolean));
  for (const o of g.scene.children) {
    if (o.isInstancedMesh && o.instanceMatrix && !/^FX/.test(o.name)) {
      const m = o.instanceMatrix.array;
      let changed = false;
      for (let i = 0; i < o.count; i++) {
        const k = i * 16;
        if ((m[k] || m[k + 5] || m[k + 10]) && inField(m[k + 12], m[k + 14])) { for (let j = 0; j < 12; j++) m[k + j] = 0; changed = true; }
      }
      if (changed) o.instanceMatrix.needsUpdate = true;
    } else if (!o.isLight && !roots.has(o) && o.position.lengthSq() > 4 && inField(o.position.x, o.position.z)) o.visible = false;
  }
  for (let i = world.lights.length - 1; i >= 0; i--) if (inField(world.lights[i].x, world.lights[i].z)) world.lights.splice(i, 1);
  g.lights.rebuild?.();
  g.items.dropLoot = () => {};
  for (const pod of world.pods || []) if (inField(pod.x, pod.z)) pod.opened = pod.open = true;

  // Algo más de luz de luna y dos focos de color sobre cada ejército: es de noche, pero se tiene que ver.
  MOOD.clear.hemi = 0.95; MOOD.clear.moon = 1.9;
  const lampBlue = new THREE.PointLight(0x4aa8ff, 420, 75, 1.5), lampRed = new THREE.PointLight(0xff3a5e, 420, 75, 1.5), key = new THREE.PointLight(0xcfe4ff, 30, 26, 1.6);
  lampBlue.position.set(CX - 24, groundAt(CX - 24, CZ) + 13, CZ);
  lampRed.position.set(CX + 24, groundAt(CX + 24, CZ) + 13, CZ);
  g.scene.add(lampBlue, lampRed, key);

  // --- Ejércitos: 48 contra 48. El bando lo da el color de acento; los azules se repintan.
  const BLUES = [0x22e0ff, 0x3aa0ff, 0x6a7dff, 0x2de2c8, 0x7fd4ff];
  const bots = g.bots.filter((a) => a.alive);
  const blue = [], red = [];
  const painted = new Set();
  for (const a of bots) {
    const side = a.index % 10 < 5 ? blue : red;
    if (side.length >= 48) { a.alive = false; a.char.root.visible = false; a.body.x = 9999; a.body.z = 9999; continue; }
    side.push(a);
    a.team = side === blue ? 0 : 1;
    if (a.team === 0) {
      const old = new THREE.Color(a.char.accent), tint = new THREE.Color(BLUES[a.index % 5]);
      const like = (c) => c && Math.abs(c.r - old.r) + Math.abs(c.g - old.g) + Math.abs(c.b - old.b) < 0.12;
      a.char.root.traverse((o) => {
        const m = o.material;
        if (!m || Array.isArray(m) || painted.has(m)) return;
        painted.add(m);
        if (m.emissive && (like(m.emissive) || m.emissive.r + m.emissive.g + m.emissive.b > 0.05)) m.emissive.copy(tint);
        if (like(m.color)) m.color.copy(tint);
        else if (m.isMeshBasicMaterial && m.toneMapped === false && !m.map) m.color.copy(tint).multiplyScalar(2.1);
      });
      a.char.accent = tint.getHex();
    }
  }
  const armies = [blue, red];
  const FRONT = 19, FILES = 12, GAP = 2.35, RANK = 2.3;
  armies.forEach((army, team) => {
    const sign = team === 0 ? -1 : 1;
    army.forEach((a, i) => {
      const file = i % FILES, rank = Math.floor(i / FILES);
      const x = CX + sign * (FRONT + rank * RANK), z = CZ + (file - (FILES - 1) / 2) * GAP + (rank % 2) * 0.6;
      a.body.x = x; a.body.z = z; a.body.y = groundAt(x, z) + 0.2; a.body.vx = a.body.vy = a.body.vz = 0;
      a.anchor = { x, z }; a.rank = rank; a.truce = 1e9;
      a.face = Math.atan2(sign, 0); // mira al enemigo (yaw: -sin, -cos)
      a.yaw = a.face;
      a.health = 100; a.shield = 50;
    });
  });
  const everyone = [...blue, ...red];
  let phase = 'firmes'; // firmes → carga → combate → fin
  const IDLE = { speed: 0, fwd: 0, strafe: 0, vy: 0, jump: 0, kick: 0, grounded: true, crouch: false, slide: false, sprint: false, build: false, pitch: 0, reloadT: -1, drop: 0 };
  for (const a of everyone) {
    const update = a.update.bind(a);
    a.update = (dt) => {
      update(dt);
      if (!a.anchor || !a.alive) return;
      const b = a.body;
      b.x = a.anchor.x; b.z = a.anchor.z; b.y = groundAt(b.x, b.z); b.vx = b.vy = b.vz = 0; b.grounded = true;
      a.yaw = a.face;
      a.char.root.position.set(b.x, b.y, b.z);
      try { a.char.update(dt, IDLE); } catch { /* la postura es solo estética */ }
    };
  }
  const alive = (team) => armies[team].filter((a) => a.alive);
  for (const a of everyone) {
    a.think = function think() {
      if (phase !== 'combate') { this.target = null; this.visible = false; return; }
      let best = null, bestScore = 1e9;
      for (const o of armies[1 - this.team]) {
        if (!o.alive) continue;
        const d = Math.hypot(o.body.x - this.body.x, o.body.z - this.body.z);
        const score = d + ((this.index * 7 + o.index * 13) % 9) - (o === this.target ? 5 : 0);
        if (score < bestScore) { bestScore = score; best = o; }
      }
      if (best !== this.target) { this.react = 0.1 + Math.random() * 0.25; this.lockT = 0; }
      this.target = best;
      this.visible = !!best && this.los(best) === 1; this.blockPiece = false;
      if (this.visible) this.seenT = 0;
    };
  }
  // La batalla tiene que durar: los disparos entre ellos quitan menos; las bajas las marca el guion.
  const damage = g.damageActor.bind(g);
  g.damageActor = (victim, amount, attacker, head, point) => damage(victim, amount * 0.3, attacker, head, point);
  const _pt = V(0, 0, 0);
  const chest = (a, out) => out.set(a.body.x, a.body.y + 1.3, a.body.z);
  const strike = (victim, by) => { if (victim?.alive) damage(victim, 500, by || victim.lastHitBy || alive(1 - victim.team)[0] || null, true, chest(victim, _pt)); };
  // Cae el más cercano a `at` (alternando bandos) entre `near` y `far` metros.
  let turn = 0;
  const strikeNear = (at, near, far) => {
    const team = turn++ % 2;
    let best = null, bestD = 1e9;
    for (const a of armies[team]) {
      if (!a.alive) continue;
      const d = Math.hypot(a.body.x - at.x, a.body.z - at.z);
      if (d >= near && d <= far && d < bestD) { bestD = d; best = a; }
    }
    if (best && alive(team).length > 7) strike(best);
    return best;
  };
  const upkeep = () => {
    for (const a of everyone) {
      if (!a.alive) continue;
      if (a.anchor) {
        a.body.x = a.anchor.x; a.body.z = a.anchor.z; a.body.vx = a.body.vz = 0;
        a.dest = { x: a.anchor.x, z: a.anchor.z }; a.destT = 5; a.yaw = a.face;
      } else if (phase === 'carga' || !a.target) {
        // A la carga: en línea recta hacia el otro lado, manteniendo la fila.
        const to = a.team === 0 ? 1 : -1;
        a.dest = { x: CX + to * 6, z: a.body.z + (CZ - a.body.z) * 0.15 }; a.destT = 5;
      }
      a.mag = Math.max(a.mag, 4);
    }
  };
  const centre = V(CX, groundAt(CX, CZ), CZ), focus = V(0, 0, 0), want = V(0, 0, 0), _a = V(0, 0, 0), _b = V(0, 0, 0);
  const centroid = (list, out) => {
    out.set(0, 0, 0);
    if (!list.length) return out.copy(centre);
    for (const a of list) { out.x += a.body.x; out.y += a.body.y + 1.2; out.z += a.body.z; }
    return out.multiplyScalar(1 / list.length);
  };
  const lowest = (v, h = 0.5) => { const y = groundAt(v.x, v.z) + h; if (v.y < y) v.y = y; return v; };

  pos.set(CX - 30, centre.y + 8, CZ); look.copy(centre);
  await settle(1.2, upkeep);

  let beat = 0, orbit = 0, victim = null, killT = -1, champion = null;
  const half = (GAP * (FILES - 1)) / 2;
  const SHOTS = [
    { name: 'azules', dur: 4.6,
      frame(t) {
        const e = ease(t), x = CX - FRONT + 3.4, z = mix(CZ - half - 2, CZ + half * 0.5, e);
        pos.set(x, groundAt(x, z) + mix(0.8, 1.25, e), z);
        look.set(CX - FRONT - 2.2, groundAt(CX - FRONT, z) + 1.35, z + 6.5);
        rig.fov = 38; rig.scale = 1;
      } },
    { name: 'rojos', dur: 3.8,
      frame(t) {
        const e = ease(t), x = CX + FRONT - 3.2, z = mix(CZ + half + 2, CZ - half * 0.4, e);
        pos.set(x, groundAt(x, z) + mix(1.7, 1.0, e), z);
        look.set(CX + FRONT + 2.4, groundAt(CX + FRONT, z) + 1.4, z - 6.5);
        rig.fov = 38; rig.scale = 1;
      } },
    { name: 'campo', dur: 5.2,
      enter() { g.skyFlash.wait = 1.1; },
      frame(t) {
        const e = smooth(t);
        pos.set(CX + mix(-7, 0, e), centre.y + mix(3.5, 13, e), CZ + mix(30, 36, e));
        lowest(pos, 1.2);
        look.set(CX, centre.y + 1, CZ - 2);
        rig.fov = mix(52, 58, e); rig.scale = 1;
        if (t > 0.62 && phase === 'firmes') { phase = 'carga'; for (const a of everyone) a.anchor = null; }
      } },
    { name: 'carga', dur: 4.8,
      enter() { phase = 'carga'; for (const a of everyone) a.anchor = null; },
      frame(t, f) {
        // A ras de suelo, junto a la primera fila azul, corriendo con ella.
        centroid(alive(0).filter((a) => a.rank === 0), focus);
        want.set(focus.x + 3.5, groundAt(focus.x + 3.5, CZ - half - 4) + 0.9, CZ - half - 4.5);
        if (f === 0) pos.copy(want); else pos.lerp(want, 0.2);
        _a.set(focus.x + 5, focus.y, CZ + 2);
        if (f === 0) look.copy(_a); else look.lerp(_a, 0.2);
        rig.fov = 52; rig.scale = mix(1, 0.3, smooth((t - 0.72) / 0.2));
      },
      leave() { phase = 'combate'; for (const a of everyone) a.truce = 0; } },
    { name: 'choque', dur: 7,
      enter() { phase = 'combate'; for (const a of everyone) { a.truce = 0; a.anchor = null; } beat = 0; },
      frame(t) {
        // En medio de los dos frentes, a cámara lenta, mientras se cruzan los disparos.
        const a = -0.9 + smooth(t) * 2.2;
        pos.set(CX + Math.sin(a) * 2.5, centre.y + mix(0.9, 1.5, t), CZ + Math.cos(a) * 2.5 - 9 + t * 5);
        lowest(pos, 0.7);
        look.set(CX + Math.sin(a + 1.6) * 9, centre.y + 1.3, CZ + Math.cos(a + 1.6) * 4);
        rig.fov = 62;
        rig.scale = t < 0.7 ? mix(0.3, 0.22, t) : mix(0.22, 1, smooth((t - 0.7) / 0.2));
        if (t > 0.1 && t - beat > 0.055) { beat = t; strikeNear(pos, 4, 18); }
      } },
    { name: 'cenital', dur: 5,
      enter() { beat = 0; },
      frame(t) {
        const a = 0.5 + t * 0.8;
        pos.set(CX + Math.sin(a) * 15, centre.y + mix(24, 32, smooth(t)), CZ + Math.cos(a) * 15);
        look.copy(centre);
        rig.fov = 54; rig.scale = 1;
        if (t - beat > 0.1) { beat = t; strikeNear(centre, 0, 30); }
      } },
    { name: 'duelo', dur: 5,
      enter() {
        // Uno de los rojos que esté recibiendo, cerca del centro.
        victim = null; killT = -1;
        let bestD = 1e9;
        for (const a of alive(1)) { const d = Math.hypot(a.body.x - CX, a.body.z - CZ); if (d < bestD) { bestD = d; victim = a; } }
        if (victim) { chest(victim, focus); orbit = Math.atan2(CX - 40 - victim.body.x, 0) + 0.9; }
      },
      frame(t, f) {
        if (victim?.body) { chest(victim, _a); if (victim.alive) focus.lerp(_a, 0.25); }
        if (victim?.alive && t > 0.4) strike(victim);
        if (victim && !victim.alive && killT < 0) killT = t;
        const a = orbit + t * 1.2;
        want.set(focus.x + Math.sin(a) * 5.2, focus.y + 0.2 + t * 1.1, focus.z + Math.cos(a) * 5.2);
        lowest(want, 0.6);
        if (f === 0) pos.copy(want); else pos.lerp(want, 0.3);
        look.copy(focus);
        rig.fov = 44; rig.scale = killT < 0 ? mix(0.9, 0.45, smooth(t / 0.4)) : mix(0.18, 1, smooth((t - killT - 0.42) / 0.12));
      } },
    { name: 'travesia', dur: 8,
      enter() { beat = 0; },
      frame(t) {
        // Atraviesa el campo de punta a punta a cámara lenta; las bajas van cayendo a su paso.
        const e = ease(t), z = mix(CZ + half - 5, CZ - half - 6, e), x = CX - 3 + Math.sin(t * 5) * 2.2;
        pos.set(x, groundAt(x, z) + mix(1.5, 1.9, t), z);
        look.set(CX - 3 + Math.sin(t * 5 + 0.8) * 5, groundAt(CX, z - 12) + 1.2, z - 12);
        rig.fov = 64; rig.scale = mix(0.3, 0.24, t) + 0.7 * smooth((t - 0.93) / 0.07);
        _a.set(pos.x, 0, pos.z - 7);
        if (t - beat > 0.035) { beat = t; strikeNear(_a, 0, 9); }
      },
      leave() {
        // Queda en pie un puñado del bando con más supervivientes.
        const win = alive(0).length >= alive(1).length ? 0 : 1;
        for (const a of alive(1 - win)) strike(a);
        const rest = alive(win).sort((p, q) => Math.hypot(p.body.x - CX, p.body.z - CZ) - Math.hypot(q.body.x - CX, q.body.z - CZ));
        champion = rest[0] || null;
        rest.slice(12).forEach((a) => strike(a, champion));
        phase = 'fin';
        for (const a of everyone) if (a.alive) { a.truce = 1e9; a.anchor = { x: a.body.x, z: a.body.z }; a.face = a.yaw; }
        g.skyFlash.wait = 1.4;
      } },
    { name: 'vencedores', dur: 7.5,
      enter() {
        if (champion) { chest(champion, focus); orbit = Math.atan2(-Math.sin(champion.yaw), -Math.cos(champion.yaw)); } else { focus.copy(centre); orbit = 0; }
      },
      frame(t) {
        const e = smooth(t), far = e * e;
        if (champion) chest(champion, focus);
        const r = mix(3.4, 34, far);
        pos.set(focus.x + Math.sin(orbit + far * 0.8) * r, focus.y - 0.2 + mix(0, 30, far), focus.z + Math.cos(orbit + far * 0.8) * r);
        lowest(pos, 0.6);
        look.copy(focus).lerp(centre, far); look.y += mix(0.15, 2, e);
        rig.fov = mix(40, 52, e); rig.scale = 1;
      } },
  ];

  const shots = only >= 0 ? [SHOTS[only]] : SHOTS;
  const total = shots.reduce((n, s) => n + Math.round(s.dur * FPS), 0);
  let n = 0;
  if (only > 2) { phase = 'combate'; for (const a of everyone) { a.anchor = null; a.truce = 0; } }
  for (const shot of shots) {
    const frames = Math.round(shot.dur * FPS);
    shot.enter?.();
    for (let f = 0; f < frames; f++, n++) {
      upkeep();
      shot.frame(frames > 1 ? f / (frames - 1) : 0, f);
      key.position.set(mix(pos.x, look.x, 0.45), Math.max(pos.y, groundAt(pos.x, pos.z)) + 5, mix(pos.z, look.z, 0.45));
      await capture(n, total, shot.name, only < 0);
    }
    shot.leave?.();
  }
  await finish();
}
