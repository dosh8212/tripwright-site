// Aerial perspective: distant things lose contrast, drift toward blue and dissolve into the horizon colour,
// the way real air scatters light. It replaces three's linear fog with an exponential falloff (no hard far
// edge) plus a cool shift on the way, and the sea shader uses the same curve (see ocean.js).
import * as THREE from '../vendor/three.module.min.js';

/** Curve shared with the sea: fraction of the way to the horizon colour at view distance d. */
export const AERIAL_GLSL = /* glsl */ `
float aerial(float d, float near, float far, float scale){ return 1. - exp(-pow(max(d - near * .5, 0.) / (far * scale), 1.35)); }
`;

export function enableAerialPerspective() {
  const frag = THREE.ShaderChunk.fog_fragment;
  const pars = THREE.ShaderChunk.fog_pars_fragment;
  const a = 'float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );';
  const b = 'gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );';
  if (!frag || !pars || !frag.includes(a) || !frag.includes(b)) return false;
  THREE.ShaderChunk.fog_fragment = frag
    .replace(a, 'float fogFactor = 1.0 - exp( - pow( max( vFogDepth - fogNear * 0.5, 0.0 ) / ( fogFar * 0.9 ), 1.35 ) );')
    .replace(b, `// contrast fades and colours cool toward blue with distance, then the haze takes over
      gl_FragColor.rgb = mix( gl_FragColor.rgb * mix( vec3( 1.0 ), vec3( 0.82, 0.92, 1.08 ), fogFactor ), fogColor, fogFactor );`);
  return true;
}
