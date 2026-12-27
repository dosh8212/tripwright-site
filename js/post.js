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
  const streakA = new THREE.WebGLRenderTarget(4, 4, opts), streakB = new THREE.WebGLRenderTarget(4, 4, opts);
  const motion = new THREE.WebGLRenderTarget(4, 4, opts); // the scene after ambient occlusion and motion blur

  // Eye adaptation: the scene's average brightness (a log-average over a grid of taps, weighted toward the middle) is measured into
  // a 1x1 texture, then eased toward over time (quicker to stop down in bright light than to open up in the dark), and the final pass
  // scales the exposure by how far that is from a comfortable level
  const m1 = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
  const meter = new THREE.WebGLRenderTarget(1, 1, m1);
  let adaptA = new THREE.WebGLRenderTarget(1, 1, m1), adaptB = new THREE.WebGLRenderTarget(1, 1, m1), adaptFirst = true;
  const meterMat = pass(`uniform sampler2D tSrc; varying vec2 vUv;
    void main(){
      float s = 0., ws = 0.;
      for (int y = 0; y < ${mobile ? 8 : 10}; y++) for (int x = 0; x < ${mobile ? 8 : 10}; x++) {
        vec2 uv = (vec2(float(x), float(y)) + .5) / ${mobile ? '8.' : '10.'};
        float w = 1. - .55 * clamp(length(uv - .5) * 1.4, 0., 1.);
        vec3 c = texture2D(tSrc, uv).rgb;
        s += log(1e-3 + min(dot(c, vec3(.2126, .7152, .0722)), 8.)) * w; ws += w;
      }
      gl_FragColor = vec4(exp(s / ws), 0., 0., 1.);
    }`, { tSrc: { value: null } });
  const adaptMat = pass(`uniform sampler2D tMeter, tPrev; uniform float dt, first; varying vec2 vUv;
    void main(){
      float m = texture2D(tMeter, vec2(.5)).r, p = texture2D(tPrev, vec2(.5)).r;
      if (first > .5) p = m;
      float k = m > p ? 2.2 : .9; // brighter light: the eye stops down quickly; darker: it opens up slowly
      gl_FragColor = vec4(p + (m - p) * (1. - exp(-dt * k)), 0., 0., 1.);
    }`, { tMeter: { value: meter.texture }, tPrev: { value: null }, dt: { value: 0.016 }, first: { value: 1 } });

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const scene = new THREE.Scene(); scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const brightMat = pass(`uniform sampler2D tSrc; uniform vec2 texel; uniform float night; varying vec2 vUv;
    void main(){
      vec3 c = vec3(0.);
      for (int i = 0; i < 4; i++) { vec2 o = vec2(i == 1 || i == 3 ? 1. : -1., i >= 2 ? 1. : -1.) * texel; c += texture2D(tSrc, vUv + o).rgb; }
      c *= .25;
      float l = dot(c, vec3(.2126, .7152, .0722));
      gl_FragColor = vec4(c * smoothstep(mix(.9, .55, night), mix(1.8, 1.2, night), l), 1.);
    }`, { tSrc: { value: null }, texel: { value: new THREE.Vector2() }, night: { value: 0 } });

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
  const TAPS = mobile ? 7 : 11, SLICES = mobile ? 2 : 3, STEPS = mobile ? 3 : 4;
  const motionMat = pass(`#define TAPS ${TAPS}
    #define SLICES ${SLICES}
    #define STEPS ${STEPS}
    uniform sampler2D tSrc, tDepth; uniform mat4 invVP, prevVP, proj, invProj; uniform vec3 camPos; uniform float near, far, blur, maxBlur, aoAmount, aoRadius;
    uniform vec2 res; varying vec2 vUv;
    float lin(float d){ float z = d * 2. - 1.; return 2. * near * far / (far + near - z * (far - near)); }
    vec3 vpos(vec2 uv, float d){ vec4 v = invProj * vec4(uv * 2. - 1., d * 2. - 1., 1.); return v.xyz / v.w; }
    float h21(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      float d = texture2D(tDepth, vUv).x;
      vec3 P = vpos(vUv, d), Nraw = cross(dFdx(P), dFdy(P)); // derivatives must be taken outside any branch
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
        // Ground-truth ambient occlusion (GTAO): from the depth, find how far the surrounding land rises above
        // the horizon in several directions, and integrate the sky left open over the surface's hemisphere.
        vec3 V = normalize(-P);
        vec3 N = normalize(Nraw + 1e-9);
        if (dot(N, V) < 0.) N = -N;
        float rad = aoRadius, stepPx = max(rad * proj[1][1] * .5 / -P.z, 2. / res.y);
        float ang0 = h21(gl_FragCoord.xy) * 3.14159, jit = h21(gl_FragCoord.xy + 5.7);
        float vis = 0.;
        for (int s = 0; s < SLICES; s++) {
          float phi = ang0 + float(s) * 3.14159 / float(SLICES);
          vec2 dir = vec2(cos(phi), sin(phi));
          vec2 duv = dir * vec2(res.y / res.x, 1.) * stepPx / float(STEPS);
          float hc0 = -1., hc1 = -1.;
          for (int j = 1; j <= STEPS; j++) {
            float f = float(j) - 1. + jit;
            vec2 o = duv * (f + 1.);
            vec3 Sa = vpos(clamp(vUv + o, .001, .999), texture2D(tDepth, clamp(vUv + o, .001, .999)).x) - P;
            vec3 Sb = vpos(clamp(vUv - o, .001, .999), texture2D(tDepth, clamp(vUv - o, .001, .999)).x) - P;
            float la = length(Sa), lb = length(Sb);
            hc0 = max(hc0, mix(dot(Sa / la, V), -1., clamp((la - rad * .4) / (rad * .6), 0., 1.)));
            hc1 = max(hc1, mix(dot(Sb / lb, V), -1., clamp((lb - rad * .4) / (rad * .6), 0., 1.)));
          }
          vec3 sd = vec3(dir, 0.), od = sd - dot(sd, V) * V, ax = normalize(cross(sd, V));
          vec3 pn = N - ax * dot(N, ax);
          float pl = length(pn) + 1e-4, cn = clamp(dot(pn, V) / pl, -1., 1.), n = sign(dot(od, pn)) * acos(cn);
          float h0 = n + max(-acos(clamp(hc1, -1., 1.)) - n, -1.5708), h1 = n + min(acos(clamp(hc0, -1., 1.)) - n, 1.5708);
          vis += pl * .25 * ((-cos(2. * h0 - n) + cn + 2. * h0 * sin(n)) + (-cos(2. * h1 - n) + cn + 2. * h1 * sin(n)));
        }
        float ao = clamp(vis / float(SLICES), 0., 1.);
        float aov = ao * ao * .5 + ao * .5;
        // occluded hollows still get warm light bounced off the sand around them, so they go warm-dark, not black
        c *= mix(vec3(1.), vec3(aov) + (1. - aov) * vec3(.2, .15, .1), aoAmount);
      }
      gl_FragColor = vec4(c, 1.);
    }`, {
    tSrc: { value: null }, tDepth: { value: null }, invVP: { value: new THREE.Matrix4() }, prevVP: { value: new THREE.Matrix4() }, proj: { value: new THREE.Matrix4() }, invProj: { value: new THREE.Matrix4() },
    camPos: { value: new THREE.Vector3() }, near: { value: 1 }, far: { value: 6000 }, blur: { value: 0.5 }, maxBlur: { value: 0.03 },
    aoAmount: { value: 0.9 }, aoRadius: { value: 1.4 }, res: { value: new THREE.Vector2(1, 1) },
  });
  const vp = new THREE.Matrix4(), prevVP = new THREE.Matrix4(); let havePrev = false;

  const finalMat = pass(`uniform sampler2D tSrc, tBloom, tWide, tRays, tStreak, tAdapt; uniform float exposure, time, warm, night, flare, adaptKey, adaptAmt; uniform vec2 sunUv; uniform vec2 res;
    varying vec2 vUv;
    float gEv = 1.;
    vec3 twFit(vec3 v){ vec3 a = v * (v + .0245786) - .000090537; vec3 b = v * (.983729 * v + .4329510) + .238081; return a / b; }
    vec3 twAces(vec3 c){
      const mat3 inM = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
      const mat3 outM = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
      c = outM * twFit(inM * (c * exposure * gEv / .6)); return clamp(c, 0., 1.);
    }
    vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)); }
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      gEv = clamp(pow(adaptKey / max(texture2D(tAdapt, vec2(.5)).r, .01), adaptAmt), .8, 1.4);
      // a whisper of lens fringing toward the edges
      vec2 off = (vUv - .5) * .0016;
      vec3 c = vec3(texture2D(tSrc, vUv + off).r, texture2D(tSrc, vUv).g, texture2D(tSrc, vUv - off).b);
      // sharpen: lift each pixel away from the average of its four neighbours (kept small so bright edges don't halo)
      { vec2 tx = 1. / res; vec3 nb = (texture2D(tSrc, vUv + vec2(tx.x, 0.)).rgb + texture2D(tSrc, vUv - vec2(tx.x, 0.)).rgb + texture2D(tSrc, vUv + vec2(0., tx.y)).rgb + texture2D(tSrc, vUv - vec2(0., tx.y)).rgb) * .25;
        vec3 dd = c - nb; c += clamp(dd * .6, -.25 * (c + .05), .25 * (c + .05)); c = max(c, 0.); }
      c += texture2D(tBloom, vUv).rgb * (.32 + night * .5) + texture2D(tWide, vUv).rgb * (.3 + night * .45);
      c += texture2D(tRays, vUv).rgb;
      // Cinematic lens: halation (the warm red halo film gives bright lights), an anamorphic streak stretched
      // sideways from the brightest points, and a few soft ghosts of the sun mirrored through the lens
      vec3 wide = texture2D(tWide, vUv).rgb;
      c += wide * vec3(.34, .09, .035) * .5;
      c += texture2D(tStreak, vUv).rgb * vec3(.55, .75, 1.) * (.3 + night * .5);
      if (flare > .001) {
        vec2 gv = (.5 - vUv);
        vec3 gh = vec3(0.);
        for (int i = 1; i <= 3; i++) {
          vec2 gp = vUv + gv * float(i) * .62;
          float win = 1. - smoothstep(.0, .5, length(gp - .5));
          gh += texture2D(tWide, gp).rgb * win * vec3(.5 + float(i) * .15, .8, 1.2 - float(i) * .12);
        }
        c += gh * flare * .35;
      }
      c = twAces(c);
      c = mix(c, c * c * (3. - 2. * c), .3); // a gentle S-curve: deeper shadows, brighter highlights
      // grade: warm the highlights, cool the shadows a touch, a little extra richness
      float l = dot(c, vec3(.2126, .7152, .0722));
      c = mix(c, c * vec3(1.06, 1.0, .9), min(smoothstep(.45, 1., l) * warm, 1.6));
      c = mix(c, c * vec3(.94, 1.0, 1.05), (1. - smoothstep(0., .4, l)) * (.6 + night * .4));
      c = mix(vec3(l), c, 1.08);
      c = toSRGB(clamp(c, 0., 1.));
      // vignette and fine grain
      vec2 q = vUv - .5; q.x *= res.x / res.y;
      c *= 1. - smoothstep(.45, 1.15, length(q)) * .32;
      c += (hash(floor(vUv * res * .75) + fract(time * 24.) * 91.7) - .5) * (.006 + .011 * (1. - abs(l - .45) * 1.6));
      gl_FragColor = vec4(c, 1.);
    }`, {
    tSrc: { value: null }, tBloom: { value: null }, tWide: { value: null }, tRays: { value: null },
    tStreak: { value: null }, flare: { value: 0 }, sunUv: { value: new THREE.Vector2() },
    tAdapt: { value: null }, adaptKey: { value: 0.42 }, adaptAmt: { value: 0.5 },
    exposure: { value: 1 }, time: { value: 0 }, warm: { value: 1 }, night: { value: 0 }, res: { value: new THREE.Vector2(1, 1) },
  });

  function draw(mat, target) { quad.material = mat; renderer.setRenderTarget(target); renderer.render(scene, cam); }
  // Sideways-only blur, repeated, for the anamorphic streak
  function hblur(src, a, b, scale) {
    blurMat.uniforms.tSrc.value = src.texture; blurMat.uniforms.dir.value.set(scale / src.width, 0); draw(blurMat, a);
    blurMat.uniforms.tSrc.value = a.texture; blurMat.uniforms.dir.value.set(scale * 2.2 / a.width, 0); draw(blurMat, b);
    blurMat.uniforms.tSrc.value = b.texture; blurMat.uniforms.dir.value.set(scale * 4.4 / b.width, 0); draw(blurMat, a);
  }
  function blur(src, a, b, scale) {
    blurMat.uniforms.tSrc.value = src.texture; blurMat.uniforms.dir.value.set(scale / src.width, 0); draw(blurMat, a);
    blurMat.uniforms.tSrc.value = a.texture; blurMat.uniforms.dir.value.set(0, scale / a.height); draw(blurMat, b);
  }

  /** The adapted scene brightness (for tuning only). */
  function adaptedLevel() { const px = new Uint16Array(4); renderer.readRenderTargetPixels(adaptB, 0, 0, 1, 1, px); return THREE.DataUtils.fromHalfFloat(px[0]); }
  const state = { sun: new THREE.Vector2(0.5, 0.5), sunVisible: 0, night: 0, time: 0 };

  return {
    adaptedLevel,
    /** The target the scene should be drawn into. */
    target: hdr,
    /** Sizes every buffer to the drawing buffer. */
    setSize(w, h) {
      hdr.setSize(w, h);
      const q = Math.max(1, Math.round(w / 4)), qh = Math.max(1, Math.round(h / 4));
      motion.setSize(w, h); motionMat.uniforms.res.value.set(w, h); raysMat.uniforms.aspect.value = w / h;
      [streakA, streakB].forEach((t) => t.setSize(Math.max(1, q >> 1), Math.max(1, qh >> 1)));
      [bright, blurA, blurB, rays].forEach((t) => t.setSize(q, qh));
      [wideA, wideB].forEach((t) => t.setSize(Math.max(1, q >> 1), Math.max(1, qh >> 1)));
      finalMat.uniforms.res.value.set(w, h);
    },
    /** Where the sun is on screen (0..1) and how much of it is in view, plus the time of night. */
    setSun(x, y, visible, night, golden = 0) { state.sun.set(x, y); state.sunVisible = visible; state.night = night; state.golden = golden; },
    /** Gives the motion pass the land's depth and the camera: call before finish(). amount scales the blur. */
    setMotion(depthTex, camera, amount) {
      camera.updateMatrixWorld();
      vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const u = motionMat.uniforms;
      u.tDepth.value = depthTex; u.invVP.value.copy(vp).invert();
      u.prevVP.value.copy(havePrev ? prevVP : vp);
      u.proj.value.copy(camera.projectionMatrix); u.invProj.value.copy(camera.projectionMatrixInverse); u.camPos.value.copy(camera.position);
      u.near.value = camera.near; u.far.value = camera.far;
      u.blur.value = amount * 0.5; // a half-open shutter
      u.maxBlur.value = mobile ? 0.01 : 0.016;
      prevVP.copy(vp); havePrev = true;
    },
    /** Runs the chain from the drawn scene to the screen. */
    finish(dt) {
      state.time += dt;
      motionMat.uniforms.tSrc.value = hdr.texture; draw(motionMat, motion);
      const scene0 = motion.texture;
      brightMat.uniforms.tSrc.value = scene0; brightMat.uniforms.night.value = state.night; brightMat.uniforms.texel.value.set(1 / hdr.width, 1 / hdr.height);
      raysMat.uniforms.time.value = state.time;
      draw(brightMat, bright);
      blur(bright, blurA, blurB, 1);
      blur(blurB, wideA, wideB, 2);
      hblur(bright, streakA, streakB, 1.6);
      raysMat.uniforms.tSrc.value = bright.texture;
      raysMat.uniforms.sun.value.copy(state.sun);
      raysMat.uniforms.strength.value = state.sunVisible * (mobile ? 0.7 : 0.85);
      draw(raysMat, rays);
      Object.assign(finalMat.uniforms, {});
      finalMat.uniforms.tSrc.value = scene0; finalMat.uniforms.tBloom.value = blurB.texture;
      finalMat.uniforms.tWide.value = wideB.texture; finalMat.uniforms.tStreak.value = streakA.texture;
      finalMat.uniforms.flare.value = state.sunVisible * (1 - state.night); finalMat.uniforms.tRays.value = rays.texture;
      // measure the scene's brightness, ease the adapted level toward it, and let the final pass expose for that
      meterMat.uniforms.tSrc.value = scene0; draw(meterMat, meter);
      adaptMat.uniforms.tPrev.value = adaptB.texture; adaptMat.uniforms.dt.value = Math.min(dt, 0.1); adaptMat.uniforms.first.value = adaptFirst ? 1 : 0; adaptFirst = false;
      draw(adaptMat, adaptA);
      finalMat.uniforms.tAdapt.value = adaptA.texture;
      { const t = adaptA; adaptA = adaptB; adaptB = t; } // next frame reads this frame's result
      finalMat.uniforms.tAdapt.value = adaptB.texture;
      finalMat.uniforms.exposure.value = 1 + state.night * 0.3; // the eye adaptation supplies the rest of the night's brightening
      finalMat.uniforms.time.value = state.time; finalMat.uniforms.night.value = state.night;
      finalMat.uniforms.warm.value = (1 - state.night) * (1 + (state.golden || 0) * 0.9);
      draw(finalMat, null);
    },
  };
}
