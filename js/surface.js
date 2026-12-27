// Procedural surface maps, made once in the browser from tileable noise so they cost no download:
// a normal map (fine relief), a roughness map (glossy and dull patches) and an ambient-occlusion map
// (dark in the cracks). They are given to the scanned models that ship without their own.
import * as THREE from '../vendor/three.module.min.js';

const N = Math.min(window.innerWidth, window.innerHeight) < 700 ? 128 : 192; // small tiles, repeated: plenty of detail, and quick to make on a phone

function hash(x, y, s) { let h = (x * 374761393 + y * 668265263 + s * 1274126177) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }

/** Tileable value noise at `freq` cells across the texture, smoothly interpolated. */
function valueNoise(x, y, freq, seed) {
  const fx = x / N * freq, fy = y / N * freq, ix = Math.floor(fx), iy = Math.floor(fy);
  const tx = fx - ix, ty = fy - iy, u = tx * tx * (3 - 2 * tx), v = ty * ty * (3 - 2 * ty);
  const w = (a, b) => hash(((a % freq) + freq) % freq, ((b % freq) + freq) % freq, seed);
  return (w(ix, iy) * (1 - u) + w(ix + 1, iy) * u) * (1 - v) + (w(ix, iy + 1) * (1 - u) + w(ix + 1, iy + 1) * u) * v;
}
function fbm(x, y, seed, base = 4, oct = 5) {
  let a = 0.5, s = 0, f = base;
  for (let i = 0; i < oct; i++) { s += a * valueNoise(x, y, f, seed + i); f *= 2; a *= 0.5; }
  return s;
}

function height(x, y, seed) {
  // broad lumps, fine grain, and a few sharp creases (ridged noise)
  const ridge = 1 - Math.abs(fbm(x, y, seed + 7, 3, 3) * 2 - 1);
  return fbm(x, y, seed, 4, 5) * 0.65 + ridge * ridge * 0.35;
}

function tex(data, srgb) {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true; return t;
}

let cache = null;
/** { normal, rough, ao } textures, built on first use and shared by every material. */
export function surfaceMaps() {
  if (cache) return cache;
  const h = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) h[y * N + x] = height(x, y, 11);
  const at = (x, y) => h[((y + N) % N) * N + ((x + N) % N)];
  const nrm = new Uint8Array(N * N * 4), rgh = new Uint8Array(N * N * 4), occ = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4;
    const dx = (at(x + 1, y) - at(x - 1, y)) * 2.2, dy = (at(x, y + 1) - at(x, y - 1)) * 2.2;
    const l = Math.hypot(dx, dy, 1);
    nrm[i] = (-dx / l * 0.5 + 0.5) * 255; nrm[i + 1] = (-dy / l * 0.5 + 0.5) * 255; nrm[i + 2] = (1 / l * 0.5 + 0.5) * 255; nrm[i + 3] = 255;
    // roughness lives in the green channel (glTF layout): mostly dull, with some smoother patches
    const r = 0.82 + (fbm(x, y, 31, 3, 4) - 0.5) * 0.3 + (h[y * N + x] - 0.5) * 0.12; // dull everywhere: no smooth patches to glint in low sun
    rgh[i] = 0; rgh[i + 1] = Math.max(0.55, Math.min(1, r)) * 255; rgh[i + 2] = 0; rgh[i + 3] = 255;
    // occlusion in the red channel: low spots in the height field are the darker crevices
    const cav = at(x, y) - (at(x - 3, y) + at(x + 3, y) + at(x, y - 3) + at(x, y + 3)) * 0.25;
    const o = Math.max(0, Math.min(1, 0.92 + cav * 2.4));
    occ[i] = o * 255; occ[i + 1] = o * 255; occ[i + 2] = o * 255; occ[i + 3] = 255;
  }
  cache = { normal: tex(nrm, false), rough: tex(rgh, false), ao: tex(occ, false) };
  return cache;
}

/** Gives a model material the procedural maps it lacks, and a gentle translucent glow where leaves
    and thin shells are lit from behind (subsurface scattering). Keeps any maps the scan already has. */
