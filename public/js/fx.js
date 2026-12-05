// Efectos visuales: trazadoras, fogonazos, chispas, humo y polvo, marcas de
// impacto, explosiones, ondas, rayos, partículas de ambiente y números de daño.
import * as THREE from 'three';
import { PLAYERS } from './util.js';
import { ShellState } from './shield.js';
import { FXQ, Slots, Smokers, Wrecks, tracerTime, scaled } from './fxpool.js';
import { patch, inject, declare } from './materials.js';
import { farGlow } from './palette.js';

// m²: más lejos la envoltura en reposo no se dibuja (de noche no se distingue);
// un golpe sí se ve hasta SHELL_HIT2, y con la mira telescópica a cualquier distancia.
const SHELL_FAR2 = 130 * 130, SHELL_HIT2 = 260 * 260;
const SHELL_COLOR = 0x5ab8ff;
const MAX_CUBES = 420, AMBIENT = 380;
const BOLTS = 3, BOLT_SEGMENTS = 40, ARC_BASE = BOLTS * BOLT_SEGMENTS;
// Hasta dos por androide (tobera y punto lejano) y dos por máquina: en la caída los piden casi todos a la vez.
export const GLOWS = PLAYERS * 2 + 64; // destellos pegados a actores: rival lejano, ojo de máquina, tobera
const FX_FAR2 = 260 * 260; // m²: más lejos de la cámara no se gastan partículas
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _c = new THREE.Color(), _v = new THREE.Vector3(), _n = new THREE.Vector3(), _z = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0), _e = new THREE.Euler();

// Color del polvo que levanta cada superficie.
const DUST = { grass: 0x97a070, sand: 0xdcc18f, snow: 0xf3f7fb, concrete: 0xbcb6aa, wood: 0xa98765, metal: 0xc9b3ff };

// Partículas de ambiente por zona: color, tamaño (m), opacidad, velocidad
// vertical, deriva con el viento y densidad (fracción de partículas visibles).
const AIR = {
  snow: { color: [1, 1, 1], size: 0.085, alpha: 0, vy: -1.5, drift: 0.9, density: 0 },
  forest: { color: [0.32, 0.48, 0.6], size: 0.055, alpha: 0.3, vy: 0.08, drift: 0.3, density: 0.3 },
  meadow: { color: [0.34, 0.42, 0.55], size: 0.045, alpha: 0.26, vy: 0.06, drift: 0.5, density: 0.2 },
  desert: { color: [0.42, 0.36, 0.3], size: 0.06, alpha: 0.34, vy: 0.04, drift: 2.8, density: 0.45 },
  beach: { color: [0.36, 0.45, 0.55], size: 0.04, alpha: 0.26, vy: 0.05, drift: 1.1, density: 0.18 },
  compound: { color: [0.75, 0.3, 0.62], size: 0.035, alpha: 0.3, vy: 0.04, drift: 0.4, density: 0.2 },
  ocean: { color: [0.36, 0.45, 0.55], size: 0.04, alpha: 0.26, vy: 0.05, drift: 1.1, density: 0.18 },
  storm: { color: [3.2, 1.2, 0.4], size: 0.075, alpha: 0.95, vy: 1.7, drift: 3.4, density: 1 },
};
const AIR_KEYS = Object.keys(AIR);

const SPRITE_VERTEX = `attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
  uniform float uScale; uniform float uFogNear; uniform float uFogFar;
  varying vec3 vColor; varying float vAlpha; varying float vFog;
  void main() {
    vColor = aColor; vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFog = smoothstep(uFogNear, uFogFar, -mv.z);
    gl_PointSize = aSize * uScale / max(0.1, -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;
// El humo y el polvo no reciben luz: `uTint` los baja a la luz ambiente de la
// noche y la niebla se los lleva. Lo aditivo (chispas) solo se atenúa con ella.
const spriteFragment = (soft, additive) => `uniform vec3 uTint; uniform vec3 uFogColor;
  varying vec3 vColor; varying float vAlpha; varying float vFog;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = smoothstep(1.0, ${soft.toFixed(2)}, d) * vAlpha;
    if (a < 0.004) discard;
    vec3 spriteColor = vColor * uTint;
    ${additive ? 'spriteColor *= 1.0 - vFog * 0.75;' : 'spriteColor = mix(spriteColor, uFogColor, vFog);'}
    gl_FragColor = vec4(spriteColor, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// --- Reservas en la GPU -------------------------------------------------------
// Trazadoras, ondas, marcas y estrellas de fogonazo son cuatro dibujos
// instanciados. Cada hueco guarda cuándo nació y cuánto dura: el shader lo
// anima con el reloj `uTime`, así que la CPU solo escribe al crear un efecto y
// nada por fotograma. Un hueco caducado se pliega fuera de la pantalla.
const FX_END = `
    #include <tonemapping_fragment>
    #include <colorspace_fragment>`;

// Trazadora que viaja: una cinta de cara a la cámara entre la cola y la cabeza
// del proyectil. `position.x` va de 0 (cola) a 1 (cabeza); `position.y`, de -1 a 1.
export const TRACER_VERTEX = `
  attribute vec3 aFrom; attribute vec3 aTo; attribute vec4 aTint; attribute vec2 aSpan;
  uniform float uTime; uniform float uTail; uniform float uFogNear; uniform float uFogFar;
  varying vec2 vUv; varying vec3 vColor; varying float vFade;
  void main() {
    float trAge = (uTime - aSpan.x) / max(aSpan.y, 0.001);
    float trLive = step(0.0, trAge) * step(trAge, 1.0);
    vec3 trPath = aTo - aFrom;
    float trLen = max(length(trPath), 0.001);
    vec3 trDir = trPath / trLen;
    float trTail = min(uTail, trLen);
    float trHead = clamp(trAge, 0.0, 1.0) * (trLen + trTail);
    float trFront = min(trHead, trLen);
    float trBack = max(0.0, trHead - trTail);
    vec3 trPos = aFrom + trDir * mix(trBack, trFront, position.x);
    vec3 trEye = cameraPosition - trPos;
    float trDist = max(length(trEye), 0.001);
    vec3 trSide = cross(trDir, trEye / trDist);
    float trSideLen = length(trSide);
    trSide = trSideLen > 0.0001 ? trSide / trSideLen : vec3(0.0, 1.0, 0.0);
    // Nunca más fina que un par de píxeles: de lejos sigue leyéndose la dirección del tiro.
    float trWidth = max(aTint.w, trDist * 0.0012);
    trPos += trSide * position.y * trWidth;
    vec4 trView = viewMatrix * vec4(trPos, 1.0);
    vUv = vec2(position.x, position.y);
    vColor = aTint.rgb;
    vFade = trLive * (1.0 - 0.65 * smoothstep(uFogNear, uFogFar, -trView.z)) * smoothstep(0.0, 0.6, trFront - trBack);
    gl_Position = trLive > 0.5 ? projectionMatrix * trView : vec4(0.0, 0.0, 2.0, 1.0);
  }`;
export const TRACER_FRAGMENT = `
  varying vec2 vUv; varying vec3 vColor; varying float vFade;
  void main() {
    float trAcross = 1.0 - abs(vUv.y);
    float trBody = pow(clamp(vUv.x, 0.0, 1.0), 1.7); // sin clamp, una x interpolada negativa da NaN y el resplandor lo extiende en bloques negros
    float trTip = smoothstep(0.82, 1.0, vUv.x);
    float trAlpha = trAcross * trAcross * (0.18 + 0.82 * trBody) * vFade;
    if (trAlpha < 0.003) discard;
    gl_FragColor = vec4(vColor * (1.0 + 2.6 * trTip) * trAlpha, 1.0);${FX_END}
  }`;

// Onda a ras de suelo: un cuadrado que crece y en el que se dibuja un aro.
export const RING_VERTEX = `
  attribute vec4 aCenter; attribute vec4 aShape; attribute vec4 aTint;
  uniform float uTime; uniform float uFogNear; uniform float uFogFar;
  varying vec2 vUv; varying vec3 vColor; varying float vBand;
  void main() {
    float rgAge = (uTime - aCenter.w) / max(aShape.z, 0.001);
    float rgLive = step(0.0, rgAge) * step(rgAge, 1.0);
    float rgT = clamp(rgAge, 0.0, 1.0);
    float rgRadius = mix(aShape.x, aShape.y, 1.0 - (1.0 - rgT) * (1.0 - rgT));
    vec3 rgPos = vec3(aCenter.x + position.x * rgRadius, aCenter.y, aCenter.z + position.y * rgRadius);
    vec4 rgView = viewMatrix * vec4(rgPos, 1.0);
    vUv = position.xy;
    vBand = aShape.w;
    vColor = aTint.rgb * aTint.w * (1.0 - rgT) * rgLive * (1.0 - 0.8 * smoothstep(uFogNear, uFogFar, -rgView.z));
    gl_Position = rgLive > 0.5 ? projectionMatrix * rgView : vec4(0.0, 0.0, 2.0, 1.0);
  }`;
export const RING_FRAGMENT = `
  varying vec2 vUv; varying vec3 vColor; varying float vBand;
  void main() {
    float rgD = length(vUv);
    float rgA = smoothstep(1.0 - vBand - 0.05, 1.0 - vBand * 0.45, rgD) * (1.0 - smoothstep(0.93, 1.0, rgD));
    rgA += 0.12 * (1.0 - smoothstep(0.0, 1.0 - vBand, rgD));
    if (rgA < 0.004) discard;
    gl_FragColor = vec4(vColor * rgA, 1.0);${FX_END}
  }`;

// Marca de impacto pegada a la superficie: hollín que dura y, en el centro, un
// núcleo incandescente que se enfría en medio segundo. Sale premultiplicada:
// el hollín tapa y el núcleo suma luz en un solo dibujo.
export const DECAL_VERTEX = `
  attribute vec4 aPlace; attribute vec4 aFacing; attribute vec4 aAge;
  uniform float uTime; uniform float uFogNear; uniform float uFogFar;
  varying vec2 vUv; varying vec3 vMark;
  void main() {
    float dcSeconds = uTime - aAge.x;
    float dcAge = dcSeconds / max(aAge.y, 0.001);
    float dcLive = step(0.0, dcAge) * step(dcAge, 1.0);
    vec3 dcN = normalize(aFacing.xyz);
    vec3 dcT = normalize(abs(dcN.y) > 0.9 ? cross(dcN, vec3(1.0, 0.0, 0.0)) : cross(dcN, vec3(0.0, 1.0, 0.0)));
    vec3 dcB = cross(dcN, dcT);
    float dcC = cos(aFacing.w), dcS = sin(aFacing.w);
    vec2 dcQ = vec2(position.x * dcC - position.y * dcS, position.x * dcS + position.y * dcC) * aPlace.w;
    vec3 dcPos = aPlace.xyz + dcN * 0.014 + dcT * dcQ.x + dcB * dcQ.y;
    vec4 dcView = viewMatrix * vec4(dcPos, 1.0);
    float dcFog = 1.0 - smoothstep(uFogNear, uFogFar, -dcView.z);
    vUv = position.xy;
    // x: hollín (se va en los dos últimos segundos) · y: calor · z: fase del borde
    vMark = vec3(aAge.w * clamp((1.0 - dcAge) * aAge.y * 0.5, 0.0, 1.0) * dcFog, aAge.z * exp(-dcSeconds * 3.4) * dcFog, aFacing.w);
    gl_Position = dcLive > 0.5 ? projectionMatrix * dcView : vec4(0.0, 0.0, 2.0, 1.0);
  }`;
export const DECAL_FRAGMENT = `
  varying vec2 vUv; varying vec3 vMark;
  void main() {
    float dcD = length(vUv) / (0.84 + 0.16 * sin(atan(vUv.y, vUv.x) * 5.0 + vMark.z * 7.0));
    float dcSoot = (1.0 - smoothstep(0.12, 1.0, dcD)) * vMark.x;
    float dcHot = (1.0 - smoothstep(0.0, 0.55, dcD)) * vMark.y;
    if (dcSoot + dcHot < 0.004) discard;
    gl_FragColor = vec4(vec3(0.016, 0.014, 0.013) * dcSoot + vec3(3.2, 1.15, 0.28) * dcHot, dcSoot * 0.92);${FX_END}
  }`;

// Estrella del fogonazo: cuatro puntas de cara a la cámara que duran un parpadeo.
// No es un punto (gl_PointSize tiene tope): de cerca puede llenar media pantalla.
export const STAR_VERTEX = `
  attribute vec4 aAt; attribute vec4 aLook; attribute vec3 aTint;
  uniform float uTime; uniform float uFogNear; uniform float uFogFar;
  varying vec2 vUv; varying vec3 vColor;
  void main() {
    float stAge = (uTime - aLook.x) / max(aLook.y, 0.001);
    float stLive = step(0.0, stAge) * step(stAge, 1.0);
    vec4 stView = viewMatrix * vec4(aAt.xyz, 1.0);
    float stC = cos(aLook.z), stS = sin(aLook.z);
    vec2 stQ = vec2(position.x * stC - position.y * stS, position.x * stS + position.y * stC);
    stView.xy += stQ * aAt.w * (0.55 + 0.45 * stAge);
    vUv = position.xy;
    vColor = aTint * (1.0 - stAge * stAge) * stLive * (1.0 - 0.7 * smoothstep(uFogNear, uFogFar, -stView.z));
    gl_Position = stLive > 0.5 ? projectionMatrix * stView : vec4(0.0, 0.0, 2.0, 1.0);
  }`;
export const STAR_FRAGMENT = `
  varying vec2 vUv; varying vec3 vColor;
  void main() {
    vec2 stP = abs(vUv);
    float stRays = max(0.0, 1.0 - (stP.x * 7.0 + stP.y)) + max(0.0, 1.0 - (stP.x + stP.y * 7.0));
    float stCore = exp(-dot(vUv, vUv) * 16.0);
    float stA = stRays * stRays * 0.9 + stCore * 1.4;
    if (stA < 0.004) discard;
    gl_FragColor = vec4(vColor * stA, 1.0);${FX_END}
  }`;

// Cuadrado instanciable. `strip`: x de 0 a 1 (trazadoras); si no, de -1 a 1.
function quadGeometry(strip = false) {
  const g = new THREE.InstancedBufferGeometry(), x0 = strip ? 0 : -1;
  g.setAttribute('position', new THREE.Float32BufferAttribute([x0, -1, 0, 1, -1, 0, x0, 1, 0, 1, 1, 0], 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  return g;
}

// Una reserva: malla instanciada con sus atributos (nombre → componentes) y el
// reparto circular de huecos. `write(i)` no existe: cada efecto rellena los suyos.
class GpuPool {
  constructor(scene, name, count, geometry, material, attributes, order) {
    this.count = count;
    this.slots = new Slots(count);
    this.attr = {};
    for (const key in attributes) {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(count * attributes[key]), attributes[key]).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(key, a);
      this.attr[key] = a;
    }
    geometry.instanceCount = count;
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = name;
    this.mesh.frustumCulled = false; // los huecos están repartidos por todo el mapa
    this.mesh.renderOrder = order;
    this.mesh.visible = false;       // hasta el primer efecto no cuesta ni un dibujo
    this.until = 0;                  // instante en que caduca el último efecto vivo
    scene.add(this.mesh);
  }

  // Siguiente hueco. `end`: instante (reloj de FX) en que termina el efecto.
  take(end) {
    if (end > this.until) this.until = end;
    this.mesh.visible = true;
    for (const key in this.attr) this.attr[key].needsUpdate = true;
    return this.slots.take();
  }
}

// Los nacimientos se inicializan muy atrás: todos los huecos empiezan caducados.
const expire = (attribute, component, size) => { for (let i = 0; i < attribute.count; i++) attribute.array[i * size + component] = -1e4; };

// Restos de blindaje: metal oscuro que llega al suelo al rojo y se enfría.
function wreckMaterial() {
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.55, flatShading: true });
  return patch(material, 'wreck', (shader) => {
    declare(shader, 'vertex', 'attribute float aHeat;\nvarying float vHeat;');
    inject(shader, 'vertex', '#include <begin_vertex>', 'vHeat = aHeat;');
    declare(shader, 'fragment', 'varying float vHeat;');
    inject(shader, 'fragment', '#include <emissivemap_fragment>', 'totalEmissiveRadiance += vec3(2.2, 0.5, 0.1) * (vHeat * vHeat);');
  });
}
export { wreckMaterial as _wreckMaterial };

