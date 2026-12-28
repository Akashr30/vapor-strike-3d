// VAPOR STRIKE — src/fx/soot.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { NATURE, natQuiet, natRng } from '../world/nature.js';
import { HAZE_U, SKY_GLSL } from '../world/haze.js';
import { cldSky } from '../world/world.js';
import { CLOUD_LIGHT, CLOUD_TEX } from '../world/cloudArt.js';
import { CN_MID, cloudNear } from '../world/cloudNear.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SOOT — burning fuel, dark smoke, spray and dirt  (order 91.2, NATURE only)
//
// The classic effects are soft round dots that only fade. Burning jet fuel does something
// else: it starts as flame, the outside of every billow cools to soot first while the
// creases between still glow, then it is a dark grey, lit, rolling cloud, and at last it
// lightens, and the air eats holes in it until nothing is left. So a puff here is one thing
// that lives through all of that: it has a HEAT that dies away, a shade, and how far it is
// WORN away.
//  • its billows come from the clouds' own tile (cloudArt.js uPuff), at a place and a turn of
//    its own, so no two look alike and it costs no picture of its own.
//  • it is lit by the same sun and sky as the clouds, so it belongs to the hour.
//  • all puffs are drawn in ONE order, far to near. They are dealt into two draws: those a
//    cloud stands in front of go before the clouds, the rest after them, so a trail
//    passes behind one cloud and in front of the next. (Of a cloud near enough to fly into
//    there is a picture that knows how deep it lies: it hides them pixel by pixel.)
// White water, dirt and flying scraps of metal are puffs too, only of another shade.
//
// What burns, falls and crashes is crash.js's business; this module only knows puffs.
// VISUAL ONLY, by the rules of nature.js: its own random stream, no THREE object after boot.
// ══════════════════════════════════════════════════════════════
const SOOT_MAX = 1500;
const WIND_X = 2.6, WIND_Z = 1.3;                 // the clouds' wind (clouds.js)

/* What a puff can be. life s · r0 → r1 its radius, born and grown · heat, and the seconds it
   takes to lose most of it · tone 0 soot … 1 white water · pale = how much lighter it gets as
   it spreads · brown · full = how solid · drag = how soon the air has stopped it · rise = the
   speed it then floats up at · fall = gravity · stir = how much it is tossed about ·
   worn → wear = how far the air has eaten it, born and by the end */