export function enrichMaterial(m, opts = {}) {
  const maps = surfaceMaps();
  if (!m.isMeshStandardMaterial) return;
  const scale = opts.repeat || 3;
  const rep = (t) => { const c = t.clone(); c.repeat.set(scale, scale); c.needsUpdate = true; return c; };
  if (!m.normalMap) { m.normalMap = rep(maps.normal); m.normalScale.set(opts.normal ?? 0.55, opts.normal ?? 0.55); }
  if (!m.roughnessMap) { m.roughnessMap = rep(maps.rough); m.roughness = Math.min(1, (m.roughness || 1) * (opts.rough ?? 1)); }
  if (!m.metalnessMap) m.metalness = 0;
  if (!m.aoMap && !opts.noAO) { m.aoMap = rep(maps.ao); m.aoMapIntensity = opts.ao ?? 0.9; }
  m.envMapIntensity = opts.env ?? 1;
  if (opts.sss || opts.rim) {
    const col = new THREE.Color(opts.sss ?? 0), rim = opts.rim ?? 0;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.sssColor = { value: col }; shader.uniforms.skyRim = skyRim;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 sssColor, skyRim;')
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          #if NUM_DIR_LIGHTS > 0
          {
            // light passing through the leaf toward the eye: strongest when the sun is behind it
            vec3 Vv = normalize(vViewPosition);
            vec3 Ls = directionalLights[0].direction;
            float back = pow(clamp(-dot(Vv, Ls) * .5 + .5, 0., 1.), 3.);
            float wrap = clamp(dot(normal, Ls) * .5 + .5, 0., 1.);
            reflectedLight.directDiffuse += directionalLights[0].color * diffuseColor.rgb * sssColor * back * (1. - wrap * .5) * .65;
          }
          #endif
          // Fresnel reflection: at grazing angles every surface mirrors the sky (Schlick's approximation, tinted by the sky's actual colour,
          // and stronger where it is smoother), giving leaves, feathers, wood and plaster their soft sheen at the edges
          { float fr = pow(1. - clamp(dot(normal, normalize(vViewPosition)), 0., 1.), 5.);
            reflectedLight.indirectSpecular += ${rim.toFixed(2)} * (.04 + .96 * fr) * skyRim * (1.3 - roughnessFactor * .6); }`);
    };
    m.customProgramCacheKey = () => 'sss' + col.getHexString() + rim;
  }
  m.needsUpdate = true;
}

/* Procedural paint and grain for buildings. Over the scanned texture it lays: planked wood with grain, knots and
   seams; stucco and painted plaster with mottling, hairline cracks and chipped paint; salt stain along the
   foot of every wall; and rain streaks running down from the eaves. The pattern also bumps the surface and
   varies its shine, so the light catches the grain. All of it is computed in the shader from the model's own
   coordinates, so it costs no textures. kind: 'wood' | 'plaster'. bounds: { minY, height } of the model. */
let dummyBump = null;
export function weatherMaterial(m, kind, bounds, unit = 1) {
  if (!m.isMeshStandardMaterial) return;
  if (!dummyBump) { dummyBump = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat); dummyBump.needsUpdate = true; }
  m.bumpMap = dummyBump; m.bumpScale = 0; // switches on the bump code, which the pattern then feeds
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey ? m.customProgramCacheKey() : '';
  const wood = kind === 'wood' ? 1 : 0;
  m.onBeforeCompile = (shader, renderer) => {
    if (prev) prev(shader, renderer);
    shader.uniforms.uBounds = { value: new THREE.Vector3(bounds.minY, Math.max(bounds.height, 0.001), unit) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vOP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvOP = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vOP; uniform vec3 uBounds;
        float wh(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        float wn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(wh(i), wh(i + vec2(1., 0.)), f.x), mix(wh(i + vec2(0., 1.)), wh(i + vec2(1., 1.)), f.x), f.y); }
        float wf(vec2 p){ return wn(p) * .5 + wn(p * 2.1 + 7.) * .3 + wn(p * 4.3 + 3.) * .2; }
        // the weathering pattern: returns albedo gain (x), roughness gain (y) and bump height (z)
        vec3 weather(vec3 op, float wood){
          float hn = clamp((op.y - uBounds.x) / uBounds.y, 0., 1.), u = uBounds.z;
          vec3 q = op * u;
          float gain = 1., rough = 1., bump = 0.;
          if (wood > .5) {
            float plank = floor(q.y * 2.5), seam = smoothstep(.05, 0., abs(fract(q.y * 2.5) - .5) - .45);
            float tone = .8 + .35 * wh(vec2(plank, 3.));
            float along = q.x + q.z * .8 + wh(vec2(plank, 9.)) * 20.;
            float grain = wf(vec2(along * 1.5, q.y * 38. + plank * 7.));
            float knot = smoothstep(.11, .02, length(vec2(fract(along * .22 + wh(vec2(plank, 5.))) - .5, fract(q.y * 2.5) - .5) * vec2(6., 1.))) * step(.8, wh(vec2(plank, 2.)));
            gain = tone * (.78 + grain * .5) * (1. - seam * .5) * (1. - knot * .45);
            rough = .85 + grain * .3; bump = grain * .5 - seam * .8 - knot * .4;
          } else {
            float mott = wf(q.xz * 3.3 + q.y * 2.1) , grit = wn((q.xz + q.y) * 55.);
            float crack = smoothstep(.012, 0., abs(wn(q.xy * 6. + q.z * 3.) - .5) - .492) * smoothstep(.2, .7, wf(q.xy * 1.7));
            float chip = smoothstep(.62, .8, wf(q.xy * 7.5 + 9.));
            gain = (.86 + mott * .3) * (.95 + grit * .1) * (1. - crack * .5) * (1. - chip * .1);
            rough = .85 + grit * .12 + chip * .1; bump = mott * .25 - crack * .7 - chip * .4;
          }
          // salt stain and damp rising from the foot of the wall, then rain streaks from above
          float foot = smoothstep(.28, 0., hn);
          float streak = smoothstep(.45, .85, wn(vec2((q.x + q.z) * 11., q.y * 1.4))) * smoothstep(.1, .9, hn);
          gain *= (1. - foot * (.18 + .25 * wn(q.xz * 9.))) * (1. - streak * .16);
          rough = mix(rough, 1., foot * .5);
          return vec3(gain, rough, bump);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 wthr = weather(vOP, ${wood.toFixed(1)});
        diffuseColor.rgb *= wthr.x;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor * wthr.y, .15, 1.);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          float hh = wthr.z * .12;
          normal = perturbNormalArb(-vViewPosition, normal, vec2(dFdx(hh), dFdy(hh)) * 22. * clamp(1. - fwidth(hh) * 60., 0., 1.), faceDirection);
        }`);
  };
  m.customProgramCacheKey = () => prevKey + 'weather' + kind + bounds.minY.toFixed(2) + bounds.height.toFixed(2) + unit;
  m.needsUpdate = true;
}

