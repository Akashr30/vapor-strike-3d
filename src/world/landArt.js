// VAPOR STRIKE — src/world/landArt.js

import * as THREE from 'three';
import { G } from '../core/boot.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { skyDome } from '../render/sky.js';
import { NATURE, natQuiet } from './nature.js';

// ══════════════════════════════════════════════════════════════
// SECTION: LAND ART — the surface textures of the nature layer, painted by the GPU
//
// No image files: four tiling sheets are computed by the graphics card once at boot (a few ms)
// and then used by the land material (land.js), most of them at two scales:
//   ROCK    (1024²) slabs that broke off along their joints, ribs, gullies and cracks
//   GROUND  bare patches, small stones and pebbles
//   CANOPY  a closed forest seen from above: domed crowns with dark gaps between them
//   GRASS   (1024²) a meadow from straight above: 15000 blades, drawn one by one
// Every texel is (relief x, relief y, light that reaches it 0..1, tone 0..1). The relief
// pair is the surface normal's tilt, so one sheet gives both the lighting and the colour.
//
// The first three are painted in two steps, a height map first, then the relief from it and
// how much of the sky each spot sees: the height of all three is one long function, and a
// shader that evaluated it five times over (here and at four neighbours) took a graphics
// driver over a second to compile.
//
// The noise hashes integers (uint arithmetic is exact on every GPU), so the sheets are
// the same on every machine, and every function wraps, so they tile without a seam.
//
// natBake() is also what trees, jets, clouds and the sea paint their textures with. Whatever it draws lives only
// on the GPU, so it is drawn again if the browser ever loses and restores the context.
// ══════════════════════════════════════════════════════════════
const TILE_GLSL = `
precision highp int;
const float TAU = 6.28318530718;
uint uh( uvec3 p ) { p *= uvec3( 374761393u, 668265263u, 2246822519u ); uint h = p.x + p.y + p.z;
  h = ( h ^ ( h >> 13 ) ) * 1274126177u; return h ^ ( h >> 16 ); }
ivec2 wrapI( ivec2 i, int per ) { return ivec2( ( ( i.x % per ) + per ) % per, ( ( i.y % per ) + per ) % per ); }
float h1( ivec2 i, int per, uint s ) { i = wrapI( i, per ); return float( uh( uvec3( uint( i.x ), uint( i.y ), s ) ) ) / 4294967296.0; }
vec2 h2( ivec2 i, int per, uint s ) { return vec2( h1( i, per, s ), h1( i, per, s + 101u ) ); }
float gdot( ivec2 i, int per, uint s, vec2 f ) { float a = TAU * h1( i, per, s ); return dot( vec2( cos( a ), sin( a ) ), f ); }
/* gradient noise, about -1..1, wrapping every 'per' cells */
float gn( vec2 p, int per, uint s ) {
  ivec2 i = ivec2( floor( p ) ); vec2 f = fract( p ), u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  return 1.45 * mix( mix( gdot( i, per, s, f ), gdot( i + ivec2( 1, 0 ), per, s, f - vec2( 1.0, 0.0 ) ), u.x ),
    mix( gdot( i + ivec2( 0, 1 ), per, s, f - vec2( 0.0, 1.0 ) ), gdot( i + ivec2( 1, 1 ), per, s, f - vec2( 1.0 ) ), u.x ), u.y );
}
float fbm( vec2 uv, int per, int oct, uint s ) {
  float a = 0.5, r = 0.0;
  for ( int k = 0; k < oct; k ++ ) { r += a * gn( uv * float( per ), per, s + uint( k ) * 17u ); per *= 2; a *= 0.5; }
  return r;
}
/* ridged: sharp crests, each octave rougher where the last one was high (ribs on ribs) */
float ridged( vec2 uv, int per, int oct, uint s ) {
  float a = 0.5, r = 0.0, w = 1.0;
  for ( int k = 0; k < oct; k ++ ) {
    float n = 1.0 - abs( gn( uv * float( per ), per, s + uint( k ) * 29u ) ); n *= n * w;
    w = clamp( n * 1.7, 0.0, 1.0 ); r += n * a; a *= 0.52; per *= 2;
  }
  return r;
}
/* cells: x = distance to the nearest point, y = to the second, zw = the vector to the nearest */
vec4 cells( vec2 uv, int per, uint s, out ivec2 id ) {
  vec2 p = uv * float( per ); ivec2 i = ivec2( floor( p ) ); vec2 f = fract( p );
  vec4 b = vec4( 9.0, 9.0, 0.0, 0.0 ); id = i;
  for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    ivec2 o = ivec2( x, y ); vec2 d = vec2( o ) + 0.08 + 0.84 * h2( i + o, per, s ) - f; float l = length( d );
    if ( l < b.x ) { b = vec4( l, b.x, d ); id = wrapI( i + o, per ); } else if ( l < b.y ) b.y = l;
  }
  return b;
}
/* the same with its own number of cells each way, so they can be long: slabs. x, y as above, zw = the way
   to its middle (in cells), id = which one */
vec4 slabs( vec2 uv, ivec2 per, uint s, out ivec2 id ) {
  vec2 p = uv * vec2( per ); ivec2 i = ivec2( floor( p ) ); vec2 f = fract( p );
  vec4 b = vec4( 9.0, 9.0, 0.0, 0.0 ); id = i;
  for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
    ivec2 o = ivec2( x, y ), j = i + o; j = ivec2( ( ( j.x % per.x ) + per.x ) % per.x, ( ( j.y % per.y ) + per.y ) % per.y );
    vec2 d = vec2( o ) + 0.05 + 0.90 * h2( j, 1048576, s ) - f; float l = max( abs( d.x + 0.35 * d.y ), abs( d.y - 0.25 * d.x ) );
    if ( l < b.x ) { b = vec4( l, b.x, d ); id = j; } else if ( l < b.y ) b.y = l;
  }
  return b;
}`;