const SOOT = {
  ball:   { life: [2.2, 3.5], r0: [1.7, 2.8], r1: [4.9, 8.2], heat: 1.55, cool: 0.62, tone: [0.27, 0.40], pale: 1.5, brown: 0.12, full: 0.90, drag: 2.7, rise: 3.8, fall: 0, stir: 1.8, wear: 0.72 },
  trail:  { life: [3.4, 4.9], r0: [0.95, 1.75], r1: [4.8, 8.4], heat: 1.45, cool: 0.24, tone: [0.27, 0.40], pale: 1.5, brown: 0.12, full: 0.80, drag: 1.7, rise: 1.8, fall: 0, stir: 2.8, worn: 0.08, wear: 0.48 },
  thin:   { life: [0.9, 1.7], r0: [0.60, 1.00], r1: [1.9, 3.2], heat: 1.10, cool: 0.09, tone: [0.30, 0.42], pale: 1.2, brown: 0.12, full: 0.68, drag: 1.8, rise: 1.2, fall: 0, stir: 1.7, worn: 0.24, wear: 0.66 },
  leak:   { life: [0.9, 1.6], r0: [0.70, 1.05], r1: [2.0, 3.3], heat: 0, cool: 0.1, tone: [0.42, 0.54], brown: 0.12, full: 0.62, drag: 1.8, rise: 0.8, fall: 0, stir: 1.4, worn: 0.40, wear: 0.72 },
  hurt:   { life: [1.6, 2.5], r0: [0.70, 1.10], r1: [2.7, 4.6], heat: 1.20, cool: 0.10, tone: [0.29, 0.42], pale: 1.4, brown: 0.12, full: 0.70, drag: 1.8, rise: 1.3, fall: 0, stir: 2.6, worn: 0.14, wear: 0.60 },
  hit:    { life: [0.5, 0.9], r0: [0.45, 0.80], r1: [1.7, 2.7], heat: 1.10, cool: 0.055, tone: [0.34, 0.46], brown: 0.20, full: 0.65, drag: 2.2, rise: 0.8, fall: 0, stir: 3.0, worn: 0.12, wear: 0.90 },
  column: { life: [6.4, 9.2], r0: [1.8, 2.6], r1: [7.5, 12.5], heat: 1.05, cool: 0.50, tone: [0.25, 0.37], pale: 1.0, brown: 0.12, full: 0.78, drag: 0.55, rise: 8.0, fall: 0, stir: 2.2, worn: 0.08, wear: 0.60 },
  roll:   { life: [3.0, 4.6], r0: [2.3, 3.6], r1: [7.0, 11.5], heat: 1.60, cool: 0.80, tone: [0.27, 0.40], pale: 1.1, brown: 0.12, full: 0.90, drag: 1.25, rise: 7.5, fall: 0, stir: 2.4, wear: 0.72 },
  blaze:  { life: [0.45, 0.85], r0: [1.5, 2.3], r1: [2.2, 3.2], heat: 1.45, cool: 0.55, tone: [0.24, 0.36], brown: 0.12, full: 0.95, drag: 1.2, rise: 8.5, fall: 0, stir: 1.6, wear: 1.1 },
  spray:  { life: [1.0, 2.2], r0: [0.55, 1.10], r1: [2.6, 5.0], heat: 0, cool: 0.1, tone: [0.74, 0.92], brown: -1, full: 0.74, drag: 0.42, rise: 0, fall: 25, stir: 2.2, worn: 0.42, wear: 0.95 },
  burst:  { life: [0.6, 1.4], r0: [0.90, 1.70], r1: [3.8, 7.2], heat: 0, cool: 0.1, tone: [0.78, 0.94], brown: -1, full: 0.42, drag: 5.0, rise: 0.6, fall: 5, stir: 4.0, worn: 0.46, wear: 0.90 },
  mist:   { life: [1.8, 3.4], r0: [2.6, 4.0], r1: [8.0, 12.0], heat: 0, cool: 0.1, tone: [0.74, 0.88], brown: -1, full: 0.40, drag: 1.4, rise: 1.4, fall: 0, stir: 2.0, worn: 0.50, wear: 0.8 },
  dirt:   { life: [1.5, 3.2], r0: [1.1, 1.9], r1: [4.0, 7.0], heat: 0, cool: 0.1, tone: [0.30, 0.44], brown: 1, full: 0.88, drag: 1.5, rise: 0.4, fall: 9, stir: 2.2, wear: 1.2 },
};

/* what a near cloud leaves of a pixel vFar away (cloudNear.js): all of what is before its mist, none of what is behind */
const MIST_GLSL = `
float clear() {
  if ( uMistPx.x == 0.0 ) return 1.0;
  vec4 m = texture2D( uMist, gl_FragCoord.xy * uMistPx );
  return m.a < 0.01 ? 1.0 : 1.0 - min( m.a, 1.0 ) * smoothstep( -8.0, 8.0, vFar - m.z / m.a * 1000.0 );
}`;
/* burning fuel by its heat: dark red, orange, yellow, nearly white */
const FLAME_GLSL = `
vec3 flame( float t ) { float g = clamp( ( t - 0.20 ) / 1.15, 0.0, 1.0 ), b = clamp( ( t - 0.70 ) / 1.05, 0.0, 1.0 ); return vec3( smoothstep( 0.02, 0.55, t ), 0.92 * g * sqrt( g ), 0.72 * b * b ); }`;

/* sunlight as white water throws it back. A low sun only tints it: with all of an evening's orange
   in it a splash looked like a fire */
const WET_GLSL = `
vec3 wetSun( vec3 c, float high ) { float low = 1.0 - smoothstep( 0.04, 0.34, high ); return mix( c, vec3( dot( c, vec3( 0.30, 0.59, 0.11 ) ) ), 0.85 * low ) * ( 1.0 - 0.22 * low ); }`;