// Escudo ajustado al blindaje real. Cada segmento rígido se instancia entre
// los participantes: sus articulaciones conservan la pose y la energía queda
// a pocos centímetros de la superficie, también entre brazos y piernas.
const SHELL_VERTEX = `attribute vec4 aState; attribute vec4 aHit; attribute float aOffset; attribute vec3 shieldNormal;
  varying vec4 vState; varying vec4 vHit; varying vec3 vWorld; varying vec3 vN; varying vec3 vView; varying float vDepth;
  void main() {
    vState = aState; vHit = aHit;
    vec3 displaced = position + shieldNormal * aOffset;
    vec4 wp = modelMatrix * instanceMatrix * vec4(displaced, 1.0);
    vWorld = wp.xyz;
    vec3 s2 = vec3(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz), dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz));
    vN = mat3(modelMatrix) * mat3(instanceMatrix) * (shieldNormal / max(s2, vec3(1e-6)));
    vView = cameraPosition - wp.xyz;
    vec4 mv = viewMatrix * wp;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const SHELL_FRAGMENT = `uniform float uTime; uniform vec3 uColor; uniform float uFogNear; uniform float uFogFar; uniform float uRain;
  varying vec4 vState; varying vec4 vHit; varying vec3 vWorld; varying vec3 vN; varying vec3 vView; varying float vDepth;
  void main() {
    float level = vState.x, pulse = vState.y;
    float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vView))), 2.2);
    // El barrido y la onda usan coordenadas de mundo para cruzar articulaciones.
    float scan = 0.5 + 0.5 * sin(vWorld.y * 38.0 - uTime * 3.2 + vState.z);
    float a = level * (0.028 + 0.30 * fres + 0.025 * scan * scan);
    float radius = (1.0 - pulse) * 1.9;
    float ring = (1.0 - smoothstep(0.04, 0.20, abs(distance(vWorld, vHit.xyz) - radius))) * pulse * vHit.w;
    a += ring * 0.70 + pulse * (0.12 + 0.28 * fres);
    // La lluvia chisporrotea al tocar la envoltura: destellos sueltos que cambian sin parar.
    float drops = step(0.988, fract(sin(dot(floor(vWorld.xz * 26.0) + floor(vWorld.y * 14.0 + uTime * 16.0), vec2(12.9898, 78.233))) * 43758.5453)) * uRain * level;
    a += drops * 0.45;
    a *= vState.w * (1.0 - smoothstep(uFogNear, uFogFar, vDepth));
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor * (0.85 + 1.5 * fres + 2.4 * ring + 0.9 * pulse + 1.6 * drops), min(a, 0.82));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// Las caras del blindaje llevan normales planas. Al expandirlas literalmente
// se abrirían grietas en cada bisel: soldamos solo la dirección de extrusión
// en vértices coincidentes. El blindaje original no se modifica.
function shieldNormals(geometry) {
  const position = geometry.attributes.position, normal = geometry.attributes.normal;
  const joined = new Map(), keys = new Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const key = `${Math.round(position.getX(i) * 1e5)},${Math.round(position.getY(i) * 1e5)},${Math.round(position.getZ(i) * 1e5)}`;
    keys[i] = key;
    let sum = joined.get(key);
    if (!sum) { sum = new THREE.Vector3(); joined.set(key, sum); }
    sum.x += normal.getX(i); sum.y += normal.getY(i); sum.z += normal.getZ(i);
  }
  for (const sum of joined.values()) sum.normalize();
  const attribute = new THREE.Float32BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) {
    const direction = joined.get(keys[i]);
    attribute.setXYZ(i, direction.x, direction.y, direction.z);
  }
  return attribute;
}

