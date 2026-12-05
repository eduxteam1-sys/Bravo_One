// Atmósfera nocturna: niebla con altura y resplandor hacia la ciudad, bóveda
// del cielo (nubes bajas iluminadas desde abajo, luna, relámpagos) y un entorno
// de neones generado al cargar para los reflejos del suelo mojado.
import * as THREE from 'three';
import { MOOD, PALETTE } from './mood.js';

const CITY = `vec2(${MOOD.cityDir[0].toFixed(3)}, ${MOOD.cityDir[1].toFixed(3)})`;
// Tinte de la niebla (y del horizonte) mirando hacia la ciudad.
const CITY_TINT = 'vec3(1.5, 0.2, 1.1)';

export const FOG_CHUNKS = {
  fog_pars_vertex: `#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vFogWorld;
#endif`,
  // De vista a mundo sin otra matriz: la rotación de la cámara es ortonormal.
  fog_vertex: `#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vFogWorld = cameraPosition + transpose( mat3( viewMatrix ) ) * mvPosition.xyz;
#endif`,
  fog_pars_fragment: `#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vFogWorld;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif`,
  // Capa pegada al suelo: densa por debajo de unos 15 m y fina por encima de 60,
  // así las torres asoman sobre la bruma. A 1,6 veces la distancia de niebla
  // todo queda cubierto (lo usa el descarte por distancia de js/cull.js).
  fog_fragment: `#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
		float fogCover = fogFactor;
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		float fogCover = smoothstep( fogFar, fogFar * 1.6, vFogDepth );
	#endif
	float fogHigh = clamp( ( vFogWorld.y - 2.0 ) / 58.0, 0.0, 1.0 );
	float fogLow = fogFactor * mix( 1.22, 0.5, fogHigh ) + ( 1.0 - fogHigh ) * 0.05 * smoothstep( 6.0, 40.0, vFogDepth );
	fogFactor = clamp( max( fogLow, fogCover ), 0.0, 1.0 );
	vec3 fogView = normalize( vFogWorld - cameraPosition );
	float fogCity = pow( max( dot( normalize( fogView.xz + 1e-5 ), ${CITY} ), 0.0 ), 3.0 ) * ( 1.0 - abs( fogView.y ) );
	vec3 fogTint = fogColor * ( 1.0 + fogCity * ${CITY_TINT} );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogTint, fogFactor );
#endif`,
};

// Sustituye los fragmentos de niebla de Three para todos los materiales
// estándar. Debe llamarse antes de que se compile el primer material.
export function installHeightFog(chunks = THREE.ShaderChunk) {
  for (const [name, code] of Object.entries(FOG_CHUNKS)) {
    if (typeof chunks[name] !== 'string') throw new Error(`Three no tiene el fragmento ${name}`);
    chunks[name] = code;
  }
  return chunks;
}

