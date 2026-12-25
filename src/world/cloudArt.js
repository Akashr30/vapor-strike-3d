// VAPOR STRIKE — src/world/cloudArt.js

import * as THREE from 'three';
import { lerp } from '../core/math.js';
import { renderer } from '../render/renderer.js';
import { SUN_DIR } from '../render/sky.js';
import { NATURE, natQuiet, natRng } from './nature.js';
import { TILE_GLSL, natBake, natCompile } from './landArt.js';

// ══════════════════════════════════════════════════════════════
// SECTION: CLOUD ART — cumulus, grown in three dimensions at boot and photographed (NATURE only)
//
// A cloud is not a picture with a soft edge: it is a heap of billows that light has to
// find its way through. Doing that sum for every cloud in every frame costs more than the
// rest of the game, so it is done once, for a few clouds:
//  1. GROW   heaps of warm air (balls on a flat base, some of them piling up into towers)
//            with cauliflower eaten out of them at three sizes, as a block of 96×48×96
//            cells, laid out slice by slice in a flat texture.
//  2. LIGHT  how much sun reaches every cell, straight and scattered, and how much sky.
//            The sun's bearing never changes in this game, so this holds all day.
//  3. SHOOT  each cloud from 10 sides and 4 heights, above and below it, marching through the
//            block. A pixel keeps (sunlight, skylight, how deep in the picture the cloud
//            begins, how much of it lies along the ray). The depth is what lets clouds.js
//            show a cloud from between two photographs without seeing double.
// clouds.js blends the views as the camera moves round and colours them by the hour.
// The second sheet is a tile of small billows, for what a photograph is too coarse to hold.
// The lit blocks themselves are kept as well: up close no photograph will do, and
// cloudNear.js marches through them live.
// ══════════════════════════════════════════════════════════════
const CLD_KINDS = 5, CLD_AZ = 10;                      // shapes · sides
const CLD_EL = [-0.46, -0.10, 0.14, 0.46];             // the eye looks down at it … up at it, radians
const CLD_TW = 224, CLD_TH = 144;                      // one view, pixels…
const CLD_VW = 2.5, CLD_VH = CLD_VW * CLD_TH / CLD_TW; // …and what it spans, in half widths of the cloud
const CLD_MID = 0.42;                                  // its centre, over the cloud's base
const CLD_DEEP = 2.7;                                  // from the front of a picture to its back

