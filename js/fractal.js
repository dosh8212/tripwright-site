// Fractal plants. Instead of fixed models, palms and bushes are grown by recursion: a bush is a branch that
// forks into smaller branches that fork again, each tip carrying a cluster of leaves; a palm is a curved trunk
// with a crown of fronds, each frond a rachis (spine) bearing pairs of leaflets that shrink toward the tip.
// Every leaf is a flat card whose shape (tapered, notched edge, midrib) comes from an alpha mask, so leaves
// have real outlines and see-through gaps instead of solid slabs. A few variants of each are grown once and
// drawn as instances. Each result is shaped like a scanned model: { parts, size, min } with height 1 at base 0.
import * as THREE from '../vendor/three.module.min.js';
import { enrichMaterial, windPatch, alphaCut } from './surface.js';

function rng(seed) { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

/** Collects triangles from tubes and leaf cards into one geometry. */
class Mesh {
  constructor() { this.pos = []; this.nor = []; this.uv = []; this.col = []; this.idx = []; }
  vert(p, n, u, v, c) { const i = this.pos.length / 3; this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z); this.uv.push(u, v); this.col.push(c.r, c.g, c.b); return i; }
  /** A tube along a path of points with a radius at each point. */
  tube(pts, radii, sides, color, vscale = 1) {
    const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), ref = new THREE.Vector3(), rings = [];
    let acc = 0;
    pts.forEach((p, k) => {
      T.subVectors(pts[Math.min(k + 1, pts.length - 1)], pts[Math.max(k - 1, 0)]).normalize();
      ref.set(Math.abs(T.y) > 0.9 ? 1 : 0, Math.abs(T.y) > 0.9 ? 0 : 1, 0);
      N.crossVectors(T, ref).normalize(); B.crossVectors(T, N);
      if (k) acc += p.distanceTo(pts[k - 1]);
      const ring = [];
      for (let s = 0; s <= sides; s++) {
        const a = (s / sides) * Math.PI * 2, d = N.clone().multiplyScalar(Math.cos(a)).addScaledVector(B, Math.sin(a));
        ring.push(this.vert(p.clone().addScaledVector(d, radii[k]), d, s / sides, acc * vscale, color));
      }
      rings.push(ring);
    });
    for (let k = 0; k < rings.length - 1; k++) for (let s = 0; s < sides; s++) {
      const a = rings[k][s], b = rings[k][s + 1], c = rings[k + 1][s], d = rings[k + 1][s + 1];
      this.idx.push(a, c, b, b, c, d);
    }
  }
  /** A leaf card bending from base p0 through p1 to tip p2, w the half-width direction. */
  card(p0, p1, p2, w, color) {
    const n = new THREE.Vector3().crossVectors(new THREE.Vector3().subVectors(p2, p0), w).normalize();
    const mk = (p, v) => [this.vert(p.clone().addScaledVector(w, -1), n, 0, v, color), this.vert(p.clone().addScaledVector(w, 1), n, 1, v, color)];
    const a = mk(p0, 0), b = mk(p1, 0.5), c = mk(p2, 1);
    this.idx.push(a[0], a[1], b[0], b[0], a[1], b[1], b[0], b[1], c[0], c[0], b[1], c[1]);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('uv1', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx); return g;
  }
}

