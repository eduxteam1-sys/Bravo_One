// Lluvia y nieve local: dos dibujos instanciados, movimiento íntegro en la GPU.
// El mapa de alturas incluye cubiertas y edificios para que no llueva dentro.
// Las salpicaduras y las cortinas lejanas viven en js/rainfx.js y comparten
// estos uniformes.
import * as THREE from 'three';
import { clamp, damp, rng32 } from './util.js';
import { gustAt } from './mood.js';

// `rain` es el máximo (calidad ultra); cada nivel dibuja una fracción (`density`).
export const WEATHER_LIMITS = Object.freeze({ rain: 6000, snow: 1100, span: 64, height: 24 });
// Lluvia base por bioma, 0..1. Llueve en toda la isla; el desierto es lo más seco.
export const RAIN_BASE = Object.freeze({ forest: 0.86, meadow: 0.8, compound: 0.82, desert: 0.5, beach: 0.74, ocean: 0.74 });
const MAP_SIZE = 25, MAP_STEP = 3, MAP_SPAN = MAP_SIZE * MAP_STEP;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Fracciones de densidad (0..1). En la cumbre nieva; en el resto llueve siempre.
// Al abandonar la capa baja durante el lanzamiento o en vuelo, las gotas se disipan.
export function precipitationAt(biome, storm = 0, altitude = 0) {
  storm = Number.isFinite(storm) ? clamp(storm, 0, 1) : 0;
  altitude = Number.isFinite(altitude) ? Math.max(0, altitude) : 0;
  const low = 1 - smooth(40, 120, altitude);
  if (biome === 'snow') return { rain: 0, snow: (0.76 + storm * 0.24) * low };
  const rain = RAIN_BASE[biome] ?? 0.8;
  return { rain: (rain + (1 - rain) * storm * 0.85) * low, snow: 0 };
}

const VERTEX = `
  attribute vec4 seed;
  uniform vec3 center;
  uniform vec2 wind, windOffset;
  uniform float time, kind, amount, storm, speed;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vAlpha;
  void main() {
    vUv = uv;
    float snow = kind;
    // El viento llega ya integrado (windOffset): las rachas no hacen saltar las gotas.
    float fallSpeed = mix(speed, 1.15 + seed.w * 1.0, snow);
    vec2 gust = mix(wind, wind * 0.22, snow);
    vec2 drift = vec2(sin(time * 0.7 + seed.w * 91.0), cos(time * 0.55 + seed.w * 53.0)) * snow * 0.55;
    vec2 xz = mod(seed.xz * 64.0 + mix(windOffset, windOffset * 0.22, snow) + drift - center.xz + 32.0, 64.0) + center.xz - 32.0;
    float y = mod(seed.y * 24.0 - time * fallSpeed - center.y + 4.0, 24.0) + center.y - 4.0;
    vec3 base = vec3(xz.x, y, xz.y);
    float dist = length(base - center);
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 falling = normalize(vec3(-gust.x, fallSpeed, -gust.y));
    float width = mix(clamp(dist * 0.0017, 0.016, 0.06), 0.055 + seed.w * 0.075, snow);
    float streakLength = mix(1.0 + seed.w * 1.1 + storm * 0.4, width, snow);
    vec3 world = base + right * position.x * width + mix(falling, up, snow) * position.y * streakLength;
    vWorld = world;
    vAlpha = mix(0.3 + seed.w * 0.16, 0.88, snow) * mix(0.55 + 0.45 * amount, amount, snow) * (1.0 - smoothstep(20.0, 34.0, dist)) * mix(smoothstep(0.6, 3.0, dist), 1.0, snow);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const FRAGMENT = `
  uniform sampler2D surface;
  uniform vec2 surfaceOrigin;
  uniform float kind, flash;
  uniform vec3 tint;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vAlpha;
  void main() {
    vec2 mapUv = (vWorld.xz - surfaceOrigin) / 75.0;
    float surfaceY = texture2D(surface, clamp(mapUv, vec2(0.0), vec2(1.0))).r;
    if (vWorld.y < surfaceY + 0.06) discard;
    float flake = 1.0 - smoothstep(0.13, 0.5, length(vUv - 0.5));
    float streak = (1.0 - smoothstep(0.06, 0.5, abs(vUv.x - 0.5))) * sin(vUv.y * 3.14159265);
    float alpha = mix(streak, flake, kind) * vAlpha;
    if (alpha < 0.01) discard;
    // De noche las gotas toman la luz ambiente (tint) y un relámpago las enciende.
    vec3 color = mix(tint * (0.8 + 0.5 * vUv.y), tint * 1.15 + 0.12, kind) * (1.0 + flash * 2.4);
    gl_FragColor = vec4(color, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function makePrecipitation(scene, maximum, kind, common) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-.5, -.5, 0, .5, -.5, 0, -.5, .5, 0, .5, .5, 0], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  const random = rng32(kind ? 7135 : 5163), seeds = new Float32Array(maximum * 4);
  for (let n = 0; n < seeds.length; n++) seeds[n] = random();
  geometry.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    uniforms: { ...common, kind: { value: kind }, amount: { value: 0 } },
    vertexShader: VERTEX, fragmentShader: FRAGMENT,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = kind ? 'Nevada · copos' : 'Lluvia · gotas';
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 2;
  scene.add(mesh);
  return mesh;
}

