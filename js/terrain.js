// Natural-looking island terrain and plants, all generated in code.
// terrain() turns a few "land blobs" and "peaks" into a smooth height field that runs from jungle
// down through beach to a sandy seabed, coloured by height and slope, with light caustics under water.
import * as THREE from '../vendor/three.module.min.js';
import { NOISE } from './glsl.js';

/** Shared uniforms so every seabed ripples in step and dims at night. */
export const seabed = { time: { value: 0 }, sun: { value: 1 } };
/* Rock photographed on the Lighthouse Rock image, made into a seamless tile */
let rockTex = null;
function rockTexture() {
  if (!rockTex) {
    rockTex = new THREE.TextureLoader().load('clips/tex-rock.jpg');
    rockTex.wrapS = rockTex.wrapT = THREE.RepeatWrapping; rockTex.colorSpace = THREE.NoColorSpace; rockTex.anisotropy = 8;
  }
  return rockTex;
}

/** Seeded random numbers so each island is built the same way on every visit. */
export function rng(seed) { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

/* ---------- 2D value noise on the CPU, matching the look of the shader noise ---------- */
function hash(x, y, seed) { const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed), c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Fractal noise, roughly 0..1. */
export function fbm(x, y, seed, oct = 4) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { s += a * vnoise(x * f, y * f, seed + i * 13); f *= 2.03; a *= 0.5; }
  return s / (1 - Math.pow(0.5, oct));
}
const sstep = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Builds a height function. opts:
 *   blobs: [{x, z, r}] land areas (the coast is where the mask crosses 0, wobbled by noise)
 *   peaks: [{x, z, r, h}] hills and mountains
 *   ring:  {r, w} makes an atoll: a ring of land around a shallow lagoon
 *   seed, rough (how rugged the hills are)
 */
export function heightFn(opts) {
  const seed = opts.seed || 1, rough = opts.rough ?? 1;
  return (x, z) => {
    const warp = (fbm(x * 0.03, z * 0.03, seed, 3) - 0.5) * 0.55;
    let m = -1;
    (opts.blobs || []).forEach((b) => { m = Math.max(m, 1 - Math.hypot(x - b.x, z - b.z) / b.r); });
    if (opts.ring) { const d = Math.hypot(x, z); m = Math.max(m, 1 - Math.abs(d - opts.ring.r) / opts.ring.w); }
    m += warp;
    // seabed -> reef -> beach shelf
    let h = -8 + 9.4 * sstep(-0.35, 0.14, m) + 0.5 * sstep(0.12, 0.4, m);
    if (opts.ring && Math.hypot(x, z) < opts.ring.r) h = Math.max(h, -2.4 + fbm(x * 0.1, z * 0.1, seed + 5, 2) * 0.8);
    // hills, with ridges and gullies from noise
    const land = sstep(0.05, 0.45, m);
    (opts.peaks || []).forEach((p) => {
      const d = Math.min(1, Math.hypot(x - p.x, z - p.z) / p.r);
      h += p.h * 0.5 * (1 + Math.cos(Math.PI * d)) * land * (0.8 + 0.4 * fbm(x * 0.05, z * 0.05, seed + 9, 3));
    });
    h += (fbm(x * 0.09, z * 0.09, seed + 3, 4) - 0.5) * 3.2 * rough * land;
    h -= Math.abs(fbm(x * 0.045, z * 0.045, seed + 21, 3) - 0.5) * 3 * rough * land * sstep(2, 8, h);
    return h;
  };
}

/* Displacement of the shore: a height field (beach berms, wave-cut ripples and pebbly lumps) that lifts and lowers
   the ground itself along the waterline. The vertex shader moves the vertices by it; the pixel shader tilts the
   lighting by its slope, so the relief catches the sun at every scale. */
