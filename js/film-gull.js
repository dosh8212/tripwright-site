// The filmed gull: a real gull cut out of the AI video clip, drawn on a card that always faces the
// camera and flies the same route as the 3D bird. Each clip frame holds the colour on its left half
// and the cut-out mask on its right half, so it plays on every phone (no transparent video needed).
// Three clips: the gull flying at the camera (loop), flying away from it (loop), and one take for the
// turn at the start and the landing at the end, which the scroll scrubs through.
import * as THREE from '../vendor/three.module.min.js';

const FPS = 24;
/* Where the turn and the landing sit in the scrubbed take (frame numbers) */
const TURN = [0, 71]; // the scrubbed take: the gull flying at the camera, then banking away into the turn (72 frames)

/** Starts loading a clip into a video element. */
function loadVideo(v, src, loop) {
  Object.assign(v, { muted: true, playsInline: true, loop, preload: 'auto', crossOrigin: 'anonymous' });
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  v.src = src; v.load();
}

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';
const FS = `uniform sampler2D map; uniform vec3 tint, haze, sunCol; uniform float opacity, sunSide; uniform vec2 px; varying vec2 vUv;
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
    // A little shade on the belly (sky above, sea below)
    c *= .84 + .16 * smoothstep(.1, .6, vUv.y);
    c = mix(c, haze * l * 1.1, .12);
    // Feather the outer edge a touch more where it meets the air
    gl_FragColor = vec4(c, a * opacity);
  }`;