// ¿Puede esta caja de colisión parar la lluvia? Lo estrecho y alto (postes,
// mástiles, muros, rótulos de canto) no: solo lo que tiene planta de cubierta.
export function rainRoof(box) {
  if (box.trunk) return false;
  const narrow = Math.min(box.max.x - box.min.x, box.max.z - box.min.z);
  return narrow >= 1.2 || box.max.y - box.min.y <= narrow * 2;
}

export class Weather {
  constructor(scene, camera, world) {
    this.camera = camera;
    this.world = world;
    this.rain = 0;
    this.snow = 0;
    this.time = 0;
    this.density = 0.75;  // fracción de WEATHER_LIMITS.rain que se dibuja (la fija el nivel de calidad)
    this.sheltered = 0;   // 1 si hay cubierta sobre la cámara
    this.surfaceT = 0;
    this.mapX = Infinity;
    this.mapZ = Infinity;
    this.surfaceData = new Float32Array(MAP_SIZE * MAP_SIZE);
    this.surface = new THREE.DataTexture(this.surfaceData, MAP_SIZE, MAP_SIZE, THREE.RedFormat, THREE.FloatType);
    this.surface.minFilter = this.surface.magFilter = THREE.NearestFilter;
    this.surface.needsUpdate = true;
    this.uniforms = {
      center: { value: new THREE.Vector3() }, time: { value: 0 }, storm: { value: 0 },
      wind: { value: new THREE.Vector2(3.6, 1.3) }, windOffset: { value: new THREE.Vector2() }, speed: { value: 24 },
      tint: { value: new THREE.Color(0.32, 0.5, 0.75) }, flash: { value: 0 },
      surface: { value: this.surface }, surfaceOrigin: { value: new THREE.Vector2() },
    };
    this.rainMesh = makePrecipitation(scene, WEATHER_LIMITS.rain, 0, this.uniforms);
    this.snowMesh = makePrecipitation(scene, WEATHER_LIMITS.snow, 1, this.uniforms);
  }