const SHEET_S = [1024, 512, 512];         // stone needs the most: a cliff can fill the screen
// step 1, at twice the size: (height in two bytes, lit, tone)
const HEIGHT_FRAG = `
uniform int uKind; uniform float uPx;
${TILE_GLSL}
/* each returns the height; lit = how open the spot is to the sky, tone = its colour */
/* one set of broken faces: every slab is a plane of its own, tilted its own way, and where two meet there is
   a step. (No line is drawn round them: rock ruled into cells looks like dried mud) */
float faces( vec2 q, ivec2 per, uint s, float tilt, out float r ) {
  ivec2 id; vec4 c = slabs( q, per, s, id ); vec2 t = h2( id, 1048576, s + 7u ) - 0.5; r = h1( id, 1048576, s + 11u );
  return r + dot( c.zw, t ) * tilt;
}
float rockH( vec2 uv, out float lit, out float tone ) {
  vec2 q = uv + 0.060 * vec2( fbm( uv, 4, 5, 3u ), fbm( uv + 0.37, 4, 5, 9u ) );
  float r = ridged( q, 3, 6, 21u ), n = fbm( uv, 5, 6, 85u ), g = fbm( uv, 60, 4, 77u ), a, b, c, d;
  // three sizes of break, each set lying its own way (whole-number shears keep the sheet seamless)
  float f1 = faces( vec2( q.x + q.y, q.y ), ivec2( 3, 7 ), 41u, 1.5, a ), f2 = faces( vec2( q.x, q.y - q.x ), ivec2( 13, 6 ), 57u, 1.3, b );
  float f3 = faces( vec2( q.x + q.y, q.y - q.x ) , ivec2( 17, 29 ), 61u, 1.3, c ), f4 = faces( q + 0.01 * n, ivec2( 47, 71 ), 67u, 1.2, d );
  // some of it is whole and worn smooth, some shattered
  float worn = smoothstep( -0.16, 0.22, fbm( uv + 0.6, 3, 4, 91u ) );
  // a few long cracks, open here and closed there
  float k = ( 1.0 - smoothstep( 0.0, 0.030, abs( gn( q * 5.0, 5, 97u ) ) ) ) * smoothstep( -0.05, 0.25, gn( uv * 9.0 + 0.3, 9, 99u ) );
  lit = 1.0;
  tone = clamp( 0.5 + 0.16 * ( a - 0.5 ) + 0.18 * ( b - 0.5 ) + 0.16 * ( c - 0.5 ) + 0.60 * n + 0.34 * g, 0.0, 1.0 );
  return 0.56 * r + 0.16 * f1 + 0.080 * f2 * ( 1.0 - 0.5 * worn ) + 0.036 * f3 * ( 1.0 - 0.75 * worn ) + 0.013 * f4 * ( 1.0 - 0.8 * worn ) + 0.045 * g + 0.05 * n - 0.035 * k;
}
float groundH( vec2 uv, out float lit, out float tone ) {
  ivec2 id, id2;
  vec2 q = uv + 0.02 * vec2( fbm( uv, 9, 3, 5u ), fbm( uv + 0.41, 9, 3, 7u ) );
  vec4 c = cells( q, 30, 11u, id ), s = cells( q, 47, 13u, id2 );
  float tuft = 1.0 - smoothstep( 0.0, 0.85, c.x ), grow = smoothstep( -0.18, 0.26, fbm( uv, 6, 4, 15u ) );
  float peb = step( 0.93, h1( id2, 47, 19u ) ) * ( 1.0 - smoothstep( 0.14, 0.26, s.x ) );
  float n = fbm( uv, 20, 5, 23u ), wide = fbm( uv, 3, 4, 25u );
  lit = clamp( 0.52 + 0.40 * tuft * grow + 0.55 * n, 0.0, 1.0 );
  tone = clamp( 0.5 + 0.60 * wide + 0.42 * n + 0.26 * ( h1( id, 30, 27u ) - 0.5 ) * grow + 0.35 * peb, 0.0, 1.0 );
  return 0.045 * tuft * grow + 0.080 * n + 0.10 * wide + 0.022 * peb;
}
float canopyH( vec2 uv, out float lit, out float tone ) {
  ivec2 id, id2;
  vec2 q = uv + 0.012 * vec2( fbm( uv, 16, 3, 31u ), fbm( uv + 0.29, 16, 3, 33u ) );
  vec4 c = cells( q, 13, 35u, id ), c2 = cells( q, 37, 37u, id2 );
  float big = 0.66 + 0.5 * h1( id, 13, 39u ), dome = sqrt( max( 0.0, 1.0 - c.x * c.x * 2.1 / big ) );
  float lump = sqrt( max( 0.0, 1.0 - c2.x * c2.x * 1.8 ) ), leaf = fbm( uv, 60, 3, 43u );
  float h = dome * ( 0.62 + 0.38 * big ) * ( 0.86 + 0.14 * lump );
  lit = clamp( smoothstep( 0.02, 0.86, h ) * ( 0.62 + 0.38 * lump ) + 0.35 * leaf, 0.0, 1.0 );
  tone = clamp( 0.5 + 0.75 * ( h1( id, 13, 45u ) - 0.5 ) + 0.5 * leaf, 0.0, 1.0 );
  return 0.075 * h + 0.010 * leaf;
}
void main() {
  float lit, tone; vec2 uv = ( gl_FragCoord.xy - 0.5 ) / ( uPx * 2.0 );
  float h = uKind == 0 ? 0.21 * rockH( uv, lit, tone ) : uKind == 1 ? groundH( uv, lit, tone ) : canopyH( uv, lit, tone );
  h = floor( clamp( ( h + 0.30 ) * 1.5, 0.0, 1.0 ) * 65535.0 + 0.5 );
  gl_FragColor = vec4( floor( h / 256.0 ) / 255.0, mod( h, 256.0 ) / 255.0, lit, tone );
}`;
// step 2: the relief is the height's slope across one texel of the sheet. For stone the light comes from the
// height too: how much of the sky is left over between what stands round a spot, looked for in eight
// directions. That is the shade in a real wall's gaps and under its ledges
const RELIEF_FRAG = `
uniform highp sampler2D uH; uniform int uKind; uniform float uPx;
const ivec2 X = ivec2( 1, 0 ), Y = ivec2( 0, 1 );
float H( ivec2 p ) { vec2 t = floor( texelFetch( uH, p & ( int( uPx ) * 2 - 1 ), 0 ).xy * 255.0 + 0.5 ); return ( t.x * 256.0 + t.y ) / ${(65535 * 1.5).toFixed(1)}; }
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) * 2 + 1;
  vec2 d = vec2( H( p + X ) - H( p - X ), H( p + Y ) - H( p - Y ) ) * uPx;
  vec2 t = texelFetch( uH, p, 0 ).zw;
  if ( uKind == 0 ) {
    float h = H( p ), o = 0.0;
    for ( int k = 0; k < 8; k ++ ) {
      float a = float( k ) * 0.7854 + 0.3, m = 0.0, r = 3.0; vec2 e = vec2( cos( a ), sin( a ) );
      for ( int j = 0; j < 6; j ++ ) { m = max( m, ( H( p + ivec2( e * r ) ) - h ) / r ); r *= 2.05; }
      m *= uPx * 2.0; o += m / sqrt( 1.0 + m * m );
    }
    // (a crest is lighter than a face, but not a white line)
    t.x = 1.06 - 1.20 * o / 8.0; t.x = clamp( min( t.x, 0.60 + 0.42 * ( t.x - 0.60 ) ), 0.0, 1.0 );
  }
  gl_FragColor = vec4( normalize( vec3( -d, 1.0 ) ).xy * 0.5 + 0.5, t );
}`;

