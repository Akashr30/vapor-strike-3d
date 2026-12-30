// VAPOR STRIKE — src/world/trees.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { clamp01, lerp, smoothstep } from '../core/math.js';
import { FX_LOW, camera, renderer, scene } from '../render/renderer.js';
import { FOREST_E1, NATURE, TREELINE, forestDensity, forestGlade, natHash, natNoiseRot, natQuiet } from './nature.js';
import { HAZE_U } from './haze.js';
import { LAND_TEX, natSoon } from './landArt.js';
import { SUN_GLSL, SUN_U, sunLitLoop } from './land.js';
import { ISL_N, ISL_VIS, islHorizon, islMat, islRenderedY, islSlopeAt, islands } from './world.js';
import { TER_C, TER_CC, TER_FADE0, TER_NI, TER_NO, TER_R, _terOX, _terOZ, terGorge, terHorizon, terRenderedY, terSlopeAt, terrainElev } from './terrain.js';
import { RV_LEVEL, rvMesh } from './rivers.js';
import { carrier } from './carrier.js';
import { CARD_GLSL, IMP_AZ, IMP_BROAD, IMP_BROAD2, IMP_BUSH, IMP_CON, IMP_CON2, IMP_EL, IMP_IN, IMP_N, IMP_PALM, IMP_SNAG, TREE_GEO, TREE_TEX } from './treeArt.js';

// ══════════════════════════════════════════════════════════════
// SECTION: FORESTS — stands of trees, river banks and rocks  (order 36)
//
// Part of the NATURE layer: visual only. Nothing here is solid, lockable or read by
// gameplay, and with ?nature=0 this module creates nothing at all. What the trees look
// like is treeArt.js; this decides where they stand and draws them.
//
//  • STANDS, NOT ORCHARDS. nature.js forestDensity() draws the stands (wide cores at
//    1, ragged margins); here a ~45-unit clump noise and ~130-unit glades break each
//    one into groves and openings, the jitter covers the WHOLE lattice cell (no rows),
//    and dense cores get a second, offset lattice of infill. Age follows the stand:
//    big old trees in the core, young ones at the margins and in the glades; crowns
//    widen with density so a core closes into one canopy over its dark forest floor.
//    Species come in stands too (a sharpened ~330-unit mix noise), with mixed seams.
//  • PLACEMENT IS A PURE FUNCTION OF THE WORLD POINT. Candidates sit on jittered
//    lattices keyed on integer cells (natHash), so a spot always grows the same tree.
//  • THREE LAYERS of buckets in toroidal tables around the terrain's snap origin:
//    OLD (272-unit buckets, the emergent big trees, out to 2750 — where islands stop
//    reading), STAND (136-unit buckets: a 34-unit lattice to 1650 and a 17-unit one
//    to 1000) and NEAR (136-unit buckets: the core infill and the ground cover —
//    boulders, reeds, river-bank scrub — inside ~540). A bucket gains a tier at a
//    time, nearest first, under a per-frame candidate budget.
//  • NEAR AND FAR. Every tree is always in the FAR mesh: one card, photographed from the
//    model from 32 sides (treeArt.js), two triangles, one draw call for all of them. The
//    ones within ~210 units are in their model's mesh as well; which ones, is worked out
//    tree by tree every other frame (treeNear). The shader shows one or the other.
//  • NO POP, BY CONSTRUCTION. Every fade is a function of DISTANCE in the vertex
//    shader: each tier dissolves out (screen-door dither, per-tree jittered radius)
//    before its bucket is ever dropped, and a near tree cross-fades into its far card
//    between ~120 and ~210 units. Coming or going looks the same. CPU presence radii
//    always exceed the shader's by a bucket's half-diagonal plus hysteresis, so a tree
//    is added and removed only while it is invisible. A tree that does arrive late (a
//    teleport, an island recycling) fades in over 0.9 s instead of popping.
//  • LEAVES ARE CUT OUT BY COVERAGE: a leaf's edge takes part of the pixel's samples
//    (alpha to coverage), so there is no sorting, no blending and no crawling edge.
//  • LIGHT GETS INTO A CROWN: it wraps round the far side of a clump, and a tree between
//    you and the sun glows at its edges. The key light is cut by hills, clouds and other
//    trees by the very function the ground uses (land.js), so a wood and its floor
//    always darken together.
//  • ONE DRAW CALL PER MODEL (empty ones are hidden) + the far cards. Instances are
//    three vec4 attributes (position+height, width/yaw/variant+horizon/birth, tint+fade
//    radius) on an InstancedBufferGeometry: a clipmap re-snap rewrites one vec4 per tree
//    whose drawn ground actually moved (a re-read that lands where it was is not
//    re-sent), an add or a swap-remove three, and each attribute uploads only its own
//    touched instances (coalesced update ranges) — nothing is re-sent every frame.
//  • TREES STAND ON THE VISIBLE MESH: terrain.js terRenderedY() (the drawn triangle,
//    stitch and rim fade), re-read whenever the clipmap re-snaps — only for buckets
//    whose drawn surface can have changed — and world.js islRenderedY() on islands.
//  • The BIOME is decided on the true field, never the clipmap: forestDensity() fed
//    the SHARED slope (terSlopeAt / islSlopeAt), the same number the ground painter
//    uses, so a stand stands on forest floor.
//  • THE RIVER STAYS CLEAR: in the gorge, a plant shows only where the river's own
//    DRAWN sheet (rivers.js rvMesh, on the terrain's lattice) leaves its ground dry by
//    TR_RIV_SHOW — the same wet cells the player sees, re-read whenever the river
//    rewrites itself, so it follows the river wherever its owner moves it. If that
//    sheet is ever unreadable, the fallback is RV_LEVEL (the river's highest water
//    line) + TR_RIV_DRY. The bars and outer floor get scrub, reeds, low willows and
//    rocks; the wall toes get the bank's trees.
//
// Two traps this file works around:
//  1. three.js stamps a UUID on every Object3D / Material / BufferGeometry it makes,
//     drawn from Math.random() — four draws each. Construction runs inside nature.js
//     natQuiet(); nothing THREE is made after boot.
//  2. renderer.info counts EVERY instance as drawn, so the triangle cost is the live
//     instance count times the species' triangles. A hard budget (TR_TRI_BUDGET)
//     caps it whatever the terrain throws at us.
// ══════════════════════════════════════════════════════════════
const K_OLD = 0, K_MID = 1, K_STAND = 2, K_CORE = 3, K_GROUND = 4;
// LOD: a near tree dissolves into its far card between N and N + TR_NB (+ up to TR_NJ of
// per-tree jitter), where N = TR_N0 (there a photograph's pixels are the screen's), or
// TR_N1 on a machine that cannot keep up
const TR_N0 = 120, TR_N1 = 50, TR_NJ = 40, TR_NB = 50;
const TR_PAD = 30;                       // presence margin past the shader's radius
const TR_HYST = 110;                     // …and the extra a bucket keeps before it drops
/**
 * Layers: bucket side (world units), table side (power of two), window (buckets either
 * side of the snap origin), and tiers {n: candidates per bucket side, kind, R: the
 * shader's outer fade radius, salt}. Tier t of a bucket is present while the bucket
 * centre is within R + half-diagonal + TR_PAD of the camera (altitude at half weight).
 */
const LAYERS = [
  { cell: 272, tbl: 32, win: 12, tiers: [{ n: 6, kind: K_OLD, R: 2750, salt: 31 }] },
  { cell: 136, tbl: 32, win: 14, tiers: [{ n: 5, kind: K_MID, R: 1750, salt: 39 },
    { n: 8, kind: K_STAND, R: 1400, salt: 47 }] },
  { cell: 136, tbl: 16, win: 7, tiers: [{ n: 8, kind: K_CORE, R: 700, salt: 55 },
    { n: 8, kind: K_GROUND, R: 700, salt: 63 }] },
];
const TR_ALT_W = 0.5;
// the mainland's drawn land sinks into the haze from 0.80 of TER_R (Chebyshev, round
// the snap origin): its trees are gone before that, while island trees carry on to
// just short of where islCull stops drawing islands
const TR_MAIN_R = 0.80 * TER_R - 60;
const TR_ISL_R = ISL_VIS - 50;
const TR_TRI_BUDGET = 300000;            // hard cap on instanced triangles, all meshes
const TR_EVAL = 520;                     // candidate evaluations per frame (bounded refill)
const TR_WORK = 8;                       // buckets considered per frame, nearest first
const TR_JUMP = 700;                     // camera moved this far in a frame → re-centre
const TR_SYNC = 650;                     // …and buckets this near fill at once, unfaded
const TR_FADE_IN = 0.9;                  // s for a late arrival to dissolve in
const TR_DRY = 9.5;                      // above the +8.6 wave crests, or trunks wade
const TR_SEA_HIDE = 1.5;                 // …but a DRAWN base only hides under this
const TR_CV_CLEAR = 240;                 // no trees this close to the carrier
const TR_RIV_G = 0.30;                   // terGorge above this is the river's domain
const TR_RIV_LOW = RV_LEVEL - 9;         // …where only ground above this is ever planted
const TR_RIV_DRY = 2.6;                  // without a readable sheet: this far above RV_LEVEL
const TR_RIV_SHOW = 0.7;                 // a base this close over the drawn water hides
const TR_RIV_FAR_M = 0.2;                // far ring: ribbon coverage above this hides a base
// the clipmap's geometry, for deciding which buckets a re-snap can have changed
const TR_FINE_H = TER_NI * TER_C * 0.5;  // fine ring half-span (816)
const TR_RIM = TER_FADE0 * TER_R;        // terBuild's rim fade starts here
const TR_TAU = Math.PI * 2;
const TR_ROCK_R = 420, TR_REED_R = 260;  // things with no far card fade out here