let puff = null, shard = null, sootClear = null, sootCount = () => 0;
if (NATURE) natQuiet(() => {
  const rnd = natRng(0x534F4F54), of = (r) => r[0] + (r[1] - r[0]) * rnd();
  const A = {};
  for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 'r0', 'r1', 'turn', 'spin', 'heat', 'cool', 'tone', 'pale', 'brown', 'full', 'drag', 'rise', 'fall', 'worn', 'wear', 'foot', 'seed', 'd']) A[k] = new Float32Array(SOOT_MAX);
  const ord = new Int16Array(SOOT_MAX), free = new Int16Array(SOOT_MAX);          // the living, far to near · the empty places
  let n = 0, nf = SOOT_MAX, skip = 0;
  for (let i = 0; i < SOOT_MAX; i++) free[i] = SOOT_MAX - 1 - i;

  /**
   * One puff of kind K at (x, y, z), moving at (vx, vy, vz). `size` scales it; it is never
   * seen below `foot` (the ground or the sea it stands on: a flat picture that ran on into
   * the water would end in a straight line); `age` = seconds it has already lived.
   */
  puff = (K, x, y, z, vx, vy, vz, size = 1, foot = -1e4, age = 0) => {
    // nearly full: every other one is left out, before any has to be
    if (!nf || (n > SOOT_MAX * 0.8 && (skip ^= 1))) return;
    const i = free[--nf], s = K.stir * Math.sqrt(size);
    ord[n++] = i;
    A.x[i] = x; A.y[i] = y; A.z[i] = z;
    A.vx[i] = vx + (rnd() * 2 - 1) * s; A.vy[i] = vy + (rnd() * 2 - 1) * s; A.vz[i] = vz + (rnd() * 2 - 1) * s;
    A.age[i] = age; A.life[i] = of(K.life);
    A.r0[i] = of(K.r0) * size; A.r1[i] = of(K.r1) * size;
    // (water stands up in jets, smoke rolls)
    const wet = K.brown < 0;
    A.turn[i] = wet ? (rnd() - 0.5) * 0.8 : rnd() * 6.283; A.spin[i] = wet ? 0 : (rnd() - 0.5) * 0.7;
    A.heat[i] = K.heat * (0.88 + 0.24 * rnd()); A.cool[i] = K.cool * (0.7 + 0.6 * rnd());
    A.tone[i] = of(K.tone); A.pale[i] = K.pale || 0.9; A.brown[i] = K.brown; A.full[i] = K.full;
    A.drag[i] = K.drag; A.rise[i] = K.rise * (0.7 + 0.6 * rnd()); A.fall[i] = K.fall; A.worn[i] = K.worn || 0.05; A.wear[i] = K.wear;
    A.foot[i] = foot; A.seed[i] = rnd();
  };
  /** A scrap of metal, tumbling as it falls. */
  shard = (x, y, z, vx, vy, vz, size = 1) => {
    if (!nf) return;
    const i = free[--nf];
    ord[n++] = i;
    A.x[i] = x; A.y[i] = y; A.z[i] = z; A.vx[i] = vx; A.vy[i] = vy; A.vz[i] = vz;
    A.age[i] = 0; A.life[i] = 1.4 + 1.6 * rnd(); A.r0[i] = A.r1[i] = (0.35 + 0.65 * rnd()) * size;
    A.turn[i] = rnd() * 6.283; A.spin[i] = (rnd() - 0.5) * 16;
    A.heat[i] = rnd() < 0.2 ? 0.9 : 0; A.cool[i] = 0.5; A.tone[i] = 0.10 + 0.14 * rnd(); A.pale[i] = 0.9; A.brown[i] = 0; A.full[i] = 1;
    A.drag[i] = 0.35; A.rise[i] = 0; A.fall[i] = 22; A.wear[i] = 9 + 14 * rnd(); A.foot[i] = -1e4; A.seed[i] = 2 + rnd();
  };
  sootClear = () => { while (n) free[nf++] = ord[--n]; };
  sootCount = () => n;

  function step(dt) {
    let m = 0;
    for (let k = 0; k < n; k++) {
      const i = ord[k];
      if ((A.age[i] += dt) >= A.life[i]) { free[nf++] = i; continue; }
      ord[m++] = i;
      const f = Math.exp(-A.drag[i] * dt), w = A.seed[i] < 2 ? 1 : 0;              // (a scrap does not float on the wind)
      A.vx[i] = WIND_X * w + (A.vx[i] - WIND_X * w) * f;
      A.vz[i] = WIND_Z * w + (A.vz[i] - WIND_Z * w) * f;
      A.vy[i] = A.rise[i] + (A.vy[i] - A.rise[i]) * f - A.fall[i] * dt;
      A.x[i] += A.vx[i] * dt; A.y[i] += A.vy[i] * dt; A.z[i] += A.vz[i] * dt;
      A.turn[i] += A.spin[i] * dt;
    }
    n = m;
  }

  // ── drawing ──
  const quad = new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3), ix = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1);
  const mat = new THREE.ShaderMaterial({ uniforms: { ...HAZE_U, uPuff: CLOUD_TEX.uPuff, ...CLOUD_LIGHT, uFogR: { value: new THREE.Vector2(500, 2800) }, uNear: { value: 1 }, uAmbS: { value: new THREE.Color() }, uMist: { value: cloudNear.tex }, uMistPx: { value: new THREE.Vector2() } },
    transparent: true, premultipliedAlpha: true, depthWrite: false,
    vertexShader: `
attribute vec4 aP;                                // centre, radius
attribute vec4 aQ;                                // turn, heat, how solid, how worn (a scrap: how far tumbled)
attribute vec4 aR;                                // tone, brown (-1 = water), seed (2… = a scrap), foot
uniform vec2 uFogR; uniform float uNear;
varying vec2 vU; varying vec4 vQ, vR, vHz; varying vec3 vSun, vUp; varying float vOver, vFar;
${SKY_GLSL}
void main() {
  vec3 e = cameraPosition - aP.xyz; float d = max( length( e ), 0.01 ); e /= d; vFar = d;
  // it stands upright in the world, however the jet banks
  vec3 r = normalize( vec3( e.z, 0.0, -e.x ) + vec3( 1e-4, 0.0, 0.0 ) ), u = cross( e, r );
  float c = cos( aQ.x ), s = sin( aQ.x ), scrap = step( 1.5, aR.z ), wet = step( aR.y, -0.5 );
  vec3 ax = r * c + u * s, ay = u * c - r * s;
  vU = position.xy * mix( 1.15, 1.0, scrap );      // (room past the rim for the billows that stand out)
  vec3 w = aP.xyz + ( ax * vU.x * mix( 1.0, 0.74, wet ) + ay * vU.y * mix( mix( 1.0, 1.45, wet ), cos( aQ.w ), scrap ) ) * aP.w;
  vSun = vec3( dot( hzSun, ax ), dot( hzSun, ay ), dot( hzSun, e ) ); vUp = vec3( ax.y, ay.y, e.y );
  vQ = aQ; vR = aR; vOver = ( w.y - aR.w ) / ( 0.55 * aP.w );
  // the lens flies into it: it is torn to wisps and gone, instead of filling the picture
  float n = max( smoothstep( uNear * ( 0.9 * aP.w + 2.0 ), uNear * ( 3.4 * aP.w + 14.0 ), d ), scrap );
  vQ.z *= smoothstep( 0.0, 0.6, n ); vQ.w += 1.05 * ( 1.0 - n );
  vHz = vec4( skyAt( -e ), smoothstep( uFogR.x, uFogR.y, d ) );
  gl_Position = vQ.z > 0.004 ? projectionMatrix * viewMatrix * vec4( w, 1.0 ) : vec4( 0.0, 0.0, 2.0, 1.0 );   // (nothing to see: not drawn)
}`,
    fragmentShader: `
uniform sampler2D uPuff, uMist;
uniform vec2 uMistPx;                             // (0: no cloud is near)
uniform vec3 uSunT, uAmbT, uAmbS, hzSun;
varying vec2 vU; varying vec4 vQ, vR, vHz; varying vec3 vSun, vUp; varying float vOver, vFar;
${MIST_GLSL}${FLAME_GLSL}${WET_GLSL}
void main() {
  if ( vR.z > 1.5 ) {                             // a bent, three-cornered scrap that glints as it turns
    vec2 q = vU + vec2( 0.35 * vU.y * ( vR.z * 4.0 - 10.0 ), 0.0 );
    if ( max( abs( q.x ) * 0.87 + q.y * 0.5, -q.y ) > 0.5 ) discard;
    vec3 c = vR.x * ( uSunT + uAmbT ) + uSunT * 0.55 * pow( abs( sin( vQ.w * 0.5 + vR.z * 9.0 ) ), 24.0 );
    gl_FragColor = vec4( mix( c, vHz.rgb, vHz.a ) + flame( vQ.y ) * 0.8, 1.0 ) * clear();
    return;
  }
  float rr = dot( vU, vU );
  if ( rr >= 1.32 ) discard;
  float wet = step( vR.y, -0.5 ), k = mix( 1.0, 1.7, wet );
  vec2 o = vec2( fract( vR.z * 7.13 ), fract( vR.z * 31.7 ) );
  vec3 a = texture2D( uPuff, vU * 0.150 * k + o ).xyz, b = texture2D( uPuff, vU * 0.37 * k - o.yx * 1.7 + 0.05 * vQ.w ).xyz;
  float h = 0.62 * a.z + 0.38 * b.z;
  // how much of it there is: thick in the middle, a billow stands out past the rim, and the
  // air eats its way in from the creases. Fresh it has an edge, old smoke has none
  float D = 1.25 * ( 1.0 - rr ) + 1.9 * ( h - 0.52 ) - 0.14;
  float al = smoothstep( vQ.w, vQ.w + mix( 0.20, mix( 1.15, 0.90, wet ), clamp( vQ.w * mix( 2.2, 1.0, wet ), 0.0, 1.0 ) ), D ) * smoothstep( 1.32, 1.02, rr ) * vQ.z * clamp( vOver, 0.0, 1.0 );
  if ( al < 0.004 ) discard;
  vec3 n = normalize( vec3( vU * 0.95 + ( a.xy - 0.5 ) * 2.6 + ( b.xy - 0.5 ) * 1.5, sqrt( max( 1.0 - rr, 0.0 ) ) + 0.10 ) );
  float sun = smoothstep( -0.25, 1.0, dot( n, vSun ) ), sky = 0.5 + 0.5 * dot( n, vUp );
  sun = mix( sun, 0.45 + 0.55 * sun, wet );        // light goes right through water drops
  vec3 amb = mix( uAmbS, uAmbT, wet ), key = mix( uSunT, wetSun( uSunT, hzSun.y ), wet );
  // (the shaded side of smoke is grey, never black: light finds its way round it)
  vec3 col = vR.x * mix( vec3( 1.0 ), vec3( 1.0, 0.80, 0.58 ), clamp( vR.y, 0.0, 1.0 ) ) * ( key * sun * mix( 0.78, 1.15, wet ) + amb * mix( 0.66 + 0.50 * sky, 0.22 + 0.70 * sky, wet ) ) * mix( 0.60 + 0.54 * h, 0.42 + 0.80 * h, wet );
  // thin smoke before the sun lets it through
  col += vR.x * key * ( 0.14 + 0.60 * ( 1.0 - al ) ) * pow( max( -vSun.z, 0.0 ), 3.0 );
  col = mix( col, vHz.rgb, vHz.a );
  // the outside of a billow goes dark first, the creases glow on
  float t = 1.80 * vQ.y - 1.02 * clamp( ( h - 0.24 ) * 1.8, 0.0, 1.0 ) - 0.30 * rr, m = smoothstep( 0.04, 0.50, t );
  col = col * ( 1.0 - 0.9 * m ) + flame( t ) * ( 1.0 - 0.6 * vHz.a );
  gl_FragColor = vec4( col * al, al * ( 1.0 - 0.30 * m ) ) * clear();
}` });
  /** One draw: room for every puff, in the order it is given them. */
  const deal = (order) => {
    const geo = new THREE.InstancedBufferGeometry(), at = ['aP', 'aQ', 'aR'].map((k) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(SOOT_MAX * 4), 4);
      a.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(k, a); return a;
    });
    geo.setAttribute('position', quad); geo.setIndex(ix);
    geo.instanceCount = 0; geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; mesh.renderOrder = order; mesh.visible = false;
    scene.add(mesh);
    return { geo, mesh, at, P: at[0].array, Q: at[1].array, R: at[2].array, n: 0 };
  };
  const behind = deal(0.9), front = deal(2);      // before the clouds (1) · with the classic smoke
  const CL = new Float32Array(48 * 5), _f = new THREE.Vector3();

  function draw() {
    behind.n = front.n = 0;
    if (n) {
      const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z, D = A.d;
      camera.getWorldDirection(_f);
      let far = 0;
      for (let k = 0; k < n; k++) { const i = ord[k], dx = A.x[i] - cx, dy = A.y[i] - cy, dz = A.z[i] - cz; D[i] = Math.sqrt(dx * dx + dy * dy + dz * dz); if (D[i] > far) far = D[i]; }
      // far to near: nearly in order already
      for (let k = 1; k < n; k++) { const v = ord[k], d = D[v]; let j = k - 1; while (j >= 0 && D[ord[j]] < d) { ord[j + 1] = ord[j]; j--; } ord[j + 1] = v; }
      // the clouds that could stand before one: which way, how far, how wide
      let nc = 0;
      for (let i = 0; cldSky.on && i < cldSky.n && nc < 48; i++) {
        const dx = cldSky.x[i] - cx, dy = cldSky.y[i] - cy, dz = cldSky.z[i] - cz, d = Math.sqrt(dx * dx + dy * dy + dz * dz), w = cldSky.w[i];
        if (d > far || d < CN_MID || dx * _f.x + dy * _f.y + dz * _f.z < 0) continue;
        CL[nc * 5] = dx / d; CL[nc * 5 + 1] = dy / d; CL[nc * 5 + 2] = dz / d; CL[nc * 5 + 3] = d; CL[nc * 5 + 4] = d / Math.sqrt(d * d + w * w);
        nc++;
      }
      for (let k = 0; k < n; k++) {
        const i = ord[k], d = D[i] || 1, ux = (A.x[i] - cx) / d, uy = (A.y[i] - cy) / d, uz = (A.z[i] - cz) / d;
        const age = A.age[i], u = age / A.life[i], r = A.r0[i] + (A.r1[i] - A.r0[i]) * Math.sqrt(u), scrap = A.seed[i] >= 2;
        if ((ux * _f.x + uy * _f.y + uz * _f.z) * d < -r) continue;
        let B = front;
        for (let c = 0; c < nc; c++) if (d > CL[c * 5 + 3] && ux * CL[c * 5] + uy * CL[c * 5 + 1] + uz * CL[c * 5 + 2] > CL[c * 5 + 4]) { B = behind; break; }
        const o = B.n++ * 4;
        B.P[o] = A.x[i]; B.P[o + 1] = A.y[i]; B.P[o + 2] = A.z[i]; B.P[o + 3] = r;
        B.Q[o] = A.turn[i]; B.Q[o + 1] = A.heat[i] * Math.exp(-age / A.cool[i]);
        B.Q[o + 2] = A.full[i] * Math.min(1, (1 - u) * 1.45);
        B.Q[o + 3] = scrap ? age * A.wear[i] : A.worn[i] + A.wear[i] * u * u;
        B.R[o] = A.tone[i] * (1 + A.pale[i] * u); B.R[o + 1] = A.brown[i]; B.R[o + 2] = A.seed[i]; B.R[o + 3] = A.foot[i];
      }
      if (cloudNear.on) { renderer.getDrawingBufferSize(mat.uniforms.uMistPx.value); mat.uniforms.uMistPx.value.set(1 / mat.uniforms.uMistPx.value.x, 1 / mat.uniforms.uMistPx.value.y); } else mat.uniforms.uMistPx.value.set(0, 0);
      mat.uniforms.uFogR.value.set(scene.fog.near, scene.fog.far);
      // soot takes the blue out of a day sky's light; the purple of dusk it keeps
      const a = CLOUD_LIGHT.uAmbT.value, l = 0.30 * a.r + 0.59 * a.g + 0.11 * a.b, c = 1 - 0.8 * Math.min(1, Math.max(0, (a.b - a.r) * 2.2));
      mat.uniforms.uAmbS.value.setRGB(l + (a.r - l) * c, l + (a.g - l) * c, l + (a.b - l) * c);
      mat.uniforms.uNear.value = G.state === 'gameover' ? 0.4 : 1;                 // (the player's own blast is right before the lens, and stays)
    }
    for (const B of [behind, front]) {
      B.geo.instanceCount = B.n; B.mesh.visible = B.n > 0;
      if (B.n) for (const a of B.at) { a.clearUpdateRanges(); a.addUpdateRange(0, B.n * 4); a.needsUpdate = true; }
    }
  }
  // after the camera, so that this frame's lens decides the order
  registerSystem('soot', 91.2, (dt) => { step(dt); draw(); }, { always: true });
  if (G.dev) window.__SMOKE = { n: () => n, A, ord, SOOT, mat, behind, front };
}, 0x534F4F55);

export {
  FLAME_GLSL,
  MIST_GLSL,
  SOOT,
  WET_GLSL,
  puff,
  shard,
  sootClear,
  sootCount,
};
