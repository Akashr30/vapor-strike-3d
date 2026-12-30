// VAPOR STRIKE — src/world/haze.js

import * as THREE from 'three';
import { SUN_DIR, skyDome, skyMat } from '../render/sky.js';
import { NATURE } from './nature.js';
import { AIR } from './air.js';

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
const SU = skyMat.uniforms, AZ = Math.hypot(SUN_DIR.x, SUN_DIR.z), f = (v) => v.toFixed(6);
// (hzZen … hzGlow: a few single colours of that sky, for what only needs a hint of it)
const HAZE_U = { hzSky: { value: AIR.tex }, hzT: AIR.uT, hzZen: SU.uZenith, hzMid: SU.uMid, hzHor: SU.uHorizon, hzGlow: SU.uSunHaze, hzSun: { value: SUN_DIR } };
/** skyAt(direction): what the sky looks like there, without the sun's disc, from air.js' block; below
 *  the horizon the air over a far sea. It is already a colour on screen (no tone map, no encoding).
 *  hazeOf(distance, range): how much of a thing the air in front of it hides, a little even close by.
 *  hazed(colour on screen, direction, that much): light adds up, so it is mixed as light (squares), or
 *  dark things would keep their edge far too long. */
const SKY_GLSL = `
precision highp sampler3D;
uniform sampler3D hzSky;
uniform float hzT;
uniform vec3 hzZen, hzMid, hzHor, hzGlow, hzSun;
vec3 skyAt( vec3 d ) {
  float c = dot( d.xz, vec2( ${f(SUN_DIR.x / AZ)}, ${f(SUN_DIR.z / AZ)} ) ) / ( length( d.xz ) + 1e-5 );
  vec3 s = textureLod( hzSky, vec3( ${f(0.5 / AIR.NA)} + ${f(1 - 1 / AIR.NA)} * sqrt( max( 0.5 - 0.5 * c, 0.0 ) ), ${f(0.5 / AIR.NE)} + ${f(1 - 1 / AIR.NE)} * sqrt( max( d.y, 0.0 ) ), hzT ), 0.0 ).rgb;
  return mix( s, 0.52 * s + 0.36 * hzMid, smoothstep( 0.0, 0.04, -d.y ) );
}
float hazeOf( float z, vec2 r ) { return 1.0 - ( 1.0 - smoothstep( r.x, r.y, z ) ) * exp( -0.00011 * z ); }
vec3 hazed( vec3 c, vec3 d, float f ) { vec3 s = skyAt( d ); return sqrt( mix( c * c, s * s, f ) ); }`;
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
	gl_FragColor.rgb = hazed( gl_FragColor.rgb, normalize( ( vec4( vFogV, 0.0 ) * viewMatrix ).xyz ), hazeOf( vFogDepth, vec2( fogNear, fogFar ) ) );
#endif`;
  THREE.Material.prototype.onBeforeCompile = function (sh) { Object.assign(sh.uniforms, HAZE_U); };
  // the dome itself: the same sky, with the sun in it. (The grain is half a step of what a screen
  // can show: without it a clear sky comes out in bands)
  // Ice clouds are combed out thinly over it (their picture is made in cloudArt.js, their light in clouds.js)
  // It is painted after all that is solid, at the far end of depth: only where nothing stands before it.
  skyDome.renderOrder = 1;
  skyMat.vertexShader = `varying vec3 vDir;
void main() { vDir = position; gl_Position = ( projectionMatrix * modelViewMatrix * vec4( position, 1.0 ) ).xyww; }`;
  Object.assign(SU, HAZE_U, { uHigh: { value: null }, uHighAt: { value: new THREE.Vector4(0, 0, 0, 0) }, uHighT: { value: new THREE.Color() } });
  skyMat.fragmentShader = `
varying vec3 vDir;
uniform vec3 uSun, uHighT;
uniform sampler2D uHigh;
uniform vec4 uHighAt;                             // drift · how much of it there is
${SKY_GLSL}
void main() {
  vec3 d = normalize( vDir );
  if ( d.y < -0.18 ) { gl_FragColor = vec4( hzMid, 1.0 ); return; }      // (always under the sea: it reaches 4300 units, and no one flies above 640)
  vec3 c = skyAt( d );
  float sd = max( dot( d, hzSun ), 0.0 );
  if ( d.y > 0.03 ) {
    vec2 p = mat2( 0.82, 0.57, -0.57, 0.82 ) * d.xz / ( d.y + 0.14 ) * 0.30 + uHighAt.xy;
    float h = 0.66 * texture2D( uHigh, p ).a + 0.34 * texture2D( uHigh, p * vec2( 3.1, 4.3 ) + 0.37 ).a;
    h = smoothstep( 0.44, 0.86, h ) * smoothstep( 0.03, 0.30, d.y ) * uHighAt.z;
    c = sqrt( mix( c * c, uHighT * uHighT * ( 1.0 + 0.5 * pow( sd, 12.0 ) ), h ) );
  }
  c += uSun * ( pow( sd, 2600.0 ) * 1.6 + pow( sd, 190.0 ) * 0.16 ) * smoothstep( -0.03, 0.01, d.y );
  gl_FragColor = vec4( c + ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) / 255.0, 1.0 );
}`;
}

/** What makes a material a hull that a cloud's mist can close round: spread it into its parameters. It leaves a mark on every
 *  pixel it is seen in, and there only the mist BEFORE it is drawn (cloudNear.js; hulls() there also has to know the mesh). */
const HULL = { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp };

export {
  HAZE_U,
  HULL,
  SKY_GLSL,
};