// species: the models, then the one far mesh that holds a card for every tree
const SP_CONIFER = 0, SP_BROAD = 1, SP_PALM = 2, SP_BUSH = 3, SP_SNAG = 4;
const SP_ROCK = 5, SP_REED = 6, SP_CONIFER2 = 7, SP_BROAD2 = 8, SP_FAR = 9;
const SP_VAR = [IMP_CON, IMP_BROAD, IMP_PALM, IMP_BUSH, IMP_SNAG, -1, -1, IMP_CON2, IMP_BROAD2];   // its photographs; -1: none
const ROLE_NEAR = 0, ROLE_FAR = 1, ROLE_SOLO = 2, ROLE_ROCK = 3;
const B_INSTANT = -1e4, B_SWAP = -2e4;   // instAdd birth codes (see there)

// ─────────────────────── the tree material (one light, four roles) ───────────────────────
// Instance attributes: aA = (x, base y, z, height), aB = (crown width, yaw, variant +
// horizon, birth time), aC = (tint r, g, b, outer fade radius). The vertex shader builds
// the tree and works out how much of it is there: the tier's outer fade (each tree's own
// radius jittered inside the band), the near/far cross-fade, the late-arrival fade-in.
// The fragment shader turns those into coverage (or, without it, a screen-door dither).
const TR_U = { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 }, uTrN: { value: TR_N0 } };
const TR_MSAA = NATURE && renderer.getContext().getParameter(renderer.getContext().SAMPLES) > 1;
const TR_INST = `
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
uniform vec3 uCam, uImpE[${IMP_N}];
uniform float uTime, uTrN;
${SUN_GLSL}
float trD, trR, trA, trL, trC, trS;
void trInst() {
  vec3 q = aA.xyz - uCam; q.y *= ${TR_ALT_W.toFixed(2)};
  trD = length( q ); trR = fract( aB.y * 13.7 ); trC = cos( aB.y ); trS = sin( aB.y );
  float f = 0.18 * aC.w, e = aC.w - f * 0.7 * trR, n = uTrN + ${TR_NJ.toFixed(1)} * trR;
  trA = ( 1.0 - smoothstep( e - 0.3 * f, e, trD ) ) * clamp( ( uTime - aB.w ) / ${TR_FADE_IN.toFixed(2)}, 0.0, 1.0 );
  trL = smoothstep( n, n + ${TR_NB.toFixed(1)}, trD );
}
/* the hill in front of the sun, then the clouds, then the other trees */
float trSun( vec3 p ) {
  float rise = uNatSun.y / max( length( uNatSun.xz ), 1e-3 );
  return smoothstep( -0.030, 0.045, rise - fract( aB.z ) * ${(1.02).toFixed(2)} ) * cloudLight( aA.xyz, 0.0 ) * treeLight( p );
}
/* the card of a far tree seen from direction V: its corner, and which photographs show it */
vec3 trCardP; vec2 trCardF;
void trCard( vec3 c, vec3 V, vec3 E, float W, float H ) {
  vec3 R = normalize( vec3( V.z + 1e-5, 0.0, -V.x ) ), U = cross( V, R );
  trCardP = c + R * ( position.x * E.x * W ) + U * ( position.y * E.y * mix( H, W, V.y * V.y ) );
  float e = asin( clamp( V.y, 0.0, 0.9999 ) );
  trCardF = vec2( fract( atan( trC * V.x + trS * V.z, trC * V.z - trS * V.x ) / ${TR_TAU.toFixed(6)} + 1.0 ) * ${IMP_AZ.toFixed(1)},
    e < 0.7854 ? e / 0.3927 : min( 2.0 + ( e - 0.7854 ) / 0.5236, 3.0 ) );
}
/* its size: as the finer tiers run out with distance the survivors grow a little, so the
   canopy's cover holds while its count falls (more than this and an island wears umbrellas) */
vec2 trSize() {
  float g = smoothstep( 600.0, 900.0, trD ) + smoothstep( 1250.0, 1700.0, trD );
  return vec2( aB.x * ( 1.0 + 0.14 * g + 0.08 * smoothstep( 2000.0, 2700.0, trD ) ), aA.w * ( 1.0 + 0.05 * g ) );
}`;
/** The atlas square a far tree's fragment reads: q = −1..1 across the card, col = which side (0..7), row = which height. */
const TR_PICK = `
float trIgn( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
vec2 trPick( vec2 q, float col, float row, vec2 block ) {
  return ( vec2( mod( col, ${IMP_AZ.toFixed(1)} ), min( row, ${(IMP_EL - 1).toFixed(1)} ) ) + block + 0.5 + ${(IMP_IN / 2).toFixed(3)} * clamp( q, -1.0, 1.0 ) ) / 16.0;
}`;
const TR_VERT_PARS = `
varying vec4 vTrF;                     // fade, far 0..1, sun, leaf
varying vec3 vTrC;
#if TR_ROLE == 1
varying vec4 vTrQ;                     // card −1..1, photograph
varying vec4 vTrB;                     // atlas block, yaw
#elif TR_ROLE == 3
varying vec3 vTrO, vTrM;
attribute vec4 aCol;
#else
varying vec2 vTrU;
attribute vec4 aCol;
#endif
${TR_INST}`;
// (runs in place of <beginnormal_vertex>, the first chunk that needs any of it)
const TR_VERT = `
trInst();
vec3 trP, objectNormal;
#if TR_ROLE == 1
{
  vec2 z = trSize(); int v = int( floor( aB.z ) );
  vec3 E = uImpE[ v ], c = aA.xyz + vec3( 0.0, E.z * z.y, 0.0 ), V = normalize( uCam - c );
  trCard( c, V, E, z.x, z.y );
  trP = trCardP; objectNormal = V;
  vTrQ = vec4( position.xy, trCardF );
  vTrB = vec4( float( v & 1 ) * ${IMP_AZ.toFixed(1)}, float( v >> 1 ) * ${IMP_EL.toFixed(1)}, trC, trS );
  vTrF = vec4( trA, trL, trSun( aA.xyz + vec3( 0.0, z.y * ( 0.55 + 0.40 * position.y ), 0.0 ) + uNatSun * ( z.x * 0.5 + 1.5 ) ), 0.85 );
  vTrC = aC.rgb;
}
#else
{
  vec3 p = position; p.xz *= aB.x; p.y *= aA.w;
  p.xz = vec2( trC * p.x - trS * p.z, trS * p.x + trC * p.z );
  objectNormal = vec3( trC * normal.x - trS * normal.z, normal.y, trS * normal.x + trC * normal.z );
#if TR_ROLE != 3
  float a = aB.y * 3.0 + 1.0;
  p.xz += p.y * 0.07 * fract( aB.y * 7.7 ) * vec2( cos( a ), sin( a ) );
  p.xz += aCol.a * p.y * 0.011 * vec2( sin( uTime * 1.15 + aA.x * 0.13 + position.x * 5.0 ), cos( uTime * 0.93 + aA.z * 0.11 + position.z * 5.0 ) );
  vTrU = uv;
#else
  vTrO = position * vec3( aB.x, aA.w, aB.x ) + aA.xzy; vTrM = normal;
#endif
  trP = p + aA.xyz;
  vTrF = vec4( trA, trL, trSun( trP + uNatSun * 1.3 ), aCol.a );
  // (the tint is the leaves': an autumn crown does not stand on a red trunk)
  vTrC = mix( vec3( dot( aC.rgb, vec3( 0.333 ) ) ), aC.rgb, aCol.a ) * aCol.rgb;
}
#endif`;
const TR_POS = `#include <project_vertex>
#if TR_ROLE == 1
// a card stands in the middle of its crown: bring its depth to the crown's near side, or
// the ground behind would cut into it
{ vec4 n = projectionMatrix * viewMatrix * vec4( trP + objectNormal * aB.x * 0.45, 1.0 ); gl_Position.z = n.z / n.w * gl_Position.w; }
if ( trA <= 0.0 || trL <= 0.0 || aA.w <= 0.0 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
#elif TR_ROLE == 0
if ( trA <= 0.0 || trL >= 1.0 || aA.w <= 0.0 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
#else
if ( trA <= 0.0 || aA.w <= 0.0 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
#endif`;
const TR_FRAG_PARS = `
varying vec4 vTrF;
varying vec3 vTrC;
uniform sampler2D uLeaf, uImpC, uImpN, uRock;
#if TR_ROLE == 1
varying vec4 vTrQ;
varying vec4 vTrB;
#elif TR_ROLE == 3
varying vec3 vTrO, vTrM;
#else
varying vec2 vTrU;
#endif
float trCov;
${CARD_GLSL}
${TR_PICK}`;
// how much of the tree is there: its outer fade, times its side of the near/far swap. The
// far card is all there before the model starts to go, so no swap ever opens a hole. With
// coverage at hand the pixel's own samples carry the fade and the dither only fills in
// between their steps; without it, it is all dither
const TR_FADE = `#include <clipping_planes_fragment>
float trK = vTrF.x, trB = trIgn( gl_FragCoord.xy );
#if TR_ROLE == 0
trK *= clamp( 2.0 - 2.0 * vTrF.y, 0.0, 1.0 );
#elif TR_ROLE == 1
trK *= clamp( 2.0 * vTrF.y, 0.0, 1.0 );
#endif
#ifdef TR_A2C
if ( trK <= 0.0 ) discard;
#else
if ( trK <= trB ) discard;
#endif`;
// the leaf (or the photograph, or the stone) under this fragment: colour, cover, normal
const TR_SURF = `
vec3 trNv;
{
#if TR_ROLE == 1
  // the two nearest sides melt into each other; between two heights the swap is dithered,
  // in a band too narrow to notice
  vec2 dx = dFdx( vTrQ.xy ) * ${(IMP_IN / 32).toFixed(4)}, dy = dFdy( vTrQ.xy ) * ${(IMP_IN / 32).toFixed(4)};
  float col = floor( vTrQ.z ), wc = smoothstep( 0.25, 0.75, vTrQ.z - col );
  float row = floor( vTrQ.w + 0.5 + ( trIgn( gl_FragCoord.xy + 5.7 ) - 0.5 ) * 0.14 );
  vec2 u0 = trPick( vTrQ.xy, col, row, vTrB.xy ), u1 = trPick( vTrQ.xy, col + 1.0, row, vTrB.xy );
  vec4 c = mix( textureGrad( uImpC, u0, dx, dy ), textureGrad( uImpC, u1, dx, dy ), wc );
  vec4 m = mix( textureGrad( uImpN, u0, dx, dy ), textureGrad( uImpN, u1, dx, dy ), wc );
  trCov = smoothstep( 0.10, 0.58, c.a );
  if ( trCov <= 0.02 ) discard;
  vec3 k = c.rgb / c.a, n = m.rgb / max( m.a, 0.02 ) * 2.0 - 1.0;
  diffuseColor.rgb *= k * k * vTrC;
  trNv = normalize( mat3( viewMatrix ) * vec3( vTrB.z * n.x - vTrB.w * n.z, n.y, vTrB.w * n.x + vTrB.z * n.z ) );
#elif TR_ROLE == 3
  vec3 b = abs( vTrM ); b /= b.x + b.y + b.z;
  vec3 o = vTrO / 9.0;
  vec4 t = texture2D( uRock, o.xz ) * b.y + texture2D( uRock, o.zy ) * b.x + texture2D( uRock, o.xy ) * b.z;
  diffuseColor.rgb *= vTrC * vec3( 0.30, 0.285, 0.265 ) * ( 0.35 + 1.0 * t.w ) * ( 0.45 + 0.75 * t.z );
  trNv = normalize( normalize( vNormal ) + vec3( t.xy * 2.0 - 1.0, 0.0 ) * 0.7 );
  trCov = 1.0;
#else
  vec4 t = texture2D( uLeaf, vTrU );
  t.xyz /= max( t.a, 0.02 );                     // (the sheet is empty, black, round a leaf: without this every leaf has a dark outline)
  vec2 d = max( abs( dFdx( vTrU ) ), abs( dFdy( vTrU ) ) );
  // a leaf far off is smaller than a texel's average says: keep the crown closed
  float a = t.a * ( 1.0 + 0.20 * max( log2( max( d.x, d.y ) * 1024.0 ), 0.0 ) );
  // …and a card seen edge-on is not a leaf but a line
  vec3 f = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
  a *= mix( 1.0, smoothstep( 0.04, 0.30, abs( dot( f, normalize( vViewPosition ) ) ) ), vTrF.w );
  trCov = smoothstep( 0.26, 0.70, a );
  if ( trCov <= 0.02 ) discard;
  diffuseColor.rgb *= vTrC * ( 0.22 + 1.25 * t.z );
  trNv = normalize( normalize( vNormal ) + cardTilt( -vViewPosition, vTrU, t.xy - 0.5 ) * 1.25 );
#endif
#ifdef TR_A2C
  if ( trK < 1.0 ) { trCov = trCov * trK + ( trB - 0.5 ) * 0.25; if ( trCov <= 0.0 ) discard; }
#else
  if ( trCov < 0.5 ) discard;
#endif
}`;
// Lambert, but a leaf is not a wall: light wraps a little round the far side of a clump,
// and with the sun behind it a crown glows through, brightest at its thin edges
const TR_LIGHT = `#include <lights_lambert_pars_fragment>
void RE_Direct_Leaf( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
  float d = dot( geometryNormal, directLight.direction ), w = 0.38 * vTrF.w;
  float back = vTrF.w * pow( saturate( -dot( geometryViewDir, directLight.direction ) ), 3.0 ) * saturate( 0.75 - 0.6 * d ) * 0.55;
  reflectedLight.directDiffuse += directLight.color * BRDF_Lambert( material.diffuseColor ) * ( saturate( ( d + w ) / ( 1.0 + w ) ) + back * vec3( 1.35, 1.30, 0.55 ) );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Leaf`;
