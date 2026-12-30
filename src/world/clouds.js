// VAPOR STRIKE — src/world/clouds.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { lerp, smoothstep } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { SUN_DIR, skyMat } from '../render/sky.js';
import { NATURE, natHash, natNoise, natQuiet } from './nature.js';
import { AIR } from './air.js';
import { HAZE_U, SKY_GLSL } from './haze.js';
import { natSoon } from './landArt.js';
import { seaShore } from './ocean.js';
import { NAT_CLD, SUN_U } from './land.js';
import { cldMat, cldSky } from './world.js';
import { CLD_AZ, CLD_BOX, CLD_DEEP, CLD_EL, CLD_KINDS, CLD_MID, CLD_VH, CLD_VW, CLOUD_COL, CLOUD_LIGHT, CLOUD_TEX } from './cloudArt.js';
import { CN_IN, CN_MAX, CN_MID, CN_OUT, cloudNear } from './cloudNear.js';

// ══════════════════════════════════════════════════════════════
// SECTION: CLOUDS — a sky of cumulus out to the horizon  (orders 30.5 and 91.1, NATURE only)
//
// The classic layer keeps 34 cards round the jet and drops each one back in ahead of it
// somewhere. Its bookkeeping still runs (it draws from the game's random numbers), but it
// is not drawn. In its place:
//  • a cloud belongs to a PLACE. The world is cut into cells, and whether a cell has a
//    cloud, how big and which one is a hash of the cell. So clouds stay where they are
//    (drifting with the wind), can be flown to, never pop in, and thin out to the horizon.
//  • they come in banks with open sky between, and their feet stand at about one height,
//    where rising air starts to condense. That is most of what makes a sky look right.
//  • each is one card, turned to the eye, showing the four views of cloudArt.js round the
//    place the eye stands in. A view knows how deep each of its pixels lies, so every one
//    is asked for what THIS eye's ray meets, and the four agree: no seeing double, and the
//    crowns slide over each other as you pass. Small billows sharpen what is near. Sun and
//    sky light were photographed apart, so they are coloured here by the hour.
//  • one that comes close is no card any more but the cloud itself: cloudNear.js.
// The same list shades the ground and the sea (SUN_U, see land.js) and dims the lens flare
// (cldSky, through world.js). Decoration only: nothing here is solid or on radar.
// ══════════════════════════════════════════════════════════════
if (NATURE) natQuiet(() => {
  // big clouds stand in wide cells, small ones between them in narrow cells, nearer by only
  const GRIDS = [{ cell: 620, far: 5000, w0: 112, w1: 150, k0: 1.5, k1: 5, salt: 0 }, { cell: 330, far: 3300, w0: 46, w1: 66, k0: 0, k1: 2.6, salt: 200 }];
  const FAR = GRIDS[0].far, MAX = 420;
  const WIND_X = 2.6, WIND_Z = 1.3, BASE = 212;
  const P = new Float32Array(MAX * 4), M = new Float32Array(MAX * 4);     // sent to the GPU, far to near
  const L = { n: 0, x: new Float32Array(MAX), y: new Float32Array(MAX), z: new Float32Array(MAX), w: new Float32Array(MAX),
    kind: new Uint8Array(MAX), tall: new Float32Array(MAX), seed: new Float32Array(MAX), far: new Float32Array(MAX), d: new Float32Array(MAX), ord: [] };

  const inBig = (x, z, w, n) => {
    for (let k = 0; k < n && L.w[k] >= GRIDS[0].w0; k++) if ((L.x[k] - x) ** 2 + (L.z[k] - z) ** 2 < (L.w[k] + 0.6 * w) ** 2) return true;
    return false;
  };
  /** List every cloud round (x, z): where each stands before the wind moves it. */
  function gather(x, z) {
    let n = 0;
    for (const { cell, far, w0, w1, k0, k1, salt } of GRIDS) {
      const ci = Math.floor(x / cell), cj = Math.floor(z / cell), reach = Math.ceil(far / cell) + 1;
      for (let j = cj - reach; j <= cj + reach; j++) for (let i = ci - reach; i <= ci + reach; i++) {
        if ((i - ci) ** 2 + (j - cj) ** 2 > (reach - 0.5) ** 2 || n >= MAX) continue;
        const px = (i + 0.10 + 0.80 * natHash(i, j, 83 + salt)) * cell, pz = (j + 0.10 + 0.80 * natHash(i, j, 89 + salt)) * cell;
        const bank = 0.65 * natNoise(px / 1700, pz / 1700, 71) + 0.35 * natNoise(px / 610, pz / 610, 72);
        if (natHash(i, j, 73 + salt) > smoothstep(0.32, 0.66, bank) * 0.80) continue;
        L.x[n] = px; L.z[n] = pz;
        const big = Math.pow(natHash(i, j, 79 + salt), 1.6) * (0.55 + 0.75 * bank);
        L.w[n] = w0 + w1 * big;
        // (a small one inside a big one would only look like a hole in it)
        if (salt && inBig(px, pz, L.w[n], n)) continue;
        L.y[n] = BASE + 22 * (natHash(i, j, 97 + salt) - 0.5) + 30 * (natNoise(px / 2600, pz / 2600, 101) - 0.5);
        L.kind[n] = Math.min(CLD_KINDS - 1, Math.floor(lerp(k0, k1, 0.6 * natHash(i, j, 103 + salt) + 0.4 * big)));
        L.tall[n] = 0.84 + 0.32 * natHash(i, j, 107 + salt);
        L.seed[n] = natHash(i, j, 109 + salt);
        L.far[n] = far;
        n++;
      }
    }
    L.n = n; L.ord = Array.from({ length: n }, (_, i) => i);
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
  const aP = new THREE.InstancedBufferAttribute(P, 4), aM = new THREE.InstancedBufferAttribute(M, 4);
  aP.setUsage(THREE.DynamicDrawUsage); aM.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aP', aP); geo.setAttribute('aM', aM);
  geo.instanceCount = 0;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);

  const f = (v) => v.toFixed(4);
  const U = { ...HAZE_U, ...CLOUD_TEX, seaGround: seaShore.U.seaGround, seaGC: seaShore.U.seaGC, seaT: seaShore.U.seaT,
    ...CLOUD_LIGHT, uFogR: { value: new THREE.Vector2(500, 5000) } };
  const mat = new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthWrite: false,
    vertexShader: `
attribute vec4 aP;                                // foot x, y, z; half width
attribute vec4 aM;                                // kind, height, how much of it shows, seed
uniform vec3 hzSun;
varying vec3 vP0, vP1, vP2, vP3, vV0, vV1, vV2, vV3;   // this point of the card, and the eye's ray through it, as each view sees them
varying vec4 vWt, vK;                             // the views' weights · side, row, how much, seed
varying vec3 vW, vF, vS;
const float ELV[ 4 ] = float[ 4 ]( ${CLD_EL.map(f).join(', ')} );
void frame( float az, float el, vec3 P, vec3 V, out vec3 p, out vec3 v ) {
  vec3 f = vec3( sin( az ) * cos( el ), sin( el ), cos( az ) * cos( el ) ), r = vec3( -cos( az ), 0.0, sin( az ) ), u = cross( r, f );
  p = vec3( dot( P, r ), dot( P, u ), dot( P, f ) ); v = vec3( dot( V, r ), dot( V, u ), dot( V, f ) );
}
void main() {
  // everything in the cloud's own measure: half width 1, whatever its size and height
  vec3 k = vec3( aP.w, aP.w * aM.y, aP.w ), c = aP.xyz + vec3( 0.0, ${f(CLD_MID)} * k.y, 0.0 ), E = ( c - cameraPosition ) / k, F = normalize( E );
  float az = atan( F.x, F.z ), el = asin( clamp( F.y, -1.0, 1.0 ) );
  vec3 r = vec3( -cos( az ), 0.0, sin( az ) ), u = cross( r, F );
  // (close by, its near side stands out past the frame it fills from afar)
  vec2 q = position.xy * vec2( ${f(CLD_VW)}, ${f(CLD_VH)} ) * ( 1.0 + 0.9 / max( length( E ) - 0.7, 0.5 ) );
  vec3 P = r * q.x + u * q.y;
  vW = c + P * k;
  // steeper than any view was taken from: the steepest one, turned to face the eye
  float e = clamp( el, ${f(CLD_EL[0] - 0.16)}, ${f(CLD_EL[3] + 0.16)} );
  vec3 Fe = vec3( sin( az ) * cos( e ), sin( e ), cos( az ) * cos( e ) ), ue = cross( r, Fe ), Pe = r * q.x + ue * q.y, Ve = normalize( Pe + Fe * length( E ) );
  float side = fract( az / 6.28318530718 + 1.0 ) * ${f(CLD_AZ)}, s0 = floor( side ), a = smoothstep( 0.08, 0.92, side - s0 );
  int lo = e < ELV[ 1 ] ? 0 : e < ELV[ 2 ] ? 1 : 2; float e0 = ELV[ lo ], e1 = ELV[ lo + 1 ], b = smoothstep( 0.08, 0.92, ( e - e0 ) / ( e1 - e0 ) );
  float a0 = s0 * ${f(Math.PI * 2 / CLD_AZ)}, a1 = a0 + ${f(Math.PI * 2 / CLD_AZ)};
  frame( a0, e0, Pe, Ve, vP0, vV0 ); frame( a1, e0, Pe, Ve, vP1, vV1 );
  frame( a0, e1, Pe, Ve, vP2, vV2 ); frame( a1, e1, Pe, Ve, vP3, vV3 );
  vWt = vec4( ( 1.0 - a ) * ( 1.0 - b ), a * ( 1.0 - b ), ( 1.0 - a ) * b, a * b );
  vK = vec4( s0, aM.x * ${f(CLD_EL.length)} + float( lo ), aM.z, aM.w );
  vF = normalize( c - cameraPosition ); vS = vec3( dot( hzSun, r ), dot( hzSun, u ), 0.0 );
  gl_Position = projectionMatrix * viewMatrix * vec4( vW, 1.0 );
}`,
    fragmentShader: `
${seaShore.PARS}
uniform sampler2D uViews, uPuff;
uniform vec2 uFogR;
varying vec3 vP0, vP1, vP2, vP3, vV0, vV1, vV2, vV3;
varying vec4 vWt, vK;
varying vec3 vW, vF, vS;
${SKY_GLSL}${CLOUD_COL}
vec2 inTile( vec2 g, vec2 tile ) { return ( tile + clamp( g / vec2( ${f(CLD_VW)}, ${f(CLD_VH)} ) + 0.5, 0.015, 0.985 ) ) / vec2( ${f(CLD_AZ)}, ${f(CLD_KINDS * CLD_EL.length)} ); }
/* 1 inside a view's frame, 0 past its edge (whose last row would otherwise run on and on) */
float framed( vec2 g ) { vec2 e = abs( g ) / vec2( ${f(CLD_VW)}, ${f(CLD_VH)} ); return smoothstep( 0.488, 0.470, max( e.x, e.y ) ); }
/* how deep in that view the cloud begins near g; as before, where there is none */
float deep( vec2 g, vec2 tile, float lod, float z ) {
  vec4 t = textureLod( uViews, inTile( g, tile ), lod );
  return t.a > 0.02 ? ( t.b / t.a - 0.5 ) * ${f(CLD_DEEP)} : z;
}
/* one view of it, asked for what this ray meets: aim, see how deep that lies, aim again.
   From the front, or a ray that passes under the cloud finds its way into it */
void look( vec3 p, vec3 v, float side, float row, float wt, float lod, float near, inout vec4 sum, inout float all, inout float asked, inout vec3 fine ) {
  if ( wt < 0.004 ) return;
  asked += wt;
  vec2 tile = vec2( mod( side, ${f(CLD_AZ)} ), row ), s = v.xy / max( v.z, 0.35 ), o = p.xy - s * p.z;
  float z = deep( o - s * 0.55, tile, max( lod, 4.6 ), -0.30 );
  z = mix( z, deep( o + s * z, tile, max( lod, 3.2 ), z ), 0.85 );
  z = mix( z, deep( o + s * z, tile, max( lod, 2.0 ), z ), 0.85 );
  vec2 g = o + s * z;
  vec4 t = textureLod( uViews, inTile( g, tile ), lod ) * framed( g );
  // what it found lies elsewhere than it aimed: another view knows better
  if ( t.a > 0.02 ) wt *= 1.0 - 0.85 * smoothstep( 0.12, 0.45, abs( ( t.b / t.a - 0.5 ) * ${f(CLD_DEEP)} - z ) );
  sum += wt * t; all += wt;
  // (small billows are pinned to the view, and so to the cloud's skin)
  if ( near > 0.0 ) fine += wt * ( texture2D( uPuff, g * 2.3 + vK.w * vec2( 7.3, 3.9 ) + tile * 0.37 ).xyz - vec3( 0.5, 0.5, 0.5 ) );
}
void main() {
  // which size of picture: by the card, not by where the rays land, or edges blur
  vec2 px = vec2( length( dFdx( vP0 ) ), length( dFdy( vP0 ) ) );
  float lod = log2( max( max( px.x, px.y ) * ${f(224 / CLD_VW)}, 1e-4 ) ) - 0.25, near = 1.0 - smoothstep( -0.9, 0.8, lod );
  vec4 sum = vec4( 0.0 ); vec3 fine = vec3( 0.0 ); float all = 1e-4, asked = 1e-4;
  look( vP0, vV0, vK.x, vK.y, vWt.x, lod, near, sum, all, asked, fine ); look( vP1, vV1, vK.x + 1.0, vK.y, vWt.y, lod, near, sum, all, asked, fine );
  look( vP2, vV2, vK.x, vK.y + 1.0, vWt.z, lod, near, sum, all, asked, fine ); look( vP3, vV3, vK.x + 1.0, vK.y + 1.0, vWt.w, lod, near, sum, all, asked, fine );
  if ( sum.a < 0.01 * all ) discard;
  // (where no view is sure of it, it is hardly there: such scraps hung below a cloud like threads)
  vec2 t = sum.rg / sum.a; fine *= near / all; sum.a /= mix( all, asked, 0.6 );
  float al = cloudEdge( sum.a + 0.5 * fine.z * ( 1.0 - sum.a ) * sum.a );
  vec3 col = cloudCol( t, dot( vF, hzSun ), 1.0 + 0.10 * dot( fine.xy, vS.xy ) + 0.04 * fine.z, fine.z );
  float d = length( vW - cameraPosition );
  col = hazed( col, vF, 0.94 * hazeOf( d, uFogR ) );
  // where a hillside stands in it, it thins out instead of ending along a line
  float in1 = seaIn( vW.xz );
  if ( in1 > 0.0 ) al *= mix( 1.0, smoothstep( 0.0, 46.0, vW.y - textureLod( seaGround, seaUV( vW.xz ), 2.0 ).r ), in1 );
  gl_FragColor = vec4( col, al * vK.z );
}` });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;                           // where the classic layer was: after opaque, before smoke
  scene.add(mesh); natSoon(mesh);
  cldMat.visible = false;

  let ci = 1e9, cj = 1e9;
  const _f = new THREE.Vector3(), pick = new Int32Array(NAT_CLD), pickD = new Float32Array(NAT_CLD), SKY = skyMat.uniforms;
  const S = cldSky, NI = new Int32Array(CN_MAX), NK = new Float32Array(CN_MAX), NA = new Float32Array(CN_MAX); S.on = true;
  S.x = new Float32Array(MAX); S.y = new Float32Array(MAX); S.z = new Float32Array(MAX); S.w = L.w; S.a = new Float32Array(MAX).fill(0.95);

  function step(t) {
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z, wx = WIND_X * t, wz = WIND_Z * t;
    // (a new list for every 165 units flown: both grids reach a cell further than is drawn)
    const i0 = Math.floor((cx - wx) / 165), j0 = Math.floor((cz - wz) / 165);
    if (i0 !== ci || j0 !== cj) { ci = i0; cj = j0; gather(cx - wx, cz - wz); }
    const n = L.n;
    S.n = n;
    for (let i = 0; i < n; i++) { S.x[i] = L.x[i] + wx; S.z[i] = L.z[i] + wz; S.y[i] = L.y[i] + CLD_MID * L.w[i] * L.tall[i]; }
    camera.getWorldDirection(_f);

    // ── its light: the sun's colour paled by the haze it shines through, and the sky's
    const day = smoothstep(0.04, 0.22, SUN_DIR.y), e = lerp(0.52, 0.30, day), g = lerp(0.80, 1.0, day), s = SKY.uSun.value;
    U.uSunT.value.setRGB(Math.pow(s.r, e) * g, Math.pow(s.g, e) * g, Math.pow(s.b, e) * g);
    U.uAmbT.value.copy(SKY.uMid.value).lerp(SKY.uHorizon.value, 0.45);
    U.uFogR.value.set(scene.fog.near, scene.fog.far * 1.75);
    // (as light: a little of the day's yellow taken out, as every camera does; white is white by day)
    const A = AIR.now, m = 0.2126 * A.sun[0] + 0.7152 * A.sun[1] + 0.0722 * A.sun[2], o = lerp(0.12, 0.55, day);
    U.uCSun.value.setRGB(lerp(A.sun[0], m, o), lerp(A.sun[1], m, o), lerp(A.sun[2], m, o)).multiplyScalar(1 / Math.PI);
    U.uCSky.value.setRGB(A.sky[0] * 0.92, A.sky[1] * 1.05, A.sky[2] * 0.94).multiplyScalar(1 / Math.PI);
    // (the ice clouds, far above, are thin, and pale even at noon)
    SKY.uHigh.value = CLOUD_TEX.uPuff.value; SKY.uHighAt.value.set(t * 0.00035, 0, 0.42, 0);
    SKY.uHighT.value.copy(U.uSunT.value).lerp(U.uAmbT.value, 0.25);

    // ── its shade: the NAT_CLD shadows nearest to the ground the camera looks at. Under a
    // low sun a shadow lands far down-sun of its cloud, so the choice is by where it falls
    const sy = Math.max(SUN_DIR.y, 0.03), sx = SUN_DIR.x / sy, sz = SUN_DIR.z / sy;
    const fl = Math.sqrt(_f.x * _f.x + _f.z * _f.z) || 1, ahead = 300 + Math.max(0, cy) * 0.8;
    const fx = cx + _f.x / fl * ahead, fz = cz + _f.z / fl * ahead;
    let c = 0;
    for (let i = 0; i < n; i++) {
      const dx = S.x[i] - sx * S.y[i] - fx, dz = S.z[i] - sz * S.y[i] - fz, d = dx * dx + dz * dz;
      if (c < NAT_CLD) { pick[c] = i; pickD[c] = d; c++; continue; }
      let worst = 0;
      for (let j = 1; j < NAT_CLD; j++) if (pickD[j] > pickD[worst]) worst = j;
      if (d < pickD[worst]) { pick[worst] = i; pickD[worst] = d; }
    }
    for (let j = 0; j < c; j++) {
      const i = pick[j];
      SUN_U.uCld.value[j].set(S.x[i], S.z[i], S.y[i], L.w[i] * 0.98);
      SUN_U.uCldD.value[j] = 0.95;
    }
  }
  /** Cloud i taken for an egg. Sets EGG.sun: how much of it hangs between the eye and the sun, 0..1; and
   *  EGG.key: of two that run into each other, the one with the lower key is in front (the square of the
   *  way to it less that of its radius, so also when the eye is in one of them, or in both). */
  const EGG = { sun: 0, key: 0 };
  function egg(i) {
    const [lo, hi] = CLD_BOX[L.kind[i]], w = L.w[i], h = w * L.tall[i];
    let a = 0, b = 0, c = 0, D2 = 0;
    for (let j = 0; j < 3; j++) {
      const k = j === 1 ? h : w, o = j === 0 ? S.x[i] : j === 1 ? L.y[i] : S.z[i], e = j === 0 ? camera.position.x : j === 1 ? camera.position.y : camera.position.z;
      const r = ((hi[j] - lo[j]) / 2 - 0.14) * k, p = e - o - (hi[j] + lo[j]) / 2 * k, d = (j === 0 ? SUN_DIR.x : j === 1 ? SUN_DIR.y : SUN_DIR.z) / r;
      D2 += p * p; a += d * d; b += p / r * d; c += p * p / (r * r);
    }
    const q = b * b - a * (c - 1);
    EGG.sun = q > 0 ? smoothstep(0, 0.35 * w, (Math.sqrt(q) - b) / a - Math.max(0, (-Math.sqrt(q) - b) / a)) : 0;
    EGG.key = D2 - D2 / Math.max(c, 1e-6);
  }
  /** Hand them out, once the camera stands where this frame is seen from: far ones to the cards, near ones to cloudNear.js. */
  function deal() {
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z, n = L.n, D = L.d, O = L.ord, NP = cloudNear.P, NM = cloudNear.M;
    for (let i = 0; i < n; i++) { const dx = S.x[i] - cx, dy = S.y[i] - cy, dz = S.z[i] - cz; D[i] = Math.sqrt(dx * dx + dy * dy + dz * dz); }
    // far to near: nearly in order already
    for (let k = 1; k < n; k++) { const v = O[k], d = D[v]; let j = k - 1; while (j >= 0 && D[O[j]] < d) { O[j + 1] = O[j]; j--; } O[j + 1] = v; }
    camera.getWorldDirection(_f);
    const seen = (i) => D[i] <= L.far[i] && (S.x[i] - cx) * _f.x + (S.y[i] - cy) * _f.y + (S.z[i] - cz) * _f.z >= -1.3 * L.w[i];
    let m = 0, q = 0, room = n;                  // (the near list has room for the nearest; any more stay cards)
    for (let c = 0; room > 0 && c < CN_MAX; room--) if (seen(O[room - 1])) c++;
    S.veil = 0;
    for (let k = 0; k < n; k++) {
      const i = O[k], w = L.w[i], d = D[i];
      if (!seen(i)) continue;
      // (on the way in, the real one is all there before the card begins to go, or the sky shone through both)
      const card = (k < room ? 1 : smoothstep(CN_IN, CN_MID, d)) * (1 - smoothstep(L.far[i] * 0.80, L.far[i], d)), near = k < room ? 0 : 1 - smoothstep(CN_MID, CN_OUT, d);
      if (card > 0.003) {
        const o = m++ * 4;
        P[o] = S.x[i]; P[o + 1] = L.y[i]; P[o + 2] = S.z[i]; P[o + 3] = w;
        M[o] = L.kind[i]; M[o + 1] = L.tall[i]; M[o + 2] = card; M[o + 3] = L.seed[i];
      }
      if (near > 0.003) {
        egg(i); S.veil = Math.max(S.veil, near * EGG.sun);
        let j = q++;
        while (j > 0 && NK[j - 1] < EGG.key) { NK[j] = NK[j - 1]; NI[j] = NI[j - 1]; NA[j] = NA[j - 1]; j--; }
        NK[j] = EGG.key; NI[j] = i; NA[j] = near;
      }
    }
    for (let k = 0; k < q; k++) {
      const i = NI[k], o = k * 4;
      NP[o] = S.x[i]; NP[o + 1] = L.y[i]; NP[o + 2] = S.z[i]; NP[o + 3] = L.w[i];
      NM[o] = L.kind[i]; NM[o + 1] = L.tall[i]; NM[o + 2] = NA[k]; NM[o + 3] = L.seed[i];
    }
    geo.instanceCount = m;
    for (const a of [aP, aM]) { a.clearUpdateRanges(); a.addUpdateRange(0, m * 4); a.needsUpdate = true; }
    cloudNear.draw(q);
  }
  step(0);
  registerSystem('clouds', 30.5, (dt, t) => step(t), { always: true });
  registerSystem('cloudDeal', 91.1, deal, { always: true });
  if (G.dev) window.__CLOUDS = { L, S, U, mesh };
}, 0x434C4432);
