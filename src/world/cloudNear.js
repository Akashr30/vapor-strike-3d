// VAPOR STRIKE — src/world/cloudNear.js

import * as THREE from 'three';
import { G } from '../core/boot.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';
import { HAZE_U, SKY_GLSL } from './haze.js';
import { seaShore } from './ocean.js';
import { natCompile, natSoon } from './landArt.js';
import { BLOCK_GLSL, CLD_BOX, CLD_KINDS, CLOUD_BLOCK, CLOUD_COL, CLOUD_LIGHT, cldSeed } from './cloudArt.js';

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
//    skylight, distance, how much), and one sheet puts that on the screen. The sheet knows how
//    far away the cloud is at every pixel, so what is small is before it or behind it.
//  • A hull in a cloud (a bandit, the bomber) needs more: only the mist before it may cover it,
//    or half a bomber is cut off along a torn line. So where one flies, the rays are marched a
//    second time and end on its skin, and a second sheet lays that on the hull's own pixels
//    (they carry a mark in the stencil: HULL, haze.js), while the first sheet leaves them out.
//  • Where a hillside stands in a cloud, the ray ends on it (the sea's height map, shore.js).
// clouds.js says which ones, far to near, and draws all the others.
// ══════════════════════════════════════════════════════════════
// The change-over: nearer than IN only the real one, farther than OUT only the card. (Any nearer, and the few
// dots of a photograph showed on the big ones. One distance for all of them: the cards are painted first.)
const CN_IN = 1180, CN_MID = 1280, CN_OUT = 1400;
const CN_MAX = 32;
const CN_HULLS = 28;                              // so many meshes of them at a time
let cloudNear = null;                             // { P, M, draw(n) }: like the cards' own lists; { on, tex }: this frame's picture
if (NATURE) natQuiet(() => {
  const f = (v) => v.toFixed(4), f1 = (v) => v.toFixed(1), v3 = (a) => `vec3( ${a.map(f).join(', ')} )`;
  const P = new Float32Array(CN_MAX * 4), M = new Float32Array(CN_MAX * 4);
  const half = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const picture = () => new THREE.WebGLRenderTarget(4, 4, { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false,
    generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const rt = picture(), rtH = picture();          // the clouds; and the mist before the hulls
  // how far away the hulls are, as coarse as the march
  const deep = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType), rtD = new THREE.WebGLRenderTarget(4, 4, { format: THREE.RedFormat, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: deep });

  // ── the march: the far sides of a box round every cloud, and what lies before them
  const box = new THREE.BoxGeometry(1, 1, 1), geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', box.attributes.position); geo.setIndex(box.index);
  const aP = new THREE.InstancedBufferAttribute(P, 4), aM = new THREE.InstancedBufferAttribute(M, 4);
  aP.setUsage(THREE.DynamicDrawUsage); aM.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aP', aP); geo.setAttribute('aM', aM);
  geo.instanceCount = 0;
  const U = { ...CLOUD_BLOCK, seaGround: seaShore.U.seaGround, seaGC: seaShore.U.seaGC, seaT: seaShore.U.seaT, uPix: { value: 0.002 }, uHull: { value: 0 }, uDeep: { value: deep } };
  const mat = new THREE.ShaderMaterial({ uniforms: U, glslVersion: THREE.GLSL3, side: THREE.BackSide, depthTest: false, depthWrite: false, transparent: true, premultipliedAlpha: true,
    vertexShader: `
attribute vec4 aP;                                // foot x, y, z; half width
attribute vec4 aM;                                // kind, height, how much of it shows, seed
${seaShore.PARS}
varying vec3 vR;                                  // from the eye to this point of the box
flat varying vec4 vP, vM;
flat varying vec3 vLo, vHi;
flat varying float vHill;                         // does land reach up to it?
flat varying vec2 vPz;
const vec3 LO[ ${CLD_KINDS} ] = vec3[ ${CLD_KINDS} ]( ${CLD_BOX.map((b) => v3(b[0])).join(', ')} );
const vec3 HI[ ${CLD_KINDS} ] = vec3[ ${CLD_KINDS} ]( ${CLD_BOX.map((b) => v3(b[1])).join(', ')} );
void main() {
  int k = int( aM.x + 0.5 );
  vP = aP; vM = aM; vLo = LO[ k ]; vHi = HI[ k ];
  vec3 w = aP.xyz + mix( vLo, vHi, position + 0.5 ) * vec3( aP.w, aP.w * aM.y, aP.w );
  vR = w - cameraPosition;
  vHill = step( 0.12 * aP.y, textureLod( seaGround, seaUV( aP.xz ), 6.0 ).r ) * step( 0.5, seaIn( aP.xz ) );
  vPz = vec2( projectionMatrix[ 2 ][ 2 ], projectionMatrix[ 3 ][ 2 ] );
  gl_Position = projectionMatrix * viewMatrix * vec4( w, 1.0 );
}`,
    fragmentShader: `
${seaShore.PARS}${BLOCK_GLSL}
uniform float uPix;                               // how wide one pixel of the picture is, one unit away
uniform float uHull;                              // 1: only up to the hulls, and only where one is
uniform highp sampler2D uDeep;
flat varying vec2 vPz;
varying vec3 vR;
flat varying vec4 vP, vM;
flat varying vec3 vLo, vHi;
flat varying float vHill;
layout( location = 0 ) out vec4 oLight;           // sun, sky, distance / 2000, how much
void main() {
  // everything in the cloud's own measure: half width 1. The ray: E + D * (units from the eye)
  float w = vP.w, seed = ${f1(cldSeed(0))} + vM.x * ${f1(cldSeed(1) - cldSeed(0))};
  vec3 dir = normalize( vR ), K = vec3( w, w * vM.y, w ), E = ( cameraPosition - vP.xyz ) / K, D = dir / K + 1e-8;
  vec3 a = ( vLo - E ) / D, b = ( vHi - E ) / D, lo = min( a, b ), hi = max( a, b );
  float t = max( max( lo.x, max( lo.y, lo.z ) ), 0.0 ), t1 = min( hi.x, min( hi.y, hi.z ) );
  if ( uHull > 0.5 ) {
    // (the nearest of nine: the hull grown by one dot, so each of its own pixels finds a ray that ended on it)
    ivec2 c = ivec2( gl_FragCoord.xy ), top = textureSize( uDeep, 0 ) - 1; float h = 1.0;
    for ( int j = -1; j < 2; j ++ ) for ( int i = -1; i < 2; i ++ ) h = min( h, texelFetch( uDeep, clamp( c + ivec2( i, j ), ivec2( 0 ), top ), 0 ).r );
    if ( h >= 1.0 ) discard;
    t1 = min( t1, vPz.y / ( 2.0 * h - 1.0 + vPz.x ) / dot( dir, -vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] ) ) );
    if ( t >= t1 ) discard;
  }
  // (four neighbours start a quarter of a step apart: the sheet below takes them together, so it sees
  // four times as many steps, and nothing of this pattern is left)
  ivec2 at = ivec2( gl_FragCoord.xy ) & 1; float jit = 0.125 + 0.25 * float( at.x == at.y ? at.x : 3 - at.y );
  vec3 L = vec3( 0.62, 0.55, 0.5 ) * 1e-4; float sum = 1e-4, T = 1.0, tau = 0.0, idle = 9.0, was = t;
  for ( int i = 0; i < 96; i ++ ) {
    if ( t >= t1 ) break;
    // short steps in cloud, and where some may be none longer than a thin crown (from close by all is soft, and longer ones do)
    // (nor much shorter than a dot of the picture is wide)
    float ds = max( min( w * 0.050, 4.0 + 0.055 * t ) * mix( 1.0, idle > 4.5 ? 0.5 : 0.3, smoothstep( idle > 4.5 ? 120.0 : 60.0, 260.0, t ) ), 0.7 * uPix * t );
    ds = min( ds, max( t1 - t, 0.25 ) );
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
      // its fine shape, down to what the picture can hold
      float far = smoothstep( 0.0, 170.0, z ), px = z * uPix / w;
      vec3 k3 = carve( v.x, p, seed, 1.0 - smoothstep( 0.006, 0.016, px ) );
      float d = k3.x;
      vec2 l = vec2( v.y * ( 1.0 + 0.13 * k3.y ), v.z * ( 1.12 - 0.36 * k3.z ) );
      if ( far < 1.0 ) {
        // the mist round the eye: thin before the lens, as thick as it is only 170 units on; in
        // wisps, or it would seem to stand still; and bright, for in there light comes from everywhere
        float wisp = grain( p * w * 0.030 + seed ).z;
        d *= mix( 2.0 * wisp, 1.0, far );
        l = mix( vec2( 0.96, 0.92 ) * ( 0.70 + 0.55 * wisp ), l, smoothstep( 10.0, 170.0, z ) * 0.85 + 0.15 );
      }
      float m = d * mix( min( w * 0.0005, 1.0 ), 1.0, far ) * ds / w, al = 1.0 - exp( -60.0 * m ), k = T * al;
      L += k * vec3( l, z * 0.0005 ); sum += k; T *= 1.0 - al; tau += m;
      if ( tau > 0.155 ) break;
    }
    t += ds;
  }
  if ( tau < 1e-5 ) discard;
  L /= sum; float A = cloudShows( tau ) * vM.z;
  oLight = vec4( L, 1.0 ) * A;
}` });
  const sc = new THREE.Scene(), mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; sc.add(mesh);
  sc.matrixWorldAutoUpdate = false;

  // ── the sheet that puts it on the screen, no larger than it has to be
  const quad = new THREE.BufferGeometry();
  quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
  quad.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
  const S = { ...HAZE_U, ...CLOUD_LIGHT, uNear: { value: rt.texture }, uPx: { value: new THREE.Vector2(1, 1) }, uRect: { value: new THREE.Vector4(-1, -1, 1, 1) },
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
uniform sampler2D uNear;
uniform vec2 uPx, uFogR;
varying vec3 vRay;
flat varying vec2 vPz;
${SKY_GLSL}${CLOUD_COL}
void main() {
  // (four samples between the picture's dots: together they undo the quarter steps the march starts with)
  vec2 q = gl_FragCoord.xy * uPx, e = 0.5 / vec2( textureSize( uNear, 0 ) ), g = vec2( e.x, -e.y );
  vec4 s = 0.25 * ( texture2D( uNear, q + e ) + texture2D( uNear, q - e ) + texture2D( uNear, q + g ) + texture2D( uNear, q - g ) );
  if ( s.a < 0.002 ) discard;
  float l = length( vRay ), d = s.z / s.a * 2000.0;
  vec3 F = vRay / l, col = hazed( cloudCol( s.xy / s.a, dot( F, hzSun ), 1.0, 0.0 ), F, 0.94 * hazeOf( d, uFogR ) );
  gl_FragColor = vec4( col, cloudEdge( s.a ) );
  gl_FragDepth = clamp( 0.5 + 0.5 * ( vPz.x + vPz.y * l / d ), 0.0, 1.0 );
}` });
  // the first sheet leaves out what carries a hull's mark (when there are any), the second covers only that
  put.stencilRef = 1; put.stencilFunc = THREE.NotEqualStencilFunc;
  const SH = { ...S, uNear: { value: rtH.texture }, uRect: { value: new THREE.Vector4(-1, -1, 1, 1) } }, putH = new THREE.ShaderMaterial({ uniforms: SH, transparent: true, depthWrite: false,
    vertexShader: put.vertexShader, fragmentShader: put.fragmentShader, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc });
  const sheet = new THREE.Mesh(quad, put), sheetH = new THREE.Mesh(quad, putH);
  for (const o of [sheet, sheetH]) {
    o.frustumCulled = false; o.visible = false;
    o.renderOrder = 1.05;                         // over the cards (they are all farther away), under the smoke
    scene.add(o);
  }

  // ── the hulls: stand-ins that share the real meshes' shapes
  const hs = new THREE.Scene(), twins = [], hullMat = new THREE.ShaderMaterial({ colorWrite: false, vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }', fragmentShader: 'void main() { gl_FragColor = vec4( 0.0 ); }' });
  hs.matrixWorldAutoUpdate = false;
  for (let i = 0; i < CN_HULLS; i++) { const m = new THREE.Mesh(box, hullMat); m.frustumCulled = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false; m.visible = false; twins.push(m); hs.add(m); }
  const _p = new THREE.Vector3();
  let nh = 0;
  /** One mesh of a hull, if it can be seen and is near enough to be in one of these clouds. Grows R, the part of the screen they cover. */
  function hull(m, R) {
    if (nh >= CN_HULLS || !m || !m.visible || !m.material.stencilWrite) return;
    const g = m.geometry; if (!g.boundingSphere) g.computeBoundingSphere();
    const r = g.boundingSphere.radius, z = -_p.copy(g.boundingSphere.center).applyMatrix4(m.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z, E = camera.projectionMatrix.elements;
    if (z < -r || z > CN_OUT) return;
    let x0 = -1, y0 = -1, x1 = 1, y1 = 1;
    if (z > r * 1.5) { const kx = E[0] / (z - r), ky = E[5] / (z - r), x = _p.x * E[0] / z, y = _p.y * E[5] / z; x0 = x - r * kx; x1 = x + r * kx; y0 = y - r * ky; y1 = y + r * ky; if (x0 > 1 || y0 > 1 || x1 < -1 || y1 < -1) return; }
    R.x = Math.min(R.x, x0); R.y = Math.min(R.y, y0); R.z = Math.max(R.z, x1); R.w = Math.max(R.w, y1);
    const t = twins[nh++]; t.geometry = g; t.matrixWorld.copy(m.matrixWorld); t.visible = true;
  }
  /** All that fly: bandits and rivals, the bomber. (Not the pilot's own jet: the mist before the lens is thinner than that.) */
  function hulls(R) {
    for (let i = 0; i < nh; i++) twins[i].visible = false;
    nh = 0; R.set(1, 1, -1, -1);
    for (const T of G.targets) if (T.alive && T.model && T.root && T.root.visible) hull(T.model.children[0].children[0], R);
    if (G.boss && G.boss.rig) for (const m of G.boss.rig.parts) hull(m, R);
    return nh;
  }

  const _s = new THREE.Vector2(), _c = new THREE.Color(), _v = new THREE.Vector4();
  let cold = true;
  /** Draw the first n clouds of P and M, far to near, as this frame's camera sees them. */
  function draw(n) {
    // (the very first call draws one whatever comes: a program built in flight would stop the game)
    const real = n, first = cold;
    if (cold && !n) { P.set([camera.position.x, camera.position.y, camera.position.z, 100]); M.set([0, 1, 0, 0]); n = 1; }
    cold = false;
    sheet.visible = cloudNear.on = real > 0; sheetH.visible = put.stencilWrite = false;
    if (!n) return;
    geo.instanceCount = n;
    for (const a of [aP, aM]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    renderer.getDrawingBufferSize(_s); S.uPx.value.set(1 / _s.x, 1 / _s.y);
    const w = Math.max(4, Math.round(_s.x * 0.5)), h = Math.max(4, Math.round(_s.y * 0.5));
    // (three makes a depth picture as large as its `image` says when it is first asked for, not as large as its target;
    // and as long as nothing was drawn into the target, it does not throw the old one away by itself either)
    if (rt.width !== w || rt.height !== h) { deep.dispose(); deep.image.width = w; deep.image.height = h; for (const o of [rt, rtH, rtD]) o.setSize(w, h); }
    U.uPix.value = 2 * Math.tan(camera.fov * Math.PI / 360) / h;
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
    if (R.x >= R.z || R.y >= R.w) { sheet.visible = cloudNear.on = false; if (!first) return; R.set(-1, -1, 1, 1); }
    const keep = renderer.getRenderTarget(), al = renderer.getClearAlpha(); renderer.getClearColor(_c);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0);
    try {
      renderer.render(sc, camera);
      const Q = SH.uRect.value;
      if (first ? (twins[0].visible = true, Q.set(-1, -1, 1, 1)) : hulls(Q)) {
        // (a rim of two dots, for what the sheet reads beside its own pixels)
        const x0 = Math.max(0, Math.floor((Q.x * 0.5 + 0.5) * w) - 3), y0 = Math.max(0, Math.floor((Q.y * 0.5 + 0.5) * h) - 3), x1 = Math.min(w, Math.ceil((Q.z * 0.5 + 0.5) * w) + 3), y1 = Math.min(h, Math.ceil((Q.w * 0.5 + 0.5) * h) + 3);
        for (const o of [rtH, rtD]) { o.scissorTest = true; o.scissor.set(x0, y0, x1 - x0, y1 - y0); }
        Q.set(Math.max(Q.x, -1), Math.max(Q.y, -1), Math.min(Q.z, 1), Math.min(Q.w, 1));
        renderer.setRenderTarget(rtD); renderer.render(hs, camera);
        U.uHull.value = 1; renderer.setRenderTarget(rtH); renderer.render(sc, camera);
        sheetH.visible = put.stencilWrite = cloudNear.on; if (first) twins[0].visible = false;
      }
    } finally { U.uHull.value = 0; renderer.setClearColor(_c, al); renderer.setRenderTarget(keep); }
  }
  natCompile(rt, sc, camera); natCompile(rtD, hs, camera); natSoon(sheet);
  cloudNear = { P, M, draw, on: false, tex: rt.texture };
  if (G.dev) window.__CLOUDNEAR = { P, M, U, S, SH, mesh, sheet, sheetH, rt, rtH, rtD, twins, geo };
}, 0x434C4433);

export {
  CN_HULLS,
  CN_IN,
  CN_MAX,
  CN_MID,
  CN_OUT,
  cloudNear,
};