const SHORE_GLSL = /* glsl */ `
float shoreBand(float y){ return smoothstep(-1., -.15, y) * (1. - smoothstep(1.3, 3.2, y)); }
float shoreH(vec2 p, float y){
  float berm = fbm3(p * .33) * .7 + fbm3(p * .9 + 11.) * .3;
  float ripple = sin(p.x * 1.7 + p.y * 1.1 + fbm3(p * .25) * 7.) * .5 + .5;
  float pebble = vnoise(p * 3.1) * .5 + vnoise(p * 7.3) * .25;
  return (berm * .26 + ripple * .07 * smoothstep(.9, .2, y) + pebble * .07 - .2) * shoreBand(y);
}
`;

/** Adds fine ground detail (grain, mottling, rock strata, bumpy normals), caustics on the seabed,
    and a darker wet band at the waterline. */
function addSeabedShader(material, rocky) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = seabed.time; shader.uniforms.uSun = seabed.sun;
    shader.uniforms.tRock = { value: rockTexture() }; shader.uniforms.uRocky = { value: rocky ? 1 : 0 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos, vWNrm;\n' + NOISE + SHORE_GLSL)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec3 w0 = (modelMatrix * vec4(transformed, 1.)).xyz;
          transformed.y += shoreH(w0.xz, w0.y);
        }
        vWPos = (modelMatrix * vec4(transformed, 1.)).xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos, vWNrm; uniform float uTime, uSun, uRocky; uniform sampler2D tRock;\n' + NOISE + SHORE_GLSL)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float slopeW = 1. - vWNrm.y;
        float land = smoothstep(.3, 1.2, vWPos.y);
        float rockW = smoothstep(.32, .55, slopeW) * land;
        float mott = fbm3(vWPos.xz * .9), grain = vnoise(vWPos.xz * 9.), fine = vnoise(vWPos.xz * 30.);
        diffuseColor.rgb *= mix(.9 + grain * .14 + fine * .06, .72 + mott * .5, land * (1. - rockW));
        // rock: horizontal strata and cracks
        float strata = .78 + .3 * vnoise(vec2(vWPos.y * 2.6 + mott * 2., (vWPos.x + vWPos.z) * .08));
        diffuseColor.rgb *= mix(1., strata * (.85 + fine * .3), rockW);
        // photographed rock, projected from three sides so cliffs and ledges both get it
        {
          vec3 bw = pow(abs(vWNrm), vec3(4.)); bw /= dot(bw, vec3(1.));
          vec3 rt = texture2D(tRock, vWPos.zy * .09).rgb * bw.x + texture2D(tRock, vWPos.xz * .09).rgb * bw.y + texture2D(tRock, vWPos.xy * .09).rgb * bw.z;
          vec3 rt2 = texture2D(tRock, vWPos.xz * .023 + .37).rgb;
          rt = pow(rt * .65 + rt2 * .35, vec3(2.2)) * 1.25;
          float rw = clamp(max(rockW * 1.4, uRocky * smoothstep(.6, 1.6, vWPos.y)), 0., 1.);
          diffuseColor.rgb = mix(diffuseColor.rgb, rt, rw);
        }
        // wet sand just above the waterline, and darker sand where waves wash
        diffuseColor.rgb *= 1. - .25 * smoothstep(.7, .05, vWPos.y) * smoothstep(-.6, .05, vWPos.y);
        // sand ripples on the lagoon floor, combed by the swell (as in the filmed shallows)
        float sub = smoothstep(.1, -1., vWPos.y) * smoothstep(-18., -4., vWPos.y);
        float ripW = fbm3(vWPos.xz * .07) * 9.;
        float rip = sin(vWPos.x * .5 + vWPos.z * .85 + ripW + fbm3(vWPos.xz * .4) * 1.5);
        diffuseColor.rgb *= mix(1., .84 + smoothstep(-.3, 1., rip) * .26, sub);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          float e = .15, b0 = fbm3(vWPos.xz * 1.6);
          vec2 gr = vec2(fbm3(vWPos.xz * 1.6 + vec2(e, 0.)) - b0, fbm3(vWPos.xz * 1.6 + vec2(0., e)) - b0) / e;
          float amt = mix(.12, .5, smoothstep(.3, 1.2, vWPos.y)) * (1. + smoothstep(.32, .55, 1. - vWNrm.y));
          normal = normalize(normal - (viewMatrix * vec4(gr.x, 0., gr.y, 0.)).xyz * amt * .35);
          // tilt by the slope of the displaced shore
          {
            float ee = .12, h0 = shoreH(vWPos.xz, vWPos.y);
            vec2 gs = vec2(shoreH(vWPos.xz + vec2(ee, 0.), vWPos.y) - h0, shoreH(vWPos.xz + vec2(0., ee), vWPos.y) - h0) / ee;
            normal = normalize(normal - (viewMatrix * vec4(gs.x, 0., gs.y, 0.)).xyz * 1.1);
          }
          float sub2 = smoothstep(.1, -1., vWPos.y) * smoothstep(-18., -4., vWPos.y);
          float rc = cos(vWPos.x * .5 + vWPos.z * .85 + fbm3(vWPos.xz * .07) * 9. + fbm3(vWPos.xz * .4) * 1.5);
          normal = normalize(normal - (viewMatrix * vec4(.5 * rc, 0., .85 * rc, 0.)).xyz * .28 * sub2);
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        {
          // wet sand near the water is glossy; dry sand and grass are dull and grainy; rock is rough and uneven
          float wetS = smoothstep(.9, .05, vWPos.y) * smoothstep(-1.5, 0., vWPos.y);
          float gl = vnoise(vWPos.xz * 6.) * .5 + vnoise(vWPos.xz * 21.) * .5;
          roughnessFactor = clamp(mix(.9 + (gl - .5) * .25, .3 + gl * .2, wetS) + smoothstep(.32, .55, 1. - vWNrm.y) * .06, .2, 1.);
        }`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        {
          // occlusion in hollows: noise valleys, the foot of steep slopes, and under foliage
          float cav = fbm3(vWPos.xz * 2.3) * .6 + vnoise(vWPos.xz * 9.) * .4;
          float aoP = clamp(.62 + cav * .55 + (vWNrm.y - .6) * .35, .35, 1.) ;
          aoP = mix(1., aoP, smoothstep(.2, 1., vWPos.y));
          reflectedLight.indirectDiffuse *= aoP; reflectedLight.indirectSpecular *= aoP;
          reflectedLight.directDiffuse *= mix(1., aoP, .25);
        }
        #if NUM_DIR_LIGHTS > 0
        {
          // light scattering inside thin wet sand along the shore: a soft warm lift in the lit side
          float wetEdge = smoothstep(.9, .15, vWPos.y) * smoothstep(-.4, .2, vWPos.y);
          reflectedLight.directDiffuse += directionalLights[0].color * diffuseColor.rgb * vec3(1., .62, .38) * wetEdge * .18;
        }
        #endif`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float under = smoothstep(0.2, -1.2, vWPos.y) * smoothstep(-14., -3., vWPos.y);
        totalEmissiveRadiance += vec3(.95, 1., .9) * causticRGB(vWPos.xz * .35, uTime) * under * 1.05 * uSun * diffuseColor.rgb;`);
  };
}

/** Hydraulic erosion of a height grid (n x n): thousands of raindrops roll downhill, picking up sediment where
    they run fast and steep and dropping it where they slow, which cuts gullies and ravines into the slopes
    and builds soft fans at their feet. Only land above the shore is touched, and the change is smoothed. */
function erode(H, n, cell, seed, drops) {
  const rand = rng(seed + 500), orig = Float32Array.from(H);
  const at = (x, y) => H[y * n + x];
  for (let d = 0; d < drops; d++) {
    let x = 2 + rand() * (n - 5), y = 2 + rand() * (n - 5), dx = 0, dy = 0, speed = 1, water = 1, sed = 0;
    if (at(Math.floor(x), Math.floor(y)) < 0.9) continue;
    for (let step = 0; step < 34; step++) {
      const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, i = iy * n + ix;
      const h00 = H[i], h10 = H[i + 1], h01 = H[i + n], h11 = H[i + n + 1];
      const gx = ((h10 - h00) * (1 - fy) + (h11 - h01) * fy) / cell, gy = ((h01 - h00) * (1 - fx) + (h11 - h10) * fx) / cell;
      const h = h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy;
      dx = dx * 0.05 - gx * 0.95; dy = dy * 0.05 - gy * 0.95;
      const len = Math.hypot(dx, dy); if (len < 1e-6) break;
      dx /= len; dy /= len;
      x += dx; y += dy;
      if (x < 2 || y < 2 || x >= n - 3 || y >= n - 3) break;
      const jx = Math.floor(x), jy = Math.floor(y), gx2 = x - jx, gy2 = y - jy;
      const nh = H[jy * n + jx] * (1 - gx2) * (1 - gy2) + H[jy * n + jx + 1] * gx2 * (1 - gy2) + H[(jy + 1) * n + jx] * (1 - gx2) * gy2 + H[(jy + 1) * n + jx + 1] * gx2 * gy2;
      if (nh < 0.5) break; // reached the beach
      const dh = nh - h, cap = Math.max(-dh * speed * water * 4, 0.01);
      let amt;
      if (sed > cap || dh > 0) { amt = dh > 0 ? Math.min(dh, sed) : (sed - cap) * 0.3; sed -= amt; }
      else { amt = Math.min((cap - sed) * 0.3, -dh); sed += amt; amt = -amt; }
      // spread the change over the four corners of the cell the drop was in
      H[i] += amt * (1 - fx) * (1 - fy); H[i + 1] += amt * fx * (1 - fy); H[i + n] += amt * (1 - fx) * fy; H[i + n + 1] += amt * fx * fy;
      speed = Math.sqrt(Math.max(speed * speed + dh * -9, 0.01)); water *= 0.985;
    }
  }
  // soften the change (one box-blur of the difference) so no spikes remain, and keep it modest
  const delta = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) delta[k] = H[k] - orig[k];
  for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
    const k = y * n + x, avg = (delta[k] * 4 + delta[k - 1] + delta[k + 1] + delta[k - n] + delta[k + n]) / 8;
    H[k] = orig[k] + Math.max(-1.6, Math.min(1.6, avg)) * (orig[k] > 0.7 ? 1 : 0);
  }
}

/** Builds the terrain mesh for a height function covering a square of half-size `extent`. */
export function terrain(h, extent, opts = {}) {
  const phone = Math.min(window.innerWidth, window.innerHeight) < 700;
  const seg = opts.seg || (phone ? 120 : 160), seed = opts.seed || 1;
  const geo = new THREE.PlaneGeometry(extent * 2, extent * 2, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const p = geo.attributes.position;
  // Heights on the grid, eroded by rain before the shape is finished (PlaneGeometry rows run along z)
  const gn = seg + 1, grid = new Float32Array(gn * gn);
  for (let i = 0; i < p.count; i++) grid[i] = h(p.getX(i), p.getZ(i));
  erode(grid, gn, (extent * 2) / seg, seed, opts.drops ?? (phone ? 9000 : 22000));
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    // Beyond the island the seabed falls away smoothly into deep water before the mesh ends
    const r = Math.hypot(x, z) / extent, hh = grid[i];
    p.setY(i, Math.min(hh, hh * (1 - sstep(0.45, 0.8, r)) - 60 * sstep(0.5, 0.95, r)));
  }
  geo.computeVertexNormals();
  const n = geo.attributes.normal, col = new Float32Array(p.count * 3), c = new THREE.Color(), t = new THREE.Color();
  const pal = {
    seabed: new THREE.Color(0xd8c59a), wet: new THREE.Color(0xc4a878), sand: new THREE.Color(0xeedcb0),
    grass: new THREE.Color(0x6a9a3c), jungle: new THREE.Color(0x2f6a2a), dark: new THREE.Color(0x24502a),
    rock: new THREE.Color(0x857a6c), cliff: new THREE.Color(0x5e564d),
  };
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), slope = 1 - n.getY(i);
    const v1 = fbm(x * 0.12, z * 0.12, seed + 40, 3), v2 = fbm(x * 0.5, z * 0.5, seed + 41, 2);
    if (y < -0.2) c.copy(pal.seabed).lerp(pal.wet, sstep(-0.2, -1.5, y) * 0.3).multiplyScalar(0.85 + v2 * 0.25);
    else if (y < 0.5) c.copy(pal.wet).lerp(pal.sand, sstep(-0.2, 0.5, y));
    else if (opts.rocky && y > 0.9) c.copy(pal.rock).lerp(pal.cliff, v2 * 0.7 + slope).lerp(pal.jungle, sstep(0.55, 0.75, v1) * (1 - slope) * 0.6);
    else if (y < 1.9 + v1 * 1.2) c.copy(pal.sand).multiplyScalar(0.94 + v2 * 0.1);
    else {
      c.copy(pal.grass).lerp(pal.jungle, sstep(0.35, 0.7, v1) * 0.8 + sstep(4, 12, y) * 0.4).lerp(pal.dark, v2 * 0.25);
      const sandEdge = 1 - sstep(1.9, 3.2, y - v1 * 1.2);
      c.lerp(pal.sand, sandEdge * 0.7);
      const rocky = opts.rocky ? Math.max(sstep(0.05, 0.25, slope), 0.75) : sstep(0.38, 0.6, slope + (v1 - 0.5) * 0.2);
      t.copy(pal.rock).lerp(pal.cliff, v2 * 0.6 + sstep(0.6, 0.9, slope) * 0.4);
      c.lerp(t, rocky);
    }
    col.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  addSeabedShader(mat, opts.rocky);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true; mesh.castShadow = true;
  return mesh;
}

/** Finds spots on land for plants: height range and maximum slope, sampled by random tries. */
export function scatter(h, extent, count, rand, test) {
  const out = [];
  for (let i = 0; i < count * 12 && out.length < count; i++) {
    const x = (rand() * 2 - 1) * extent * 0.75, z = (rand() * 2 - 1) * extent * 0.75;
    const y = h(x, z), e = 0.6;
    const slope = Math.hypot(h(x + e, z) - h(x - e, z), h(x, z + e) - h(x, z - e)) / (2 * e);
    if (test(y, slope, x, z)) out.push([x, y, z, slope]);
  }
  return out;
}

/* ---------- Plants ---------- */

/** Paints one palm frond: a central rib with many thin leaflets, on a transparent background. */
function frondTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const x = c.getContext('2d');
  x.lineCap = 'round';
  for (let i = 0; i < 46; i++) {
    const v = 250 - i * 5.3, len = 54 * Math.sin(Math.PI * (0.1 + 0.9 * (i / 46))) + 6;
    const g = 70 + Math.floor(Math.random() * 50);
    x.strokeStyle = `rgb(${30 + g * 0.2},${g + 40},${30 + g * 0.15})`; x.lineWidth = 3.2;
    [-1, 1].forEach((s) => { x.beginPath(); x.moveTo(64, v); x.quadraticCurveTo(64 + s * len * 0.5, v - 6, 64 + s * len, v - 20 - len * 0.2); x.stroke(); });
  }
  x.strokeStyle = '#6c7a3a'; x.lineWidth = 4; x.beginPath(); x.moveTo(64, 256); x.lineTo(64, 6); x.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
let frondMat, trunkMat;
/** Materials shared by every palm on every island. */
function palmMaterials() {
  if (!frondMat) {
    frondMat = new THREE.MeshStandardMaterial({ map: frondTexture(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.75 });
    trunkMat = new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.95 });
  }
  return { frondMat, trunkMat };
}

/** Bakes a list of geometries (each with its own matrix) into one geometry, so a whole grove is one draw call. */
function merge(parts) {
  const geos = parts.map(([g, m]) => { const n = g.index ? g.toNonIndexed() : g.clone(); n.applyMatrix4(m); return n; });
  const total = geos.reduce((s, g) => s + g.attributes.position.count, 0);
  const out = new THREE.BufferGeometry();
  ['position', 'normal', 'uv'].forEach((name) => {
    const size = name === 'uv' ? 2 : 3, arr = new Float32Array(total * size);
    let o = 0;
    geos.forEach((g) => { arr.set(g.attributes[name].array, o); o += g.attributes[name].array.length; });
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  });
  return out;
}

/** One frond: a strip that arches out and droops, folded slightly along its rib. */
function frondGeometry(len, width, droop) {
  const g = new THREE.PlaneGeometry(1, 1, 2, 10), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const a = p.getX(i), t = p.getY(i) + 0.5;
    const w = width * Math.sin(Math.PI * (0.12 + 0.88 * t)) * (1 - t * 0.45);
    const f = t * len;
    p.setXYZ(i, a * w, f * 0.45 - f * f * droop - Math.abs(a) * w * 0.35, f);
  }
  g.computeVertexNormals();
  return g;
}

/** A grove of palms at the given spots, as two meshes (trunks and fronds). */
export function palmGrove(spots, rand) {
  const { frondMat: fm, trunkMat: tm } = palmMaterials();
  const trunks = [], fronds = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(1, 1, 1);
  spots.forEach(([x, y, z]) => {
    const h = 6 + rand() * 4, lean = 0.6 + rand() * 1.6, dir = rand() * Math.PI * 2;
    const lx = Math.cos(dir) * lean, lz = Math.sin(dir) * lean;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(lx * 0.15, h * 0.35, lz * 0.15),
      new THREE.Vector3(lx * 0.55, h * 0.7, lz * 0.55), new THREE.Vector3(lx, h, lz),
    ]);
    const tube = new THREE.TubeGeometry(curve, 10, 0.24, 7, false), tp = tube.attributes.position;
    for (let i = 0; i < tp.count; i++) { // taper toward the top, with ring bumps
      const t = Math.floor(i / 8) / 10, c = curve.getPoint(t), k = (1 - 0.45 * t) * (1 + 0.06 * Math.sin(t * 70));
      tp.setXYZ(i, c.x + (tp.getX(i) - c.x) * k, c.y + (tp.getY(i) - c.y) * k, c.z + (tp.getZ(i) - c.z) * k);
    }
    tube.computeVertexNormals();
    trunks.push([tube, new THREE.Matrix4().makeTranslation(x, y, z)]);
    const nF = 8 + Math.floor(rand() * 4);
    for (let i = 0; i < nF; i++) {
      const g = frondGeometry(3.6 + rand() * 1.6, 1.5 + rand() * 0.5, 0.11 + rand() * 0.06);
      e.set(-0.15 + rand() * 0.5, (i / nF) * Math.PI * 2 + rand() * 0.4, 0, 'YXZ');
      q.setFromEuler(e); m.compose(new THREE.Vector3(x + lx, y + h - 0.2, z + lz), q, s);
      fronds.push([g, m.clone()]);
    }
  });
  const group = new THREE.Group();
  if (!spots.length) return group;
  const tMesh = new THREE.Mesh(merge(trunks), tm), fMesh = new THREE.Mesh(merge(fronds), fm);
  [tMesh, fMesh].forEach((o) => { o.castShadow = true; o.receiveShadow = true; group.add(o); });
  fMesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: fm.map, alphaTest: 0.45 });
  group.userData.fronds = fMesh;
  return group;
}

/** Paints a cluster of leaves on a transparent background: dark inner leaves, sunlit ones on top. */
function leafTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d');
  let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 520; i++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 104, px = 128 + Math.cos(a) * d, py = 128 + Math.sin(a) * d;
    const layer = i / 520, g = 85 + layer * 125 + r() * 30;
    x.fillStyle = `rgb(${Math.round(g * 0.5 + r() * 22)},${Math.round(g)},${Math.round(g * 0.3)})`;
    x.save(); x.translate(px, py); x.rotate(r() * Math.PI * 2);
    const L = 7 + r() * 9, W = L * (0.38 + r() * 0.2);
    x.beginPath(); x.moveTo(-L, 0); x.quadraticCurveTo(0, -W, L, 0); x.quadraticCurveTo(0, W, -L, 0); x.fill();
    x.strokeStyle = 'rgba(20,40,10,.35)'; x.lineWidth = 0.8; x.beginPath(); x.moveTo(-L, 0); x.lineTo(L, 0); x.stroke();
    x.restore();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

/** One tree crown: leafy cards spread over a dome, with normals pointing outward so it lights like foliage. */
function crownGeometry() {
  const parts = [], rand = rng(91), m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 0, 1);
  for (let i = 0; i < 14; i++) {
    const u = rand(), v = rand(), th = u * Math.PI * 2, ph = Math.acos(1 - v * 1.6);
    const dir = new THREE.Vector3(Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th));
    q.setFromUnitVectors(up, dir);
    q.multiply(new THREE.Quaternion().setFromAxisAngle(up, rand() * 6.28));
    const sz = 0.9 + rand() * 0.5;
    m.compose(dir.clone().multiplyScalar(0.5), q, new THREE.Vector3(sz, sz, sz));
    parts.push([new THREE.PlaneGeometry(1.25, 1.25), m.clone()]);
  }
  const g = merge(parts), p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3(p.getX(i), p.getY(i) + 0.25, p.getZ(i)).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

let leafMat, leafDepth;
/** Leafy trees and shrubs for the jungle, as one instanced mesh of tree crowns. */
export function bushes(spots, rand, tint) {
  if (!leafMat) {
    const map = leafTexture();
    leafMat = new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8, emissive: 0x0e1806 });
    leafDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: 0.5 });
  }
  const mesh = new THREE.InstancedMesh(crownGeometry(), leafMat, Math.max(1, spots.length));
  mesh.customDepthMaterial = leafDepth;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color(), base = new THREE.Color(tint || 0xe2f0c4);
  spots.forEach(([x, y, z], i) => {
    const s = 1.1 + rand() * 1.7;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6.28);
    m.compose(new THREE.Vector3(x, y + s * 0.35, z), q, new THREE.Vector3(s, s * (0.75 + rand() * 0.4), s));
    mesh.setMatrixAt(i, m);
    c.copy(base).offsetHSL((rand() - 0.5) * 0.08, (rand() - 0.5) * 0.2, (rand() - 0.5) * 0.18);
    mesh.setColorAt(i, c);
  });
  mesh.count = spots.length;
  mesh.castShadow = true; // leaf cards shading each other would turn the crowns muddy
  return mesh;
}

/** Weathered boulders, instanced. */
let boulderMap = null;
export function boulders(spots, rand) {
  const geo = new THREE.IcosahedronGeometry(1, 4), p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.78 + fbm(x * 1.7 + z * 0.6, y * 1.7 - z, 9, 3) * 0.5 + (hash(Math.round(x * 4), Math.round(y * 4), Math.round(z * 4)) - 0.5) * 0.08;
    p.setXYZ(i, x * k, y * k * 0.72, z * k);
  }
  geo.computeVertexNormals();
  if (!boulderMap) { // the photographed rock, as an ordinary colour texture
    boulderMap = new THREE.TextureLoader().load('clips/tex-rock.jpg');
    boulderMap.wrapS = boulderMap.wrapT = THREE.RepeatWrapping; boulderMap.repeat.set(2, 1); boulderMap.colorSpace = THREE.SRGBColorSpace;
  }
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ map: boulderMap, color: 0xcfc6ba, roughness: 0.95 }), Math.max(1, spots.length));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion();
  spots.forEach(([x, y, z], i) => {
    const s = 0.6 + rand() * 1.6;
    q.setFromEuler(new THREE.Euler(rand(), rand() * 6, rand()));
    m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s, s)); mesh.setMatrixAt(i, m);
  });
  mesh.count = spots.length; mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}
