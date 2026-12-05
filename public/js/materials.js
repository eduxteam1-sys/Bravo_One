// Materiales del mapa: textura proyectada en coordenadas del mundo, mojado,
// neón, fachadas con ventanas y un ayudante para encadenar retoques de shader.
import * as THREE from 'three';

export function std(color, extra) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.05, flatShading: true, ...extra });
}

// Uniformes compartidos por todos los materiales retocados: un solo objeto por
// valor, así `Game` los mueve una vez por fotograma y no material a material.
//  · WET.amount: 0 seco … 1 empapado.  · WET.rain: fuerza de las ondas de gota.
//  · WET.time: reloj de la partida (se para en pausa).
export const WET = { amount: { value: 0.85 }, time: { value: 0 }, rain: { value: 0.8 } };
export const NEON = { time: { value: 0 } };

// Marcadores que no se encontraron al retocar un shader. Una prueba en Node lo
// vigila contra las fuentes de Three; en el navegador queda un aviso en consola.
export const PATCH_ERRORS = [];

const PATCHES = new WeakMap();
const own = (object, name) => Object.prototype.hasOwnProperty.call(object, name);

// Encadena retoques de `onBeforeCompile` sobre un mismo material. Cada uno
// lleva una clave: la suma de claves es la clave de programa (estable entre
// partidas), y repetir una clave sustituye al retoque anterior en vez de
// duplicarlo. Respeta un `onBeforeCompile` asignado a mano antes.
export function patch(material, key, fn) {
  let list = PATCHES.get(material);
  if (!list) {
    list = [];
    PATCHES.set(material, list);
    const before = own(material, 'onBeforeCompile') ? material.onBeforeCompile : null;
    const beforeKey = own(material, 'customProgramCacheKey') ? material.customProgramCacheKey : null;
    material.onBeforeCompile = function (shader, renderer) {
      if (before) before.call(this, shader, renderer);
      for (const p of list) p.fn(shader, renderer);
    };
    material.customProgramCacheKey = function () {
      return (beforeKey ? `${beforeKey.call(this)}|` : '') + list.map((p) => p.key).join('|');
    };
  }
  const at = list.findIndex((p) => p.key === key);
  if (at >= 0) list[at] = { key, fn }; else list.push({ key, fn });
  material.needsUpdate = true;
  return material;
}

export const patchKeys = (material) => (PATCHES.get(material) || []).map((p) => p.key);

// `material.clone()` no copia `onBeforeCompile`: este clon conserva los retoques.
export function clonePatched(material) {
  const copy = material.clone();
  for (const p of PATCHES.get(material) || []) patch(copy, p.key, p.fn);
  return copy;
}

// Inserta `code` justo después de `marker` (un `#include <…>` de Three). Los
// retoques sucesivos sobre el mismo marcador quedan en el orden en que se
// aplicaron, así uno posterior puede usar variables de uno anterior.
// Devuelve false (y lo anota) si el marcador no existe en esa versión de Three.
export function inject(shader, stage, marker, code) {
  const prop = stage === 'vertex' ? 'vertexShader' : 'fragmentShader';
  const tail = `/*+${marker.replace(/[^\w]/g, '')}*/`;
  let source = shader[prop];
  if (!source.includes(tail)) {
    if (!source.includes(marker)) {
      const error = `${stage}: falta ${marker}`;
      if (!PATCH_ERRORS.includes(error)) { PATCH_ERRORS.push(error); console.warn(`Retoque de shader omitido (${error})`); }
      return false;
    }
    source = source.replace(marker, `${marker}\n${tail}`);
  }
  shader[prop] = source.replace(tail, `${code}\n${tail}`);
  return true;
}

// Declaraciones (uniformes, varyings, funciones): van tras `<common>`, una vez.
export function declare(shader, stage, code) {
  const prop = stage === 'vertex' ? 'vertexShader' : 'fragmentShader';
  if (shader[prop].includes(code)) return true;
  return inject(shader, stage, '#include <common>', code);
}

// Posición y normal en el mundo para el fragmento, también con instancias.
function worldVaryings(shader) {
  if (shader.vertexShader.includes('vWPos')) return;
  declare(shader, 'vertex', 'varying vec3 vWPos;\nvarying vec3 vWNormal;');
  inject(shader, 'vertex', '#include <begin_vertex>', `
    vec4 wPatchPos = vec4(transformed, 1.0);
    vec3 wPatchN = objectNormal;
    #ifdef USE_INSTANCING
      wPatchPos = instanceMatrix * wPatchPos;
      wPatchN = mat3(instanceMatrix) * wPatchN;
    #endif
    vWPos = (modelMatrix * wPatchPos).xyz;
    vWNormal = normalize(mat3(modelMatrix) * wPatchN);`);
  declare(shader, 'fragment', 'varying vec3 vWPos;\nvarying vec3 vWNormal;');
}