// Nube de puntos con física sencilla. Aditiva para chispas y destellos;
// con mezcla normal para humo, polvo y partículas de ambiente.
class Sprites {
  constructor(scene, count, additive) {
    this.count = count;
    this.next = 0;
    this.active = 0;
    this.pos = new Float32Array(count * 3);
    this.col = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    this.alpha = new Float32Array(count);
    this.vel = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.max = new Float32Array(count);
    this.size0 = new Float32Array(count);
    this.alpha0 = new Float32Array(count);
    this.grow = new Float32Array(count);
    this.grav = new Float32Array(count);
    this.drag = new Float32Array(count);
    this.ramp = new Float32Array(count); // fuego: el color se enfría de blanco a rojo (1/s)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 }, uFogNear: { value: 150 }, uFogFar: { value: 540 },
        uTint: { value: new THREE.Color(1, 1, 1) }, uFogColor: { value: new THREE.Color(0, 0, 0) } },
      vertexShader: SPRITE_VERTEX, fragmentShader: spriteFragment(additive ? 0.25 : 0.0, additive),
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 6 : 5;
    scene.add(this.points);
  }

  emit(x, y, z, vx, vy, vz, r, g, b, size, life, alpha = 1, grav = 0, grow = 0, drag = 0, ramp = 0) {
    const i = this.next, j = i * 3;
    this.next = (this.next + 1) % this.count;
    this.pos[j] = x; this.pos[j + 1] = y; this.pos[j + 2] = z;
    this.vel[j] = vx; this.vel[j + 1] = vy; this.vel[j + 2] = vz;
    this.col[j] = r; this.col[j + 1] = g; this.col[j + 2] = b;
    this.size0[i] = size; this.alpha0[i] = alpha;
    this.life[i] = this.max[i] = life;
    this.grav[i] = grav; this.grow[i] = grow; this.drag[i] = drag; this.ramp[i] = ramp;
    this.size[i] = size; this.alpha[i] = alpha;
    this.geometryDirty = true;
  }

  update(dt, ground) {
    let any = false;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      any = true;
      const j = i * 3;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.alpha[i] = 0; this.size[i] = 0; continue; }
      const k = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[j] *= k; this.vel[j + 2] *= k;
      this.vel[j + 1] = this.vel[j + 1] * k - this.grav[i] * dt;
      this.pos[j] += this.vel[j] * dt; this.pos[j + 1] += this.vel[j + 1] * dt; this.pos[j + 2] += this.vel[j + 2] * dt;
      if (this.grav[i] > 4) { // las chispas pesadas rebotan en el suelo
        const floor = ground(this.pos[j], this.pos[j + 2]) + 0.03;
        if (this.pos[j + 1] < floor) { this.pos[j + 1] = floor; this.vel[j + 1] *= -0.3; this.vel[j] *= 0.6; this.vel[j + 2] *= 0.6; }
      }
      const age = this.max[i] - this.life[i], t = this.life[i] / this.max[i];
      this.size[i] = this.size0[i] + this.grow[i] * age;
      this.alpha[i] = this.alpha0[i] * Math.min(1, t * 2.2);
      const ramp = this.ramp[i];
      if (ramp > 0) { // el azul se va primero y el rojo el último
        const f = Math.max(0, 1 - ramp * dt);
        this.col[j] *= 1 - (1 - f) * 0.3; this.col[j + 1] *= f; this.col[j + 2] *= f * f;
      }
    }
    if (any || this.geometryDirty) {
      const a = this.points.geometry.attributes;
      a.position.needsUpdate = a.aColor.needsUpdate = a.aSize.needsUpdate = a.aAlpha.needsUpdate = true;
      this.geometryDirty = false;
    }
  }
}

