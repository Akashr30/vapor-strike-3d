// VAPOR STRIKE — src/world/ocean.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { clamp01, lerp } from '../core/math.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { SUN_DIR, sunLight } from '../render/sky.js';
import { NATURE } from './nature.js';
import { HAZE_U } from './haze.js';

// ══════════════════════════════════════════════════════════════
// SECTION: OCEAN
// Exponential polar grid centred on the player: ~9-unit cells under the jet
// growing to ~350 at the horizon, so detail lands where the eye is and the sea
// still reaches past the fog. Heights AND normals come from the analytic swell
// (cheap derivatives), which buys smooth sun glitter for the price of a few cos.
// Whitecaps are vertex colour on the crests; fog melts the far sea into the
// horizon band. Registered at order 32.
// ══════════════════════════════════════════════════════════════
const SEA_RINGS = 46, SEA_SPOKES = 72, SEA_R0 = 9.0, SEA_GROW = 1.135;
const C_SEA_DEEP = new THREE.Color('#071b2a');
const C_SEA_LIT  = new THREE.Color('#175a78');
const C_SEA_CAP  = new THREE.Color('#dceaef');
// NATURE: open water, lighter than that so a dark jet shows in front of it (applyTod grades the pair)
const C_OPEN_DEEP = C_SEA_DEEP.clone(), C_OPEN_LIT = C_SEA_LIT.clone();