/** `own`: another way to place the plant, for meadow.js: its own { name, uniforms, pars, vert, pos } in the vertex shader. */
function treeMaterial(role, own = null) {
  const m = new THREE.MeshLambertMaterial({ side: role === ROLE_ROCK ? THREE.FrontSide : THREE.DoubleSide });
  m.defines = { TR_ROLE: role };
  if (TR_MSAA && role !== ROLE_ROCK) {
    // alpha says how much of the pixel a leaf covers, and must not reach the canvas: the
    // page would show through (so: colour replaces, the canvas keeps its own alpha)
    m.defines.TR_A2C = 1;
    m.alphaToCoverage = true;
    m.blending = THREE.CustomBlending;
    m.blendSrc = THREE.OneFactor; m.blendDst = THREE.ZeroFactor;
    m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor;
  }
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, HAZE_U, TR_U, TREE_TEX, SUN_U, { uRock: LAND_TEX.uRock }, own ? own.uniforms : null);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + (own ? own.pars : TR_VERT_PARS))
      .replace('#include <beginnormal_vertex>', own ? own.vert : TR_VERT)
      .replace('#include <begin_vertex>', 'vec3 transformed = trP;')
      .replace('#include <project_vertex>', own ? own.pos : TR_POS);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>' + TR_FRAG_PARS)
      .replace('#include <clipping_planes_fragment>', TR_FADE)
      .replace('#include <color_fragment>', TR_SURF)
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0; vec3 normal = trNv; vec3 nonPerturbedNormal = normal;')
      .replace('#include <lights_lambert_pars_fragment>', TR_LIGHT)
      .replace('#include <lights_fragment_begin>', sunLitLoop('vTrF.z', '0.4'))
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= vec3( 2.10, 2.05, 1.85 );')
      .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n#ifdef TR_A2C\n  gl_FragColor.a = trCov;\n#endif');
  };
  m.customProgramCacheKey = () => 'vs-trees' + role + (own ? own.name : '');
  return m;
}

