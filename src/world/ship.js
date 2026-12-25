// VAPOR STRIKE — src/world/ship.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { smoothstep } from '../core/math.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { SUN_DIR, sunLight } from '../render/sky.js';
import { NATURE, natQuiet } from './nature.js';
import { HAZE_U, SKY_GLSL } from './haze.js';
import { seaShore } from './ocean.js';
import { CLOUD_GLSL, NOISE_GLSL, SUN_U } from './land.js';
import { natBake } from './landArt.js';
import { CV_DECK_Y, _catPhase, carrier, cvAir, cvMats, cvRadar } from './carrier.js';
import { DK_H, DK_W, DK_X0, DK_X1, DK_Z0, DK_Z1, K, SHIP } from './shipArt.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SHIP — what the carrier is made of  (order 32.5, NATURE only)
//
// The classic hull, deck, glass and wake stay built but are not drawn; the shape from
// shipArt.js stands in their place, under the same moving group.
//  • STEEL: plates and welds, dents between the frames, rust that runs down, a black band
//    at the waterline, wet where the sea reaches; windows that mirror the sky.
//  • DECK: worn non-skid and paint. Its paint sheet is sharpened as you come close.
//  • SHADOWS on the deck are exact and cost next to nothing: the deck is flat, so island,
//    mast, gear and parked aircraft are simply squashed onto it along the sun's rays, once,
//    into a sheet in deck coordinates. Redrawn only when the sun or the ship has turned, or
//    while a jet stands on the catapult.
//  • THE SEA is told where the ship is (seaShore.U.uShip): waves.js then mirrors it, puts out
//    the sun in its lee, and breaks white along its sides and behind it.
// Decoration only: what is solid is carrier.js's cvHeightAt(), as before.
// ══════════════════════════════════════════════════════════════
if (NATURE) natQuiet(() => {
  for (const k of ['steel', 'deck', 'glass', 'foam']) cvMats[k].visible = false;
  const f = (v, n = 2) => Number(v).toFixed(n), D = CV_DECK_Y;
  const shade = new THREE.WebGLRenderTarget(512, 2048, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const U = { ...HAZE_U, ...SUN_U, uSunC: { value: new THREE.Color() }, uSkyC: { value: new THREE.Color() }, uGndC: { value: new THREE.Color() },
    uFogR: { value: new THREE.Vector2(500, 3400) }, uSunL: { value: new THREE.Vector3(0, 1, 0) }, uNight: { value: 0 }, uPaint: { value: SHIP.paint }, uShade: { value: shade.texture } };
  const COMMON = `
uniform vec3 uSunC, uSkyC, uGndC, uSunL;
uniform vec2 uFogR;
uniform float uNight;
uniform sampler2D uPaint;
varying vec3 vL, vW;
varying float vCl, vFar;
${NOISE_GLSL}${SKY_GLSL}
vec3 toScreen( vec3 c ) {
#ifdef TONE_MAPPING
  c = toneMapping( c );
#endif
  return linearToOutputTexel( vec4( c, 1.0 ) ).rgb;
}
vec2 deckUV( vec2 p ) { return ( p - vec2( ${f(DK_X0)}, ${f(DK_Z0)} ) ) / vec2( ${f(DK_X1 - DK_X0)}, ${f(DK_Z1 - DK_Z0)} ); }
/* what the surface sends back: sun and sky on its colour, and the sky mirrored in its gloss */
vec3 lit( vec3 alb, vec3 N, vec3 V, float ao, float sun, float gloss, vec3 glow ) {
  float nl = max( dot( N, hzSun ), 0.0 ) * sun, nv = clamp( dot( N, V ), 0.02, 1.0 );
  // (what faces down is lit by the sea, which throws back a little of the sun)
  vec3 c = alb * 0.31831 * ( uSunC * ( nl + 0.075 * vCl * ( 0.5 - 0.5 * N.y ) * smoothstep( 0.02, 0.20, hzSun.y ) ) + mix( uGndC, uSkyC, 0.5 + 0.5 * N.y ) * ao );
  vec3 H = normalize( hzSun + V );
  float r = mix( 0.80, 0.22, gloss ), a2 = r * r * r * r, nh = max( dot( N, H ), 0.0 ), d = nh * nh * ( a2 - 1.0 ) + 1.0, fh = 0.04 + 0.96 * pow( 1.0 - max( dot( H, V ), 0.0 ), 5.0 );
  c += uSunC * nl * min( a2 / ( 3.14159 * d * d ) * fh * 0.25 / max( nv, 0.12 ), 3.0 ) + glow;
  vec3 R = reflect( -V, N ); float F = 0.04 + 0.96 * pow( 1.0 - nv, 5.0 );
  return mix( toScreen( c ), mix( vec3( 0.05, 0.10, 0.17 ) + 0.25 * hzHor, skyAt( R ), smoothstep( -0.10, 0.06, R.y ) ), F * gloss * gloss * ao * 0.75 );
}
`;
  const VERT = (steel) => `
${steel ? 'attribute vec4 aC, aK;\nvarying vec4 vC, vK;\nvarying vec3 vN;\nvarying vec2 vU, vR;' : ''}
varying vec3 vL, vW;
varying float vCl, vFar;
${CLOUD_GLSL}
void main() {
  vL = position;
  vec4 w = modelMatrix * vec4( position, 1.0 ), v = viewMatrix * w;
  vW = w.xyz; vFar = -v.z; vCl = cloudLight( w.xyz, 0.5 );
  ${steel ? 'vC = aC; vK = aK; vU = uv; vN = normal; vR = vec2( modelMatrix[ 0 ][ 0 ], modelMatrix[ 2 ][ 0 ] );' : ''}
  gl_Position = projectionMatrix * v;
}`;
  const steel = new THREE.ShaderMaterial({ uniforms: U, vertexShader: VERT(true), fragmentShader: `${COMMON}
varying vec4 vC, vK;
varying vec3 vN;
varying vec2 vU, vR;
void main() {
  vec3 n = normalize( vN ), V = normalize( cameraPosition - vW ), alb = vC.rgb, glow = vec3( 0.0 );
  float kind = floor( vK.x + 0.5 ), plate = vK.y / 255.0, gloss = vK.z / 255.0, ao = vC.a, sun = vCl;
  vec3 an = abs( n ), tx = an.y > 0.72 || an.x < an.z ? vec3( 1.0, 0.0, 0.0 ) : vec3( 0.0, 0.0, 1.0 ), ty = an.y > 0.72 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 0.0, 1.0, 0.0 );
  vec2 q = vec2( dot( vL, tx ), dot( vL, ty ) ), fq = fwidth( q );
  float px = max( max( fq.x, fq.y ), 1e-4 );
  // ── plates: a little lighter or darker each, welds between them, dents between the frames
  if ( plate > 0.0 && px < 3.0 ) {
    vec2 g = vec2( q.x / 7.6, q.y / 2.45 ); float row = floor( g.y ); g.x += 0.37 * row + 0.21 * floor( row * 0.5 );
    vec2 c = floor( g ), e = ( 0.5 - abs( g - c - 0.5 ) ) * vec2( 7.6, 2.45 );
    float weld = ( 1.0 - smoothstep( 0.0, 0.045 + px, min( e.x, e.y ) ) ) * min( 1.0, 0.07 / px );
    alb *= 1.0 + plate * ( 0.13 * ( natH( c + kind * 17.0 ) - 0.5 ) - 0.34 * weld );
    float near = 1.0 - smoothstep( 0.15, 0.6, px );
    vec2 k = vec2( 3.31, 2.565 ) * q;
    n = normalize( n + plate * near * ( tx * 0.030 * sin( k.x ) * smoothstep( 0.35, 0.95, natN( q * 0.31 + 7.0 ) ) + ty * 0.026 * sin( k.y + 0.6 ) * smoothstep( 0.30, 0.95, natN( q * 0.27 + 19.0 ) ) ) );
  }
  if ( kind < 1.5 ) {
    // weather: soot and salt in washes, rust that starts somewhere and runs down
    float side = 1.0 - smoothstep( 0.3, 0.7, an.y ), wash = natN( q * vec2( 0.23, 0.11 ) + 3.0 ), low = kind > 0.5 ? 1.0 - smoothstep( 2.0, 15.0, vL.y ) : 0.25;
    alb *= 0.86 + 0.26 * wash;
    float run = natN( vec2( q.x * 2.3, q.y * 0.13 + 5.0 ) ) * 0.62 + natN( vec2( q.x * 6.1 + 9.0, q.y * 0.21 ) ) * 0.38, src = natN( vec2( q.x * 0.19 + 31.0, q.y * 0.08 ) );
    float rust = side * smoothstep( 0.66, 0.92, run * ( 0.50 + 0.68 * src ) + 0.12 * low ) * ( 0.16 + 0.56 * low );
    if ( kind > 0.5 ) rust = max( rust, side * smoothstep( 1.7, 0.2, abs( vL.z + 104.4 ) + 0.10 * ( 11.0 - vL.y ) ) * step( vL.y, 11.0 ) * ( 0.35 + 0.5 * run ) );
    alb = mix( alb, vec3( 0.150, 0.062, 0.026 ) * ( 0.6 + 0.8 * run ), rust * min( 1.0, 0.5 / px ) );
    gloss *= 1.0 - 0.7 * rust;
    if ( kind > 0.5 ) {
      // the waterline: black boot-topping, red below it, a pale tide mark, and wet to where the sea slaps
      float e = 0.04 + px * 0.5, lap = vL.y + 0.9 * natN( vec2( vL.z * 0.21, 3.0 ) ) + 0.35 * natN( vec2( vL.z * 1.3, 9.0 ) );
      alb = mix( alb, vec3( 0.36, 0.38, 0.38 ), 0.22 * smoothstep( 5.6, 3.0, lap ) );
      alb = mix( alb, vec3( 0.020, 0.021, 0.023 ), 1.0 - smoothstep( 2.3 - e, 2.3 + e, vL.y ) );
      alb = mix( alb, vec3( 0.130, 0.030, 0.022 ), 1.0 - smoothstep( -0.2 - e, -0.2 + e, vL.y ) );
      float wet = smoothstep( 3.6, 1.6, lap ); alb *= 1.0 - 0.45 * wet; gloss = mix( gloss, 0.92, wet );
      ao *= mix( 1.0, 0.75, smoothstep( 4.0, 0.0, vL.y ) );
    }
  }
  if ( kind > 1.5 && kind < 2.5 ) {
    // window panes: a frame, dark behind the glass, a lamp on here and there in the evening
    float p = vU.x / 1.22, i = floor( p ), e = min( fract( p ), 1.0 - fract( p ) ) * 1.22, bar = 1.0 - smoothstep( 0.07, 0.09 + px, e );
    vec3 N = vec3( n.x * vR.x + n.z * vR.y, n.y, -n.x * vR.y + n.z * vR.x ), R = reflect( -V, N );
    float F = 0.10 + 0.90 * pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 5.0 );
    vec3 sky = mix( vec3( 0.05, 0.10, 0.17 ) + 0.25 * hzHor, skyAt( R ), smoothstep( -0.08, 0.05, R.y ) ) + uSunC * 0.10 * pow( max( dot( R, hzSun ), 0.0 ), 260.0 ) * sun;
    vec3 pane = mix( vec3( 0.045, 0.060, 0.070 ) + uNight * vec3( 0.62, 0.40, 0.17 ) * ( 0.25 + 0.75 * step( 0.45, natH( vec2( i, floor( vL.z * 0.1 ) ) ) ) ), sky, clamp( F * 1.6, 0.0, 0.95 ) );
    alb = vec3( 0.20, 0.22, 0.24 );
    vec3 fr = lit( alb, N, V, ao, sun, 0.3, vec3( 0.0 ) );
    gl_FragColor = vec4( mix( mix( pane, fr, bar ), skyAt( -V ), smoothstep( uFogR.x, uFogR.y, vFar ) ), 1.0 );
    return;
  }
  if ( kind > 2.5 && kind < 3.5 ) {
    // an opening: dark inside. Behind a hangar door there is a room, looked into: floor, roof
    // with its beams and lamps, a far wall, and things standing about in it
    alb *= 0.35; ao *= 0.6;
    if ( plate > 0.5 ) {
      vec3 d = -vec3( V.x * vR.x - V.z * vR.y, V.y, V.x * vR.y + V.z * vR.x );      // the look, in the ship's axes
      float in1 = 23.0 / max( abs( d.x ), 0.03 ), fl = d.y < 0.0 ? ( 7.2 - vL.y ) / d.y : 1e4, rf = d.y > 0.0 ? ( 15.4 - vL.y ) / d.y : 1e4, t = min( in1, min( fl, rf ) );
      vec3 h = vL + d * t; h.x = abs( abs( vL.x ) - abs( h.x - vL.x ) );
      vec2 c = vec2( h.x / 7.0 + 0.5, h.z / 8.0 ), e = abs( fract( c ) - 0.5 ) * vec2( 7.0, 8.0 );
      float lamp = exp( -dot( e, e ) * 0.16 );
      vec3 room = t == rf ? vec3( 0.05 ) * ( 0.4 + step( 0.5, fract( h.z / 2.0 ) ) ) + 7.0 * smoothstep( 0.55, 0.40, max( e.x, e.y * 0.45 ) )
        : t == fl ? vec3( 0.10, 0.11, 0.11 ) * ( 0.25 + 1.5 * lamp ) : vec3( 0.13 ) * ( 0.35 + 0.4 * smoothstep( 7.0, 14.0, h.y ) ) * ( 0.75 + 0.5 * step( 0.5, fract( h.z / 6.0 ) ) );
      // (aircraft and crates in there, as dark shapes half way in)
      float th = 9.0 / max( abs( d.x ), 0.03 ); vec3 s = vL + d * th;
      float top = 7.2 + 4.6 * smoothstep( 0.40, 0.75, natN( vec2( s.z * 0.23, 5.0 ) ) ) + 1.0 * step( 0.55, natH( vec2( floor( s.z * 0.8 ), 2.0 ) ) );
      if ( th < t && s.y < top ) room = vec3( 0.020, 0.022, 0.024 ) + 0.03 * smoothstep( 0.8, 0.0, top - s.y );
      glow = room * vec3( 1.0, 0.72, 0.42 ) * ( 0.05 + 1.25 * uNight );
      alb *= 0.3;
    }
  }
  if ( kind > 4.5 && kind < 5.5 ) alb *= mix( 0.62, 0.30 + 0.90 * smoothstep( 0.10, 0.75, fract( vU.y / 0.30 ) ), 1.0 - smoothstep( 0.05, 0.28, px ) );
  if ( kind > 5.5 && kind < 6.5 ) glow = alb * ( 0.30 + 2.2 * uNight );
  if ( kind > 6.5 ) {
    // open steel grating: bars one way, thin rods the other, the dark below between them
    vec2 g = abs( fract( vL.xz / vec2( 0.24, 0.72 ) ) - 0.5 ) * vec2( 0.24, 0.72 ); float bars = max( 1.0 - smoothstep( 0.035, 0.05 + px, g.x ), 1.0 - smoothstep( 0.03, 0.05 + px, g.y ) );
    alb *= an.y > 0.5 ? mix( 0.46, 0.22 + 0.95 * bars, 1.0 - smoothstep( 0.05, 0.16, px ) ) * ( 0.8 + 0.4 * natN( q * 0.4 ) ) : 0.8;
  }
  // ── the deck's overhang keeps the sun off what lies under it
  if ( vL.y < 17.25 && kind < 6.5 && vK.w < 0.5 ) {
    float t = ( 17.2 - vL.y ) / max( uSunL.y, 0.02 ); vec2 h = deckUV( vL.xz + n.xz * 0.05 + uSunL.xz * t );
    if ( h.x > 0.0 && h.x < 1.0 && h.y > 0.0 && h.y < 1.0 ) sun *= 1.0 - textureLod( uPaint, h, clamp( log2( 1.0 + t * 0.25 ), 0.0, 3.5 ) ).a;
  }
  vec3 N = vec3( n.x * vR.x + n.z * vR.y, n.y, -n.x * vR.y + n.z * vR.x );
  gl_FragColor = vec4( mix( lit( alb, N, V, ao, sun, gloss, glow ), skyAt( -V ), smoothstep( uFogR.x, uFogR.y, vFar ) ), 1.0 );
}` });
  const deck = new THREE.ShaderMaterial({ uniforms: U, vertexShader: VERT(false), fragmentShader: `${COMMON}
uniform sampler2D uShade;
void main() {
  vec3 V = normalize( cameraPosition - vW );
  vec2 q = vL.xz, uv = deckUV( q ), fq = fwidth( q );
  float px = max( max( fq.x, fq.y ), 1e-4 ), fine = 1.0 - smoothstep( 0.05, 0.30, px );
  vec3 m = texture2D( uPaint, uv ).rgb;
  // (the sheet has 17 texels to a unit: nearer than that, its soft edges are drawn sharp)
  vec2 t = fwidth( uv ) * vec2( ${f(DK_W, 1)}, ${f(DK_H, 1)} );
  m.rg = clamp( ( m.rg - 0.5 ) * clamp( 1.0 / max( max( t.x, t.y ), 0.01 ), 1.0, 5.0 ) + 0.5, 0.0, 1.0 );
  float grain = natN( q * 11.0 ) * 0.6 + natN( q * 27.0 ) * 0.4, mid = natN( q * 1.7 + 5.0 ), wide = natN( q * vec2( 0.16, 0.07 ) + 11.0 ) * 0.6 + natN( q * 0.45 + 2.0 ) * 0.4;
  grain = mix( 0.5, grain, fine );
  vec3 alb = mix( vec3( 0.054, 0.060, 0.067 ), vec3( 0.100, 0.107, 0.112 ), wide ) * ( 0.72 + 0.56 * grain ) * ( 0.90 + 0.20 * mid );
  alb = mix( alb, vec3( 0.100, 0.076, 0.054 ), 0.28 * smoothstep( 0.60, 0.85, natN( q * vec2( 0.55, 0.21 ) + 40.0 ) ) );
  // plates under the coating, and the eyes aircraft are chained to
  vec2 g = vec2( q.x / 5.6 + 0.5, q.y / 14.0 ); g.y += 0.5 * mod( floor( g.x ), 2.0 );
  vec2 e = ( 0.5 - abs( fract( g ) - 0.5 ) ) * vec2( 5.6, 14.0 );
  alb *= 1.0 - 0.22 * ( 1.0 - smoothstep( 0.0, 0.05 + px, min( e.x, e.y ) ) ) * min( 1.0, 0.10 / px );
  vec2 eye = ( fract( q / 3.1 + 0.25 ) - 0.5 ) * 3.1; float er = length( eye );
  float hole = ( 1.0 - smoothstep( 0.15, 0.17 + px, er ) ) * min( 1.0, 0.16 / px );
  alb = mix( alb, vec3( 0.022, 0.022, 0.024 ), 0.85 * hole * ( 1.0 - 0.6 * step( min( abs( eye.x ), abs( eye.y ) ), 0.030 ) ) );
  // paint, scuffed; then rubber, oil and bare steel over it
  float scuff = smoothstep( 0.52, 0.80, mid * 0.5 + natN( q * 5.3 ) * 0.3 + grain * 0.35 );
  alb = mix( alb, vec3( 0.50, 0.52, 0.52 ) * ( 0.85 + 0.2 * grain ), m.r * ( 1.0 - 0.62 * scuff ) * ( 1.0 - hole ) );
  alb = mix( alb, vec3( 0.46, 0.285, 0.040 ) * ( 0.85 + 0.2 * grain ), m.g * ( 1.0 - 0.62 * scuff ) * ( 1.0 - hole ) );
  alb = mix( alb, vec3( 0.017, 0.017, 0.019 ), m.b * 0.84 );
  // light: the shadows laid out in deck coordinates, and less sky by the foot of the island
  vec2 o = vec2( 0.10 / ${f(DK_X1 - DK_X0)}, 0.10 / ${f(DK_Z1 - DK_Z0)} );
  float sh = 0.25 * ( texture2D( uShade, uv + o * vec2( 0.4, 1.0 ) ).r + texture2D( uShade, uv + o * vec2( -1.0, 0.4 ) ).r + texture2D( uShade, uv + o * vec2( -0.4, -1.0 ) ).r + texture2D( uShade, uv + o * vec2( 1.0, -0.4 ) ).r );
  vec2 b = max( abs( q - vec2( 14.3, 8.0 ) ) - vec2( 6.1, 23.0 ), 0.0 );
  float ao = 1.0 - 0.50 * exp( -length( b ) * 0.42 );
  vec3 N = normalize( vec3( 0.0, 1.0, 0.0 ) + fine * 0.10 * vec3( natN( q * 19.0 ) - 0.5, 0.0, natN( q * 19.0 + 50.0 ) - 0.5 ) );
  gl_FragColor = vec4( mix( lit( alb, N, V, ao, vCl * ( 1.0 - sh ), 0.20 + 0.30 * m.b + 0.15 * m.r, vec3( 0.0 ) ), skyAt( -V ), smoothstep( uFogR.x, uFogR.y, vFar ) ), 1.0 );
}` });
  const body = new THREE.Mesh(SHIP.geo, steel), top = new THREE.Mesh(SHIP.deck, deck);
  body.frustumCulled = top.frustumCulled = false;
  carrier.add(body); carrier.add(top);
  cvRadar.geometry = SHIP.aerial; cvRadar.material = steel;

  // ── the shadows, squashed onto the deck
  const cast = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uSunL: U.uSunL, uInv: { value: new THREE.Matrix4() } },
    vertexShader: `uniform vec3 uSunL; uniform mat4 uInv; varying float vY;
void main() {
  vec3 p = ( uInv * modelMatrix * vec4( position, 1.0 ) ).xyz; vY = p.y - ${f(D)};
  vec2 q = p.xz - uSunL.xz / max( uSunL.y, 0.02 ) * vY;
  gl_Position = vec4( ( q - vec2( ${f(DK_X0)}, ${f(DK_Z0)} ) ) / vec2( ${f(DK_X1 - DK_X0)}, ${f(DK_Z1 - DK_Z0)} ) * 2.0 - 1.0, 0.0, 1.0 );
}`, fragmentShader: 'varying float vY; void main() { if ( vY < 0.05 ) discard; gl_FragColor = vec4( 1.0 ); }' });
  const sc = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), hero = [], aboard = [];
  sc.matrixWorldAutoUpdate = false;
  const caster = (geo, src, list) => { const m = new THREE.Mesh(geo, cast); m.frustumCulled = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false; sc.add(m); list.push({ m, src }); };
  const high = new THREE.BufferGeometry(); high.setAttribute('position', SHIP.geo.attributes.position); high.setIndex(SHIP.geo.index); high.setDrawRange(SHIP.above, SHIP.geo.index.count - SHIP.above);
  caster(high, carrier, aboard);
  for (const m of cvAir.children) if (!m.material.transparent) caster(m.geometry, carrier, aboard);
  G.player.root.traverse((o) => { if (o.isMesh && !o.material.transparent && o.material.visible) caster(o.geometry, o, hero); });
  const last = new Float64Array(12).fill(1e9), now = new Float64Array(12);
  const throwShadows = natBake(shade, () => {
    cast.uniforms.uInv.value.copy(carrier.matrixWorld).invert();
    for (const { m, src } of [...aboard, ...hero]) m.matrixWorld.copy(src.matrixWorld);
    renderer.render(sc, cam);
  });

  const hemi = scene.children.find((o) => o.isHemisphereLight), S = seaShore.U;
  function step() {
    // where it is: the sea wants to know
    const yaw = carrier.rotation.y, c = Math.cos(yaw), s = Math.sin(yaw), x = carrier.position.x, z = carrier.position.z;
    const far = Math.hypot(camera.position.x - x, camera.position.z - z);
    S.uShip.value.set(x, z, c, s);
    S.uShipOn.value = carrier.visible ? 1 - smoothstep(2000, 2700, far) : 0;
    if (!carrier.visible) return;
    U.uSunL.value.set(SUN_DIR.x * c - SUN_DIR.z * s, SUN_DIR.y, SUN_DIR.x * s + SUN_DIR.z * c);
    U.uSunC.value.copy(sunLight.color).multiplyScalar(sunLight.intensity);
    U.uSkyC.value.copy(hemi.color).multiplyScalar(hemi.intensity); U.uGndC.value.copy(hemi.groundColor).multiplyScalar(hemi.intensity);
    U.uFogR.value.set(scene.fog.near, scene.fog.far);
    U.uNight.value = 1 - smoothstep(0.045, 0.14, SUN_DIR.y);
    if (far > 1100) return;
    // a jet on the catapult throws its shadow too (in the air it has the blob of groundShadow.js)
    const p = G.player.root, on = _catPhase > 0 ? 1 : 0;
    now[0] = U.uSunL.value.x; now[1] = U.uSunL.value.y; now[2] = U.uSunL.value.z; now[3] = on;
    now[4] = on * p.position.x; now[5] = on * p.position.y; now[6] = on * p.position.z; now[7] = on * p.rotation.x; now[8] = on * p.rotation.y;
    let d = 0; for (let i = 0; i < 9; i++) d = Math.max(d, Math.abs(now[i] - last[i]));
    if (d < 0.0015) return;
    last.set(now);
    for (const { m } of hero) m.visible = on === 1;
    throwShadows();
  }
  registerSystem('ship', 32.5, step, { always: true });
  if (G.dev) window.__SHIP = { U, SHIP, body, top, shade, step, K };
}, 0x53484951);