const SKY_VERTEX = 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
// Colores en espacio lineal: pasan por el mismo mapeo de tonos que el resto.
// Todo queda por debajo del umbral del resplandor salvo el relámpago.
const SKY_FRAGMENT = `
  varying vec3 vDir;
  uniform vec3 moon; uniform vec3 fogColor; uniform vec3 skyTop; uniform vec3 skyMid;
  uniform vec3 glowA; uniform vec3 glowB; uniform vec3 cloudColor;
  uniform vec2 flashDir; uniform float storm; uniform float time; uniform float flash;
  float skyHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float skyNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), f.x),
      mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    vec2 az = normalize(d.xz + 1e-5);
    // Dos lóbulos de luz de ciudad en el horizonte: magenta hacia la Aguja, verde azulado enfrente.
    float lobeA = pow(max(dot(az, ${CITY}), 0.0), 3.0);
    float lobeB = pow(max(dot(az, normalize(vec2(-0.8, 0.6))), 0.0), 4.0);
    // El horizonte es exactamente el color de la niebla lejana: no hay línea de corte.
    vec3 horizon = fogColor * (1.0 + lobeA * (1.0 - abs(h)) * ${CITY_TINT});
    vec3 c = mix(horizon, skyMid, smoothstep(0.0, 0.24, h));
    c = mix(c, skyTop, smoothstep(0.15, 0.85, h));
    float band = smoothstep(0.0, 0.06, h) * (1.0 - smoothstep(0.06, 0.36, h));
    c += band * (glowA * lobeA + glowB * lobeB);
    // Techo de nubes bajas, iluminado desde abajo por la ciudad; el reloj se pausa con la partida.
    vec2 uv = d.xz / max(0.16, h + 0.30) * 1.8 + vec2(time * 0.010, time * 0.004);
    float cl = skyNoise(uv) * 0.55 + skyNoise(uv * 2.3) * 0.30 + skyNoise(uv * 5.3) * 0.15;
    float deck = smoothstep(0.34, 0.70, cl) * smoothstep(-0.02, 0.16, h);
    vec3 under = cloudColor + glowA * (lobeA * 0.55) + glowB * (lobeB * 0.3);
    c = mix(c, under * (0.55 + 0.85 * cl), deck * 0.9);
    // La luna tras las nubes: disco y halo ancho. La tormenta la tapa.
    float s = max(dot(d, moon), 0.0);
    float open = (1.0 - deck) * (1.0 - storm);
    c += vec3(0.75, 0.86, 1.0) * (pow(s, 900.0) * 0.8 * open + pow(s, 28.0) * 0.10 * (1.0 - storm * 0.8) + pow(s, 4.0) * 0.03);
    // Relámpago de nube a nube: enciende el techo desde dentro, hacia flashDir.
    float fl = flash * (0.3 + 0.7 * pow(max(dot(az, flashDir), 0.0), 2.0)) * smoothstep(-0.05, 0.25, h);
    c += vec3(0.55, 0.65, 1.0) * fl * (0.22 + 1.5 * deck * cl);
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// `fogColor`: el mismo objeto Color de `scene.fog`, para que horizonte y niebla coincidan siempre.
export function makeSky(fogColor) {
  const color = (hex) => ({ value: new THREE.Color(hex) });
  const C = MOOD.clear;
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      moon: { value: new THREE.Vector3(...MOOD.moonDir).normalize() }, fogColor: { value: fogColor },
      skyTop: color(C.skyTop), skyMid: color(C.skyMid), glowA: color(C.glowA), glowB: color(C.glowB), cloudColor: color(C.cloud),
      flashDir: { value: new THREE.Vector2(1, 0) }, storm: { value: 0 }, time: { value: 0 }, flash: { value: 0 },
    },
    vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1200, 32, 16), material);
  mesh.name = 'Cielo nocturno';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

// Entorno para reflejos: una bóveda oscura con un anillo de rótulos de neón
// cerca del horizonte. Son las vetas de color de los charcos y del metal.
// Se genera una vez (unos milisegundos) y sirve para todas las partidas.
export function makeNightEnvironment(renderer) {
  const scene = new THREE.Scene();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 12), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vEnvDir; void main(){ vEnvDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vEnvDir;
      void main() {
        float h = normalize(vEnvDir).y;
        vec3 c = mix(vec3(0.06, 0.085, 0.19), vec3(0.006, 0.009, 0.024), smoothstep(0.0, 0.7, h));
        c = mix(c, vec3(0.012, 0.014, 0.024), smoothstep(0.0, -0.3, h));
        gl_FragColor = vec4(c, 1.0);
      }`,
  }));
  scene.add(dome);
  const colors = [PALETTE.magenta, PALETTE.cyan, PALETTE.amber, PALETTE.violet, PALETTE.cyan, PALETTE.magenta, PALETTE.ice, PALETTE.amber];
  const made = [dome];
  colors.forEach((hex, i) => {
    const angle = i / colors.length * Math.PI * 2 + 0.3;
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(6 + (i % 3) * 4, 2.5 + (i % 2) * 3.5),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(2.6), side: THREE.DoubleSide }));
    panel.position.set(Math.cos(angle) * 40, 4 + (i % 4) * 5, Math.sin(angle) * 40);
    panel.lookAt(0, 4, 0);
    scene.add(panel);
    made.push(panel);
  });
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(scene, 0.03).texture;
  pmrem.dispose();
  for (const mesh of made) { mesh.geometry.dispose(); mesh.material.dispose(); }
  texture.name = 'Entorno nocturno';
  return texture;
}