  updateSurface(x, z) {
    const ox = Math.floor(x / MAP_STEP) * MAP_STEP - MAP_SPAN / 2;
    const oz = Math.floor(z / MAP_STEP) * MAP_STEP - MAP_SPAN / 2;
    this.mapX = x; this.mapZ = z;
    this.uniforms.surfaceOrigin.value.set(ox, oz);
    const ground = this.world.groundHeight;
    for (let j = 0; j < MAP_SIZE; j++) for (let i = 0; i < MAP_SIZE; i++) {
      this.surfaceData[j * MAP_SIZE + i] = ground.call(this.world, ox + (i + .5) * MAP_STEP, oz + (j + .5) * MAP_STEP);
    }
    // Recorre solo las celdas cubiertas por cada estructura; no cada edificio
    // para cada gota. Incluye cubiertas construidas durante la propia partida.
    // Postes, mástiles, muros y paneles verticales no son techo, y una caja solo
    // tapa una celda si cubre su zona central: una farola no deja un cubo seco de 3 m.
    for (const box of this.world.boxes || []) {
      if (!rainRoof(box)) continue;
      const i0 = Math.max(0, Math.floor((box.min.x - ox) / MAP_STEP - 0.75) + 1), i1 = Math.min(MAP_SIZE - 1, Math.ceil((box.max.x - ox) / MAP_STEP - 0.25) - 1);
      const j0 = Math.max(0, Math.floor((box.min.z - oz) / MAP_STEP - 0.75) + 1), j1 = Math.min(MAP_SIZE - 1, Math.ceil((box.max.z - oz) / MAP_STEP - 0.25) - 1);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const index = j * MAP_SIZE + i;
        this.surfaceData[index] = Math.max(this.surfaceData[index], box.max.y);
      }
    }
    this.surface.needsUpdate = true;
    const ci = clamp(Math.floor((x - ox) / MAP_STEP), 0, MAP_SIZE - 1), cj = clamp(Math.floor((z - oz) / MAP_STEP), 0, MAP_SIZE - 1);
    this.sheltered = this.surfaceData[cj * MAP_SIZE + ci] > this.camera.position.y + 0.3 ? 1 : 0;
  }

  update(dt, { biome = 'meadow', storm = 0 } = {}) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    dt = Math.min(dt, .1);
    const center = this.camera.position;
    const altitude = center.y - this.world.groundHeight(center.x, center.z);
    const target = precipitationAt(biome, storm, altitude);
    this.time += dt;
    // Rachas: fuera de la tormenta la lluvia respira; dentro cae a tope.
    const k = Number.isFinite(storm) ? clamp(storm, 0, 1) : 0;
    target.rain *= gustAt(this.time) + (1 - gustAt(this.time)) * k;
    const u = this.uniforms, gust = 1 + 0.45 * Math.sin(this.time * 0.37) * Math.sin(this.time * 0.11 + 1.7);
    u.wind.value.set(4.6, 1.7).multiplyScalar((1 + 0.7 * k) * gust);
    u.windOffset.value.addScaledVector(u.wind.value, dt);
    u.windOffset.value.x %= 64; u.windOffset.value.y %= 64;
    u.speed.value = 24 + 8 * k;
    this.rain = damp(this.rain, target.rain, 1.8, dt);
    this.snow = damp(this.snow, target.snow, 1.8, dt);
    this.uniforms.center.value.copy(center);
    this.uniforms.time.value = this.time;
    this.uniforms.storm.value = k;
    this.rainMesh.visible = this.rain > .01;
    this.snowMesh.visible = this.snow > .01;
    this.rainMesh.geometry.instanceCount = Math.floor(WEATHER_LIMITS.rain * clamp(this.density, 0, 1) * this.rain);
    this.snowMesh.geometry.instanceCount = Math.floor(WEATHER_LIMITS.snow * this.snow);
    this.rainMesh.material.uniforms.amount.value = this.rain;
    this.snowMesh.material.uniforms.amount.value = this.snow;
    this.surfaceT -= dt;
    if ((this.rainMesh.visible || this.snowMesh.visible) &&
        (this.surfaceT <= 0 || Math.abs(center.x - this.mapX) > MAP_STEP || Math.abs(center.z - this.mapZ) > MAP_STEP)) {
      this.updateSurface(center.x, center.z);
      this.surfaceT = .3;
    }
  }

  // Las mallas se liberan con la escena; la textura está en un uniform, no en material.map.
  dispose() { this.surface.dispose(); }
}
