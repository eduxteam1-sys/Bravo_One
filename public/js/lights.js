// Luces baratas del mapa. El mundo solo declara «aquí hay una luz»
// (`world.lights`); este módulo las dibuja todas con tres dibujos instanciados
// (halos, charcos de luz en el suelo y haces bajo las farolas) y reparte un
// puñado fijo de luces puntuales reales entre las más cercanas a la cámara.
// El número de luces de la escena no cambia nunca durante la partida.
import * as THREE from 'three';

// Tipos de emplazamiento y sus valores por defecto:
//   lamp: farola (halo pequeño, charco de luz, haz)      neon: rótulo o tira (halo ancho, charco)
//   window: ventana o piloto (solo un halo tenue)        beacon: baliza lejana (halo que se ve de lejos)
export const LIGHT_KINDS = {
  lamp: { radius: 13, halo: 0.75, pool: true, cone: true, real: 1 },
  neon: { radius: 10, halo: 1.5, pool: true, cone: false, real: 0.8 },
  window: { radius: 5, halo: 0.55, pool: false, cone: false, real: 0 },
  beacon: { radius: 16, halo: 1.3, pool: false, cone: false, real: 0.25 },
};
export const RIG = { REACH: 70, REFRESH: 0.25, FADE: 6, MAX: 8 };

// Completa un emplazamiento con los valores de su tipo. Campos:
//   x, y, z, color (hex), kind, radius (m que alumbra), intensity (1 = normal),
//   flicker 0..1 (tubo viejo), cone (haz hacia abajo), pool (charco de luz),
//   ground (altura del suelo que alumbra; si falta, la del terreno), halo (m).
export function lightSite(x, y, z, color = 0xffffff, options = {}) {
  const kind = LIGHT_KINDS[options.kind] ? options.kind : 'neon', base = LIGHT_KINDS[kind];
  return {
    x, y, z, color, kind,
    radius: options.radius ?? base.radius,
    intensity: options.intensity ?? 1,
    flicker: options.flicker ?? 0,
    cone: options.cone ?? base.cone,
    pool: options.pool ?? base.pool,
    halo: options.halo ?? base.halo,
    ground: options.ground,
  };
}

// Importancia de una luz para merecer una luz real: potencia entre distancia.
export function siteScore(site, x, y, z) {
  const weight = LIGHT_KINDS[site.kind]?.real ?? 0;
  if (!(weight > 0) || !(site.intensity > 0)) return 0;
  const dx = site.x - x, dy = site.y - y, dz = site.z - z, d2 = dx * dx + dy * dy + dz * dz;
  if (d2 > RIG.REACH * RIG.REACH) return 0;
  return weight * site.intensity * site.radius / (d2 + 80);
}

// Deja en `out` (sin reservar memoria) los `count` emplazamientos más
// importantes alrededor de un punto, de mayor a menor. Devuelve cuántos hay.
const _scores = new Float32Array(RIG.MAX);
export function pickSites(sites, x, y, z, count, out) {
  count = Math.min(count, RIG.MAX, out.length);
  let n = 0;
  if (count <= 0) { for (let i = 0; i < out.length; i++) out[i] = null; return 0; }
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i], score = siteScore(site, x, y, z);
    if (score <= 0 || (n === count && score <= _scores[n - 1])) continue;
    let at = n < count ? n++ : n - 1;
    while (at > 0 && _scores[at - 1] < score) { _scores[at] = _scores[at - 1]; out[at] = out[at - 1]; at--; }
    _scores[at] = score; out[at] = site;
  }
  for (let i = n; i < out.length; i++) out[i] = null;
  return n;
}

// El rótulo o farola más cercano, para el zumbido eléctrico. null si no hay.
export function nearestSite(sites, x, y, z, reach = 24) {
  let best = null, bd = reach * reach;
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    if (s.kind === 'window' || s.kind === 'beacon' || !(s.intensity > 0)) continue;
    const dx = s.x - x, dy = s.y - y, dz = s.z - z, d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bd) { bd = d2; best = s; }
  }
  return best;
}

const quad = () => {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  return g;
};

