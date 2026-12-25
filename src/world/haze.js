// VAPOR STRIKE — src/world/haze.js

import * as THREE from 'three';
import { SUN_DIR, skyMat } from '../render/sky.js';
import { NATURE } from './nature.js';

// ══════════════════════════════════════════════════════════════
// SECTION: HAZE — far things fade into the sky BEHIND them (NATURE only)
//
// three.js fades everything toward one fog colour. The sky is not one colour: it is warm
// round the sun, blue away from it and darker higher up, so a far island ended as a pale
// ghost in front of it, and the far sea as a white strip under it. Here the fog of every
// material asks the dome itself (its formula, its own live uniforms) what colour lies in
// that direction, and distance does what it does outdoors.
//
// The four fog chunks of three's shader library are replaced once, before any program is
// built, and every material is handed the dome's uniforms by the default onBeforeCompile
// below. A material with an onBeforeCompile of its own must do that itself:
//     Object.assign(shader.uniforms, HAZE_U)
// (forget it and it fades to black).
// ══════════════════════════════════════════════════════════════
const SU = skyMat.uniforms;
const HAZE_U = { hzZen: SU.uZenith, hzMid: SU.uMid, hzHor: SU.uHorizon, hzGlow: SU.uSunHaze, hzSun: { value: SUN_DIR } };
/** skyAt(direction): the dome of sky.js without the sun's disc, below the horizon too. The
 *  dome writes its colour raw, so this is already what is on screen (no tone map, no encoding). */
const SKY_GLSL = `
uniform vec3 hzZen, hzMid, hzHor, hzGlow, hzSun;
vec3 skyAt( vec3 d ) {
  float y = max( d.y, 0.0 ), haze = exp( -y * 6.5 ), sd = max( dot( d, hzSun ), 0.0 );
  vec3 c = mix( mix( hzMid, hzZen, pow( y, 0.60 ) ), hzHor, haze * 0.62 );
  c = mix( c, hzGlow, pow( sd, 3.6 ) * 0.58 * ( 0.40 + 0.60 * haze ) );
  return mix( c, hzHor, clamp( -d.y * 5.0, 0.0, 1.0 ) );
}`;
if (NATURE) {
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = `#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vFogV;
#endif`;
  C.fog_vertex = `#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vFogV = mvPosition.xyz;
#endif`;
  C.fog_pars_fragment = `#ifdef USE_FOG
	uniform vec3 fogColor;
	uniform float fogNear;
	uniform float fogFar;
	varying float vFogDepth;
	varying vec3 vFogV;
	${SKY_GLSL}
#endif`;
  C.fog_fragment = `#ifdef USE_FOG
	float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
	if ( fogFactor > 0.0 ) gl_FragColor.rgb = mix( gl_FragColor.rgb, skyAt( normalize( ( vec4( vFogV, 0.0 ) * viewMatrix ).xyz ) ), fogFactor );
#endif`;
  THREE.Material.prototype.onBeforeCompile = function (sh) { Object.assign(sh.uniforms, HAZE_U); };
}

export {
  HAZE_U,
  SKY_GLSL,
};
