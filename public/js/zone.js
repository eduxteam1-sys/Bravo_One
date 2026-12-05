// El anillo: una tormenta circular que rodea la isla desde el principio y se
// va cerrando por fases. Fuera de ella se pierde integridad.
import * as THREE from 'three';
import { lerp } from './util.js';

// La primera espera es corta: la tormenta se ve en el mar desde el segundo cero
// y empieza a entrar en la isla enseguida.
export const PHASES = [
  { hold: 90, shrink: 110, r: 262, dps: 2 },
  { hold: 70, shrink: 90, r: 145, dps: 4 },
  { hold: 50, shrink: 75, r: 60, dps: 7 },
  { hold: 45, shrink: 70, r: 2, dps: 12 },
];
export const START_RADIUS = 465; // isla de 840 × 840 m: el frente rodea toda la costa desde el inicio
const WALL_HEIGHT = 160;

// El grupo de tres rayos de FX se reutiliza: el aumento de frecuencia no crea
// mallas nuevas ni luces ilimitadas. El audio conserva su propio límite de solapamiento.
export function lightningDelay(random = Math.random(), storm = 0) {
  const r = Math.max(0, Math.min(1, Number.isFinite(random) ? random : 0.5));
  return (0.65 + r * 0.85) * (storm > 0.5 ? 0.8 : 1);
}

