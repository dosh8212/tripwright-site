// Real scanned models (palms, ferns, coastal rock, houses, lighthouse, stilt hut, rope bridge, boat)
// dressing the islands in place of the hand-made shapes. Each model is converted to a small .glb;
// repeated ones (palms, ferns, rocks) are drawn as instances so dozens cost about as much as one.
import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/addons/GLTFLoader.js';
import { enrichMaterial, weatherMaterial, windPatch, alphaCut } from './surface.js';
import { growPalm, growBush } from './fractal.js';

const FILES = { palm: 'models/palm.glb', fern: 'models/fern.glb', rock: 'models/rock.glb', house: 'models/house.glb',
  lighthouse: 'models/lighthouse.glb', hut: 'models/hut.glb', bridge: 'models/bridge.glb', boat: 'models/boat.glb' };

/* What each island gets: palms, ferns and shore rocks scattered over its ground (counts) */
const DRESS = [
  { palms: 20, ferns: 260, rocks: 8, flat: 0.45 },   // Isle of Plans
  { palms: 22, ferns: 150, rocks: 4, flat: 0.8 },    // Inbox Atoll
  { palms: 10, ferns: 240, rocks: 12, outcrop: true, flat: 0.6 }, // Snapshot Key
  { palms: 18, ferns: 160, rocks: 8, flat: 0.7 },    // Twin Isles
  { palms: 8, ferns: 180, rocks: 8, flat: 0.6 },     // Harbor Isle
  { palms: 0, ferns: 30, rocks: 22, islet: true, flat: 1 }, // Lighthouse Rock
  { palms: 8, ferns: 110, rocks: 8, flat: 0.55 },    // Home Port
];

function rng(seed) { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

/** Every mesh in a loaded model, with its transform relative to the model's root. */
function parts(root) {
  const out = []; root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    // Some scans ship without normals (three would draw them faceted): give them smooth ones
    if (!o.geometry.attributes.normal) { o.geometry.computeVertexNormals(); }
    const m = o.material;
    (Array.isArray(m) ? m : [m]).forEach((mm) => {
      if (mm.map) { mm.map.anisotropy = 8; }
      mm.flatShading = false; mm.needsUpdate = true;
      if (mm.alphaTest > 0) { mm.side = THREE.DoubleSide; mm.alphaToCoverage = true; }
    });
    out.push({ geometry: o.geometry, material: m, matrix: o.matrixWorld.clone() });
  });
  return out;
}

/** Draws one model many times: one instanced mesh per part. matrices are island-local. */
function instances(model, matrices) {
  const group = new THREE.Group();
  if (!matrices.length) return group;
  const tmp = new THREE.Matrix4();
  model.parts.forEach((p) => {
    const im = new THREE.InstancedMesh(p.geometry, p.material, matrices.length);
    matrices.forEach((m, i) => im.setMatrixAt(i, tmp.multiplyMatrices(m, p.matrix)));
    im.castShadow = true; im.receiveShadow = true;
    im.computeBoundingSphere(); im.frustumCulled = true; // one island's worth of plants is skipped whenever it is out of view
    if (p.depth) im.customDepthMaterial = p.depth; // leaf cut-outs cast cut-out shadows
    group.add(im);
  });
  return group;
}

/** A single copy of a model, scaled so its height is `height`, sitting on its base. */
function copy(model, height) {
  const o = model.scene.clone(true);
  const s = height / model.size.y; o.scale.setScalar(s);
  o.position.y = -model.min.y * s;
  o.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  const wrap = new THREE.Group(); wrap.add(o); return wrap;
}

/** Hides the hand-made meshes inside obj (except ones marked keep) and puts the model in their place. */
function swapInside(obj, wrap, counterScale = true) {
  obj.traverse((m) => { if (m.isMesh && !m.userData.keep && !isKept(m)) m.visible = false; });
  if (counterScale) wrap.scale.divideScalar(obj.scale.x || 1);
  obj.add(wrap);
}
function isKept(m) { for (let o = m; o; o = o.parent) if (o.userData.keep) return true; return false; }

/* Loading order: the plants and rocks every island needs first, then the buildings. Two at a time,
   so on a slow connection the first island is dressed early instead of everything arriving at once. */
const NATURE = ['palm', 'rock', 'fern'], BUILDINGS = ['house', 'boat', 'lighthouse', 'bridge', 'hut'];