// Proyección triplanar: los bloques del mapa son cajas escaladas, así que unas
// UV normales se estirarían. Proyectar desde el mundo mantiene el tamaño real
// de la textura en muros de cualquier largo, con instancias o geometría fundida.
export function triplanar(material, texture, scale = 0.33) {
  if (!texture) return material;
  return patch(material, 'triplanar', (shader) => {
    shader.uniforms.triMap = { value: texture };
    shader.uniforms.triScale = { value: scale };
    worldVaryings(shader);
    declare(shader, 'fragment', 'uniform sampler2D triMap;\nuniform float triScale;');
    inject(shader, 'fragment', '#include <map_fragment>', `
      vec3 triW = pow(abs(vWNormal), vec3(8.0));
      triW /= triW.x + triW.y + triW.z;
      vec3 triColor = texture2D(triMap, vWPos.zy * triScale).rgb * triW.x +
        texture2D(triMap, vWPos.xz * triScale).rgb * triW.y +
        texture2D(triMap, vWPos.xy * triScale).rgb * triW.z;
      diffuseColor.rgb *= triColor;`);
  });
}

const WET_NOISE = `uniform float uWet;
  float wetHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float wetNoise(vec2 p) {
    vec2 wc = floor(p), wf = fract(p); wf = wf * wf * (3.0 - 2.0 * wf);
    return mix(mix(wetHash(wc), wetHash(wc + vec2(1.0, 0.0)), wf.x),
      mix(wetHash(wc + vec2(0.0, 1.0)), wetHash(wc + vec2(1.0, 1.0)), wf.x), wf.y);
  }`;

// Superficie mojada para bloques y piezas del mapa: más oscura y más pulida,
// con charcos en las caras que miran al cielo (el asfalto, `pool` alto, casi
// se encharca entero). No añade texturas ni dibujos: refleja `scene.environment`.
export function wet(material, { pool = 0.5, sheen = 0.36 } = {}) {
  const level = Math.max(0, Math.min(1, pool));
  return patch(material, `wet:${level.toFixed(2)}:${sheen.toFixed(2)}`, (shader) => {
    shader.uniforms.uWet = WET.amount;
    worldVaryings(shader);
    declare(shader, 'fragment', WET_NOISE);
    inject(shader, 'fragment', '#include <map_fragment>', `
      float wetUp = smoothstep(0.7, 0.95, vWNormal.y);
      float wetMask = wetNoise(vWPos.xz * 0.19) * 0.6 + wetNoise(vWPos.xz * 0.53 + 4.7) * 0.4;
      float wetPool = wetUp * uWet * smoothstep(${(0.72 - level * 0.42).toFixed(3)}, ${(0.84 - level * 0.42).toFixed(3)}, wetMask);
      diffuseColor.rgb *= mix(1.0, 0.68, uWet);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.28), wetPool * 0.8);`);
    inject(shader, 'fragment', '#include <roughnessmap_fragment>', `
      roughnessFactor = mix(roughnessFactor, min(roughnessFactor, ${sheen.toFixed(3)} + 0.12 * wetMask), uWet * (0.55 + 0.45 * wetUp));
      roughnessFactor = mix(roughnessFactor, 0.07, wetPool);`);
    inject(shader, 'fragment', '#include <metalnessmap_fragment>', `
      metalnessFactor = mix(metalnessFactor, 0.7, wetPool);`);
  });
}