// GRASS, as it looks from above and close by: some 15000 blades in tufts, drawn one by one. They lean out
// of their tuft and over each other (the depth buffer sorts them), dark at the root and bright at the tip.
// The same four things as the other sheets: tilt (2), lit, tone. gl_InstanceID says which blade; each is
// drawn four times, shifted by a whole sheet, so that the sheet has no edge.
const GRS_S = 1024, GRS_N = 15000, GRS_SEG = 4;
const SOD_FRAG = `${TILE_GLSL}
void main() {
  vec2 uv = gl_FragCoord.xy / ${GRS_S.toFixed(1)}; float n = fbm( uv, 14, 5, 5u ), m = fbm( uv, 3, 3, 7u );
  gl_FragColor = vec4( 0.5 + 0.10 * fbm( uv + 0.3, 40, 3, 9u ), 0.5 + 0.10 * fbm( uv + 0.6, 40, 3, 9u ), clamp( 0.20 + 0.22 * n, 0.0, 1.0 ), clamp( 0.42 + 0.35 * n + 0.25 * m, 0.0, 1.0 ) );
}`;
const BLADE_VERT = `${TILE_GLSL}
varying vec4 vB;                          // across, along, lit, tone
varying vec2 vL;                          // which way it leans
float r( int i, uint s ) { return h1( ivec2( i, 3 ), 1048576, s ); }
void main() {
  int i = gl_InstanceID / 4, w = gl_InstanceID % 4, k = int( r( i, 1u ) * 300.0 );
  float a = TAU * r( i, 2u ), q = sqrt( r( i, 3u ) ), loose = step( 0.78, r( i, 4u ) );
  // a tuft: where it stands, how wide, how tall, how dry
  vec2 c = vec2( r( k, 21u ), r( k, 22u ) ), o = vec2( cos( a ), sin( a ) ) * q * mix( 0.020, 0.048, r( k, 23u ) );
  if ( loose > 0.5 ) { c = vec2( r( i, 5u ), r( i, 6u ) ); o = vec2( 0.0 ); }
  float up = mix( 0.55, 1.0, r( k, 24u ) ) * ( 1.0 - 0.45 * loose ), dry = r( k, 25u ), e = a + ( r( i, 7u ) - 0.5 ) * 2.4;
  float L = mix( 0.045, 0.105, r( i, 8u ) ) * up, t = position.y;
  vec2 d = vec2( cos( e ), sin( e ) ), s = vec2( -d.y, d.x );
  // (it rises first and falls over then, so from above its foot is short and its tip long)
  vec2 root = fract( c + o ), p = root + d * L * t * ( 0.35 + 0.65 * t ) + s * ( position.x * mix( 0.0016, 0.0031, r( i, 9u ) ) * ( 1.0 - t * t * 0.96 ) + 0.010 * ( r( i, 10u ) - 0.5 ) * t * t );
  p += vec2( float( w & 1 ) * ( root.x > 0.5 ? -1.0 : 1.0 ), float( w >> 1 ) * ( root.y > 0.5 ? -1.0 : 1.0 ) );
  float h = up * t * ( 1.35 - 0.55 * t ) * mix( 0.75, 1.0, r( i, 11u ) );
  vB = vec4( position.x, t, mix( 0.16, 0.62 + 0.38 * r( i, 12u ), smoothstep( 0.05, 0.85, h ) ), clamp( 0.18 + 0.55 * dry + 0.34 * ( r( i, 13u ) - 0.5 ) + 0.16 * t, 0.0, 1.0 ) );
  vL = d;
  gl_Position = vec4( p * 2.0 - 1.0, 0.9 - 1.7 * h, 1.0 );
}`;
const BLADE_FRAG = `
varying vec4 vB; varying vec2 vL;
void main() {
  vec2 n = vL * ( 0.10 + 0.42 * vB.y ) + vec2( -vL.y, vL.x ) * vB.x * 0.42;
  gl_FragColor = vec4( n * 0.5 + 0.5, vB.z * ( 1.0 - 0.18 * smoothstep( 0.35, 0.0, abs( vB.x ) ) ), vB.w );
}`;

