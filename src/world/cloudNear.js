// VAPOR STRIKE — src/world/cloudNear.js

import * as THREE from 'three';
import { G } from '../core/boot.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';
import { HAZE_U, SKY_GLSL } from './haze.js';
import { seaShore } from './ocean.js';
import { natCompile } from './landArt.js';
import { BLOCK_GLSL, CLD_BOX, CLD_KINDS, CLOUD_BLOCK, CLOUD_COL, CLOUD_LIGHT, CLOUD_TEX, cldSeed } from './cloudArt.js';

// ══════════════════════════════════════════════════════════════
// SECTION: NEAR CLOUDS — the ones you can fly into (NATURE only)
//
// A card with photographs on it (clouds.js) is right from afar and wrong from close by: it
// has to turn to face you, its views slide over each other, and there is nothing behind it to
// fly into. So a cloud that comes near is not a card any more. The lit block its photographs
// were taken of (cloudArt.js) stands in the sky, and every ray of the eye marches through it.
// Nothing turns and nothing slides: you pass its billows, its mist closes round you, and you
// come out on the far side.
//  • Same block, same small billows, same colouring as the photographs, so the change from
//    one to the other (CN_IN … CN_OUT from the eye) does not show.
//  • Close to the eye the mist is thinner than it truly is: a real cloud this dense would be
//    a white wall three units away. So shapes come up out of it, and go by.
//  • It is marched at half the screen's fineness into a picture of its own (sunlight,
//    skylight, distance, how much; and where in the cloud that is), and one sheet puts that on
//    the screen, with the same fine billows the cards have, laid on the cloud's own skin. The
//    sheet knows how far away the cloud is at every pixel, so jets are before it, in it or
//    behind it.
//  • Where a hillside stands in a cloud, the ray ends on it (the sea's height map, shore.js).
// clouds.js says which ones, far to near, and draws all the others.
// ══════════════════════════════════════════════════════════════
const CN_IN = 740, CN_MID = 800, CN_OUT = 880;    // nearer than IN only the real one, farther than OUT only the card
const CN_MAX = 32;
let cloudNear = null;                             // { P, M, draw(n) }: like the cards' own lists; { on, tex }: this frame's picture
if (NATURE) natQuiet(() => {
  const f = (v) => v.toFixed(4), f1 = (v) => v.toFixed(1), v3 = (a) => `vec3( ${a.map(f).join(', ')} )`;
  const P = new Float32Array(CN_MAX * 4), M = new Float32Array(CN_MAX * 4);
  // (bytes, where a device cannot draw into anything finer: then the places are too coarse, and the fine billows are left out)
  const half = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const rt = new THREE.WebGLMultipleRenderTargets(4, 4, 3, { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false,
    generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });

  // ── the march: the far sides of a box round every cloud, and what lies before them
  const box = new THREE.BoxGeometry(1, 1, 1), geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', box.attributes.position); geo.setIndex(box.index);
  const aP = new THREE.InstancedBufferAttribute(P, 4), aM = new THREE.InstancedBufferAttribute(M, 4);
  aP.setUsage(THREE.DynamicDrawUsage); aM.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aP', aP); geo.setAttribute('aM', aM);
  geo.instanceCount = 0;
  const U = { ...CLOUD_BLOCK, seaGround: seaShore.U.seaGround, seaGC: seaShore.U.seaGC, seaT: seaShore.U.seaT, uPix: { value: 0.002 } };
  const mat = new THREE.ShaderMaterial({ uniforms: U, glslVersion: THREE.GLSL3, side: THREE.BackSide, depthTest: false, depthWrite: false, transparent: true, premultipliedAlpha: true,
    vertexShader: `
attribute vec4 aP;                                // foot x, y, z; half width
attribute vec4 aM;                                // kind, height, how much of it shows, seed
${seaShore.PARS}
varying vec3 vR;                                  // from the eye to this point of the box
flat varying vec4 vP, vM;
flat varying vec3 vLo, vHi;
flat varying float vHill;                         // does land reach up to it?
const vec3 LO[ ${CLD_KINDS} ] = vec3[ ${CLD_KINDS} ]( ${CLD_BOX.map((b) => v3(b[0])).join(', ')} );
const vec3 HI[ ${CLD_KINDS} ] = vec3[ ${CLD_KINDS} ]( ${CLD_BOX.map((b) => v3(b[1])).join(', ')} );
void main() {
  int k = int( aM.x + 0.5 );
  vP = aP; vM = aM; vLo = LO[ k ]; vHi = HI[ k ];
  vec3 w = aP.xyz + mix( vLo, vHi, position + 0.5 ) * vec3( aP.w, aP.w * aM.y, aP.w );
  vR = w - cameraPosition;
  vHill = step( 0.12 * aP.y, textureLod( seaGround, seaUV( aP.xz ), 6.0 ).r ) * step( 0.5, seaIn( aP.xz ) );
  gl_Position = projectionMatrix * viewMatrix * vec4( w, 1.0 );
}`,
    fragmentShader: `
${seaShore.PARS}${BLOCK_GLSL}
uniform float uPix;                               // how wide one pixel of the picture is, one unit away
varying vec3 vR;
flat varying vec4 vP, vM;
flat varying vec3 vLo, vHi;
flat varying float vHill;
layout( location = 0 ) out vec4 oLight;           // sun, sky, distance / 1000, how much
layout( location = 1 ) out vec4 oPlace;           // where the ray went in, in the cloud's measure
layout( location = 2 ) out vec4 oWide;            // the cloud's half width / 1000
void main() {
  // everything in the cloud's own measure: half width 1. The ray: E + D * (units from the eye)
  float w = vP.w, seed = ${f1(cldSeed(0))} + vM.x * ${f1(cldSeed(1) - cldSeed(0))};
  vec3 dir = normalize( vR ), K = vec3( w, w * vM.y, w ), E = ( cameraPosition - vP.xyz ) / K, D = dir / K + 1e-8;
  vec3 a = ( vLo - E ) / D, b = ( vHi - E ) / D, lo = min( a, b ), hi = max( a, b );
  float t = max( max( lo.x, max( lo.y, lo.z ) ), 0.0 ), t1 = min( hi.x, min( hi.y, hi.z ) );
  float jit = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
  vec3 L = vec3( 0.62, 0.55, 0.5 ) * 1e-4; float sum = 1e-4, T = 1.0, tau = 0.0, idle = 9.0, was = t, S = 0.0;
  for ( int i = 0; i < 96; i ++ ) {
    if ( t >= t1 ) break;
    // short steps in cloud, and where some may be none longer than a thin crown (from close by all is soft, and longer ones do)
    float ds = min( w * 0.050, 4.0 + 0.055 * t ) * mix( 1.0, idle > 4.5 ? 0.5 : 0.3, smoothstep( idle > 4.5 ? 120.0 : 60.0, 260.0, t ) );
    // (in the mist round the eye every ray starts a little differently, or its steps show as rings;
    // farther out all of them start at the skin, and that is as smooth as the skin is)
    float z = t + ds * ( idle > 4.5 ? jit : mix( jit, 0.5, smoothstep( 60.0, 260.0, t ) ) );
    vec3 p = E + D * z;
    if ( vHill > 0.5 ) { vec3 q = cameraPosition + dir * z; if ( q.y < textureLod( seaGround, seaUV( q.xz ), 1.0 ).r ) break; }
    vec4 v = vol( vM.x, p );
    if ( v.x <= 0.004 ) {
      // (and strides through clear air: as far as the block says there is nothing)
      float far = v.w * w * 0.82; if ( far > ds ) { idle = 9.0; was = t = z + far; continue; }
      idle += 1.0; if ( idle > 4.5 ) was = z;
    }
    else if ( idle > 4.5 ) {
      // here a cloud begins: where exactly? Then on from there, slowly
      if ( z > was ) for ( int j = 0; j < 5; j ++ ) { float h = 0.5 * ( was + z ); if ( vol( vM.x, E + D * h ).x > 0.004 ) z = h; else was = h; }
      t = was; idle = 0.0; continue;                                             // (was: now where the skin is)
    }
    else {
      idle = 0.0;
      // the smallest billows, as far as the picture can hold them
      float px = z * uPix / w, n = 0.36, o1 = 1.0 - smoothstep( 0.30, 0.80, px * 27.0 ), o2 = 1.0 - smoothstep( 0.30, 0.80, px * 54.0 );
      if ( o1 > 0.0 ) { vec2 g = grain( p * 27.0 + seed ).xy - 0.36; n += 0.65 * o1 * g.x + 0.35 * o2 * g.y; }
      // (from close by its rim is no even fade: it is where these billows end)
      float d = clamp( v.x - 0.70 * n * ( 1.0 - v.x ), 0.0, 1.0 ), far = smoothstep( 0.0, 260.0, z ), rim = 1.0 - smoothstep( 160.0, 420.0, z );
      d = mix( d, smoothstep( 0.18, 0.62, v.x + 0.50 * ( 0.42 - n ) ), rim );
      // (light finds its way into every hollow: from close by a black one looks like a hole)
      vec2 l = mix( v.yz, max( v.yz, vec2( 0.16, 0.30 ) ), rim );
      if ( far < 1.0 ) {
        // the mist round the eye: thin before the lens, as thick as it is only 260 units on; in
        // wisps, or it would seem to stand still; and bright, for in there light comes from everywhere
        float wisp = grain( p * w * 0.030 + seed ).z;
        d *= mix( 2.0 * wisp, 1.0, far );
        l = mix( vec2( 0.96, 0.92 ) * ( 0.70 + 0.55 * wisp ), l, smoothstep( 20.0, 260.0, z ) * 0.85 + 0.15 );
      }
      float m = d * mix( min( w * 0.0005, 1.0 ), 1.0, far ) * ds / w, al = 1.0 - exp( -60.0 * m ), k = T * al;
      L += k * vec3( l, z * 0.001 ); S += k * was; sum += k; T *= 1.0 - al; tau += m;
      if ( tau > 0.0926 ) break;
    }
    t += ds;
  }
  if ( tau < 1e-5 ) discard;
  // how much of it there is: as crisp as the cards from outside (what is too thin to be seen is there
  // as well, as next to nothing: the sheet makes its ragged rim of that), and as soft as mist is round the eye
  L /= sum; float A = min( ( 1.0 - exp( -13.0 * tau ) ) / 0.7, 1.0 ), x = mix( 0.7 * A, 1.0, smoothstep( 0.75, 1.0, A ) );
  A = mix( A * ( 2.0 - A ), mix( 0.12 * min( x, 0.1 ), 1.0, smoothstep( 0.10, 0.70, x ) ), smoothstep( 0.040, 0.170, L.z ) ) * vM.z;
  oLight = vec4( L, 1.0 ) * A;
  // (light mixes where a thin rim lies over another cloud. Places must not: it is the one or the other)
  float own = 0.02 + 0.98 * smoothstep( 0.42, 0.58, A );
  oPlace = vec4( E + D * S / sum, 1.0 ) * own; oWide = vec4( w * 0.001, 0.0, 0.0, 1.0 ) * own;
}` });
  const sc = new THREE.Scene(), mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; sc.add(mesh);
  sc.matrixWorldAutoUpdate = false;

  // ── the sheet that puts it on the screen, no larger than it has to be
  const quad = new THREE.BufferGeometry();
  quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
  quad.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
  const S = { ...HAZE_U, ...CLOUD_LIGHT, uPuff: CLOUD_TEX.uPuff, uPix: { value: 0.001 }, uNear: { value: rt.texture[0] }, uPlace: { value: rt.texture[1] }, uWide: { value: rt.texture[2] }, uPx: { value: new THREE.Vector2(1, 1) }, uRect: { value: new THREE.Vector4(-1, -1, 1, 1) },
    uFogR: { value: new THREE.Vector2(500, 5000) } };
  const put = new THREE.ShaderMaterial({ uniforms: S, transparent: true, depthWrite: false,
    vertexShader: `
uniform vec4 uRect;
varying vec3 vRay;                                // the eye's ray, one unit deep
flat varying vec2 vPz;
void main() {
  vec2 q = mix( uRect.xy, uRect.zw, position.xy );
  vRay = transpose( mat3( viewMatrix ) ) * vec3( q.x / projectionMatrix[ 0 ][ 0 ], q.y / projectionMatrix[ 1 ][ 1 ], -1.0 );
  vPz = vec2( -projectionMatrix[ 2 ][ 2 ], projectionMatrix[ 3 ][ 2 ] );
  gl_Position = vec4( q, 0.0, 1.0 );
}`,
    fragmentShader: `
uniform sampler2D uNear, uPlace, uWide, uPuff;
uniform vec2 uPx, uFogR;
uniform float uPix;                               // how wide one pixel of the screen is, one unit away
varying vec3 vRay;
flat varying vec2 vPz;
${SKY_GLSL}${CLOUD_COL}
/* the fine billows at p, seen along the axis r × u: how far one tilts, how high it stands */
void lay( vec3 p, vec3 r, vec3 u, vec2 o, float lod, float wt, inout vec4 sum ) {
  if ( wt < 0.01 ) return;
  vec3 t = textureLod( uPuff, vec2( dot( p, r ), dot( p, u ) ) + o * 0.37, lod ).xyz - 0.5;
  sum += wt * vec4( t.x * r + t.y * u, t.z );
}
void main() {
  vec2 q = gl_FragCoord.xy * uPx, e = 0.5 / vec2( textureSize( uNear, 0 ) ), g = vec2( e.x, -e.y );
  vec4 s = 0.25 * ( texture2D( uNear, q + e ) + texture2D( uNear, q - e ) + texture2D( uNear, q + g ) + texture2D( uNear, q - g ) );
  if ( s.a < 0.002 ) discard;
  vec4 h0 = texture2D( uPlace, q + e ), h1 = texture2D( uPlace, q - e ), h2 = texture2D( uPlace, q + g ), h3 = texture2D( uPlace, q - g ), h = h0 + h1 + h2 + h3;
  vec4 k = texture2D( uWide, q );
  float l = length( vRay ), d = s.z / s.a * 1000.0, px = d * uPix * k.a / k.r * 0.001;     // (a pixel, in the cloud's measure)
  vec3 F = vRay / l, p = h.xyz / h.a * 2.3;
  // the fine billows: pinned to the cloud, and laid on as the cards have them, from the four
  // nearest of a ring of sides and heights. None in the mist round the eye, which is soft, and
  // none so large that one saw the pattern: from there on it is the cloud's own shape
  // (run: how fast the skin runs away from the eye here, 1 where it faces it; far more where one cloud ends before another)
  float run = ( distance( h0.xyz / h0.a, h1.xyz / h1.a ) + distance( h2.xyz / h2.a, h3.xyz / h3.a ) ) / ( 5.6 * px ), lod = max( log2( px * ${f1(2.3 * 512)} * max( 0.4 * run, 1.0 ) ), 0.0 ), skin = smoothstep( 40.0, 170.0, d );
  float near = ${half ? '' : '0.0 * '}skin * smoothstep( 0.0009, 0.0030, px ) * ( 1.0 - smoothstep( -0.9, 0.8, log2( px * 89.6 ) - 0.25 ) );
  vec4 fine = vec4( 0.0 );
  if ( near > 0.01 ) {
    float top = smoothstep( 0.80, 0.96, abs( F.y ) ), az = fract( atan( F.x, F.z ) / 6.28318530718 + 1.0 ) * 10.0, a0 = floor( az ), a = smoothstep( 0.08, 0.92, az - a0 );
    float el = asin( clamp( F.y, -1.0, 1.0 ) ) / 0.36, e0 = floor( el ), b = smoothstep( 0.08, 0.92, el - e0 );
    vec2 c = cos( vec2( a0, a0 + 1.0 ) * 0.628318530718 ), n = sin( vec2( a0, a0 + 1.0 ) * 0.628318530718 );
    vec2 ce = cos( vec2( e0, e0 + 1.0 ) * 0.36 ), se = sin( vec2( e0, e0 + 1.0 ) * 0.36 );
    vec3 r0 = vec3( -c.x, 0.0, n.x ), r1 = vec3( -c.y, 0.0, n.y );
    lay( p, r0, cross( r0, vec3( n.x * ce.x, se.x, c.x * ce.x ) ), vec2( a0, e0 ), lod, ( 1.0 - top ) * ( 1.0 - a ) * ( 1.0 - b ), fine );
    lay( p, r1, cross( r1, vec3( n.y * ce.x, se.x, c.y * ce.x ) ), vec2( mod( a0 + 1.0, 10.0 ), e0 ), lod, ( 1.0 - top ) * a * ( 1.0 - b ), fine );
    lay( p, r0, cross( r0, vec3( n.x * ce.y, se.y, c.x * ce.y ) ), vec2( a0, e0 + 1.0 ), lod, ( 1.0 - top ) * ( 1.0 - a ) * b, fine );
    lay( p, r1, cross( r1, vec3( n.y * ce.y, se.y, c.y * ce.y ) ), vec2( mod( a0 + 1.0, 10.0 ), e0 + 1.0 ), lod, ( 1.0 - top ) * a * b, fine );
    lay( p, vec3( 1.0, 0.0, 0.0 ), vec3( 0.0, 0.0, 1.0 ), vec2( 0.0 ), lod, top, fine );
    fine *= near;
  }
  // its rim: thin cloud goes first where no billow stands (back to what the crisp edge was made of, and there again)
  float x = s.a < 0.012 ? s.a / 0.12 : 0.40 - 0.60 * sin( asin( 1.0 - 2.0 * min( ( s.a - 0.012 ) / 0.988, 1.0 ) ) / 3.0 ), al = smoothstep( 0.10, 0.70, x + 1.3 * fine.w * ( 1.0 - x ) );
  // (where the skin runs away they would be drawn out into lines)
  fine *= 1.0 - smoothstep( 2.0, 5.0, run );
  vec3 col = cloudCol( s.xy / s.a, dot( F, hzSun ), 1.0 + 1.1 * dot( fine.xyz, hzSun ) + 0.30 * fine.w, fine.w );
  col = mix( col, skyAt( F ), 0.90 * smoothstep( uFogR.x, uFogR.y, d ) );
  gl_FragColor = vec4( col, al );
  gl_FragDepth = clamp( 0.5 + 0.5 * ( vPz.x + vPz.y * l / d ), 0.0, 1.0 );
}` });
  const sheet = new THREE.Mesh(quad, put);
  sheet.frustumCulled = false; sheet.visible = false;
  sheet.renderOrder = 1.05;                       // over the cards (they are all farther away), under the smoke
  scene.add(sheet);

  const _s = new THREE.Vector2(), _c = new THREE.Color(), _v = new THREE.Vector4();
  let cold = true;
  /** Draw the first n clouds of P and M, far to near, as this frame's camera sees them. */
  function draw(n) {
    // (the very first call draws one whatever comes: a program built in flight would stop the game)
    const real = n;
    if (cold && !n) { P.set([camera.position.x, camera.position.y, camera.position.z, 100]); M.set([0, 1, 0, 0]); n = 1; }
    cold = false;
    sheet.visible = cloudNear.on = real > 0;
    if (!n) return;
    geo.instanceCount = n;
    for (const a of [aP, aM]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    renderer.getDrawingBufferSize(_s); S.uPx.value.set(1 / _s.x, 1 / _s.y);
    const w = Math.max(4, Math.round(_s.x * 0.5)), h = Math.max(4, Math.round(_s.y * 0.5));
    if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
    U.uPix.value = 2 * Math.tan(camera.fov * Math.PI / 360) / h; S.uPix.value = U.uPix.value * h / _s.y;
    S.uFogR.value.set(scene.fog.near, scene.fog.far * 1.75);
    camera.updateMatrixWorld();
    // the part of the screen they cover
    const R = S.uRect.value.set(1, 1, -1, -1);
    for (let i = 0; i < n; i++) {
      const o = i * 4, k = P[o + 3], [lo, hi] = CLD_BOX[M[o]];
      for (let c = 0; c < 8; c++) {
        _v.set(P[o] + (c & 1 ? hi : lo)[0] * k, P[o + 1] + (c & 2 ? hi : lo)[1] * k * M[o + 1], P[o + 2] + (c & 4 ? hi : lo)[2] * k, 1)
          .applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
        if (_v.w < 1) { R.set(-1, -1, 1, 1); break; }
        R.x = Math.min(R.x, _v.x / _v.w); R.y = Math.min(R.y, _v.y / _v.w); R.z = Math.max(R.z, _v.x / _v.w); R.w = Math.max(R.w, _v.y / _v.w);
      }
    }
    R.x = Math.max(R.x - 0.01, -1); R.y = Math.max(R.y - 0.01, -1); R.z = Math.min(R.z + 0.01, 1); R.w = Math.min(R.w + 0.01, 1);
    if (R.x >= R.z || R.y >= R.w) { sheet.visible = cloudNear.on = false; if (real) return; }
    const keep = renderer.getRenderTarget(), al = renderer.getClearAlpha(); renderer.getClearColor(_c);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0);
    try { renderer.render(sc, camera); } finally { renderer.setClearColor(_c, al); renderer.setRenderTarget(keep); }
  }
  natCompile(rt, sc, camera);
  cloudNear = { P, M, draw, on: false, tex: rt.texture[0] };
  if (G.dev) window.__CLOUDNEAR = { P, M, U, S, mesh, sheet, rt, geo };
}, 0x434C4433);

export {
  CN_IN,
  CN_MAX,
  CN_MID,
  CN_OUT,
  cloudNear,
};