// Ventanas encendidas sobre bloques lisos, sin UV ni textura: una rejilla en
// coordenadas del mundo sobre las caras verticales. Unas brillan (ámbar, cian
// o magenta) y el resto queda como cristal oscuro. Pensado para torres altas.
//   cellX, cellY: tamaño de cada ventana con su marco (m) · lit: fracción encendida
//   intensity: brillo (por encima de 1 lo recoge el resplandor) · from: altura mínima (m)
export function facade(material, { cellX = 1.7, cellY = 2.9, lit = 0.38, intensity = 3, from = -1e4 } = {}) {
  const f = (v) => Number(v).toFixed(3);
  return patch(material, `facade:${f(cellX)}:${f(cellY)}:${f(lit)}:${f(intensity)}:${f(from)}`, (shader) => {
    worldVaryings(shader);
    declare(shader, 'fragment', 'float facadePane = 0.0;\nfloat facadeOn = 0.0;\nvec3 facadeHue = vec3(0.0);');
    inject(shader, 'fragment', '#include <map_fragment>', `
      vec3 facadeN = abs(vWNormal);
      if (facadeN.y < 0.5 && vWPos.y > ${f(from)}) {
        float facadeAlong = facadeN.x > facadeN.z ? vWPos.z : vWPos.x;
        vec2 facadeG = vec2(facadeAlong / ${f(cellX)}, vWPos.y / ${f(cellY)});
        vec2 facadeId = floor(facadeG), facadeF = fract(facadeG);
        float facadeRnd = fract(sin(dot(facadeId, vec2(91.7, 37.3))) * 43758.5453);
        // Los bordes se suavizan con la distancia para que la rejilla no centellee.
        vec2 facadeW = fwidth(facadeG) * 1.2 + 0.004;
        facadePane = smoothstep(0.14 - facadeW.x, 0.14 + facadeW.x, facadeF.x) * (1.0 - smoothstep(0.86 - facadeW.x, 0.86 + facadeW.x, facadeF.x))
          * smoothstep(0.22 - facadeW.y, 0.22 + facadeW.y, facadeF.y) * (1.0 - smoothstep(0.80 - facadeW.y, 0.80 + facadeW.y, facadeF.y));
        facadeOn = step(${f(1 - lit)}, facadeRnd);
        facadeHue = facadeRnd > 0.955 ? vec3(1.0, 0.16, 0.55) : facadeRnd > 0.86 ? vec3(0.18, 0.9, 0.8) : vec3(1.0, 0.72, 0.42);
        diffuseColor.rgb *= mix(1.0, 0.3, facadePane * (1.0 - facadeOn));
      }`);
    inject(shader, 'fragment', '#include <emissivemap_fragment>', `
      totalEmissiveRadiance += facadeHue * facadePane * facadeOn * ${f(intensity)} * (0.7 + 0.3 * fract(facadeHue.r * 7.0 + vWPos.y * 0.31));`);
  });
}

// Fachada con textura: `texture` es una retícula de ventanas de noche (unas
// encendidas, otras apagadas) que se repite en coordenadas del mundo sobre las
// caras verticales y hace además de mapa de luz propia: las ventanas claras
// brillan por encima del umbral del resplandor. Una baldosa cubre tileX × tileY m.
export function windowTex(material, texture, { tileX = 14, tileY = 18, intensity = 2.4, from = -1e4 } = {}) {
  if (!texture) return material;
  const f = (v) => Number(v).toFixed(3);
  return patch(material, `windowTex:${f(tileX)}:${f(tileY)}:${f(intensity)}:${f(from)}`, (shader) => {
    shader.uniforms.winMap = { value: texture };
    worldVaryings(shader);
    declare(shader, 'fragment', 'uniform sampler2D winMap;\nvec3 winGlow = vec3(0.0);');
    inject(shader, 'fragment', '#include <map_fragment>', `
      vec3 winN = abs(vWNormal);
      if (winN.y < 0.5 && vWPos.y > ${f(from)}) {
        float winAlong = winN.x > winN.z ? vWPos.z : vWPos.x;
        vec3 winTexel = texture2D(winMap, vec2(winAlong / ${f(tileX)}, vWPos.y / ${f(tileY)})).rgb;
        float winLit = smoothstep(0.34, 0.7, max(winTexel.r, max(winTexel.g, winTexel.b)));
        diffuseColor.rgb = winTexel * 1.5 + vec3(0.012);
        winGlow = winTexel * winLit;
      }`);
    inject(shader, 'fragment', '#include <emissivemap_fragment>', `
      totalEmissiveRadiance += winGlow * ${f(intensity)};`);
  });
}

// Anuncio holográfico sobre un material básico con mapa de fondo negro: lo
// oscuro es transparente, lo claro brilla, y la imagen tiembla y se barre como
// un proyector viejo. Comparte el reloj de los neones (NEON.time).
export function hologram(material) {
  return patch(material, 'hologram', (shader) => {
    shader.uniforms.uNeonTime = NEON.time;
    declare(shader, 'fragment', 'uniform float uNeonTime;');
    inject(shader, 'fragment', '#include <map_fragment>', `
      float holoLum = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
      float holoBlink = 0.84 + 0.16 * step(0.14, fract(sin(floor(uNeonTime * 9.0) * 12.9898) * 43758.5453));
      float holoScan = 0.88 + 0.12 * sin(gl_FragCoord.y * 1.7 + uNeonTime * 7.0);
      diffuseColor.rgb *= holoBlink * holoScan;
      diffuseColor.a *= clamp(holoLum * 0.9, 0.0, 1.0);`);
  });
}