const VX = 96, VY = 48, COLS = 8, ROWS = VY / COLS;    // the block; its slices are horizontal
const NOISE3 = `
float h13( vec3 p ) { p = fract( p * 0.1031 ); p += dot( p, p.zyx + 31.32 ); return fract( ( p.x + p.y ) * p.z ); }
float vn( vec3 p ) {
  vec3 i = floor( p ), f = fract( p ), u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( h13( i ), h13( i + vec3( 1, 0, 0 ) ), u.x ), mix( h13( i + vec3( 0, 1, 0 ) ), h13( i + vec3( 1, 1, 0 ) ), u.x ), u.y ),
    mix( mix( h13( i + vec3( 0, 0, 1 ) ), h13( i + vec3( 1, 0, 1 ) ), u.x ), mix( h13( i + vec3( 0, 1, 1 ) ), h13( i + vec3( 1, 1, 1 ) ), u.x ), u.y ), u.z );
}
`;
const VOL = `
const vec3 SUN = vec3( ${(() => { const e = 0.17, h = Math.hypot(SUN_DIR.x, SUN_DIR.z), c = Math.cos(e) / h; return [SUN_DIR.x * c, Math.sin(e), SUN_DIR.z * c].map((v) => v.toFixed(5)).join(', '); })()} );
vec4 slice( highp sampler2D t, vec2 q, float s ) {
  s = clamp( s, 0.0, ${(VY - 1).toFixed(1)} );
  return texture2D( t, ( vec2( mod( s, ${COLS.toFixed(1)} ), floor( s / ${COLS.toFixed(1)} ) ) * ${VX.toFixed(1)} + q ) / vec2( ${(VX * COLS).toFixed(1)}, ${(VX * ROWS).toFixed(1)} ) );
}
/* the block at p (half widths from the middle of the base; y up) */
vec4 vol( highp sampler2D t, vec3 p ) {
  vec2 q = ( p.xz / 2.5 + 0.5 ) * ${VX.toFixed(1)}; float y = ( p.y + 0.10 ) / 1.25 * ${VY.toFixed(1)} - 0.5, y0 = floor( y );
  if ( q.x < 0.5 || q.y < 0.5 || q.x > ${(VX - 0.5).toFixed(1)} || q.y > ${(VX - 0.5).toFixed(1)} || y < 0.0 || y > ${(VY - 1).toFixed(1)} ) return vec4( 0.0, 1.0, 1.0, 1.0 );
  return mix( slice( t, q, y0 ), slice( t, q, y0 + 1.0 ), y - y0 );
}
vec3 h33( vec3 p ) { p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) ); p += dot( p, p.yxz + 33.33 ); return fract( ( p.xxy + p.yxx ) * p.zyx ); }
${NOISE3}`;
const GROW_FRAG = `${VOL}
uniform vec4 uBall[26];
uniform float uSeed;
/* 1 on the crown of a billow, 0 in the crease between two */
float dome( vec3 p ) {
  vec3 i = floor( p ), f = fract( p ); float d = 1.0;
  for ( int z = -1; z <= 1; z ++ ) for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    vec3 o = vec3( x, y, z ), r = o + h33( i + o + uSeed ) - f; d = min( d, dot( r, r ) );
  }
  return 1.0 - d;
}
void main() {
  vec2 c = floor( gl_FragCoord.xy ); float s = floor( c.y / ${VX.toFixed(1)} ) * ${COLS.toFixed(1)} + floor( c.x / ${VX.toFixed(1)} );
  vec2 q = ( mod( c, ${VX.toFixed(1)} ) + 0.5 ) / ${VX.toFixed(1)};
  vec3 p = vec3( ( q.x - 0.5 ) * 2.5, ( s + 0.5 ) / ${VY.toFixed(1)} * 1.25 - 0.10, ( q.y - 0.5 ) * 2.5 );
  vec3 w = p + 0.20 * ( vec3( vn( p * 2.6 + uSeed ), vn( p * 2.6 + uSeed + 7.7 ), vn( p * 2.6 + uSeed + 15.1 ) ) - 0.5 );
  // how far outside the heap (its balls run together softly)…
  float o = 0.0;
  for ( int i = 0; i < 26; i ++ ) o += exp( -11.0 * ( length( w - uBall[ i ].xyz ) - uBall[ i ].w ) );
  o = -log( o + 1e-6 ) / 11.0;
  float clear = clamp( ( o - 0.145 ) / 1.6, 0.0, 1.0 );   // (nothing nearer than this: cloudNear.js strides over it)
  // …and billows swelling out of it, billows on those, and again: large on the crown, faint at the foot
  float up = 0.35 + 0.65 * smoothstep( 0.02, 0.34, p.y );
  float b1 = dome( w * 3.3 ), b2 = dome( w * 7.1 + 3.1 ), b3 = dome( w * 14.7 + 9.4 );
  o -= up * ( 0.215 * ( b1 - 0.66 ) + 0.115 * ( b2 - 0.66 ) + 0.060 * ( b3 - 0.66 ) );
  // crisp where air is still rising, frayed low down
  float d = smoothstep( 0.012, -mix( 0.15, 0.050, up ), o );
  d *= smoothstep( -0.02, 0.05, p.y + 0.09 * ( vn( p * 5.0 + uSeed ) - 0.5 ) );
  gl_FragColor = vec4( d, clamp( 0.45 * b1 + 0.33 * b2 + 0.22 * b3, 0.0, 1.0 ), 0.0, clear );
}`;
const LIGHT_FRAG = `${VOL}
uniform highp sampler2D uV;
void main() {
  vec2 c = floor( gl_FragCoord.xy ); float s = floor( c.y / ${VX.toFixed(1)} ) * ${COLS.toFixed(1)} + floor( c.x / ${VX.toFixed(1)} );
  vec2 q = ( mod( c, ${VX.toFixed(1)} ) + 0.5 ) / ${VX.toFixed(1)};
  vec3 p = vec3( ( q.x - 0.5 ) * 2.5, ( s + 0.5 ) / ${VY.toFixed(1)} * 1.25 - 0.10, ( q.y - 0.5 ) * 2.5 );
  float a = 0.0, b = 0.0, g = 0.0;
  for ( int i = 0; i < 18; i ++ ) a += 0.065 * vol( uV, p + SUN * ( 0.065 * ( float( i ) + 0.6 ) ) ).x;
  for ( int i = 0; i < 7; i ++ ) { float t = 0.10 * ( float( i ) + 0.6 ); b += 0.10 * vol( uV, p + vec3( 0.0, t, 0.0 ) ).x; g += 0.10 * vol( uV, p - vec3( 0.0, t, 0.0 ) ).x; }
  vec4 h = vol( uV, p );
  float k = smoothstep( 0.30, 0.85, h.y );
  gl_FragColor = vec4( h.x, exp( -3.0 * a ) * ( 0.80 + 0.20 * k ), ( 0.70 * exp( -4.0 * b ) + 0.30 * exp( -5.0 * g ) ) * ( 0.42 + 0.62 * k ), h.w );
}`;
// …kept for flying into (cloudNear.js), with how far the nearest cloud is wherever there is none;
// but for the shreds that hang all by themselves: from afar such a one is a wisp, from close by a ball
const KEEP_FRAG = `${VOL}
uniform highp sampler2D uV;
void main() {
  ivec2 c = ivec2( gl_FragCoord.xy ); c.y %= ${VX * ROWS};
  gl_FragColor = texelFetch( uV, c, 0 );
  vec3 p = vec3( ( vec2( c % ${VX} ) + 0.5 ) / ${VX.toFixed(1)} * 2.5 - 1.25, ( float( c.y / ${VX} * ${COLS} + c.x / ${VX} ) + 0.5 ) / ${VY.toFixed(1)} * 1.25 - 0.10 ).xzy;
  if ( gl_FragColor.x == 0.0 ) {
    if ( gl_FragColor.w > 0.07 ) return;
    float a = 0.0, b = 0.0;
    for ( int i = 0; i < 27; i ++ ) if ( i != 13 ) { vec3 d = normalize( vec3( i % 3, ( i / 3 ) % 3, i / 9 ) - 1.0 ); a += vol( uV, p + 0.035 * d ).x; b += vol( uV, p + 0.070 * d ).x; }
    gl_FragColor.w = a > 0.0 ? 0.0 : b > 0.0 ? 0.035 : 0.07;
    return;
  }
  gl_FragColor.w = 0.0;
  float by = 0.0;
  for ( int i = 0; i < 8; i ++ ) by += vol( uV, p + 0.065 * ( vec3( i & 1, ( i >> 1 ) & 1, i >> 2 ) * 2.0 - 1.0 ) ).x;
  for ( int i = 0; i < 6; i ++ ) { vec3 e = vec3( 0.0 ); e[ i >> 1 ] = i % 2 == 0 ? 0.11 : -0.11; by += vol( uV, p + e ).x; }
  gl_FragColor.x *= smoothstep( 0.02, 0.09, by / 14.0 );
}`;
const SHOOT_FRAG = `${VOL}
uniform highp sampler2D uV;
uniform float uSeed;
void main() {
  vec2 c = gl_FragCoord.xy / vec2( ${CLD_TW.toFixed(1)}, ${CLD_TH.toFixed(1)} ), u = fract( c ) - 0.5;
  float az = floor( c.x ) / ${CLD_AZ.toFixed(1)} * 6.28318530718, e = mod( floor( c.y ), 4.0 ), el = e < 0.5 ? ${CLD_EL[0].toFixed(3)} : e < 1.5 ? ${CLD_EL[1].toFixed(3)} : e < 2.5 ? ${CLD_EL[2].toFixed(3)} : ${CLD_EL[3].toFixed(3)};
  vec3 f = vec3( sin( az ) * cos( el ), sin( el ), cos( az ) * cos( el ) ), r = normalize( cross( f, vec3( 0.0, 1.0, 0.0 ) ) ), up = cross( r, f );
  vec3 o = vec3( 0.0, ${CLD_MID.toFixed(2)}, 0.0 ) + r * u.x * ${CLD_VW.toFixed(3)} + up * u.y * ${CLD_VH.toFixed(3)};
  float T = 1.0, w = 1e-4, jit = h13( vec3( gl_FragCoord.xy, 3.0 ) );
  vec3 L = vec3( 0.62, 0.55, 0.5 ) * w; float tau = 0.0;
  for ( int i = 0; i < 72; i ++ ) {
    float z = ( float( i ) + jit ) / 72.0; vec3 p = o + f * ( z - 0.5 ) * ${CLD_DEEP.toFixed(2)};
    vec4 v = vol( uV, p );
    if ( v.x < 0.004 ) continue;
    // the smallest billows, finer than the block's cells
    float n = 0.65 * abs( vn( p * 27.0 + uSeed ) * 2.0 - 1.0 ) + 0.35 * abs( vn( p * 55.0 + uSeed ) * 2.0 - 1.0 );
    float d = clamp( v.x - 0.70 * n * ( 1.0 - v.x ), 0.0, 1.0 ), a = 1.0 - exp( -d * 60.0 * 2.7 / 72.0 ), k = T * a;
    L += k * vec3( v.yz, z ); w += k; T *= 1.0 - a; tau += d * 2.7 / 72.0;
    if ( T < 0.004 ) break;
  }
  // (times how much cloud there is, so that smaller sizes of the picture average cloud only)
  tau = 1.0 - exp( -13.0 * tau ); gl_FragColor = vec4( L / w * tau, tau );
}`;
const PUFF_FRAG = `${TILE_GLSL}
float H( vec2 uv ) {
  ivec2 id; uv += 0.035 * vec2( fbm( uv, 5, 3, 11u ), fbm( uv + 0.37, 5, 3, 13u ) );
  float a = cells( uv, 6, 3u, id ).x, b = cells( uv, 14, 5u, id ).x, c = cells( uv, 31, 7u, id ).x;
  return 0.52 * ( 1.0 - a * a ) + 0.30 * ( 1.0 - b * b ) + 0.18 * ( 1.0 - c * c );
}
void main() {
  vec2 uv = gl_FragCoord.xy / 512.0; const vec2 e = vec2( 1.0 / 512.0, 0.0 );
  float h = H( uv ), x = H( uv + e.xy ), y = H( uv + e.yx );
  gl_FragColor = vec4( clamp( vec2( h - x, h - y ) * 22.0 * 0.5 + 0.5, 0.0, 1.0 ), clamp( ( h - 0.35 ) * 1.6, 0.0, 1.0 ), 1.0 );
}`;

