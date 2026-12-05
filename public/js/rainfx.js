// Lluvia, segunda capa: salpicaduras en el suelo alrededor de la cámara y
// cortinas de lluvia lejanas. Dos dibujos, todo en la GPU, con los uniformes
// de `Weather` (reloj, centro, mapa de cubiertas): bajo techo no salpica.
import * as THREE from 'three';
import { rng32 } from './util.js';

export const RAINFX = { SPLASHES: 720, SPAN: 36, SHEET_NEAR: 13, SHEET_FAR: 36, SHEET_HEIGHT: 44 };

const SPLASH_VERTEX = `
  attribute vec4 seed;
  uniform vec3 center;
  uniform float time, amount;
  uniform sampler2D surface;
  uniform vec2 surfaceOrigin;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    float cycle = time * (1.5 + seed.w) + seed.y * 10.0;
    float age = fract(cycle), gen = floor(cycle);
    vec2 cell = fract(seed.xz + gen * vec2(0.618, 0.414));      // sitio nuevo en cada ciclo
    vec2 xz = mod(cell * ${RAINFX.SPAN.toFixed(1)} - center.xz + ${(RAINFX.SPAN / 2).toFixed(1)}, ${RAINFX.SPAN.toFixed(1)}) + center.xz - ${(RAINFX.SPAN / 2).toFixed(1)};
    vec2 suv = clamp((xz - surfaceOrigin) / 75.0, vec2(0.0), vec2(1.0));
    float y = texture2D(surface, suv).r;
    // El mapa tiene celdas de 3 m: en pendiente un aro plano flotaría o se hundiría.
    float slope = abs(texture2D(surface, suv + vec2(0.04, 0.0)).r - y) + abs(texture2D(surface, suv + vec2(0.0, 0.04)).r - y);
    float r = mix(0.05, 0.34, age) * (0.7 + seed.w * 0.6);
    vec3 world = vec3(xz.x + position.x * r, y + 0.05, xz.y + position.y * r);
    float away = distance(xz, center.xz);
    vAlpha = (1.0 - age) * amount * step(slope, 0.45) * (1.0 - smoothstep(${(RAINFX.SPAN * 0.36).toFixed(1)}, ${(RAINFX.SPAN * 0.5).toFixed(1)}, away))
      * step(y - 1.5, center.y + 6.0);
    vUv = uv;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }`;