/** Loads models two at a time. Resolves with { name: model } for the ones that loaded. */
function loadAll(loader, names, models) {
  const queue = names.slice();
  const next = () => new Promise((res) => {
    const k = queue.shift(); if (!k) { res(); return; }
    loader.load(FILES[k], (g) => {
      const box = new THREE.Box3().setFromObject(g.scene);
      // The coastal rock scan is dark wet stone; lift it to read as sunlit rock in this brighter scene
      if (k === 'rock') g.scene.traverse((o) => { if (o.isMesh) o.material.color.setScalar(5); });
      // Procedural normal / roughness / occlusion maps for scans without their own, and see-through glow for leaves
      const leafy = k === 'palm' || k === 'fern';
      g.scene.traverse((o) => {
        if (!o.isMesh) return;
        if (o.geometry.attributes.uv && !o.geometry.attributes.uv1) o.geometry.setAttribute('uv1', o.geometry.attributes.uv); // occlusion map reads uv1
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((mm) => {
          enrichMaterial(mm, leafy
            ? { sss: mm.alphaTest > 0 ? 0x9ad23c : 0x3f5a1a, normal: 0.35, ao: 0.6, repeat: 2, rim: 0.25 }
            : { normal: k === 'rock' ? 0.9 : 0.5, repeat: k === 'rock' ? 4 : 3, rough: k === 'boat' ? 0.8 : 1, rim: k === 'rock' ? 0.1 : 0.4 });
          // Procedural wood grain, plaster and weathering over the buildings, the port and the lighthouse
          const kind = { house: 'plaster', lighthouse: 'plaster', hut: 'wood', bridge: 'wood', boat: 'wood' }[k];
          if (kind) weatherMaterial(mm, kind, { minY: box.min.y, height: box.max.y - box.min.y }, 5 / Math.max(box.max.y - box.min.y, 1));
        });
      });
      if (leafy) g.scene.traverse((o) => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((mm) => { if (mm.alphaTest > 0) alphaCut(mm); }); });
      // The scan's palm fronds are yellow and brown: pull the crown (and the plants at its foot) most of the way to a natural palm green,
      // keeping the scan's own light, dark and a little of its warmth, and settle the trunk to a weathered grey-brown
      if (k === 'palm') {
        g.scene.updateMatrixWorld(true);
        const bMin = box.min.y, bH = Math.max(box.max.y - box.min.y, 0.001);
        g.scene.traverse((o) => {
          if (!o.isMesh) return;
          (Array.isArray(o.material) ? o.material : [o.material]).forEach((mm) => {
            if (mm.userData.greened) return;
            mm.userData.greened = true;
            const mw = o.matrixWorld.clone(), prev = mm.onBeforeCompile, prevKey = mm.customProgramCacheKey ? mm.customProgramCacheKey() : '';
            mm.onBeforeCompile = (sh, r) => {
              if (prev) prev.call(mm, sh, r);
              sh.uniforms.uPM = { value: mw }; sh.uniforms.uPB = { value: new THREE.Vector2(bMin, bH) };
              sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform mat4 uPM; uniform vec2 uPB; varying float vPH;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPH = ((uPM * vec4(position, 1.)).y - uPB.x) / uPB.y;');
              sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vPH;')
                .replace('#include <map_fragment>', `#include <map_fragment>
                { float lum = dot(diffuseColor.rgb, vec3(.3, .59, .11));
                  float leafy = max(smoothstep(.6, .76, vPH), 1. - smoothstep(.08, .18, vPH));
                  vec3 leaf = vec3(.21, .40, .12) * (.35 + lum * 2.1);
                  vec3 trunk = vec3(lum) * vec3(1.12, .98, .82) * .85;
                  diffuseColor.rgb = mix(mix(diffuseColor.rgb, trunk, .65), mix(diffuseColor.rgb, leaf, .74), leafy); }`);
            };
            mm.customProgramCacheKey = () => prevKey + 'palmgreen2';
            mm.needsUpdate = true;
          });
        });
      }
      const pp = parts(g.scene);
      if (leafy) pp.forEach((p) => (Array.isArray(p.material) ? p.material : [p.material]).forEach((mm) => windPatch(mm, p.geometry, { sway: k === 'palm' ? 0.022 : 0.018, flutter: mm.alphaTest > 0 ? 0.007 : 0 })));
      models[k] = { scene: g.scene, parts: pp, size: box.getSize(new THREE.Vector3()), min: box.min.clone() };
      res(next());
    }, undefined, () => res(next()));
  });
  return Promise.all([next(), next()]);
}