/** Shared wind: time (set once per frame) and overall strength. Everything wind-driven reads these. */
export const wind = { time: { value: 0 }, strength: { value: 0.42 } }; // a light breeze: plants move gently

/** Makes a plant material move in the wind. The whole plant leans downwind in gusts, more toward its top (a
    bend that grows with height squared), each instance on its own phase so a grove ripples instead of
    nodding together, and leaves also flutter quickly. geometry gives the plant's height range. */
/** The sky's colour for Fresnel reflections on land and plants; the world updates it as the light changes. */
export const skyRim = { value: new THREE.Color(0.55, 0.65, 0.8) };

/** Alpha-cut foliage: sharpens the leaf mask by how fast it changes across a pixel, so the cut-out edge stays crisp and keeps its
    full coverage as the leaves shrink into the distance (plain alpha-test makes distant leaves thin out and shimmer). */
export function alphaCut(m) {
  if (m.userData.alphaCut) return;
  m.userData.alphaCut = true;
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey ? m.customProgramCacheKey() : '';
  m.onBeforeCompile = (shader, renderer) => {
    if (prev) prev(shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>',
      `diffuseColor.a = clamp((diffuseColor.a - .5) / max(fwidth(diffuseColor.a), 1e-3) + .5, 0., 1.);\n#include <alphatest_fragment>`);
  };
  m.customProgramCacheKey = () => prevKey + 'acut';
  m.needsUpdate = true;
}

export function windPatch(m, geometry, opts = {}) {
  if (m.userData.windPatched) return; // shared materials are patched once
  m.userData.windPatched = true;
  geometry.computeBoundingBox();
  const minY = geometry.boundingBox.min.y, height = Math.max(geometry.boundingBox.max.y - minY, 0.001);
  const sway = opts.sway ?? 0.045, flutter = opts.flutter ?? 0;
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey ? m.customProgramCacheKey() : '';
  m.onBeforeCompile = (shader, renderer) => {
    if (prev) prev(shader, renderer);
    shader.uniforms.uWTime = wind.time; shader.uniforms.uWStrength = wind.strength;
    shader.uniforms.uWB = { value: new THREE.Vector4(minY, height, sway, flutter) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWTime, uWStrength; uniform vec4 uWB;\nvarying vec3 vWTilt;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float hh = clamp((position.y - uWB.x) / uWB.y, 0., 1.);
          vec2 ph = vec2(0.);
          #ifdef USE_INSTANCING
            ph = instanceMatrix[3].xz;
          #endif
          float gust = .55 + .45 * sin(uWTime * .37 + ph.x * .011 + ph.y * .008);
          float sw = sin(uWTime * 1.25 + ph.x * .21 + ph.y * .17 + position.x * .3) * .5 + .5;
          transformed += vec3(.86, 0., .5) * (sw * .55 + gust * .45) * uWB.z * hh * hh * uWB.y * uWStrength;
          transformed += objectNormal * sin(uWTime * (5.5 + gust * 2.) + position.x * 4. + position.y * 2.5 + ph.x) * uWB.w * hh * uWB.y * uWStrength;
          // how the leaf is tilting right now: the bend of the sway plus a quicker flutter, handed to the fragment shader
          float fl = sin(uWTime * (4.6 + gust * 2.) + position.x * 3.1 + position.z * 2.3 + ph.x * .7), fl2 = cos(uWTime * (5.3 + gust) + position.y * 2.7 + position.z * 3.7 + ph.y * .5);
          vWTilt = vec3(.86 * (sw - .5) * .5 + fl * .35 * step(.0001, uWB.w), .12 * fl2 * step(.0001, uWB.w), .5 * (sw - .5) * .5 + fl2 * .3 * step(.0001, uWB.w)) * (.25 + hh) * uWStrength;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWTilt;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        // Animated normals: the surface normal swings with the leaf's tilt, so light glints and slides across moving foliage
        normal = normalize(normal + (viewMatrix * vec4(vWTilt, 0.)).xyz * .42);`);
  };
  m.customProgramCacheKey = () => prevKey + 'windN' + minY.toFixed(2) + height.toFixed(2) + sway + flutter;
  m.needsUpdate = true;
}
