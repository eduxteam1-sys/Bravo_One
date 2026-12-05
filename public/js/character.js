// Androide de armadura facetada y articulaciones mecánicas, animado sin clips externos.
import * as THREE from 'three';
import { damp, clamp, lerp, keep } from './util.js';
import { actorSurface } from './materials.js';

const DOWN = new THREE.Vector3(0, -1, 0);
const L1 = 0.31, L2 = 0.31;           // brazo y antebrazo
const THIGH = 0.45, SHIN = 0.5, HIP_Y = 0.95;

function mat(color, extra) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.3, flatShading: true, ...extra });
}
function part(geo, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
const shapeCache = new Map();
function cachedShape(key, create) {
  if (!shapeCache.has(key)) shapeCache.set(key, keep(create()));
  return shapeCache.get(key);
}
const box = (w, h, d) => cachedShape(`box:${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d));
const cylinder = (r, h, n = 10) => cachedShape(`cyl:${r},${h},${n}`, () => new THREE.CylinderGeometry(r, r, h, n));
const joint = (r) => cachedShape(`joint:${r}`, () => new THREE.IcosahedronGeometry(r, 1));

// Placas con esquinas recortadas y cantos biselados: silueta legible sin texturas.
function armor(w, h, d) {
  return cachedShape(`armor:${w},${h},${d}`, () => {
    const b = Math.min(0.014, d * 0.2, w * 0.08, h * 0.08);
    const x = w / 2 - b, y = h / 2 - b, c = Math.min(x, y) * 0.32;
    const shape = new THREE.Shape();
    shape.moveTo(-x + c, -y);
    shape.lineTo(x - c, -y); shape.lineTo(x, -y + c);
    shape.lineTo(x, y - c); shape.lineTo(x - c, y);
    shape.lineTo(-x + c, y); shape.lineTo(-x, y - c);
    shape.lineTo(-x, -y + c); shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: d - b * 2, steps: 1, bevelEnabled: true,
      bevelThickness: b, bevelSize: b, bevelSegments: 1, curveSegments: 1,
    });
    geo.translate(0, 0, -d / 2 + b);
    return geo;
  });
}

// Cada conjunto rígido se dibuja como una sola malla de color y otra luminosa.
// El detalle añadido no crea una llamada de dibujo por cada tornillo o placa.
// Devuelve la malla luminosa (o null) para poder apagarla de lejos.
function bakeAssembly(group, surface, glow) {
  let lit = null;
  for (const luminous of [false, true]) {
    const positions = [], normals = [], colors = [], meshes = [];
    for (const mesh of group.children) {
      if (!mesh.isMesh || !!mesh.userData.luminous !== luminous) continue;
      mesh.updateMatrix();
      const geo = mesh.geometry, pos = geo.attributes.position, normal = geo.attributes.normal;
      const index = geo.index, n = index ? index.count : pos.count;
      const point = new THREE.Vector3(), direction = new THREE.Vector3();
      const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrix);
      const color = mesh.material.color;
      for (let i = 0; i < n; i++) {
        const j = index ? index.getX(i) : i;
        point.fromBufferAttribute(pos, j).applyMatrix4(mesh.matrix);
        direction.fromBufferAttribute(normal, j).applyNormalMatrix(normalMatrix);
        positions.push(point.x, point.y, point.z);
        normals.push(direction.x, direction.y, direction.z);
        colors.push(color.r, color.g, color.b);
      }
      meshes.push(mesh);
    }
    if (!meshes.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeBoundingSphere();
    for (const mesh of meshes) group.remove(mesh);
    const merged = part(geo, luminous ? glow : surface);
    merged.receiveShadow = true;
    merged.castShadow = !luminous;
    group.add(merged);
    if (luminous) lit = merged;
    else merged.userData.shieldSurface = true;
  }
  return lit;
}

// --- Armas -----------------------------------------------------------------
// Encaje de cada modelo en la mano: largo en metros y, como fracciones del
// modelo, dónde quedan la empuñadura (desde la culata, desde abajo), el eje
// del cañón y el guardamanos que sujeta la mano izquierda.
const GUN_MODELS = {
  rifle: { model: 'gun_rifle', length: 0.92, grip: [0.30, 0.37], axis: 0.69, fore: 0.72 },
  shotgun: { model: 'gun_shotgun', length: 0.95, grip: [0.26, 0.32], axis: 0.73, fore: 0.74 },
  smg: { model: 'gun_smg', length: 0.55, grip: [0.33, 0.43], axis: 0.72, fore: 0.68 },
  sniper: { model: 'gun_sniper', length: 1.28, grip: [0.29, 0.26], axis: 0.59, fore: 0.58 },
  tool: { model: 'build_tool', length: 0.34, grip: [0.18, 0.22], axis: 0.70, fore: 0.6 },
};

// Lengua de fuego en la boca del cañón: una forma y un material para todas las armas.
let flashGeo = null, flashMat = null;
function muzzleFlash(muzzle) {
  flashGeo ??= keep(new THREE.ConeGeometry(0.075, 0.3, 6, 1, true));
  if (!flashMat) {
    flashMat = keep(new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    flashMat.color.multiplyScalar(2.4); // por encima del blanco: el resplandor lo recoge
  }
  const flash = new THREE.Mesh(flashGeo, flashMat);
  flash.rotation.x = Math.PI / 2;
  flash.position.copy(muzzle.position);
  flash.position.z -= 0.15;
  flash.visible = false;
  return flash;
}

// Tira de luz del color del dueño a cada lado del arma: de noche el modelo es
// una mancha oscura y esto dice de quién es. Dos barras en una sola malla.
let stripGeo = null;
const stripMats = new Map();
function gunStrip(accent, width, length) {
  if (!stripGeo) {
    const one = new THREE.BoxGeometry(0.035, 1, 1), pos = one.attributes.position, idx = one.index;
    const points = [];
    for (const side of [-0.5, 0.5]) for (let i = 0; i < idx.count; i++) { const j = idx.getX(i); points.push(pos.getX(j) + side, pos.getY(j), pos.getZ(j)); }
    stripGeo = keep(new THREE.BufferGeometry());
    stripGeo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    one.dispose();
  }
  let material = stripMats.get(accent);
  if (!material) {
    material = keep(new THREE.MeshBasicMaterial({ color: accent, toneMapped: false }));
    material.color.multiplyScalar(1.7);
    stripMats.set(accent, material);
  }
  const mesh = new THREE.Mesh(stripGeo, material);
  mesh.scale.set(width, 0.011, length);
  return mesh;
}

// Arma a partir de un modelo GLB normalizado (cañón hacia -Z, base en y = 0).
// `accent`: color de la tira de luz (null: sin tira). `shadow`: si proyecta sombra.
function modelGun(kind, assets, accent = null, shadow = true) {
  const fit = GUN_MODELS[kind], model = assets?.model?.(fit?.model);
  if (!model) return null;
  const g = new THREE.Group(), s = model.size, L = fit.length;
  const h = L * s.y / s.z, w = L * s.x / s.z;
  const rear = fit.grip[0] * L + 0.03, bottom = -0.05 - fit.grip[1] * h;
  for (const p of model.parts) {
    const mesh = new THREE.Mesh(p.geometry, p.material);
    mesh.scale.set(w, h, L);
    mesh.position.set(0, bottom, rear - L / 2);
    mesh.castShadow = shadow;
    g.add(mesh);
  }
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, bottom + fit.axis * h, rear - L - 0.02);
  const mag = new THREE.Object3D(); // el cargador va fundido en la malla
  const flash = muzzleFlash(muzzle);
  g.add(muzzle, mag, flash);
  let strip = null;
  if (accent !== null && kind !== 'tool') {
    strip = gunStrip(accent, w * 0.9, L * 0.26);
    strip.position.set(0, bottom + fit.axis * h, rear - L * 0.5);
    g.add(strip);
  }
  g.userData = { muzzle, mag, flash, strip, fore: rear - fit.fore * L, flashT: 0 };
  return g;
}

// Consumible sujeto en la mano derecha (célula de escudo, kit de reparación).
export function makeHeld(modelName, height, assets = null) {
  const model = assets?.model?.(modelName);
  if (!model) return null;
  const g = new THREE.Group(), s = model.size, k = height / s.y;
  for (const p of model.parts) {
    const mesh = new THREE.Mesh(p.geometry, p.material);
    mesh.scale.set(s.x * k, height, s.z * k);
    mesh.position.set(0, -0.1, -0.1);
    mesh.castShadow = true;
    g.add(mesh);
  }
  const muzzle = new THREE.Object3D(), mag = new THREE.Object3D(), flash = new THREE.Object3D();
  muzzle.position.set(0, 0.05, -0.2);
  g.add(muzzle, mag, flash);
  g.userData = { muzzle, mag, flash, fore: -0.12, flashT: 0, item: true };
  return g;
}

export function makeGun(kind, accent, assets = null, shadow = true) {
  const fromModel = modelGun(kind, assets, accent, shadow);
  if (fromModel) return fromModel;
  const g = new THREE.Group();
  const dark = mat(0x3b3646, { metalness: 0.5, roughness: 0.4 });
  const mid = mat(0x7d7690, { metalness: 0.45, roughness: 0.45 });
  const acc = mat(accent, { emissive: accent, emissiveIntensity: 1.5 });
  const muzzle = new THREE.Object3D();
  let mag, fore;
  const barrel = (r, len, y, z) => {
    const b = part(new THREE.CylinderGeometry(r, r, len, 8), dark, 0, y, z);
    b.rotation.x = Math.PI / 2;
    g.add(b);
  };
  if (kind === 'rifle') {
    g.add(part(box(0.06, 0.1, 0.44), mid, 0, 0.03, -0.12));
    g.add(part(box(0.05, 0.065, 0.26), dark, 0, 0.035, -0.45));
    barrel(0.014, 0.2, 0.04, -0.66);
    g.add(part(box(0.045, 0.09, 0.2), dark, 0, 0.0, 0.2));
    g.add(part(box(0.04, 0.12, 0.05), dark, 0, -0.07, 0.02));
    g.add(part(box(0.02, 0.03, 0.12), acc, 0, 0.1, -0.1));
    mag = part(box(0.035, 0.16, 0.07), acc, 0, -0.1, -0.15);
    mag.rotation.x = 0.2;
    muzzle.position.set(0, 0.04, -0.77);
    fore = -0.42;
  } else if (kind === 'shotgun') {
    g.add(part(box(0.065, 0.1, 0.36), mid, 0, 0.03, -0.08));
    barrel(0.022, 0.5, 0.055, -0.5);
    barrel(0.016, 0.4, 0.01, -0.45);
    g.add(part(box(0.07, 0.06, 0.16), acc, 0, 0.0, -0.42));
    g.add(part(box(0.045, 0.1, 0.24), dark, 0, -0.01, 0.2));
    g.add(part(box(0.04, 0.11, 0.05), dark, 0, -0.07, 0.04));
    mag = part(box(0.05, 0.03, 0.14), acc, 0, -0.03, -0.12);
    muzzle.position.set(0, 0.055, -0.77);
    fore = -0.42;
  } else if (kind === 'sniper') {
    g.add(part(box(0.06, 0.1, 0.5), mid, 0, 0.03, -0.12));
    barrel(0.016, 0.62, 0.045, -0.66);
    g.add(part(box(0.05, 0.05, 0.08), dark, 0, 0.045, -0.99));
    g.add(part(box(0.045, 0.1, 0.26), dark, 0, 0.0, 0.24));
    g.add(part(box(0.04, 0.12, 0.05), dark, 0, -0.07, 0.03));
    const scope = part(new THREE.CylinderGeometry(0.03, 0.03, 0.26, 8), acc, 0, 0.12, -0.1);
    scope.rotation.x = Math.PI / 2;
    g.add(scope);
    mag = part(box(0.04, 0.1, 0.09), acc, 0, -0.08, -0.14);
    muzzle.position.set(0, 0.045, -1.04);
    fore = -0.5;
  } else {
    g.add(part(box(0.06, 0.12, 0.3), mid, 0, 0.03, -0.08));
    barrel(0.016, 0.14, 0.05, -0.3);
    g.add(part(box(0.05, 0.05, 0.1), dark, 0, 0.0, -0.27));
    g.add(part(box(0.04, 0.1, 0.05), dark, 0, -0.07, 0.04));
    g.add(part(box(0.03, 0.05, 0.14), dark, 0, 0.03, 0.14));
    g.add(part(box(0.02, 0.025, 0.1), acc, 0, 0.105, -0.06));
    mag = part(box(0.032, 0.2, 0.05), acc, 0, -0.12, -0.12);
    muzzle.position.set(0, 0.05, -0.38);
    fore = -0.25;
  }
  g.add(mag, muzzle);
  const flash = muzzleFlash(muzzle);
  g.add(flash);
  g.userData = { muzzle, mag, flash, fore, flashT: 0 };
  return g;
}

// --- Personaje ---------------------------------------------------------------
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const SHOULDER_R = new THREE.Vector3(0.26, 0.5, 0), SHOULDER_L = new THREE.Vector3(-0.26, 0.5, 0);
const POLE_R = new THREE.Vector3(0.7, -1, 0.35), POLE_L = new THREE.Vector3(-0.7, -1, 0.35);
const BELT = new THREE.Vector3(-0.14, 0.02, -0.16), REST_L = new THREE.Vector3(-0.32, 0.0, -0.1);
const REST_R = new THREE.Vector3(0.32, 0.0, -0.1);
const _hl = new THREE.Vector3(), _hr = new THREE.Vector3();
const _sl = new THREE.Vector3(), _sr = new THREE.Vector3(); // manos sueltas, con el braceo del salto

// Salto en carrera: posturas clave de la pierna adelantada (F) y la retrasada (B),
// como [muslo F, rodilla F, muslo B, rodilla B] en radianes. Muslo positivo =
// pierna hacia delante; rodilla positiva = flexión.
const LEAP = {
  push: [1.15, 1.45, -0.75, 0.10],   // despegue: rodilla arriba y pierna de impulso estirada atrás
  stride: [1.25, 0.60, -0.85, 0.90], // subida: zancada larga, el talón de atrás sube
  tuck: [1.00, 1.05, -0.35, 1.35],   // cima: piernas recogidas, talón a la cadera
  reach: [0.60, 0.18, -0.15, 0.70],  // caída: la pierna adelantada busca el suelo casi estirada
};
const FLY = [1.05, 0.45, -0.6, 0.95];  // vuelo libre: zancada fija
// Lanzamiento inicial. Caída libre: vientre abajo, brazos y piernas abiertos.
// Frenada: erguido, con las piernas recogidas para tomar tierra.
const FALL_R = new THREE.Vector3(0.72, 0.68, 0), FALL_L = new THREE.Vector3(-0.72, 0.68, 0);
const FALL_LEGS = [-0.3, 0.8, -0.2, 0.6], BRAKE_LEGS = [0.5, 0.8, 0.15, 0.45]; // [muslo I, rodilla I, muslo D, rodilla D]
// Llamas del propulsor dorsal: una geometría para todos y un material por color.
let jetGeo = null;
const jetMats = new Map();
function jetMaterial(color) {
  let m = jetMats.get(color);
  if (!m) {
    m = keep(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending }));
    m.color.multiplyScalar(2.2);
    jetMats.set(color, m);
  }
  return m;
}
// Fase del ciclo de carrera en la que cae: la pierna adelantada delante y
// empezando a ir hacia atrás, para que el primer paso salga sin tirón.
const LAND_PHASE = 2.9, LAND_PHASE_LEAP = 2.5;
// Cuánto baja la cadera al flexionar las piernas `q` radianes en el aterrizaje.
const squatDrop = (q) => HIP_Y - (THIGH * Math.cos(q) + SHIN * Math.cos(0.7 * q));
// Mezcla de las posturas clave: pesos de subida, cima y caída (suman 1) y del impulso.
const leapKey = (i, up, ap, dn, push) => lerp(up * LEAP.stride[i] + ap * LEAP.tuck[i] + dn * LEAP.reach[i], LEAP.push[i], push);

// Brillo de las tiras de luz y del visor a plena carga (por encima del blanco:
// lo recoge el resplandor) y fuerza del contraluz del color del actor.
export const GLOW_BASE = 2.1, RIM_RIVAL = 0.75, RIM_PLAYER = 0.42;

export class Character {
  // `rim`: fuerza del contraluz de su color. `gunShadow`: si sus armas dan sombra.
  constructor({ body = 0x2f2b3c, accent = 0x2de2c8, visor = 0xa8fff2, assets = null, rim = RIM_RIVAL, gunShadow = true } = {}) {
    this.assets = assets;
    this.gunShadow = gunShadow;
    const root = this.root = new THREE.Group();
    const mBody = mat(body), mAcc = mat(accent), mDark = mat(0x15212d);
    const mSteel = mat(0x5c7784), mBlack = mat(0x08121c);
    const mTrim = mat(new THREE.Color(body).lerp(new THREE.Color(accent), 0.24));
    const mVisor = mat(visor), mGlow = mat(accent);
    // Mojado y con el contraluz de su color: la silueta se separa del fondo oscuro.
    const look = this.look = { rim: { value: new THREE.Color(accent) }, rimK: { value: rim } };
    this.rimBase = rim;
    const surface = actorSurface(mat(0xffffff, { vertexColors: true, metalness: 0.5, roughness: 0.4 }), look);
    // Por encima del blanco: el resplandor del posprocesado recoge visor y luces.
    const glow = this.glow = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, toneMapped: false });
    glow.color.setScalar(GLOW_BASE);
    this.glowK = 1;
    this.accent = accent;
    this.plain = false;
    this.thrust = 0; // 0..1: potencia del propulsor (FX le pone un halo; el blindaje la refleja)
    const assemblies = [];
    const rig = () => { const g = new THREE.Group(); assemblies.push(g); return g; };
    const plate = (g, w, h, d, material, x = 0, y = 0, z = 0, rz = 0) => {
      const m = part(armor(w, h, d), material, x, y, z);
      m.rotation.z = rz;
      g.add(m);
      return m;
    };
    const light = (g, w, h, d, material, x, y, z, rz = 0) => {
      const m = plate(g, w, h, d, material, x, y, z, rz);
      m.userData.luminous = true;
      return m;
    };
    const axle = (g, radius, length, material, x, y, z, axis = 'x') => {
      const m = part(cylinder(radius, length), material, x, y, z);
      if (axis === 'x') m.rotation.z = Math.PI / 2;
      if (axis === 'z') m.rotation.x = Math.PI / 2;
      g.add(m);
      return m;
    };

    this.pelvis = new THREE.Group();
    root.add(this.pelvis);
    this.lower = rig();
    this.pelvis.add(this.lower);
    plate(this.lower, 0.34, 0.15, 0.23, mDark, 0, 0.025);
    plate(this.lower, 0.355, 0.075, 0.245, mBody, 0, 0.085); // cinturón
    plate(this.lower, 0.19, 0.12, 0.04, mSteel, 0, 0.035, -0.13);
    light(this.lower, 0.065, 0.025, 0.012, mGlow, 0, 0.05, -0.155);
    for (const side of [-1, 1]) {
      plate(this.lower, 0.10, 0.16, 0.23, mBody, side * 0.17, -0.025, 0, side * -0.15);
    }

    const mkLeg = (side) => {
      const leg = rig();
      leg.position.set(0.115 * side, 0, 0);
      leg.add(part(cylinder(0.047, THIGH - 0.02), mSteel, 0, -THIGH / 2));
      leg.add(part(joint(0.071), mDark));
      plate(leg, 0.164, 0.30, 0.175, mBody, 0, -0.205, -0.014);
      plate(leg, 0.055, 0.215, 0.017, mTrim, side * 0.053, -0.2, -0.109);
      plate(leg, 0.08, 0.22, 0.045, mDark, 0, -0.21, 0.088);
      const shin = rig();
      shin.position.y = -THIGH;
      axle(shin, 0.064, 0.17, mDark, 0, 0, 0);
      axle(shin, 0.033, 0.177, mSteel, 0, 0, 0);
      plate(shin, 0.155, 0.12, 0.085, mAcc, 0, -0.008, -0.066);
      shin.add(part(cylinder(0.039, SHIN - 0.09), mSteel, 0, -0.23, 0.035));
      plate(shin, 0.145, 0.31, 0.15, mBody, 0, -0.235, -0.018);
      plate(shin, 0.067, 0.21, 0.025, mTrim, 0, -0.225, -0.1);
      light(shin, 0.018, 0.13, 0.012, mGlow, side * 0.05, -0.18, -0.1);
      plate(shin, 0.155, 0.09, 0.275, mDark, 0, -SHIN + 0.047, -0.053);
      plate(shin, 0.15, 0.065, 0.16, mBody, 0, -SHIN + 0.084, -0.091);
      plate(shin, 0.16, 0.028, 0.29, mBlack, 0, -SHIN + 0.014, -0.053);
      leg.add(shin);
      this.lower.add(leg);
      return { leg, shin };
    };
    this.legL = mkLeg(-1);
    this.legR = mkLeg(1);

    const spine = this.spine = rig();
    spine.position.y = 0.1;
    this.pelvis.add(spine);
    plate(spine, 0.29, 0.40, 0.205, mDark, 0, 0.285);
    // Cintura: el núcleo del torso es oscuro y dejaba una franja negra que se
    // leía como un hueco entre cadera y pecho. Una rótula en el eje de giro y
    // dos anillos de blindaje más anchos que el núcleo la cierran por todos
    // los lados, también al inclinarse para apuntar.
    spine.add(part(joint(0.12), mDark, 0, 0.0, 0));
    plate(spine, 0.30, 0.085, 0.222, mSteel, 0, 0.052);
    plate(spine, 0.325, 0.09, 0.234, mBody, 0, 0.13);
    for (let i = 0; i < 3; i++) {
      plate(spine, 0.27 - i * 0.016, 0.052, 0.048, mSteel, 0, 0.11 + i * 0.068, -0.108);
    }
    // Pectorales inclinados, collar separado y núcleo encastrado.
    for (const side of [-1, 1]) {
      plate(spine, 0.22, 0.25, 0.13, mBody, side * 0.112, 0.398, -0.095, side * -0.12);
      plate(spine, 0.115, 0.055, 0.035, mTrim, side * 0.12, 0.49, -0.17, side * -0.13);
      light(spine, 0.075, 0.016, 0.012, mGlow, side * 0.128, 0.427, -0.174, side * -0.15);
      plate(spine, 0.055, 0.20, 0.20, mTrim, side * 0.18, 0.28, 0.02, side * 0.12);
    }
    plate(spine, 0.10, 0.14, 0.035, mBlack, 0, 0.36, -0.166);
    light(spine, 0.045, 0.086, 0.016, mVisor, 0, 0.365, -0.191);
    plate(spine, 0.34, 0.055, 0.21, mSteel, 0, 0.545);
    axle(spine, 0.055, 0.11, mDark, 0, 0.58, 0, 'y');

    // Reactor dorsal: marco, núcleo vertical y dos disipadores luminosos.
    plate(spine, 0.30, 0.34, 0.115, mDark, 0, 0.34, 0.151);
    plate(spine, 0.18, 0.30, 0.055, mBody, 0, 0.35, 0.223);
    plate(spine, 0.075, 0.22, 0.025, mBlack, 0, 0.35, 0.26);
    light(spine, 0.033, 0.17, 0.012, mGlow, 0, 0.35, 0.279);
    for (const side of [-1, 1]) {
      plate(spine, 0.065, 0.24, 0.11, mTrim, side * 0.126, 0.36, 0.205);
      light(spine, 0.025, 0.11, 0.014, mGlow, side * 0.126, 0.375, 0.268);
      for (let i = 0; i < 3; i++) {
        plate(spine, 0.07, 0.018, 0.018, mBlack, side * 0.126, 0.27 + i * 0.034, 0.267);
      }
    }

    const head = this.head = rig();
    head.position.y = 0.66;
    plate(head, 0.27, 0.27, 0.278, mBody, 0, 0.007);
    plate(head, 0.235, 0.094, 0.045, mBlack, 0, 0.025, -0.139);
    // Visor frontal ancho con extensiones laterales y ceja protectora.
    light(head, 0.204, 0.036, 0.016, mVisor, 0, 0.032, -0.168);
    plate(head, 0.25, 0.036, 0.045, mTrim, 0, 0.088, -0.132);
    plate(head, 0.15, 0.062, 0.048, mDark, 0, -0.077, -0.132);
    plate(head, 0.05, 0.04, 0.025, mSteel, 0, -0.061, -0.166);
    plate(head, 0.053, 0.025, 0.21, mTrim, 0, 0.146, 0.007);
    for (const side of [-1, 1]) {
      axle(head, 0.054, 0.025, mDark, side * 0.139, 0.012, 0.022);
      axle(head, 0.031, 0.03, mSteel, side * 0.143, 0.012, 0.022);
      light(head, 0.016, 0.028, 0.092, mGlow, side * 0.137, 0.037, -0.073);
    }
    light(head, 0.064, 0.019, 0.012, mGlow, 0, 0.025, 0.153);
    spine.add(head);

    const mkArm = (side) => {
      const upper = rig(), lower = rig();
      upper.add(part(joint(0.061), mDark));
      upper.add(part(cylinder(0.036, L1 - 0.03), mSteel, 0, -L1 / 2));
      plate(upper, 0.18, 0.145, 0.20, mBody, side * 0.018, -0.025, 0, side * 0.12);
      plate(upper, 0.035, 0.10, 0.15, mAcc, side * 0.099, -0.027, 0);
      light(upper, 0.012, 0.045, 0.09, mGlow, side * 0.121, -0.02, 0);
      plate(upper, 0.108, 0.15, 0.13, mTrim, 0, -0.20, -0.013);
      axle(lower, 0.05, 0.12, mDark, 0, 0, 0);
      plate(lower, 0.132, 0.23, 0.15, mBody, 0, -0.145, -0.012);
      plate(lower, 0.075, 0.15, 0.025, mAcc, 0, -0.14, -0.093);
      light(lower, 0.055, 0.02, 0.011, mGlow, 0, -0.112, -0.109);
      plate(lower, 0.11, 0.035, 0.12, mSteel, 0, -L2 + 0.025);
      plate(lower, 0.10, 0.085, 0.12, mDark, 0, -L2 - 0.025, -0.012);
      plate(lower, 0.078, 0.037, 0.021, mSteel, 0, -L2 - 0.016, -0.077);
      spine.add(upper, lower);
      return { upper, lower };
    };
    this.armL = mkArm(-1);
    this.armR = mkArm(1);
    this.lit = [];
    // Solo blindaje del rig: armas, consumibles, herramientas y llamas se añaden después.
    // FX usa estas mismas geometrías y matrices para la envoltura articulada.
    this.shieldParts = [];
    for (const assembly of assemblies) {
      const lit = bakeAssembly(assembly, surface, glow);
      if (lit) this.lit.push(lit);
      this.shieldParts.push(assembly.children.find((mesh) => mesh.userData.shieldSurface));
    }
    // Los materiales usados como paleta ya están codificados en los vértices.
    for (const material of [mBody, mAcc, mSteel, mBlack, mTrim, mVisor, mGlow]) material.dispose();

    this.gunHolder = new THREE.Group();
    spine.add(this.gunHolder);
    this.guns = {};
    this.gun = null;

    // Emisor de luz sólida para el modo construcción
    this.tool = modelGun('tool', assets);
    if (!this.tool) {
      this.tool = new THREE.Group();
      this.tool.add(part(box(0.07, 0.07, 0.18), mDark, 0, 0, -0.05));
      this.tool.add(part(box(0.11, 0.11, 0.03), new THREE.MeshStandardMaterial({ color: 0x9b6bff, emissive: 0x9b6bff, emissiveIntensity: 2 }), 0, 0, -0.15));
    }
    this.tool.visible = false;
    this.gunHolder.add(this.tool);

    this.phase = 0;
    this.cw = 0; this.sw = 0; this.aw = 0; this.run = 0; this.sprintW = 0; this.twist = 0; this.buildW = 0;
    this.leapW = 0; this.climbW = 0; this.emptyW = 0; this.lead = 1; this.hit = 0;
    // Salto: tiempo en el aire, vuelo, braceo, y amortiguación al aterrizar.
    this.airT = 0; this.flyW = 0; this.swingW = 0; this.wasAir = false; this.vyPrev = 0;
    this.landW = 0; this.squash = 0; this.airVy = 0; this.pushW = 0;
    this.surface = surface;
    this.stepped = false; // se activa el fotograma en que un pie toca el suelo
    this.fallW = 0; this.brakeW = 0; this.jet = null; // lanzamiento inicial
  }

  // ¿Sigue mezclando la postura del lanzamiento (caída o frenada)?
  get dropPose() { return this.fallW > 0.002 || this.brakeW > 0.002; }

  // Da por terminado el lanzamiento sin animarlo: apaga el propulsor y deja la
  // mezcla a cero. El siguiente `update` recoloca el cuerpo y el arma.
  settleDrop() {
    this.fallW = this.brakeW = 0;
    if (this.jet) this.jet.visible = false;
  }

  // Dos llamas bajo los disipadores del reactor dorsal. Solo se crean si hacen falta.
  ensureJet() {
    if (this.jet) return this.jet;
    // El cono nace en la tobera (y = 0) y se alarga hacia los pies.
    jetGeo ??= keep(new THREE.ConeGeometry(0.06, 0.8, 6, 1, true).rotateX(Math.PI).translate(0, -0.4, 0));
    const jet = this.jet = new THREE.Group(), material = jetMaterial(this.accent);
    for (const side of [-1, 1]) {
      const flame = new THREE.Mesh(jetGeo, material);
      flame.position.set(side * 0.126, 0.22, 0.25);
      jet.add(flame);
    }
    this.spine.add(jet);
    return jet;
  }

  addGun(kind) {
    const g = makeGun(kind, this.accent, this.assets, this.gunShadow);
    g.visible = false;
    this.guns[kind] = g;
    this.gunHolder.add(g);
    return g;
  }

  // Objeto de inventario en la mano (se trata como un arma sin disparo).
  addHeld(id, modelName, height) {
    const g = makeHeld(modelName, height, this.assets);
    if (!g) return null;
    g.visible = false;
    this.guns[id] = g;
    this.gunHolder.add(g);
    return g;
  }

  // `kind` nulo o desconocido deja las manos vacías.
  setGun(kind) {
    for (const k in this.guns) this.guns[k].visible = k === kind;
    this.gun = this.guns[kind] || null;
  }

  // De lejos las piezas luminosas no se distinguen (FX deja en su lugar un punto
  // de su color): apagarlas ahorra una malla por pieza, y el arma, otra.
  setPlain(plain) {
    this.plain = plain;
    for (const mesh of this.lit) mesh.visible = !plain;
    if (plain && this.gun) this.gun.visible = false;
  }

  // Brillo de visor y tiras: 1 a plena carga; baja y parpadea con la integridad
  // y sube un instante cuando fija un objetivo (ver glowLevel en palette.js).
  setGlow(level) {
    if (Math.abs(level - this.glowK) < 0.02) return;
    this.glowK = level;
    this.glow.color.setScalar(GLOW_BASE * level);
  }

  // Derrumbe al ser destruido (k de 0 a 1): se aplica después de `update`.
  collapse(k) {
    this.pelvis.rotation.x += 0.75 * k;
    this.pelvis.position.y = Math.max(0.3, this.pelvis.position.y - 0.4 * k);
    this.spine.rotation.x += 0.5 * k;
    this.head.rotation.x += 0.6 * k;
  }

  // De lejos el blindaje deja de proyectar sombra (la luna es débil y no se
  // distingue): ahorra once dibujos por androide en el pase de sombras.
  setCast(on) {
    if (!this.casters) {
      this.casters = [];
      this.root.traverse((o) => { if (o.isMesh && o.castShadow) this.casters.push(o); });
    }
    for (const mesh of this.casters) mesh.castShadow = on;
  }

  // Destello breve del blindaje al recibir un impacto.
  flashHit() { this.hit = 1; }

  flash() {
    if (!this.gun || this.gun.userData.item) return;
    const u = this.gun.userData;
    u.flash.visible = true;
    u.flash.rotation.y = Math.random() * 6.28;
    u.flashT = 0.045;
  }

  // s: { speed, fwd, strafe, grounded, crouch, slide, sprint, pitch, kick, reloadT, build,
  //      vy, jump (1 normal, 2 en carrera), climb (0..1 o -1), climbRise, fly, ads,
  //      drop (lanzamiento: 1 caída libre, 2 frenando con el propulsor) }
  update(dt, s) {
    if (this.hit > 0) {
      this.hit = Math.max(0, this.hit - dt * 7);
      this.surface.emissive.setScalar(this.hit * 0.55);
    }
    const cw = this.cw = damp(this.cw, s.crouch && !s.slide ? 1 : 0, 14, dt);
    const sw = this.sw = damp(this.sw, s.slide ? 1 : 0, 16, dt);
    const moving = s.speed > 0.4;
    const run = this.run = damp(this.run, moving ? clamp(s.speed / 8.4, 0.25, 1.15) : 0, 12, dt);
    const back = s.fwd < -0.3;

    // En el aire. El despegue se reconoce porque ya sube aunque aún cuente como
    // apoyado (margen de gracia de quien lo mueve): la postura entra desde el impulso.
    const vy = s.vy ?? 0;
    const inAir = !s.grounded || (s.jump > 0 && vy > 1);
    if (inAir && !this.wasAir && this.aw < 0.05) this.leapW = s.jump === 2 && !s.fly ? 1 : 0; // aún sin peso: no se nota
    this.airT = inAir ? this.airT + dt : 0;
    // Aterrizaje: las piernas ceden según la velocidad de caída y el ciclo de
    // carrera se retoma con la pierna adelantada delante (solo si la postura del
    // aire todavía manda del todo, para que el cambio de fase no se vea).
    if (this.wasAir && !inAir) {
      if (this.vyPrev < -3) this.landW = Math.max(this.landW, clamp(-this.vyPrev / 8, 0.4, 1.5) * lerp(0.75, 1, this.leapW));
      if (moving && this.aw > 0.9) this.phase = lerp(LAND_PHASE, LAND_PHASE_LEAP, this.leapW) + (this.lead > 0 ? 0 : Math.PI);
    }
    // La postura del aire sigue la velocidad vertical; al tocar suelo se queda
    // con la última mientras se funde con la de tierra (si no, daría un tirón).
    if (inAir) { this.airVy = vy; this.pushW = Math.exp(-this.airT * 11); } // impulso del despegue: se apaga enseguida
    const aw = this.aw = damp(this.aw, inAir ? 1 : 0, inAir && vy > 0 ? 22 : 14, dt);
    this.wasAir = inAir; this.vyPrev = vy;
    this.landW = damp(this.landW, 0, 8, dt);
    const squash = this.squash = damp(this.squash, this.landW, 20, dt);
    const squat = 0.9 * Math.min(1, squash) * (1 - cw); // flexión extra de las piernas

    const prev = Math.sin(this.phase);
    if (moving && !s.slide) this.phase += dt * (3.5 + s.speed * 1.5) * (back ? -1 : 1);
    const p = this.phase;
    this.stepped = s.grounded && moving && !s.slide && (prev * Math.sin(p) < 0);

    // Las piernas giran hacia la dirección de avance.
    let tw = 0;
    if (moving) tw = back ? Math.atan2(s.strafe, -s.fwd) : Math.atan2(-s.strafe, Math.max(s.fwd, 0.001));
    this.twist = damp(this.twist, clamp(tw, -1.0, 1.0), 12, dt);

    const A = 0.85 * run * (1 - 0.45 * cw);
    let thL = Math.sin(p) * A, thR = -Math.sin(p) * A;
    let knL = 0.12 * run + 1.25 * A * Math.max(0, Math.cos(p));
    let knR = 0.12 * run + 1.25 * A * Math.max(0, -Math.cos(p));
    const bend = cw + squat;
    thL += bend; thR += bend; knL += 1.7 * bend; knR += 1.7 * bend;    // agachado o amortiguando la caída
    // En el aire hay dos saltos. El normal (andando o parado) recoge las rodillas
    // al subir y estira las piernas hacia el suelo al caer. El salto en carrera
    // es una zancada en cuatro tiempos: impulso, zancada larga, piernas recogidas
    // en la cima y pierna adelantada buscando el suelo al caer.
    // La pierna adelantada solo se elige con la postura de suelo ya asentada: no
    // cambia a mitad de un salto ni en la mezcla del aterrizaje.
    if (s.grounded && moving && aw < 0.05) this.lead = Math.sin(p) >= 0 ? 1 : -1;
    const lead = this.lead;
    const lift = clamp(this.airVy / 8.8, -1, 1), rise = Math.max(0, lift), fall = Math.max(0, -lift);
    // Pesos suaves de subida, cima y caída: siempre suman 1.
    const up = rise * rise * (3 - 2 * rise), dn = fall * fall * (3 - 2 * fall), ap = 1 - up - dn;
    const push = this.pushW;
    if (inAir) this.leapW = damp(this.leapW, s.jump === 2 && !s.fly ? 1 : 0, 16, dt);
    const leap = this.leapW;
    const fly = this.flyW = damp(this.flyW, s.fly ? 1 : 0, 10, dt);
    let aF = lerp(lerp(0.55 + 0.35 * rise - 0.25 * fall, leapKey(0, up, ap, dn, push), leap), FLY[0], fly);   // muslo adelantado
    let kF = lerp(lerp(1.0 + 0.5 * rise - 0.65 * fall, leapKey(1, up, ap, dn, push), leap), FLY[1], fly);
    let aB = lerp(lerp(0.35 - 0.6 * rise - 0.2 * fall, leapKey(2, up, ap, dn, push), leap), FLY[2], fly);     // muslo retrasado
    let kB = lerp(lerp(0.9 - 0.55 * rise - 0.6 * fall, leapKey(3, up, ap, dn, push), leap), FLY[3], fly);
    // Trepando: cuelga con las piernas sueltas y luego sube una rodilla al borde.
    const climbing = (s.climb ?? -1) >= 0, ct = climbing ? s.climb : 0;
    const cl = this.climbW = damp(this.climbW, climbing ? 1 : 0, 20, dt);
    const knee = clamp((ct - 0.45) / 0.35, 0, 1);
    aF = lerp(aF, lerp(0.25, 1.55, knee), cl); kF = lerp(kF, lerp(0.5, 1.75, knee), cl);
    aB = lerp(aB, lerp(0.1, -0.15, knee), cl); kB = lerp(kB, lerp(0.35, 0.2, knee), cl);
    const airW = Math.max(aw, cl);
    if (lead > 0) {
      thL = lerp(thL, aF, airW); knL = lerp(knL, kF, airW); thR = lerp(thR, aB, airW); knR = lerp(knR, kB, airW);
    } else {
      thR = lerp(thR, aF, airW); knR = lerp(knR, kF, airW); thL = lerp(thL, aB, airW); knL = lerp(knL, kB, airW);
    }
    thL = lerp(thL, 0.7, sw); knL = lerp(knL, 2.0, sw);                // deslizándose
    thR = lerp(thR, 0.95, sw); knR = lerp(knR, 0.15, sw);
    // Lanzamiento: en caída libre las piernas quedan atrás, abiertas y algo
    // flexionadas; al frenar se recogen bajo el cuerpo.
    const fallW = this.fallW = damp(this.fallW, s.drop === 1 ? 1 : 0, 6, dt);
    const brakeW = this.brakeW = damp(this.brakeW, s.drop === 2 ? 1 : 0, 8, dt);
    const dropping = fallW > 0.002 || brakeW > 0.002;
    if (dropping) {
      thL = lerp(lerp(thL, FALL_LEGS[0], fallW), BRAKE_LEGS[0], brakeW); knL = lerp(lerp(knL, FALL_LEGS[1], fallW), BRAKE_LEGS[1], brakeW);
      thR = lerp(lerp(thR, FALL_LEGS[2], fallW), BRAKE_LEGS[2], brakeW); knR = lerp(lerp(knR, FALL_LEGS[3], fallW), BRAKE_LEGS[3], brakeW);
    }
    this.legL.leg.rotation.x = thL; this.legL.shin.rotation.x = -knL;
    this.legR.leg.rotation.x = thR; this.legR.shin.rotation.x = -knR;
    this.legL.leg.rotation.z = -0.38 * fallW; this.legR.leg.rotation.z = 0.38 * fallW;

    // Torso y brazos del salto en carrera: el tronco se echa adelante en la
    // zancada y los hombros giran contra las piernas. No estorba al apuntar,
    // disparar ni recargar.
    const steady = s.kick < 0.05 && s.reloadT < 0 && !s.build && !s.ads;
    const swingW = this.swingW = damp(this.swingW, steady ? 1 : 0, 12, dt);
    const body = leap * aw * (1 - cl) * (1 - fly), carry = body * swingW;
    const gait = run * (1 - aw);                         // el vaivén del paso no sigue en el aire
    let hipY = HIP_Y - 0.33 * cw - squatDrop(squat) - Math.abs(Math.cos(p)) * 0.04 * gait + 0.03 * push * body;
    hipY = lerp(hipY, 0.34, sw);
    this.pelvis.position.y = hipY;
    this.pelvis.rotation.x = lerp(-0.1 * run * (s.sprint ? 1.8 : 1), 0.55, sw)
      - lerp(0.34 * up + 0.2 * ap + 0.05 * dn, 0.22, push) * body
      - (0.28 * aw * (1 - cl) + 0.45) * fly - 0.35 * cl * knee - 0.12 * squash;
    this.pelvis.rotation.z = Math.sin(p) * 0.04 * gait;
    if (dropping) {
      // Vientre abajo en la caída (con un leve balanceo) y erguido, algo echado atrás, al frenar.
      this.pelvis.rotation.x = lerp(lerp(this.pelvis.rotation.x, -1.32, fallW), 0.14, brakeW);
      this.pelvis.rotation.z += Math.sin(this.airT * 2.3) * 0.06 * fallW;
    }
    this.lower.rotation.y = this.twist - 0.12 * lead * carry;
    this.spine.rotation.x = s.pitch * 0.55 - 0.3 * cw - 0.2 * sw - (0.1 * up - 0.08 * dn) * carry - 0.1 * squash;
    this.spine.rotation.y = -this.twist * 0.25 + 0.16 * lead * carry;
    this.head.rotation.x = s.pitch * 0.35 + 0.07 * squash;
    if (dropping) {
      this.spine.rotation.x += 0.28 * fallW - 0.06 * brakeW; // espalda arqueada
      this.head.rotation.x += 0.55 * fallW - 0.2 * brakeW;   // mira al frente al caer y al suelo al frenar
    }

    // Arma y brazos (cinemática inversa de dos huesos).
    const gh = this.gunHolder;
    const bw = this.buildW = damp(this.buildW, s.build ? 1 : 0, 16, dt);
    const sprintW = this.sprintW = damp(this.sprintW, s.sprint && s.kick < 0.05 && s.reloadT < 0 && !s.build ? 1 : 0, 10, dt);
    let gx = 0.15, gy = 0.36, gz = -0.3, rx = 0, ry = 0, rz = 0, hand = 0;
    ry += 0.75 * sprintW; rx -= 0.35 * sprintW; gx -= 0.05 * sprintW; gy -= 0.06 * sprintW;
    gz += 0.07 * s.kick; rx += 0.08 * s.kick;
    // El arma acompaña el salto: sube en la zancada, baja al caer y se hunde al aterrizar.
    gy += (0.05 * up - 0.06 * dn) * carry - 0.04 * squash; gx -= 0.04 * lead * carry;
    rz += 0.16 * lead * carry; rx += 0.1 * squash;
    const gun = this.gun, ud = gun ? gun.userData : null;
    if (s.reloadT >= 0) {
      const t = clamp(s.reloadT, 0, 1), w = Math.sin(Math.PI * t);
      rz += 0.5 * w; rx += 0.35 * w; gy -= 0.04 * w;
      hand = clamp((t - 0.15) / 0.15, 0, 1) * clamp((0.75 - t) / 0.15, 0, 1);
      if (ud) ud.mag.visible = !(t > 0.25 && t < 0.62);
    } else if (ud) ud.mag.visible = true;
    gy += 0.02 * bw; gz -= 0.1 * bw;
    gh.position.set(gx, gy, gz);
    gh.rotation.set(rx, ry, rz);
    gh.updateMatrix();
    if (gun) gun.visible = !s.build && cl < 0.5 && fallW < 0.5 && !this.plain;
    this.tool.visible = !!s.build && cl < 0.5;

    // Manos: sobre el arma, sueltas si no lleva nada, o agarradas al borde al trepar.
    const empty = this.emptyW = damp(this.emptyW, !gun && !s.build ? 1 : 0, 12, dt);
    const oneHand = ud && ud.item ? 1 : 0;
    // El borde queda a `climbRise` sobre los pies (los hombros, a 1,55 m): en un
    // bordillo bajo las manos se apoyan a la altura de la cadera, no sobre la cabeza.
    const grab = clamp((s.climbRise || 2.03) - 1.05, -0.4, 0.98);
    const ledgeY = lerp(grab, Math.min(grab, 0.08), clamp(ct / 0.8, 0, 1));
    _hr.set(0.2, ledgeY, -0.34); _hl.set(-0.2, ledgeY, -0.34);
    // Manos sueltas: en la zancada bracea al contrario que las piernas (pierna
    // izquierda delante, mano derecha delante y arriba); al caer se abren para equilibrar.
    const swing = body * (up + 0.7 * ap + 0.25 * dn), bal = body * dn;
    _sr.set(REST_R.x + 0.08 * bal, REST_R.y + (lead > 0 ? 0.16 : 0.04) * swing - 0.06 * bal, REST_R.z + (lead > 0 ? -0.3 : 0.22) * swing);
    _sl.set(REST_L.x - 0.08 * bal, REST_L.y + (lead > 0 ? 0.04 : 0.16) * swing - 0.06 * bal, REST_L.z + (lead > 0 ? 0.22 : -0.3) * swing);
    _a.set(0, -0.05, 0.03).applyMatrix4(gh.matrix);
    _a.lerp(_sr, empty).lerp(_hr, cl).lerp(FALL_R, fallW);
    this.solveArm(this.armR, SHOULDER_R, _a, POLE_R);
    _b.set(0, 0.0, ud ? ud.fore : -0.3).applyMatrix4(gh.matrix);
    _b.lerp(BELT, hand).lerp(_sl, Math.max(bw, sw * 0.8, empty, oneHand)).lerp(_hl, cl).lerp(FALL_L, fallW);
    this.solveArm(this.armL, SHOULDER_L, _b, POLE_L);

    if (ud && ud.flashT > 0) { ud.flashT -= dt; if (ud.flashT <= 0) ud.flash.visible = false; }

    // Propulsor: una llama piloto en la caída y a toda potencia al frenar.
    const thrust = Math.max(brakeW, 0.28 * fallW);
    if (thrust !== this.thrust) { // las llamas tiñen el blindaje de su color
      this.thrust = thrust > 0.03 ? thrust : 0;
      this.look.rimK.value = this.rimBase + 0.7 * this.thrust;
    }
    if (thrust > 0.03) {
      const jet = this.ensureJet(), wide = 0.7 + 0.5 * thrust;
      jet.visible = true;
      jet.children[0].scale.set(wide, thrust * (0.8 + 0.4 * Math.random()), wide);
      jet.children[1].scale.set(wide, thrust * (0.8 + 0.4 * Math.random()), wide);
    } else if (this.jet) this.jet.visible = false;
  }

  solveArm(arm, S, T, pole) {
    _c.subVectors(T, S);
    const dist = clamp(_c.length(), 0.08, L1 + L2 - 0.002);
    _c.normalize();
    const a = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    _d.copy(pole).addScaledVector(_c, -pole.dot(_c)).normalize();
    // codo
    const ex = S.x + _c.x * a + _d.x * h, ey = S.y + _c.y * a + _d.y * h, ez = S.z + _c.z * a + _d.z * h;
    const hx = S.x + _c.x * dist, hy = S.y + _c.y * dist, hz = S.z + _c.z * dist;
    arm.upper.position.copy(S);
    _d.set(ex - S.x, ey - S.y, ez - S.z).normalize();
    arm.upper.quaternion.setFromUnitVectors(DOWN, _d);
    arm.lower.position.set(ex, ey, ez);
    _d.set(hx - ex, hy - ey, hz - ez).normalize();
    arm.lower.quaternion.setFromUnitVectors(DOWN, _d);
  }

  muzzleWorld(out) {
    if (!this.gun) return out.copy(this.root.position).setY(this.root.position.y + 1.3);
    return this.gun.userData.muzzle.getWorldPosition(out);
  }
}