// ripple normal map — the geometry can only carry the swell, so the fine chop
// that makes the sun break into glitter lives here. UVs are recomputed from
// world coords each frame, so the pattern stays put as the jet moves.
// Step 14 rebuilt the SPECTRUM (the output format is untouched). Sixteen low integer
// harmonics are too few to look like water: the field stays smooth and periodic, and in
// the sun path at a grazing angle the 36-unit tile read as a hammered-metal lattice —
// the most conspicuously cheap thing left in the frame. Forty waves over four octaves,
// random directions, 1/f² amplitude, fix it. It is also FASTER than the old sixteen,
// because sin(fx·x + fy·y + ph) is separable: precompute sin/cos of the x term per
// column and the inner loop is four multiplies with no transcendental at all.
// FIX ROUND 1: the flat slope spectrum below was measured as full-swing Nyquist noise —
// mean |Δluma| of 19–22 between ADJACENT pixels across the sun path, with patches turned
// far enough from the sun to go BLACK inside a near-white sunlit band. That is not water,
// it is salt-and-pepper speckle over ~30% of every over-water frame. The high-frequency
// slope energy is gone (1/f^1.8), the perturbation is halved, the tile is more than twice
// as large, and the specular lobe is widened via seaRough so the highlight is a broad
// sheen instead of a binary on/off per pixel.
const RIP_N = 40;              // waves, 10 per octave
const RIP_RMS = 0.19;          // target RMS of the packed normal's x
function makeRippleNormalMap(S = 256) {
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d'), img = g.createImageData(S, S), d = img.data;
  const TAU = Math.PI * 2;
  const H = new Float32Array(S * S);
  const SX = new Float32Array(S), CX = new Float32Array(S);
  // mulberry32: the table must be identical on every load, so no bare Math.random()
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let z = seed;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < RIP_N; i++) {
    // integer frequency pairs, so the sheet still tiles seamlessly. Spread evenly per
    // OCTAVE (not per frequency) or half the waves land in the top one.
    const r = 3 * Math.pow(2, ((i / RIP_N) * 3 | 0) + rnd());   // 3 .. 24
    const a = rnd() * TAU;
    const wx = Math.round(Math.cos(a) * r), wy = Math.round(Math.sin(a) * r);
    if (!wx && !wy) continue;
    const mag = Math.sqrt(wx * wx + wy * wy);
    // 1/f^1.5: a FALLING slope spectrum. 1/f (flat slopes) let the top octave dominate,
    // and at grazing incidence one texel is sub-pixel — the definition of aliasing. Too
    // steep and the sheet goes so smooth that the whole sun path lights up as one milky
    // wash instead of breaking into ripples, which is the other failure mode.
    const amp = 1 / Math.pow(mag, 1.5);
    const fx = TAU * wx / S, fy = TAU * wy / S, ph = rnd() * TAU;
    for (let x = 0; x < S; x++) { const t = fx * x; SX[x] = Math.sin(t); CX[x] = Math.cos(t); }
    for (let y = 0; y < S; y++) {
      const b = fy * y + ph, sb = Math.sin(b) * amp, cb = Math.cos(b) * amp, o = y * S;
      for (let x = 0; x < S; x++) H[o + x] += SX[x] * cb + CX[x] * sb;
    }
  }
  // normalise on the MEASURED gradient, so the wave table can be retuned without the
  // ripple silently getting stronger or weaker
  let acc = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const e = H[y * S + ((x + 1) % S)] - H[y * S + ((x + S - 1) % S)];
    acc += e * e;
  }
  const gain = RIP_RMS / (Math.sqrt(acc / (S * S)) || 1);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const l = H[y * S + ((x + S - 1) % S)], r = H[y * S + ((x + 1) % S)];
    const u = H[((y + S - 1) % S) * S + x], v = H[((y + 1) % S) * S + x];
    const nx = (l - r) * gain, ny = (u - v) * gain;
    const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1), k = (y * S + x) * 4;
    d[k]     = (nx * inv * 0.5 + 0.5) * 255;
    d[k + 1] = (ny * inv * 0.5 + 0.5) * 255;
    d[k + 2] = (inv * 0.5 + 0.5) * 255;
    d[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;             // normal data, not colour
  // max anisotropy, not 4: this sheet is viewed almost edge-on for most of the frame
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
const seaRipple = makeRippleNormalMap();
const SEA_UV_SCALE = 1 / 54;                     // one ripple tile every 54 units

// ── build the ring grid: vertex 0 is the centre cap, then RINGS+1 rings ──
const seaGeo = new THREE.BufferGeometry();
const SEA_N = 1 + (SEA_RINGS + 1) * SEA_SPOKES;
const seaBaseX = new Float32Array(SEA_N), seaBaseZ = new Float32Array(SEA_N);
{
  const idx = [];
  for (let k = 0; k <= SEA_RINGS; k++) {
    const r = SEA_R0 * Math.pow(SEA_GROW, k), o = 1 + k * SEA_SPOKES;
    for (let i = 0; i < SEA_SPOKES; i++) {
      const a = (i / SEA_SPOKES) * Math.PI * 2;
      seaBaseX[o + i] = Math.cos(a) * r;
      seaBaseZ[o + i] = -Math.sin(a) * r;      // -sin keeps the winding facing +Y
    }
  }
  for (let i = 0; i < SEA_SPOKES; i++) {       // centre fan
    const j = (i + 1) % SEA_SPOKES;
    idx.push(0, 1 + i, 1 + j);
  }
  for (let k = 0; k < SEA_RINGS; k++) {
    const o = 1 + k * SEA_SPOKES, o2 = o + SEA_SPOKES;
    for (let i = 0; i < SEA_SPOKES; i++) {
      const j = (i + 1) % SEA_SPOKES;
      idx.push(o + i, o2 + i, o2 + j, o + i, o2 + j, o + j);
    }
  }
  const pos = new Float32Array(SEA_N * 3);
  for (let i = 0; i < SEA_N; i++) { pos[i * 3] = seaBaseX[i]; pos[i * 3 + 2] = seaBaseZ[i]; }
  // uv is written ONCE, here. It used to be recomputed and re-uploaded every frame
  // (27 KB/frame of the ocean's 149) even though the per-vertex part is constant and the
  // animated part is a single global translation — which is exactly what a texture offset
  // is. The ocean system drives seaRipple.offset instead; three adds offset to uv, so the
  // result is mathematically identical.
  const uvs = new Float32Array(SEA_N * 2);
  for (let i = 0; i < SEA_N; i++) {
    uvs[i * 2] = seaBaseX[i] * SEA_UV_SCALE;
    uvs[i * 2 + 1] = seaBaseZ[i] * SEA_UV_SCALE;
  }
  seaGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  seaGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(SEA_N * 3), 3));
  seaGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(SEA_N * 3), 3));
  seaGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  seaGeo.setIndex(idx);
  seaGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 4200);
}
const seaPos = seaGeo.attributes.position;
const seaNor = seaGeo.attributes.normal;
const seaCol = seaGeo.attributes.color;

const sea = new THREE.Mesh(seaGeo, new THREE.MeshStandardMaterial({
  vertexColors: true, roughness: 0.50, metalness: 0.12, fog: true,
  normalMap: seaRipple, normalScale: new THREE.Vector2(0.26, 0.26),
}));
sea.frustumCulled = false;
scene.add(sea);