/** Creates the filmed gull. Add .group to the scene; call update(...) every frame. */
export function createFilmGull() {
  const group = new THREE.Group();
  const tint = { value: new THREE.Color(1, 1, 1) }, haze = { value: new THREE.Color(0.8, 0.8, 0.8) };
  const sunCol = { value: new THREE.Color(1, 1, 1) }, sunSide = { value: 0 }, px = { value: new THREE.Vector2(1 / 640, 1 / 640) };
  // The gull flying at the camera is on screen first, so its clip loads first; the other two start
  // once it has arrived, so they don't compete with it (or with the islands) for a slow connection.
  const clips = ['front', 'rear', 'scrub'].map((name) => {
    const video = document.createElement('video');
    const tex = new THREE.VideoTexture(video);
    tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false,
      uniforms: { map: { value: tex }, tint, haze, sunCol, sunSide, px, opacity: { value: 0 } },
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.renderOrder = 2; mesh.frustumCulled = false; group.add(mesh);
    const c = { name, video, tex, mat, mesh, ok: false, failed: false, playing: false, clock: 0 };
    video.addEventListener('loadeddata', () => { c.ok = true; });
    video.addEventListener('error', () => { c.failed = true; });
    video.addEventListener('ended', () => { c.done = true; });
    c.start = () => { if (!c.started) { c.started = true; loadVideo(video, `clips/gull-${name}.mp4`, name === 'rear'); } }; // only the flying-away clip loops: the opening clip plays once (flapping, easing into a glide) and holds
    return c;
  });
  const generatedLoaded = false;
  const [front, rear, scrub] = clips;
  front.start();
  front.video.addEventListener('loadeddata', () => { rear.start(); scrub.start(); }, { once: true });
  setTimeout(() => clips.forEach((c) => c.start()), 8000); // in any case, don't wait forever

  /** Starts a looping clip; if the phone refuses (Low Power Mode), steps through it by hand instead. */
  function runLoop(c, dt) {
    if (!c.ok) return;
    const once = c === front; // plays through once, then holds its last frame (the glide)
    if (!c.playing && !c.manual && !c.done) {
      c.playing = true;
      c.video.play().catch(() => { c.manual = true; });
    }
    if (c.manual && c.video.duration) {
      c.clock = once ? Math.min(c.clock + dt, c.video.duration - 0.04) : (c.clock + dt) % c.video.duration;
      if (once && c.clock >= c.video.duration - 0.05) c.done = true;
      if (!c.video.seeking) c.video.currentTime = c.clock;
    }
  }
  /** Back to the start of the opening shot (when the page is scrolled back to the top). */
  function replayFront() { front.done = false; front.clock = 0; front.playing = false; front.video.pause(); front.video.currentTime = 0; }
  function pauseLoop(c) { if (c.playing && !c.video.paused) { c.video.pause(); c.playing = false; } }
  /** Moves the scrubbed take to a frame, without piling up seeks. */
  function seek(frame) {
    if (!scrub.ok || !scrub.video.duration) return;
    const t = Math.min(scrub.video.duration - 0.02, (frame + 0.5) / FPS);
    if (!scrub.video.seeking && Math.abs(scrub.video.currentTime - t) > 0.5 / FPS) scrub.video.currentTime = t;
  }

  const S = THREE.MathUtils.smoothstep, L = THREE.MathUtils.lerp;
  let appear = 0, swayT = 0, scrubPos = 0; // scrubPos: the frame of the turn on screen, which chases the scroll at a gentle speed
  const tmp = new THREE.Vector3(), right = new THREE.Vector3(), shDir = new THREE.Vector3();

  return {
    group,
    /** True once the clips are loading fine (until then the 3D bird stays in view). */
    get ready() { return front.ok && !front.failed; },
    get failed() { return front.failed; },
    /** True once every clip has loaded (or given up), so the tour never starts on a half-loaded gull. */
    get allLoaded() { return generatedLoaded || clips.every((c) => c.ok || c.failed); },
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
      // The turn only starts once the opening clip has finished flapping and settled into its glide, so the hand-over
      // between the two clips happens on the same pose. (A fast scroller isn't held back past the first island.)
      if (film < 0.03 && front.done) { replayFront(); scrubPos = 0; }
      const frontGate = !front.ok || front.failed ? 1 : Math.max(front.done ? 1 : 0, S(film, 0.85, 0.95));
      const turnIn = S(film, 0.1, 0.14) * frontGate, turnOut = S(film, 0.9, 0.98);
      let wFront = 1 - turnIn;
      let wScrub = turnIn * (1 - turnOut);
      let wRear = Math.max(0, 1 - wFront - wScrub);
      // A clip still loading on a slow connection: the nearest one that has arrived stands in for it
      if (!scrub.ok) { if (rear.ok && film > 0.5) wRear += wScrub; else wFront += wScrub; wScrub = 0; }
      if (!rear.ok) { wFront += wRear; wRear = 0; }
      appear = Math.min(1, appear + dt / 0.8); // the gull fades in the first time it's shown
      // Which frame of the take
      // The bank is spread over the whole approach to the first island, and the frame on screen never advances faster
      // than about half the footage's own speed, however quickly the page is scrolled: slow and graceful
      if (film < 1.05) {
        const target = L(TURN[0], TURN[1], S(film, 0.12, 0.9)), maxStep = 12 * dt;
        scrubPos += Math.max(-maxStep * 2, Math.min(maxStep, target - scrubPos));
        seek(scrubPos);
      }
      if (wFront > 0.001) runLoop(front, dt); else pauseLoop(front);
      if (wRear > 0.001) runLoop(rear, dt); else pauseLoop(rear);
      // Card size: the gull with spread wings fills most of its card; it eases off the screen at the end
      const size = L(13, 9, S(film, 7.4, 7.8));
      const fade = 1 - S(film, 7.93, 7.995); // lost in the haze far away
      clips.forEach((c, i) => {
        const w = [wFront, wRear, wScrub][i];
        c.mat.uniforms.opacity.value = w * appear * fade;
        c.mesh.visible = w > 0.001;
        if (c.mesh.visible && c.video.readyState >= 2) c.tex.needsUpdate = true;
        c.mesh.quaternion.copy(camera.quaternion);
        c.mesh.rotateZ(-roll * 0.6);
        c.mesh.scale.setScalar(size);
        c.mesh.position.copy(pos);
        // While it holds the glide, the gull drifts a little: a slow bob and a gentle roll, fading as the turn begins
        if (i === 0 && front.done) {
          swayT += dt;
          const k = (1 - S(film, 0.1, 0.14)) * size / 13;
          c.mesh.rotateZ(Math.sin(swayT * 0.8) * 0.03 * k);
          c.mesh.translateY(Math.sin(swayT * 1.1) * 0.14 * k);
        }
      });
    },
  };
}
