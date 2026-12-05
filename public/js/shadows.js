// Sombras: encaje de la caja de la luna por delante de la cámara, ajustada a
// la rejilla de téxeles (los bordes no reptan al andar), y sombras de contacto
// baratas bajo todos los personajes en un solo dibujo.
import * as THREE from 'three';

export const SHADOW = { LEAD: 16, DISTANCE: 150, FAR: 320, BIAS: -0.0004, NORMAL_BIAS: 0.05, INTENSITY: 0.92 };
export const BLOBS = { MAX: 128, FAR: 210, RADIUS: 0.62, LIFT: 5 };

// Base ortonormal de la cámara de sombras para una dirección de luz dada (la
// misma que construye `lookAt` con el eje Y hacia arriba). Arrays planos.
export function shadowBasis(dir) {
  const len = Math.hypot(dir[0], dir[1], dir[2]) || 1, d = [dir[0] / len, dir[1] / len, dir[2] / len];
  // derecha = arriba × dirección
  let r = [d[2], 0, -d[0]];
  const rl = Math.hypot(r[0], r[1], r[2]) || 1;
  r = [r[0] / rl, r[1] / rl, r[2] / rl];
  const u = [d[1] * r[2] - d[2] * r[1], d[2] * r[0] - d[0] * r[2], d[0] * r[1] - d[1] * r[0]];
  return { dir: d, right: r, up: u };
}

// Centro de la caja de sombras: el punto dado, movido al múltiplo de téxel más
// cercano en los dos ejes del plano de la luz. La profundidad no se toca.
// `texel` = 2 · semilado / lado del mapa. Escribe [x, y, z] en `out`.
export function snapShadowCenter(out, x, y, z, basis, texel) {
  const { dir, right, up } = basis;
  const a = Math.round((x * right[0] + y * right[1] + z * right[2]) / texel) * texel;
  const b = Math.round((x * up[0] + y * up[1] + z * up[2]) / texel) * texel;
  const c = x * dir[0] + y * dir[1] + z * dir[2];
  out[0] = right[0] * a + up[0] * b + dir[0] * c;
  out[1] = right[1] * a + up[1] * b + dir[1] * c;
  out[2] = right[2] * a + up[2] * b + dir[2] * c;
  return out;
}

// ¿Lleva sombra de contacto este personaje? Vivo, en el suelo o cerca de él y
// a una distancia en la que todavía se distingue.
export function blobAlpha(height, camD2) {
  if (!(camD2 < BLOBS.FAR * BLOBS.FAR) || !(height < BLOBS.LIFT)) return 0;
  return 1 - Math.max(0, height) / BLOBS.LIFT;
}

const BLOB_VERTEX = `
  attribute vec4 aBlob;   // xyz: punto de apoyo, w: opacidad
  uniform float uFogNear, uFogFar, uRadius;
  varying vec2 vUv; varying float vAlpha;
  void main() {
    float spread = uRadius * (1.8 - 0.8 * aBlob.w);   // en el aire se abre y se aclara
    vec3 world = vec3(aBlob.x + position.x * spread, aBlob.y, aBlob.z + position.y * spread);
    vec4 mv = viewMatrix * vec4(world, 1.0);
    vUv = uv;
    vAlpha = aBlob.w * (1.0 - smoothstep(uFogNear, uFogFar, -mv.z));
    gl_Position = projectionMatrix * mv;
  }`;
const BLOB_FRAGMENT = `
  varying vec2 vUv; varying float vAlpha;
  void main() {
    float d = length(vUv - 0.5) * 2.0;
    float a = pow(max(0.0, 1.0 - d), 1.5) * vAlpha * 0.62;
    if (a < 0.004) discard;
    gl_FragColor = vec4(0.0, 0.0, 0.0, a);
  }`;

export class BlobShadows {
  constructor(scene, world) {
    this.world = world;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    this.data = new THREE.InstancedBufferAttribute(new Float32Array(BLOBS.MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aBlob', this.data);
    geometry.instanceCount = 0;
    this.uniforms = { uFogNear: { value: 40 }, uFogFar: { value: 420 }, uRadius: { value: BLOBS.RADIUS } };
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: BLOB_VERTEX, fragmentShader: BLOB_FRAGMENT,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    this.mesh.name = 'Sombras de contacto';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  update(actors, camera, fog) {
    const a = this.data.array, cam = camera.position, world = this.world;
    let n = 0;
    for (let i = 0; i < actors.length && n < BLOBS.MAX; i++) {
      const actor = actors[i], b = actor.body;
      if (!actor.alive || !b || actor.drop || actor.flying || actor.inView === false || actor.hover) continue;
      const dx = b.x - cam.x, dy = b.y - cam.y, dz = b.z - cam.z;
      // En el suelo, la sombra va donde pisa (también sobre tejados y rampas).
      const gy = b.grounded ? b.y : Math.max(world.groundHeight(b.x, b.z), b.support ? b.y : -1e9);
      const alpha = blobAlpha(b.y - gy, dx * dx + dy * dy + dz * dz);
      if (alpha <= 0) continue;
      const j = n++ * 4;
      a[j] = b.x; a[j + 1] = gy + 0.04; a[j + 2] = b.z; a[j + 3] = alpha;
    }
    this.mesh.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n) this.data.needsUpdate = true;
    if (fog) { this.uniforms.uFogNear.value = fog.near; this.uniforms.uFogFar.value = fog.far; }
  }
}