// El mismo azar en la CPU, para la luz real que acompaña a un halo que parpadea: 0..1.
export function flickerHash(time, x, y, z) {
  const h = Math.sin(Math.floor(time * 13) * 12.9898 + x * 7.1 + z * 3.3 + y) * 43758.5453;
  return h - Math.floor(h);
}

const FLICKER = `
  float siteFlicker(vec3 p, float amount, float t) {
    float seed = p.x * 7.1 + p.z * 3.3 + p.y;
    float cut = step(0.86, fract(sin(floor(t * 13.0) * 12.9898 + seed) * 43758.5453));
    return (1.0 - amount * cut * 0.8) * (0.95 + 0.05 * sin(t * 9.0 + seed));
  }`;

const HALO_VERTEX = `
  attribute vec4 aSite;   // xyz: posición, w: radio del halo (m)
  attribute vec4 aColor;  // rgb: color lineal por intensidad, a: parpadeo
  uniform float uTime, uPx, uFar, uFogNear, uFogFar;
  varying vec2 vUv; varying vec3 vColor;
  ${FLICKER}
  void main() {
    vec4 mv = viewMatrix * vec4(aSite.xyz, 1.0);
    float dist = max(0.1, -mv.z);
    // La bruma ensancha el halo con la distancia; nunca baja de unos píxeles:
    // las luces lejanas quedan como puntos que orientan a través de la niebla.
    float r = max(aSite.w * (1.0 + dist * 0.012), 2.6 * dist / uPx);
    float haze = smoothstep(uFogNear, uFogFar, dist);
    float fade = (1.0 - smoothstep(uFar, uFar * 1.3, dist)) * mix(1.0, 0.4, haze);
    mv.xy += position.xy * r * step(0.001, fade);
    mv.z += min(0.7, dist * 0.2); // un poco hacia la cámara: la pared del rótulo no lo corta
    vUv = uv;
    vColor = aColor.rgb * siteFlicker(aSite.xyz, aColor.a, uTime) * fade;
    gl_Position = projectionMatrix * mv;
  }`;
