// The filmed gull: a real gull cut out of the AI video clip, drawn on a card that always faces the
// camera and flies the same route as the 3D bird. Each clip frame holds the colour on its left half
// and the cut-out mask on its right half, so it plays on every phone (no transparent video needed).
// Three clips: the gull flying at the camera (loop), flying away from it (loop), and one take for the
// turn at the start and the landing at the end, which the scroll scrubs through.
import * as THREE from '../vendor/three.module.min.js';

const FPS = 24;
/* Where the turn and the landing sit in the scrubbed take (frame numbers) */
const TURN = [0, 48], LAND = [49, 77, 148]; // the take holds only these frames (turn, then landing)
/* How far up the card the gull's feet are once it stands on the post (fraction of the card) */
const FEET = 0.26;

/** Starts loading a clip into a video element. */
function loadVideo(v, src, loop) {
  Object.assign(v, { muted: true, playsInline: true, loop, preload: 'auto', crossOrigin: 'anonymous' });
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  v.src = src; v.load();
}

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';
const FS = `uniform sampler2D map; uniform vec3 tint, haze, sunCol; uniform float opacity, sunSide, grounded; uniform vec2 px; varying vec2 vUv;
  vec4 tap(vec2 o){
    float x = clamp(vUv.x + o.x, .002, .998) * .5, y = clamp(vUv.y + o.y, .002, .998);
    return vec4(texture2D(map, vec2(x, y)).rgb, texture2D(map, vec2(x + .5, y)).r);
  }
  void main(){
    vec4 c0 = tap(vec2(0.));
    // Matte: blur it a hair and pull the edge in, so the cut-out has no hard rim or bright fringe
    vec4 n1 = tap(vec2(px.x, 0.)), n2 = tap(vec2(-px.x, 0.)), n3 = tap(vec2(0., px.y)), n4 = tap(vec2(0., -px.y));
    float am = (c0.a * 2. + n1.a + n2.a + n3.a + n4.a) / 6.;
    float a = smoothstep(.28, .92, am);
    // Edge colour: the clip's own backdrop bleeds into edge pixels; use the colour of the bird's inner pixels instead
    vec3 inner = (c0.rgb * c0.a * c0.a + n1.rgb * n1.a * n1.a + n2.rgb * n2.a * n2.a + n3.rgb * n3.a * n3.a + n4.rgb * n4.a * n4.a)
      / max(.0001, c0.a * c0.a + n1.a * n1.a + n2.a * n2.a + n3.a * n3.a + n4.a * n4.a);
    vec3 c = mix(c0.rgb, inner, 1. - smoothstep(.55, 1., am));
    c = pow(c, vec3(2.2)); // the clip is sRGB; the scene is drawn in linear light
    float l = dot(c, vec3(.2126, .7152, .0722));
    // Grade to the scene: calmer contrast and saturation, blacks lifted to the air's colour, whites capped
    c = mix(c, vec3(l), .16);
    c = c * (1. - .12 * smoothstep(.5, 1., l)) + haze * .07 * (1. - l);
    c *= tint;
    // Light from the sun's side of the card, shade on the far side (the clip is lit flat)
    float side = (vUv.x - .5) * sunSide;
    c *= 1. + side * .55;
    c += sunCol * max(0., side) * .05 * smoothstep(.3, .9, l);
    // Underside: sky light above, warm bounce from the boards below, and a little occlusion where it stands
    c *= mix(1., .62 + .38 * smoothstep(.12, .42, vUv.y), grounded);
    c = mix(c, haze * l * 1.1, .12);
    // Feather the outer edge a touch more where it meets the air
    gl_FragColor = vec4(c, a * opacity);
  }`;

const SHADOW_FS = `uniform sampler2D map; uniform float opacity, radius; uniform vec3 centre; uniform vec2 px; varying vec2 vUv; varying vec3 vW;
  float m(vec2 o){ float x = clamp(vUv.x + o.x, .002, .998) * .5 + .5; return texture2D(map, vec2(x, clamp(vUv.y + o.y, .002, .998))).r; }
  void main(){
    // A soft, blurred silhouette of the gull, laid on the boards and fading with distance from the feet
    float a = m(vec2(0.)) * .28;
    for (int i = 0; i < 8; i++) { float t = float(i) * .785; vec2 o = vec2(cos(t), sin(t)) * px * 5.; a += m(o) * .09; a += m(o * 2.) * .0; }
    float d = length(vW.xz - centre.xz);
    a *= (1. - smoothstep(radius * .55, radius, d)) * (1. - vUv.y * .55);
    gl_FragColor = vec4(0., 0., 0., a * opacity);
  }`;