const WALL_VERTEX = `varying vec2 vUv; varying vec3 vWorld;
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

// Nubes de tormenta que suben por el muro, vetas incandescentes y un resplandor
// suave alrededor de cada rayo real (`boltPos`, `boltGlow`). El ruido se toma en coordenadas del mundo
// (en metros): no se estira al cerrarse el anillo ni deja costura en el cilindro.
const WALL_FRAGMENT = `varying vec2 vUv; varying vec3 vWorld;
  uniform float time; uniform float strength; uniform vec3 boltPos; uniform float boltGlow;
  uniform vec3 fogColor; uniform float fogNear; uniform float fogFar;
  float hash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float noise(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y);
    float b = mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0)), f.x), f.y);
    return mix(a, b, f.z);
  }
  float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
  void main() {
    // El frente gira despacio alrededor de la isla mientras las nubes suben.
    float turn = time * 0.012, c = cos(turn), s = sin(turn);
    vec2 around = vec2(c * vWorld.x - s * vWorld.z, s * vWorld.x + c * vWorld.z);
    float clouds = fbm(vec3(around * 0.035, vWorld.y * 0.05 - time * 0.35));
    float veins = pow(fbm(vec3(around * 0.11, vWorld.y * 0.16 - time * 0.9) + 17.0), 4.0) * 1.6;
    float low = 1.0 - smoothstep(0.0, 0.5, vUv.y);
    float fade = 1.0 - smoothstep(0.55, 1.0, vUv.y);
    // El muro se enciende solo donde cae un rayo, con caída gaussiana: sin bordes.
    float away = distance(vWorld.xz, boltPos.xz);
    float flash = boltGlow * exp(-away * away / 784.0) * (0.35 + 0.65 * clouds);
    // Masas oscuras de nube carmesí; lo incandescente queda solo en las vetas
    // y el resplandor del rayo, para que se lea como tormenta y no como un atardecer.
    vec3 dark = vec3(0.02, 0.004, 0.016), mid = vec3(0.065, 0.006, 0.02), hot = vec3(1.5, 0.22, 0.03), core = vec3(2.6, 1.7, 0.9);
    float body = smoothstep(0.22, 0.78, clouds);
    vec3 color = mix(dark, mid, body) + hot * veins * veins * veins * 5.0 + core * flash * 0.5;
    // De noche el frente lejano se hunde en la bruma: de cerca es rojo vivo; de lejos, un resplandor.
    float haze = smoothstep(fogNear, fogFar, distance(vWorld, cameraPosition)) * 0.86;
    color = mix(color, fogColor * (1.0 + 0.6 * body) + vec3(0.05, 0.004, 0.012) * body, haze);
    float alpha = strength * fade * (0.74 + 0.22 * body + 0.3 * low + veins * 0.5 + flash * 0.25);
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.95));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class Zone {
  constructor(game, x, z) {
    this.game = game;
    this.x = x; this.z = z;
    this.radius = START_RADIUS;
    this.from = START_RADIUS;
    this.phase = 0;
    this.closing = false;
    this.timer = PHASES[0].hold;
    this.dps = 1;
    this.tick = 0;
    this.done = false;
    this.boltT = 0.6;

    this.wall = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1, WALL_HEIGHT, 128, 1, true),
      new THREE.ShaderMaterial({
        transparent: true, side: THREE.DoubleSide, depthWrite: false,
        uniforms: { time: { value: 0 }, strength: { value: 0.6 }, boltPos: { value: new THREE.Vector3() }, boltGlow: { value: 0 },
          fogColor: { value: new THREE.Color(0x000000) }, fogNear: { value: 1e5 }, fogFar: { value: 2e5 } },
        vertexShader: WALL_VERTEX, fragmentShader: WALL_FRAGMENT,
      }),
    );
    this.wall.position.set(x, WALL_HEIGHT / 2 - 12, z);
    this.wall.renderOrder = 3;
    this.wall.frustumCulled = false;
    this.ring = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff8a5a).multiplyScalar(2.2), transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }), // por encima del blanco: el resplandor lo recoge
    );
    const positions = new Float32Array(97 * 2 * 3), indices = [];
    for (let i = 0; i < 96; i++) indices.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
    this.ring.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.ring.geometry.setIndex(indices);
    this.ring.frustumCulled = false;
    game.scene.add(this.wall, this.ring);
    this.apply();
  }

  apply() {
    this.wall.scale.set(this.radius, 1, this.radius);
    const positions = this.ring.geometry.attributes.position;
    for (let i = 0; i <= 96; i++) for (let side = 0; side < 2; side++) {
      const angle = i / 96 * Math.PI * 2, r = Math.max(0, this.radius - side * 0.45);
      const x = this.x + Math.cos(angle) * r, z = this.z + Math.sin(angle) * r;
      positions.setXYZ(i * 2 + side, x, Math.max(0.65, this.game.world.groundHeight(x, z)) + 0.08, z);
    }
    positions.needsUpdate = true;
  }

  outside(x, z) {
    return Math.hypot(x - this.x, z - this.z) > this.radius;
  }

  // Metros hasta el muro: positivo dentro de la zona segura, negativo fuera.
  margin(x, z) {
    return this.radius - Math.hypot(x - this.x, z - this.z);
  }

  get nextRadius() { return this.done ? this.radius : PHASES[this.phase].r; }

  update(dt) {
    const game = this.game;
    // La cuenta atrás espera a que el jugador tome tierra tras el lanzamiento.
    if (!this.done && !game.dropping) {
      const ph = PHASES[this.phase];
      this.timer -= dt;
      if (this.closing) {
        const t = 1 - Math.max(0, this.timer) / ph.shrink;
        this.radius = lerp(this.from, ph.r, t);
        if (this.timer <= 0) {
          this.radius = ph.r;
          this.closing = false;
          this.phase++;
          if (this.phase >= PHASES.length) this.done = true;
          else this.timer = PHASES[this.phase].hold;
        }
      } else if (this.timer <= 0) {
        this.closing = true;
        this.from = this.radius;
        this.timer = ph.shrink;
        this.dps = ph.dps;
        game.sfx.zone();
        if (game.hud.banner) game.hud.banner(`FASE ${this.phase + 1} · LA TORMENTA SE CIERRA`, `Quema ${ph.dps} de integridad por segundo`, 'storm', 3.2);
        else game.hud.toast('¡La tormenta se cierra!');
      }
      this.apply();
    }
    const u = this.wall.material.uniforms;
    u.time.value = game.time;
    const fog = game.scene.fog;
    if (fog) { u.fogColor.value.copy(fog.color); u.fogNear.value = fog.near; u.fogFar.value = fog.far; }
    u.strength.value = 0.92 + 0.04 * Math.sin(game.time * 2.2);
    u.boltGlow.value = Math.max(0, u.boltGlow.value - dt * 4); // se apaga con el rayo

    // Rayos sobre el muro, casi siempre en el tramo más cercano al jugador.
    this.boltT -= dt;
    if (this.boltT <= 0 && this.radius > 3) {
      this.boltT = lightningDelay(Math.random(), game.stormK);
      const p = game.player.body;
      const toward = Math.atan2(p.z - this.z, p.x - this.x);
      const angle = Math.random() < 0.7 ? toward + (Math.random() - 0.5) * 1.6 : Math.random() * Math.PI * 2;
      const bx = this.x + Math.cos(angle) * this.radius, bz = this.z + Math.sin(angle) * this.radius;
      const by = Math.max(0.5, game.world.groundHeight(bx, bz));
      game.fx.lightning?.(bx, by, bz);
      u.boltPos.value.set(bx, by, bz);
      u.boltGlow.value = 1;
      game.sfx.thunder?.(bx, 30, bz);
    }

    this.tick += dt;
    if (this.tick >= 1) {
      this.tick -= 1;
      for (const a of game.actors) {
        if (a.alive && !a.flying && !a.drop && this.outside(a.body.x, a.body.z)) game.damageActor(a, this.dps, null, false, null);
      }
    }
  }
}