/* ---- alpha-masked leaf textures, drawn once on a canvas ---- */
function leafCanvas(kind) {
  const strip = kind === 'strip', W = strip ? 64 : 128, H = strip ? 256 : 128;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const x = cv.getContext('2d'), rand = rng(strip ? 5 : 9);
  // outline: width as a function of distance along the leaf, with a notched (serrated or torn) edge
  const prof = (v) => (strip ? Math.pow(Math.sin(Math.PI * Math.pow(v, 0.55)), 0.9) * 0.46 : Math.pow(Math.sin(Math.PI * Math.pow(v, 0.7)), 0.8) * 0.46);
  const notch = []; for (let i = 0; i <= 40; i++) notch.push(rand());
  const edge = (v, side) => {
    const k = v * 40, i = Math.floor(k), f = k - i, nz = notch[i] * (1 - f) + notch[Math.min(i + 1, 40)] * f;
    return prof(v) * (1 - (strip ? 0.22 : 0.12) * (((k * 1.0) % 1 < 0.5 ? 1 : 0.4) * nz + (side ? 0.1 : 0)));
  };
  x.beginPath();
  for (let i = 0; i <= 60; i++) { const v = i / 60; x.lineTo(W * (0.5 - edge(v, 0)), H * (1 - v)); }
  for (let i = 60; i >= 0; i--) { const v = i / 60; x.lineTo(W * (0.5 + edge(v, 1)), H * (1 - v)); }
  x.closePath();
  const g = x.createLinearGradient(0, H, 0, 0);
  g.addColorStop(0, strip ? '#2c4f1e' : '#2a5a22'); g.addColorStop(0.55, strip ? '#4a7a2c' : '#437f2c'); g.addColorStop(0.9, strip ? '#6f9a3a' : '#6b9d3e'); g.addColorStop(1, strip ? '#8ea244' : '#86a645'); // deep green at the base, sun-yellowed at the tips
  x.fillStyle = g; x.fill();
  x.save(); x.clip();
  // veins and midrib, and a little mottling
  x.strokeStyle = 'rgba(190,225,120,.55)'; x.lineWidth = strip ? 2 : 2.4;
  x.beginPath(); x.moveTo(W / 2, H); x.lineTo(W / 2, H * 0.04); x.stroke();
  x.strokeStyle = 'rgba(190,225,120,.28)'; x.lineWidth = 1;
  for (let i = 1; i < (strip ? 10 : 8); i++) {
    const y0 = H * (1 - i / (strip ? 10 : 8)) + 14;
    x.beginPath(); x.moveTo(W / 2, y0); x.lineTo(W * 0.04, y0 - H * 0.2); x.moveTo(W / 2, y0); x.lineTo(W * 0.96, y0 - H * 0.2); x.stroke();
  }
  for (let i = 0; i < 90; i++) { x.fillStyle = `rgba(${rand() < 0.5 ? '20,50,10' : '160,200,70'},${0.05 + rand() * 0.07})`; x.beginPath(); x.arc(rand() * W, rand() * H, 2 + rand() * 7, 0, 7); x.fill(); }
  x.restore();
  return cv;
}
let leafTex = null;
function leafTextures() {
  if (leafTex) return leafTex;
  const mk = (k) => { const t = new THREE.CanvasTexture(leafCanvas(k)); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.premultiplyAlpha = false; return t; };
  leafTex = { strip: mk('strip'), broad: mk('broad') };
  return leafTex;
}

function leafMaterial(map) {
  const m = new THREE.MeshStandardMaterial({ map, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.62, metalness: 0 });
  m.alphaToCoverage = true;
  enrichMaterial(m, { sss: 0xa8d848, normal: 0.25, ao: 0.5, repeat: 1, rim: 0.08 });
  alphaCut(m);
  return m;
}
function depthFor(map) { return new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: 0.5, side: THREE.DoubleSide }); }

let woodMat = null;
function barkMaterial() {
  if (woodMat) return woodMat;
  woodMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  enrichMaterial(woodMat, { normal: 1.0, ao: 0.8, repeat: 2, rough: 1 });
  return woodMat;
}