// from flat fair-weather rafts to heaps that tower: depth over width, reach of the foot,
// size of its balls, and how high each crown on it stands
const SHAPES = [
  { flat: 0.64, long: 0.90, r0: 0.09, r1: 0.16, tops: [0.13, 0.22, 0.17, 0.11] },
  { flat: 0.82, long: 0.86, r0: 0.10, r1: 0.18, tops: [0.21, 0.29, 0.14] },
  { flat: 0.68, long: 0.86, r0: 0.11, r1: 0.21, tops: [0.24, 0.44, 0.31, 0.16] },
  { flat: 0.80, long: 0.82, r0: 0.13, r1: 0.23, tops: [0.30, 0.66, 0.36] },
  { flat: 0.90, long: 0.82, r0: 0.13, r1: 0.24, tops: [0.52, 0.60, 0.26] },
];
/** The balls of one cloud: a ring of low ones for its foot, and a pile under every crown. */
function heap(kind) {
  const r = natRng(0x434C44 + kind * 977), B = [], { flat, long, r0, r1, tops } = SHAPES[kind], n = 11;
  for (let i = 0; i < n; i++) {
    const a = (i + 0.7 * r()) / n * Math.PI * 2, d = (0.55 + 0.45 * Math.sqrt(r())) * long, R = lerp(r0, r1, r());
    B.push([Math.cos(a) * d, R * (0.35 + 0.35 * r()), Math.sin(a) * d * flat, R]);
  }
  tops.forEach((top, k) => {
    let x = ((k + 0.5) / tops.length - 0.5) * 1.35 * long + (r() - 0.5) * 0.16, z = (r() - 0.5) * 0.5 * flat;
    const steps = top > 0.35 ? 4 : 3, Rb = 0.17 + 0.20 * top;
    for (let i = 0; i < steps; i++) {
      const f = i / (steps - 1), R = Rb * (1 - 0.28 * f) * (0.86 + 0.28 * r());
      B.push([x + (r() - 0.5) * 0.20, lerp(0.35 * Rb, top, f), z + (r() - 0.5) * 0.22, R]);
      x += (r() - 0.45) * 0.09;
    }
  });
  while (B.length < 26) B.push([0, -9, 0, 0.1]);
  return B.slice(0, 26).map((b) => new THREE.Vector4(...b));
}

