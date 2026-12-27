// A small shallow-water simulation. The surface height h and its velocity are stored in a pair of
// textures and stepped on the GPU with the wave equation (each point is pulled toward the average of
// its neighbours, and damped), so a splash spreads out as real rings, reflects off the island's shore
// (the mask) and interferes with other rings. The sea shader reads the result as extra surface slope.
// The grid covers a square patch of sea, which re-centres on whichever island the camera is near.
import * as THREE from '../vendor/three.module.min.js';

export function makeRipples(mobile, size = 140) {
  const N = mobile ? 128 : 256;
  const opts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, depthBuffer: false };
  let a = new THREE.WebGLRenderTarget(N, N, opts), b = new THREE.WebGLRenderTarget(N, N, opts);
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const stepMat = new THREE.ShaderMaterial({
    uniforms: { tState: { value: null }, texel: { value: 1 / N }, damp: { value: 0.992 }, drops: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, 0)) }, shift: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tState; uniform float texel, damp; uniform vec4 drops[6]; uniform vec2 shift; varying vec2 vUv;
      void main(){
        vec2 uv = vUv + shift;
        vec2 s = texture2D(tState, uv).xy;               // height, velocity
        float l = texture2D(tState, uv - vec2(texel, 0.)).x, r = texture2D(tState, uv + vec2(texel, 0.)).x;
        float d = texture2D(tState, uv - vec2(0., texel)).x, u = texture2D(tState, uv + vec2(0., texel)).x;
        float vel = s.y + ((l + r + d + u) * .25 - s.x) * 1.0;
        vel *= damp;
        float h = s.x + vel;
        // splashes: a soft dip with a raised rim, so each drop launches a ring
        for (int i = 0; i < 6; i++) {
          vec4 dr = drops[i];
          if (dr.w > 0.) { float q = length(vUv - dr.xy) / dr.z; h -= dr.w * exp(-q * q * 2.5) * (1. - .4 * q * q); }
        }
        // sponge at the edge of the patch so waves leave instead of bouncing back
        vec2 e = abs(vUv - .5) * 2.; float edge = smoothstep(.78, 1., max(e.x, e.y));
        h *= 1. - edge * .25; vel *= 1. - edge * .25;
        gl_FragColor = vec4(h, vel, 0., 1.);
      }`,
    depthTest: false, depthWrite: false,
  });
  const scene = new THREE.Scene(), cam = new THREE.Camera();
  const quad = new THREE.Mesh(quadGeo, stepMat); quad.frustumCulled = false; scene.add(quad);
  const pending = [];
  const center = new THREE.Vector2(1e6, 1e6);
  const uniforms = { tRipple: { value: a.texture }, rippleCenter: { value: center }, rippleSize: { value: size } };
  let acc = 0;

  const api = {
    uniforms, size,
    /** Drops a splash at a world point (x, z): strength 0..1, radius in metres. */
    splash(x, z, strength = 1, radius = 2.2) {
      const u = (x - center.x) / size + 0.5, v = (z - center.y) / size + 0.5;
      if (u < 0.03 || u > 0.97 || v < 0.03 || v > 0.97) return;
      pending.push(new THREE.Vector4(u, v, radius / size, strength * 0.05));
    },
    /** Moves the patch to a new centre (clears it). */
    recentre(x, z, renderer) {
      if (center.x === x && center.y === z) return;
      center.set(x, z);
      const prev = renderer.getRenderTarget();
      [a, b].forEach((t) => { renderer.setRenderTarget(t); renderer.setClearColor(0x000000, 1); renderer.clear(true, false, false); });
      renderer.setRenderTarget(prev);
      pending.length = 0;
    },
    /** Steps the simulation at a fixed 60 Hz inside the frame time dt. */
    step(renderer, dt) {
      acc = Math.min(acc + dt, 1 / 20);
      const prevT = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha();
      let n = 0;
      while (acc >= 1 / 60 && n < 2) {
        acc -= 1 / 60; n++;
        const dr = stepMat.uniforms.drops.value;
        for (let i = 0; i < 6; i++) dr[i].set(0, 0, 1, 0);
        for (let i = 0; i < 6 && pending.length; i++) dr[i].copy(pending.shift());
        stepMat.uniforms.tState.value = a.texture;
        renderer.setRenderTarget(b); renderer.render(scene, cam);
        const t = a; a = b; b = t;
      }
      renderer.setRenderTarget(prevT); renderer.setClearColor(prevClear, prevA);
      uniforms.tRipple.value = a.texture;
    },
  };
  return api;
}