// Follaje que se deshace en puntos al acercarse a la cámara: la vista en tercera
// persona puede quedar dentro de una copa, y sin esto la taparía por completo.
export function nearFade(material, from = 2.2, to = 4.4) {
  return patch(material, `nearFade:${from}:${to}`, (shader) => {
    inject(shader, 'fragment', '#include <clipping_planes_fragment>', `
      float fadeDistance = length(vViewPosition);
      if (fadeDistance < ${to.toFixed(2)}) {
        float fadeNoise = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        if (fadeNoise > smoothstep(${from.toFixed(2)}, ${to.toFixed(2)}, fadeDistance)) discard;
      }`);
  });
}

// Luz propia solo donde la textura es de neón (cian, magenta, rojo vivo): los
// carteles, las pantallas y los ojos de las máquinas brillan con el resplandor,
// y el óxido, la pintura y el metal de alrededor se quedan como están.
// `flicker`: el tubo parpadea de vez en cuando, como un rótulo viejo.
export function neonGlow(material, intensity = 2, flicker = false) {
  material.emissive = new THREE.Color(0xffffff);
  material.emissiveIntensity = intensity;
  material.userData.glow = intensity; // un clon del material necesita volver a pasar por aquí
  return patch(material, flicker ? 'neonGlow:flicker' : 'neonGlow', (shader) => {
    if (flicker) {
      shader.uniforms.uNeonTime = NEON.time;
      declare(shader, 'fragment', 'uniform float uNeonTime;');
    }
    inject(shader, 'fragment', '#include <emissivemap_fragment>', `
      float neonHi = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
      float neonLo = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
      float neonCool = smoothstep(0.5, 0.8, max(diffuseColor.g, diffuseColor.b)) * smoothstep(0.25, 0.55, neonHi - neonLo);
      float neonRed = smoothstep(0.6, 0.9, diffuseColor.r) * (1.0 - smoothstep(0.03, 0.1, diffuseColor.g));
      totalEmissiveRadiance *= diffuseColor.rgb * max(neonCool, neonRed);` + (flicker ? `
      totalEmissiveRadiance *= 0.82 + 0.18 * step(0.1, fract(sin(floor(uNeonTime * 11.0) * 12.9898) * 43758.5453));` : ''));
  });
}

// Blindaje de los androides: contraluz del color del propio actor (de noche es
// lo que lo delata: el jugador en cian, los rivales en tonos cálidos), un
// contraluz frío de la luna y lluvia que pule el metal. Todos comparten un
// programa: color y fuerza van en uniformes propios de cada material.
//   look: { rim: { value: THREE.Color }, rimK: { value: 0..2 } }
export function actorSurface(material, look) {
  return patch(material, 'actor', (shader) => {
    shader.uniforms.uRim = look.rim;
    shader.uniforms.uRimK = look.rimK;
    shader.uniforms.uActorWet = WET.amount;
    declare(shader, 'fragment', 'uniform vec3 uRim;\nuniform float uRimK;\nuniform float uActorWet;');
    inject(shader, 'fragment', '#include <roughnessmap_fragment>', `
      roughnessFactor = mix(roughnessFactor, 0.16, uActorWet * 0.72);`);
    inject(shader, 'fragment', '#include <emissivemap_fragment>', `
      float actorEdge = 1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0);
      float actorRim = actorEdge * actorEdge * actorEdge;
      totalEmissiveRadiance += uRim * (actorRim * uRimK) + vec3(0.30, 0.48, 0.85) * (actorRim * 0.2);`);
  });
}

// Contraluz frío en el contorno: separa la silueta de un fondo oscuro sin
// llegar al umbral del resplandor. Para androides y máquinas.
export function rimLight(material, strength = 0.5, color = [0.35, 0.55, 0.95]) {
  const [r, g, b] = color.map((v) => v.toFixed(3));
  return patch(material, `rim:${strength.toFixed(2)}:${r}${g}${b}`, (shader) => {
    inject(shader, 'fragment', '#include <emissivemap_fragment>', `
      float rimEdge = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
      totalEmissiveRadiance += vec3(${r}, ${g}, ${b}) * rimEdge * ${strength.toFixed(3)};`);
  });
}
