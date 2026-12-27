// Film look for the 3D world, applied after the scene is drawn: a soft glow (bloom) around the sun
// and the glitter on the water, light shafts streaming from the sun past clouds and islands, filmic
// tone mapping, a gentle warm/teal colour grade, a vignette and fine grain.
// The scene is drawn in high dynamic range into a texture; everything here works from that.
import * as THREE from '../vendor/three.module.min.js';

const QUAD_VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

function pass(fragmentShader, uniforms) {
  return new THREE.ShaderMaterial({ vertexShader: QUAD_VS, fragmentShader, uniforms, depthTest: false, depthWrite: false });
}

/** Creates the post-processing chain. Call render(renderer, drawScene) each frame. */
export function createPost(renderer, mobile) {
  const opts = { type: THREE.HalfFloatType, depthBuffer: false };
  const hdr = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: mobile ? 2 : 4 });
  const bright = new THREE.WebGLRenderTarget(4, 4, opts);  // 1/4 size: the brightest parts
  const blurA = new THREE.WebGLRenderTarget(4, 4, opts), blurB = new THREE.WebGLRenderTarget(4, 4, opts);
  const wideA = new THREE.WebGLRenderTarget(4, 4, opts), wideB = new THREE.WebGLRenderTarget(4, 4, opts); // 1/8 size
  const rays = new THREE.WebGLRenderTarget(4, 4, opts);
  const motion = new THREE.WebGLRenderTarget(4, 4, opts); // the scene after ambient occlusion and motion blur

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const scene = new THREE.Scene(); scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const brightMat = pass(`uniform sampler2D tSrc; uniform vec2 texel; varying vec2 vUv;
    void main(){
      vec3 c = vec3(0.);
      for (int i = 0; i < 4; i++) { vec2 o = vec2(i == 1 || i == 3 ? 1. : -1., i >= 2 ? 1. : -1.) * texel; c += texture2D(tSrc, vUv + o).rgb; }
      c *= .25;
      float l = dot(c, vec3(.2126, .7152, .0722));
      gl_FragColor = vec4(c * smoothstep(.9, 1.8, l), 1.);
    }`, { tSrc: { value: null }, texel: { value: new THREE.Vector2() } });

  const blurMat = pass(`uniform sampler2D tSrc; uniform vec2 dir; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tSrc, vUv).rgb * .227;
      c += (texture2D(tSrc, vUv + dir * 1.385).rgb + texture2D(tSrc, vUv - dir * 1.385).rgb) * .316;
      c += (texture2D(tSrc, vUv + dir * 3.231).rgb + texture2D(tSrc, vUv - dir * 3.231).rgb) * .07;
      gl_FragColor = vec4(c, 1.);
    }`, { tSrc: { value: null }, dir: { value: new THREE.Vector2() } });

  // Light shafts: blur the bright pass outward from the sun's position on screen
  const raysMat = pass(`uniform sampler2D tSrc; uniform vec2 sun; uniform float strength, time, aspect; varying vec2 vUv;
    float h1(float x){ return fract(sin(x * 127.1) * 43758.5453); }
    float n1(float x){ float i = floor(x), f = fract(x); f = f * f * (3. - 2. * f); return mix(h1(i), h1(i + 1.), f); }
    void main(){
      vec2 d = (vUv - sun) * (1. / 40.) * .9;
      vec2 uv = vUv; float w = 1.; vec3 c = vec3(0.);
      for (int i = 0; i < 40; i++) { uv -= d; c += texture2D(tSrc, uv).rgb * w; w *= .955; }
      // the light is not even: beams of dusty air at different angles that slowly drift
      vec2 r = (vUv - sun) * vec2(aspect, 1.);
      float a = atan(r.y, r.x);
      float beams = .45 + 1.1 * smoothstep(.25, .85, n1(a * 6.5 + time * .05)) * (.6 + .4 * n1(a * 23. - time * .08));
      gl_FragColor = vec4(c * strength / 20. * beams, 1.);
    }`, { tSrc: { value: null }, sun: { value: new THREE.Vector2(0.5, 0.5) }, strength: { value: 0 }, time: { value: 0 }, aspect: { value: 1 } });


  // Motion blur and ambient occlusion, both from the depth of the land (islands, seabed, plants) drawn
  // before the sea. Every pixel's world position is rebuilt from its depth (the sea from its plane, the sky
  // at infinity) and projected with last frame's camera: the gap is how far it moved, so the blur follows
  // the real motion of the camera, strongest on what is close as it sweeps past an island.
  const TAPS = mobile ? 7 : 11, AO = mobile ? 6 : 10;
  const motionMat = pass(`#define TAPS ${TAPS}
    #define AO ${AO}
    uniform sampler2D tSrc, tDepth; uniform mat4 invVP, prevVP, proj; uniform vec3 camPos; uniform float near, far, blur, maxBlur, aoAmount, aoRadius;
    uniform vec2 res; varying vec2 vUv;
    float lin(float d){ float z = d * 2. - 1.; return 2. * near * far / (far + near - z * (far - near)); }
    float h21(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      float d = texture2D(tDepth, vUv).x;
      vec4 w = invVP * vec4(vUv * 2. - 1., d * 2. - 1., 1.); w /= w.w;
      bool land = d < .99999;
      vec3 dir = normalize(w.xyz - camPos);
      if (!land) {
        // the sea is a plane at y = 0; above the horizon it is sky, which only turns with the camera
        float t = dir.y < -.002 ? min(-camPos.y / dir.y, 6000.) : 20000.;
        w = vec4(camPos + dir * t, 1.);
      }
      vec4 pc = prevVP * vec4(w.xyz, 1.);
      vec2 pv = pc.xy / pc.w * .5 + .5;
      vec2 v = (vUv - pv) * blur;           // where this pixel was, as a fraction of the screen
      float l = length(v); if (l > maxBlur) v *= maxBlur / l;
      float j = h21(gl_FragCoord.xy) - .5;   // jitter so the taps blend smoothly instead of ghosting
      vec3 c = vec3(0.);
      for (int i = 0; i < TAPS; i++) { float f = (float(i) + .5 + j) / float(TAPS) - .5; c += texture2D(tSrc, clamp(vUv + v * f, .001, .999)).rgb; }
      c /= float(TAPS);
      if (land && w.y > .05) {
        // screen-space occlusion: nearby surfaces that sit in front of this pixel shade it
        float z = lin(d), rr = aoRadius * proj[1][1] * .5 / z;
        float occ = 0., ang = h21(gl_FragCoord.xy + 3.1) * 6.2832;
        for (int i = 0; i < AO; i++) {
          float f = (float(i) + .5) / float(AO), a = ang + f * 9.4248;
          vec2 o = vec2(cos(a) * res.y / res.x, sin(a)) * rr * (.25 + .75 * f);
          float dz = z - lin(texture2D(tDepth, clamp(vUv + o, .001, .999)).x);
          occ += smoothstep(.08, .4, dz) * (1. - smoothstep(aoRadius * 1.2, aoRadius * 3., dz));
        }
        c *= 1. - clamp(occ / float(AO) * 1.5, 0., .8) * aoAmount;
      }
      gl_FragColor = vec4(c, 1.);
    }`, {
    tSrc: { value: null }, tDepth: { value: null }, invVP: { value: new THREE.Matrix4() }, prevVP: { value: new THREE.Matrix4() }, proj: { value: new THREE.Matrix4() },
    camPos: { value: new THREE.Vector3() }, near: { value: 1 }, far: { value: 6000 }, blur: { value: 0.5 }, maxBlur: { value: 0.03 },
    aoAmount: { value: 0.75 }, aoRadius: { value: 0.9 }, res: { value: new THREE.Vector2(1, 1) },
  });
  const vp = new THREE.Matrix4(), prevVP = new THREE.Matrix4(); let havePrev = false;

  const finalMat = pass(`uniform sampler2D tSrc, tBloom, tWide, tRays; uniform float exposure, time, warm, night; uniform vec2 res;
    varying vec2 vUv;
    vec3 twFit(vec3 v){ vec3 a = v * (v + .0245786) - .000090537; vec3 b = v * (.983729 * v + .4329510) + .238081; return a / b; }
    vec3 twAces(vec3 c){
      const mat3 inM = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
      const mat3 outM = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
      c = outM * twFit(inM * (c * exposure / .6)); return clamp(c, 0., 1.);
    }
    vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)); }
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      // a whisper of lens fringing toward the edges
      vec2 off = (vUv - .5) * .0016;
      vec3 c = vec3(texture2D(tSrc, vUv + off).r, texture2D(tSrc, vUv).g, texture2D(tSrc, vUv - off).b);
      c += texture2D(tBloom, vUv).rgb * .32 + texture2D(tWide, vUv).rgb * .3;
      c += texture2D(tRays, vUv).rgb;
      c = twAces(c);
      // grade: warm the highlights, cool the shadows a touch, a little extra richness
      float l = dot(c, vec3(.2126, .7152, .0722));
      c = mix(c, c * vec3(1.05, 1.0, .93), smoothstep(.45, 1., l) * warm);
      c = mix(c, c * vec3(.94, 1.0, 1.05), (1. - smoothstep(0., .4, l)) * (.6 + night * .4));
      c = mix(vec3(l), c, 1.08);
      c = toSRGB(clamp(c, 0., 1.));
      // vignette and fine grain
      vec2 q = vUv - .5; q.x *= res.x / res.y;
      c *= 1. - smoothstep(.45, 1.15, length(q)) * .32;
      c += (hash(vUv * res + fract(time) * 91.7) - .5) * .014;
      gl_FragColor = vec4(c, 1.);
    }`, {
    tSrc: { value: null }, tBloom: { value: null }, tWide: { value: null }, tRays: { value: null },
    exposure: { value: 1 }, time: { value: 0 }, warm: { value: 1 }, night: { value: 0 }, res: { value: new THREE.Vector2(1, 1) },
  });

  function draw(mat, target) { quad.material = mat; renderer.setRenderTarget(target); renderer.render(scene, cam); }
  function blur(src, a, b, scale) {
    blurMat.uniforms.tSrc.value = src.texture; blurMat.uniforms.dir.value.set(scale / src.width, 0); draw(blurMat, a);
    blurMat.uniforms.tSrc.value = a.texture; blurMat.uniforms.dir.value.set(0, scale / a.height); draw(blurMat, b);
  }

  const state = { sun: new THREE.Vector2(0.5, 0.5), sunVisible: 0, night: 0, time: 0 };

  return {
    /** The target the scene should be drawn into. */
    target: hdr,
    /** Sizes every buffer to the drawing buffer. */
    setSize(w, h) {
      hdr.setSize(w, h);
      const q = Math.max(1, Math.round(w / 4)), qh = Math.max(1, Math.round(h / 4));
      motion.setSize(w, h); motionMat.uniforms.res.value.set(w, h); raysMat.uniforms.aspect.value = w / h;
      [bright, blurA, blurB, rays].forEach((t) => t.setSize(q, qh));
      [wideA, wideB].forEach((t) => t.setSize(Math.max(1, q >> 1), Math.max(1, qh >> 1)));
      finalMat.uniforms.res.value.set(w, h);
    },
    /** Where the sun is on screen (0..1) and how much of it is in view, plus the time of night. */
    setSun(x, y, visible, night) { state.sun.set(x, y); state.sunVisible = visible; state.night = night; },
    /** Gives the motion pass the land's depth and the camera: call before finish(). amount scales the blur. */
    setMotion(depthTex, camera, amount) {
      camera.updateMatrixWorld();
      vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const u = motionMat.uniforms;
      u.tDepth.value = depthTex; u.invVP.value.copy(vp).invert();
      u.prevVP.value.copy(havePrev ? prevVP : vp);
      u.proj.value.copy(camera.projectionMatrix); u.camPos.value.copy(camera.position);
      u.near.value = camera.near; u.far.value = camera.far;
      u.blur.value = amount * 0.5; // a half-open shutter
      u.maxBlur.value = mobile ? 0.022 : 0.032;
      prevVP.copy(vp); havePrev = true;
    },
    /** Runs the chain from the drawn scene to the screen. */
    finish(dt) {
      state.time += dt;
      motionMat.uniforms.tSrc.value = hdr.texture; draw(motionMat, motion);
      const scene0 = motion.texture;
      brightMat.uniforms.tSrc.value = scene0; brightMat.uniforms.texel.value.set(1 / hdr.width, 1 / hdr.height);
      raysMat.uniforms.time.value = state.time;
      draw(brightMat, bright);
      blur(bright, blurA, blurB, 1);
      blur(blurB, wideA, wideB, 2);
      raysMat.uniforms.tSrc.value = bright.texture;
      raysMat.uniforms.sun.value.copy(state.sun);
      raysMat.uniforms.strength.value = state.sunVisible * (mobile ? 0.7 : 0.85);
      draw(raysMat, rays);
      Object.assign(finalMat.uniforms, {});
      finalMat.uniforms.tSrc.value = scene0; finalMat.uniforms.tBloom.value = blurB.texture;
      finalMat.uniforms.tWide.value = wideB.texture; finalMat.uniforms.tRays.value = rays.texture;
      finalMat.uniforms.time.value = state.time; finalMat.uniforms.night.value = state.night;
      finalMat.uniforms.warm.value = 1 - state.night;
      draw(finalMat, null);
    },
  };
}