function finish(wood, leaves, strip) {
  const wg = wood.geometry(), lg = leaves.geometry();
  const box = new THREE.Box3().expandByObject(new THREE.Mesh(lg)).union(new THREE.Box3().expandByObject(new THREE.Mesh(wg)));
  const h = box.max.y - box.min.y, s = 1 / h;
  const m = new THREE.Matrix4().makeScale(s, s, s).setPosition(0, -box.min.y * s, 0);
  const map = strip ? leafTextures().strip : leafTextures().broad;
  // Each plant gets its own copies of the materials so its wind bend matches its own height
  const bark = barkMaterial().clone(), leaf = leafMaterial(map);
  windPatch(bark, wg, { sway: strip ? 0.022 : 0.01 }); windPatch(leaf, lg, { sway: strip ? 0.03 : 0.016, flutter: strip ? 0.008 : 0.012 });
  const parts = [{ geometry: wg, material: bark, matrix: m }, { geometry: lg, material: leaf, matrix: m, depth: depthFor(map) }];
  // The matrix above already normalises the height, so report a unit-height model standing on y = 0
  return { parts, size: new THREE.Vector3((box.max.x - box.min.x) * s, 1, (box.max.z - box.min.z) * s), min: new THREE.Vector3(0, 0, 0), fractal: true };
}

function tint(rand, base, spread = 0.12) {
  const c = new THREE.Color(base); c.offsetHSL((rand() - 0.5) * 0.04, (rand() - 0.5) * 0.1, (rand() - 0.5) * spread); return c;
}

/** A palm grown from a leaning, curved trunk and a crown of pinnate fronds. */
export function growPalm(seed) {
  const rand = rng(seed), wood = new Mesh(), leaves = new Mesh();
  const H = 10, lean = (rand() - 0.5) * 0.9, dirL = new THREE.Vector3(Math.cos(rand() * 6.28), 0, Math.sin(rand() * 6.28));
  const pts = [], radii = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12, bend = Math.pow(t, 1.7) * lean * 3.2;
    pts.push(new THREE.Vector3(0, t * H, 0).addScaledVector(dirL, bend));
    radii.push(0.42 * (1 - t * 0.55) * (1 + (i === 0 ? 0.35 : 0)) * (1 + Math.sin(i * 2.1 + seed) * 0.04));
  }
  wood.tube(pts, radii, 7, new THREE.Color(0x7a6d5b), 0.12);
  const crown = pts[pts.length - 1].clone();
  // coconuts clustered under the crown
  for (let i = 0; i < 5; i++) {
    const a = rand() * 6.28, p = crown.clone().add(new THREE.Vector3(Math.cos(a) * 0.45, -0.4 - rand() * 0.2, Math.sin(a) * 0.45));
    wood.tube([p.clone(), p.clone().add(new THREE.Vector3(0, -0.34, 0)), p.clone().add(new THREE.Vector3(0, -0.5, 0))], [0.2, 0.2, 0.02], 5, new THREE.Color(0x5e4a2c), 1);
  }
  const FR = 13, DRY = 4; // green fronds, then a skirt of dry, hanging ones under the crown
  for (let f = 0; f < FR + DRY; f++) {
    const dry = f >= FR;
    const az = (f / FR) * Math.PI * 2 + (rand() - 0.5) * 0.4, pitch = dry ? -0.95 - rand() * 0.25 : 0.95 - (f % 3) * 0.42 + (rand() - 0.5) * 0.3 - lean * 0.1;
    const L = (dry ? 3.2 : 4.6) + rand() * 1.6, out = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
    const d0 = out.clone().multiplyScalar(Math.cos(pitch)).setY(Math.sin(pitch));
    const spine = [], N = 14;
    for (let i = 0; i <= N; i++) {
      const s = i / N;
      spine.push(crown.clone().addScaledVector(d0, s * L).add(new THREE.Vector3(0, -1, 0).multiplyScalar(s * s * L * 0.42)));
    }
    wood.tube(spine, spine.map((_, i) => 0.07 * (1 - i / N) + 0.012), 4, new THREE.Color(0x6f7d3a), 1);
    // leaflets in pairs along the spine, longest in the middle, drooping, each a long strip
    for (let i = 2; i <= N; i++) {
      const s = i / N, p = spine[i], T = new THREE.Vector3().subVectors(spine[Math.min(i + 1, N)], spine[i - 1]).normalize();
      const side = new THREE.Vector3().crossVectors(T, new THREE.Vector3(0, 1, 0)).normalize();
      const len = L * 0.3 * Math.sin(Math.PI * Math.pow(s, 0.7)) + 0.3;
      for (const sg of [-1, 1]) {
        const dir = T.clone().multiplyScalar(0.5).addScaledVector(side, sg * 0.85).addScaledVector(new THREE.Vector3(0, 1, 0), 0.18).normalize();
        const p2 = p.clone().addScaledVector(dir, len).add(new THREE.Vector3(0, -len * 0.5, 0));
        const p1 = p.clone().addScaledVector(dir, len * 0.5).add(new THREE.Vector3(0, -len * 0.07, 0));
        const w = T.clone().multiplyScalar(0.16 * (1 + rand() * 0.2));
        leaves.card(p, p1, p2, w, dry ? tint(rand, 0xd3b27a, 0.25) : tint(rand, 0xffffff, 0.3).multiplyScalar(0.62 + 0.38 * Math.min(1, s * 1.5))); // leaflets near the trunk sit in the crown's shade
      }
    }
    // the tip of the frond: one leaflet pointing straight on
    const tip = spine[N], Tn = new THREE.Vector3().subVectors(spine[N], spine[N - 1]).normalize();
    leaves.card(tip, tip.clone().addScaledVector(Tn, 0.5), tip.clone().addScaledVector(Tn, 1.1).add(new THREE.Vector3(0, -0.3, 0)), new THREE.Vector3().crossVectors(Tn, new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(0.15), new THREE.Color(0xffffff));
  }
  return finish(wood, leaves, true);
}