// ─────────────────────── state (allocated only when NATURE is on) ───────────────────────
let MATS = [];
const SPECIES = [];   // { mesh, geo, A, B, C (Float32Array), owner, count, cap, tris, d*/n*/st*: dirty lists per attribute }
// records: one per lattice candidate, layer-major then slot-major, so a candidate's
// record id is fixed. recD / recL: its near model's and its far card's instance (-1 =
// none). recHz: how high the land rises in front of the sun there (0..1).
let recX, recY, recZ, recIY, recH, recW, recRY, recHz, recCol, recFR, recD, recL, recSp, recIsl, recFl;
let treeGen = 0;                         // counts changes to the standing trees (treeShadows.js)
let trNear = TR_N0 + TR_NJ + TR_NB;      // no near model beyond this
let triUsed = 0, _stamp = 1;
let islSX, islSZ, islSR, islSRot, islSSx, islSLive;
let _lastOX = 1e9, _lastOZ = 1e9, _camX = 1e9, _camZ = 1e9;
const workL = new Int32Array(TR_WORK), workS = new Int32Array(TR_WORK), workD = new Float32Array(TR_WORK);
let workN = 0;
let _isN = -1;                           // slotIslY output: which island won
const FL_RIVER = 1, FL_ON = 2;           // record flags: stands in the river's domain; planted

// ─────────────────────── ground under a tree ───────────────────────
/**
 * Which drawn surface covers bucket (bx, bz) of layer L under the current clipmap: 1 =
 * wholly in the fine ring's interior (raw lattice heights, the same triangles whatever
 * the snap), 2 = wholly in the coarse ring clear of the hole and of the rim fade
 * (likewise), -1 = anything that moves with the snap origin — it touches the stitched
 * seam row, spans both rings or reaches the sinking rim — and is re-read on every
 * re-snap. A bucket whose key changes is re-read too (it moved from one ring to the other).
 */
function slotKeyFor(L, bx, bz) {
  const x0 = bx * L.cell - _terOX, x1 = x0 + L.cell;
  const z0 = bz * L.cell - _terOZ, z1 = z0 + L.cell;
  const fi = TR_FINE_H - TER_C;              // the seam row's quads start here
  if (x0 >= -fi && x1 <= fi && z0 >= -fi && z1 <= fi) return 1;
  const outside = x1 <= -TR_FINE_H || x0 >= TR_FINE_H || z1 <= -TR_FINE_H || z0 >= TR_FINE_H;
  const m = Math.max(Math.abs(x0), Math.abs(x1), Math.abs(z0), Math.abs(z1));
  return outside && m <= TR_RIM - TER_CC ? 2 : -1;     // (a quad reaches one cell past)
}

/** Does island n's footprint touch bucket (bx, bz) of layer L? */
function islTouches(L, n, bx, bz) {
  const o = islands[n];
  if (!o.live) return false;
  const dx = (bx + 0.5) * L.cell - o.x, dz = (bz + 0.5) * L.cell - o.z;
  const rr = o.R * 2.0 + L.cell * 0.72;
  return dx * dx + dz * dz < rr * rr;
}

/** Highest island surface at a point among slot s's islands (-1e9 = none). */
function slotIslY(L, s, x, z) {
  const mask = L.isl[s];
  let best = -1e9;
  _isN = -1;
  if (!mask) return best;
  for (let k = 0; k < ISL_N; k++) {
    if (!(mask & (1 << k))) continue;
    const y = islRenderedY(k, x, z);
    if (y > best && y >= 0) { best = y; _isN = k; }
  }
  return best;
}

/** Visible ground under record r: whichever surface the renderer draws on top. */
function recGround(r) {
  const m = terRenderedY(recX[r], recZ[r]);
  return recIY[r] > m ? recIY[r] : m;
}

// ─────────────────────── the river's drawn water ───────────────────────
const TR_FV = (TER_NI + 1) * (TER_NI + 1);
let rvPosA = null, rvDatA = null, _rvVer = -1;
/**
 * Highest drawn water around (x, z): the river sheet's water line at any wet corner
 * of the lattice quad covering the point (the sheet is the terrain's own two rings
 * around rvMesh.position), or -1e9 where it draws none.
 */
function rvWaterY(x, z) {
  if (!rvPosA || !rvMesh.visible) return -1e9;
  const ox = rvMesh.position.x, oz = rvMesh.position.z;
  let n1, q;
  const fi = (x - ox) / TER_C + TER_NI * 0.5, fj = (z - oz) / TER_C + TER_NI * 0.5;
  if (fi >= 0 && fj >= 0 && fi < TER_NI && fj < TER_NI) {
    n1 = TER_NI + 1; q = Math.floor(fj) * n1 + Math.floor(fi);
  } else {
    const gi = (x - ox) / TER_CC + TER_NO * 0.5, gj = (z - oz) / TER_CC + TER_NO * 0.5;
    if (!(gi >= 0 && gj >= 0 && gi < TER_NO && gj < TER_NO)) return -1e9;
    n1 = TER_NO + 1; q = TR_FV + Math.floor(gj) * n1 + Math.floor(gi);
    // the far ring's ribbon is DRAPED a fixed height over the drawn bed across every
    // quad it touches (rivers.js RV_DRAPE), so a corner water line means nothing there:
    // what decides is how opaque the ribbon is at the point — its coverage, lerped
    // across the quad. Where it clearly shows, the water is over anything on the bed.
    const u = gi - Math.floor(gi), v = gj - Math.floor(gj), D = rvDatA;
    const m = (D[q * 4 + 1] * (1 - u) + D[(q + 1) * 4 + 1] * u) * (1 - v)
            + (D[(q + n1) * 4 + 1] * (1 - u) + D[(q + n1 + 1) * 4 + 1] * u) * v;
    return m > TR_RIV_FAR_M ? 1e9 : -1e9;
  }
  let w = -1e9;
  for (const c of [q, q + 1, q + n1, q + n1 + 1]) {
    if (rvDatA[c * 4 + 1] > 0 && rvDatA[c * 4] > -0.25 && rvPosA[c * 3 + 1] > w) w = rvPosA[c * 3 + 1];
  }
  return w;
}

// ─────────────────────── instances ───────────────────────
// one dirty list per attribute: a re-placed tree sends only aA, a late arrival's birth
// time only aB; aC (tint, fade radius) changes only when an instance is added or moved
function dirtyA(S, i) { if (S.stA[i] !== _stamp) { S.stA[i] = _stamp; S.dA[S.nA++] = i; } }
function dirtyB(S, i) { if (S.stB[i] !== _stamp) { S.stB[i] = _stamp; S.dB[S.nB++] = i; } }
function dirtyC(S, i) { if (S.stC[i] !== _stamp) { S.stC[i] = _stamp; S.dC[S.nC++] = i; } }

/** Write record r's placement (aA) into instance i of S. */
function instPlace(S, i, r) {
  let h = recH[r];
  // a tree whose drawn ground went under the sea (a coarse-ring facet on a coast can
  // drop below the waterline; at that range a wading trunk does not read, so only a
  // clearly drowned one goes) or into the river hides — and one that comes back out
  // dissolves in again instead of popping
  if (recY[r] < TR_SEA_HIDE) h = 0;
  else if (recFl[r] & FL_RIVER) {
    const w = rvPosA ? rvWaterY(recX[r], recZ[r]) : RV_LEVEL + TR_RIV_DRY;
    if (recY[r] < w + TR_RIV_SHOW) h = 0;
  }
  const k = i * 4;
  if (h > 0 && S.A[k + 3] <= 0 && S.owner[i] === r) { S.B[k + 3] = G.realTime; dirtyB(S, i); }
  // (a re-read that lands on the same drawn ground is not sent again)
  const y = Math.fround(recY[r] - 0.4), hf = Math.fround(h);
  if (S.A[k] === recX[r] && S.A[k + 1] === y && S.A[k + 2] === recZ[r] && S.A[k + 3] === hf) return;
  S.A[k] = recX[r]; S.A[k + 1] = y; S.A[k + 2] = recZ[r]; S.A[k + 3] = hf;
  dirtyA(S, i);
}
/**
 * Would instance (record r, in a mesh of `role`) show right now — inside its tier's
 * fade and on its side of the near/far cross-fade, as the shader works it out (with the
 * per-tree jitter at its widest)? An instance that would must dissolve in, not pop.
 */