const HALO_FRAGMENT = `
  varying vec2 vUv; varying vec3 vColor;
  void main() {
    float d = length(vUv - 0.5) * 2.0;
    float a = pow(max(0.0, 1.0 - d), 2.6);
    if (a < 0.003) discard;
    gl_FragColor = vec4(vColor * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const POOL_VERTEX = `
  attribute vec4 aSite;   // xyz: centro en el suelo, w: radio (m)
  attribute vec4 aColor;
  uniform float uTime, uFogNear, uFogFar;
  varying vec2 vUv; varying vec3 vColor;
  ${FLICKER}
  void main() {
    vec3 world = vec3(aSite.x + position.x * aSite.w, aSite.y, aSite.z + position.y * aSite.w);
    vec4 mv = viewMatrix * vec4(world, 1.0);
    vUv = uv;
    vColor = aColor.rgb * siteFlicker(aSite.xyz, aColor.a, uTime) * (1.0 - smoothstep(uFogNear, uFogFar, -mv.z));
    gl_Position = projectionMatrix * mv;
  }`;
const POOL_FRAGMENT = `
  varying vec2 vUv; varying vec3 vColor;
  void main() {
    float d = length(vUv - 0.5) * 2.0;
    float a = pow(max(0.0, 1.0 - d), 1.7);
    if (a < 0.003) discard;
    gl_FragColor = vec4(vColor * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const CONE_VERTEX = `
  attribute vec4 aSite;   // xyz: vértice del haz (la lámpara), w: alto (m)
  attribute vec4 aColor;
  uniform float uTime, uFogNear, uFogFar;
  varying vec3 vColor; varying float vDown; varying vec3 vN; varying vec3 vView;
  ${FLICKER}
  void main() {
    vec3 world = aSite.xyz + vec3(position.x * aSite.w * 0.62, position.y * aSite.w, position.z * aSite.w * 0.62);
    vDown = -position.y;
    vN = normalize(vec3(normal.x, 0.62, normal.z));
    vView = cameraPosition - world;
    vec4 mv = viewMatrix * vec4(world, 1.0);
    vColor = aColor.rgb * siteFlicker(aSite.xyz, aColor.a, uTime) * (1.0 - smoothstep(uFogNear * 0.5, uFogFar * 0.6, -mv.z));
    gl_Position = projectionMatrix * mv;
  }`;
const CONE_FRAGMENT = `
  varying vec3 vColor; varying float vDown; varying vec3 vN; varying vec3 vView;
  void main() {
    // Se ve más denso de frente que por el borde, y se apaga hacia el suelo.
    float facing = pow(abs(dot(normalize(vN), normalize(vView))), 1.5);
    float a = facing * pow(clamp(1.0 - vDown, 0.0, 1.0), 1.6) * smoothstep(0.0, 0.06, vDown) * 0.11;
    if (a < 0.002) discard;
    gl_FragColor = vec4(vColor * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const _color = new THREE.Color();

export class LightField {
  // `sites`: world.lights. `ground(x, z)`: altura del terreno.
  // `lights`: luces reales del reparto (0 = ninguna). `cones`: dibujar haces.
  constructor(scene, sites, { ground = () => 0, lights = 6, cones = true } = {}) {
    this.scene = scene;
    this.sites = sites;
    this.ground = ground;
    this.uniforms = {
      uTime: { value: 0 }, uPx: { value: 900 }, uFar: { value: 520 }, uFogNear: { value: 40 }, uFogFar: { value: 420 },
    };
    this.meshes = [];
    this.index = new Map(); // emplazamiento → posición en cada lote
    this.wantCones = cones;
    this.t = 0;
    this.picked = new Array(RIG.MAX).fill(null);
    this.slots = [];
    for (let i = 0; i < Math.min(lights, RIG.MAX); i++) {
      const light = new THREE.PointLight(0xffffff, 0, 20, 1.7); // siempre en escena: el recuento no cambia
      light.name = 'Luz del reparto';
      scene.add(light);
      this.slots.push({ light, site: null, next: null, k: 0 });
    }
    this.rebuild();
  }

  // Vuelve a volcar `sites` en los tres lotes. Llamar si se añaden luces después de crear el campo.
  rebuild() {
    for (const mesh of this.meshes) { this.scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose(); }
    this.meshes.length = 0;
    this.index.clear();
    const sites = this.sites, pools = sites.filter((s) => s.pool), cones = this.wantCones ? sites.filter((s) => s.cone) : [];
    sites.forEach((site, i) => this.index.set(site, { halo: i, pool: -1, cone: -1 }));
    pools.forEach((site, i) => { this.index.get(site).pool = i; });
    cones.forEach((site, i) => { this.index.get(site).cone = i; });

    const base = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: this.uniforms };
    this.halos = this.batch('Luces · halos', quad(), sites, new THREE.ShaderMaterial({ ...base, vertexShader: HALO_VERTEX, fragmentShader: HALO_FRAGMENT }),
      (s, a, c, i) => { a.setXYZW(i, s.x, s.y, s.z, s.halo); this.tint(c, i, s, s.kind === 'window' ? 0.5 : 0.75); });
    this.halos.renderOrder = 8;
    this.pools = this.batch('Luces · suelo iluminado', quad(), pools,
      new THREE.ShaderMaterial({ ...base, vertexShader: POOL_VERTEX, fragmentShader: POOL_FRAGMENT, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
      (s, a, c, i) => {
        const gy = s.ground ?? this.ground(s.x, s.z), drop = Math.max(0, s.y - gy);
        // Cuanto más alta la luz, más ancho y más tenue el charco que deja.
        a.setXYZW(i, s.x, gy + 0.07, s.z, Math.min(s.radius, 2.2 + drop * 1.15));
        this.tint(c, i, s, 0.2 * Math.min(1, 6 / (drop + 3)) + 0.04);
      });
    this.pools.renderOrder = 1;
    const coneGeo = new THREE.InstancedBufferGeometry();
    const source = new THREE.ConeGeometry(1, 1, 10, 1, true);
    source.translate(0, -0.5, 0); // vértice en el origen, base un metro por debajo
    coneGeo.setAttribute('position', source.attributes.position);
    coneGeo.setAttribute('normal', source.attributes.normal);
    coneGeo.setIndex(source.index);
    this.cones = this.batch('Luces · haces', coneGeo, cones,
      new THREE.ShaderMaterial({ ...base, vertexShader: CONE_VERTEX, fragmentShader: CONE_FRAGMENT, side: THREE.DoubleSide }),
      (s, a, c, i) => {
        const gy = s.ground ?? this.ground(s.x, s.z);
        a.setXYZW(i, s.x, s.y, s.z, Math.max(1, Math.min(9, s.y - gy)));
        this.tint(c, i, s, 1);
      });
    this.cones.renderOrder = 8;
    for (const slot of this.slots) { slot.site = slot.next = null; slot.k = 0; slot.light.intensity = 0; }
  }

  tint(attribute, i, site, gain) {
    _color.setHex(site.color);
    const k = site.intensity * gain;
    attribute.setXYZW(i, _color.r * k, _color.g * k, _color.b * k, site.flicker);
  }

  batch(name, geometry, list, material, fill) {
    const n = Math.max(1, list.length);
    const aSite = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    const aColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    list.forEach((site, i) => fill(site, aSite, aColor, i));
    geometry.setAttribute('aSite', aSite);
    geometry.setAttribute('aColor', aColor);
    geometry.instanceCount = list.length;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.visible = list.length > 0;
    this.scene.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }

  // Cambia la intensidad de una luz ya volcada (una cápsula que se abre, un rótulo roto).
  setIntensity(site, intensity) {
    const at = this.index.get(site);
    if (!at) return;
    const scale = site.intensity > 0 ? intensity / site.intensity : 0;
    site.intensity = intensity;
    for (const [mesh, i] of [[this.halos, at.halo], [this.pools, at.pool], [this.cones, at.cone]]) {
      if (i < 0) continue;
      const c = mesh.geometry.attributes.aColor;
      if (scale > 0) c.setXYZ(i, c.getX(i) * scale, c.getY(i) * scale, c.getZ(i) * scale);
      else c.setXYZ(i, 0, 0, 0);
      c.needsUpdate = true;
    }
  }

  // `px`: alto del lienzo en píxeles reales; `far`: hasta dónde se ven los halos.
  update(dt, camera, time, fog, px) {
    const u = this.uniforms;
    u.uTime.value = time;
    u.uPx.value = px / (2 * Math.tan(camera.fov * Math.PI / 360));
    if (fog) { u.uFogNear.value = fog.near; u.uFogFar.value = fog.far; u.uFar.value = Math.max(480, fog.far * 1.25); }
    if (!this.slots.length) return;
    const c = camera.position;
    if ((this.t -= dt) <= 0) {
      this.t = RIG.REFRESH;
      const n = pickSites(this.sites, c.x, c.y, c.z, this.slots.length, this.picked);
      // Las luces que ya alumbran un emplazamiento elegido lo conservan; las demás toman los nuevos.
      for (const slot of this.slots) {
        slot.next = null;
        for (let i = 0; i < n; i++) if (this.picked[i] === slot.site && slot.site) { slot.next = slot.site; this.picked[i] = null; break; }
      }
      for (const slot of this.slots) {
        if (slot.next) continue;
        for (let i = 0; i < n; i++) if (this.picked[i]) { slot.next = this.picked[i]; this.picked[i] = null; break; }
      }
    }
    for (const slot of this.slots) {
      const stay = slot.site !== null && slot.next === slot.site;
      slot.k += ((stay ? 1 : 0) - slot.k) * Math.min(1, dt * RIG.FADE); // se funde, nunca salta
      if (!stay && slot.k < 0.03) {
        slot.site = slot.next; slot.k = 0;
        const s = slot.site;
        if (s) {
          slot.light.position.set(s.x, s.y, s.z);
          slot.light.color.setHex(s.color);
          slot.light.distance = Math.max(10, Math.min(34, s.radius * 1.8));
        }
      }
      const s = slot.site;
      if (!s) { slot.light.intensity = 0; continue; }
      // Mismo parpadeo que los halos: `fract` de GLSL, que también envuelve los negativos (`%` no).
      const cut = s.flicker && flickerHash(time, s.x, s.y, s.z) > 0.86 ? 1 - s.flicker * 0.8 : 1;
      slot.light.intensity = s.intensity * s.radius * 2.2 * slot.k * cut;
    }
  }
}