// ── painting at boot. On a first visit the driver has every program to build, seconds of work, but it does that on
//    the side: only who asks for one before it is ready has to wait. So while the game starts, each program is
//    handed over the moment it is known (natCompile, natSoon), and nothing is painted: every bake stands in line,
//    in order, until all modules are there (natBoot, called by natureWarm.js).
const _baked = [];                        // every bake, for a restored context
const _bakeC = new THREE.Color();
let _line = [];                           // who waits for the end of the boot; null from then on
/** Something that needs what others baked: at boot it stands in line behind them, later it is done at once. */
function natLater(run) { if (!_line) run(); else if (!_line.includes(run)) _line.push(run); }
function natBoot() { const l = _line; _line = null; for (const run of l) run(); }
/**
 * Draw `draw()` into render target rt (at the end of the boot, or now if that is over), and again after
 * a lost context; returns the function that draws it once more, for things that change. The mip chain
 * is built at the end. Construction belongs inside natQuiet(), like any other THREE object's.
 * `draw` runs LATER: what it needs it has to set itself, and nothing else may be read off rt before.
 */
function natBake(rt, draw) {
  const run = () => {
    const keep = renderer.getRenderTarget(), a = renderer.getClearAlpha(), c = renderer.getClearColor(_bakeC);
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    try { draw(); } finally { renderer.setClearColor(c, a); renderer.setRenderTarget(keep); }
  };
  _baked.push(run); natLater(run);
  return () => natLater(run);
}
/** Hand every program of these materials (or of a scene) to the driver at once, for drawing into rt. */
function natCompile(rt, what, cam) {
  const keep = renderer.getRenderTarget(), sc = Array.isArray(what) ? new THREE.Scene().add(...what.map((m) => new THREE.Mesh(_dot, m))) : what;
  renderer.setRenderTarget(rt); renderer.compile(sc, cam || _eye); renderer.setRenderTarget(keep);
}
const _dot = NATURE ? natQuiet(() => new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)), 0x444F54) : null;
const _eye = NATURE ? natQuiet(() => new THREE.Camera(), 0x455945) : null;
const _lamp = NATURE ? natQuiet(() => new THREE.PointLight(0, 0), 0x4C414D50) : null;
/**
 * The same for things of the game's own picture, the moment they are made. The number of lights is part of
 * a program, and the light of the blasts comes last of all (effects.js), so till then a stand-in counts
 * for it. What is never drawn gets no program: the classic ship, clouds and jets are still in the scene,
 * and compile() would build theirs too.
 */