function recDist(r) {
  const c = camera.position, dx = recX[r] - c.x, dy = (recY[r] - c.y) * TR_ALT_W, dz = recZ[r] - c.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
function instVisible(r, role) {
  const d = recDist(r);
  if (d > recFR[r]) return false;
  return role === ROLE_NEAR ? d < trNear : role === ROLE_FAR ? d > TR_U.uTrN.value : true;
}
/**
 * Append record r to species mesh sp; returns the instance index or -1 (full).
 * `birth`: the time it starts to dissolve in (now), or B_SWAP for a LOD swap or a
 * re-add — instant while the shader's distance fades still hide it, faded otherwise
 * — or B_INSTANT (boot, teleports: a new scene, nothing to pop from).
 */
function instAdd(sp, r, birth) {
  const S = SPECIES[sp];
  if (S.count >= S.cap || triUsed + S.tris > TR_TRI_BUDGET) return -1;
  const i = S.count++;
  S.geo.instanceCount = S.count; S.mesh.visible = true;
  S.owner[i] = r;
  triUsed += S.tris;
  instPlace(S, i, r);
  const k = i * 4, c = recCol[r];
  if (birth === B_SWAP) birth = instVisible(r, S.role) ? G.realTime : B_INSTANT;
  S.B[k] = recW[r] * recH[r]; S.B[k + 1] = recRY[r]; S.B[k + 2] = recHz[r] + (sp === SP_FAR ? SP_VAR[recSp[r]] : 0); S.B[k + 3] = birth;
  S.C[k] = (c & 1023) / 512; S.C[k + 1] = ((c >>> 10) & 1023) / 512; S.C[k + 2] = ((c >>> 20) & 1023) / 512;
  S.C[k + 3] = recFR[r];
  dirtyB(S, i); dirtyC(S, i);
  return i;
}
/** Remove instance i of mesh sp (swap-remove: the last one moves into the hole). */
function instKill(sp, i) {
  const S = SPECIES[sp], last = S.count - 1;
  if (i !== last) {
    S.A.copyWithin(i * 4, last * 4, last * 4 + 4);
    S.B.copyWithin(i * 4, last * 4, last * 4 + 4);
    S.C.copyWithin(i * 4, last * 4, last * 4 + 4);
    const rr = S.owner[last];
    S.owner[i] = rr;
    if (recD[rr] === last && recSp[rr] === sp) recD[rr] = i; else recL[rr] = i;
    dirtyA(S, i); dirtyB(S, i); dirtyC(S, i);
  }
  S.count = last; S.geo.instanceCount = last; S.mesh.visible = last > 0;
  triUsed -= S.tris;
}
/** Put record r in the far mesh (if it has photographs) and, while `near`, in its model's. */
function recShow(r, near, birth) {
  const sp = recSp[r];
  if (recL[r] < 0 && SP_VAR[sp] >= 0) recL[r] = instAdd(SP_FAR, r, birth);
  if (near && recD[r] < 0) recD[r] = instAdd(sp, r, birth);
  else if (!near && recD[r] >= 0) { instKill(sp, recD[r]); recD[r] = -1; }
}
function recKill(r) {
  if (recD[r] >= 0) { instKill(recSp[r], recD[r]); recD[r] = -1; }
  if (recL[r] >= 0) { instKill(SP_FAR, recL[r]); recL[r] = -1; }
  recFl[r] = 0; treeGen++;
}
const recLive = (r) => (recFl[r] & FL_ON) !== 0;
/** How far off record r still wants its model: things without a far card, all the way. */
const recReach = (r) => (SP_VAR[recSp[r]] >= 0 ? trNear : recFR[r]);
function recReplace(r) {
  if (recD[r] >= 0) instPlace(SPECIES[recSp[r]], recD[r], r);
  if (recL[r] >= 0) instPlace(SPECIES[SP_FAR], recL[r], r);
}

// ─────────────────────── one candidate ───────────────────────
/** Pack a linear tint (each channel 0..2) into 30 bits. */
function packCol(r, g, b) {
  const q = (v) => Math.max(0, Math.min(1023, Math.round(v * 512)));
  return (q(r) | (q(g) << 10) | (q(b) << 20)) >>> 0;
}
/**
 * Decide and plant the tree (if any) for candidate (u, v) of tier t in slot s of
 * layer L. Everything that decides WHETHER and WHAT is hashed from the world lattice
 * cell; only the base height reads the current clipmap. An empty candidate just
 * leaves its record unplanted.
 */
function plant(L, s, t, u, v, birth) {
  const T = L.tiers[t];
  const r = L.base + s * L.cand + T.off + v * T.n + u;
  if (recLive(r)) return;
  const n = T.n, sp = L.cell / n;
  const gx = L.bx[s] * n + u, gz = L.bz[s] * n + v, salt = T.salt;
  // the jitter spans the whole cell: no rows, no columns
  const x = (gx + natHash(gx, gz, salt)) * sp;
  const z = (gz + natHash(gx, gz, salt + 1)) * sp;
  const cvx = x - carrier.position.x, cvz = z - carrier.position.z;
  if (cvx * cvx + cvz * cvz < TR_CV_CLEAR * TR_CV_CLEAR) return;

  // ── ground: the BIOME comes from the mainland field or an island, whichever is
  //    higher in truth; the base sits on whichever surface is drawn on top here,
  //    because a coarse-ring facet can stand above the shore of an island ──
  const kind = T.kind, ground = kind === K_GROUND;
  const e = terrainElev(x, z), iy = slotIslY(L, s, x, z);
  let ge = e, onIsl = -1;
  if (iy > e) { ge = iy; onIsl = _isN; }
  else if (L.far[s]) return;             // mainland, beyond where its trees are drawn
  if (ge < TR_DRY || ge > (ground ? TREELINE + 70 : TREELINE)) return;
  let slope, rip = 0, flo = 0, fl = 0;
  if (onIsl < 0) {
    // the canyon river: its floor belongs to the water, its banks to the willows
    const gor = terGorge(x, z);
    if (gor > TR_RIV_G) {
      if (e < (rvPosA ? TR_RIV_LOW : RV_LEVEL + TR_RIV_DRY)) return;
      fl = FL_RIVER;
      rip = smoothstep(TR_RIV_G, 0.75, gor) * (1 - smoothstep(RV_LEVEL + 8, RV_LEVEL + 30, e));
      flo = smoothstep(0.86, 0.97, gor) * (1 - smoothstep(RV_LEVEL + 4, RV_LEVEL + 12, e));
      // the bank's growth comes in THICKETS with open gravel between, not as a carpet
      rip *= 0.15 + 0.85 * smoothstep(0.42, 0.68, natNoiseRot(x, z, 70, 0.276, 0.961, 77));
    }
    slope = terSlopeAt(x, z);            // the painter's own forest slope (one definition)
  } else slope = islSlopeAt(onIsl, x, z);

  const dens = forestDensity(x, z, ge, slope);
  const hA = natHash(gx, gz, salt + 2), hB = natHash(gx, gz, salt + 3);
  const hC = natHash(gx, gz, salt + 4), hD = natHash(gx, gz, salt + 5);
  const hE = natHash(gx, gz, salt + 8);
  const alp = smoothstep(FOREST_E1, TREELINE, ge);           // 0 in the forest, 1 at the tree line
  let spc = -1, h = 0, wid = 1;
  let cr = 1, cg = 1, cb = 1;

  if (ground) {
    // ── the ground cover: reeds and scrub on the river banks, boulders on the gorge
    //    floor, the scree and the high country, the odd one anywhere ──
    const pReed = rip > 0 && e < RV_LEVEL + 6 && slope < 0.35 ? 0.30 * rip : 0;
    const pRock = 0.08 * smoothstep(0.1, 0.6, rip) + 0.035 * smoothstep(0.45, 0.95, slope) * smoothstep(26, 40, ge)
      + 0.04 * smoothstep(FOREST_E1 - 10, TREELINE + 10, ge) + 0.008;
    // the scrub: thickest along a stand's margin, some under the canopy, scattered on
    // the meadows and through the alpine band, and in the bank's thickets
    const pBush = (slope < 0.75 ? (0.24 + 0.22 * flo) * rip + (0.42 * dens * (1 - dens) + 0.07 * dens + 0.025) * (1 - alp)
      + 0.16 * alp : 0) * (0.18 + 2.1 * smoothstep(0.48, 0.70, natNoiseRot(x, z, 34, 0.31, 0.951, 83)))
      * (1 - smoothstep(TREELINE - 8, TREELINE + 14, ge));
    if (hA < pReed) {
      spc = SP_REED; h = 2.2 + 2.0 * hC; wid = 1.3 + 0.6 * hB;
      cr = 0.9 + 0.25 * hD; cg = 0.9 + 0.15 * hD; cb = 0.85;
    } else if (hA < pReed + pRock) {
      spc = SP_ROCK; h = 1.3 + 3.4 * hC * hC * hC; wid = 1.1 + 0.6 * hB;
      // warm sandstone in the gorge, cool granite elsewhere
      const w = fl ? 0.7 : 0.15 + 0.3 * hD;
      cr = 0.9 + 0.35 * w; cg = 0.92 + 0.12 * w; cb = 1.02 - 0.2 * w;
      const k = 0.85 + 0.3 * hE; cr *= k; cg *= k; cb *= k;
    } else if (hA < pReed + pRock + pBush) {
      spc = SP_BUSH; h = (1.7 + 4.2 * hC * hC) * (1 - 0.3 * alp); wid = 1.1 + 0.5 * hB;
    } else return;
  } else {
    // ── trees ──
    // groves and openings inside a stand: a ~45-unit clump noise and ~130-unit glades
    const clump = natNoiseRot(x, z, 46, 0.423, 0.906, 71);
    const cl0 = 0.45 + 0.85 * smoothstep(0.22, 0.68, clump), gl = forestGlade(x, z);
    // the bank's own trees: a willow line along the river, outside the forest rule
    // …and on the gorge floor ONLY the thickets: the flat floor scores as forest, but
    // a canyon run down a carpet of trees would read as a hedge maze
    const dRip = Math.max(dens, rip * 0.75) * (1 - flo) + rip * 0.8 * flo;
    // where trees are few they stand in groves with open ground between, not in an orchard
    const cl = lerp(cl0, 1.55 * smoothstep(0.46, 0.68, clump), 0.88 * (1 - smoothstep(0.40, 0.85, dRip * (1 - 0.6 * flo)))) * gl;
    let p = Math.pow(dRip, 0.75) * cl * (1 - 0.82 * flo);
    if (kind === K_CORE) p = smoothstep(0.55, 0.92, dens) * cl * 0.9;
    else if (kind === K_STAND) p *= 0.55 + 0.45 * dRip;
    // age: old in the core, young at the margins, in the glades and up at the tree line
    const age = clamp01(dRip * 1.15 - 0.1 + (hE - 0.5) * 0.45) * (0.55 + 0.45 * cl) * (1 - 0.35 * alp);
    const base = kind === K_OLD ? 16 : kind === K_MID ? 13.5 : 10.5;
    const size = base * (0.55 + 0.6 * age) * (0.85 + 0.3 * hC) * (kind === K_OLD && hD > 0.86 ? 1.18 : 1);
    // palms ring the island beaches, outside the forest rule (that one starts at 6 and
    // ramps in over the beach band, which is exactly where palms want to be)
    const palmP = onIsl >= 0 && slope < 0.55 && kind !== K_CORE ? 0.42 * (1 - smoothstep(13, 24, ge)) : 0;
    if (hA < palmP) {
      spc = SP_PALM; h = 10 + 5 * hC; wid = 1.0 + 0.3 * hD;
    } else if (hA < palmP + p) {
      // species come in stands: conifers climb, broadleaf holds the lowlands and the
      // river banks, and a sharpened slow noise swaps whole groves between them
      const mix = natNoiseRot(x, z, 330, 0.857, -0.515, 41) - 0.5;
      const pc0 = onIsl >= 0 ? 0.04 + 0.75 * smoothstep(60, 135, ge) : 0.10 + 0.82 * smoothstep(32, 112, ge);
      const pc = smoothstep(0.25, 0.75, pc0 + mix * 1.5 - rip * 0.6);
      if (kind !== K_OLD && hB < 0.010 + 0.05 * alp) { spc = SP_SNAG; h = size * 0.80; wid = 1.0 + 0.4 * hD; }
      else if (hD < pc) {
        // spruce, and pine on the drier, higher ground
        spc = natHash(gx, gz, salt + 9) < 0.22 + 0.35 * alp ? SP_CONIFER2 : SP_CONIFER;
        h = size * 1.18 * (1 - 0.3 * alp); wid = (0.78 + 0.28 * hB) * (1 + 0.16 * dens);
        // blue-black spruce to warmer pine, a touch greyer up high
        const k = 0.86 + 0.16 * hE;
        cr = k * (0.95 + 0.12 * hC); cg = k; cb = k * (1.0 + 0.10 * alp + 0.08 * (hB - 0.5));
      } else {
        spc = natHash(gx, gz, salt + 9) < 0.42 ? SP_BROAD2 : SP_BROAD;
        h = size * 0.95; wid = (0.86 + 0.30 * hB) * (1 + 0.30 * dens);
        const k = 0.84 + 0.18 * hE;
        // olive to bronze, and the odd autumn crown
        const br = hC * hC;
        cr = k * (0.96 + 0.30 * br); cg = k * (1.0 - 0.06 * br); cb = k * (0.92 - 0.25 * br);
        if (hB > 0.975) { cr *= 1.55; cg *= 1.08; cb *= 0.60; }
        else if (hB > 0.955) { cr *= 1.40; cg *= 0.88; cb *= 0.6; }
        if (rip > 0.3) { cr *= 1.10; cg *= 1.12; cb *= 0.92; h *= 0.85; wid *= 1 - 0.25 * flo; }   // willows
      }
    }
    if (spc < 0) return;
    if (spc !== SP_BUSH) h = h < 6 ? 6 : h > 26 ? 26 : h;
    if (flo > 0 && spc !== SP_BUSH) h = Math.min(h, (10 - 3 * flo) * (0.65 + 0.6 * hE));   // low willows on the floor
  }
  if (spc === SP_BUSH) { const k = 0.85 + 0.2 * hE; cr *= k * (1 + 0.1 * (hC - 0.5)); cg *= k; cb *= k * 0.95; }

  recX[r] = x; recZ[r] = z; recIY[r] = iy; recY[r] = recGround(r); recH[r] = h; recW[r] = wid;
  recRY[r] = natHash(gx, gz, salt + 6) * TR_TAU;
  recHz[r] = Math.min(0.97, Math.max(0, onIsl >= 0 ? islHorizon(islands[onIsl], x, recY[r] + h * 0.7, z) : terHorizon(x, recY[r] + h * 0.7, z)) / 1.02);
  recIsl[r] = onIsl; recSp[r] = spc; recFl[r] = fl | FL_ON; treeGen++;
  recCol[r] = packCol(cr, cg, cb);
  // (never past the tier's own radius: the bucket drops the tier just beyond it, and a
  //  tree still drawn then would vanish whole)
  recFR[r] = Math.min(spc === SP_ROCK ? TR_ROCK_R : spc === SP_REED ? TR_REED_R : T.R, onIsl < 0 ? TR_MAIN_R : TR_ISL_R);
  if (fl) L.riv[s] = 1;
  recShow(r, recDist(r) < recReach(r) + 10, birth);
}

// ─────────────────────── buckets ───────────────────────
function slotClearTier(L, s, t) {
  const T = L.tiers[t], r0 = L.base + s * L.cand + T.off, r1 = r0 + T.n * T.n;
  for (let r = r0; r < r1; r++) if (recLive(r)) recKill(r);
}
function slotAssign(L, s, bx, bz) {
  for (let t = 0; t <= L.lv[s]; t++) slotClearTier(L, s, t);
  L.bx[s] = bx; L.bz[s] = bz; L.lv[s] = -1; L.dirty[s] = 0; L.riv[s] = 0; L.far[s] = 0; L.near[s] = 0;
  L.key[s] = slotKeyFor(L, bx, bz);
  let m = 0;
  for (let n = 0; n < ISL_N; n++) if (islTouches(L, n, bx, bz)) m |= 1 << n;
  L.isl[s] = m;
}
/** Plant every empty candidate of tier t. Returns the candidates evaluated. */
function slotFillTier(L, s, t, birth) {
  const n = L.tiers[t].n;
  for (let v = 0; v < n; v++) for (let u = 0; u < n; u++) plant(L, s, t, u, v, birth);
  return n * n;
}
/**
 * Move trees in and out of their near models as the camera passes: every bucket that
 * reaches into the near range, half of them a frame. The margins are wider than the jet
 * flies in two frames, so a model is always there before the shader shows it.
 */
function treeNear() {
  const c = camera.position, odd = G.frame & 1;
  for (let li = 0; li < LAYERS.length; li++) {
    const L = LAYERS[li];
    for (let s = odd; s < L.slots; s += 2) {
      if (!L.near[s]) continue;
      const r0 = L.base + s * L.cand, r1 = r0 + L.cand, off = L.near[s] === 2;
      if (off) L.near[s] = 0;
      for (let r = r0; r < r1; r++) {
        if (!recLive(r)) continue;
        const dx = recX[r] - c.x, dy = (recY[r] - c.y) * TR_ALT_W, dz = recZ[r] - c.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz), R = recReach(r);
        if (recD[r] < 0 ? d < R + 10 : off || d > R + 24) recShow(r, recD[r] < 0, B_SWAP);
      }
    }
  }
}
/**
 * Re-read the ground under a bucket's trees — after a clipmap re-snap, or with
 * `isl` after an island recycled over it (a new shore can bury a tree).
 */
