// Pase final del posprocesado, después del mapeo de tonos (trabaja en color de
// pantalla, 0..1): gotas en la lente, separación de color en los bordes,
// etalonaje hacia sombras verde azuladas y luces cálidas, viñeta y grano.
// El grano hace además de tramado: sin él la niebla oscura se ve en bandas.
import * as THREE from 'three';

export const FinishShader = {
  name: 'FinishShader',
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uTime: { value: 0 },
    uAberration: { value: 0.0016 },   // 0 en el centro: el punto de mira queda nítido
    uVignette: { value: 0.44 },
    uGrain: { value: 0.042 },
    uSaturation: { value: 1.1 },
    uContrast: { value: 1.06 },
    uShadowTint: { value: new THREE.Vector3(0.0, 0.035, 0.055) },
    uHighTint: { value: new THREE.Vector3(1.04, 0.985, 1.02) },
    uLensRain: { value: 0 },          // 0..1: lluvia sobre la cámara
    uPulse: { value: 0 },             // 0..1: sacudida de color al recibir daño
    uSharpen: { value: 0.18 },
  },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform vec3 uShadowTint;
    uniform vec3 uHighTint;
    uniform float uTime, uAberration, uVignette, uGrain, uSaturation, uContrast, uLensRain, uPulse, uSharpen;
    varying vec2 vUv;
    float finHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    // Gotas que resbalan por la lente: xy = desvío de la imagen, z = brillo de la gota.
    vec3 finDrops(vec2 uv, float t, float scale) {
      vec2 g = uv * vec2(uRes.x / uRes.y, 1.0) * scale;
      float column = floor(g.x);
      g.y += t * (0.10 + 0.18 * finHash(vec2(column, 3.0))) + finHash(vec2(column, 9.0));
      vec2 id = floor(g), f = fract(g) - 0.5;
      float r = finHash(id);
      f += (vec2(finHash(id + 3.1), finHash(id + 7.7)) - 0.5) * 0.5;
      float d = length(f * vec2(1.0, 0.72));
      float m = smoothstep(0.16, 0.05, d) * step(0.74, r);
      // Un reguero fino por encima de cada gota.
      float trail = smoothstep(0.05, 0.0, abs(f.x)) * smoothstep(-0.02, 0.4, f.y) * step(0.74, r) * 0.35;
      return vec3(f * (m + trail * 0.4) * 0.9, m + trail);
    }
    void main() {
      vec2 uv = vUv;
      vec3 drops = vec3(0.0);
      if (uLensRain > 0.01) {
        drops = finDrops(uv, uTime, 9.0) + finDrops(uv + 0.37, uTime * 1.3, 17.0) * 0.6;
        uv -= drops.xy * 0.06 * uLensRain;
      }
      vec2 dir = uv - 0.5;
      float r2 = dot(dir, dir);
      float ab = (uAberration + uPulse * 0.004) * r2 * 4.0;
      vec3 c = vec3(texture2D(tDiffuse, uv + dir * ab).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - dir * ab).b);
      if (uSharpen > 0.001) {
        vec2 px = 1.0 / uRes;
        vec3 blur = (texture2D(tDiffuse, uv + vec2(px.x, 0.0)).rgb + texture2D(tDiffuse, uv - vec2(px.x, 0.0)).rgb
          + texture2D(tDiffuse, uv + vec2(0.0, px.y)).rgb + texture2D(tDiffuse, uv - vec2(0.0, px.y)).rgb) * 0.25;
        c += (c - blur) * uSharpen;
      }
      c += drops.z * uLensRain * 0.045;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSaturation);
      c = (c - 0.5) * uContrast + 0.5;
      c += uShadowTint * (1.0 - smoothstep(0.0, 0.40, l));
      c *= mix(vec3(1.0), uHighTint, smoothstep(0.55, 1.0, l));
      float v = smoothstep(0.38, 1.05, length(dir * vec2(1.0, uRes.y / uRes.x) * 1.75));
      c *= 1.0 - uVignette * v;
      float n = finHash(gl_FragCoord.xy + fract(uTime) * vec2(91.7, 37.1)) - 0.5;
      c += n * uGrain * (1.0 - 0.6 * clamp(l, 0.0, 1.0));
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};