/** Uniform slots of the two sheets, and of the lit blocks, one above the other. */
const CLOUD_TEX = { uViews: { value: null }, uPuff: { value: null } }, CLOUD_BLOCK = { uBlock: { value: null }, uGrain: { value: null } };
/** The sun's and the sky's light on them, by the hour (clouds.js); smoke is lit by the same (fx/soot.js). */
const CLOUD_LIGHT = { uSunT: { value: new THREE.Color() }, uAmbT: { value: new THREE.Color() } };
/** cloudCol( t, c, relief, crest ): the colour of cloud that so much sun and sky reaches (t), seen
 *  at the cosine c from the sun. Light that came straight through leaves mostly forward (the bright
 *  rim of a cloud before the sun), light that has bounced about in it leaves every way. */
const CLOUD_COL = `
uniform vec3 uSunT, uAmbT;
vec3 cloudCol( vec2 t, float c, float relief, float crest ) {
  float hg = min( 1.586 / pow( 1.36 - 1.2 * c, 1.5 ), 4.0 ), dir = t.x * t.x * t.x * t.x * t.x;
  vec3 col = ( uSunT * dir * ( 0.36 + 0.26 * hg ) + mix( uSunT, uAmbT, 0.45 ) * ( t.x * 0.34 ) ) * relief + uAmbT * ( 0.17 + 0.70 * t.y ) * ( 1.0 + 0.35 * crest );
  return mix( col, 1.0 - 0.30 * exp( ( 0.70 - col ) / 0.30 ), step( 0.70, col ) );
}
`;
/** The seed of a kind's small billows, and the box it fills: [low corner, high corner], half widths from its foot. */
const cldSeed = (kind) => 3.7 + kind * 11.3;
const CLD_BOX = NATURE ? SHAPES.map((_, k) => {
  const lo = [9, 9, 9], hi = [-9, -9, -9], m = 0.17;         // (its billows swell this far out of its balls)
  for (const b of heap(k)) if (b.y > -1) [b.x, b.y, b.z].forEach((v, i) => { lo[i] = Math.min(lo[i], v - b.w - m); hi[i] = Math.max(hi[i], v + b.w + m); });
  return [lo.map((v, i) => Math.max(v, i === 1 ? -0.09 : -1.24)), hi.map((v, i) => Math.min(v, i === 1 ? 1.14 : 1.24))];
}) : null;
if (NATURE) natQuiet(() => {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), sc = new THREE.Scene();
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const rtOf = (w, h, mips, wrap) => new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, generateMipmaps: mips,
    minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: wrap, wrapT: wrap });
  const matOf = (uniforms, fragmentShader) => new THREE.ShaderMaterial({ uniforms, fragmentShader, depthTest: false, depthWrite: false,
    vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }' });
  const A = rtOf(VX * COLS, VX * ROWS, false, THREE.ClampToEdgeWrapping), B = rtOf(VX * COLS, VX * ROWS, false, THREE.ClampToEdgeWrapping);
  const all = rtOf(VX * COLS, VX * ROWS * CLD_KINDS, false, THREE.ClampToEdgeWrapping);
  const views = rtOf(CLD_TW * CLD_AZ, CLD_TH * CLD_EL.length * CLD_KINDS, true, THREE.ClampToEdgeWrapping), puff = rtOf(512, 512, true, THREE.RepeatWrapping);
  const uSeed = { value: 0 };
  const grow = matOf({ uBall: { value: heap(0) }, uSeed }, GROW_FRAG), light = matOf({ uV: { value: A.texture } }, LIGHT_FRAG);
  const shoot = matOf({ uV: { value: B.texture }, uSeed }, SHOOT_FRAG), small = matOf({}, PUFF_FRAG);
  const keep = matOf({ uV: { value: B.texture } }, KEEP_FRAG);
  const m = new THREE.Mesh(tri, grow);
  m.frustumCulled = false; sc.add(m);
  const heaps = Array.from({ length: CLD_KINDS }, (_, k) => heap(k));
  const pass = (mat, rt) => { m.material = mat; renderer.setRenderTarget(rt); renderer.render(sc, cam); };
  natCompile(A, new THREE.Scene().add(...[grow, light, keep, shoot, small].map((mat) => new THREE.Mesh(tri, mat))), cam);
  natBake(puff, () => pass(small, puff));
  natBake(views, () => {
    views.scissorTest = all.scissorTest = true;
    for (let k = 0; k < CLD_KINDS; k++) {
      grow.uniforms.uBall.value = heaps[k]; uSeed.value = cldSeed(k);
      pass(grow, A); pass(light, B);
      all.scissor.set(0, k * VX * ROWS, VX * COLS, VX * ROWS);
      pass(keep, all);
      // (its own rows of views; the scissor keeps the others)
      const y = k * CLD_EL.length * CLD_TH;
      views.viewport.set(0, 0, views.width, views.height); views.scissor.set(0, y, views.width, CLD_TH * CLD_EL.length);
      views.texture.generateMipmaps = k === CLD_KINDS - 1;
      pass(shoot, views);
    }
    views.scissorTest = all.scissorTest = false;
    A.dispose(); B.dispose();                    // (made again if the context is ever restored)
  });
  CLOUD_TEX.uViews.value = views.texture; CLOUD_TEX.uPuff.value = puff.texture; CLOUD_BLOCK.uBlock.value = all.texture;

  // three noises in one small block that repeats (16 beats long): the creases between billows at two sizes, and loose wisps
  const N = 64, data = new Uint8Array(N * N * N * 4), r = natRng(0x4752414E), I = new Uint8Array(N), J = new Uint8Array(N), F = new Float64Array(N);
  for (const [n, c] of [[16, 0], [32, 1]]) {
    const V = new Float32Array(n * n * n); for (let i = 0; i < V.length; i++) V[i] = r();
    for (let i = 0; i < N; i++) { const f = (i + 0.5) / N * n, u = f % 1; I[i] = f; J[i] = (I[i] + 1) % n; F[i] = u * u * (3 - 2 * u); }
    for (let z = 0, o = c; z < N; z++) for (let y = 0; y < N; y++) {
      const v = F[y], w = F[z], a = (I[z] * n + I[y]) * n, b = (I[z] * n + J[y]) * n, d = (J[z] * n + I[y]) * n, e = (J[z] * n + J[y]) * n;
      for (let x = 0; x < N; x++, o += 4) {
        const i = I[x], j = J[x], u = F[x];
        const s = lerp(lerp(lerp(V[a + i], V[a + j], u), lerp(V[b + i], V[b + j], u), v), lerp(lerp(V[d + i], V[d + j], u), lerp(V[e + i], V[e + j], u), v), w);
        data[o] = 255 * Math.abs(2 * s - 1); data[o + 2 - c] += 255 * s * (c ? 0.35 : 0.65);
      }
    }
  }
  const grain = new THREE.Data3DTexture(data, N, N, N);
  grain.wrapS = grain.wrapT = grain.wrapR = THREE.RepeatWrapping;
  grain.minFilter = grain.magFilter = THREE.LinearFilter; grain.needsUpdate = true;
  CLOUD_BLOCK.uGrain.value = grain;
}, 0x434C4431);

