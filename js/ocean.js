// The sea. Rolling Gerstner swell, fine ripples, sky reflections with Fresnel, sun glitter, light
// through the wave crests, and clear water: it reads what lies beneath (the seabed and island slopes,
// drawn first into a texture) and tints it by depth, so shallows glow turquoise over sand and deep
// water turns blue. Foam gathers where the water is thinnest along each shore.
import * as THREE from '../vendor/three.module.min.js';
import { NOISE } from './glsl.js';
import { AERIAL_GLSL } from './atmosphere.js';

// [direction x, direction z, wavelength, steepness]: long swell down to short chop
const WAVES = [[1, 0.35, 95, 0.09], [0.6, 1, 57, 0.08], [-0.4, 1, 33, 0.07], [1, -0.7, 19, 0.06], [-1, -0.3, 11, 0.05], [0.2, -1, 7, 0.04]];
const GLSL_WAVES = WAVES.map(([x, z, l, q]) => {
  const len = Math.hypot(x, z);
  return `w(p, vec2(${(x / len).toFixed(4)}, ${(z / len).toFixed(4)}), ${l.toFixed(1)}, ${q.toFixed(3)}, D, N, H);`;
}).join('\n        ');

/* Sheltered water: within CALM_R of each island the swell drops to CALM_MIN of its open-sea height, as
   in a lagoon or harbour, so docks, boats and beaches sit above the waves instead of under them. */
export const CALM_R = 58, CALM_MIN = 0.3;
const WAVE_FN = /* glsl */ `
uniform float time;
uniform vec2 calmAt[7];
float gAmp; // how much of the open-sea swell reaches this spot (set by calm())
void calm(vec2 p){
  gAmp = 1.;
  for (int i = 0; i < 7; i++) gAmp = min(gAmp, mix(${CALM_MIN.toFixed(2)}, 1., smoothstep(${(CALM_R * 0.9).toFixed(1)}, ${(CALM_R * 2.2).toFixed(1)}, distance(p, calmAt[i]))));
}
// Adds one Gerstner wave: horizontal displacement D, normal terms N, height H.
void w(vec2 p, vec2 dir, float L, float q, inout vec3 D, inout vec3 N, inout float H){
  q *= gAmp;
  float k = 6.28318 / L, c = sqrt(9.8 / k), a = q / k;
  float f = k * (dot(dir, p) - c * time * .9);
  float cf = cos(f), sf = sin(f);
  D += vec3(dir.x * a * cf, a * sf, dir.y * a * cf);
  N += vec3(dir.x * k * a * cf, q * sf, dir.y * k * a * cf);
  H += a * sf;
}
`;

