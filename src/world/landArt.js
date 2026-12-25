// VAPOR STRIKE — src/world/landArt.js

import * as THREE from 'three';
import { renderer } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';

// ══════════════════════════════════════════════════════════════
// SECTION: LAND ART — the surface textures of the nature layer, painted by the GPU
//
// No image files: three tiling sheets are computed by a shader once at boot (a few ms)
// and then used by the land material (land.js) at two scales each:
//   ROCK    ribs, gullies, tilted fracture blocks and cracks
//   GROUND  grass tufts, bare patches and pebbles
//   CANOPY  a closed forest seen from above: domed crowns with dark gaps between them
// Every texel is (relief x, relief y, light that reaches it 0..1, tone 0..1). The relief
// pair is the surface normal's tilt, so one sheet gives both the lighting and the colour.
//
// Each is painted in two steps, a height map first and the relief from it: the height of
// all three is one long function, and a shader that evaluated it five times over (here and
// at four neighbours) took a graphics driver over a second to compile.
//
// The noise hashes integers (uint arithmetic is exact on every GPU), so the sheets are
// the same on every machine, and every function wraps, so they tile without a seam.
//
// natBake() is also what trees.js paints its far trees with. Whatever it draws lives only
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
}`;

const SHEET_S = 512;
// step 1, at twice the size: (height in two bytes, lit, tone)
const HEIGHT_FRAG = `
uniform int uKind;
${TILE_GLSL}
/* each returns the height; lit = how open the spot is to the sky, tone = its colour */
float rockH( vec2 uv, out float lit, out float tone ) {
  vec2 q = uv + 0.075 * vec2( fbm( uv, 4, 4, 3u ), fbm( uv + 0.37, 4, 4, 9u ) );
  float r = ridged( q, 3, 7, 21u );
  ivec2 id, id2;
  vec4 c = cells( q, 6, 41u, id ), d = cells( q + 0.013 * vec2( r ), 15, 57u, id2 );
  vec2 t = h2( id, 6, 63u ) - 0.5, t2 = h2( id2, 15, 71u ) - 0.5;
  float b = h1( id, 6, 67u ) + dot( c.zw, t ) * 1.5, b2 = h1( id2, 15, 73u ) + dot( d.zw, t2 ) * 1.5;
  float k = smoothstep( 0.0, 0.11, c.y - c.x ), k2 = smoothstep( 0.0, 0.13, d.y - d.x );
  float g = fbm( uv, 26, 4, 77u );
  lit = clamp( 0.30 + 0.75 * r, 0.0, 1.0 ) * mix( 0.55, 1.0, k ) * mix( 0.74, 1.0, k2 );
  tone = clamp( 0.5 + 0.42 * ( h1( id, 6, 79u ) - 0.5 ) + 0.26 * ( h1( id2, 15, 83u ) - 0.5 ) + 0.55 * fbm( uv, 5, 5, 85u ) + 0.30 * g, 0.0, 1.0 );
  return 0.60 * r + 0.15 * b + 0.055 * b2 + 0.05 * g - 0.05 * ( 1.0 - k ) - 0.022 * ( 1.0 - k2 );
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
  float lit, tone; vec2 uv = ( gl_FragCoord.xy - 0.5 ) / ${(SHEET_S * 2).toFixed(1)};
  float h = uKind == 0 ? 0.21 * rockH( uv, lit, tone ) : uKind == 1 ? groundH( uv, lit, tone ) : canopyH( uv, lit, tone );
  h = floor( clamp( ( h + 0.30 ) * 1.5, 0.0, 1.0 ) * 65535.0 + 0.5 );
  gl_FragColor = vec4( floor( h / 256.0 ) / 255.0, mod( h, 256.0 ) / 255.0, lit, tone );
}`;
// step 2: the relief is the height's slope across one texel of the sheet
const RELIEF_FRAG = `
uniform highp sampler2D uH;
const ivec2 X = ivec2( 1, 0 ), Y = ivec2( 0, 1 );
float H( ivec2 p ) { vec2 t = floor( texelFetch( uH, p & ${SHEET_S * 2 - 1}, 0 ).xy * 255.0 + 0.5 ); return ( t.x * 256.0 + t.y ) / ${(65535 * 1.5).toFixed(1)}; }
void main() {
  ivec2 p = ivec2( gl_FragCoord.xy ) * 2 + 1;
  vec2 d = vec2( H( p + X ) - H( p - X ), H( p + Y ) - H( p - Y ) ) * ${SHEET_S.toFixed(1)};
  gl_FragColor = vec4( normalize( vec3( -d, 1.0 ) ).xy * 0.5 + 0.5, texelFetch( uH, p, 0 ).zw );
}`;

const _baked = [];                        // every bake, for a restored context
const _bakeC = new THREE.Color();
/**
 * Draw `draw()` into render target rt now, and again after a lost context; returns the
 * function that draws it once more, for things that change. The mip chain is built at the
 * end. Construction belongs inside natQuiet(), like any other THREE object's.
 */
function natBake(rt, draw) {
  const run = () => {
    const keep = renderer.getRenderTarget(), a = renderer.getClearAlpha(), c = renderer.getClearColor(_bakeC);
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    try { draw(); } finally { renderer.setClearColor(c, a); renderer.setRenderTarget(keep); }
  };
  _baked.push(run); run();
  return run;
}
/** Hand every program of a scene to the driver at once, for drawing into rt: it builds them side by side.
 *  (First used one after the other, they take up to three times as long, and that is loading time.) */
function natCompile(rt, sc, cam) {
  const keep = renderer.getRenderTarget();
  renderer.setRenderTarget(rt); renderer.compile(sc, cam); renderer.setRenderTarget(keep);
}

/** Uniform slots shared by every material that samples the sheets. */
const LAND_TEX = { uRock: { value: null }, uGnd: { value: null }, uCan: { value: null } };
if (NATURE) {
  natQuiet(() => {
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), sc = new THREE.Scene();
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const matOf = (uniforms, fragmentShader) => new THREE.ShaderMaterial({ uniforms, fragmentShader, depthTest: false, depthWrite: false,
      vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }' });
    const tmp = new THREE.WebGLRenderTarget(SHEET_S * 2, SHEET_S * 2, { depthBuffer: false, generateMipmaps: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const high = matOf({ uKind: { value: 0 } }, HEIGHT_FRAG), relief = matOf({ uH: { value: tmp.texture } }, RELIEF_FRAG);
    const m = new THREE.Mesh(tri, high);
    m.frustumCulled = false; sc.add(m);
    ['uRock', 'uGnd', 'uCan'].forEach((k, i) => {
      const rt = new THREE.WebGLRenderTarget(SHEET_S, SHEET_S, { depthBuffer: false, generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
      natBake(rt, () => {
        high.uniforms.uKind.value = i;
        m.material = high; renderer.setRenderTarget(tmp); renderer.render(sc, cam);
        m.material = relief; renderer.setRenderTarget(rt); renderer.render(sc, cam);
        if (i === 2) tmp.dispose();              // (made again if the context is ever restored)
      });
      LAND_TEX[k].value = rt.texture;
    });
  }, 0x4C414E44);
  // (three has put its own state back by the time this runs: its listener came first)
  renderer.domElement.addEventListener('webglcontextrestored', () => natQuiet(() => { for (const f of _baked) f(); }, 0x4C414E45));
}

export {
  LAND_TEX,
  TILE_GLSL,
  natBake,
  natCompile,
};
