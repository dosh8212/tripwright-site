// The filmed gull: a real gull cut out of the AI video clip, drawn on a card that always faces the
// camera and flies the same route as the 3D bird. Each clip frame holds the colour on its left half
// and the cut-out mask on its right half, so it plays on every phone (no transparent video needed).
// Three clips: the gull flying at the camera (loop), flying away from it (loop), and one take for the
// turn at the start and the landing at the end, which the scroll scrubs through.
import * as THREE from '../vendor/three.module.min.js';

const FPS = 24;
/* Where the turn and the landing sit in the scrubbed take (frame numbers) */
const TURN = [38, 86], LAND = [140, 168, 239];
/* How far up the card the gull's feet are once it stands on the post (fraction of the card) */
const FEET = 0.26;

function makeVideo(src, loop) {
  const v = document.createElement('video');
  Object.assign(v, { muted: true, playsInline: true, loop, preload: 'auto', crossOrigin: 'anonymous' });
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  v.src = src; v.load();
  return v;
}

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }';
const FS = `uniform sampler2D map; uniform vec3 tint; uniform float opacity; varying vec2 vUv;
  void main(){
    float x = clamp(vUv.x, .002, .998) * .5;
    vec3 c = texture2D(map, vec2(x, vUv.y)).rgb;
    float a = texture2D(map, vec2(x + .5, vUv.y)).r;
    a = smoothstep(.04, .96, a);
    c = pow(c, vec3(2.2)) * tint; // the clip is sRGB; the scene is drawn in linear light
    gl_FragColor = vec4(c, a * opacity);
  }`;

/** Creates the filmed gull. Add .group to the scene; call update(...) every frame. */
export function createFilmGull() {
  const group = new THREE.Group();
  const tint = { value: new THREE.Color(1, 1, 1) };
  const clips = ['front', 'rear', 'scrub'].map((name) => {
    const video = makeVideo(`clips/gull-${name}.mp4`, name !== 'scrub');
    const tex = new THREE.VideoTexture(video);
    tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false,
      uniforms: { map: { value: tex }, tint, opacity: { value: 0 } },
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.renderOrder = 2; mesh.frustumCulled = false; group.add(mesh);
    const c = { name, video, tex, mat, mesh, ok: false, failed: false, playing: false, clock: 0 };
    video.addEventListener('loadeddata', () => { c.ok = true; });
    video.addEventListener('error', () => { c.failed = true; });
    return c;
  });
  const [front, rear, scrub] = clips;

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
  const tmp = new THREE.Vector3();

  return {
    group,
    /** True once the clips are loading fine (until then the 3D bird stays in view). */
    get ready() { return clips.every((c) => c.ok) && !clips.some((c) => c.failed); },
    get failed() { return clips.some((c) => c.failed); },
    /**
     * Places and plays the gull. pos: where the bird is; perchTop: the top of the landing post;
     * film: the scroll position; roll: banking; tintColor: light on the bird.
     */
    update(film, dt, camera, pos, perchTop, roll, tintColor) {
      tint.value.copy(tintColor);
      // How much of each clip shows
      const turnIn = S(film, 0.1, 0.14), turnOut = S(film, 0.68, 0.74);
      const landIn = S(film, 7.38, 7.42);
      const wFront = 1 - turnIn;
      const wScrub = Math.max(turnIn * (1 - turnOut), landIn);
      const wRear = Math.max(0, 1 - wFront - wScrub);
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
      const size = L(L(13, 9, S(film, 7.4, 7.8)), 5, standing);
      clips.forEach((c, i) => {
        const w = [wFront, wRear, wScrub][i];
        c.mat.uniforms.opacity.value = w;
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
