// VAPOR STRIKE — src/fx/wake.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { provide } from '../core/late.js';
import { smoothstep } from '../core/math.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { NATURE, natQuiet, natRng } from '../world/nature.js';
import { HAZE_U, SKY_GLSL } from '../world/haze.js';
import { CLOUD_LIGHT, CLOUD_TEX } from '../world/cloudArt.js';
import { cloudNear } from '../world/cloudNear.js';
import { SEA_A, SEA_F, seaShore } from '../world/ocean.js';
import { CHOP_T, SEA_TEX } from '../world/seaArt.js';
import { MIST_GLSL, SOOT, WET_GLSL, puff } from './soot.js';
import { landY, waterY } from './crash.js';

// ══════════════════════════════════════════════════════════════
// SECTION: WAKE — a jet low over the sea  (order 83, NATURE only)
//
// The air a fast jet pushes aside hits the water under it like a blow. Two walls of spray
// stand up behind it, one to either side, and open into a V; what is left is a white,
// churned track on the sea that spreads and dies in a few seconds.
//  • THE WALLS and THE TRACK are two meshes of the same short pieces of the way. A piece is
//    written while the jet flies it; from then on its age does the rest, on the GPU.
//  • THE SPRAY round them is made of puffs (soot.js), thrown up every few units of the way,
//    so it is as thick at 30 frames a second as at 120.
// How much of it there is goes by how low and how fast: nothing above HIGH, all of it at
// LOW with the burner lit. So the player sees at once that he is low, and how low.
// Any jet does it: bandits and rivals too, as long as the eye is near enough to see it.
//
// And when the player breaks Mach 1 down there, the damp air round the jet turns to fog for a
// moment: THE CONE.
//
// VISUAL ONLY, by the rules of nature.js: its own random stream, no THREE object after boot.
// ══════════════════════════════════════════════════════════════
if (NATURE && SEA_TEX.on) natQuiet(() => {
  const HIGH = 58, LOW = 25;                      // clearance over the water: where it starts, where it is all there
  const STEP = 4, PIECE = 9;                      // units of the way between two throws of spray; how long a piece of the track is
  const AHEAD = 6;                                // it begins under the nose
  const MAX = 360, LIFE = 5.2;                    // pieces at a time; how long one lasts, s
  const SEEN = 850;                               // farther from the eye than this nothing is thrown up
  const rnd = natRng(0x57414B45), sym = (a) => (rnd() * 2 - 1) * a;

  // ── the pieces of the way: one list, read by the track on the water and by the walls over it ──
  const at = ['aA', 'aB', 'aT'].map(() => { const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; });
  const [A, B, T] = at.map((a) => a.array), f = (v, n = 5) => v.toFixed(n);
  const wipe = () => { for (let i = 0; i < MAX; i++) T[i * 4] = T[i * 4 + 1] = -1e3; };
  wipe();
  const U = { ...seaShore.U, ...HAZE_U, ...CLOUD_LIGHT, uChopT: SEA_TEX.uChopT, uPuff: CLOUD_TEX.uPuff, uFogR: { value: new THREE.Vector2(500, 3400) },
    uMist: { value: cloudNear.tex }, uMistPx: { value: new THREE.Vector2() } };
  const HEAD = `
attribute vec4 aA, aB;                            // where it begins and ends: x, z, the way flown there (an angle); how far along · -
attribute vec4 aT;                                // born at either end, how strong at either end
uniform vec2 uFogR;
varying vec4 vHz; varying vec3 vP;
${seaShore.PARS}${seaShore.PULL}${SKY_GLSL}
/* how far to either side the spray stands (and the track is white), a seconds after the jet went by */
float spread( float a ) { return 2.6 + 15.0 * ( 1.0 - exp( -1.7 * a ) ); }
/* seaHeight(), laid down near land and round the ship as the sea's own mesh is */
float seaTop( vec2 w, float calm ) {
  float h = ${f(SEA_A[0], 2)} * sin( w.x * ${f(SEA_F[0])} + seaT * 0.55 ) + ${f(SEA_A[1], 2)} * sin( w.y * ${f(SEA_F[1])} - seaT * 0.44 )
    + ${f(SEA_A[2], 2)} * sin( ( w.x * 0.62 + w.y * 0.78 ) * ${f(SEA_F[2])} + seaT * 0.98 ) + ${f(SEA_A[3], 2)} * sin( ( w.x * 0.80 - w.y * 0.60 ) * ${f(SEA_F[3])} - seaT * 1.34 );
  return mix( h * seaSwell( w ), h * 0.06 + seaLap( w ), calm );
}
vec2 dirOf( float an ) { return vec2( cos( an ), sin( an ) ); }`;
  const sheet = (V, I, mat, order) => {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(V), 3)); geo.setIndex(new THREE.BufferAttribute(new Uint16Array(I), 1));
    ['aA', 'aB', 'aT'].forEach((k, i) => geo.setAttribute(k, at[i]));
    geo.instanceCount = 0; geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false; m.renderOrder = order; m.visible = false; scene.add(m);
    return m;
  };
  const grid = (nx, ny, put) => {
    const V = [], I = [];
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) V.push(...put(i / nx, j / ny));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + nx + 1; I.push(a, a + 1, b + 1, a, b + 1, b); }
    return [V, I];
  };

  // ── THE TRACK: churned white water that lies on the swell ──
  const track = sheet(...grid(8, 1, (u, v) => [u * 2 - 1, v, 0]), new THREE.ShaderMaterial({ uniforms: U, transparent: true, premultipliedAlpha: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `${HEAD}
varying vec4 vW;                                  // across, along (units), age, strength
void main() {
  float v = position.y, age = seaT - mix( aT.x, aT.y, v ), wide = spread( age ) * 1.45 + 5.0;
  vec2 way = normalize( mix( dirOf( aA.z ), dirOf( aB.z ), v ) ), w = mix( aA.xy, aB.xy, v ) + vec2( -way.y, way.x ) * position.x * wide;
  vW = vec4( position.x * wide, aA.w + v * distance( aA.xy, aB.xy ), age, mix( aT.z, aT.w, v ) );
  float calm = seaCalm( w, length( w - seaGC ) ), h = seaTop( w, calm ) + 0.5;
  vP = vec3( w.x, h, w.y );
  vec3 e = cameraPosition - vP; float d = length( e );
  vHz = vec4( skyAt( -e / d ), hazeOf( d, uFogR ) );
  vec4 mv = viewMatrix * vec4( vP, 1.0 );
  gl_Position = projectionMatrix * mv;
  // (pulled toward the eye: the small waves stand higher than the swell it lies on)
  vec4 n = projectionMatrix * vec4( mv.xyz * ( 1.0 - min( 7.0 / max( d, 1.0 ), 0.5 ) ), 1.0 );
  gl_Position.z = n.z / n.w * gl_Position.w + seaPull( h, seaLift( w, calm ) );
  if ( seaT - aT.y > ${f(LIFE, 1)} ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
}`,
    fragmentShader: `
uniform sampler2D uChopT, uPuff; uniform vec3 uSunT, uAmbT, hzSun;
varying vec4 vW; varying vec4 vHz; varying vec3 vP;
${seaShore.PARS}${WET_GLSL}
void main() {
  float x = abs( vW.x ), a = max( vW.z, 0.0 ), k = vW.w * smoothstep( 0.0, 0.08, a );
  vec2 q = vW.xy;
  // (fresh it is boiling, all lumps; it is only as it dies that it opens into a net of lace)
  vec2 qa = mat2( 0.80, 0.60, -0.60, 0.80 ) * q, qb = mat2( 0.28, -0.96, 0.96, 0.28 ) * q;
  float n0 = texture2D( uPuff, q / 74.0 ).z, b1 = texture2D( uPuff, qa / 29.0 + 0.31 ).z, b2 = texture2D( uPuff, qb / 12.5 + 0.57 ).z;
  float l1 = texture2D( uChopT, q / 21.0 + 0.31 ).w, l2 = texture2D( uChopT, q.yx / 7.3 + 0.57 ).w, old = smoothstep( 0.35, 1.7, a );
  float n1 = mix( b1, l1, 0.85 * old ), n2 = mix( b2, l2, 0.70 * old );
  // the two lines the walls stood on, running apart; between them churned water
  float W = 2.6 + 15.0 * ( 1.0 - exp( -1.7 * a ) ), e = ( x - W * ( 0.80 + 0.40 * n0 ) ) / ( 1.2 + 1.7 * a );
  float line = 1.20 * exp( -e * e ) * exp( -0.80 * a );
  float bed = smoothstep( W + 1.5, W - 3.0, x ) * ( 0.42 * exp( -1.5 * a ) + 0.38 * exp( -0.62 * a ) ) * ( 0.30 + 1.3 * n0 );
  float wash = k * max( line, bed ) * ( 1.0 - smoothstep( ${f(LIFE * 0.60, 2)}, ${f(LIFE, 2)}, a ) );
  float t = wash + ( ( n1 - 0.50 ) * 1.15 + ( n2 - 0.50 ) * 0.80 ) * smoothstep( 0.05, 0.60, wash );
  float al = smoothstep( 0.22, 1.05, t ) * ( 0.70 + 0.34 * n2 );
  // (not on the beach)
  vec4 g = textureLod( seaGround, seaUV( vP.xz ), 0.0 );
  al *= 1.0 - seaIn( vP.xz ) * smoothstep( -2.0, 0.3, g.r - vP.y );
  if ( al < 0.004 ) discard;
  vec3 light = wetSun( uSunT, hzSun.y ) * 0.72 + uAmbT * 0.62, col = 0.88 * light * ( 0.76 + 0.36 * n2 );
  // under and between the foam the water is full of bubbles: paler and greener than the sea about it
  float pale = 0.60 * k * smoothstep( W + 3.0, W - 2.0, x ) * exp( -0.75 * a ) * ( 1.0 - al ) * ( 1.0 - smoothstep( ${f(LIFE * 0.60, 2)}, ${f(LIFE, 2)}, a ) );
  col = ( col * al + light * vec3( 0.24, 0.50, 0.53 ) * pale ) / max( al + pale, 0.004 ); al += pale;
  gl_FragColor = vec4( mix( col, vHz.rgb, vHz.a ) * al, al ) * 0.94;
}` }), -1.5);                                     // on the sea (-5), under the jet's shadow (-1)

  // ── THE WALLS: water flung up in jets, on either side. They rise in a quarter of a second,
  //    lean out, hang, and fall back in rags
  const L = grid(2, 6, (u, v) => [-1, u, v]), R = grid(2, 6, (u, v) => [1, u, v]), nv = L[0].length / 3;
  const walls = sheet([...L[0], ...R[0]], [...L[1], ...R[1].map((i) => i + nv)], new THREE.ShaderMaterial({ uniforms: U, transparent: true, premultipliedAlpha: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    vertexShader: `${HEAD}
varying vec4 vW;                                  // along, up (units), age, strength
varying vec3 vB; varying float vFar;              // up as a share of the wall, which side, how clear it is of the lens
void main() {
  float v = position.y, up = position.z, age = seaT - mix( aT.x, aT.y, v ), k = mix( aT.z, aT.w, v ), a = max( age, 0.0 );
  vec2 way = normalize( mix( dirOf( aA.z ), dirOf( aB.z ), v ) ), w = mix( aA.xy, aB.xy, v );
  float s = aA.w + v * distance( aA.xy, aB.xy );
  float tall = ( 5.0 + 12.0 * k ) * ( 1.0 - exp( -7.5 * a ) ) * ( 1.0 - 0.30 * a );
  float out_ = spread( a ) + up * up * tall * ( 0.30 + 0.35 * a ) + smoothstep( 0.0, 0.3, a ) * ( 0.9 * sin( s * 0.21 + position.x ) + 0.6 * sin( s * 0.47 + 2.0 * position.x ) );
  w += vec2( -way.y, way.x ) * position.x * out_;
  float calm = seaCalm( w, length( w - seaGC ) ), h = seaTop( w, calm ) - 0.6 + up * tall;
  vP = vec3( w.x, h, w.y );
  vW = vec4( s, up * tall, a, k );
  vec3 e = cameraPosition - vP; float d = length( e ); vFar = d;
  vB = vec3( up, position.x, smoothstep( 5.0, 22.0, d ) );
  vHz = vec4( skyAt( -e / d ), hazeOf( d, uFogR ) );
  gl_Position = seaT - aT.y < 1.9 ? projectionMatrix * viewMatrix * vec4( vP, 1.0 ) : vec4( 0.0, 0.0, 2.0, 1.0 );
}`,
    fragmentShader: `
uniform sampler2D uPuff, uMist; uniform vec2 uMistPx; uniform vec3 uSunT, uAmbT;
varying vec4 vW, vHz; varying vec3 vP, vB; varying float vFar;
${seaShore.PARS}${MIST_GLSL}${WET_GLSL}
uniform vec3 hzSun;
void main() {
  float a = vW.z, up = vB.x, o = vB.y * 0.37;
  // each jet of it has its own height; the finest of it is at the top
  float n0 = texture2D( uPuff, vec2( vW.x * 0.021 + o, a * 0.05 ) ).z, n1 = texture2D( uPuff, vec2( vW.x * 0.062 - o, vW.y * 0.016 - a * 0.22 ) ).z, n2 = texture2D( uPuff, vec2( vW.x * 0.170 + o, vW.y * 0.050 - a * 0.60 ) ).z;
  float top = 0.34 + 0.85 * n0 * ( 0.60 + 0.8 * n1 );
  // (at its head it is no wall yet, only torn drops: solid from the start, it began in a white spike)
  float thick = ( top - up ) * 2.1 + ( n2 - 0.5 ) * ( 0.5 + 1.0 * up ) + ( n1 - 0.5 ) * 1.1 - 0.80 * a - 2.4 * exp( -15.0 * a );
  float al = smoothstep( -0.10, 1.70, thick ) * vB.z * smoothstep( 0.02, 0.30, vW.w ) * ( 1.0 - smoothstep( 0.9, 1.9, a ) );
  al *= 0.92 * smoothstep( 1.0, 0.70, up ) * smoothstep( -0.02, 0.16, up );
  if ( al < 0.004 ) discard;
  al *= clear();
  // it is lit right through: brightest where it is thin and the sun is behind it
  vec3 e = normalize( vP - cameraPosition );
  float back = pow( max( dot( e, hzSun ), 0.0 ), 4.0 );
  vec3 col = ( wetSun( uSunT, hzSun.y ) * ( 0.34 + 0.52 * n2 + 0.24 * n1 + 0.55 * back * ( 1.0 - al ) ) + uAmbT * ( 0.36 + 0.36 * n1 ) ) * ( 0.70 + 0.30 * up );
  gl_FragColor = vec4( mix( col, vHz.rgb, vHz.a ) * al, al );
}` }), 1.9);                                      // after the clouds (1), under the puffs (2)

  let next = 0, till = -1;
  // what the GPU has not been told yet: the pieces touched since the last frame that was drawn (three.js
  // empties that list itself), or, after a wipe or a long pause between frames, all of it
  for (const a of at) { a.all = false; a.onUpload(function () { this.all = false; }); }
  const resend = () => { for (const a of at) { a.clearUpdateRanges(); a.all = true; a.needsUpdate = true; } };
  const touch = (i) => { if (at[0].updateRanges.length > 60) resend(); for (const a of at) { if (!a.all) a.addUpdateRange(i * 4, 4); a.needsUpdate = true; } };
  /** A new piece begins here; its end follows the jet until it is long enough. */
  function begin(S, x, z, an, t, k) {
    const o = (S.slot = next) * 4;
    next = (next + 1) % MAX; S.gone = 0;
    A[o] = B[o] = x; A[o + 1] = B[o + 1] = z; A[o + 2] = B[o + 2] = an; A[o + 3] = S.way; T[o] = T[o + 1] = t; T[o + 2] = T[o + 3] = k;
    track.geometry.instanceCount = walls.geometry.instanceCount = Math.min(MAX, Math.max(track.geometry.instanceCount, S.slot + 1));
  }
  function pull(S, x, z, an, t, k, d) {
    const o = S.slot * 4;
    // (the shader mixes the two directions, so neither may be a full turn off)
    B[o] = x; B[o + 1] = z; B[o + 2] = an; T[o + 1] = t; T[o + 3] = k;
    touch(S.slot); till = t + LIFE;
    S.gone += d; S.way += d;
    if (S.gone >= PIECE) { if (S.way > 4000) S.way -= 4000; begin(S, x, z, an, t, k); touch(S.slot); }
  }

  // ── THE SPRAY round them ──
  function spray(S, x, y, z, fx, fz, v, k, age) {
    const q = 0.40 + 0.60 * k, rx = -fz, rz = fx, go = v * 0.22;
    for (let s = -1; s <= 1; s += 2) {
      const u = rnd(), out = (16 + 34 * rnd()) * q, off = s * (2.2 + 1.8 * rnd());
      puff(SOOT.burst, x + rx * off + sym(1.6), y + 0.4, z + rz * off + sym(1.6), rx * s * out + fx * go, (22 + 72 * u * u) * q, rz * s * out + fz * go, (1.05 - 0.35 * u) * q, y, age);
    }
    if ((S.beat = (S.beat + 1) % 3) === 0) puff(SOOT.mist, x + sym(3), y + 1.2, z + sym(3), fx * go + sym(6), 5 * rnd(), fz * go + sym(6), 0.62 * q, y, age);
  }

  /** One jet at `pos`, flying (fx, fz) at v: J keeps where it threw last. */
  function low(J, pos, fx, fz, v, t, dt, thin) {
    const S = J._wake || (J._wake = { on: false, x: 0, z: 0, left: 0, gone: 0, slot: 0, way: 0, beat: 0 });
    const x = pos.x + fx * AHEAD, z = pos.z + fz * AHEAD;
    let k = 0, g = 0;
    if (pos.y < HIGH + 10 && v > 40) {
      const cp = camera.position, dx = x - cp.x, dz = z - cp.z;
      if (dx * dx + dz * dz < SEEN * SEEN) {
        g = landY(x, z);
        const y = waterY(x, z, t, g);
        k = g > y - 0.5 ? 0 : (1 - smoothstep(LOW, HIGH, pos.y - y)) * smoothstep(25, 140, v);       // (none of it on a beach)
      }
    }
    if (k <= 0.02) { S.on = false; return; }
    const an = Math.atan2(fz, fx), dx = x - S.x, dz = z - S.z, d = Math.hypot(dx, dz);
    if (S.on && d > 60) S.on = false;             // (it did not fly there)
    if (!S.on) { S.on = true; S.left = 0; begin(S, x, z, an, t, k); touch(S.slot); }
    else if (d > 1e-4) {
      // every throw at its own place on the way, and as old as it would be
      const step = STEP * thin;
      let a = step - S.left;
      for (; a <= d; a += step) { const u = a / d, px = S.x + dx * u, pz = S.z + dz * u; spray(S, px, waterY(px, pz, t, g), pz, fx, fz, v, k, dt * (1 - u)); }
      S.left = d - (a - step);
      pull(S, x, z, an, t, k, d);
    }
    S.x = x; S.z = z;
  }

  // ── THE CONE: damp sea air turns to fog for a moment where the jet breaks Mach 1. It begins as
  //    nothing at the nose, widens and thickens toward the wings and ends there as if cut off. The
  //    eye's ray is followed through it, so it is as soft from the side as from behind.
  const CONE_T = 0.95, MACH1 = 0.41;              // how long it lasts, s; Mach 1 as a share of the way from cruise to full speed (hud.js)
  const cone = new THREE.Mesh(new THREE.BoxGeometry(18, 18, 12), new THREE.ShaderMaterial({ transparent: true, premultipliedAlpha: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    uniforms: { ...HAZE_U, ...CLOUD_LIGHT, uPuff: CLOUD_TEX.uPuff, uMist: U.uMist, uMistPx: U.uMistPx, uHow: { value: new THREE.Vector3() }, uEye: { value: new THREE.Vector3() } },
    vertexShader: `
varying vec3 vP; varying float vFar;
void main() { vP = position; vec4 w = modelMatrix * vec4( position, 1.0 ); vFar = distance( w.xyz, cameraPosition ); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `
uniform sampler2D uPuff, uMist; uniform vec2 uMistPx; uniform vec3 uSunT, uAmbT, hzSun, uHow, uEye;   // uHow: how much of it, how far it has opened, time
varying vec3 vP; varying float vFar;
${MIST_GLSL}${WET_GLSL}
void main() {
  bool in_ = all( lessThan( abs( uEye ), vec3( 9.6, 9.6, 6.6 ) ) );
  if ( gl_FrontFacing == in_ ) discard;
  vec3 D = normalize( vP - uEye ), inv = 1.0 / ( D + vec3( equal( D, vec3( 0.0 ) ) ) * 1e-4 ), n0 = ( -vec3( 9.0, 9.0, 6.0 ) - uEye ) * inv, n1 = ( vec3( 9.0, 9.0, 6.0 ) - uEye ) * inv, lo = min( n0, n1 ), hi = max( n0, n1 );
  float t0 = max( max( lo.x, max( lo.y, lo.z ) ), 0.0 ), t1 = min( hi.x, min( hi.y, hi.z ) );
  if ( t1 <= t0 ) discard;
  float n = clamp( ceil( ( t1 - t0 ) / 0.55 ), 6.0, 24.0 ), ds = ( t1 - t0 ) / n, t = t0 + ds * fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ), sum = 0.0;
  for ( int i = 0; i < 24; i ++ ) {
    if ( float( i ) >= n ) break;
    vec3 p = uEye + D * t; t += ds;
    // (long rags, combed aft)
    float r = length( p.xy ), an = atan( p.y, p.x ) / 6.28318530718, w = texture2D( uPuff, vec2( an * 3.0, p.z * 0.035 + r * 0.02 - uHow.z * 1.1 ) ).z + 0.6 * texture2D( uPuff, vec2( an * 8.0 + 0.4, p.z * 0.09 - uHow.z * 2.3 ) ).z - 0.8;
    float z = ( p.z + 5.6 ) / 8.8, R = uHow.y * ( 0.9 + 7.4 * pow( clamp( z, 0.0, 1.0 ), 0.85 ) ) * ( 1.0 + 0.20 * w ), zz = z + 0.05 * w;
    float body = smoothstep( 0.10, 1.0, zz );
    sum += ds * smoothstep( R, 0.72 * R, r ) * ( 0.16 + 0.84 * smoothstep( 0.30 * R, 0.85 * R, r ) ) * body * body * ( 1.0 - smoothstep( 0.97, 1.05, zz ) ) * ( 0.80 + 1.0 * w );
  }
  float al = ( 1.0 - exp( -max( sum, 0.0 ) * 0.40 * uHow.x ) ) * clear();
  if ( al < 0.004 ) discard;
  gl_FragColor = vec4( ( wetSun( uSunT, hzSun.y ) * 0.72 + uAmbT * 0.52 ) * al, al );
}` }));
  cone.frustumCulled = false; cone.renderOrder = 1.95; cone.visible = false; cone.matrixAutoUpdate = false;
  scene.add(cone);
  const toCone = new THREE.Matrix4();
  let coneT = -1, fast = 0;
  provide({ get coneUp() { return coneT >= 0; } });      // (the boom goes with it: mix.js)
  /** `wet` = how much sea air there is about the player: 1 low over the water, 0 high up or over land. */
  function boom(wet, dt) {
    const p = G.player, b = p.boost01;
    if (G.state !== 'playing') coneT = -1;
    else if (fast < MACH1 && b >= MACH1 && coneT < 0 && wet > 0.05) coneT = 0;
    else if (coneT >= 0 && (coneT += dt) > CONE_T) coneT = -1;
    fast = b;
    cone.visible = coneT >= 0 && p.model.visible && p.root.visible;
    if (!cone.visible) return;
    const u = coneT / CONE_T;
    cone.material.uniforms.uHow.value.set(smoothstep(0, 0.12, u) * (1 - smoothstep(0.42, 1, u)), 0.55 + 0.45 * smoothstep(0, 0.35, u) + 0.12 * u, G.time % 64);
  }

  const F = new THREE.Vector3();
  const one = (J, t, dt, thin) => {
    F.set(0, 0, -1).applyQuaternion(J.root.quaternion);
    const l = Math.hypot(F.x, F.z) || 1;
    low(J, J.root.position, F.x / l, F.z / l, J.speed, t, dt, thin);
  };
  let was = -1;
  registerSystem('wake', 83, (dt, t) => {
    if (t < was) { wipe(); track.geometry.instanceCount = walls.geometry.instanceCount = next = 0; till = -1; resend(); }
    was = t;
    if (dt > 0) {
      if (G.state === 'playing' && G.player.root.visible) one(G.player, t, dt, 1);
      for (const J of G.targets) if (J.alive && J.root && J.root.visible && (J.kind === 'enemy' || J.kind === 'remote')) one(J, t, dt, 2);
    }
    const at0 = G.player.root.position;
    boom(at0.y < 130 && landY(at0.x, at0.z) < 0 ? 1 - smoothstep(60, 120, at0.y) : 0, dt);
    track.visible = t < till; walls.visible = t < till - LIFE + 1.9;
    U.uFogR.value.set(scene.fog.near, scene.fog.far);
  }, { always: true });
  // (whether a cloud is near is only known after the camera: cloudDeal, 91.1)
  registerSystem('wakeMist', 91.25, () => {
    if (!walls.visible && !cone.visible) return;
    if (cone.visible) {                           // (bolted to the jet as it stands this frame)
      G.player.model.updateWorldMatrix(true, false);
      cone.matrix.copy(G.player.model.matrixWorld); cone.matrixWorldNeedsUpdate = true;
      cone.material.uniforms.uEye.value.copy(camera.position).applyMatrix4(toCone.copy(cone.matrix).invert());
    }
    if (cloudNear.on) { renderer.getDrawingBufferSize(U.uMistPx.value); U.uMistPx.value.set(1 / U.uMistPx.value.x, 1 / U.uMistPx.value.y); } else U.uMistPx.value.set(0, 0);
  }, { always: true });
  if (G.dev) window.__WAKE = { U, track, walls, cone, at };
}, 0x57414B46);