function slotReheight(L, s, isl) {
  const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
  treeGen++;
  for (let r = r0; r < r1; r++) {
    if (!recLive(r)) continue;
    if (isl) recIY[r] = slotIslY(L, s, recX[r], recZ[r]);
    recY[r] = recGround(r);
    recReplace(r);
  }
}

/**
 * Walk every layer's table: re-key slots onto the buckets of the current window, set
 * each bucket's LOD state, drop tiers that fell out of range, and grow the NEAREST
 * buckets that want more, one tier at a time under a candidate budget. `sync` (boot,
 * teleports) fills everything within that radius in place, at once and unfaded.
 */
function treeScan(cx, cy, cz, sync) {
  const ay = cy * TR_ALT_W, ay2 = ay * ay;
  workN = 0;
  for (let li = 0; li < LAYERS.length; li++) {
    const L = LAYERS[li], tb = L.tbl, h0 = tb >> 1, hd = L.cell * 0.7072;
    const ocx = Math.round(_terOX / L.cell), ocz = Math.round(_terOZ / L.cell);
    for (let s = 0; s < L.slots; s++) {
      const sx = s % tb, sz = (s / tb) | 0;
      const bx = ocx - h0 + ((((sx - (ocx - h0)) % tb) + tb) % tb);
      const bz = ocz - h0 + ((((sz - (ocz - h0)) % tb) + tb) % tb);
      if (L.bx[s] !== bx || L.bz[s] !== bz) slotAssign(L, s, bx, bz);
      let want = -1, d = 1e9;
      const lv = L.lv[s];
      if (bx - ocx >= -L.win && bx - ocx < L.win && bz - ocz >= -L.win && bz - ocz < L.win) {
        const dx = (bx + 0.5) * L.cell - cx, dz = (bz + 0.5) * L.cell - cz;
        d = Math.sqrt(dx * dx + dz * dz + ay2);
        for (let t = 0; t < L.tiers.length; t++) {
          if (d < L.tiers[t].R + hd + TR_PAD + (lv >= t ? TR_HYST : 0)) want = t; else break;
        }
      }
      while (L.lv[s] > want) slotClearTier(L, s, L.lv[s]--);
      // buckets that reach into the near range are walked tree by tree (treeNear); one
      // that has just left it, once more, to put its last models away
      const nr = L.lv[s] >= 0 && d < L.reach + hd + TR_PAD;
      if (nr) L.near[s] = 1; else if (L.near[s] === 1) L.near[s] = 2;
      // OLD buckets past the mainland's tree range hold island trees only; coming back
      // in, they refill (the new trees are still past every fade, so nothing shows)
      if (L.cell > 136) {
        const lim = TR_MAIN_R + hd + TR_PAD, f = L.far[s] ? d > lim - TR_HYST : d > lim;
        if (f !== (L.far[s] === 1)) {
          L.far[s] = f ? 1 : 0;
          if (f) {
            const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
            for (let r = r0; r < r1; r++) if (recLive(r) && recIsl[r] < 0) recKill(r);
          } else if (L.lv[s] >= 0) L.dirty[s] = 1;
        }
      }
      if (want < 0 && L.lv[s] < 0) continue;
      if (sync && d < sync) {
        if (L.dirty[s]) { for (let t = 0; t <= L.lv[s]; t++) slotFillTier(L, s, t, B_INSTANT); L.dirty[s] = 0; }
        while (L.lv[s] < want) slotFillTier(L, s, ++L.lv[s], B_INSTANT);
        continue;
      }
      if (want <= L.lv[s] && !(L.dirty[s] && L.lv[s] >= 0)) continue;
      // keep the TR_WORK nearest (over all layers) in a tiny sorted list
      let k;
      if (workN < TR_WORK) k = workN++;
      else if (d < workD[TR_WORK - 1]) k = TR_WORK - 1;
      else continue;
      while (k > 0 && workD[k - 1] > d) { workS[k] = workS[k - 1]; workL[k] = workL[k - 1]; workD[k] = workD[k - 1]; k--; }
      workS[k] = s; workL[k] = li; workD[k] = d;
    }
  }
  if (sync >= 1e8) return;
  let budget = TR_EVAL;
  // (a budgeted fill is a late arrival only if it would show: B_SWAP decides per tree)
  for (let w = 0; w < workN && budget > 0; w++) {
    const L = LAYERS[workL[w]], s = workS[w], d = workD[w], hd = L.cell * 0.7072;
    if (L.dirty[s]) {
      for (let t = 0; t <= L.lv[s]; t++) budget -= slotFillTier(L, s, t, B_SWAP);
      L.dirty[s] = 0;
    }
    const t = L.lv[s] + 1;
    if (t < L.tiers.length && d < L.tiers[t].R + hd + TR_PAD) { budget -= slotFillTier(L, s, t, B_SWAP); L.lv[s] = t; }
  }
}

