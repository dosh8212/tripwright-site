// Soft shadows that behave like real sunlight (PCSS, percentage-closer soft shadows): the shadow is
// sharp where an object touches the ground and fades wider the farther the shadow falls from what casts it.
// It replaces the filtering step of three's built-in shadow shader, so it must run before any material
// is compiled. Returns false (and changes nothing) if the shader text isn't what it expects.
import * as THREE from '../vendor/three.module.min.js';

export function enablePCSS(mobile) {
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  const hook = '#if defined( SHADOWMAP_TYPE_PCF )';
  if (!chunk || !chunk.includes('#ifdef USE_SHADOWMAP') || !chunk.includes(hook) || !chunk.includes('unpackRGBAToDepth')) return false;
  const N = mobile ? 9 : 16;
  const pcss = /* glsl */ `
    #define PCSS_N ${N}
    float pcssHash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    vec2 pcssDisk(int i, float phi){ float r = sqrt((float(i) + .5) / float(PCSS_N)); float a = float(i) * 2.39996 + phi; return vec2(cos(a), sin(a)) * r; }
    // coord.z is the receiver's depth. The sun's light is parallel, so the penumbra grows with the gap between
    // the occluder and the receiver (depth difference, scaled by the sun's apparent size and the map's world width).
    float PCSS(sampler2D smap, vec4 coord, vec2 size){
      float zr = coord.z, phi = pcssHash(coord.xy * size) * 6.2832;
      vec2 texel = 1. / size;
      float blockers = 0., sum = 0., search = 6. * texel.x;
      for (int i = 0; i < PCSS_N; i++) {
        float d = unpackRGBAToDepth(texture2D(smap, coord.xy + pcssDisk(i, phi) * search));
        if (d < zr) { blockers += 1.; sum += d; }
      }
      if (blockers < .5) return 1.;
      float gap = (zr - sum / blockers);
      float pen = clamp(gap * 690. * .05 / 140., 1.2 * texel.x, 14. * texel.x);
      float lit = 0.;
      for (int i = 0; i < PCSS_N; i++) {
        float d = unpackRGBAToDepth(texture2D(smap, coord.xy + pcssDisk(i, phi + 1.7) * pen));
        lit += step(zr, d);
      }
      return lit / float(PCSS_N);
    }
  `;
  let out = chunk.replace('#ifdef USE_SHADOWMAP', '#ifdef USE_SHADOWMAP\n' + pcss);
  out = out.replace(hook, 'return PCSS( shadowMap, shadowCoord, shadowMapSize );\n' + hook);
  THREE.ShaderChunk.shadowmap_pars_fragment = out;
  return true;
}