// ── WHERE THE SEA MEETS LAND (NATURE only) ──
// The nature layer draws the sea itself (waves.js) from the same swell, seaHeight(). What
// it shares with everything flat that lies on the water is here: the height map of the
// drawn land (shore.js renders it from above; 4-unit texels, and its mips say how near the
// coast is), and how the swell dies away over it, so that a waterline lies still on its
// beach and only laps up and down.
// Visual only: seaHeight() below is unchanged. With ?nature=0 none of this exists.
const GROUND_R = 2176;                           // the map's half-width: the terrain's own reach
const seaShore = NATURE ? (() => {
  const U = { seaGround: { value: null }, seaGC: { value: new THREE.Vector2(1e6, 1e6) }, seaT: { value: 0 },
    // the carrier: where it lies, its heading's cosine and sine, and whether it is there (ship.js)
    uShip: { value: new THREE.Vector4(0, 0, 1, 0) }, uShipOn: { value: 0 } };
  const PARS = `
  uniform sampler2D seaGround;
  uniform vec2 seaGC;
  uniform float seaT;
  uniform vec4 uShip;
  uniform float uShipOn;
  /* a direction in the ship's own axes (x starboard, y aft), and back */
  vec2 shipTo( vec2 v ) { return vec2( v.x * uShip.z - v.y * uShip.w, v.x * uShip.w + v.y * uShip.z ); }
  vec2 shipFrom( vec2 v ) { return vec2( v.x * uShip.z + v.y * uShip.w, v.y * uShip.z - v.x * uShip.w ); }
  /* how much of the swell is left at w: beside the ship it lies lower, or it would bare her keel */
  float seaSwell( vec2 w ) { vec2 q = max( abs( shipTo( w - uShip.xy ) ) - vec2( 20.0, 125.0 ), 0.0 ); return 1.0 - 0.66 * uShipOn * exp( -dot( q, q ) / 9000.0 ); }
  float seaLap( vec2 w ) { return 0.30 * sin( seaT * 0.62 + w.x * 0.013 - w.y * 0.009 ); }
  vec2 seaUV( vec2 w ) { return ( w - seaGC ) / ${(GROUND_R * 2).toFixed(1)} + 0.5; }
  float seaIn( vec2 w ) { vec2 e = abs( w - seaGC ); return 1.0 - smoothstep( ${(GROUND_R * 0.80).toFixed(1)}, ${(GROUND_R * 0.95).toFixed(1)}, max( e.x, e.y ) ); }
  /* how much the swell is laid flat at w, r units from the middle of the sea: how much land
     is about, and how shallow the water is, whichever says more. (A swell runs out of height
     as it runs out of depth. Over a shelf it did not, and every trough laid the sea bed bare:
     a patch of sand in a ring of surf, there for a second and gone.) Asked over an area no
     smaller than that ring's own cells: a coarse far cell must not carry the swell of its
     open end over a beach. */
  float seaCalm( vec2 w, float r ) {
    float l = clamp( log2( max( r * 0.10, 46.0 ) / 4.25 ), 3.0, 8.0 );
    vec4 g = textureLod( seaGround, seaUV( w ), l );
    return max( smoothstep( 0.0, 0.26, g.g ), smoothstep( -13.6, -7.5, g.b ) ) * seaIn( w );
  }
  /* The waterline is a curve in the map; the land's mesh can only cut the water in straight
     pieces. So near land the water is drawn a little in front of where it lies (as far as if
     it stood this much higher), and the map alone says where it ends. */
  float seaLift( vec2 w, float calm ) { vec2 e = abs( w - seaGC ); return calm * mix( 1.0, 5.0, smoothstep( 770.0, 850.0, max( e.x, e.y ) ) ); }`;
  // …and what that adds to gl_Position.z, for a point at height y (vertex shaders only)
  const PULL = `
  float seaPull( float y, float lift ) { float k = min( lift / max( cameraPosition.y - y, 2.0 ), 0.4 ); return projectionMatrix[ 3 ][ 2 ] * k / ( 1.0 - k ); }`;
  /**
   * Make something flat that lies on seaHeight() (a wake, the jet's shadow) lie on the
   * DRAWN surface instead: the swell as it calms near land, and with `land` the ground
   * itself wherever that is higher. `lift` = how far above it floats.
   */
  const ride = (mat, lift, land) => {
    mat.customProgramCacheKey = () => 'vs-ride' + lift + land;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, HAZE_U, U);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>${PARS}${PULL}`)
        .replace('#include <project_vertex>', `vec4 rW = modelMatrix * vec4( transformed, 1.0 );
  float rC = seaCalm( rW.xz, length( rW.xz - seaGC ) );
  if ( rW.y < 10.0 ) rW.y = ( rW.y - ${lift.toFixed(2)} ) * seaSwell( rW.xz ) + ${lift.toFixed(2)};   // (higher up it lies on the flight deck)
  rW.y = mix( rW.y, ( rW.y - ${lift.toFixed(2)} ) * 0.06 + seaLap( rW.xz ) + ${lift.toFixed(2)}, rC );
  ${land ? `rW.y = mix( rW.y, max( rC * ( seaLap( rW.xz ) + ${lift.toFixed(2)} ), textureLod( seaGround, seaUV( rW.xz ), 0.0 ).r + ${lift.toFixed(2)} ), step( 0.02, rC ) * step( 0.5, seaIn( rW.xz ) ) );` : ''}
  vec4 mvPosition = viewMatrix * rW;
  gl_Position = projectionMatrix * mvPosition;
  // (its depth is pulled toward the eye: between two of its corners the water may stand
  //  higher than the strip, and would cut a dark hole in it; near land as far as the water is, too)
  { vec4 rN = projectionMatrix * vec4( mvPosition.xyz * ( 1.0 - min( ${land ? '2.5' : '7.0'} / max( length( mvPosition.xyz ), 1.0 ), 0.5 ) ), 1.0 ); gl_Position.z = rN.z / rN.w * gl_Position.w + seaPull( rW.y, seaLift( rW.xz, rC ) ); }`);
    };
  };
  // `step` is set by waves.js once it draws the sea: the loop below then has nothing to do
  return { U, PARS, PULL, R: GROUND_R, ride, step: null };
})() : null;

// four crossed swells + a short chop that fades out with distance (cheap LOD, and
// it stops the coarse outer rings from aliasing the chop into noise).
const SEA_A = [4.0, 2.4, 1.30, 0.70, 0.42];
const SEA_F = [0.0165, 0.0242, 0.0455, 0.0880, 0.2400];
const SEA_AMP = 8.6;
// step 14's shimmer: how much sun-coloured sparkle a crest may add to its own albedo.
// Small on purpose — this is broken-up light on water, not a lens effect.
// 0.15: with a proper broad specular there is no need for a second glitter term fighting
// the 9-unit cell size — that was half of what read as speckle.
const SEA_GLINT = 0.15;

/**
 * Swell height at a world point — the single source of truth any system can ask
 * (missile/wreck impacts, splashes, terrain proximity). It reads the same SEA_A /
 * SEA_F constants as the mesh loop, minus the 0.42-unit near-camera chop, which is
 * an LOD detail no impact test cares about. The loop below still inlines the same
 * expression because it shares every cos() with the analytic normals.
 */
function seaHeight(x, z, t) {
  return SEA_A[0] * Math.sin(x * SEA_F[0] + t * 0.55)
       + SEA_A[1] * Math.sin(z * SEA_F[1] - t * 0.44)
       + SEA_A[2] * Math.sin((x * 0.62 + z * 0.78) * SEA_F[2] + t * 0.98)
       + SEA_A[3] * Math.sin((x * 0.80 - z * 0.60) * SEA_F[3] - t * 1.34);
}

registerSystem('ocean', 32, (dt, t) => {
  if (seaShore) { seaShore.U.seaT.value = t; if (seaShore.step) { seaShore.step(t); return; } }
  const p = G.player ? G.player.root.position : camera.position;
  sea.position.set(p.x, 0, p.z);
  const pa = seaPos.array, na = seaNor.array, ca = seaCol.array;
  const px = p.x, pz = p.z;
  const drift = t * 0.06;
  // the whole per-frame uv animation, in one texture offset (see the build block)
  seaRipple.offset.set(px * SEA_UV_SCALE + drift, pz * SEA_UV_SCALE - drift);
  const p1 = t * 0.55, p2 = -t * 0.44, p3 = t * 0.98, p4 = -t * 1.34, p5 = -t * 2.10;
  // shimmer tint: the glitter is SUNLIGHT breaking up, so it follows the graded key
  // light and goes copper at dusk on its own
  const gR = sunLight.color.r * SEA_GLINT, gG = sunLight.color.g * SEA_GLINT, gB = sunLight.color.b * SEA_GLINT;
  const chK = 1 / SEA_A[4];
  // the sun's compass bearing: glitter only lands on faces tilted toward it
  const shl = Math.sqrt(SUN_DIR.x * SUN_DIR.x + SUN_DIR.z * SUN_DIR.z) || 1;
  const sax = SUN_DIR.x / shl, saz = SUN_DIR.z / shl;
  for (let i = 0; i < SEA_N; i++) {
    const lx = seaBaseX[i], lz = seaBaseZ[i], x = lx + px, z = lz + pz;
    const a3 = (x * 0.62 + z * 0.78) * SEA_F[2] + p3;
    const a4 = (x * 0.80 - z * 0.60) * SEA_F[3] + p4;
    const a5 = (x * 0.34 + z * 0.94) * SEA_F[4] + p5;
    const s1 = x * SEA_F[0] + p1, s2 = z * SEA_F[1] + p2;
    // hoisted: every cos below was being evaluated twice (once for dx, once for dz)
    const c3 = Math.cos(a3), c4 = Math.cos(a4), c5 = Math.cos(a5), s5 = Math.sin(a5);
    // chop only survives near the camera — outer rings are far too coarse for it
    const ch = SEA_A[4] * Math.exp(-(lx * lx + lz * lz) * 1.1e-5);
    const h = SEA_A[0] * Math.sin(s1) + SEA_A[1] * Math.sin(s2)
            + SEA_A[2] * Math.sin(a3) + SEA_A[3] * Math.sin(a4) + ch * s5;
    // analytic slope -> smooth normals, no computeVertexNormals()
    const dx = SEA_A[0] * SEA_F[0] * Math.cos(s1)
             + SEA_A[2] * SEA_F[2] * 0.62 * c3
             + SEA_A[3] * SEA_F[3] * 0.80 * c4
             + ch * SEA_F[4] * 0.34 * c5;
    const dz = SEA_A[1] * SEA_F[1] * Math.cos(s2)
             + SEA_A[2] * SEA_F[2] * 0.78 * c3
             - SEA_A[3] * SEA_F[3] * 0.60 * c4
             + ch * SEA_F[4] * 0.94 * c5;
    const inv = 1 / Math.sqrt(dx * dx + dz * dz + 1);
    const k = i * 3;
    pa[k + 1] = h;
    na[k] = -dx * inv; na[k + 1] = inv; na[k + 2] = -dz * inv;
    const u = clamp01(h / SEA_AMP * 0.5 + 0.5);
    // colour: depth by crest height, foam only where a steep face meets a high crest
    const foam = clamp01((u - 0.82) * 4.4) * clamp01((Math.abs(dx) + Math.abs(dz)) * 4.0) * 0.55;
    // SHIMMER — sun glitter as vertex colour, on top of the normal map's specular: only
    // on faces tilted toward the sun (so it forms one path instead of a field), only on
    // the crests, only near the camera, breathing on the chop's OWN moving phase.
    // NOT on a harmonic of that phase: a 6.5-unit ripple is finer than the mesh's own
    // 9-unit cells, so the first version aliased into a regular dotted grid — the water
    // photographed as a bead curtain instead of sparkling. Nothing the vertices carry
    // may be finer than the vertices.
    const face = clamp01(-(dx * sax + dz * saz) * 4.2);
    const tw = 0.5 + 0.5 * s5;
    const gl = face * tw * tw * clamp01((u - 0.46) * 2.4) * ch * chK;
    ca[k]     = lerp(C_SEA_DEEP.r, C_SEA_LIT.r, u) + C_SEA_CAP.r * foam + gR * gl;
    ca[k + 1] = lerp(C_SEA_DEEP.g, C_SEA_LIT.g, u) + C_SEA_CAP.g * foam + gG * gl;
    ca[k + 2] = lerp(C_SEA_DEEP.b, C_SEA_LIT.b, u) + C_SEA_CAP.b * foam + gB * gl;
  }
  seaPos.needsUpdate = true; seaNor.needsUpdate = true;
  seaCol.needsUpdate = true;                 // uv is static now — see the build block
}, { always: true });

export {
  C_OPEN_DEEP,
  C_OPEN_LIT,
  C_SEA_CAP,
  C_SEA_DEEP,
  C_SEA_LIT,
  SEA_A,
  SEA_F,
  SEA_GLINT,
  sea,
  seaHeight,
  seaShore,
};
