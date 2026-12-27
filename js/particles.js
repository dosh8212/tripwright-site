// Floating particles: pollen and dust motes that glow when the sun shines through them, and low drifting
// sea mist. They live in a box around the camera and wrap round as it moves, so they are always near.
import * as THREE from '../vendor/three.module.min.js';

export function makeParticles(mobile) {
  const n = mobile ? 380 : 900;
  const base = new Float32Array(n * 3), seed = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const mist = i % 5 === 0;
    base.set([Math.random(), mist ? Math.random() * 0.06 : 0.02 + Math.random() * 0.5, Math.random()], i * 3);
    seed.set([Math.random(), Math.random(), Math.random(), mist ? 1 : 0], i * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(base, 3));
  g.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
  const uniforms = {
    time: { value: 0 }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color() }, horCol: { value: new THREE.Color() },
    night: { value: 0 }, cam: { value: new THREE.Vector3() }, scale: { value: 600 }, amount: { value: 1 },
  };
  const BOX = new THREE.Vector3(90, 34, 90);
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float time, scale; uniform vec3 cam, sunDir; uniform float night, amount;
      attribute vec4 seed; varying float vA; varying float vKind; varying float vLit;
      void main(){
        vec3 box = vec3(${BOX.x.toFixed(1)}, ${BOX.y.toFixed(1)}, ${BOX.z.toFixed(1)});
        vKind = seed.w;
        // slow drift on the breeze, with a little wobble of its own
        vec3 drift = vec3(.55 + seed.x * .5, .05 + seed.y * .12, .2 + seed.z * .3) * (vKind > .5 ? 1.8 : 1.) * time;
        vec3 wob = vec3(sin(time * .6 + seed.x * 40.), sin(time * .5 + seed.y * 40.) * .6, cos(time * .55 + seed.z * 40.)) * .7;
        vec3 p = position * box + drift + wob;
        // wrap round the camera (sideways always; up and down only for motes, mist hugs the sea)
        vec3 rel = mod(p - cam + box * .5, box) - box * .5;
        vec3 wp = cam + rel;
        if (vKind > .5) { wp.y = .5 + position.y * 30. + sin(time * .3 + seed.x * 30.) * .25; rel.y = 0.; }
        else wp.y = max(wp.y, .6);
        vec4 mv = viewMatrix * vec4(wp, 1.);
        gl_Position = projectionMatrix * mv;
        float d = -mv.z;
        float size = vKind > .5 ? 26. + seed.y * 22. : 1.6 + seed.y * 2.4;
        gl_PointSize = clamp(size * scale / max(d, 1.), 1.5, vKind > .5 ? 90. : 14.);
        vec3 toP = normalize(wp - cam);
        // brightest when looking toward the sun (light scattered forward)
        float fwd = pow(max(dot(toP, sunDir), 0.), 3.);
        vLit = (.25 + fwd * 1.6) * (1. - night * .85) * smoothstep(-.05, .2, sunDir.y);
        float edge = 1. - smoothstep(.35, .5, max(max(abs(rel.x) / box.x, abs(rel.z) / box.z), abs(rel.y) / box.y));
        float near = smoothstep(1.5, 6., d);
        float tw = .6 + .4 * sin(time * (1.5 + seed.z * 3.) + seed.x * 60.);
        vA = edge * near * (vKind > .5 ? .09 : .55 * tw) * amount;
        if (mv.z > 0.) vA = 0.;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 sunCol, horCol; varying float vA, vKind, vLit;
      void main(){
        vec2 q = gl_PointCoord * 2. - 1.;
        float r = dot(q, q);
        if (r > 1.) discard;
        float soft = vKind > .5 ? pow(1. - r, 1.6) : pow(1. - r, 2.4);
        vec3 c = mix(vec3(1., .96, .85), sunCol, .5) * vLit + horCol * .12;
        gl_FragColor = vec4(c * soft * vA, soft * vA);
      }`,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  return { points, uniforms };
}
