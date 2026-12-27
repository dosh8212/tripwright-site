// Procedural surface maps, made once in the browser from tileable noise so they cost no download:
// a normal map (fine relief), a roughness map (glossy and dull patches) and an ambient-occlusion map
// (dark in the cracks). They are given to the scanned models that ship without their own.
import * as THREE from '../vendor/three.module.min.js';

const N = 256;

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
    const r = 0.62 + (fbm(x, y, 31, 3, 4) - 0.5) * 0.7 + (h[y * N + x] - 0.5) * 0.25;
    rgh[i] = 0; rgh[i + 1] = Math.max(0, Math.min(1, r)) * 255; rgh[i + 2] = 0; rgh[i + 3] = 255;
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
  if (!m.aoMap) { m.aoMap = rep(maps.ao); m.aoMapIntensity = opts.ao ?? 0.9; }
  m.envMapIntensity = opts.env ?? 1;
  if (opts.sss) {
    const col = new THREE.Color(opts.sss);
    m.onBeforeCompile = (shader) => {
      shader.uniforms.sssColor = { value: col };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 sssColor;')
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
          #endif`);
    };
    m.customProgramCacheKey = () => 'sss' + col.getHexString();
  }
  m.needsUpdate = true;
}