const SPLASH_FRAGMENT = `
  uniform vec3 tint;
  uniform float flash;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    float d = length(vUv - 0.5) * 2.0;
    float ring = smoothstep(0.5, 0.78, d) * (1.0 - smoothstep(0.8, 1.0, d));
    float alpha = (ring + (1.0 - smoothstep(0.0, 0.3, d)) * 0.5) * vAlpha * 0.5;
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(tint * (0.8 + flash * 2.0), alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const SHEET_VERTEX = `
  attribute float layer;
  uniform vec2 wind;
  uniform float speed;
  varying vec2 vUv;
  varying float vLayer;
  void main() {
    vUv = uv; vLayer = layer;
    vec3 p = position;
    p.xz -= wind * (p.y / speed);                        // la cortina cae inclinada, como las gotas
    vec4 world = modelMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;
const SHEET_FRAGMENT = `
  uniform vec3 tint;
  uniform float time, amount, flash;
  varying vec2 vUv;
  varying float vLayer;
  float sheetHash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
  void main() {
    float columns = mix(900.0, 1500.0, vLayer);
    float gx = vUv.x * columns, column = floor(gx), h = sheetHash(column);
    float fall = fract(vUv.y * mix(2.6, 3.4, h) + time * mix(1.5, 1.05, vLayer) * (0.8 + 0.4 * h) + h * 9.0);
    float streak = smoothstep(0.0, 0.25, fall) * (1.0 - smoothstep(0.3 + 0.3 * h, 0.75, fall));
    float thin = pow(clamp(1.0 - abs(fract(gx) - 0.5) * 2.0, 0.0, 1.0), 2.0);
    float on = step(0.62, sheetHash(column + 31.0 + floor(time * 0.7 + h * 5.0)));
    float edge = smoothstep(0.0, 0.2, vUv.y) * (1.0 - smoothstep(0.7, 1.0, vUv.y));
    float alpha = streak * thin * on * edge * amount * mix(0.16, 0.11, vLayer);
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(tint * (0.75 + flash * 2.2), alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

function sheetGeometry() {
  const positions = [], uvs = [], layers = [], indices = [], segments = 48;
  [RAINFX.SHEET_NEAR, RAINFX.SHEET_FAR].forEach((radius, layer) => {
    const base = positions.length / 3;
    for (let i = 0; i <= segments; i++) {
      const a = i / segments * Math.PI * 2;
      for (const top of [0, 1]) {
        positions.push(Math.cos(a) * radius, (top - 0.35) * RAINFX.SHEET_HEIGHT, Math.sin(a) * radius);
        uvs.push(i / segments, top);
        layers.push(layer);
      }
      if (i < segments) { const n = base + i * 2; indices.push(n, n + 1, n + 2, n + 2, n + 1, n + 3); }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('layer', new THREE.Float32BufferAttribute(layers, 1));
  geometry.setIndex(indices);
  return geometry;
}

export class RainFX {
  // `weather`: instancia de Weather (se comparten sus uniformes).
  constructor(scene, weather, { splashes = true, sheets = true } = {}) {
    this.weather = weather;
    const shared = weather.uniforms;
    this.amount = { value: 0 };
    this.sheetAmount = { value: 0 };
    this.meshes = [];
    if (splashes) {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
      geometry.setIndex([0, 1, 2, 2, 1, 3]);
      const random = rng32(9241), seeds = new Float32Array(RAINFX.SPLASHES * 4);
      for (let n = 0; n < seeds.length; n++) seeds[n] = random();
      geometry.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
      geometry.instanceCount = 0;
      this.splashes = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        uniforms: { center: shared.center, time: shared.time, surface: shared.surface, surfaceOrigin: shared.surfaceOrigin,
          tint: shared.tint, flash: shared.flash, amount: this.amount },
        vertexShader: SPLASH_VERTEX, fragmentShader: SPLASH_FRAGMENT,
        transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }));
      this.splashes.name = 'Lluvia · salpicaduras';
      this.splashes.frustumCulled = false;
      this.splashes.visible = false;
      this.splashes.renderOrder = 2;
      scene.add(this.splashes);
      this.meshes.push(this.splashes);
    }
    if (sheets) {
      this.sheets = new THREE.Mesh(sheetGeometry(), new THREE.ShaderMaterial({
        uniforms: { time: shared.time, wind: shared.wind, speed: shared.speed, tint: shared.tint, flash: shared.flash, amount: this.sheetAmount },
        vertexShader: SHEET_VERTEX, fragmentShader: SHEET_FRAGMENT,
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
      }));
      this.sheets.name = 'Lluvia · cortinas lejanas';
      this.sheets.frustumCulled = false;
      this.sheets.visible = false;
      this.sheets.renderOrder = 2;
      scene.add(this.sheets);
      this.meshes.push(this.sheets);
    }
  }

  // `cover` 0..1: cuánto techo hay sobre la cámara (las cortinas se apagan dentro).
  update(camera, cover = 0) {
    const rain = this.weather.rain;
    if (this.splashes) {
      this.amount.value = rain;
      this.splashes.visible = rain > 0.05;
      this.splashes.geometry.instanceCount = Math.floor(RAINFX.SPLASHES * Math.min(1, rain));
    }
    if (this.sheets) {
      this.sheetAmount.value = rain * (1 - cover);
      this.sheets.visible = this.sheetAmount.value > 0.04;
      this.sheets.position.copy(camera.position);
    }
  }

  dispose() {
    for (const mesh of this.meshes) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
}