/** Loads the models and dresses every island: plants and rocks as soon as they arrive, buildings after. */
const PHONE = Math.min(window.innerWidth, window.innerHeight) < 700; // phones draw fewer plants

export async function dressIslands(islands) {
  const loader = new GLTFLoader();
  const models = {};
  await loadAll(loader, NATURE, models);
  if (!models.palm || !models.rock) return false;

  // Fractal palms and bushes, grown from recursion (js/fractal.js): a few variants, shared by every island
  const fPalms = [1, 2, 3].map((n) => growPalm(n * 17)), fBushes = [1, 2, 3].map((n) => growBush(n * 29));
  const buildings = loadAll(loader, BUILDINGS, models); // downloads while the plants are placed
  const tools = islands.map((g, idx) => {
    const cfg = DRESS[idx], rand = rng(101 + idx * 37);
    const ground = g.children[0];
    // Lower, gentler islands like the ones in the photos: squash the land above the waterline
    if (cfg.flat < 1) {
      const gp = ground.geometry.attributes.position;
      for (let i = 0; i < gp.count; i++) { const y = gp.getY(i); if (y > 0.6) gp.setY(i, 0.6 + (y - 0.6) * cfg.flat); }
      gp.needsUpdate = true; ground.geometry.computeVertexNormals(); ground.geometry.computeBoundingSphere(); ground.geometry.computeBoundingBox();
    }
    /** Ground height and slope at an island-local point (null off the island). The ground is a regular
        grid, so this reads it directly (a raycast per plant took seconds on a phone). */
    const { width: W, widthSegments: SEG } = ground.geometry.parameters;
    const gp = ground.geometry.attributes.position, gn = ground.geometry.attributes.normal, cell = W / SEG;
    const probe = (x, z) => {
      const fx = (x + W / 2) / cell, fz = (z + W / 2) / cell;
      const ix = Math.floor(fx), iz = Math.floor(fz);
      if (ix < 0 || iz < 0 || ix >= SEG || iz >= SEG) return null;
      const tx = fx - ix, tz = fz - iz, at = (a, b) => (iz + b) * (SEG + 1) + ix + a;
      const y = (gp.getY(at(0, 0)) * (1 - tx) + gp.getY(at(1, 0)) * tx) * (1 - tz) + (gp.getY(at(0, 1)) * (1 - tx) + gp.getY(at(1, 1)) * tx) * tz;
      return { y, flat: gn.getY(at(Math.round(tx), Math.round(tz))) };
    };
    // Home Port: keep the dock and the view of the gull on its post clear of plants
    const perch = g.userData.perch;
    const clear = (x, z, r) => perch && Math.hypot(x - perch.x, z - perch.z) < r;
    const scatter = (n, test, tries = 60, keepOut = 0) => {
      const out = [];
      for (let i = 0; i < n * tries && out.length < n; i++) {
        const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * 46, x = Math.cos(a) * r, z = Math.sin(a) * r;
        if (keepOut && clear(x, z, keepOut)) continue;
        const p = probe(x, z); if (p && test(p.y, p.flat)) out.push([x, p.y, z]);
      }
      return out;
    };
    const M = (x, y, z, s, sy = s, rx = 0, rz = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, rand() * Math.PI * 2, rz)), new THREE.Vector3(s, sy, s));

    // Retire the hand-made vegetation and boulders
    g.children.forEach((c) => { if (['palms', 'bushes', 'boulders', 'arch', 'prop'].includes(c.userData.role)) c.visible = false; });
    if (g.userData.fronds) g.userData.fronds = null;

    // Palms (each model is a small group of date palms with plants at their feet)
    const palmH = models.palm.size.y;
    // Half the palms are the scanned grove, half are grown fractal palms in three shapes
    const palmSpots = scatter(Math.round(cfg.palms * (PHONE ? 0.7 : 1)), (y, f) => y > 1.3 && y < 7 && f > 0.8, 60, 22);
    g.add(instances(models.palm, palmSpots.filter((_, i) => i % 2 === 0).map(([x, y, z]) => M(x, y - 0.3, z, (11 + rand() * 5) / palmH))));
    fPalms.forEach((fp, v) => g.add(instances(fp, palmSpots.filter((_, i) => i % 2 === 1 && ((i >> 1) % 3) === v).map(([x, y, z]) => M(x, y - 0.25, z, 10 + rand() * 5)))));
    // Ferns carpeting the ground
    // (a quarter of them are fractal bushes)
    const fernSpots = scatter(Math.round(cfg.ferns * (PHONE ? 0.55 : 1)), (y, f) => y > 1.1 && f > 0.5, 60, 12);
    if (models.fern) g.add(instances(models.fern, fernSpots.filter((_, i) => i % 4 !== 0).map(([x, y, z]) => M(x, y - 0.15, z, 3.5 + rand() * 3.5))));
    fBushes.forEach((fb, v) => g.add(instances(fb, fernSpots.filter((_, i) => i % 4 === 0 && ((i >> 2) % 3) === v).map(([x, y, z]) => M(x, y - 0.1, z, 2.6 + rand() * 2)))));
    // Coastal rock shelves along the shore
    g.add(instances(models.rock, scatter(cfg.rocks, (y) => y > -0.8 && y < 1.6).map(([x, y, z]) => M(x, y - 0.5, z, 1.2 + rand() * 1.4, 1.3 + rand() * 1.6, (rand() - 0.5) * 0.3, (rand() - 0.5) * 0.3))));
    // Lighthouse Rock: stacked rock shelves build up the islet around the tower
    if (cfg.islet) {
      g.add(instances(models.rock, scatter(16, (y) => y > 0.5).map(([x, y, z]) => M(x, y - 1.2, z, 2.2 + rand() * 1.8, 2.5 + rand() * 3, (rand() - 0.5) * 0.6, (rand() - 0.5) * 0.6))));
    }
    // Snapshot Key: a big rocky outcrop where the hand-made arch stood
    if (cfg.outcrop) {
      const arch = g.children.find((c) => c.userData.role === 'arch');
      if (arch) {
        const { x, z } = arch.position, list = [];
        for (let i = 0; i < 6; i++) list.push(M(x + (rand() - 0.5) * 8, arch.position.y - 1 + i * 0.9, z + (rand() - 0.5) * 8, 2.2 + rand() * 1.2, 3 + rand() * 3, (rand() - 0.5) * 0.9, (rand() - 0.5) * 0.9));
        g.add(instances(models.rock, list));
      }
    }
    // Until the scanned houses arrive, keep the hand-made ones standing on the lowered ground
    g.children.forEach((c) => { if (c.userData.role === 'house') { const p = probe(c.position.x, c.position.z); if (p) c.position.y = p.y - 0.3; } });
    return { probe, rand };
  });

  await buildings;
  islands.forEach((g, idx) => {
    const { probe, rand } = tools[idx];
    // Houses, boats, jetty, bridge and lighthouse: the scanned model takes each hand-made one's place
    g.traverse((o) => {
      const role = o.userData.role;
      if (role === 'house' && models.house) {
        const w = copy(models.house, 5.5); w.rotation.y = rand() * 0.3; swapInside(o, w);
      }
      if (role === 'boat' && models.boat) { const w = copy(models.boat, 1.6); w.rotation.y = Math.PI / 2; w.position.y = -0.55; swapInside(o, w); }
      if (role === 'jetty' && models.hut) { o.visible = false; const w = copy(models.hut, 8.5); w.position.copy(o.position).setY(-1.2); w.rotation.y = o.rotation.y; g.add(w); }
      if (role === 'tower' && models.lighthouse) { const w = copy(models.lighthouse, 19); w.position.y = -1; swapInside(o, w); }
    });
    const planks = g.children.find((c) => c.userData.role === 'bridge');
    if (planks && models.bridge) {
      const box = new THREE.Box3(); planks.children.forEach((c) => { if (c.position.lengthSq()) box.expandByPoint(c.position); });
      const len = box.max.x - box.min.x + 2;
      planks.visible = false;
      const w = copy(models.bridge, 2.4); const k = len / (models.bridge.size.x * w.children[0].scale.x);
      w.scale.set(k, 1, 1); w.position.set((box.min.x + box.max.x) / 2, box.max.y - 1.6, 0);
      g.add(w);
    }
  });
  return true;
}
