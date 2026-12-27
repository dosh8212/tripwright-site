// The 3D world: sky, ocean, clouds, stars, seven islands and the seabird's route between them.
// world.render(film, dt) draws one frame for a film position: 0 = departure, 1..7 = arrived at island n.
import * as THREE from '../vendor/three.module.min.js';
import { createBird } from './bird.js';
import { islandBuilders } from './islands.js';
import { makeOcean, waveHeight } from './ocean.js';
import { seabed } from './terrain.js';
import { createPost } from './post.js';
import { createFilmGull } from './film-gull.js';
import { dressIslands } from './scanned.js';
import { makeParticles, makeShore } from './particles.js';
import { makeRipples } from './ripples.js';
import { makeFish } from './fish.js';
import { enablePCSS } from './pcss.js';
import { enableAerialPerspective } from './atmosphere.js';
import { wind, skyRim } from './surface.js';
import { NOISE } from './glsl.js';

/* Sky for each stop: zenith, horizon, sun colour, sun height (radians), night amount. */
const SKIES = [
  { top: 0x6f8fc7, hor: 0xffc29a, sun: 0xffd2a0, elev: 0.06, night: 0.15 }, // departure: dawn
  { top: 0x5aa6e6, hor: 0xd7f0ff, sun: 0xfff3d6, elev: 0.55, night: 0 },    // isle of plans: morning
  { top: 0x3f97e0, hor: 0xc9ecff, sun: 0xffffff, elev: 0.95, night: 0 },    // inbox atoll: noon
  { top: 0x4fa0d8, hor: 0xe6f4ea, sun: 0xfff1c8, elev: 0.6, night: 0 },     // snapshot key: afternoon
  { top: 0x5a7fc0, hor: 0xffc98a, sun: 0xffb46b, elev: 0.2, night: 0 },     // twin isles: golden hour
  { top: 0x3b3f7a, hor: 0xff8a66, sun: 0xff6f4a, elev: 0.03, night: 0.3 },  // harbor isle: sunset
  { top: 0x0d1c42, hor: 0x2e4b84, sun: 0x9fb4ff, elev: -0.3, night: 1 },    // lighthouse rock: night
  { top: 0x3c5d9a, hor: 0xffb88c, sun: 0xffcf9e, elev: 0.08, night: 0.25 }, // home port: next dawn
];

/* Island centres, winding across the sea. */
const ISLANDS = [
  [0, 0, -170], [140, 0, -330], [20, 0, -500], [170, 0, -670], [40, 0, -850], [190, 0, -1010], [70, 0, -1190],
].map(([x, y, z]) => new THREE.Vector3(x, y, z));
const ORBIT_R = 64;

const tmpA = new THREE.Color(), tmpB = new THREE.Color();
/** Blends two hex colours into target. */
function mixHex(a, b, t, target) { return target.copy(tmpA.setHex(a)).lerp(tmpB.setHex(b), t); }