/** A bush grown by recursion: each branch forks into three thinner, shorter ones, and the tips bear leaves. */
export function growBush(seed) {
  const rand = rng(seed), wood = new Mesh(), leaves = new Mesh();
  const up = new THREE.Vector3(0, 1, 0);
  const randomPerp = (d) => { const r = new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5); return r.addScaledVector(d, -r.dot(d)).normalize(); };
  function leafCluster(p, dir, size) {
    for (let k = 0; k < 5; k++) {
      const a = dir.clone().applyAxisAngle(randomPerp(dir), 0.3 + rand() * 1.1).normalize();
      a.y = Math.max(a.y, -0.2);
      const w = randomPerp(a).multiplyScalar(size * 0.34), len = size * (0.8 + rand() * 0.5);
      const p2 = p.clone().addScaledVector(a, len).add(new THREE.Vector3(0, -len * 0.18, 0));
      leaves.card(p, p.clone().addScaledVector(a, len * 0.5).add(new THREE.Vector3(0, len * 0.02, 0)), p2, w, tint(rand, 0xffffff, 0.35));
    }
  }
  function branch(p, dir, len, r, depth) {
    const end = p.clone().addScaledVector(dir, len);
    const mid = p.clone().addScaledVector(dir, len * 0.5).add(randomPerp(dir).multiplyScalar(len * 0.05));
    wood.tube([p, mid, end], [r, r * 0.85, r * 0.7], 4, tint(rand, 0x6b5436, 0.1), 1.2);
    if (depth === 0) { leafCluster(end, dir, 0.21); return; }
    if (depth <= 1) leafCluster(mid, dir, 0.16);
    for (let k = 0; k < 3; k++) {
      const nd = dir.clone().applyAxisAngle(randomPerp(dir), 0.35 + rand() * 0.45).lerp(up, 0.12).normalize();
      branch(end, nd, len * (0.64 + rand() * 0.08), r * 0.62, depth - 1);
    }
  }
  // several stems from the ground, each its own fractal
  const stems = 3;
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * 6.28 + rand(), tilt = 0.25 + rand() * 0.35;
    branch(new THREE.Vector3(0, 0, 0), new THREE.Vector3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt)).normalize(), 0.34, 0.035, 2);
  }
  return finish(wood, leaves, false);
}