/** A disc of rings, very fine near the centre and coarse at the horizon; it follows the camera. */
function radialGrid(radius, rings, segs) {
  const pos = [], idx = [];
  pos.push(0, 0, 0);
  for (let r = 1; r <= rings; r++) {
    const rr = radius * (Math.exp((r / rings) * 6) - 1) / (Math.exp(6) - 1);
    for (let s = 0; s < segs; s++) { const a = (s / segs) * Math.PI * 2; pos.push(Math.cos(a) * rr, 0, Math.sin(a) * rr); }
  }
  for (let s = 0; s < segs; s++) idx.push(0, 1 + ((s + 1) % segs), 1 + s);
  for (let r = 1; r < rings; r++) {
    const a0 = 1 + (r - 1) * segs, a1 = 1 + r * segs;
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      idx.push(a0 + s, a0 + s1, a1 + s, a0 + s1, a1 + s1, a1 + s);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** The sea's height at a world point and time, the same swell the shader draws (for things that float). */
export function waveHeight(x, z, t, calmAt) {
  let amp = 1;
  calmAt.forEach((c) => { const d = Math.hypot(x - c.x, z - c.y); amp = Math.min(amp, THREE.MathUtils.lerp(CALM_MIN, 1, THREE.MathUtils.smoothstep(d, CALM_R * 0.9, CALM_R * 2.2))); });
  let h = 0;
  WAVES.slice(0, 4).forEach(([dx, dz, L, q]) => {
    const len = Math.hypot(dx, dz), k = 6.28318 / L, c = Math.sqrt(9.8 / k);
    h += (q * amp / k) * Math.sin(k * ((dx / len) * x + (dz / len) * z - c * t * 0.9));
  });
  return h;
}

/** Creates the ocean. Call setScene(colorTex, depthTex, w, h) each frame before drawing it. */
export function makeOcean(mobile, ripple) {
  const uniforms = {
    ...(ripple ? ripple.uniforms : { tRipple: { value: null }, rippleCenter: { value: new THREE.Vector2(1e6, 1e6) }, rippleSize: { value: 140 } }),
    time: { value: 0 }, night: { value: 0 }, rmOn: { value: 1 },
    top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, sunCol: { value: new THREE.Color() }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, moonDir: { value: new THREE.Vector3(0, 1, 0) }, moonCol: { value: new THREE.Color(0xcfdcff) },
    fogCol: { value: new THREE.Color() }, fogNear: { value: 260 }, fogFar: { value: 1500 },
    tScene: { value: null }, tDepth: { value: null }, tRefl: { value: null }, reflVP: { value: new THREE.Matrix4() }, reflOn: { value: 0 }, res: { value: new THREE.Vector2(1, 1) },
    camNear: { value: 1 }, camFar: { value: 6000 },
    calmAt: { value: Array.from({ length: 7 }, () => new THREE.Vector2(1e5, 1e5)) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms, side: THREE.DoubleSide, defines: { RAYMARCH: 1 },
    vertexShader: /* glsl */ `${WAVE_FN}
      varying vec3 vWorld; varying vec2 vBase; varying float vDist, vHeight;
      void main(){
        vec3 wp = (modelMatrix * vec4(position, 1.)).xyz;
        vec2 p = wp.xz;
        vec3 D = vec3(0.), N = vec3(0.); float H = 0.;
        calm(p);
        ${GLSL_WAVES.split('\n').slice(0, 4).join('\n')}
        vBase = p;
        wp += D;
        vWorld = wp; vHeight = H;
        vec4 mv = viewMatrix * vec4(wp, 1.);
        vDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `${WAVE_FN}${NOISE}${AERIAL_GLSL}
      uniform float night, fogNear, fogFar, camNear, camFar;
      uniform vec3 top, hor, sunCol, sunDir, fogCol, moonDir, moonCol;
      uniform sampler2D tScene, tDepth, tRefl, tRipple; uniform mat4 reflVP; uniform float reflOn; uniform vec2 res; uniform vec2 rippleCenter; uniform float rippleSize; uniform mat4 projectionMatrix; uniform float rmOn;
      varying vec3 vWorld; varying vec2 vBase; varying float vDist, vHeight;

      vec3 skyAt(vec3 d){
        vec3 c = mix(hor, top, pow(max(d.y, 0.), .45));
        float s = max(dot(d, sunDir), 0.);
        float m = max(dot(d, moonDir), 0.);
        return c + sunCol * pow(s, 24.) * .35 * (1. - night * .6) + moonCol * (pow(m, 600.) * 3. + pow(m, 30.) * .1) * night;
      }
      float lin(float d){ float z = d * 2. - 1.; return 2. * camNear * camFar / (camFar + camNear - z * (camFar - camNear)); }

      // The current: a steady drift, deflected and swirled round each island, slowest right at the shore
      vec2 flowAt(vec2 p){
        vec2 f = vec2(.9, .35);
        for (int i = 0; i < 7; i++) {
          vec2 d = p - calmAt[i]; float r = max(length(d), 1.);
          vec2 outv = d / r, swirl = vec2(-outv.y, outv.x);
          f += outv * exp(-r / 55.) * .9 + swirl * exp(-r / 80.) * 1.1;
          f *= mix(.45, 1., smoothstep(22., 75., r));
        }
        return f;
      }
      // Slope of two layers of noise, the fine ripples of the surface
      vec2 ripples(vec2 w){
        vec2 q1 = w * .32 + time * vec2(.04, .02), q2 = w * .85 - time * vec2(.03, -.04);
        float e = .2, a0 = fbm3(q1), b0 = fbm3(q2);
        return vec2(fbm3(q1 + vec2(e, 0.)) - a0, fbm3(q1 + vec2(0., e)) - a0) * 1.4 + vec2(fbm3(q2 + vec2(e, 0.)) - b0, fbm3(q2 + vec2(0., e)) - b0);
      }

      void main(){
        // Swell normal, computed per pixel so short waves stay crisp
        vec3 D = vec3(0.), N = vec3(0.); float H = 0.;
        vec2 p = vBase;
        calm(p);
        ${GLSL_WAVES}
        vec3 n = normalize(vec3(-N.x, 1. - N.y, -N.z));
        // Fine ripples carried along by the current. A flow map (the current's direction at every point: a steady
        // drift that bends round each island, with eddies in its lee) slides two copies of the ripple pattern along,
        // fading one into the other so the ripples travel without ever stretching.
        float fade = 1. - smoothstep(40., 420., vDist);
        vec2 fl = flowAt(vWorld.xz);
        float ph = time * .09, p0 = fract(ph), p1 = fract(ph + .5);
        vec2 g = mix(ripples(vWorld.xz - fl * p0 * 14.), ripples(vWorld.xz - fl * p1 * 14.), abs(1. - 2. * p0));
        n = normalize(n + vec3(-g.x, 0., -g.y) * .8 * fade);

        // The simulated surface: rings from fish splashes, the gull's wake and boats, added as extra slope
        vec2 ru = (vWorld.xz - rippleCenter) / rippleSize + .5;
        if (ru.x > .02 && ru.x < .98 && ru.y > .02 && ru.y < .98) {
          float te = 1. / 128.;
          float hl = texture2D(tRipple, ru - vec2(te, 0.)).x, hr = texture2D(tRipple, ru + vec2(te, 0.)).x;
          float hd = texture2D(tRipple, ru - vec2(0., te)).x, hu = texture2D(tRipple, ru + vec2(0., te)).x;
          vec2 e = abs(ru - .5) * 2.;
          n = normalize(n + vec3(hl - hr, 0., hd - hu) * 14. * (1. - smoothstep(.7, .98, max(e.x, e.y))) * (1. - smoothstep(60., 260., vDist)));
        }
        vec3 V = normalize(cameraPosition - vWorld);
        float ndv = max(dot(n, V), 0.);
        float F = .02 + .98 * pow(1. - ndv, 5.);
        vec3 R = reflect(-V, n); R.y = abs(R.y);
        vec3 refl = skyAt(R);
        // Planar reflection: islands, plants, clouds and sky, drawn mirrored in a second pass and ruffled by the ripples
        if (reflOn > .5) {
          vec4 rc = reflVP * vec4(vWorld.x, 0., vWorld.z, 1.);
          vec2 ruvR = rc.xy / rc.w * .5 + .5 + n.xz * (.022 + .05 * (1. - fade * .6));
          float inside = step(.002, ruvR.x) * step(ruvR.x, .998) * step(.002, ruvR.y) * step(ruvR.y, .998) * step(0., rc.w);
          vec3 pr = texture2D(tRefl, clamp(ruvR, .002, .998)).rgb;
          refl = mix(refl, pr, inside * (1. - smoothstep(600., 1800., vDist)));
        }

        // What lies beneath: refracted seabed, absorbed by depth
        vec2 uv = gl_FragCoord.xy / res;
        vec2 ruv = clamp(uv + n.xz * .035 * fade, .001, .999);
        float sd = lin(texture2D(tDepth, ruv).x);
        if (sd < vDist) { ruv = uv; sd = lin(texture2D(tDepth, uv).x); }
        // Ray-march the refracted ray down through the water against the depth of the seabed (screen space):
        // a few coarse steps to find where it goes under the bed, then bisection to land on it, so
        // the bed bends and wobbles with the waves the way it does through real water.
        #if RAYMARCH
        if (fade > .02 && rmOn > .5) {
          vec3 rd = refract(-V, n, .75);
          vec3 ro = vWorld;
          float span = min(sd - vDist, 14.) / max(-rd.y, .2) + 1.;   // march no further than the bed in view
          float t0 = 0., t1 = span, hit = -1.;
          for (int i = 0; i < ${mobile ? 4 : 6}; i++) {
            float tt = span * (float(i) + 1.) / ${mobile ? '4.' : '6.'};
            vec4 c = projectionMatrix * viewMatrix * vec4(ro + rd * tt, 1.);
            vec2 puv = c.xy / c.w * .5 + .5;
            if (puv.x < .001 || puv.x > .999 || puv.y < .001 || puv.y > .999) break;
            float rz = c.w, bz = lin(texture2D(tDepth, puv).x);
            if (bz < rz - .02) { t1 = tt; hit = 1.; break; }
            t0 = tt;
          }
          if (hit > 0.) {
            for (int j = 0; j < 3; j++) {
              float tm = (t0 + t1) * .5;
              vec4 c = projectionMatrix * viewMatrix * vec4(ro + rd * tm, 1.);
              vec2 puv = c.xy / c.w * .5 + .5;
              if (lin(texture2D(tDepth, clamp(puv, .001, .999)).x) < c.w - .02) t1 = tm; else t0 = tm;
            }
            vec4 c = projectionMatrix * viewMatrix * vec4(ro + rd * t1, 1.);
            vec2 puv = clamp(c.xy / c.w * .5 + .5, .001, .999);
            float bz = lin(texture2D(tDepth, puv).x);
            if (bz > vDist) { ruv = mix(ruv, puv, fade); sd = mix(sd, bz, fade); }
          }
        }
        #endif
        float thick = max(sd - vDist, 0.);
        float depth = thick * clamp(V.y + .12, .12, 1.);
        vec3 below = texture2D(tScene, ruv).rgb * mix(1., .65, night);
        vec3 absorb = exp(-(depth * .5 + thick * .5) * vec3(.3, .045, .04));
        vec3 deepCol = vec3(.01, .15, .2) * (1. - night * .45);
        vec3 scatter = mix(vec3(.06, .56, .52), deepCol, 1. - exp(-depth * .075 - thick * .025)) * (1. - night * .62);
        vec3 refr = below * absorb + scatter * (1. - absorb);
        vec3 col = mix(refr, refl, F);

        // Light shining through the crests
        float sss = pow(max(dot(V, -normalize(sunDir + vec3(0., .4, 0.))), 0.), 3.) * clamp(vHeight * .5 + .5, 0., 1.);
        col += vec3(.05, .32, .3) * sss * .55 * (1. - night) * step(0., sunDir.y);
        // Sun glitter
        vec3 Hv = normalize(sunDir + V); float nh = max(dot(n, Hv), 0.);
        col += sunCol * (pow(nh, 700.) * 2.4 + pow(nh, 90.) * .3) * step(-.02, sunDir.y) * (1. - night);
        // Moon glitter: at night the water shows only the moon, no stars
        vec3 Hm = normalize(moonDir + V); float nm = max(dot(n, Hm), 0.);
        col += moonCol * (pow(nm, 500.) * 1.4 + pow(nm, 70.) * .2) * night * step(0., moonDir.y);
        // Foam: along shores where the water is thin, and on the tallest crests
        float fn = fbm3(vWorld.xz * .55 + time * vec2(.25, .1)) + fbm3(vWorld.xz * 1.6 - time * .2) * .5;
        float shore = 1. - smoothstep(0., 1.1, depth);
        float foam = smoothstep(.62, .98, fn * .8 + shore * .7) * shore * .8;
        foam += smoothstep(.68, .85, fbm3(vWorld.xz * 2.2 + time * .4)) * smoothstep(1., 1.7, vHeight) * .45 * fade;
        col = mix(col, vec3(.92, .96, .97) * (.25 + .75 * (1. - night)) * (.6 + .4 * max(sunDir.y + .3, 0.)), clamp(foam, 0., 1.) * .9);

        float af = aerial(vDist, fogNear, fogFar, .6);
        col = mix(col * mix(vec3(1.), vec3(.86, .94, 1.06), af), fogCol, af);
        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(radialGrid(3200, mobile ? 150 : 200, mobile ? 128 : 192), mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}