/** Islands recycle: when a record changes, its old trees go and its buckets refill. */
function treeIslands() {
  for (let n = 0; n < ISL_N; n++) {
    const o = islands[n];
    if (o.x === islSX[n] && o.z === islSZ[n] && o.R === islSR[n] && o.rot === islSRot[n]
        && o.sx === islSSx[n] && (o.live ? 1 : 0) === islSLive[n]) continue;
    const bit = 1 << n;
    for (let li = 0; li < LAYERS.length; li++) {
      const L = LAYERS[li];
      for (let s = 0; s < L.slots; s++) {
        const was = (L.isl[s] & bit) !== 0, now = islTouches(L, n, L.bx[s], L.bz[s]);
        if (was) {
          const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
          for (let r = r0; r < r1; r++) if (recLive(r) && recIsl[r] === n) recKill(r);
        }
        if (now) { L.isl[s] |= bit; L.dirty[s] = 1; } else L.isl[s] &= ~bit;
        if ((was || now) && L.lv[s] >= 0) slotReheight(L, s, true);
      }
    }
    islSX[n] = o.x; islSZ[n] = o.z; islSR[n] = o.R; islSRot[n] = o.rot; islSSx[n] = o.sx;
    islSLive[n] = o.live ? 1 : 0;
  }
}

/** The river rewrote its sheet (it follows the snap, a refill can land frames later). */
function treeRiver() {
  if (!rvPosA) return;
  const v = rvMesh.geometry.attributes.position.version;
  if (v === _rvVer) return;
  _rvVer = v;
  for (let li = 0; li < LAYERS.length; li++) {
    const L = LAYERS[li];
    for (let s = 0; s < L.slots; s++) {
      if (!L.riv[s] || L.lv[s] < 0) continue;
      const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
      for (let r = r0; r < r1; r++) if ((recFl[r] & FL_RIVER) && recLive(r)) recReplace(r);
    }
  }
}

/** The clipmap re-snapped: re-read the ground under every bucket whose ring changed. */
function treeResnap() {
  if (_terOX === _lastOX && _terOZ === _lastOZ) return;
  _lastOX = _terOX; _lastOZ = _terOZ;
  for (let li = 0; li < LAYERS.length; li++) {
    const L = LAYERS[li];
    for (let s = 0; s < L.slots; s++) {
      const k = slotKeyFor(L, L.bx[s], L.bz[s]);
      // an EMPTY bucket's key must follow the snap too: it is what tells the next
      // re-snap which ring its trees were planted on
      if (L.lv[s] < 0) { L.key[s] = k; continue; }
      if (k !== L.key[s] || k === -1) { L.key[s] = k; slotReheight(L, s, false); }
    }
  }
}

/**
 * Hand the touched instances to the renderer: each attribute's dirty list is sorted and
 * coalesced into at most TR_RUNS update ranges, so a frame uploads what changed. The
 * gap bridged between two runs doubles until the runs fit, so the ranges stay tight
 * (never one range from the first dirty instance to the last).
 */