/** Soft round cloud puff drawn on a canvas, used as a sprite texture. */
function cloudTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  for (let i = 0; i < 9; i++) {
    const cx = 30 + Math.random() * 68, cy = 46 + Math.random() * 36, r = 22 + Math.random() * 20;
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/** Sky dome: gradient from horizon to zenith, sun disc and glow. */
function makeSky(mobile) {
  const CS = mobile ? 6 : 10; // cloud march steps
  const uniforms = {
    top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, sunCol: { value: new THREE.Color() },
    sunDir: { value: new THREE.Vector3(0, 0.3, -1).normalize() }, night: { value: 0 }, time: { value: 0 }, moonDir: { value: new THREE.Vector3(-200, 300, -400).normalize() },
  };
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), new THREE.ShaderMaterial({
    uniforms, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
    fragmentShader: `uniform vec3 top, hor, sunCol, sunDir, moonDir; uniform float night, time; varying vec3 vDir;
      ${NOISE}
      void main(){
        float h = max(vDir.y, 0.);
        vec3 col = mix(hor, top, pow(h, .45));
        col = mix(col, hor * .8, smoothstep(0., -.08, vDir.y));
        float s = max(dot(vDir, sunDir), 0.);
        col += sunCol * (pow(s, 900.) * 3. + pow(s, 24.) * .45 * (1. - night * .6) + pow(s, 5.) * .08 * (1. - night));
        float mm = max(dot(vDir, moonDir), 0.);
        col += vec3(.81, .86, 1.) * (pow(mm, 1800.) * 5. + pow(mm, 60.) * .16 + pow(mm, 8.) * .035 + pow(mm, 2.2) * .012) * night; // the disc, its halo and a wide wash of moonlit sky
        // Volumetric haze: a sunlit veil low over the horizon, brightest looking toward the sun
        float hz = pow(1. - clamp(vDir.y, 0., 1.), 6.);
        col += (sunCol * (pow(s, 4.) * .55 + .06) + hor * .1) * hz * (1. - night * .85) * smoothstep(-.1, .1, sunDir.y);
        // Volumetric clouds: march through a slab of cloud, lighting each step by how much cloud lies between it
        // and the sun (so edges toward the sun glow and bellies darken), with silver-lining forward scattering
        if (vDir.y > .012) {
          float t0 = 1400. / vDir.y, t1 = 2300. / vDir.y, dt = (t1 - t0) / ${CS}.0, T = 1.;
          float jit = hash12(gl_FragCoord.xy), g = .6, cs = dot(vDir, sunDir);
          float hg = (1. - g * g) / pow(1. + g * g - 2. * g * cs, 1.5) * .0796;
          float phase = mix(.08, hg, .55);
          vec3 sunC = sunCol * (1. - night * .92), cl = vec3(0.);
          for (int i = 0; i < ${CS}; i++) {
            float f = (float(i) + .5) / ${CS}.0;
            vec3 p = vDir * (t0 + (float(i) + jit) * dt) + vec3(time * 9., 0., time * 3.);
            float prof = smoothstep(0., .22, f) * smoothstep(1., .5, f);
            float den = smoothstep(.52, .86, fbm3(p.xz * .0011 + p.y * .0006) * .8 + fbm3(p.xz * .0042) * .3) * prof;
            if (den < .01) continue;
            // light march toward the sun
            float tl = 0.;
            for (int k = 1; k <= 2; k++) {
              vec3 q = p + sunDir * 260. * float(k);
              tl += smoothstep(.52, .86, fbm3(q.xz * .0011 + q.y * .0006) * .8 + fbm3(q.xz * .0042) * .3);
            }
            float lit = exp(-tl * 1.5) + .12 * exp(-tl * .4);
            vec3 amb = mix(hor, top, f) * .55 + vec3(.05);
            vec3 sc = sunC * lit * phase * 11. + amb * (1. - night * .75);
            float a = 1. - exp(-den * dt * .0026);
            cl += T * a * sc; T *= 1. - a;
          }
          float fadeH = smoothstep(.012, .14, vDir.y);
          col = mix(col, col * T + cl, fadeH);
        }
        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  return { mesh, uniforms };
}

/** Stars that fade in with the night. */
function makeStars() {
  const n = 900, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const th = Math.random() * Math.PI * 2, ph = Math.random() * 1.3;
    pos.set([Math.cos(th) * Math.cos(ph) * 2500, Math.sin(ph) * 2500 + 60, Math.sin(th) * Math.cos(ph) * 2500], i * 3);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false });
  return new THREE.Points(g, m);
}

/** Clouds: a bank the bird dives through at departure, plus scattered puffs on the horizon. */
function makeClouds() {
  const tex = cloudTexture(), group = new THREE.Group(), mats = [];
  const add = (x, y, z, s, o) => {
    const m = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: o, depthWrite: false, fog: true });
    const sp = new THREE.Sprite(m); sp.position.set(x, y, z); sp.scale.set(s, s * 0.55, 1);
    sp.userData.base = o; mats.push(m); group.add(sp);
  };
  for (let i = 0; i < 70; i++) add((Math.random() - 0.5) * 260, 70 + Math.random() * 40, 40 - Math.random() * 200, 40 + Math.random() * 60, 0.75);
  for (let i = 0; i < 40; i++) {
    const a = Math.random() * Math.PI * 2, r = 900 + Math.random() * 900;
    add(Math.cos(a) * r + 80, 120 + Math.random() * 160, Math.sin(a) * r - 600, 260 + Math.random() * 200, 0.55);
  }
  return { group, mats };
}

/** Builds the flight path: a dive from the clouds, then a sweeping arc past each island. */
function makeRoute() {
  const pts = [new THREE.Vector3(-30, 118, 150), new THREE.Vector3(-14, 108, 70), new THREE.Vector3(8, 70, -20)];
  const marks = []; // index of the "arrive" and "leave" points per island
  let prev = pts[pts.length - 1];
  ISLANDS.forEach((c, i) => {
    const toward = new THREE.Vector3().subVectors(c, prev).setY(0).normalize();
    const side = new THREE.Vector3(-toward.z, 0, toward.x).multiplyScalar(i % 2 ? 1 : -1);
    const arrive = c.clone().addScaledVector(toward, -ORBIT_R).addScaledVector(side, ORBIT_R * 0.5).setY(11);
    const pass = c.clone().addScaledVector(side, ORBIT_R).setY(7);
    const leave = c.clone().addScaledVector(toward, ORBIT_R * 0.8).addScaledVector(side, ORBIT_R * 0.6).setY(10);
    marks.push({ arrive: pts.length, leave: pts.length + 2 });
    pts.push(arrive, pass, leave);
    prev = leave;
  });
  pts.push(prev.clone().add(new THREE.Vector3(0, 20, -120)));
  return { curve: new THREE.CatmullRomCurve3(pts, false, 'centripetal'), marks, count: pts.length };
}

/** Creates the world on a canvas. Returns { render(film, dt), resize(), setFrame(side) }. */
export function createWorld(canvas) {
  const mobile = Math.min(window.innerWidth, window.innerHeight) < 700;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.6 : 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  // Soft shadows (PCSS, js/pcss.js): sharp at the contact point, wider the farther a shadow falls. The shadow
  // map is drawn once per frame, in the first pass, and reused by the others.
  renderer.shadowMap.type = enablePCSS(mobile) ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  enableAerialPerspective(); // distance haze with a cool shift, before any material compiles
  // What lies under the water (seabed, island slopes), drawn first so the sea can show it through
  const under = new THREE.WebGLRenderTarget(4, 4, { depthTexture: new THREE.DepthTexture(4, 4), samples: 0 });
  const underScale = mobile ? 0.6 : 1;
  // The sea's planar reflection: the world drawn again from under the water, mirrored, at reduced size
  const refl = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 0 });
  const reflScale = mobile ? 0.3 : 0.5, reflCam = new THREE.PerspectiveCamera(), reflPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.05);
  const reflUp = new THREE.Vector3(), reflDir = new THREE.Vector3(), reflVP = new THREE.Matrix4();
  const post = createPost(renderer, mobile); // glow, light shafts, colour grade (js/post.js)

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xffffff, 260, 1500);
  const camera = new THREE.PerspectiveCamera(55, 1, 1, 6000);

  const sky = makeSky(mobile); scene.add(sky.mesh);
  const ripples = makeRipples(mobile); // a small shallow-water simulation: splashes spread as real rings
  const ocean = makeOcean(mobile, ripples); scene.add(ocean.mesh);
  const fish = makeFish(ISLANDS.flatMap((c, i) => [{ center: c, radius: 36, count: i === 5 ? 14 : 24 }, { center: c, radius: 50, count: 16 }]), mobile); scene.add(fish.group);
  fish.onSplash = (x, z, k) => ripples.splash(x, z, k * 1.6, 1.8);
  ocean.uniforms.calmAt.value.forEach((v, i) => v.set(ISLANDS[i].x, ISLANDS[i].z)); // sheltered water round each island
  const stars = makeStars(); scene.add(stars);
  const clouds = makeClouds(); scene.add(clouds.group);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x2a6f8a, 1.2); scene.add(hemi);
  // HDRI sky lighting: the procedural sky (with its sun, haze and clouds) is baked into a prefiltered environment
  // map that lights every surface and gives the shiny ones something to reflect. Rebuilt as the sky changes.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envSky = makeSky(true), envScene = new THREE.Scene(); envScene.add(envSky.mesh);
  let envRT = null, envFilm = -9, envAge = 99;
  function updateEnv(film, force) {
    if (!force && (Math.abs(film - envFilm) < (mobile ? 0.12 : 0.06) || ++envAge < (mobile ? 20 : 8))) return;
    envFilm = film; envAge = 0;
    ['top', 'hor', 'sunCol', 'sunDir'].forEach((k) => envSky.uniforms[k].value.copy(sky.uniforms[k].value));
    envSky.uniforms.night.value = sky.uniforms.night.value;
    const old = envRT; envRT = pmrem.fromScene(envScene, 0, 1, 4000);
    scene.environment = envRT.texture; if (old) old.dispose();
  }
  const dust = makeParticles(mobile); scene.add(dust.points);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2); scene.add(sun, sun.target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 10, far: 700 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.06;
  const moon = new THREE.DirectionalLight(0x8ea8ff, 0); moon.position.set(-200, 300, -400); scene.add(moon);

  const islands = islandBuilders.map((build, i) => {
    const g = build(); g.position.copy(ISLANDS[i]); g.rotation.y = i * 1.7; scene.add(g); return g;
  });

  // Emitters for shore spray and fog: points along each island's waterline (the ground mesh vertices at sea level)
  islands.forEach((g) => g.updateMatrixWorld(true));
  const shoreEmit = [];
  islands.forEach((g) => {
    const pa = g.children[0].geometry.attributes.position, pts = [];
    for (let i = 0; i < pa.count; i += 3) if (Math.abs(pa.getY(i)) < 0.35) pts.push(i);
    for (let k = 0; k < Math.min(pts.length, 70); k++) {
      const i = pts[Math.floor((k / 70) * pts.length)];
      shoreEmit.push(g.localToWorld(new THREE.Vector3(pa.getX(i), 0, pa.getZ(i))));
    }
  });
  const shore = makeShore(shoreEmit, mobile); scene.add(shore.points);
  // The gull is the one built in code (js/bird.js, high-poly with grown feathers). ?gull=filmed (or #filmed-gull) brings back the earlier filmed one.
  const generatedGull = !(/[?&]gull=filmed/.test(location.search) || location.hash === '#filmed-gull');
  const bird = createBird(generatedGull ? (mobile ? 1 : 2) : 0); bird.scale.setScalar(1.15); scene.add(bird);
  bird.traverse((m) => { if (m.isMesh) m.castShadow = true; });
  const route = makeRoute();
  // Landing: after circling Home Port the gull glides down onto the last post of its dock
  islands.forEach((g) => g.updateMatrixWorld(true));
  const perch = islands[6].localToWorld(islands[6].userData.perch.clone()).add(new THREE.Vector3(0, 1.15, 0));
  const LAND_FROM = 7.4;
  // The filmed gull (cut out of the AI video) flies in place of the 3D one once its clips load.
  // The 3D bird stays as an invisible stand-in so the gull still casts a shadow.
  // ?gull=generated (or #generated-gull) flies the gull built in code (js/bird.js) instead of the filmed one
  const filmGull = generatedGull ? { group: new THREE.Group(), ready: false, failed: true, allLoaded: true, update() {} } : createFilmGull(); scene.add(filmGull.group);
  const lowPlants = []; // ferns and bushes: too small to show in the sea's mirror image, so that pass skips them
  const dressed = dressIslands(islands).catch(() => false);
  dressed.then(() => islands.forEach((g) => g.traverse((o) => { if (o.isInstancedMesh && o.count >= 24) lowPlants.push(o); }))); // scanned palms, rocks and buildings, loaded nearest-first
  const floaters = [], tmpV = new THREE.Vector3(), tmpSize = new THREE.Vector2();
  islands.forEach((g) => g.traverse((o) => { if (o.userData.role === 'boat') floaters.push({ o, base: -0.1 }); }));
  // Final shot: Home Port seen from the sea side of its boat, dock and houses behind
  const boatW = islands[6].localToWorld(new THREE.Vector3(-7, 0.6, 33));
  const finOut = new THREE.Vector3().subVectors(boatW, ISLANDS[6]).setY(0).normalize();
  const finSide = new THREE.Vector3(-finOut.z, 0, finOut.x), finCam = new THREE.Vector3();
  let pull = 1, pullBase = 1, fitPull = 1; // how far the camera backs off on a tall screen, so the same width of sea and island fits as on a wide one
  const setFinCam = () => finCam.copy(boatW).addScaledVector(finOut, 17 * pull).addScaledVector(finSide, 5.5 * pull).add(new THREE.Vector3(0, 5 + 2 * (pull - 1), 0));
  setFinCam();
  const finLook = boatW.clone().lerp(ISLANDS[6], 0.28).setY(1.3); // looks at the boat first, with the dock and houses behind it
  const perchTop = perch.clone().add(new THREE.Vector3(0, -1.15, 0));
  const gullTint = new THREE.Color();
  let filmed = false;
  function useFilmed(on) {
    filmed = on;
    bird.traverse((m) => { if (m.isMesh) { m.material.colorWrite = !on; m.material.depthWrite = !on; } });
  }
  // The modelled bird only steps in if the filmed one can't load; until its clip arrives the gull just
  // isn't drawn yet (it fades in), rather than a cartoon bird popping into a real one.
  bird.traverse((m) => { if (m.isMesh) { m.material.colorWrite = false; m.material.depthWrite = false; } });
  let birdFallback = false;

  const tmpDir = new THREE.Vector3(), tmpUp = new THREE.Vector3(0, 1, 0), tmpMoon = new THREE.Vector3();
  let golden = 0;
  const state = { time: 0, camPos: new THREE.Vector3(-30, 140, 190), look: new THREE.Vector3(0, 90, 0), roll: 0, lastTan: new THREE.Vector3(0, 0, -1), frameX: 0, frameY: 0 };
  const sunCol = new THREE.Color(), horCol = new THREE.Color(), topCol = new THREE.Color();

  /** Maps the film position to a point on the route (curve parameter 0..1). */
  function routeParam(film) {
    const n = route.count - 1, m = route.marks;
    if (film <= 1) return THREE.MathUtils.lerp(0, m[0].arrive, ease(film)) / n;
    const i = Math.min(Math.floor(film), 7) - 1; // arrived at island i (0-based)
    const f = film - Math.floor(film);
    if (i >= 6) return (m[6].arrive + Math.min(film - 7, 1) * (m[6].leave - m[6].arrive) * 0.6) / n;
    // first 55%: circle past island i; last 45%: fly on to island i + 1
    if (f < 0.55) return THREE.MathUtils.lerp(m[i].arrive, m[i].leave, f / 0.55) / n;
    return THREE.MathUtils.lerp(m[i].leave, m[i + 1].arrive, ease((f - 0.55) / 0.45)) / n;
  }
  function ease(x) { return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; }

  /** Sets sky, light and fog for a film position. */
  function applySky(film) {
    const i = Math.min(Math.floor(film), SKIES.length - 1), j = Math.min(i + 1, SKIES.length - 1);
    let t = film - i; t = THREE.MathUtils.smoothstep(t, 0.45, 1);
    const a = SKIES[i], b = SKIES[j];
    mixHex(a.top, b.top, t, topCol); mixHex(a.hor, b.hor, t, horCol); mixHex(a.sun, b.sun, t, sunCol);
    const elev = THREE.MathUtils.lerp(a.elev, b.elev, t), night = THREE.MathUtils.lerp(a.night, b.night, t);
    const az = -0.4 + film * 0.12;
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(elev), Math.sin(elev), -Math.cos(az) * Math.cos(elev));
    sky.uniforms.top.value.copy(topCol); sky.uniforms.hor.value.copy(horCol); sky.uniforms.sunCol.value.copy(sunCol);
    sky.uniforms.sunDir.value.copy(dir); sky.uniforms.night.value = night;
    const o = ocean.uniforms;
    o.top.value.copy(topCol); o.hor.value.copy(horCol); o.sunCol.value.copy(sunCol);
    o.sunDir.value.copy(dir); o.moonDir.value.copy(moon.position).normalize(); o.fogCol.value.copy(horCol); o.night.value = night;
    seabed.sun.value = Math.max(0, Math.sin(elev) + 0.1) * (1 - night);
    scene.fog.color.copy(horCol);
    skyRim.value.copy(horCol).lerp(topCol, 0.55).multiplyScalar(1 - night * 0.6);
    // Golden hour: when the sun is low its light turns deep amber and a little stronger, and its warmth bounces back up
    golden = (1 - THREE.MathUtils.smoothstep(elev, 0.1, 0.5)) * THREE.MathUtils.smoothstep(elev, -0.05, 0.06) * (1 - night);
    sunCol.lerp(tmpA.setHex(0xff9a40), golden * 0.4);
    sun.color.copy(sunCol); sun.intensity = Math.max(0, Math.sin(elev) + 0.15) * 2.6 * (1 - night) * (1 + golden * 0.25);
    // Bounced light: the ground colour of the sky light is sunlit sand and sea, not a fixed blue
    hemi.groundColor.setHex(0x2a6f8a).lerp(tmpB.setHex(0xe6cfa0), 0.5).multiply(tmpA.copy(sunCol).lerp(tmpB.setHex(0xffffff), 0.35)).multiplyScalar(0.35 + 0.65 * (1 - night));
    // Shadows cover the island in view (or the bird at departure)
    const focus = film >= 1 ? ISLANDS[Math.min(Math.floor(film + 0.45), 7) - 1] || ISLANDS[6] : state.look;
    // Moonlight: as night falls the shadow-casting light becomes the moon, so trees and buildings throw soft, cool shadows by moonlight
    const mw = THREE.MathUtils.smoothstep(night, 0.3, 0.7);
    sun.target.position.copy(focus);
    tmpDir.copy(dir.y > 0.05 ? dir : tmpUp).lerp(tmpMoon.copy(moon.position).normalize(), mw).normalize();
    sun.position.copy(focus).addScaledVector(tmpDir, 300);
    sun.color.lerp(tmpA.setHex(0x9db8ff), mw); sun.intensity = THREE.MathUtils.lerp(sun.intensity, night * 1.9, mw);
    hemi.color.copy(topCol).lerp(new THREE.Color(0xffffff), 0.5); hemi.intensity = 0.3 + (1 - night) * 0.4 + night * 0.55; // the sky map (below) supplies the rest of the ambient light
    moon.intensity = night * (2.6 - 1.7 * mw); // the shadow light carries most of the moonlight at night; this one adds cool fill
    stars.material.opacity = Math.max(0, night - 0.1) * 1.1;
    clouds.mats.forEach((m) => { m.color.copy(horCol).lerp(new THREE.Color(0xffffff), 0.6 - night * 0.5); });
    return night;
  }

  // Keeps the motion fluid: if frames keep taking too long (a slow phone or a busy laptop), the drawing resolution steps down,
  // and past the second step the sea's ray-marched refraction is switched off, until the page holds a steady pace
  const basePR = Math.min(window.devicePixelRatio, mobile ? 1.6 : 2), LEVELS = [1, 1, 0.82, 0.68, 0.56];
  let shadowTick = 0, fxOn = true, qLevel = 0, slowT = 0, sinceChange = 0, frames = 0;
  function adapt(dt) {
    frames++; sinceChange += dt;
    if (frames < 60) return; // ignore start-up
    slowT = dt > 0.022 ? slowT + dt : Math.max(0, slowT - dt * 0.5);
    if (slowT > 0.8 && qLevel < LEVELS.length - 1 && sinceChange > 1.2) {
      qLevel++; slowT = 0; sinceChange = 0;
      renderer.setPixelRatio(basePR * LEVELS[qLevel]);
      // first the extras go (the sea's ray-marched refraction, the fish, the ripple simulation), then the resolution steps down
      fxOn = qLevel < 1; ocean.uniforms.rmOn.value = fxOn ? 1 : 0; fish.group.visible = fxOn;
      if (LEVELS[qLevel] !== LEVELS[qLevel - 1]) resize();
    }
  }

  /** Draws one frame. film: 0..8, dt: seconds since last frame. */
  function render(film, dt) {
    state.time += dt;
    adapt(dt);
    const night = applySky(film);
    updateEnv(film, !envRT);
    sky.uniforms.time.value = state.time; wind.time.value = state.time;
    ocean.uniforms.time.value = state.time;
    seabed.time.value = state.time;

    const S = THREE.MathUtils.smoothstep;
    const land = 0, legs = 0, fold = 0; // no landing: at the end the gull flies off into the distance
    const away = S(film, 7.62, 7.99), fin = S(film, LAND_FROM, 7.7); // first the island, dock and boat come into view, then the gull leaves
    const u = routeParam(Math.min(film, LAND_FROM));
    const pos = route.curve.getPoint(u);
    const tan = route.curve.getTangent(Math.min(u + 0.0005, 1)).normalize();
    const seaward = new THREE.Vector3().subVectors(perch, ISLANDS[6]).setY(0).normalize();
    // Bank into turns: compare heading with last frame's heading.
    const turn = state.lastTan.x * tan.z - state.lastTan.z * tan.x;
    state.roll = THREE.MathUtils.lerp(state.roll, THREE.MathUtils.clamp(-turn * 40, -0.7, 0.7), 1 - Math.exp(-dt * 5)) * (1 - land);
    state.lastTan.copy(tan);
    const base = pos.clone(); // where the camera stays once the gull heads off
    bird.position.copy(pos);
    if (film > LAND_FROM) { // after Home Port: it drifts on, then slowly crosses over the island and climbs into the sky
      bird.position.addScaledVector(tan, 10 * S(film, LAND_FROM, 7.62));
      if (away > 0) {
        const over = ISLANDS[6].clone().setY(15), sky = ISLANDS[6].clone().addScaledVector(finOut, -170).setY(105);
        const t = away, a1 = bird.position.clone();
        if (t < 0.5) bird.position.copy(a1.lerp(over, t * 2));
        else bird.position.copy(over.lerp(sky, (t - 0.5) * 2)); // steady pace, no stop over the island
      }
      pos.copy(bird.position);
    }
    bird.position.y += Math.sin(state.time * 1.7) * 0.4 * (1 - land);
    bird.lookAt(pos.clone().add(tan));
    bird.rotateZ(state.roll);
    bird.rotateX(-0.55 * legs * (1 - fold)); // flare: nose up, wings braking, just before touchdown
    const cruise = THREE.MathUtils.clamp(0.35 + tan.y * 2.5 + (film < 1 ? 0.3 : 0), 0.08, 1);
    bird.flap(dt, THREE.MathUtils.lerp(cruise, 1, legs), legs, fold);
    if (!filmed && filmGull.ready) useFilmed(true);
    if (!filmed && !birdFallback && filmGull.failed) { birdFallback = true; useFilmed(false); }
    filmGull.group.visible = filmed;
    if (filmed) {
      gullTint.copy(sun.color).multiplyScalar(sun.intensity * 0.3)
        .add(tmpA.copy(hemi.color).multiplyScalar(hemi.intensity * 0.42)).add(tmpB.setRGB(0.55, 0.65, 1).multiplyScalar(moon.intensity * 0.2));
      gullTint.multiplyScalar(1 - night * 0.5);
    }

    // Camera: behind and above the bird; while circling an island, swing out so the island is in shot.
    const local = film - Math.floor(film);
    const near = film >= 7 ? THREE.MathUtils.smoothstep(film - 7, 0, 0.3)
      : film >= 1 ? Math.sin(Math.PI * Math.min(local / 0.55, 1)) : 0;
    const island = film >= 1 ? ISLANDS[Math.min(Math.floor(film), 7) - 1] : null;
    const back = (film < 1 ? 26 : 22) * pull, up = (film < 1 ? 7 : 3.5) * (1 + (pull - 1) * 0.6);
    const want = base.clone().addScaledVector(tan, -back).add(new THREE.Vector3(0, up, 0));
    if (island) {
      const out = new THREE.Vector3().subVectors(base, island).setY(0).normalize();
      want.addScaledVector(out, 18 * near * pull).add(new THREE.Vector3(0, 1.5 * near * pull, 0));
    }
    const lookAt = pos.clone().addScaledVector(tan, 10);
    if (film < 1) lookAt.y += 8 * (1 - film);
    // Opening shot: the gull flies straight at the camera, then the camera swings round behind it
    const facing = film < 1 ? 1 - THREE.MathUtils.smoothstep(film, 0.12, 0.7) : 0;
    if (facing > 0) {
      const flat = tan.clone().setY(0).normalize();
      const dir = flat.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * (1 - facing) + 0.45 * facing);
      const orbit = pos.clone().addScaledVector(dir, THREE.MathUtils.lerp(26, 13, facing) * pull).add(new THREE.Vector3(0, THREE.MathUtils.lerp(7, 3.2, facing) * pull, 0));
      want.lerp(orbit, Math.min(1, facing * 1.6));
      lookAt.lerp(pos.clone().add(new THREE.Vector3(0, 1.5, 0)), facing);
    }
    if (island) lookAt.lerp(island.clone().setY(4), 0.85 * near);
    // Then the camera settles on Home Port with its boat and dock, the gull long gone
    want.lerp(finCam, fin); lookAt.lerp(finLook, fin);
    if (away > 0) lookAt.lerp(pos.clone().lerp(finLook, 0.12), 0.06 * S(away, 0.35, 0.9)); // only the faintest tip up after the gull as it climbs, so the boat stays in view
    const k = 1 - Math.pow(0.008, dt); // a gentle follow: the camera trails the gull and eases through each turn
    state.camPos.lerp(want, k);
    state.look.lerp(lookAt, k);
    camera.position.copy(state.camPos);
    camera.lookAt(state.look);
    if (filmed) filmGull.update(film, dt, camera, bird.position, perchTop, state.roll, gullTint, scene.fog.color, sky.uniforms.sunDir.value, sun.color);

    islands.forEach((g) => g.tick && g.tick(state.time, night));
    // Boats ride the swell: each one rises and falls with the water under it, rocking a little
    floaters.forEach(({ o, base }) => {
      o.getWorldPosition(tmpV);
      const t = state.time, calm = ocean.uniforms.calmAt.value;
      const h = waveHeight(tmpV.x, tmpV.z, t, calm);
      const ahead = waveHeight(tmpV.x + 1.2, tmpV.z, t, calm), side = waveHeight(tmpV.x, tmpV.z + 1.2, t, calm);
      o.position.y = base + h;
      o.rotation.set(Math.atan2(side - h, 1.2) * 0.8, o.rotation.y, -Math.atan2(ahead - h, 1.2) * 0.8);
    });
    // Fish, and the ripple simulation: it sits over the island the gull is nearest, and the gull's low pass and the boats stir it
    fish.focus = bird.position;
    if (fxOn) fish.update(state.time, night);
    { let bi = 0, bd = 1e9; ISLANDS.forEach((c, i) => { const d = Math.hypot(c.x - bird.position.x, c.z - bird.position.z); if (d < bd) { bd = d; bi = i; } });
      if (fxOn) ripples.recentre(ISLANDS[bi].x, ISLANDS[bi].z, renderer); else ripples.recentre(1e7, 1e7, renderer);
      if (fxOn && bird.position.y < 7 && film < 7.6 && Math.random() < dt * 9) ripples.splash(bird.position.x + (Math.random() - 0.5) * 3, bird.position.z + (Math.random() - 0.5) * 3, 0.12 * (1 - bird.position.y / 7), 1.4);
      if (fxOn) floaters.forEach(({ o }) => { if (Math.random() < dt * 1.5) { o.getWorldPosition(tmpV); ripples.splash(tmpV.x + (Math.random() - 0.5) * 1.5, tmpV.z + (Math.random() - 0.5) * 1.5, 0.15, 1.2); } });
      if (fxOn) ripples.step(renderer, dt); }
    clouds.group.children.forEach((c, i) => { c.material.opacity = c.userData.base * (i < 70 ? THREE.MathUtils.clamp(1.4 - film * 1.2, 0, 1) : 1); });
    const bufH = renderer.getDrawingBufferSize(tmpSize).y;
    const du = dust.uniforms;
    du.time.value = state.time; du.sunDir.value.copy(sky.uniforms.sunDir.value); du.sunCol.value.copy(sunCol); du.horCol.value.copy(horCol);
    du.night.value = night; du.cam.value.copy(camera.position); du.scale.value = camera.projectionMatrix.elements[5] * bufH * 0.5;
    du.amount.value = 1 - 0.5 * night;
    const su = shore.uniforms;
    su.time.value = state.time; su.cam.value.copy(camera.position); su.scale.value = du.scale.value; su.night.value = night;
    su.sunDir.value.copy(du.sunDir.value); su.sunCol.value.copy(sunCol); su.horCol.value.copy(horCol);
    // Pass 0: the mirror image for the sea (also draws this frame's shadow map)
    ocean.mesh.position.set(camera.position.x, 0, camera.position.z);
    ocean.mesh.visible = false; dust.points.visible = false; shore.points.visible = false; stars.visible = false; // the water mirrors the moon only, not the stars
    camera.getWorldDirection(reflDir);
    reflCam.position.set(camera.position.x, -camera.position.y, camera.position.z);
    reflUp.set(0, 1, 0).applyQuaternion(camera.quaternion); reflUp.y *= -1; reflCam.up.copy(reflUp);
    reflCam.lookAt(camera.position.x + reflDir.x, -camera.position.y - reflDir.y, camera.position.z + reflDir.z);
    reflCam.projectionMatrix.copy(camera.projectionMatrix); reflCam.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    reflCam.updateMatrixWorld();
    reflVP.multiplyMatrices(reflCam.projectionMatrix, reflCam.matrixWorldInverse);
    ocean.uniforms.reflVP.value.copy(reflVP);
    // the shadow map is redrawn every second frame (every third on phones): the sun barely moves between them
    renderer.shadowMap.needsUpdate = (++shadowTick % (mobile ? 3 : 2)) === 0 || shadowTick < 4;
    lowPlants.forEach((o) => { o.visible = false; });
    renderer.clippingPlanes = [reflPlane];
    renderer.setRenderTarget(refl);
    renderer.render(scene, reflCam);
    lowPlants.forEach((o) => { o.visible = true; });
    renderer.clippingPlanes = []; stars.visible = true;
    // Pass 1: everything except sea, sky and clouds into a texture; pass 2: the full scene
    ocean.mesh.visible = false; sky.mesh.visible = false; clouds.group.visible = false; stars.visible = false; filmGull.group.visible = false;
    // No haze under water (the sea adds its own), so push the fog away for this pass
    const fogNear = scene.fog.near, fogFar = scene.fog.far;
    scene.fog.near = 1e6; scene.fog.far = 2e6;
    dust.points.visible = false; shore.points.visible = false;
    renderer.setRenderTarget(under);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    scene.fog.near = fogNear; scene.fog.far = fogFar;
    ocean.mesh.visible = true; dust.points.visible = true; shore.points.visible = true; sky.mesh.visible = true; clouds.group.visible = true; stars.visible = true; filmGull.group.visible = filmed;
    renderer.setRenderTarget(post.target);
    renderer.render(scene, camera);
    // Where the sun sits on screen, for the light shafts
    const sd = sky.uniforms.sunDir.value;
    const sp = camera.position.clone().addScaledVector(sd, 1000).project(camera);
    const inFront = camera.getWorldDirection(new THREE.Vector3()).dot(sd);
    const onScreen = 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(sp.x), Math.abs(sp.y)), 0.9, 1.6);
    const vis = THREE.MathUtils.smoothstep(inFront, 0.1, 0.5) * onScreen * THREE.MathUtils.smoothstep(sd.y, -0.03, 0.06) * (1 - night);
    post.setSun(sp.x * 0.5 + 0.5, sp.y * 0.5 + 0.5, vis, night, golden);
    post.setMotion(under.depthTexture, camera, 0.12 + near * 0.08); // barely-there of blur as the camera sweeps past an island
    post.finish(dt);
  }

  /** Tells the camera how much room the scene has beside the text card, as a ratio of that width to the screen's height. When there
      is less than an island needs (a narrow desktop window), the camera backs off so the island fits instead of tucking behind the card. */
  function setFit(ratio) {
    const f = ratio > 0 && window.innerWidth >= 900 ? THREE.MathUtils.clamp(Math.pow(0.95 / ratio, 0.8), 1, 1.6) : 1;
    if (Math.abs(f - fitPull) < 0.01) return;
    fitPull = f; pull = pullBase * fitPull; setFinCam();
  }

  /** Shifts the view so the subject sits beside the text panel (x, y as fractions of the screen). */
  function setFrame(x, y) { state.frameX = x; state.frameY = y; applyFrame(); }

  /** Offsets the camera's view by the frame fractions. */
  function applyFrame() {
    const w = window.innerWidth, h = window.innerHeight;
    if (state.frameX || state.frameY) camera.setViewOffset(w, h, -w * state.frameX, -h * state.frameY, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }

  /** Matches the canvas and camera to the window. */
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
    under.setSize(Math.round(buf.x * underScale), Math.round(buf.y * underScale));
    ocean.uniforms.res.value.copy(buf);
    post.setSize(buf.x, buf.y);
    refl.setSize(Math.max(1, Math.round(buf.x * reflScale)), Math.max(1, Math.round(buf.y * reflScale)));
    ocean.uniforms.tRefl.value = refl.texture; ocean.uniforms.reflOn.value = 1;
    ocean.uniforms.tScene.value = under.texture; ocean.uniforms.tDepth.value = under.depthTexture;
    camera.aspect = w / h;
    // Tall screen (a phone held upright): a wider lens and the camera backed off, so the islands fill the width
    // the way they do on a wide screen instead of being cropped to a strip
    camera.fov = w < h ? 88 : 55;
    pullBase = w < h ? THREE.MathUtils.clamp(1 + (h / w - 1) * 0.55, 1, 1.7) : 1;
    pull = pullBase * fitPull; setFinCam();
    applyFrame();
  }
  resize();
  // Shaders compile in parallel in the background (where the browser allows) so the first frame doesn't freeze the page
  const ready = (renderer.compileAsync ? renderer.compileAsync(scene, camera).catch(() => {}) : Promise.resolve()).then(() => new Promise((r) => setTimeout(r, 0)));
  // Everything the tour needs: the models on every island and the gull's clips (or their failure), capped so a slow network never blocks the page for long
  const gullLoaded = new Promise((r) => { const t = setInterval(() => { if (filmGull.allLoaded) { clearInterval(t); r(); } }, 120); });
  const loaded = Promise.race([Promise.all([dressed, gullLoaded]), new Promise((r) => setTimeout(r, 20000))]);
  return { render, resize, setFrame, setFit, ready, loaded, adaptedLevel: post.adaptedLevel };
}