function natSoon(...things) {
  const off = [], lamp = !scene.children.some((o) => o.isPointLight);
  if (lamp) scene.add(_lamp);
  for (const t of things) {
    t.traverse((o) => { const m = o.material; if (m && !(Array.isArray(m) ? m : [m]).some((x) => x.visible)) { off.push([o, m]); o.material = null; } });
    renderer.compile(t, camera, scene);
  }
  for (const [o, m] of off) o.material = m;
  if (lamp) scene.remove(_lamp);
}
if (NATURE) natSoon(skyDome);

/** Uniform slots shared by every material that samples the sheets. */
const LAND_TEX = { uRock: { value: null }, uGnd: { value: null }, uCan: { value: null }, uGrs: { value: null } };
if (NATURE && G.dev) window.__LANDART = LAND_TEX;
if (NATURE) {
  natQuiet(() => {
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), sc = new THREE.Scene();
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const matOf = (uniforms, fragmentShader) => new THREE.ShaderMaterial({ uniforms, fragmentShader, depthTest: false, depthWrite: false,
      vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }' });
    const uKind = { value: 0 }, uPx = { value: 0 }, uH = { value: null };
    const high = matOf({ uKind, uPx }, HEIGHT_FRAG), relief = matOf({ uH, uKind, uPx }, RELIEF_FRAG);
    const m = new THREE.Mesh(tri, high);
    m.frustumCulled = false; sc.add(m);
    ['uRock', 'uGnd', 'uCan'].forEach((k, i) => {
      const px = SHEET_S[i], tmp = new THREE.WebGLRenderTarget(px * 2, px * 2, { depthBuffer: false, generateMipmaps: false,
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      const rt = new THREE.WebGLRenderTarget(px, px, { depthBuffer: false, generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
      if (!i) natCompile(rt, [high, relief]);
      natBake(rt, () => {
        uKind.value = i; uPx.value = px; uH.value = tmp.texture;
        m.material = high; renderer.setRenderTarget(tmp); renderer.render(sc, cam);
        m.material = relief; renderer.setRenderTarget(rt); renderer.render(sc, cam);
        tmp.dispose();                           // (made again if the context is ever restored)
      });
      LAND_TEX[k].value = rt.texture;
    });
    // the grass
    const strip = new THREE.InstancedBufferGeometry(), at = [], ix = [];
    for (let k = 0; k <= GRS_SEG; k++) { at.push(-1, k / GRS_SEG, 0, 1, k / GRS_SEG, 0); if (k) ix.push(2 * k - 2, 2 * k - 1, 2 * k, 2 * k - 1, 2 * k + 1, 2 * k); }
    strip.setAttribute('position', new THREE.BufferAttribute(new Float32Array(at), 3)); strip.setIndex(ix); strip.instanceCount = GRS_N * 4;
    const sod = matOf({}, SOD_FRAG), blade = new THREE.ShaderMaterial({ vertexShader: BLADE_VERT, fragmentShader: BLADE_FRAG, side: THREE.DoubleSide });
    const blades = new THREE.Mesh(strip, blade), lawn = new THREE.Scene(), under = new THREE.Mesh(tri, sod);
    blades.frustumCulled = under.frustumCulled = false; under.renderOrder = -1; lawn.add(under, blades);
    const rt = new THREE.WebGLRenderTarget(GRS_S, GRS_S, { samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
    natCompile(rt, lawn, cam); natBake(rt, () => renderer.render(lawn, cam));
    LAND_TEX.uGrs.value = rt.texture;
  }, 0x4C414E44);
  // (three has put its own state back by the time this runs: its listener came first)
  renderer.domElement.addEventListener('webglcontextrestored', () => natQuiet(() => { for (const f of _baked) f(); }, 0x4C414E45));
}

export {
  LAND_TEX,
  TILE_GLSL,
  natBake,
  natBoot,
  natCompile,
  natLater,
  natSoon,
};
