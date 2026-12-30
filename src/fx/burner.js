// VAPOR STRIKE — src/fx/burner.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { clamp01, smoothstep } from '../core/math.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { NATURE, natQuiet } from '../world/nature.js';
import { HAZE_U, SKY_GLSL } from '../world/haze.js';
import { cldSky } from '../world/world.js';
import { CLOUD_LIGHT, CLOUD_TEX } from '../world/cloudArt.js';
import { CN_MID, cloudNear } from '../world/cloudNear.js';
import { FLAPS } from '../entities/su57/airframe.js';
import { NAC_X } from '../entities/su57/stations.js';
import { BOSS_K, BOSS_NAC_X, bossMats } from '../enemies/boss.js';
import { FLAME_GLSL, MIST_GLSL } from './soot.js';

// ══════════════════════════════════════════════════════════════
// SECTION: BURNER — what comes out of a jet engine  (order 91.3, NATURE only)
//
// The classic exhaust is one flat orange disc in the tail pipe: from behind, where the
// player sits all day, a dot. An engine is a deep pipe with a fire at the far end of it,
// and what leaves it is a jet of burning gas:
//  • THE PIPE is a flat lid over the nozzle, but every pixel of it follows the eye's ray
//    in: past the petals, through the throat, down the pipe to the ring the fuel burns on.
//    So it is as deep as it looks, from any side, and costs a dozen triangles.
//  • THE FLAME is a volume, not a picture: the ray is followed through it. On dry thrust
//    it is short, thin and mostly blue. With the burner lit it is as long as the jet: the gas
//    leaves at more than the pressure of the air, springs back, is squeezed again, and
//    glows where it is squeezed. Those are the bright diamonds, each fainter than the last.
//    Its edge is torn by the air, and in a hard turn the far end hangs back.
//  • It is lit by nothing and lights the tail a little: a glow round the pipe.
// The burner lights at once when the pilot asks for it, and goes out faster than the speed.
// A bandit lights his for the run at you and for the break after it, a rival when he does.
//
// VISUAL ONLY, by the rules of nature.js: no random numbers, no THREE object after boot.
// ══════════════════════════════════════════════════════════════
if (NATURE) natQuiet(() => {
  const MAX = 48;                                 // engines at a time: 2 a jet, 4 on the bomber
  const GAS = 320;                                // how fast the gas leaves, u/s: how far a turn bends it

  // ── the nozzles: where the mouth is, in the model's own axes, which way it points, how wide, how many petals
  const nozzle = (x, y, z, ry, back, a, n, lo, hi) => {
    const m = new THREE.Matrix4().makeRotationY(ry); m.setPosition(x, y, z);
    m.multiply(new THREE.Matrix4().makeTranslation(0, 0, back));
    return { m, a, n, lo, hi };
  };
  const jetOf = (n) => [-1, 1].map((s) => nozzle(s * NAC_X, -0.04, 5.22, -s * 0.05, 0.615, 0.402, n, -0.49, 0.36));
  const JET_HI = jetOf(FLAPS), JET_LO = JET_HI;   // (as many petals as airframe.js gives them)
  const BOMBER = BOSS_NAC_X.map((x) => nozzle(x * BOSS_K, -2.4 * BOSS_K, 28.62 * BOSS_K, 0, 0, 2.27 * BOSS_K, 16, -0.14, 0.17));      // (petals: bomber.js)
  bossMats.glow.visible = false;                  // (the lid is in its place; the jets' own disc is black: materials.js)

  // ── what the two shaders share
  const U = { ...HAZE_U, ...CLOUD_LIGHT, uPuff: CLOUD_TEX.uPuff, uFogR: { value: new THREE.Vector2(500, 2800) }, uPix: { value: 0.0013 }, uT: { value: new THREE.Vector2() },
    uMist: { value: cloudNear.tex }, uMistPx: { value: new THREE.Vector2() } };
  const HEAD = `
attribute vec4 aP;                                // the mouth of the nozzle; its radius
attribute vec4 aZ;                                // which way it points; how long the flame is (all lengths in radii)
attribute vec4 aX;                                // an axis across it; how many petals
attribute vec4 aB;                                // burner 0..1, dry heat 0..1, seed, a bandit's
attribute vec4 aC;                                // where its far end hangs back to; how much of it shows
uniform vec2 uFogR; uniform float uPix;
flat varying vec3 vE;                             // the eye, in the nozzle's own axes and radii
flat varying vec4 vB, vHz;
varying vec3 vP;`;

  // ── THE PIPE: a lid, and the inner side of the petals that stand out past it
  const pipe = new THREE.ShaderMaterial({ uniforms: U, side: THREE.DoubleSide,
    vertexShader: `${HEAD}
attribute vec2 aLip;                              // how far forward the petals' notches are, how far aft their tips
flat varying float vN;
${SKY_GLSL}
void main() {
  // position = (which petal, which ring: 0 the middle, 1 the rim, 2 a notch, 3 a tip)
  float an = 6.28318530718 * min( position.x, aX.w ) / aX.w, k = position.y;
  vec3 X = aX.xyz, Y = cross( aZ.xyz, X );
  vP = vec3( vec2( cos( an ), sin( an ) ) * ( k < 0.5 ? 0.0 : k < 1.5 ? 1.0 : 1.008 ), k < 1.5 ? 0.0 : k < 2.5 ? aLip.x : aLip.y );
  mat3 M = mat3( X, Y, aZ.xyz );
  vec3 w = aP.xyz + M * vP * aP.w, e = cameraPosition - aP.xyz;
  vE = e * M / aP.w; vB = aB; vN = aX.w;
  float d = length( e );
  vHz = vec4( skyAt( -e / d ), hazeOf( d, uFogR ) );
  gl_Position = projectionMatrix * viewMatrix * vec4( w, 1.0 );
}`,
    fragmentShader: `
uniform vec3 uSunT, uAmbT;
flat varying vec3 vE; flat varying vec4 vB, vHz; flat varying float vN;
varying vec3 vP;
${FLAME_GLSL}
/* a line pattern that goes flat before it gets finer than the pixels */
float lines( float x, float sharp ) { float w = fwidth( x ); return mix( pow( 0.5 + 0.5 * cos( 6.28318530718 * x ), sharp ), 0.45, smoothstep( 0.20, 0.55, w ) ); }
void main() {
  vec3 D = normalize( vP - vE ); if ( D.z > -0.02 ) D.z = -0.02;
  float b = vB.x, dry = vB.y, glow = mix( dry, 1.12, b ), t0 = mix( 0.46 + 0.34 * dry, 1.12, b );   // how bright it glows, and in what colour
  // the petals close in to the throat
  const float TZ = -1.25, TR = 0.80, K = 0.16, PR = 1.0, END = -6.6;
  vec3 P = vP; float seen = 1.0;
  float a = dot( D.xy, D.xy ) - K * K * D.z * D.z, h = dot( P.xy, D.xy ) - K * D.z * ( 1.0 + K * P.z ), c = dot( P.xy, P.xy ) - ( 1.0 + K * P.z ) * ( 1.0 + K * P.z );
  float t = vP.z != 0.0 ? 0.0 : abs( a ) < 1e-4 ? -c / ( 2.0 * h ) : ( -h + sqrt( max( h * h - a * c, 0.0 ) ) ) / a;
  vec3 H = P + D * t, col;
  if ( H.z > TZ ) {
    // a petal: worn metal, a dark seam on either side, the sky's light at its tip, the fire's at the throat
    float an = atan( H.y, H.x ) / 6.28318530718, seam = lines( an * vN, 5.0 ), deep = clamp( H.z / TZ, 0.0, 1.0 );
    vec3 metal = vec3( 0.40, 0.37, 0.34 ) * ( 0.62 + 0.38 * lines( an * vN * 3.0, 1.0 ) ) * ( 1.0 - 0.62 * seam );
    col = metal * ( uAmbT * 0.50 + uSunT * 0.10 ) * ( 1.0 - 0.80 * deep );
    col += ( 0.35 + 0.65 * metal / 0.4 ) * flame( t0 ) * glow * ( 0.05 + 0.10 * b + ( 0.26 + 0.40 * b ) * deep * deep );
  } else {
    // through the throat and down the pipe
    vec3 Q = P + D * ( ( TZ - P.z ) / D.z ), S;
    float q = dot( D.xy, D.xy ), r = dot( Q.xy, D.xy ), s = q < 1e-6 ? 1e6 : ( -r + sqrt( max( r * r - q * ( dot( Q.xy, Q.xy ) - PR * PR ), 0.0 ) ) ) / q;
    S = Q + D * s;
    if ( S.z > END ) {
      // its wall: ribbed, and hotter the deeper
      float deep = ( S.z - TZ ) / ( END - TZ );
      col = flame( t0 + 0.22 * deep ) * glow * ( 0.60 + 0.40 * lines( S.z * 1.3, 2.0 ) ) * ( 0.10 + 0.24 * b + 0.62 * deep * sqrt( deep ) );
      col += vec3( 0.030, 0.029, 0.030 ) * uAmbT * ( 1.0 - deep );
    } else {
      // the far end: the rings the fuel burns on, the turbine's blades behind them, its hub
      S = Q + D * ( ( END - TZ ) / D.z ); float ro = length( S.xy ) / PR, an = atan( S.y, S.x ) / 6.28318530718;
      float ring = max( 1.0 - abs( ro - 0.82 ) / 0.11, 1.0 - abs( ro - 0.50 ) / 0.10 ), hub = smoothstep( 0.30, 0.20, ro );
      float blade = 0.72 + 0.28 * lines( an * 22.0 + ro * 0.6, 1.0 );
      ring = smoothstep( 0.0, 0.7, ring );
      col = flame( t0 + 0.14 + 0.34 * ring - 0.30 * hub * ( 1.0 - b ) ) * glow * ( 0.62 + 0.38 * ring - 0.40 * hub * ( 1.0 - b ) ) * mix( blade, 1.0, max( ring, b ) );
    }
    // the shadow of the lip
    seen = smoothstep( TR + 0.06, TR - 0.10, length( Q.xy ) );
    col *= 0.45 + 0.55 * seen;
  }
  col = mix( col, col * vec3( 1.0, 0.80, 0.72 ), vB.w );
  gl_FragColor = vec4( mix( col, vHz.rgb, vHz.a ), 1.0 );
}` });

  // ── THE FLAME: a box round it; the eye's ray is followed through what is inside
  const WIDE = 3.6;                               // how far the glow round it reaches, in radii
  const gas = new THREE.ShaderMaterial({ uniforms: U, transparent: true, premultipliedAlpha: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    vertexShader: `${HEAD}
flat varying vec4 vA;                             // how long, how much too thin for the pixels, how the far end hangs back
flat varying float vIn, vShow, vFar;
${SKY_GLSL}
void main() {
  vec3 X = aX.xyz, Y = cross( aZ.xyz, X ), e = cameraPosition - aP.xyz;
  mat3 M = mat3( X, Y, aZ.xyz );
  float d = length( e ), L = aZ.w, thin = max( 1.0, 0.85 * uPix * d / aP.w );
  vec2 hang = vec2( dot( aC.xyz, X ), dot( aC.xyz, Y ) );
  float W = ${WIDE.toFixed(1)} * thin + length( hang ) * L * L;
  vE = e * M / aP.w; vB = aB; vA = vec4( L, thin, hang ); vShow = aC.w; vFar = d;
  vP = vec3( position.xy * W, mix( -0.25, L + 0.6, position.z ) );
  float m = 1.2 / aP.w;                           // (as near as this and its near side may be cut off by the lens)
  vIn = abs( vE.x ) < W + m && abs( vE.y ) < W + m && vE.z > -m && vE.z < L + m ? 1.0 : 0.0;
  vHz = vec4( skyAt( -e / d ), hazeOf( d, uFogR ) );
  gl_Position = vShow > 0.003 ? projectionMatrix * viewMatrix * vec4( aP.xyz + M * vP * aP.w, 1.0 ) : vec4( 0.0, 0.0, 2.0, 1.0 );
}`,
    fragmentShader: `
uniform sampler2D uPuff, uMist;
uniform vec2 uMistPx, uT;
flat varying vec3 vE; flat varying vec4 vB, vHz, vA; flat varying float vIn, vShow, vFar;
varying vec3 vP;
${FLAME_GLSL}${MIST_GLSL}
void main() {
  // from outside its near side is drawn, from inside its far side
  if ( gl_FrontFacing == ( vIn > 0.5 ) ) discard;
  vec3 D = normalize( vP - vE );
  float L = vA.x, thin = vA.y, b = vB.x, dry = vB.y, seed = vB.z;
  vec2 hang = vA.zw;
  float q = max( dot( D.xy, D.xy ), 1e-6 ), r = dot( vE.xy, D.xy );
  // the glow round it: by how near the ray passes its first half
  float zc = clamp( vE.z - r / q * D.z, 0.0, 0.45 * L ); vec3 to = vec3( hang * zc * zc, zc ) - vE; to -= D * max( dot( to, D ), 0.0 );
  float off = length( to ) / thin, halo = max( exp( -off * off * 0.50 ) - 0.004, 0.0 ) * exp( -0.09 * zc ) * ( 0.05 * dry + 0.20 * b );
  vec3 E = halo * mix( vec3( 0.55, 0.34, 0.26 ), vec3( 1.0, 0.48, 0.18 ), b );
  float solid = 0.0;
  // the part of the ray that is in it
  float R = 1.55 * thin + length( hang ) * L * L, z0 = -vE.z / D.z, z1 = ( L - vE.z ) / D.z, disc = r * r - q * ( dot( vE.xy, vE.xy ) - R * R );
  if ( disc > 0.0 ) {
    disc = sqrt( disc );
    float t0 = max( max( min( z0, z1 ), ( -r - disc ) / q ), 0.0 ), t1 = min( max( z0, z1 ), ( -r + disc ) / q );
    if ( t1 > t0 ) {
      float n = clamp( ceil( ( t1 - t0 ) / 0.26 ), 8.0, 36.0 ), ds = ( t1 - t0 ) / n;
      float t = t0 + ds * fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
      for ( int i = 0; i < 36; i ++ ) {
        if ( float( i ) >= n ) break;
        vec3 p = vE + D * t; t += ds;
        float z = p.z, u = clamp( z / L, 0.0, 1.0 ), left = 1.0 - u; vec2 c = ( p.xy - hang * z * z ) / thin;
        // the air tears at it, more the farther it is from the nozzle: long rags, and small ones among them
        float w = 0.62 * texture2D( uPuff, vec2( z * 0.034 - uT.x, dot( c, vec2( 0.81, 0.59 ) ) * 0.11 ) + seed ).z
                + 0.48 * texture2D( uPuff, vec2( z * 0.083 - uT.y, dot( c, vec2( -0.59, 0.81 ) ) * 0.24 ) + seed * 3.1 ).z - 0.57;
        float ro = length( c ) * ( 1.0 + w * ( 0.20 + 1.3 * u ) );
        // squeezed, let go, squeezed again: k = which time, s = how far from where it is tightest
        float cell = ( z - 2.1 ) / ( 3.6 - 0.018 * z ), k = floor( cell + 0.5 ), s = abs( cell - k );
        float tight = b * exp( -0.26 * max( k, 0.0 ) );
        float wide = mix( 0.90, 0.50, u ) * ( 1.0 - 0.16 * tight * cos( 6.28318530718 * cell ) ), x = ro / wide, xx = x * x;
        float torn = smoothstep( 0.0, 0.42, left * 1.15 + w * 1.5 * u );
        // the fire: whitest in the middle and at the pipe, red where it ends
        float heat = mix( 0.98 - 0.42 * u, 1.16 - 0.52 * u, b ) - 0.20 * xx + 0.9 * w * ( 0.25 + u );
        vec3 g = flame( heat ) * torn * ( exp( -xx * 2.5 ) * mix( 0.36 * dry, 0.42 + 0.22 * u, b ) + exp( -xx * 8.0 ) * mix( 0.12 * dry, 1.55 - 0.55 * u, b ) );
        // blue at its root, where it burns cleanest, and between the first diamonds
        g += vec3( 0.20, 0.34, 1.0 ) * ( mix( 0.15 * dry, 0.42, b ) * exp( -z * mix( 0.36, 0.15, b ) ) * exp( -( x - 0.70 ) * ( x - 0.70 ) * 7.0 ) );
        // the diamonds: two cones, tip to tip
        float dia = k < 0.0 ? 0.0 : clamp( 1.0 - s / 0.42 - x / 0.92, 0.0, 1.0 );
        g += vec3( 1.0, 0.84, 0.60 ) * ( dia * 3.4 * tight * torn );
        E += g * ds; solid += torn * ( exp( -xx * 2.5 ) * mix( 0.05 * dry, 0.36, b ) + dia * tight * 0.6 ) * ds;
      }
    }
  }
  // seen end on it is far deeper than from the side, and would be nothing but white
  float deep = 1.0 / ( 1.0 + 0.16 * max( dot( E, vec3( 0.3333 ) ) - 0.5, 0.0 ) );
  E *= deep / sqrt( thin );
  E = mix( E, E * vec3( 1.02, 0.74, 0.62 ), vB.w );
  vec3 col = 1.0 - exp( -1.25 * E );
  float al = 1.0 - exp( -solid );
  // (a flame is seen through haze better than what it lights)
  gl_FragColor = vec4( col * ( 1.0 - 0.75 * vHz.a ), al * ( 1.0 - vHz.a ) ) * ( vShow * clear() );
}` });

  // ── the lists: every engine's pipe, the flames behind a cloud's card, the flames before all of them
  const box = new THREE.BoxGeometry(2, 2, 1).translate(0, 0, 0.5);
  const lid = new THREE.BufferGeometry();
  {
    const N = 16, V = [0, 0, 0], I = [];           // (the bomber's; a jet has fewer, and what is over falls together)
    for (let i = 0; i <= N; i++) V.push(i, 1, 0);
    for (let i = 0; i < N; i++) I.push(0, 1 + i, 2 + i);
    // (between two petals the eye gets past the lid: a band down to their roots closes it)
    for (let i = 0; i <= N; i++) V.push(i, 2, 0);
    for (let i = 0; i < N; i++) { const a = 1 + i, b = N + 2 + i; I.push(a, b, a + 1, a + 1, b, b + 1); }
    for (let i = 0; i < N; i++) { const o = V.length / 3; V.push(i, 3, 0, i + 0.5, 2, 0, i - 0.5, 2, 0); I.push(o, o + 1, o + 2); }      // (every flap runs to a point)
    lid.setAttribute('position', new THREE.BufferAttribute(new Float32Array(V), 3));
    lid.setIndex(new THREE.BufferAttribute(new Uint16Array(I), 1));
  }
  const deal = (base, mat, order, lip) => {
    const geo = new THREE.InstancedBufferGeometry(), at = [];
    const add = (k, size) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * size), size); a.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(k, a); at.push(a); return a.array; };
    geo.setAttribute('position', base.attributes.position); geo.setIndex(base.index);
    geo.instanceCount = 0; geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    const o = { geo, at, n: 0, P: add('aP', 4), Z: add('aZ', 4), X: add('aX', 4), B: add('aB', 4), C: add('aC', 4), lip: lip ? add('aLip', 2) : null };
    o.mesh = new THREE.Mesh(geo, mat); o.mesh.frustumCulled = false; o.mesh.renderOrder = order; o.mesh.visible = false;
    scene.add(o.mesh);
    return o;
  };
  const pipes = deal(lid, pipe, 0, true), behind = deal(box, gas, 0.91), front = deal(box, gas, 2.01);

  /** Does the card of a far cloud stand before this point? (Of a near one there is a picture: clear().) */
  function carded(x, y, z) {
    if (!cldSky.on) return false;
    const c = camera.position, dx = x - c.x, dy = y - c.y, dz = z - c.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    for (let i = 0; i < cldSky.n; i++) {
      const ex = cldSky.x[i] - c.x, ey = cldSky.y[i] - c.y, ez = cldSky.z[i] - c.z, e = Math.sqrt(ex * ex + ey * ey + ez * ez), w = cldSky.w[i];
      if (e < d && e > CN_MID && (dx * ex + dy * ey + dz * ez) / (d * e) > e / Math.sqrt(e * e + w * w)) return true;
    }
    return false;
  }

  const m4 = new THREE.Matrix4();
  /**
   * One jet's engines. `J` keeps what they are doing between frames; `want` = the burner is asked
   * for, `dry` = how hard they run without it; `bad` = the side that is hit, `red` = a bandit's.
   */
  function engines(J, model, set, want, dry, dt, t, long, bad = 0, sick = 0, red = 0) {
    const S = J._fire || (J._fire = { b: 0, d: dry, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, has: false, seed: (J.id || 0) * 0.618 % 1 });
    if (dt > 0) {
      S.b += (want - S.b) * (1 - Math.exp(-(want > S.b ? 7.5 : 5.0) * dt));
      S.d += (dry - S.d) * (1 - Math.exp(-4 * dt));
    }
    model.updateWorldMatrix(true, false);
    // how fast its tail swings round: the gas that is already out goes on the way it was sent
    const e = model.matrixWorld.elements, l = 1 / (Math.hypot(e[8], e[9], e[10]) || 1), ax = e[8] * l, ay = e[9] * l, az = e[10] * l;
    if (dt > 0) {
      let vx = 0, vy = 0, vz = 0;
      if (S.has) { vx = (ax - S.x) / dt; vy = (ay - S.y) / dt; vz = (az - S.z) / dt; const v = Math.hypot(vx, vy, vz), k = v > 3.2 ? 3.2 / v : 1; vx *= k; vy *= k; vz *= k; }
      const k = 1 - Math.exp(-14 * dt);
      S.hx += (vx - S.hx) * k; S.hy += (vy - S.hy) * k; S.hz += (vz - S.hz) * k;
      S.x = ax; S.y = ay; S.z = az; S.has = true;
    }
    const cp = camera.position, d = Math.hypot(e[12] - cp.x, e[13] - cp.y, e[14] - cp.z);
    if (d > 2600) return;
    const list = carded(e[12], e[13], e[14]) ? behind : front;
    for (let i = 0; i < set.length; i++) {
      if (pipes.n >= MAX) return;
      const N = set[i], M = m4.multiplyMatrices(model.matrixWorld, N.m).elements, seed = (S.seed + i * 0.37) % 1, ph = seed * 6.283;
      // it never burns quite the same two moments running
      const wob = 0.045 * Math.sin(t * 71 + ph) + 0.035 * Math.sin(t * 113 + ph * 2.7) + 0.03 * Math.sin(t * 43 + ph * 5.1);
      let b = S.b, dr = S.d;
      if (bad && (i ? 1 : -1) === bad) { const s = sick * (0.55 + 0.45 * Math.sin(t * 23 + ph) * Math.sin(t * 8.3 + ph)); b *= 1 - s; dr *= 1 - 0.8 * s; }
      const L = Math.max(0.5, (long * (2.2 + 6.4 * dr) * (1 - b) + 35 * b) * (1 + wob));
      const put = (o, show) => {
        const k = o.n * 4;
        o.P[k] = M[12]; o.P[k + 1] = M[13]; o.P[k + 2] = M[14]; o.P[k + 3] = N.a;
        const z = 1 / Math.hypot(M[8], M[9], M[10]), x = 1 / Math.hypot(M[0], M[1], M[2]);
        o.Z[k] = M[8] * z; o.Z[k + 1] = M[9] * z; o.Z[k + 2] = M[10] * z; o.Z[k + 3] = L;
        o.X[k] = M[0] * x; o.X[k + 1] = M[1] * x; o.X[k + 2] = M[2] * x; o.X[k + 3] = N.n;
        o.B[k] = b; o.B[k + 1] = dr; o.B[k + 2] = seed; o.B[k + 3] = red;
        // (in radii: a point s radii down the flame hangs back by this times s squared)
        const h = -N.a / GAS; o.C[k] = S.hx * h; o.C[k + 1] = S.hy * h; o.C[k + 2] = S.hz * h; o.C[k + 3] = show;
        if (o.lip) { o.lip[o.n * 2] = N.lo; o.lip[o.n * 2 + 1] = N.hi; }
        o.n++;
      };
      put(pipes, 1);
      const show = Math.min(1, dr * 1.6 + b) * (1 - smoothstep(1800, 2600, d));
      if (show > 0.01) put(list, show);
    }
  }

  registerSystem('burner', 91.3, (dt, t) => {
    pipes.n = behind.n = front.n = 0;
    const p = G.player, dead = G.state === 'gameover';
    if (p.root.visible && p.model.visible) engines(p, p.model.children[0], JET_HI, p.boosting && !dead ? 1 : 0, dead ? 0 : 0.16 + 0.84 * clamp01(p.speed / 80), dt, t, 1);
    for (const T of G.targets) {
      if (!T.alive || !T.root || !T.model || !T.root.visible) continue;
      const h = T.hp / T.maxHp, bad = h > 0.66 ? 0 : T.id & 1 ? 1 : -1, sick = h < 0.34 ? 0.95 : 0.45;      // (the side crash.js lets smoke)
      if (T.kind === 'enemy') engines(T, T.model, JET_LO, T.mode === 'attack' || T.mode === 'break' ? 1 : 0, 1, dt, t, 1, bad, sick, 1);
      else if (T.kind === 'remote') engines(T, T.model, JET_HI, T.boost ? 1 : 0, 1, dt, t, 1, bad, sick, 1);
    }
    const B = G.boss;
    if (B && B.root.visible) engines(B, B.model, BOMBER, 0, B.dying ? 0 : 0.9, dt, t, 0.8, 0, 0, 1);
    if (!pipes.n) { for (const o of [pipes, behind, front]) o.mesh.visible = false; return; }
    renderer.getDrawingBufferSize(U.uMistPx.value);
    U.uPix.value = 2 * Math.tan(camera.fov * Math.PI / 360) / U.uMistPx.value.y;
    if (cloudNear.on) U.uMistPx.value.set(1 / U.uMistPx.value.x, 1 / U.uMistPx.value.y); else U.uMistPx.value.set(0, 0);
    U.uFogR.value.set(scene.fog.near, scene.fog.far);
    U.uT.value.set(t * 5.3 % 1, t * 9.1 % 1);     // (the tile wraps, so these may too)
    for (const o of [pipes, behind, front]) {
      o.geo.instanceCount = o.n; o.mesh.visible = o.n > 0;
      if (o.n) for (const a of o.at) { a.clearUpdateRanges(); a.addUpdateRange(0, o.n * a.itemSize); a.needsUpdate = true; }
    }
  }, { always: true });
  if (G.dev) window.__BURNER = { U, pipes, behind, front, gas, pipe };
}, 0x4255524E);
