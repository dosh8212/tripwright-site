// Fish. Small silver schools circle under the water near each island (the sea shows them through its
// own refraction, so they shimmer and fade with depth like everything else beneath it), and now and then
// one leaps clear of the surface in an arc and re-enters with a splash. Each fish is one instance of a
// shared body; the tail beat and the body's S-curve happen in the vertex shader.
import * as THREE from '../vendor/three.module.min.js';

/** A tapered fish body (nose at +z), eight rings of eleven points, plus a forked tail fin. */
function fishGeometry() {
  const pos = [], idx = [], uv = [];
  const rings = 10, sides = 12;
  // [z along the body (nose = +0.5), half-width, half-height]
  const prof = (t) => { const z = 0.5 - t; const w = Math.pow(Math.sin(Math.PI * Math.min(1, t * 0.95 + 0.04)), 0.7) * 0.11 * (1 - t * 0.55), h = w * 1.5; return [z, w, h]; };
  for (let r = 0; r <= rings; r++) {
    const t = r / rings, [z, w, h] = prof(t);
    for (let s = 0; s < sides; s++) { const a = (s / sides) * Math.PI * 2; pos.push(Math.cos(a) * w, Math.sin(a) * h, z); uv.push(s / sides, t); }
  }
  for (let r = 0; r < rings; r++) for (let s = 0; s < sides; s++) {
    const a = r * sides + s, b = r * sides + (s + 1) % sides, c = a + sides, d = b + sides;
    idx.push(a, c, b, b, c, d);
  }
  // tail: a forked fan behind the body
  const base = pos.length / 3;
  pos.push(0, 0, -0.42, 0, 0.17, -0.62, 0, 0.04, -0.54, 0, -0.04, -0.54, 0, -0.17, -0.62);
  uv.push(.5, .92, .5, 1, .5, 1, .5, 1, .5, 1);
  idx.push(base, base + 1, base + 2, base, base + 3, base + 4);
  // dorsal fin
  const f = pos.length / 3;
  pos.push(0, 0.1, 0.12, 0, 0.2, -0.08, 0, 0.1, -0.12);
  uv.push(.5, .4, .5, .5, .5, .55);
  idx.push(f, f + 1, f + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function skin() {
  const c = document.createElement('canvas'); c.width = 8; c.height = 64;
  const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 8, 0);
  // around the body: dark blue-grey back, silver flanks, white belly
  g.addColorStop(0, '#e7eef2'); g.addColorStop(0.25, '#aebdc6'); g.addColorStop(0.5, '#3d5566'); g.addColorStop(0.75, '#aebdc6'); g.addColorStop(1, '#e7eef2');
  x.fillStyle = g; x.fillRect(0, 0, 8, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/**
 * schools: [{ center: Vector3, radius, count }]. Returns { group, update(time, night), onSplash }.
 * onSplash(x, z, strength) is called where a fish breaks or re-enters the surface.
 */
export function makeFish(schools, mobile) {
  const geo = fishGeometry();
  const mat = new THREE.MeshStandardMaterial({ map: skin(), roughness: 0.35, metalness: 0.25, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uFishTime = { value: 0 }; mat.userData.sh = sh;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
      uniform float uFishTime;`).replace('#include <begin_vertex>', `#include <begin_vertex>
      { float ph = instanceMatrix[3].x * .37 + instanceMatrix[3].z * .21;
        float tail = smoothstep(.1, -.62, position.z);                    // the beat grows toward the tail
        transformed.x += sin(uFishTime * 9. + ph - position.z * 7.) * .11 * tail * tail * 2.2; }`);
  };
  const all = [], meshes = [];
  const dummy = new THREE.Object3D();
  const group = new THREE.Group();
  schools.forEach((s, si) => {
    const n = Math.round(s.count * (mobile ? 0.55 : 1));
    const im = new THREE.InstancedMesh(geo, mat, n);
    im.frustumCulled = false; im.castShadow = false;
    const fish = [];
    for (let i = 0; i < n; i++) fish.push({ a: Math.random() * 6.283, dr: (Math.random() - 0.5) * 7, dy: -Math.random() * 1.1, lag: (Math.random() - 0.5) * 0.5, sz: 0.55 + Math.random() * 0.4, w: Math.random() * 6 });
    const sc = { s, im, fish, speed: (0.12 + Math.random() * 0.06) * (si % 2 ? -1 : 1), a0: Math.random() * 6.283, next: 4 + Math.random() * 8, jump: null };
    meshes.push(sc); group.add(im);
  });
  const api = { group, onSplash: null, focus: null, update(t, night) {
    if (mat.userData.sh) mat.userData.sh.uniforms.uFishTime.value = t;
    mat.emissive.setScalar(0.05 * (1 - night)); mat.color.setScalar(1 - night * 0.5);
    meshes.forEach((sc) => {
      const { s, im, fish } = sc;
      im.visible = !api.focus || Math.hypot(s.center.x - api.focus.x, s.center.z - api.focus.z) < 300; // only the schools near the gull are drawn and moved
      if (!im.visible) return;
      const lead = sc.a0 + t * sc.speed, wob = Math.sin(t * 0.31 + s.center.x) * 6;
      fish.forEach((f, i) => {
        const a = lead + f.lag * 0.4 + Math.sin(t * 0.8 + f.w) * 0.015;
        const r = s.radius + wob + f.dr, ar = a + 0.02;
        const x = s.center.x + Math.cos(a) * r, z = s.center.z + Math.sin(a) * r;
        const nx = s.center.x + Math.cos(ar) * (r + 0.1), nz = s.center.z + Math.sin(ar) * (r + 0.1);
        const y = -1.3 + f.dy + Math.sin(t * 0.7 + f.w) * 0.18;
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, Math.atan2((nx - x) * Math.sign(sc.speed), (nz - z) * Math.sign(sc.speed)), 0);
        dummy.scale.setScalar(f.sz * 1.15);
        // the jumper leaves the school and flies a parabola
        if (sc.jump && sc.jump.i === i) {
          const j = sc.jump, u = (t - j.t0) / j.dur;
          if (u >= 1) { sc.jump = null; if (api.onSplash) api.onSplash(j.x1, j.z1, 1); }
          else {
            dummy.position.set(THREE.MathUtils.lerp(j.x0, j.x1, u), -1.0 + 4 * u * (1 - u) * j.h * 2.0 - (u < 0.1 || u > 0.9 ? 0.2 : 0), THREE.MathUtils.lerp(j.z0, j.z1, u));
            const vy = 4 * (1 - 2 * u) * j.h * 2.0;
            dummy.rotation.set(-Math.atan2(vy, j.len / j.dur) * 0.9, Math.atan2(j.x1 - j.x0, j.z1 - j.z0), 0, 'YXZ');
            dummy.scale.setScalar(f.sz * 1.6);
          }
        }
        dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix);
      });
      im.instanceMatrix.needsUpdate = true;
      if (!sc.jump && t > sc.next) {
        const i = Math.floor(Math.random() * fish.length), f = fish[i];
        const a = lead + f.lag * 0.4, r = s.radius + wob + f.dr, dir = Math.sign(sc.speed) || 1;
        const x0 = s.center.x + Math.cos(a) * r, z0 = s.center.z + Math.sin(a) * r;
        const tx = -Math.sin(a) * dir, tz = Math.cos(a) * dir, len = 3.2 + Math.random() * 1.6;
        sc.jump = { i, t0: t, dur: 0.95 + Math.random() * 0.2, h: 0.55 + Math.random() * 0.35, x0, z0, x1: x0 + tx * len, z1: z0 + tz * len, len };
        sc.next = t + 7 + Math.random() * 9;
        if (api.onSplash) api.onSplash(x0, z0, 0.7);
      }
    });
  } };
  return api;
}