/** vol( kind, p ): a lit block at p (half widths from the middle of its base, y up): how much cloud, sun, sky,
 *  how far to the nearest cloud at least. grain( p ): creases at two sizes, wisps; p in beats of the larger. */
const BLOCK_GLSL = `
uniform highp sampler2D uBlock;
uniform highp sampler3D uGrain;
// (turned, or its rows would stand upright in the sky)
vec3 grain( vec3 p ) { return textureLod( uGrain, mat3( 0.0, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64 ) * p / 16.0, 0.0 ).rgb; }
vec4 slice( float k, vec2 q, float s ) {
  return textureLod( uBlock, ( vec2( mod( s, ${COLS.toFixed(1)} ), floor( s / ${COLS.toFixed(1)} ) + k * ${ROWS.toFixed(1)} ) * ${VX.toFixed(1)} + q ) / vec2( ${(VX * COLS).toFixed(1)}, ${(VX * ROWS * CLD_KINDS).toFixed(1)} ), 0.0 );
}
vec4 vol( float k, vec3 p ) {
  p += 0.011 * sin( p.yzx * 43.0 + p.zxy * 19.0 );   // (its cells lie in rows: from close by one would see them)
  vec2 q = clamp( ( p.xz / 2.5 + 0.5 ) * ${VX.toFixed(1)}, 0.5, ${(VX - 0.5).toFixed(1)} ); float y = clamp( ( p.y + 0.10 ) / 1.25 * ${VY.toFixed(1)} - 0.5, 0.0, ${(VY - 1.001).toFixed(3)} ), y0 = floor( y );
  return mix( slice( k, q, y0 ), slice( k, q, y0 + 1.0 ), y - y0 );
}
`;

export {
  BLOCK_GLSL,
  CLD_AZ,
  CLD_BOX,
  CLD_DEEP,
  CLD_EL,
  CLD_KINDS,
  CLD_MID,
  CLD_VH,
  CLD_VW,
  CLOUD_BLOCK,
  CLOUD_COL,
  CLOUD_LIGHT,
  CLOUD_TEX,
  cldSeed,
};