const SHADOW_VS = 'varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }';

/** Creates the filmed gull. Add .group to the scene; call update(...) every frame. */
export function createFilmGull() {
  const group = new THREE.Group();
  const tint = { value: new THREE.Color(1, 1, 1) }, haze = { value: new THREE.Color(0.8, 0.8, 0.8) };
  const sunCol = { value: new THREE.Color(1, 1, 1) }, sunSide = { value: 0 }, grounded = { value: 0 }, px = { value: new THREE.Vector2(1 / 640, 1 / 640) };
  // The gull flying at the camera is on screen first, so its clip loads first; the other two start
  // once it has arrived, so they don't compete with it (or with the islands) for a slow connection.
  const clips = ['front', 'rear', 'scrub'].map((name) => {
    const video = document.createElement('video');
    const tex = new THREE.VideoTexture(video);
    tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false,
      uniforms: { map: { value: tex }, tint, haze, sunCol, sunSide, grounded, px, opacity: { value: 0 } },
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.renderOrder = 2; mesh.frustumCulled = false; group.add(mesh);
    const c = { name, video, tex, mat, mesh, ok: false, failed: false, playing: false, clock: 0 };
    video.addEventListener('loadeddata', () => { c.ok = true; });
    video.addEventListener('error', () => { c.failed = true; });
    c.start = () => { if (!c.started) { c.started = true; loadVideo(video, `clips/gull-${name}.mp4`, name !== 'scrub'); } };
    return c;
  });
  const [front, rear, scrub] = clips;
  // The gull's own shadow once it stands: its silhouette laid on the boards, away from the sun, plus a small dark spot under the feet
  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  const shadowMat = new THREE.ShaderMaterial({
    vertexShader: SHADOW_VS, fragmentShader: SHADOW_FS, transparent: true, depthWrite: false,
    uniforms: { map: { value: scrub.tex }, opacity: { value: 0 }, radius: { value: 0.5 }, centre: { value: new THREE.Vector3() }, px },
  });
  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.rotation.order = 'YXZ'; shadow.rotation.x = -Math.PI / 2; shadow.renderOrder = 1.5; shadow.frustumCulled = false; group.add(shadow);
  const spotTex = (() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64; const x = cv.getContext('2d');
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(0,0,0,.8)'); gr.addColorStop(.5, 'rgba(0,0,0,.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(cv);
  })();
  const spot = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: spotTex, transparent: true, depthWrite: false, opacity: 0 }));
  spot.rotation.x = -Math.PI / 2; spot.renderOrder = 1.4; group.add(spot);
  front.start();
  front.video.addEventListener('loadeddata', () => { rear.start(); scrub.start(); }, { once: true });
  setTimeout(() => clips.forEach((c) => c.start()), 8000); // in any case, don't wait forever

  /** Starts a looping clip; if the phone refuses (Low Power Mode), steps through it by hand instead. */
  function runLoop(c, dt) {
    if (!c.ok) return;
    if (!c.playing && !c.manual) {
      c.playing = true;
      c.video.play().catch(() => { c.manual = true; });
    }
    if (c.manual && c.video.duration) {
      c.clock = (c.clock + dt) % c.video.duration;
      if (!c.video.seeking) c.video.currentTime = c.clock;
    }
  }
  function pauseLoop(c) { if (c.playing && !c.video.paused) { c.video.pause(); c.playing = false; } }
  /** Moves the scrubbed take to a frame, without piling up seeks. */
  function seek(frame) {
    if (!scrub.ok || !scrub.video.duration) return;
    const t = Math.min(scrub.video.duration - 0.02, (frame + 0.5) / FPS);
    if (!scrub.video.seeking && Math.abs(scrub.video.currentTime - t) > 0.5 / FPS) scrub.video.currentTime = t;
  }

  const S = THREE.MathUtils.smoothstep, L = THREE.MathUtils.lerp;
  let appear = 0;
  const tmp = new THREE.Vector3(), right = new THREE.Vector3(), shDir = new THREE.Vector3();

  return {
    group,
    /** True once the clips are loading fine (until then the 3D bird stays in view). */
    get ready() { return front.ok && !front.failed; },
    get failed() { return front.failed; },
    /**
     * Places and plays the gull. pos: where the bird is; perchTop: the top of the landing post;
     * film: the scroll position; roll: banking; tintColor: light on the bird; hazeColor: the air around it.
     */
    update(film, dt, camera, pos, perchTop, roll, tintColor, hazeColor, sunDir, sunColor) {
      tint.value.copy(tintColor);
      if (sunColor) sunCol.value.copy(sunColor);
      if (sunDir) { // which side of the card the sun is on, from the camera's point of view
        right.setFromMatrixColumn(camera.matrixWorld, 0); sunSide.value = THREE.MathUtils.clamp(sunDir.dot(right), -1, 1);
      }
      if (scrub.video.videoWidth) px.value.set(1 / (scrub.video.videoWidth * 0.5), 1 / scrub.video.videoHeight);
      if (hazeColor) haze.value.copy(hazeColor);
      // How much of each clip shows
      const turnIn = S(film, 0.1, 0.14), turnOut = S(film, 0.68, 0.74);
      const landIn = S(film, 7.38, 7.42);
      let wFront = 1 - turnIn;
      let wScrub = Math.max(turnIn * (1 - turnOut), landIn);
      let wRear = Math.max(0, 1 - wFront - wScrub);
      // A clip still loading on a slow connection: the nearest one that has arrived stands in for it
      if (!scrub.ok) { if (rear.ok && film > 0.5) wRear += wScrub; else wFront += wScrub; wScrub = 0; }
      if (!rear.ok) { wFront += wRear; wRear = 0; }
      appear = Math.min(1, appear + dt / 0.8); // the gull fades in the first time it's shown
      // Which frame of the take
      if (film < 1) seek(L(TURN[0], TURN[1], S(film, 0.12, 0.7)));
      else if (film >= 7.38) {
        const f = film < 7.86 ? L(LAND[0], LAND[1], (film - 7.38) / 0.48) : L(LAND[1], LAND[2], Math.min(1, (film - 7.86) / 0.13));
        seek(f);
      }
      if (wFront > 0.001) runLoop(front, dt); else pauseLoop(front);
      if (wRear > 0.001) runLoop(rear, dt); else pauseLoop(rear);
      // Card size: a gull with spread wings fills most of its card; standing, the card is smaller
      const standing = S(film, 7.8, 7.95);
      // (standing it is about a third of the dock's width, a herring gull's size)
      const size = L(L(13, 9, S(film, 7.4, 7.8)), 3.6, standing);
      // Touchdown settle: as the wings fold it dips a touch onto its feet, springs back, and rests
      const x = Math.min(1, Math.max(0, (film - 7.86) / 0.14));
      const settle = Math.sin(x * Math.PI * 3) * Math.exp(-x * 3.2) * (1 - S(x, 0.8, 1)) * standing;
      const squash = 1 - settle * 0.045, dip = -settle * 0.035 * size;
      grounded.value = standing;
      // Its shadow: the silhouette falls away from the sun, short when the sun is high, long when low
      const sd = sunDir || shDir.set(0.3, 0.4, -0.8);
      shDir.set(-sd.x, 0, -sd.z); if (shDir.lengthSq() < 1e-4) shDir.set(0, 0, 1); shDir.normalize();
      const sunH = Math.max(0.15, Math.min(1, sd.y)), len = size * 0.62 * THREE.MathUtils.clamp(0.28 / sunH, 0.25, 0.9);
      shadow.scale.set(size * 0.8, len, 1);
      shadow.rotation.y = Math.atan2(-shDir.x, -shDir.z);
      shadow.position.copy(perchTop).addScaledVector(shDir, len * 0.5 - 0.0).add(tmp.set(0, 0.035, 0));
      shadow.position.addScaledVector(shDir, -(len * (FEET / (1 - FEET)) * 0)); // feet sit at the card's base
      shadowMat.uniforms.centre.value.copy(perchTop); shadowMat.uniforms.radius.value = 0.62;
      shadowMat.uniforms.opacity.value = standing * 0.6 * appear * (scrub.mesh.visible ? 1 : 0);
      spot.position.copy(perchTop).add(tmp.set(0, 0.04, 0)); spot.scale.set(0.5, 0.42, 1);
      spot.material.opacity = standing * 0.5 * appear;
      clips.forEach((c, i) => {
        const w = [wFront, wRear, wScrub][i];
        c.mat.uniforms.opacity.value = w * appear;
        c.mesh.visible = w > 0.001;
        if (c.mesh.visible && c.video.readyState >= 2) c.tex.needsUpdate = true;
        c.mesh.quaternion.copy(camera.quaternion);
        c.mesh.rotateZ(-roll * 0.6);
        c.mesh.scale.set(size, size * (standing > 0 ? squash : 1), 1);
        // Flying: card centred on the bird. Standing: feet on the post top.
        c.mesh.position.copy(pos);
        if (standing > 0) {
          tmp.copy(perchTop).add(new THREE.Vector3(0, (0.5 - FEET) * size * (squash) + dip, 0));
          c.mesh.position.lerp(tmp, standing);
        }
      });
    },
  };
}