const TR_RUNS = 24;
let _sortA = new Int32Array(0);
function flushList(list, n, at) {
  if (n === 0) return;
  if (_sortA.length < n) _sortA = new Int32Array(n * 2);
  const a = _sortA.subarray(0, n);
  a.set(list.subarray(0, n)); a.sort();
  // a frame that never rendered (hidden tab) leaves its ranges queued: collapse them
  if (at.updateRanges.length > 48) at.clearUpdateRanges(), at.addUpdateRange(0, at.array.length);
  let gap = 12;
  for (;;) {
    let runs = 1;
    for (let k = 1; k < n; k++) if (a[k] - a[k - 1] > gap) runs++;
    if (runs <= TR_RUNS) break;
    gap *= 2;
  }
  let i0 = a[0], i1 = a[0];
  for (let k = 1; k < n; k++) {
    const i = a[k];
    if (i - i1 <= gap) { i1 = i; continue; }
    at.addUpdateRange(i0 * 4, (i1 - i0 + 1) * 4); i0 = i1 = i;
  }
  at.addUpdateRange(i0 * 4, (i1 - i0 + 1) * 4);
  at.needsUpdate = true;
}
function treeFlush() {
  for (let k = 0; k < SPECIES.length; k++) {
    const S = SPECIES[k];
    flushList(S.dA, S.nA, S.aA);
    flushList(S.dB, S.nB, S.aB);
    flushList(S.dC, S.nC, S.aC);
    S.nA = 0; S.nB = 0; S.nC = 0;
  }
  _stamp = (_stamp + 1) >>> 0 || 1;
}

// ─────────────────────── boot ───────────────────────
function treesBoot() {
  // three's UUIDs draw from Math.random — give them a private stream (see the banner)
  natQuiet(() => {
    MATS = [treeMaterial(ROLE_NEAR), treeMaterial(ROLE_FAR), treeMaterial(ROLE_SOLO), treeMaterial(ROLE_ROCK)];
    const defs = [['conifer', 1500, ROLE_NEAR], ['broad', 1500, ROLE_NEAR], ['palm', 400, ROLE_NEAR],
      ['bush', 1200, ROLE_NEAR], ['snag', 300, ROLE_NEAR], ['rock', 1200, ROLE_ROCK],
      ['reed', 1200, ROLE_SOLO], ['conifer2', 900, ROLE_NEAR], ['broad2', 1200, ROLE_NEAR], ['card', 24000, ROLE_FAR]];
    const setCam = (r, sc, cam) => { cam.getWorldPosition(TR_U.uCam.value); };
    for (let k = 0; k < defs.length; k++) {
      const src = TREE_GEO[defs[k][0]], cap = defs[k][1], geo = new THREE.InstancedBufferGeometry();
      for (const n in src.attributes) geo.setAttribute(n, src.attributes[n]);
      geo.setIndex(src.index);
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
      const A = new Float32Array(cap * 4), B = new Float32Array(cap * 4), C = new Float32Array(cap * 4);
      const aA = new THREE.InstancedBufferAttribute(A, 4), aB = new THREE.InstancedBufferAttribute(B, 4);
      const aC = new THREE.InstancedBufferAttribute(C, 4);
      for (const a of [aA, aB, aC]) a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aA', aA); geo.setAttribute('aB', aB); geo.setAttribute('aC', aC);
      geo.instanceCount = 0;
      const mesh = new THREE.Mesh(geo, MATS[defs[k][2]]);
      mesh.frustumCulled = false;       // instances span the whole window
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      mesh.onBeforeRender = setCam;
      // near trees before the ground: what they hide is then never painted. (The far ones
      // after it: there it is the hills that hide the trees)
      if (defs[k][2] === ROLE_NEAR) mesh.renderOrder = -0.5;
      scene.add(mesh);
      SPECIES.push({ mesh, geo, A, B, C, aA, aB, aC, role: defs[k][2],
        owner: new Int32Array(cap), count: 0, cap, tris: geo.index.count / 3,
        dA: new Int32Array(cap), dB: new Int32Array(cap), dC: new Int32Array(cap), nA: 0, nB: 0, nC: 0,
        stA: new Uint32Array(cap), stB: new Uint32Array(cap), stC: new Uint32Array(cap) });
    }
    natSoon(...SPECIES.map((S) => S.mesh));
  }, 0x7EE5);
  let NR = 0;
  for (const L of LAYERS) {
    let off = 0;
    for (const T of L.tiers) { T.off = off; off += T.n * T.n; }
    L.cand = off; L.slots = L.tbl * L.tbl; L.base = NR; NR += L.slots * L.cand;
    L.reach = L.tiers.some((T) => T.kind === K_GROUND) ? Math.max(TR_ROCK_R, trNear) : trNear;
    L.bx = new Int32Array(L.slots).fill(1 << 30); L.bz = new Int32Array(L.slots).fill(1 << 30);
    L.lv = new Int8Array(L.slots).fill(-1); L.dirty = new Uint8Array(L.slots);
    L.near = new Uint8Array(L.slots); L.key = new Int32Array(L.slots); L.isl = new Uint16Array(L.slots);
    L.riv = new Uint8Array(L.slots); L.far = new Uint8Array(L.slots);
  }
  recX = new Float32Array(NR); recY = new Float32Array(NR); recZ = new Float32Array(NR);
  recIY = new Float32Array(NR); recH = new Float32Array(NR); recW = new Float32Array(NR);
  recRY = new Float32Array(NR); recHz = new Float32Array(NR); recCol = new Uint32Array(NR);
  recFR = new Float32Array(NR);
  recD = new Int32Array(NR).fill(-1); recL = new Int32Array(NR).fill(-1);
  recSp = new Uint8Array(NR); recIsl = new Int8Array(NR); recFl = new Uint8Array(NR);
  islSX = new Float64Array(ISL_N); islSZ = new Float64Array(ISL_N); islSR = new Float64Array(ISL_N);
  islSRot = new Float64Array(ISL_N); islSSx = new Float64Array(ISL_N); islSLive = new Int8Array(ISL_N);
  for (let n = 0; n < ISL_N; n++) {
    const o = islands[n];
    islSX[n] = o.x; islSZ[n] = o.z; islSR[n] = o.R; islSRot[n] = o.rot; islSSx[n] = o.sx;
    islSLive[n] = o.live ? 1 : 0;
  }
  _lastOX = _terOX; _lastOZ = _terOZ;
  // the river's drawn sheet, if it is the terrain-lattice sheet this file knows how to read
  const rg = rvMesh && rvMesh.geometry;
  if (rg && rg.attributes.rvData && rg.attributes.position
      && rg.attributes.position.count === TR_FV + (TER_NO + 1) * (TER_NO + 1)) {
    rvPosA = rg.attributes.position.array; rvDatA = rg.attributes.rvData.array;
    _rvVer = rg.attributes.position.version;
  }
  // the whole window, before frame 1: a headless shot is a single frame
  const c = camera.position, p = G.player.root.position;
  const bx = c.lengthSq() > 0 ? c : p;
  _camX = bx.x; _camZ = bx.z;
  TR_U.uCam.value.copy(bx);
  treeScan(bx.x, bx.y, bx.z, 1e9);
  treeFlush();
  // (the first draw sends every buffer whole: what is queued so far would go up twice)
  for (const S of SPECIES) for (const a of [S.aA, S.aB, S.aC]) a.clearUpdateRanges();

  registerSystem('trees', 36, () => {
    for (const m of MATS) m.color.copy(islMat.color);   // the day→dusk land tint, so trees grade with the ground
    TR_U.uTime.value = G.realTime;
    // a machine at the bottom of the resolution ladder gets its far cards sooner
    const n0 = FX_LOW ? TR_N1 : TR_N0;
    if (TR_U.uTrN.value !== n0) { TR_U.uTrN.value = n0; trNear = n0 + TR_NJ + TR_NB; }
    treeIslands();
    treeResnap();
    treeRiver();
    const cp = camera.position;
    const jx = cp.x - _camX, jz = cp.z - _camZ;
    _camX = cp.x; _camZ = cp.z;
    treeScan(cp.x, cp.y, cp.z, jx * jx + jz * jz > TR_JUMP * TR_JUMP ? TR_SYNC : 0);
    treeNear();
    treeFlush();
  }, { always: true });

  if (G.dev) window.__TREES = { SPECIES, LAYERS, tris: () => triUsed,
    rec: () => ({ recX, recY, recZ, recIY, recD, recL, recSp, recIsl, slotKeyFor, recGround }),
    count: () => SPECIES.map((S) => S.count),
    /** every visible instance as [x, ground y, z, height, species] — for ground probes */
    bases: () => {
      const o = [];
      for (let k = 0; k < SPECIES.length; k++) {
        const S = SPECIES[k];
        for (let i = 0; i < S.count; i++) if (S.A[i * 4 + 3] > 0) o.push([S.A[i * 4], S.A[i * 4 + 1] + 0.4, S.A[i * 4 + 2], S.A[i * 4 + 3], k]);
      }
      return o;
    } };
}

if (NATURE) treesBoot();

export {
  SPECIES,
  SP_FAR,
  TR_INST,
  TR_PICK,
  TR_U,
  treeGen,
  treeMaterial,
};
