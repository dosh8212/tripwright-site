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
const FS = `uniform sampler2D map; uniform vec3 tint, haze; uniform float opacity; varying vec2 vUv;
  void main(){
    float x = clamp(vUv.x, .002, .998) * .5;
    vec3 c = texture2D(map, vec2(x, vUv.y)).rgb;
    float a = texture2D(map, vec2(x + .5, vUv.y)).r;
    a = smoothstep(.04, .96, a);
    c = pow(c, vec3(2.2)) * tint; // the clip is sRGB; the scene is drawn in linear light
    // Sit it in the scene's air: soften the clip's contrast a touch and let the sky's haze in
    float l = dot(c, vec3(.2126, .7152, .0722));
    c = mix(c, vec3(l), .12);
    c = mix(c, haze, .1);
    gl_FragColor = vec4(c, a * opacity);
  }`;

/** Creates the filmed gull. Add .group to the scene; call update(...) every frame. */
export function createFilmGull() {
  const group = new THREE.Group();
  const tint = { value: new THREE.Color(1, 1, 1) }, haze = { value: new THREE.Color(0.8, 0.8, 0.8) };
  // The gull flying at the camera is on screen first, so its clip loads first; the other two start
  // once it has arrived, so they don't compete with it (or with the islands) for a slow connection.
  const clips = ['front', 'rear', 'scrub'].map((name) => {
    const video = document.createElement('video');
    const tex = new THREE.VideoTexture(video);
    tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false,
      uniforms: { map: { value: tex }, tint, haze, opacity: { value: 0 } },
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
  // A soft contact shadow on the post top once the gull stands, so it rests on the wood instead of floating
  const shadowTex = (() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64; const x = cv.getContext('2d');
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(0,0,0,.75)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(cv);
  })();
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0 }));
  shadow.rotation.x = -Math.PI / 2; shadow.renderOrder = 1.5; group.add(shadow);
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
  const tmp = new THREE.Vector3();

  return {
    group,
    /** True once the clips are loading fine (until then the 3D bird stays in view). */
    get ready() { return front.ok && !front.failed; },
    get failed() { return front.failed; },
    /**
     * Places and plays the gull. pos: where the bird is; perchTop: the top of the landing post;
     * film: the scroll position; roll: banking; tintColor: light on the bird; hazeColor: the air around it.
     */
    update(film, dt, camera, pos, perchTop, roll, tintColor, hazeColor) {
      tint.value.copy(tintColor);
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
      shadow.position.copy(perchTop).add(tmp.set(0, 0.03, 0)); shadow.scale.set(0.62, 0.5, 1); // the post is 0.5 across
      shadow.material.opacity = standing * 0.55 * appear;
      clips.forEach((c, i) => {
        const w = [wFront, wRear, wScrub][i];
        c.mat.uniforms.opacity.value = w * appear;
        c.mesh.visible = w > 0.001;
        if (c.mesh.visible && c.video.readyState >= 2) c.tex.needsUpdate = true;
        c.mesh.quaternion.copy(camera.quaternion);
        c.mesh.rotateZ(-roll * 0.6);
        c.mesh.scale.setScalar(size);
        // Flying: card centred on the bird. Standing: feet on the post top.
        c.mesh.position.copy(pos);
        if (standing > 0) {
          tmp.copy(perchTop).add(new THREE.Vector3(0, (0.5 - FEET) * size, 0));
          c.mesh.position.lerp(tmp, standing);
        }
      });
    },
  };
}