export class FX {
  constructor(scene, camera, layer, world) {
    this.scene = scene;
    this.camera = camera;
    this.layer = layer;
    this.world = world;
    this.ground = (x, z) => (world && world.groundHeight ? world.groundHeight(x, z) : 0);
    this.time = 0;

    // Fragmentos sólidos (chatarra, esquirlas, casquillos)
    this.pMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x8d8d8d }), MAX_CUBES); // sin luz propia: se bajan a la penumbra
    this.pMesh.frustumCulled = false;
    this.pMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.parts = [];
    for (let i = 0; i < MAX_CUBES; i++) {
      this.parts.push({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0.05, grav: 12, spin: 0 });
      this.pMesh.setColorAt(i, _c.setHex(0xffffff));
      this.pMesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
    }
    this.pNext = 0;
    scene.add(this.pMesh);

    this.glow = new Sprites(scene, 900, true);    // chispas, destellos, rayos
    this.smoke = new Sprites(scene, 520, false);  // humo y polvo
    this.air = new Sprites(scene, AMBIENT, false); // nieve, polen, arena, ascuas
    this.airKind = new Uint8Array(AMBIENT);
    this.airSeed = new Float32Array(AMBIENT);
    for (let i = 0; i < AMBIENT; i++) {
      this.airSeed[i] = Math.random() * 100;
      this.air.pos[i * 3] = (Math.random() - 0.5) * 36;
      this.air.pos[i * 3 + 1] = Math.random() * 16 - 3;
      this.air.pos[i * 3 + 2] = (Math.random() - 0.5) * 36;
      this.air.life[i] = 0; // la nube de ambiente se mueve aparte, sin caducar
    }
    this.airReady = false;

    // Reservas en la GPU: un dibujo por tipo de efecto, sea cual sea el tiroteo.
    const fogged = () => ({ uTime: this.clock, uFogNear: this.fogNear, uFogFar: this.fogFar });
    const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
    this.clock = { value: 0 }; this.fogNear = { value: 30 }; this.fogFar = { value: 340 };
    this.tracers = new GpuPool(scene, 'FX · trazadoras', FXQ.TRACERS, quadGeometry(true),
      new THREE.ShaderMaterial({ ...additive, side: THREE.DoubleSide, uniforms: { ...fogged(), uTail: { value: FXQ.TRACER_TAIL } }, vertexShader: TRACER_VERTEX, fragmentShader: TRACER_FRAGMENT }),
      { aFrom: 3, aTo: 3, aTint: 4, aSpan: 2 }, 7);
    expire(this.tracers.attr.aSpan, 0, 2);
    this.rings = new GpuPool(scene, 'FX · ondas', FXQ.RINGS, quadGeometry(),
      new THREE.ShaderMaterial({ ...additive, side: THREE.DoubleSide, uniforms: fogged(), vertexShader: RING_VERTEX, fragmentShader: RING_FRAGMENT }),
      { aCenter: 4, aShape: 4, aTint: 4 }, 3);
    expire(this.rings.attr.aCenter, 3, 4);
    this.decals = new GpuPool(scene, 'FX · marcas', FXQ.DECALS, quadGeometry(),
      new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        uniforms: fogged(), vertexShader: DECAL_VERTEX, fragmentShader: DECAL_FRAGMENT,
      }), { aPlace: 4, aFacing: 4, aAge: 4 }, 2);
    expire(this.decals.attr.aAge, 0, 4);
    this.stars = new GpuPool(scene, 'FX · fogonazos', FXQ.STARS, quadGeometry(),
      new THREE.ShaderMaterial({ ...additive, depthTest: true, uniforms: fogged(), vertexShader: STAR_VERTEX, fragmentShader: STAR_FRAGMENT }),
      { aAt: 4, aLook: 4, aTint: 3 }, 7);
    expire(this.stars.attr.aLook, 0, 4);

    // Restos sólidos de androides y máquinas: una malla instanciada para todos.
    this.wrecks = new Wrecks(FXQ.WRECKS);
    this.wreckHeat = new THREE.InstancedBufferAttribute(new Float32Array(FXQ.WRECKS), 1).setUsage(THREE.DynamicDrawUsage);
    const wreckGeo = new THREE.BoxGeometry(1, 1, 1);
    wreckGeo.setAttribute('aHeat', this.wreckHeat);
    this.wreckMesh = new THREE.InstancedMesh(wreckGeo, wreckMaterial(), FXQ.WRECKS);
    this.wreckMesh.name = 'FX · restos';
    this.wreckMesh.frustumCulled = false;
    this.wreckMesh.receiveShadow = true;
    this.wreckMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < FXQ.WRECKS; i++) {
      this.wreckMesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
      this.wreckMesh.setColorAt(i, _c.setHex(0x20242c));
    }
    this.wreckMesh.visible = false;
    this.wreckLive = 0;
    scene.add(this.wreckMesh);
    this.smokers = new Smokers(FXQ.SMOKERS);
    this.smokeEmit = (x, y, z, age) => {
      const a = Math.random() * 6.28, grey = age < 0.25 ? 0x4a4048 : 0x34323a;
      this.puff(x + Math.cos(a) * 0.25, y + 0.3, z + Math.sin(a) * 0.25, Math.cos(a) * 0.3, 1.5 + Math.random() * 0.9, Math.sin(a) * 0.3, grey, 0.55 + age * 0.5, 2 + Math.random(), 0.5 * (1 - age * 0.6), 1.5);
      if (age < 0.4 && Math.random() < 0.5) this.spark(x, y + 0.2, z, (Math.random() - 0.5) * 2, 2 + Math.random() * 2, (Math.random() - 0.5) * 2, 0xff8a3c, 0.05, 0.5, 2);
    };

    // Destellos que siguen a los actores (rival lejano, ojo de máquina, tobera):
    // se recolocan cada fotograma, sin caducar, en un solo dibujo.
    this.actorGlow = new Sprites(scene, GLOWS, true);
    this.actorGlow.points.name = 'FX · destellos de actores';
    this.actorGlow.points.visible = false;
    this.detail = 1;  // 0.5 a 1 según la calidad: reparte las partículas
    this.wet = 0;     // 0 seco … 1 lloviendo fuerte: pisadas y balas salpican

    // Rayos: cadenas de segmentos finos e incandescentes; el resplandor hace el resto.
    this.boltMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }), ARC_BASE + FXQ.ARCS * FXQ.ARC_SEGMENTS);
    this.boltMesh.frustumCulled = false;
    this.boltMesh.renderOrder = 7;
    this.boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < ARC_BASE + FXQ.ARCS * FXQ.ARC_SEGMENTS; i++) {
      this.boltMesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
      this.boltMesh.setColorAt(i, _c.setRGB(0, 0, 0));
    }
    this.bolts = [];
    for (let i = 0; i < BOLTS; i++) this.bolts.push({ life: 0, max: 0.3, count: 0 });
    this.boltNext = 0;
    // Arcos eléctricos cortos (escudo que revienta, androide destruido): mismos segmentos, otro color.
    this.arcs = [];
    for (let i = 0; i < FXQ.ARCS; i++) this.arcs.push({ life: 0, max: 0.14, count: 0, r: 1, g: 1, b: 1 });
    this.arcSlots = new Slots(FXQ.ARCS);
    scene.add(this.boltMesh);

    // Los lotes conformales se crean al ver el primer androide con escudo.
    // Un lote por segmento del rig, compartido por los cien participantes;
    // la copia de sus buffers se hace una vez por lote, nunca por personaje.
    const aState = new THREE.InstancedBufferAttribute(new Float32Array(PLAYERS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const aHit = new THREE.InstancedBufferAttribute(new Float32Array(PLAYERS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const aOffset = new THREE.InstancedBufferAttribute(new Float32Array(PLAYERS), 1).setUsage(THREE.DynamicDrawUsage);
    const material = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(SHELL_COLOR) }, uFogNear: { value: 150 }, uFogFar: { value: 540 }, uRain: { value: 0 } },
      vertexShader: SHELL_VERTEX, fragmentShader: SHELL_FRAGMENT,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    });
    const phase = new Float32Array(PLAYERS);
    for (let i = 0; i < PLAYERS; i++) phase[i] = Math.random() * 6.28;
    this.shells = {
      meshes: [], material, aState, aHit, aOffset, phase, hits: new Float32Array(PLAYERS * 4),
      state: new ShellState(PLAYERS), on: new Uint8Array(PLAYERS), slot: new Int16Array(PLAYERS).fill(-1),
    };

    // Tres luces para fogonazos y explosiones y una propia para los rayos (siempre
    // en escena, apagadas): un fogonazo ya no le roba la luz a un rayo a medias.
    this.flashes = true; // accesibilidad: sin destellos, los rayos no iluminan el entorno
    this.boltLight = new THREE.PointLight(0xffc9a0, 0, 150, 2);
    scene.add(this.boltLight);
    this.boltPower = 0; this.boltLife = 0;
    this.lights = [];
    for (let i = 0; i < 3; i++) {
      const light = new THREE.PointLight(0xffc27a, 0, 14, 2);
      scene.add(light);
      this.lights.push({ light, life: 0, max: 0.1, power: 0 });
    }
    this.lNext = 0;
    this.floaters = [];
    this.glowShown = 0; this.glowN = 0;
    this.pixelRatio = 0; // densidad de píxel real del lienzo (la fija la partida)
  }

  // --- Piezas básicas ---------------------------------------------------------
  // ¿Merece la pena gastar partículas ahí? (lejos de la cámara, no)
  near(x, y, z, far2 = FX_FAR2) {
    const c = this.camera.position, dx = x - c.x, dy = y - c.y, dz = z - c.z;
    return dx * dx + dy * dy + dz * dz < far2;
  }

  // Trazadora que viaja de `from` a `to`. La cabeza supera el blanco para que
  // el resplandor dibuje la bala; `width` es el semiancho en metros.
  tracer(from, to, color, width = 0.034) {
    const len = from.distanceTo(to);
    if (!(len >= 0.5) || !Number.isFinite(len)) return;
    const life = tracerTime(len), pool = this.tracers, i = pool.take(this.time + life), a = pool.attr;
    a.aFrom.setXYZ(i, from.x, from.y, from.z);
    a.aTo.setXYZ(i, to.x, to.y, to.z);
    _c.setHex(color);
    a.aTint.setXYZW(i, _c.r * 3, _c.g * 3, _c.b * 3, width);
    a.aSpan.setXY(i, this.time, life);
  }

  // Fragmento sólido. `gain` > 1 lo deja incandescente (lo recoge el resplandor).
  spawn(x, y, z, vx, vy, vz, color, size, life, grav = 12, gain = 1) {
    const i = this.pNext;
    this.pNext = (this.pNext + 1) % MAX_CUBES;
    const p = this.parts[i];
    p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz;
    p.size = size; p.life = p.max = life; p.grav = grav; p.spin = Math.random() * 6.28;
    this.pMesh.setColorAt(i, _c.setHex(color).multiplyScalar(gain));
    this.pMesh.instanceColor.needsUpdate = true;
  }

  // Chispa o destello aditivo. El color puede superar 1 para que brille.
  spark(x, y, z, vx, vy, vz, color, size, life, grav = 10, boost = 2.2) {
    _c.setHex(color);
    this.glow.emit(x, y, z, vx, vy, vz, _c.r * boost, _c.g * boost, _c.b * boost, size, life, 1, grav, 0, 0.6);
  }

  // Bocanada de humo o polvo que crece y se disipa.
  puff(x, y, z, vx, vy, vz, color, size, life, alpha = 0.5, grow = 0.8) {
    _c.setHex(color);
    this.smoke.emit(x, y, z, vx, vy, vz, _c.r, _c.g, _c.b, size, life, alpha, -0.25, grow, 1.6);
  }

  flashLight(x, y, z, color, power, life, distance = 14) {
    // La luz más apagada del grupo: un destello nuevo no corta al más reciente.
    let l = this.lights[0];
    for (const other of this.lights) if (other.light.intensity < l.light.intensity) l = other;
    l.light.position.set(x, y, z);
    l.light.color.setHex(color);
    l.light.distance = distance;
    l.power = power; l.life = l.max = life;
  }

  // Onda en el suelo. `delay` la retrasa (segunda onda de una explosión) y
  // `band` es el grosor del aro como fracción del radio.
  ring(x, y, z, color, r1 = 3, life = 0.45, r0 = 0.3, gain = 1.6, delay = 0, band = 0.2) {
    const pool = this.rings, i = pool.take(this.time + delay + life), a = pool.attr;
    a.aCenter.setXYZW(i, x, y + 0.08, z, this.time + delay);
    a.aShape.setXYZW(i, r0, r1, life, band);
    _c.setHex(color);
    a.aTint.setXYZW(i, _c.r, _c.g, _c.b, gain);
  }

  // Marca en una superficie. `heat` (0..1): núcleo al rojo que se enfría;
  // `dark` (0..1): hollín; `life`: segundos que tarda en borrarse.
  decal(p, nx, ny, nz, size = 0.16, heat = 0, life = 14, dark = 1) {
    const pool = this.decals, i = pool.take(this.time + life), a = pool.attr;
    _n.set(nx, ny, nz).normalize();
    a.aPlace.setXYZW(i, p.x, p.y, p.z, size * (0.8 + Math.random() * 0.5));
    a.aFacing.setXYZW(i, _n.x, _n.y, _n.z, Math.random() * 6.28);
    a.aAge.setXYZW(i, this.time, life, heat, dark);
  }

  // Estrella de fogonazo (o destello breve y grande) de cara a la cámara.
  star(x, y, z, color, size = 0.5, life = 0.05, boost = 4) {
    const pool = this.stars, i = pool.take(this.time + life), a = pool.attr;
    a.aAt.setXYZW(i, x, y, z, size);
    a.aLook.setXYZW(i, this.time, life, Math.random() * 6.28, 0);
    _c.setHex(color);
    a.aTint.setXYZ(i, _c.r * boost, _c.g * boost, _c.b * boost);
  }

  // Arco eléctrico quebrado entre dos puntos, en el color que se pida.
  arc(ax, ay, az, bx, by, bz, color, life = 0.14, width = 0.035) {
    const slot = this.arcSlots.take(), arc = this.arcs[slot], base = ARC_BASE + slot * FXQ.ARC_SEGMENTS;
    const n = FXQ.ARC_SEGMENTS, wander = Math.hypot(bx - ax, by - ay, bz - az) * 0.22;
    let px = ax, py = ay, pz = az;
    for (let i = 1; i <= n; i++) {
      const t = i / n, j = i < n ? wander : 0;
      const qx = ax + (bx - ax) * t + (Math.random() - 0.5) * j, qy = ay + (by - ay) * t + (Math.random() - 0.5) * j, qz = az + (bz - az) * t + (Math.random() - 0.5) * j;
      _v.set(qx - px, qy - py, qz - pz);
      const length = _v.length() || 0.001;
      _q.setFromUnitVectors(_z, _v.divideScalar(length));
      _m.compose(_p.set((px + qx) / 2, (py + qy) / 2, (pz + qz) / 2), _q, _s.set(width, width, length + width * 0.5));
      this.boltMesh.setMatrixAt(base + i - 1, _m);
      px = qx; py = qy; pz = qz;
    }
    _c.setHex(color);
    arc.r = _c.r * 5; arc.g = _c.g * 5; arc.b = _c.b * 5;
    arc.count = n; arc.life = arc.max = life;
    this.boltMesh.instanceMatrix.needsUpdate = true;
  }

  // Varios arcos que saltan de un punto a su alrededor (cortocircuito).
  electric(x, y, z, color, n = 3, reach = 1.1) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28, e = Math.random() * 2 - 0.6, c = Math.cos(e), r = reach * (0.6 + Math.random() * 0.7);
      this.arc(x, y, z, x + Math.cos(a) * c * r, y + Math.sin(e) * r, z + Math.sin(a) * c * r, color, 0.1 + Math.random() * 0.1);
    }
  }

  // Trozo de blindaje que sale despedido y se queda en el suelo un rato.
  wreck(x, y, z, vx, vy, vz, sx, sy, sz, color, life = 22) {
    const i = this.wrecks.spawn(x, y, z, vx, vy, vz, sx, sy, sz, life);
    this.wreckMesh.setColorAt(i, _c.setHex(color).multiplyScalar(0.55));
    this.wreckMesh.instanceColor.needsUpdate = true;
    this.wreckHeat.array[i] = 1;
    this.wreckMesh.visible = true;
  }

  // Salpicadura en suelo mojado: un aro pálido y unas gotas que saltan.
  splash(x, y, z, k = 1) {
    this.ring(x, y - 0.04, z, 0x9fc4e8, 0.22 + 0.3 * k, 0.26 + 0.08 * k, 0.04, 0.5 + 0.2 * k, 0, 0.3);
    for (let i = scaled(2 + 3 * k, this.detail); i > 0; i--) {
      const a = Math.random() * 6.28, s = (0.5 + Math.random()) * (0.6 + 0.5 * k);
      this.glow.emit(x + Math.cos(a) * 0.08, y + 0.05, z + Math.sin(a) * 0.08, Math.cos(a) * s, 1.4 + Math.random() * 1.6 * k, Math.sin(a) * s,
        0.5, 0.66, 0.85, 0.03 + Math.random() * 0.02, 0.22 + Math.random() * 0.14, 0.9, 9, 0, 0.6);
    }
  }

  // Vida del decorado cerca de la cámara (se llama cada 0,3 s): vapor que sube
  // de las rejillas y chispazos en las subestaciones. `vents`: [{x, y, z, big?}];
  // `arcs`: [{x, y, z}] (world.vents y world.arcs).
  cityLife(vents, arcs) {
    const c = this.camera.position;
    if (vents) {
      for (let i = 0; i < vents.length; i++) {
        const v = vents[i], dx = v.x - c.x, dz = v.z - c.z;
        if (dx * dx + dz * dz > 46 * 46 || Math.abs(v.y - c.y) > 40) continue;
        const big = v.big ? 1.9 : 1;
        this.puff(v.x + (Math.random() - 0.5) * 0.4 * big, v.y + 0.1, v.z + (Math.random() - 0.5) * 0.4 * big, 0.25, (0.9 + Math.random() * 0.6) * big, 0.12,
          0xc4d0e4, 0.34 * big, 1.9 + Math.random(), 0.2, 1.05 * big);
      }
    }
    if (arcs) {
      for (let i = 0; i < arcs.length; i++) {
        const a = arcs[i], dx = a.x - c.x, dz = a.z - c.z;
        if (dx * dx + dz * dz > 42 * 42 || Math.random() > 0.13) continue;
        this.electric(a.x, a.y, a.z, 0x8fd8ff, 2, 0.8);
        this.star(a.x, a.y, a.z, 0x9fdcff, 0.5, 0.07, 3);
        for (let k = scaled(4, this.detail); k > 0; k--) this.spark(a.x, a.y, a.z, (Math.random() - 0.5) * 4, 1 + Math.random() * 2, (Math.random() - 0.5) * 4, 0xbfe6ff, 0.05, 0.3 + Math.random() * 0.3, 10, 2.4);
      }
    }
  }

  // ¿Llueve sobre ese punto? (lluvia en marcha y sin techo encima)
  rained(x, y, z) {
    return this.wet > 0.15 && !(this.world && this.world.coveredAt && this.world.coveredAt(x, y + 1.2, z));
  }

  // --- Efectos compuestos -----------------------------------------------------
  // Esquirlas (se conserva para las placas de construcción).
  impact(p, nx, ny, nz, color, n = 6) {
    for (let i = 0; i < n; i++) {
      const s = 1.5 + Math.random() * 3.5;
      this.spawn(p.x, p.y, p.z,
        (nx + (Math.random() - 0.5) * 1.4) * s, (ny + (Math.random() - 0.3) * 1.4) * s, (nz + (Math.random() - 0.5) * 1.4) * s,
        color, 0.04 + Math.random() * 0.05, 0.25 + Math.random() * 0.3);
    }
  }

  // Bala contra el mundo. Cada superficie responde a su manera:
  //   dirt, sand, snow: tierra, arena o nieve (y agua si llueve)   concrete: polvo y esquirlas
  //   wood: astillas    metal: chispas y una marca al rojo         energy: chisporroteo de placa
  hitWorld(p, nx, ny, nz, kind) {
    const d = this.detail;
    if (kind === 'dirt' || kind === 'sand' || kind === 'snow') {
      const soil = kind === 'sand' ? 0xb49a6c : kind === 'snow' ? 0xdfe8f2 : 0x8a7458;
      for (let i = scaled(3, d); i > 0; i--) this.puff(p.x, p.y + 0.05, p.z, nx * 0.6 + (Math.random() - 0.5), 0.8 + Math.random(), nz * 0.6 + (Math.random() - 0.5), soil, 0.22, 0.5 + Math.random() * 0.3, 0.5, 1.1);
      this.impact(p, nx, ny, nz, kind === 'snow' ? 0xc8d4e0 : 0x6a5a46, scaled(3, d));
      if (kind !== 'snow' && ny > 0.5 && this.rained(p.x, p.y, p.z)) this.splash(p.x, p.y, p.z, 1.2);
      this.decal(p, nx, ny, nz, 0.2, 0, 12, kind === 'snow' ? 0.35 : 0.8);
      return;
    }
    if (kind === 'wood') {
      this.impact(p, nx, ny, nz, 0x8a6a48, scaled(6, d));
      this.puff(p.x, p.y, p.z, nx * 0.5, 0.4, nz * 0.5, 0x8c7a66, 0.14, 0.4, 0.35, 0.9);
      this.decal(p, nx, ny, nz, 0.13, 0.15, 14, 1);
      return;
    }
    const concrete = kind === 'concrete';
    const color = kind === 'energy' ? 0xb48cff : concrete ? 0xffc890 : 0xffd9a0;
    for (let i = scaled(concrete ? 3 : 7, d); i > 0; i--) {
      const s = 2.5 + Math.random() * 5;
      this.spark(p.x, p.y, p.z, (nx + (Math.random() - 0.5) * 1.5) * s, (ny + (Math.random() - 0.2) * 1.5) * s, (nz + (Math.random() - 0.5) * 1.5) * s, color, 0.07, 0.18 + Math.random() * 0.25, 14, 2.6);
    }
    this.spark(p.x + nx * 0.05, p.y + ny * 0.05, p.z + nz * 0.05, 0, 0, 0, color, concrete ? 0.32 : 0.5, 0.06, 0, 2.8);
    if (kind === 'energy') return;
    if (concrete) this.impact(p, nx, ny, nz, 0x5c5a60, scaled(4, d));
    this.puff(p.x, p.y, p.z, nx * 0.5, 0.4, nz * 0.5, concrete ? 0x8a8890 : 0x8a93a8, concrete ? 0.22 : 0.16, 0.45, 0.35, 0.9);
    this.decal(p, nx, ny, nz, concrete ? 0.17 : 0.14, concrete ? 0.45 : 1, 14, 1);
  }

  // Bala contra un androide. Con escudo: destello azul plano y unas motas que
  // resbalan por la envoltura; sin él, las chispas naranjas del blindaje.
  hitRobot(p, dx, dy, dz, shielded) {
    const d = this.detail;
    if (shielded) {
      for (let i = scaled(4, d); i > 0; i--) {
        const s = 1 + Math.random() * 2;
        this.spark(p.x, p.y, p.z, (-dx + (Math.random() - 0.5) * 2) * s, (Math.random() - 0.3) * 2 * s, (-dz + (Math.random() - 0.5) * 2) * s, 0x7fd4ff, 0.05, 0.14 + Math.random() * 0.12, 0, 2.6);
      }
      this.star(p.x - dx * 0.3, p.y - dy * 0.3, p.z - dz * 0.3, 0x7fd4ff, 0.42, 0.07, 3);
      return;
    }
    const color = 0xffc46a;
    for (let i = scaled(7, d); i > 0; i--) {
      const s = 2 + Math.random() * 5;
      this.spark(p.x, p.y, p.z, (-dx + (Math.random() - 0.5) * 1.6) * s, (0.5 + (Math.random() - 0.3) * 1.6) * s, (-dz + (Math.random() - 0.5) * 1.6) * s, color, 0.065, 0.2 + Math.random() * 0.25, 12, 2.6);
    }
    this.star(p.x - dx * 0.2, p.y - dy * 0.2, p.z - dz * 0.2, color, 0.34, 0.06, 3.4);
    this.spawn(p.x, p.y, p.z, -dx * 2 + (Math.random() - 0.5) * 3, 1.5 + Math.random() * 2, -dz * 2 + (Math.random() - 0.5) * 3, 0xff9a3c, 0.035, 0.5, 12, 2.2);
  }

  // --- Escudos ----------------------------------------------------------------
  // El escudo de `actor` encaja un golpe: onda desde `point` (o destello de toda
  // la envoltura si el daño no viene de una bala, como el de la tormenta).
  shieldHit(actor, point) {
    const i = actor.shellId, sh = this.shells;
    if (!(i >= 0 && i < sh.state.count)) return;
    sh.state.hit(i);
    const h = sh.hits, j = i * 4;
    if (point) {
      h[j] = point.x; h[j + 1] = point.y; h[j + 2] = point.z; h[j + 3] = 1;
    } else h[j] = h[j + 1] = h[j + 2] = h[j + 3] = 0;
  }

  // Destello de toda la envoltura (al recargar con una célula).
  shieldPulse(actor) { this.shieldHit(actor, null); }

  // El escudo se agota: la energía se separa del blindaje y se apaga; saltan esquirlas,
  // chispas y arcos azules y dos ondas recorren el suelo.
  shieldBreak(actor) {
    const i = actor.shellId, sh = this.shells, b = actor.body, d = this.detail;
    if (i >= 0 && i < sh.state.count) sh.state.shatter(i);
    const x = b.x, y = b.y + b.h * 0.5, z = b.z;
    if (!this.near(x, y, z, SHELL_HIT2)) return; // demasiado lejos para gastar partículas
    this.star(x, y, z, 0xbfe9ff, 2.4, 0.11, 4);
    for (let k = scaled(20, d); k > 0; k--) {
      const a = Math.random() * 6.28, e = Math.random() * 2.4 - 1.2, s = 3 + Math.random() * 5, c = Math.cos(e);
      const ox = Math.cos(a) * c, oy = Math.sin(e), oz = Math.sin(a) * c;
      this.spark(x + ox * 0.5, y + oy * 0.8, z + oz * 0.5, ox * s, oy * s + 1, oz * s, 0x7fd4ff, 0.075, 0.3 + Math.random() * 0.35, 7, 2.6);
    }
    for (let k = scaled(12, d); k > 0; k--) {
      const a = Math.random() * 6.28, e = Math.random() * 2 - 0.8, s = 2.5 + Math.random() * 4, c = Math.cos(e);
      this.spawn(x + Math.cos(a) * c * 0.55, y + Math.sin(e) * 0.85, z + Math.sin(a) * c * 0.55,
        Math.cos(a) * c * s, Math.sin(e) * s + 1.5, Math.sin(a) * c * s, 0x9fe0ff, 0.05 + Math.random() * 0.06, 0.45 + Math.random() * 0.4, 11, 2.4);
    }
    this.electric(x, y, z, 0x8fd8ff, scaled(4, d), 1.2);
    const gy = Math.max(this.ground(x, z), b.grounded ? b.y : -1e9);
    this.ring(x, gy, z, SHELL_COLOR, 2.8, 0.4, 0.5, 2);
    this.ring(x, gy, z, 0xbfe9ff, 4.6, 0.55, 0.8, 1.1, 0.08, 0.12);
    this.flashLight(x, y, z, SHELL_COLOR, 12, 0.18, 12);
  }

  // Las formas se toman solo de las piezas opacas registradas por Character.
  // Cada lote posee sus buffers: Three elimina los atributos al disponer una
  // geometría sin contar referencias de otras geometrías. La copia evita que
  // retirar el escudo invalide una armadura conservada entre partidas.
  ensureShieldMeshes(character) {
    const sh = this.shells;
    if (sh.meshes.length || !character.shieldParts?.length) return;
    for (const source of character.shieldParts) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', source.geometry.attributes.position.clone());
      geometry.setAttribute('normal', source.geometry.attributes.normal.clone());
      geometry.setAttribute('shieldNormal', shieldNormals(source.geometry));
      geometry.setAttribute('aState', sh.aState);
      geometry.setAttribute('aHit', sh.aHit);
      geometry.setAttribute('aOffset', sh.aOffset);
      const mesh = new THREE.InstancedMesh(geometry, sh.material, sh.state.count);
      mesh.name = 'android-shield-segment';
      mesh.frustumCulled = false; // se filtra por actor antes de rellenar las matrices
      mesh.renderOrder = 4;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      sh.meshes.push(mesh);
      this.scene.add(mesh);
    }
  }

  // Solo actualiza matrices de androides visibles. Sin escudo, fuera de plano
  // o demasiado lejos no se envía geometría, salvo al observarlos con la mira.
  updateShields(actors, dt, scoped) {
    const sh = this.shells, st = sh.state, A = sh.aState.array, fog = this.scene.fog;
    const u = sh.material.uniforms;
    u.uTime.value = this.time;
    u.uRain.value = this.wet;
    if (fog) { u.uFogNear.value = fog.near; u.uFogFar.value = fog.far; }
    const n = Math.min(actors.length, st.count);
    let visible = 0;
    sh.on.fill(0); sh.slot.fill(-1);
    for (let i = 0; i < n; i++) {
      const a = actors[i], ch = a.char;
      a.shellId = i;
      st.step(i, a.alive ? a.shield : 0, dt);
      const level = st.shown(i);
      let vis = a.alive && level > 0.002 && ch?.root.visible !== false && !!ch?.shieldParts?.length;
      // De lejos solo se dibuja mientras encaja un golpe: en reposo, de noche, no se distingue.
      if (vis) vis = a.isPlayer ? a.camDist > 1 : a.inView !== false && (scoped || !(a.camD2 > (st.pulse[i] > 0.02 ? SHELL_HIT2 : SHELL_FAR2)));
      if (!vis) continue;
      this.ensureShieldMeshes(ch);
      // Compactar evita ejecutar el shader de todos los ausentes a escala cero.
      const slot = visible++;
      sh.on[i] = 1; sh.slot[i] = slot;
      // Animación ya resuelta por Character: cabeza, torso y cada miembro.
      ch.root.updateWorldMatrix(true, true);
      for (let part = 0; part < sh.meshes.length; part++) {
        sh.meshes[part].setMatrixAt(slot, ch.shieldParts[part].matrixWorld);
      }
      const j = slot * 4, h = i * 4, H = sh.hits, hit = sh.aHit.array;
      A[j] = level; A[j + 1] = st.pulse[i]; A[j + 2] = sh.phase[i];
      A[j + 3] = st.fade(i) * (a.isPlayer ? (a.ads ? 0.22 : 0.48) : 1);
      hit[j] = H[h]; hit[j + 1] = H[h + 1]; hit[j + 2] = H[h + 2]; hit[j + 3] = H[h + 3];
      sh.aOffset.array[slot] = st.offset(i);
    }
    for (const mesh of sh.meshes) {
      mesh.visible = visible > 0; mesh.count = visible;
      if (visible) mesh.instanceMatrix.needsUpdate = true;
    }
    if (visible) { sh.aState.needsUpdate = true; sh.aHit.needsUpdate = true; sh.aOffset.needsUpdate = true; }
  }

  // Punto del mundo en coordenadas de pantalla (-1 a 1; z > 1: detrás de la cámara).
  toScreen(x, y, z) { return _v.set(x, y, z).project(this.camera); }

  // Fogonazo en la boca del arma: estrella, lengua de chispas, humo y luz.
  // `own`: el del jugador, más contenido para no taparle la mira.
  muzzle(pos, dir, kind, own = false) {
    const big = kind === 'shotgun' || kind === 'sniper' ? 1.6 : kind === 'smg' ? 0.8 : 1, d = this.detail;
    const mx = pos.x + dir.x * 0.12, my = pos.y + dir.y * 0.12, mz = pos.z + dir.z * 0.12;
    this.star(mx, my, mz, 0xffd9a0, (own ? 0.3 : 0.46) * big, 0.05, own ? 3.4 : 5);
    this.spark(mx, my, mz, 0, 0, 0, 0xffd08a, 0.6 * big, 0.05, 0, 3);
    for (let i = scaled(3 + Math.round(big * 2), d); i > 0; i--) {
      const s = 9 + Math.random() * 12;
      this.spark(pos.x, pos.y, pos.z, (dir.x + (Math.random() - 0.5) * 0.35) * s, (dir.y + (Math.random() - 0.5) * 0.35) * s, (dir.z + (Math.random() - 0.5) * 0.35) * s, 0xffc070, 0.05, 0.06 + Math.random() * 0.07, 0, 2.6);
    }
    this.puff(pos.x + dir.x * 0.2, pos.y + dir.y * 0.2, pos.z + dir.z * 0.2, dir.x * 1.2, 0.35, dir.z * 1.2, 0x8a93a8, 0.14 * big, 0.5, 0.26 * big, 0.9);
    this.flashLight(pos.x + dir.x * 0.4, pos.y + dir.y * 0.4, pos.z + dir.z * 0.4, 0xffc27a, 9 * big, 0.07, 14);
  }

  // Casquillo caliente que salta a un lado y rebota.
  casing(pos, dir, kind) {
    _n.crossVectors(dir, UP).normalize();
    const color = kind === 'shotgun' ? 0xd0503a : 0xd8a84a;
    this.spawn(pos.x - dir.x * 0.45, pos.y - dir.y * 0.45 + 0.02, pos.z - dir.z * 0.45,
      _n.x * (1.6 + Math.random()), 2.2 + Math.random() * 1.2, _n.z * (1.6 + Math.random()), color, kind === 'shotgun' ? 0.04 : 0.028, 1.5, 14, 1.15);
  }

  // Androide o máquina destruidos: destello, bolas de fuego, chispas y arcos del
  // color del caído, dos ondas, columna de humo, quemadura y restos por el suelo.
  // `size` escala el conjunto; `parts`, cuántos trozos de blindaje quedan.
  explosion(x, y, z, color, size = 1, parts = 6) {
    const d = this.detail, gy = this.ground(x, z);
    this.star(x, y, z, 0xffe6c0, 2.7 * size, 0.12, 3.6);
    this.spark(x, y, z, 0, 0, 0, 0xffe0b0, 3.4 * size, 0.14, 0, 3);
    this.spark(x, y, z, 0, 0, 0, color, 2.4 * size, 0.24, 0, 2.4);
    for (let i = scaled(7, d); i > 0; i--) { // bolas de fuego: blanco, naranja, rojo oscuro
      const a = Math.random() * 6.28, s = (0.6 + Math.random() * 1.6) * size;
      this.glow.emit(x + Math.cos(a) * 0.25, y + (Math.random() - 0.3) * 0.5, z + Math.sin(a) * 0.25, Math.cos(a) * s, 0.8 + Math.random() * 2.2, Math.sin(a) * s,
        3.4, 2.3, 1.2, (0.55 + Math.random() * 0.5) * size, 0.42 + Math.random() * 0.3, 0.85, -1.2, 1.5, 2.4, 3.4);
    }
    for (let i = scaled(28, d); i > 0; i--) {
      const a = Math.random() * 6.28, e = Math.random() * 1.5 - 0.3, s = (4 + Math.random() * 9) * size;
      this.spark(x, y, z, Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + 2.5, Math.sin(a) * Math.cos(e) * s, i % 3 ? 0xffc070 : color, 0.09, 0.4 + Math.random() * 0.6, 13, 2.6);
    }
    for (let i = scaled(10, d); i > 0; i--) { // motas del color del caído que flotan un instante
      const a = Math.random() * 6.28, e = Math.random() * 2 - 0.6, s = (5 + Math.random() * 6) * size, c = Math.cos(e);
      _c.setHex(color);
      this.glow.emit(x, y, z, Math.cos(a) * c * s, Math.sin(e) * s, Math.sin(a) * c * s, _c.r * 3, _c.g * 3, _c.b * 3, 0.07, 0.5 + Math.random() * 0.4, 1, 0, 0, 5);
    }
    this.electric(x, y, z, color, scaled(3, d), 1.7 * size);
    for (let i = scaled(8, d); i > 0; i--) {
      const a = Math.random() * 6.28, s = 0.6 + Math.random() * 1.4;
      this.puff(x + Math.cos(a) * 0.3, y + Math.random() * 0.5, z + Math.sin(a) * 0.3, Math.cos(a) * s, 1 + Math.random() * 1.6, Math.sin(a) * s, i % 2 ? 0x3a3640 : 0x5a5660, 0.5 * size, 1 + Math.random() * 0.8, 0.6, 1.5);
    }
    this.burst(x, y, z, color, scaled(14, d), 7 * size, 0.11, 1.9);
    this.burst(x, y, z, 0x35303f, scaled(10, d), 5 * size, 0.15);
    for (let i = 0; i < parts; i++) {
      const a = Math.random() * 6.28, s = (2.5 + Math.random() * 4.5) * size;
      this.wreck(x + Math.cos(a) * 0.2, y + Math.random() * 0.5, z + Math.sin(a) * 0.2, Math.cos(a) * s, 3 + Math.random() * 5, Math.sin(a) * s,
        0.14 + Math.random() * 0.26, 0.06 + Math.random() * 0.08, 0.12 + Math.random() * 0.2, i % 3 === 0 ? color : 0x3a4250);
    }
    this.ring(x, gy, z, 0xffd9a0, 3.4 * size, 0.36, 0.3, 2.2);
    this.ring(x, gy, z, color, 7.5 * size, 0.62, 0.6, 1.7, 0.07, 0.13);
    if (y - gy < 3.5) this.decal(_p.set(x, gy, z), 0, 1, 0, 1.5 * size, 0.9, 38, 1);
    this.smokers.add(x, Math.max(gy, y - 0.9), z, 2.4 + size, 0.13);
    this.flashLight(x, y, z, 0xffb060, 40 * size, 0.3, 24);
  }

  burst(x, y, z, color, n = 26, speed = 6, size = 0.12, gain = 1) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28, e = Math.random() * 1.4 - 0.3, s = speed * (0.35 + Math.random() * 0.65);
      this.spawn(x, y, z, Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + 2, Math.sin(a) * Math.cos(e) * s,
        color, size * (0.5 + Math.random()), 0.5 + Math.random() * 0.6, 12, gain);
    }
  }

  // Pisadas, aterrizajes y deslizamientos: polvo en seco y, si llueve sobre ese
  // punto, una salpicadura (más el polvo justo en un golpe fuerte).
  dust(x, y, z, surface, n = 3, spread = 0.4) {
    if (surface !== 'snow' && this.rained(x, y, z)) {
      this.splash(x, y, z, Math.min(1.8, 0.35 + n * 0.11 + spread * 0.5));
      if (n < 6) return;
      n = Math.ceil(n * 0.4);
    }
    n = scaled(n, this.detail);
    const color = DUST[surface] ?? DUST.concrete;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28, s = spread * (0.6 + Math.random() * 1.4);
      this.puff(x + Math.cos(a) * 0.2, y + 0.08, z + Math.sin(a) * 0.2, Math.cos(a) * s, 0.25 + Math.random() * 0.5, Math.sin(a) * s, color, 0.2 + Math.random() * 0.15, 0.5 + Math.random() * 0.4, 0.34, 0.9);
    }
  }

  // Motas luminosas que suben (curas, cápsulas, recogidas).
  sparkle(x, y, z, color, n = 12) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28, r = 0.2 + Math.random() * 0.6;
      this.spark(x + Math.cos(a) * r, y + (Math.random() - 0.5) * 0.8, z + Math.sin(a) * r, Math.cos(a) * 0.4, 1 + Math.random() * 1.6, Math.sin(a) * 0.4, color, 0.08, 0.5 + Math.random() * 0.5, -0.5);
    }
  }

  // Placa recién construida: pulso de luz en el suelo.
  buildPulse(x, y, z) {
    this.ring(x, y, z, 0xb48cff, 2.6, 0.3, 0.6);
    this.sparkle(x, y + 1.2, z, 0xb48cff, 5);
  }

  // Rayo de la tormenta: tronco quebrado con ramas, destello en el suelo y luz.
  lightning(x, y, z) {
    const slot = this.boltNext, bolt = this.bolts[slot], base = slot * BOLT_SEGMENTS;
    this.boltNext = (slot + 1) % BOLTS;
    let n = 0;
    const segment = (ax, ay, az, bx, by, bz, width) => {
      if (n >= BOLT_SEGMENTS) return;
      _v.set(bx - ax, by - ay, bz - az);
      const length = _v.length() || 1;
      _q.setFromUnitVectors(_z, _v.divideScalar(length));
      _m.compose(_p.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), _q, _s.set(width, width, length + width * 0.5));
      this.boltMesh.setMatrixAt(base + n++, _m);
    };
    const top = y + 105, steps = 20;
    const sx = x + (Math.random() - 0.5) * 34, sz = z + (Math.random() - 0.5) * 34;
    let px = sx, py = top, pz = sz;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, wander = 8 * (1 - t);
      const nx = sx + (x - sx) * t + (Math.random() - 0.5) * wander, ny = top + (y - top) * t;
      const nz = sz + (z - sz) * t + (Math.random() - 0.5) * wander;
      segment(px, py, pz, nx, ny, nz, 0.46);
      if (i > 2 && i < steps - 2 && Math.random() < 0.3) { // rama que se abre y muere pronto
        let bx = nx, by = ny, bz = nz;
        const ax = (Math.random() - 0.5) * 9, az = (Math.random() - 0.5) * 9;
        for (let k = 0; k < 3; k++) {
          const cx = bx + ax + (Math.random() - 0.5) * 3, cy = by - 4 - Math.random() * 5, cz = bz + az + (Math.random() - 0.5) * 3;
          segment(bx, by, bz, cx, cy, cz, 0.22 - k * 0.05);
          bx = cx; by = cy; bz = cz;
        }
      }
      px = nx; py = ny; pz = nz;
    }
    for (let i = n; i < BOLT_SEGMENTS; i++) this.boltMesh.setMatrixAt(base + i, _m.makeScale(0, 0, 0));
    bolt.count = n;
    bolt.life = bolt.max = 0.34;
    this.boltMesh.instanceMatrix.needsUpdate = true;

    this.spark(x, y + 1.2, z, 0, 0, 0, 0xffe6c8, 4.5, 0.2, 0, 3);
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * 6.28, s = 4 + Math.random() * 8;
      this.spark(x, y + 0.5, z, Math.cos(a) * s, 3 + Math.random() * 6, Math.sin(a) * s, 0xffb070, 0.12, 0.5 + Math.random() * 0.5, 13);
    }
    this.ring(x, y, z, 0xff8a4a, 7, 0.5);
    // Luz alta y contenida: ilumina el entorno sin quemar las caras planas cercanas.
    this.boltLight.position.set(x, y + 36, z);
    this.boltPower = this.flashes ? 520 : 0;
    this.boltLife = 0.26;
  }

  // Reflejo en la mira de un francotirador que apunta: una estrella roja de
  // cuatro puntas que no se confunde con un rótulo. Crece con la distancia
  // para que el aviso se vea igual desde lejos.
  glint(x, y, z) {
    const far = this.camera.position.distanceTo(_v.set(x, y, z));
    this.star(x, y, z, 0xff3a3a, Math.max(0.7, far * 0.034), 0.13, 4.2);
    this.spark(x, y, z, 0, 0, 0, 0xff5a5a, Math.max(0.4, far * 0.018), 0.12, 0, 3.2);
  }

  // Destellos pegados a los actores, recolocados cada fotograma en un solo dibujo:
  //   · rival lejano: un punto de su color donde sus tiras de luz ya no se dibujan
  //   · máquina: ojo o sensor encendido (rojo vivo al cargar el ataque) y, bajo
  //     el dron, el charco de luz de su foco
  //   · propulsor: el halo de las toberas durante el lanzamiento
  glowAt(x, y, z, color, gain, size, alpha) {
    const g = this.actorGlow, n = this.glowN;
    if (n >= GLOWS) return;
    const j = n * 3;
    _c.setHex(color);
    g.pos[j] = x; g.pos[j + 1] = y; g.pos[j + 2] = z;
    g.col[j] = _c.r * gain; g.col[j + 1] = _c.g * gain; g.col[j + 2] = _c.b * gain;
    g.size[n] = size; g.alpha[n] = alpha;
    this.glowN = n + 1;
  }

  updateActors(actors) {
    const g = this.actorGlow, S = g.size, A = g.alpha;
    this.glowN = 0;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i], b = a.body;
      if (!a.alive || !b) continue;
      if (a.npc) {
        if (a.inView === false || a.root?.visible === false) continue;
        const hot = a.windup ? a.windup() : 0, fx = -Math.sin(a.yaw), fz = -Math.cos(a.yaw);
        const color = hot > 0 ? 0xff2030 : a.eye || 0xff3040, flick = 0.85 + 0.15 * Math.sin(this.time * 31 + i);
        if (a.kind === 'drone') {
          this.glowAt(b.x + fx * 0.46, b.y + 0.28, b.z + fz * 0.46, color, 2.2 + 2.4 * hot, 0.3 + 0.3 * hot, 0.9 * flick);
          const gy = this.ground(b.x + fx * 1.5, b.z + fz * 1.5);
          if (b.y - gy < 9) this.glowAt(b.x + fx * 1.5, gy + 0.15, b.z + fz * 1.5, color, 1, 1.5, 0.1 + 0.22 * hot);
        } else this.glowAt(b.x + fx * 0.62, b.y + 0.84, b.z + fz * 0.62, color, 2 + 2.6 * hot, 0.2 + 0.22 * hot + 0.06 * (a.target ? 1 : 0), 0.9 * flick);
        continue;
      }
      const ch = a.char;
      if (!ch || ch.root.visible === false) continue;
      if (ch.thrust > 0.04) { // toberas: en la espalda, a la altura del reactor
        const k = ch.thrust, back = a.isPlayer ? 0.3 : 0.28, bx = Math.sin(a.yaw) * back, bz = Math.cos(a.yaw) * back;
        this.glowAt(b.x + bx, b.y + 0.95, b.z + bz, ch.accent, 1.3, 0.3 + 0.32 * k, 0.3 + 0.25 * k);
      }
      if (a.isPlayer || a.inView === false) continue;
      const dist = Math.sqrt(a.camD2 || 0), k = farGlow(dist);
      if (k > 0) this.glowAt(b.x, b.y + (b.h || 1.8) * 0.72, b.z, ch.accent, 1.5 + 0.8 * k, Math.max(0.3, dist * 0.0075), k * 0.9);
    }
    const n = this.glowN;
    for (let i = n; i < this.glowShown; i++) { S[i] = 0; A[i] = 0; }
    g.points.visible = n > 0;
    if (n > 0 || this.glowShown > 0) {
      const t = g.points.geometry.attributes;
      g.points.geometry.setDrawRange(0, Math.max(n, 1));
      t.position.needsUpdate = t.aColor.needsUpdate = t.aSize.needsUpdate = t.aAlpha.needsUpdate = true;
    }
    this.glowShown = n;
  }

  damageNumber(pos, amount, head, shield) {
    const el = document.createElement('div');
    el.className = 'floater' + (shield ? ' shield' : '') + (head ? ' head' : ''); // azul si lo encajó el escudo
    el.textContent = Math.max(1, Math.round(amount));
    this.layer.appendChild(el);
    this.floaters.push({ el, x: pos.x + (Math.random() - 0.5) * 0.4, y: pos.y + 0.3, z: pos.z + (Math.random() - 0.5) * 0.4, life: 0.8 });
    if (this.floaters.length > 24) this.floaters.shift().el.remove();
  }

  // Partículas de ambiente alrededor de la cámara: nieve, polen, arena o ascuas.
  updateAir(dt, kind, storm) {
    const air = this.air, cam = this.camera.position, key = storm > 0.5 ? 'storm' : (AIR[kind] ? kind : 'meadow');
    const want = AIR_KEYS.indexOf(key), half = 18, t = this.time;
    for (let i = 0; i < AMBIENT; i++) {
      const j = i * 3;
      let fresh = !this.airReady;
      if (!fresh && this.airKind[i] !== want && Math.random() < dt * 0.9) fresh = true; // relevo gradual al cambiar de zona
      const cfg = AIR[AIR_KEYS[this.airKind[i]]], seed = this.airSeed[i];
      air.pos[j] += (cfg.drift * (0.6 + 0.4 * Math.sin(seed)) + Math.sin(t * 0.7 + seed) * 0.35) * dt;
      air.pos[j + 1] += (cfg.vy + Math.sin(t * 1.3 + seed * 2.1) * 0.12) * dt;
      air.pos[j + 2] += (cfg.drift * 0.35 + Math.cos(t * 0.6 + seed) * 0.35) * dt;
      // La nube envuelve a la cámara: lo que sale por un lado reaparece por el otro.
      for (let a = 0; a < 3; a++) {
        const c = a === 0 ? cam.x : a === 1 ? cam.y + 4 : cam.z, h = a === 1 ? 9 : half;
        const d = air.pos[j + a] - c;
        if (d > h) { air.pos[j + a] -= h * 2; fresh = true; }
        else if (d < -h) { air.pos[j + a] += h * 2; fresh = true; }
      }
      if (fresh) {
        this.airKind[i] = want;
        const n = AIR[key], on = (seed % 1) < n.density;
        air.col[j] = n.color[0]; air.col[j + 1] = n.color[1]; air.col[j + 2] = n.color[2];
        air.size[i] = on ? n.size * (0.7 + (seed % 0.6)) : 0;
        air.alpha[i] = on ? n.alpha : 0;
      }
    }
    this.airReady = true;
    const a = air.points.geometry.attributes;
    a.position.needsUpdate = a.aColor.needsUpdate = a.aSize.needsUpdate = a.aAlpha.needsUpdate = true;
  }

  update(dt, env) {
    this.time += dt;
    // Tamaño de los puntos en píxeles para un metro a un metro de distancia.
    const scale = (innerHeight * (this.pixelRatio || Math.min(devicePixelRatio, 1.5))) / (2 * Math.tan(this.camera.fov * Math.PI / 360));
    const fog = this.scene.fog, ambient = env && env.ambient !== undefined ? env.ambient : 1;
    if (env && env.wet !== undefined) this.wet = env.wet;
    this.clock.value = this.time;
    if (fog) { this.fogNear.value = fog.near; this.fogFar.value = fog.far; }
    for (let i = 0; i < 4; i++) {
      const u = (i === 0 ? this.glow : i === 1 ? this.smoke : i === 2 ? this.air : this.actorGlow).material.uniforms;
      u.uScale.value = scale;
      if (fog) { u.uFogNear.value = fog.near; u.uFogFar.value = fog.far; u.uFogColor.value.copy(fog.color); }
    }
    this.smoke.material.uniforms.uTint.value.setScalar(ambient);
    this.boltLife = Math.max(0, this.boltLife - dt);
    this.boltLight.intensity = this.boltPower * (this.boltLife / 0.26);
    this.glow.update(dt, this.ground);
    this.smoke.update(dt, this.ground);
    this.updateAir(dt, env ? env.biome : 'meadow', env ? env.storm : 0);

    let any = false;
    for (let i = 0; i < MAX_CUBES; i++) {
      const p = this.parts[i];
      if (p.life <= 0) continue;
      any = true;
      p.life -= dt;
      if (p.life <= 0) { _m.makeScale(0, 0, 0); this.pMesh.setMatrixAt(i, _m); continue; }
      p.vy -= p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const floor = this.ground(p.x, p.z) + 0.02;
      if (p.y < floor) { p.y = floor; p.vy *= -0.35; p.vx *= 0.6; p.vz *= 0.6; }
      const s = p.size * Math.min(1, (p.life / p.max) * 2);
      _q.setFromAxisAngle(UP, p.spin + p.life * 9);
      _m.compose(_p.set(p.x, p.y, p.z), _q, _s.set(s, s, s));
      this.pMesh.setMatrixAt(i, _m);
    }
    if (any) this.pMesh.instanceMatrix.needsUpdate = true;

    // Las reservas de la GPU se animan solas: aquí solo se retira el dibujo
    // cuando ya no queda ningún efecto vivo en ellas.
    const now = this.time;
    if (this.tracers.mesh.visible && now > this.tracers.until) this.tracers.mesh.visible = false;
    if (this.rings.mesh.visible && now > this.rings.until) this.rings.mesh.visible = false;
    if (this.decals.mesh.visible && now > this.decals.until) this.decals.mesh.visible = false;
    if (this.stars.mesh.visible && now > this.stars.until) this.stars.mesh.visible = false;

    this.smokers.step(dt, this.smokeEmit);
    if (this.wreckMesh.visible) {
      const dirty = this.wrecks.step(dt, this.ground), items = this.wrecks.items, H = this.wreckHeat.array;
      let live = 0, heat = false;
      for (let i = 0; i < items.length; i++) {
        const w = items[i];
        if (w.life > 0) live++;
        if (H[i] > 0) { H[i] = Math.max(0, H[i] - dt * 0.4); heat = true; }
        if (!w.dirty) continue;
        w.dirty = false;
        _q.setFromEuler(_e.set(w.rx, w.ry, w.rz));
        _m.compose(_p.set(w.x, w.y, w.z), _q, _s.set(w.sx * w.k, w.sy * w.k, w.sz * w.k));
        this.wreckMesh.setMatrixAt(i, _m);
      }
      if (dirty) this.wreckMesh.instanceMatrix.needsUpdate = true;
      if (heat) this.wreckHeat.needsUpdate = true;
      if (!live) this.wreckMesh.visible = false;
    }
    for (let k = 0; k < this.arcs.length; k++) {
      const arc = this.arcs[k];
      if (arc.life <= 0) continue;
      arc.life -= dt;
      const t = Math.max(0, arc.life / arc.max), f = t * (0.55 + 0.45 * Math.abs(Math.sin(t * 19)));
      _c.setRGB(arc.r * f, arc.g * f, arc.b * f);
      for (let i = 0; i < arc.count; i++) this.boltMesh.setColorAt(ARC_BASE + k * FXQ.ARC_SEGMENTS + i, _c);
      this.boltMesh.instanceColor.needsUpdate = true;
    }
    for (let b = 0; b < BOLTS; b++) {
      const bolt = this.bolts[b];
      if (bolt.life <= 0) continue;
      bolt.life -= dt;
      // El rayo parpadea un par de veces antes de apagarse.
      const t = Math.max(0, bolt.life / bolt.max), k = t * (0.5 + 0.5 * Math.abs(Math.sin(t * 15)));
      _c.setRGB(7 * k, 5.2 * k, 3.6 * k);
      for (let i = 0; i < bolt.count; i++) this.boltMesh.setColorAt(b * BOLT_SEGMENTS + i, _c);
      this.boltMesh.instanceColor.needsUpdate = true;
    }
    for (const l of this.lights) {
      if (l.life <= 0) { l.light.intensity = 0; continue; }
      l.life -= dt;
      l.light.intensity = l.power * Math.max(0, l.life / l.max);
    }

    const w = innerWidth, h = innerHeight;
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      f.life -= dt;
      if (f.life <= 0) { f.el.remove(); this.floaters.splice(i, 1); continue; }
      f.y += dt * 1.1;
      _v.set(f.x, f.y, f.z).project(this.camera);
      if (_v.z > 1) { f.el.style.opacity = 0; continue; }
      f.el.style.opacity = Math.min(1, f.life * 3);
      f.el.style.left = ((_v.x * 0.5 + 0.5) * w) + 'px';
      f.el.style.top = ((-_v.y * 0.5 + 0.5) * h) + 'px';
    }
  }

  clear() {
    for (const f of this.floaters) f.el.remove();
    this.floaters.length = 0;
  }
}
