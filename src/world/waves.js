// VAPOR STRIKE — src/world/waves.js

import * as THREE from 'three';
import { G } from '../core/boot.js';
import { camera, scene } from '../render/renderer.js';
import { rimLight, skyMat, sunLight } from '../render/sky.js';
import { NATURE, natQuiet } from './nature.js';
import { HAZE_U, SKY_GLSL } from './haze.js';
import { natSoon } from './landArt.js';
import { C_OPEN_DEEP, C_OPEN_LIT, C_SEA_CAP, SEA_A, SEA_F, sea, seaShore } from './ocean.js';
import { CLOUD_GLSL, NOISE_GLSL, SUN_U } from './land.js';
import { CHOP_SLOPE, CHOP_T, SEA_TEX, WIND_SLOPE, WIND_T } from './seaArt.js';

// ══════════════════════════════════════════════════════════════
// SECTION: WAVES — the sea as the nature layer draws it (steps inside 'ocean', order 32)
//
// The classic sea is a smooth swell with one ripple picture slid across it. This one is
// built the way water works, on the same swell (seaHeight(), which the game asks for its
// splashes, is not touched):
//
//  • SHAPE. The swell carries a wind sea and chop on its back: five layers of the two
//    sheets of seaArt.js, each running its own way at the speed waves of its length really
//    travel, so crests meet, rise and die instead of sliding past in step. The long ones
//    are real geometry, the short ones only relief.
//  • SKY. Water has hardly a colour of its own: it mirrors the sky, almost nothing of it
//    looking straight down and nearly all of it at a low angle. It is the dome's own
//    formula (sky.js), so it follows day into dusk with no settings of its own.
//  • SUN. Every small face that happens to throw the sun at the eye flashes. Near by they
//    are drawn; the ones smaller than a pixel are counted instead, as roughness, which is
//    what draws the long broken road of light toward the sun and why it does not flicker.
//  • FOAM on crests that break, torn into lace, more of it where a gust lies on the water.
//  • THE CARRIER lies in it: her image and her shadow, the wash along her sides, the bow
//    wave, the two arms of her V and the churned, smoothed road behind her (ship.js says
//    where she is). The swell is lower round her.
//  • Clouds shade it, land is mirrored in it, and near the coast it turns clear and breaks
//    into surf, all from the height map in ocean.js / shore.js.
//
// Everything is worked out on the GPU from the world position: the mesh (rings round the
// camera, closer together near it) is built once and nothing is sent per frame but a few
// numbers. If the GPU cannot draw the sheets, the classic sea stays.
// ══════════════════════════════════════════════════════════════
if (NATURE && SEA_TEX.on) natQuiet(() => {
  // ── the five layers: [sheet, size, degrees off the wind, speed u/s, steepness, shift]
  const WIND = Math.atan2(0.447, 0.894);          // the way the clouds drift
  const LAYERS = [
    [0, WIND_T, 11, 10.4, 1, 0], [0, WIND_T * 0.79, -19, 9.1, 0.9, 0.37],
    [1, CHOP_T, 34, 4.4, 0.72, 0.11], [1, CHOP_T * 0.71, -31, 3.6, 0.72, 0.53], [1, CHOP_T * 0.146, 6, 1.7, 0.9, 0.29],
  ].map(([k, T, deg, c, a, ph]) => ({ k, T, c, a, ph, dx: Math.cos(WIND + deg * Math.PI / 180), dz: Math.sin(WIND + deg * Math.PI / 180) }));
  const f = (v, n = 5) => v.toFixed(n);
  const uvOf = (i, p) => `( vec2( dot( ${p}, vec2( ${f(LAYERS[i].dx)}, ${f(LAYERS[i].dz)} ) ), dot( ${p}, vec2( ${f(-LAYERS[i].dz)}, ${f(LAYERS[i].dx)} ) ) ) * ${f(1 / LAYERS[i].T, 7)} + uO[${i}] )`;
  // a sheet's slopes, turned back into the world
  const turn = (i, t) => `( ${f(LAYERS[i].a)} * ( ${t}.x * vec2( ${f(LAYERS[i].dx)}, ${f(LAYERS[i].dz)} ) + ${t}.y * vec2( ${f(-LAYERS[i].dz)}, ${f(LAYERS[i].dx)} ) ) )`;
  const high = (i) => f(LAYERS[i].a * LAYERS[i].T / (LAYERS[i].k ? CHOP_T : WIND_T));
  const varOf = (...n) => f(n.reduce((s, i) => s + (LAYERS[i].a * (LAYERS[i].k ? CHOP_SLOPE : WIND_SLOPE)) ** 2, 0), 6);

  // ── the ship as the water sees her: hull and deck as walls (outward normal, distance), and
  //    one side of her waterline
  const planes = (P) => P.map((p, i) => {
    const q = P[(i + 1) % P.length], x = q[1] - p[1], z = p[0] - q[0], l = Math.hypot(x, z);
    return new THREE.Vector3(x / l, z / l, (p[0] * x + p[1] * z) / l);
  });
  const HULL = [[0, -129], [9, -104], [15.4, -58], [15.4, 108], [12.6, 130], [-12.6, 130], [-15.4, 108], [-15.4, -58], [-9, -104]];
  const DECK = [[1.5, -133], [16.5, -112], [21.5, -34], [21.5, 62], [16, 128], [-19, 131], [-33.5, 104], [-16.5, -100], [-8, -128]];
  const LINE = planes([[0, -119], [5.6, -105], [11, -84], [14.5, -10], [14.5, 64], [11.3, 130], [0, 130]]).slice(0, 6);
  const U = {
    ...seaShore.U, ...SUN_U, ...HAZE_U, uWind: SEA_TEX.uWind, uChopT: SEA_TEX.uChopT,
    uO: { value: LAYERS.map(() => new THREE.Vector2()) }, uMid0: { value: new THREE.Vector2() },
    openLit: { value: C_OPEN_LIT }, openDeep: { value: C_OPEN_DEEP }, seaCap: { value: C_SEA_CAP },
    uSunC: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() }, uFogR: { value: new THREE.Vector2(500, 3400) },
    uSun: skyMat.uniforms.uSun, uHull: { value: [...planes(HULL), ...planes(DECK)] },
  };
  const VARY = `
varying vec3 vRel;                                // from the middle of the mesh; y = height
varying vec4 vSw;                                 // the swell's slope, cloud light, gust
varying vec2 vCd;                                 // calm (land about), depth for the haze`;
  const VERT = `
${seaShore.PARS}${seaShore.PULL}
uniform sampler2D uWind;
uniform vec2 uO[5];
uniform vec2 uMid0;
${NOISE_GLSL}${CLOUD_GLSL}${VARY}
void main() {
  vec2 rel = position.xz, w = rel + uMid0;
  float r = length( rel ), calm = seaCalm( w, r );
  // the swell: seaHeight(), term by term
  vec4 p = vec4( w.x * ${f(SEA_F[0])} + seaT * 0.55, w.y * ${f(SEA_F[1])} - seaT * 0.44,
    ( w.x * 0.62 + w.y * 0.78 ) * ${f(SEA_F[2])} + seaT * 0.98, ( w.x * 0.80 - w.y * 0.60 ) * ${f(SEA_F[3])} - seaT * 1.34 );
  vec4 c = cos( p ) * vec4( ${SEA_A.slice(0, 4).map((a, i) => f(a * SEA_F[i])).join(', ')} );
  float h = dot( sin( p ), vec4( ${SEA_A.slice(0, 4).map((a) => f(a, 2)).join(', ')} ) );
  vec2 sl = vec2( c.x + 0.62 * c.z + 0.80 * c.w, c.y + 0.78 * c.z - 0.60 * c.w ) * ( 1.0 - 0.92 * calm );
  // the wind sea on its back, as much of it as cells this size can carry
  float lod = max( log2( r * 0.075 / ${f(WIND_T / 512)} ), 0.0 );
  float hw = ${high(0)} * textureLod( uWind, ${uvOf(0, 'rel')}, lod ).z + ${high(1)} * textureLod( uWind, ${uvOf(1, 'rel')}, lod ).z;
  float swell = seaSwell( w );
  h *= swell; sl *= swell;
  h = mix( h, h * 0.06 + seaLap( w ), calm ) + hw * ( 1.0 - 0.86 * calm );
  vRel = vec3( rel.x, h, rel.y );
  vec4 mv = viewMatrix * vec4( w.x, h, w.y, 1.0 );
  // gusts: where the wind lies harder on the water, a few hundred units at a time
  float gust = 0.62 * natN( w * 0.0031 + vec2( -0.017, -0.009 ) * seaT ) + 0.38 * natN( w * 0.0102 + vec2( -0.050, -0.021 ) * seaT );
  vSw = vec4( sl, cloudLight( vec3( w.x, h, w.y ), 0.30 * ( natN( w * 0.013 ) - 0.5 ) ), smoothstep( 0.22, 0.78, gust ) );
  vCd = vec2( calm, -mv.z );
  gl_Position = projectionMatrix * mv;
  gl_Position.z += seaPull( h, seaLift( w, calm ) );
}`;
  const FRAG = `
${seaShore.PARS}
uniform sampler2D uWind, uChopT;
uniform vec2 uO[5];
uniform vec2 uMid0, uFogR;
uniform vec3 openLit, openDeep, seaCap, uSunC, uAmb, uNatSun;
uniform vec3 uSun, uHull[ 18 ];
${NOISE_GLSL}${SKY_GLSL}${VARY}
/* the carrier in a ray's way: how much of her is hit, and how the wall that is hit faces the
   sun. p, d and the sun sd in her own axes, y up; soft = how fast the image blurs. */
vec2 shipRay( vec3 p, vec3 d, vec3 sd, float soft ) {
  float hit = 0.0, lit = 0.0;
  for ( int o = 0; o < 2; o ++ ) {
    float a = -1e3, b = 1e3; vec2 n = vec2( 0.0 );
    for ( int k = 0; k < 9; k ++ ) {
      vec3 P = uHull[ o * 9 + k ];
      float dn = dot( P.xy, d.xz ), t = ( P.z - dot( P.xy, p.xz ) ) / ( abs( dn ) < 1e-4 ? 1e-4 : dn );
      if ( dn < 0.0 ) { if ( t > a ) { a = t; n = P.xy; } } else b = min( b, t );
    }
    float a0 = max( a, 0.0 ), u = p.y + d.y * a0, s = 0.4 + soft * a0;
    float c = smoothstep( 0.0, s, b - a0 ) * ( 1.0 - smoothstep( 19.0 - s, 19.0 + s, u ) );
    if ( o == 1 ) c *= smoothstep( 13.0 - s, 13.0 + s, p.y + d.y * b );   // (the overhang is open below)
    if ( c > hit ) { hit = c; lit = a > 0.0 ? max( dot( n, sd.xz ), 0.0 ) * ( o == 1 ? smoothstep( 9.0, 14.0, u ) : 0.7 ) : 0.0; }
  }
  vec2 iv = 1.0 / ( d.xz + vec2( abs( d.x ) < 1e-4 ? 2e-4 : 0.0, abs( d.z ) < 1e-4 ? 2e-4 : 0.0 ) );
  for ( int o = 0; o < 2; o ++ ) {                  // the island, the mast
    vec4 B = o == 0 ? vec4( 14.1, 6.5, 6.2, 24.0 ) : vec4( 14.0, 2.0, 1.1, 2.2 );
    vec2 m = ( B.xy - p.xz ) * iv, h = abs( B.zw * iv );
    float a = max( m.x - h.x, m.y - h.y ), b = min( m.x + h.x, m.y + h.y ), a0 = max( a, 0.0 ), u = p.y + d.y * a0, s = 0.4 + soft * a0, top = o == 0 ? 41.0 : 63.0;
    float c = smoothstep( 0.0, s, b - a0 ) * ( 1.0 - smoothstep( top - s, top + s, u ) );
    if ( c > hit ) { hit = c; lit = m.x - h.x > m.y - h.y ? max( -sign( d.x ) * sd.x, 0.0 ) : max( -sign( d.z ) * sd.z, 0.0 ); }
  }
  return vec2( hit, lit );
}
/* a linear colour as it lands on screen */
vec3 seaOut( vec3 c ) {
#ifdef TONE_MAPPING
  c = toneMapping( c );
#endif
  return linearToOutputTexel( vec4( c, 1.0 ) ).rgb;
}
void main() {
  vec2 w = vRel.xz + uMid0;
  vec3 V = cameraPosition - vec3( w.x, vRel.y, w.y );
  V /= length( V );
  float calm = vCd.x, sun = vSw.z, gust = vSw.w;
  // the longest side of a pixel, laid on the water (log2, units)
  vec2 dx = dFdx( vRel.xz ), dy = dFdy( vRel.xz );
  float px = 0.5 * log2( max( dot( dx, dx ), dot( dy, dy ) ) + 1e-8 );
  // ── the surface: slopes that can be seen, and the spread of those too small to be
  vec4 a = texture2D( uWind, ${uvOf(0, 'vRel.xz')} ), b = texture2D( uWind, ${uvOf(1, 'vRel.xz')} );
  vec4 c = texture2D( uChopT, ${uvOf(2, 'vRel.xz')} ), d = texture2D( uChopT, ${uvOf(3, 'vRel.xz')} ), e = texture2D( uChopT, ${uvOf(4, 'vRel.xz')} );
  // ── the carrier (1): the water she has pushed aside and churned up
  vec2 l = shipTo( w - uShip.xy ), rise = vec2( 0.0 );
  bool ship = uShipOn > 0.0 && abs( l.x ) < 380.0 && l.y > -420.0 && l.y < 1000.0;
  float lane = 0.0, wash = 0.0;
  if ( ship ) {
    float x = abs( l.x ), sg = l.x < 0.0 ? -1.0 : 1.0, u = l.y + 119.0, aft = max( l.y - 130.0, 0.0 ), hug = -1e3;   // u = aft of her stem
    vec3 LN[ 6 ] = vec3[ 6 ]( ${LINE.map((p) => `vec3( ${p.toArray().map((v) => f(v, 4)).join(', ')} )`).join(', ')} );
    for ( int k = 0; k < 6; k ++ ) hug = max( hug, dot( LN[ k ].xy, vec2( x, l.y ) ) - LN[ k ].z );                 // how far off her side
    float ragged = natN( vec2( l.y * 0.11 - seaT * 0.9, sg * 7.0 ) ), on = smoothstep( -2.0, 9.0, u );
    // white along her side, thickest at the bow; the wave the bow throws out, leaving her side
    float line = 0.6 + 0.20 * u, e = ( hug - line ) / ( 1.3 + 0.045 * u ), roll = exp( -e * e ) * on * exp( -u / 80.0 );
    wash = on * step( l.y, 131.0 ) * max( smoothstep( 2.6 + 3.4 * ragged, 0.2, hug ) * ( 0.62 + 0.5 * exp( -u / 45.0 ) ), 0.78 * smoothstep( line + 1.0, 0.0, hug ) * exp( -u / 42.0 ) );
    wash = max( wash, 1.05 * roll );
    rise = vec2( sg, -0.22 ) * ( -0.55 * e * roll );
    // the road behind her: boiling at the stern, then lace, then only smoother than the rest
    float wide = 11.5 + 0.075 * aft + 2.0 * ( ragged - 0.5 ), road = smoothstep( wide + 4.0 + 0.02 * aft, wide - 4.0 - 0.02 * aft, x ) * smoothstep( 127.0, 134.0, l.y );
    float rim = ( x - wide ) / ( 2.4 + 0.022 * aft );
    lane = road * exp( -aft / 520.0 );
    wash = max( wash, road * ( 0.95 * exp( -aft / 38.0 ) + 0.46 * exp( -aft / 170.0 ) ) );
    wash = max( wash, 0.66 * exp( -rim * rim ) * smoothstep( 127.0, 140.0, l.y ) * exp( -aft / 230.0 ) );
    // the arms of her V: short crests in line, each a little further out and aft than the last
    float v = ( x - 0.335 * u - 5.0 ) / ( 6.0 + 0.060 * u ), arm = exp( -v * v ) * smoothstep( 10.0, 90.0, u ) * exp( -u / 430.0 );
    rise += vec2( sg * 0.577, -0.816 ) * ( 0.17 * arm * cos( 0.235 * ( 0.577 * x - 0.816 * u ) ) );
    lane *= uShipOn; wash *= uShipOn; rise *= uShipOn;
  }
  float k0 = ( 1.0 - 0.86 * calm ) * ( 1.0 - 0.45 * lane ), k1 = ( 0.55 + 0.70 * gust ) * ( 1.0 - 0.55 * calm ) * ( 1.0 - 0.72 * lane ), k2 = ( 0.50 + 0.80 * gust ) * ( 1.0 - 0.40 * calm ) * ( 1.0 - 0.45 * lane );
  vec2 s = vSw.xy + k0 * ( ${turn(0, 'a')} + ${turn(1, 'b')} ) + k1 * ( ${turn(2, 'c')} + ${turn(3, 'd')} ) + k2 * ${turn(4, 'e')} + shipFrom( rise );
  float var = 0.0065 + k0 * k0 * ${varOf(0, 1)} * smoothstep( 2.6, 6.2, px ) + k1 * k1 * ${varOf(2, 3)} * smoothstep( -0.8, 4.0, px ) + k2 * k2 * ${varOf(4)} * smoothstep( -4.2, 0.6, px );
  float sig = sqrt( var );
  // at a low angle only faces turned this way are seen: the rest hide behind them
  float vl = max( length( V.xz ), 1e-4 ), tn = V.y / vl;
  vec2 vh = V.xz / vl;
  float hid = dot( s, vh ) - 0.65 * tn;
  vec2 q = s - vh * ( 0.42 * ( hid + sqrt( hid * hid + 0.008 ) ) + var / ( max( tn, 0.0 ) + 1.1 * sig ) );
  vec3 N = normalize( vec3( -q.x, 1.0, -q.y ) );
  float nv = clamp( dot( N, V ), 0.0, 1.0 );
  float F = 0.02 + 0.98 * pow( 1.0 - nv, 5.0 * exp( -2.69 * sig ) ) / ( 1.0 + 22.7 * pow( sig, 1.5 ) );
  vec3 R = reflect( -V, N );
  R.y = abs( R.y );
  vec3 ref = skyAt( R );
  // ── the sun: how many faces are tilted just so
  vec3 H = normalize( uNatSun + V );
  vec2 zh = -H.xz / H.y - s;
  float hf = 1.0 - clamp( dot( H, V ), 0.0, 1.0 ), h2 = hf * hf, hy = H.y * H.y;
  float spark = ( 0.02 + 0.98 * h2 * h2 * hf ) * exp( -dot( zh, zh ) / ( 2.0 * var ) ) / ( 6.2832 * var ) / ( 4.0 * hy * hy * ( max( V.y, 0.0 ) + 0.5 * sig + 0.04 ) );
  // ── near land (1): how deep it is here, and hills that stand before the sun
  float A = 1.0, hit = 0.0, edge = 1.0, dp = 40.0;
  vec2 uv = seaUV( w );
  float in1 = seaIn( w );
  bool coast = in1 > 0.0 && textureLod( seaGround, uv, 7.0 ).g > 0.002;
  if ( coast ) {
    // (near the shore its height cut off at +8: from far off, a pixel's average of the whole one
    //  is pulled up by the hills behind the beach)
    vec4 g = textureGrad( seaGround, uv, dx / ${f(seaShore.R * 2, 1)}, dy / ${f(seaShore.R * 2, 1)} );
    dp = mix( 40.0, vRel.y - mix( g.r, g.b, smoothstep( -13.5, -11.0, g.b ) ), in1 );
    float st = 14.0, hill = 0.0;
    for ( int k = 0; k < 7; k ++ ) {
      vec3 m = vec3( w.x, vRel.y, w.y ) + uNatSun * st;
      hill = max( hill, smoothstep( -2.0, 6.0 + 0.03 * st, textureLod( seaGround, seaUV( m.xz ), 1.0 + 0.45 * float( k ) ).r - m.y ) );
      st *= 1.85;
    }
    sun *= 1.0 - hill * in1;
  }
  float dw = fwidth( dp );                          // how much deeper it gets within one pixel
  // ── the carrier (2): her shadow, and her image upside down
  vec2 img = vec2( 0.0 );
  if ( ship && l.y < 420.0 ) {
    vec3 p = vec3( l.x, vRel.y, l.y ), sd = vec3( shipTo( uNatSun.xz ), uNatSun.y ).xzy, M = vec3( shipTo( R.xz ), max( R.y, 0.012 ) ).xzy;
    sun *= 1.0 - uShipOn * shipRay( p, sd, sd, 0.012 ).x * smoothstep( 420.0, 300.0, max( abs( l.x ), l.y - 60.0 ) );
    img = shipRay( p, M, sd, 1.5 * sig ) * vec2( uShipOn, 1.0 );
  }
  vec3 light = uAmb + uSunC * ( max( uNatSun.y, 0.0 ) * sun * 0.31831 );
  // ── the water's own colour: what light comes back up out of it, more through a thin crest
  float crest = clamp( 0.5 + 0.30 * k0 * ( a.z + b.z ), 0.0, 1.0 );
  vec2 sh = normalize( uNatSun.xz + vec2( 1e-5, 0.0 ) );
  // (how much a wave's two sides differ: less under a low sun, whose light comes from all round;
  //  water this light looked like crumpled cloth with more)
  float tilt = 0.55 + 0.25 * smoothstep( 0.03, 0.24, uNatSun.y );
  vec3 water = mix( openDeep, openLit, 0.43 + 0.10 * crest ) * clamp( 1.0 - tilt * dot( s, sh ), 0.40, 1.8 );
  float back = max( dot( -vh, sh ), 0.0 );
  water += openLit * vec3( 0.33, 0.63, 0.48 ) * ( crest * crest * ( 0.08 + 1.0 * back * back * back * sun ) * ( 1.0 - 0.7 * nv ) );
  // ── foam: crests that break, torn into lace
  float lace = 0.5 * ( c.w + d.w );
  float brk = max( a.w, b.w ) * smoothstep( 0.10, 0.60, gust ) * ( 1.0 - calm );
  float fine = e.w, thick = brk + ( ( lace - 0.42 ) * 0.95 + ( fine - 0.45 ) * 0.30 ) * smoothstep( 0.0, 0.12, brk );
  float foam = mix( smoothstep( 0.22, 0.86, thick ) * ( 0.70 + 0.36 * fine ), brk * 0.8, clamp( px * 0.5 - 0.6, 0.0, 1.0 ) );
  if ( ship ) {
    // (her foam is finer than a crest's and drawn out along her way; it comes in rags: thick
    //  here, gone there, with long clear streaks between)
    vec2 st = vec2( 1.0, 0.50 ), r1 = shipTo( dx ) * st, r2 = shipTo( dy ) * st, m = vec2( l.x, l.y - 7.5 * seaT ) * st;
    m.x += 3.0 * ( natN( m * 0.10 ) - 0.5 );
    float n1 = textureGrad( uChopT, m / ${f(CHOP_T * 0.30, 3)}, r1 / ${f(CHOP_T * 0.30, 3)}, r2 / ${f(CHOP_T * 0.30, 3)} ).w, n2 = textureGrad( uChopT, m.yx / ${f(CHOP_T * 0.11, 3)} + 0.37, r1.yx / ${f(CHOP_T * 0.11, 3)}, r2.yx / ${f(CHOP_T * 0.11, 3)} ).w;
    float big = 0.40 * natN( m * vec2( 0.26, 0.030 ) + 3.0 ) + 0.35 * natN( m * vec2( 0.13, 0.11 ) + 17.0 ) + 0.25 * natN( m * vec2( 0.42, 0.33 ) + 29.0 );
    float W = wash * mix( mix( 0.80, 0.22, smoothstep( 105.0, 150.0, l.y ) ), 1.50, smoothstep( 0.30, 0.68, big ) ), t = W + ( ( n1 - 0.48 ) * 0.95 + ( n2 - 0.45 ) * 0.60 ) * smoothstep( 0.05, 0.55, W );
    foam = max( foam * ( 1.0 - 0.8 * lane ), mix( smoothstep( 0.24, 0.95, t ) * ( 0.66 + 0.40 * n2 ), W * 0.66, clamp( px * 0.5 - 0.3, 0.0, 1.0 ) ) );
    // bubbles under the surface: the churned water is paler and greener
    water = mix( water, openLit * vec3( 0.99, 1.22, 1.05 ), 0.62 * max( lane * exp( -max( l.y - 130.0, 0.0 ) / 200.0 ), min( wash, 1.0 ) * 0.8 ) );
  }
  // ── near land (2)
  if ( coast ) {
    // the waterline: cusps in the sand; and every wave runs a little way up it and slides back
    float zone = natN( w * 0.0044 + 3.7 ), wob = natN( w * 0.055 + 11.0 ), lip = 0.0;
    if ( dp < 3.0 ) {
      float run = 0.0;
      for ( int k = 0; k < 2; k ++ ) {
        float u = fract( seaT * 0.075 + zone * 1.5 + 0.5 * float( k ) ) / 0.46;
        float s = smoothstep( 0.0, 0.24, u ) * ( 1.0 - smoothstep( 0.24, 1.0, u ) );
        run = max( run, s ); lip = max( lip, s * ( 1.0 - 0.5 * u ) );
      }
      dp += ( ( wob - 0.5 ) * 0.55 + ( natN( w * 0.19 + 5.0 ) - 0.5 ) * 0.22 + 0.42 * run * ( 0.45 + 0.9 * wob ) ) * ( 1.0 - smoothstep( 1.0, 3.0, dp ) );
    }
    dp = max( dp, 0.0 );
    // the body of the water: turquoise over a shelf, clear at the edge
    vec3 shoal = openLit * vec3( 0.635, 0.985, 0.70 );
    water = mix( water, shoal, 0.90 * exp( -max( dp - 1.5, 0.0 ) * 0.115 ) );
    A = mix( 1.0 - exp( -dp * 0.34 ), 1.0, smoothstep( 7.0, 11.0, dp ) );
    // the land mirrored: march the reflected ray over the height map. Hills only: they are dark,
    // while a beach is as bright as the sky. And off half the ripples' tilt: off the whole of
    // it a hill came back as dark flecks, and in clear water they lay on the sand like dirt
    vec3 M = reflect( -V, normalize( vec3( -0.5 * q.x, 1.0, -0.5 * q.y ) ) );
    M.y = max( abs( M.y ) * 0.75, 0.015 );
    float st = 10.0;
    for ( int k = 0; k < 8; k ++ ) {
      vec3 m = vec3( w.x, vRel.y, w.y ) + M * st;
      float y = textureLod( seaGround, seaUV( m.xz ), 1.5 + 0.35 * float( k ) ).r;
      hit = max( hit, smoothstep( -3.0 - 0.05 * st, 9.0 + 0.15 * st, y - m.y ) * smoothstep( 5.0, 13.0, y ) );
      st *= 1.62;
    }
    hit *= in1;
    // surf
    if ( dp < 9.0 ) {
      vec2 tx = vec2( 1.0 / 1024.0, 0.0 );
      float steep = length( vec2( textureLod( seaGround, uv + tx.xy, 0.0 ).r, textureLod( seaGround, uv + tx.yx, 0.0 ).r ) - textureLod( seaGround, uv, 0.0 ).r ) / 4.25;
      float rough = smoothstep( 0.22, 0.60, steep );
      float net = smoothstep( 0.30, 0.86, lace + 0.12 ), sf = 0.0;
      // (a breaker goes by the lie of the bed, not by its every pit: off the depth itself its line
      //  closed into a little white blob round each. And its foam trails some ten units behind it,
      //  however flat the bed: by depth alone a level pocket between two beaches filled up white)
      float b0 = textureLod( seaGround, uv, 2.6 ).b;
      float lie = length( vec2( textureLod( seaGround, uv + 6.0 * tx.xy, 2.6 ).b, textureLod( seaGround, uv + 6.0 * tx.yx, 2.6 ).b ) - b0 ) / 25.5;
      float db = mix( vRel.y - b0, dp, smoothstep( 0.12, 0.30, lie ) );        // (off a steep coast there is no room for it: the depth itself)
      float thin = max( 1.25, 0.10 / max( lie, 0.012 ) ), some = smoothstep( 0.008, 0.034, lie );
      float soft = min( dw, 1.5 );                    // (a line never thinner than a pixel, or from afar it is a row of dashes)
      for ( int k = 0; k < 2; k ++ ) {
        float lap = fract( seaT * 0.075 + zone * 1.5 + 0.5 * float( k ) );
        float dl = 4.4 * ( 1.0 - lap ) + ( wob - 0.5 ) * 0.9 * ( 1.0 - lap );
        float ride = smoothstep( 0.02, 0.30, lap ) * ( 1.0 - smoothstep( 0.90, 1.0, lap ) );
        sf = max( sf, ride * smoothstep( dl - 0.16 - soft, dl + 0.06 + 0.5 * soft, db ) * exp( -max( db - dl, 0.0 ) * thin ) * mix( 1.0, net, clamp( ( db - dl ) * 3.0, 0.0, 0.85 ) ) );
      }
      sf *= some * ( 0.35 + 0.65 * smoothstep( 0.30, 0.70, natN( w * 0.017 + 21.0 ) ) );
      // (the edge itself: white while a wave runs up, only a trace of it as the water slides back)
      sf = max( sf, ( 1.0 - smoothstep( 0.05, 0.26 + 0.42 * wob * ( 0.4 + lip ) + soft, dp ) ) * ( 0.16 + 0.84 * lip ) * ( 0.45 + 0.55 * net ) );
      sf = max( sf, rough * ( 1.0 - smoothstep( 0.4, 5.5, dp ) ) * net * 0.95 );
      // (far off the whole of it is thinner than a pixel: an even pale edge, or it comes out as dots)
      sf = mix( sf, 0.42 * ( 1.0 - smoothstep( 0.1, 1.0 + dw, dp ) ), smoothstep( 0.35, 1.3, dw ) );
      foam = max( foam, sf * in1 );
    }
    edge = smoothstep( 0.0, max( 0.10, 0.6 * min( dw, 3.0 ) ), dp );
  }
  // ── put together: the light out of the water, the mirror over it, foam over both
  ref = mix( ref, seaOut( vec3( 0.026, 0.040, 0.030 ) * light ), hit );
  ref = mix( ref, seaOut( vec3( 0.205, 0.228, 0.246 ) * ( 0.50 * uAmb + uSunC * ( 0.31831 * img.y * vSw.z ) ) ), img.x );
  vec3 body = seaOut( water * light * ( 1.0 - F ) ), shine = ref * F;
  float al = 1.0 - ( 1.0 - F ) * ( 1.0 - A );
  vec3 col = ( body * A + shine ) / max( al, 0.02 );
  // (the sun's own light covers the water's: added to it, an evening's gold turned pink)
  float fl = 1.0 - exp( -1.35 * spark * sun );
  col = mix( col, mix( uSun, pow( uSun, vec3( 0.40 ) ), 0.25 + 0.75 * fl ), fl );
  al = max( al, fl );
  foam *= 0.94;
  col = mix( col, seaOut( seaCap * light * ( 1.15 + 0.5 * fine ) * clamp( 1.0 - 2.2 * dot( s, sh ), 0.55, 1.6 ) ), foam );
  al = max( al, foam ) * edge;
  // ── and the haze: what lies far off turns into the sky behind it
  col = hazed( col, -V, hazeOf( vCd.y, uFogR ) );
  gl_FragColor = vec4( col, al );
}`;

  // ── the mesh: rings round the middle, each a little wider than the last
  const RINGS = 126, SPOKES = 144, R0 = 3.2, R1 = 4300;
  const pos = new Float32Array((1 + RINGS * SPOKES) * 3), idx = new Uint16Array((RINGS * 2 - 1) * SPOKES * 3);
  let q = 0;
  for (let k = 0; k < RINGS; k++) {
    const r = R0 * Math.pow(R1 / R0, k / (RINGS - 1)), o = 1 + k * SPOKES;
    for (let i = 0; i < SPOKES; i++) {
      const an = (i + (k & 1) * 0.5) / SPOKES * Math.PI * 2, j = (i + 1) % SPOKES;   // every other ring turned half a step
      pos[(o + i) * 3] = Math.cos(an) * r; pos[(o + i) * 3 + 2] = -Math.sin(an) * r;
      if (!k) { idx[q++] = 0; idx[q++] = 1 + i; idx[q++] = 1 + j; continue; }
      const u = o - SPOKES, [p0, p1, c0, c1] = [u + i, u + j, o + i, o + j];
      if (k & 1) { idx[q++] = p0; idx[q++] = c0; idx[q++] = p1; idx[q++] = p1; idx[q++] = c0; idx[q++] = c1; }
      else { idx[q++] = p0; idx[q++] = c0; idx[q++] = c1; idx[q++] = p0; idx[q++] = c1; idx[q++] = p1; }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), R1);
  sea.geometry = geo;
  sea.material = new THREE.ShaderMaterial({ uniforms: U, vertexShader: VERT, fragmentShader: FRAG, transparent: true });
  sea.renderOrder = -5;                           // blended over the land, before any effect
  natSoon(sea);

  const hemi = scene.children.find((o) => o.isHemisphereLight), frac = (v) => v - Math.floor(v);
  seaShore.step = (t) => {
    const cx = camera.position.x, cz = camera.position.z;
    sea.position.set(cx, 0, cz);
    U.uMid0.value.set(cx, cz);
    // (each layer's place in its sheet is worked out here, in full precision)
    LAYERS.forEach((L, i) => U.uO.value[i].set(frac((cx * L.dx + cz * L.dz - L.c * t) / L.T + L.ph), frac((cz * L.dx - cx * L.dz) / L.T + L.ph * 1.7)));
    U.uSunC.value.copy(sunLight.color).multiplyScalar(sunLight.intensity);
    // the light of the sky on flat water, as three.js would add it up
    const k = hemi.intensity / Math.PI, m = rimLight.intensity * 0.256 / Math.PI;
    U.uAmb.value.setRGB(hemi.color.r * k + rimLight.color.r * m, hemi.color.g * k + rimLight.color.g * m, hemi.color.b * k + rimLight.color.b * m);
    U.uFogR.value.set(scene.fog.near, scene.fog.far);
  };
  if (G.dev) window.__SEA = { U, LAYERS };
}, 0x57415645);
