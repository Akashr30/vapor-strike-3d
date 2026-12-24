// VAPOR STRIKE — src/world/trees.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { clamp01, smoothstep } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { FOREST_E1, NATURE, TREELINE, forestDensity, natHash, natNoiseRot, natQuiet } from './nature.js';
import { ISL_N, ISL_VIS, islMat, islRenderedY, islSlopeAt, islands } from './world.js';
import { TER_C, TER_CC, TER_FADE0, TER_NI, TER_NO, TER_R, _terOX, _terOZ, terGorge, terRenderedY, terSlopeAt, terrainElev } from './terrain.js';
import { RV_LEVEL, rvMesh } from './rivers.js';
import { carrier } from './carrier.js';

// ══════════════════════════════════════════════════════════════
// SECTION: FORESTS — stands of low-poly trees, river banks and rocks  (order 36)
//
// Part of the NATURE layer: visual only. Nothing here is solid, lockable or read by
// gameplay, and with ?nature=0 this module creates nothing at all.
//
//  • STANDS, NOT ORCHARDS. nature.js forestDensity() draws the stands (wide cores at
//    1, ragged margins); here a ~45-unit clump noise and ~130-unit glades break each
//    one into groves and openings, the jitter covers the WHOLE lattice cell (no rows),
//    and dense cores get a second, offset lattice of infill. Age follows the stand:
//    big old trees in the core, young ones at the margins and in the glades; crowns
//    widen with density so a core closes into one canopy over its dark forest floor.
//    Species come in stands too (a sharpened ~330-unit mix noise), with mixed seams.
//  • PLACEMENT IS A PURE FUNCTION OF THE WORLD POINT. Candidates sit on jittered
//    lattices keyed on integer cells (natHash), so a spot always grows the same tree.
//  • THREE LAYERS of buckets in toroidal tables around the terrain's snap origin:
//    OLD (272-unit buckets, the emergent big trees, out to 2750 — where islands stop
//    reading), STAND (136-unit buckets: a 34-unit lattice to 1650 and a 17-unit one
//    to 1000) and NEAR (136-unit buckets: the core infill and the ground cover —
//    boulders, reeds, river-bank scrub — inside ~540). A bucket gains a tier at a
//    time, nearest first, under a per-frame candidate budget.
//  • NO POP, BY CONSTRUCTION. Every fade is a function of DISTANCE in the vertex
//    shader: each tier dissolves out (screen-door dither, per-tree jittered radius)
//    before its bucket is ever dropped, and a full tree cross-fades into its cheap
//    far version (LITE: a 4/6-triangle spire or crown) between ~360 and ~490 units.
//    Coming or going looks the same. CPU presence radii always exceed the shader's
//    by a bucket's half-diagonal plus hysteresis, so a tree is added and removed only
//    while it is invisible. A tree that does arrive late (a teleport, an island
//    recycling) fades in over 0.9 s instead of popping.
//  • ONE DRAW CALL PER SPECIES MESH, 9 meshes (empty ones are hidden). Instances are
//    three vec4 attributes (position+height, width/yaw/lean/birth, tint+fade radius)
//    on an InstancedBufferGeometry: a clipmap re-snap rewrites one vec4 per tree whose
//    drawn ground actually moved (a re-read that lands where it was is not re-sent), an
//    add or a swap-remove three, and each attribute uploads only its own touched
//    instances (coalesced update ranges) — nothing is re-sent every frame.
//  • TREES STAND ON THE VISIBLE MESH: terrain.js terRenderedY() (the drawn triangle,
//    stitch and rim fade), re-read whenever the clipmap re-snaps — only for buckets
//    whose drawn surface can have changed — and world.js islRenderedY() on islands.
//  • The BIOME is decided on the true field, never the clipmap: forestDensity() fed
//    the SHARED slope (terSlopeAt / islSlopeAt), the same number the ground painter
//    uses, so a stand stands on forest floor.
//  • THE RIVER STAYS CLEAR: in the gorge, a plant shows only where the river's own
//    DRAWN sheet (rivers.js rvMesh, on the terrain's lattice) leaves its ground dry by
//    TR_RIV_SHOW — the same wet cells the player sees, re-read whenever the river
//    rewrites itself, so it follows the river wherever its owner moves it. If that
//    sheet is ever unreadable, the fallback is RV_LEVEL (the river's highest water
//    line) + TR_RIV_DRY. The bars and outer floor get scrub, reeds, low willows and
//    rocks; the wall toes get the bank's trees.
//
// Two traps this file works around:
//  1. three.js stamps a UUID on every Object3D / Material / BufferGeometry it makes,
//     drawn from Math.random() — four draws each. Construction runs inside nature.js
//     natQuiet(); nothing THREE is made after boot.
//  2. renderer.info counts EVERY instance as drawn, so the triangle cost is the live
//     instance count times the species' triangles. A hard budget (TR_TRI_BUDGET)
//     caps it whatever the terrain throws at us.
// ══════════════════════════════════════════════════════════════
const K_OLD = 0, K_MID = 1, K_STAND = 2, K_CORE = 3, K_GROUND = 4;
// LOD: the full tree dissolves into its LITE version between TR_N0 and TR_N0 + TR_NB
// (+ up to TR_NJ of per-tree jitter) — the shader's numbers, mirrored for presence
const TR_N0 = 360, TR_NJ = 80, TR_NB = 50;
const TR_PAD = 30;                       // presence margin past the shader's radius
const TR_HYST = 110;                     // …and the extra a bucket keeps before it drops
/**
 * Layers: bucket side (world units), table side (power of two), window (buckets either
 * side of the snap origin), and tiers {n: candidates per bucket side, kind, R: the
 * shader's outer fade radius, salt}. Tier t of a bucket is present while the bucket
 * centre is within R + half-diagonal + TR_PAD of the camera (altitude at half weight).
 */
const LAYERS = [
  { cell: 272, tbl: 32, win: 12, tiers: [{ n: 4, kind: K_OLD, R: 2750, salt: 31 }] },
  { cell: 136, tbl: 32, win: 14, tiers: [{ n: 4, kind: K_MID, R: 1650, salt: 39 },
    { n: 8, kind: K_STAND, R: 1000, salt: 47 }] },
  { cell: 136, tbl: 16, win: 6, tiers: [{ n: 8, kind: K_CORE, R: TR_N0 + TR_NJ + TR_NB, salt: 55 },
    { n: 8, kind: K_GROUND, R: 540, salt: 63 }] },
];
const TR_ALT_W = 0.5;
// the mainland's drawn land sinks into the haze from 0.80 of TER_R (Chebyshev, round
// the snap origin): its trees are gone before that, while island trees carry on to
// just short of where islCull stops drawing islands
const TR_MAIN_R = 0.80 * TER_R - 60;
const TR_ISL_R = ISL_VIS - 50;
const TR_TRI_BUDGET = 92000;             // hard cap on instanced triangles, all meshes
const TR_EVAL = 520;                     // candidate evaluations per frame (bounded refill)
const TR_WORK = 8;                       // buckets considered per frame, nearest first
const TR_JUMP = 700;                     // camera moved this far in a frame → re-centre
const TR_SYNC = 650;                     // …and buckets this near fill at once, unfaded
const TR_FADE_IN = 0.9;                  // s for a late arrival to dissolve in
const TR_DRY = 9.5;                      // above the +8.6 wave crests, or trunks wade
const TR_SEA_HIDE = 1.5;                 // …but a DRAWN base only hides under this
const TR_CV_CLEAR = 240;                 // no trees this close to the carrier
const TR_RIV_G = 0.30;                   // terGorge above this is the river's domain
const TR_RIV_LOW = RV_LEVEL - 9;         // …where only ground above this is ever planted
const TR_RIV_DRY = 2.6;                  // without a readable sheet: this far above RV_LEVEL
const TR_RIV_SHOW = 0.7;                 // a base this close over the drawn water hides
const TR_RIV_FAR_M = 0.2;                // far ring: ribbon coverage above this hides a base
// the clipmap's geometry, for deciding which buckets a re-snap can have changed
const TR_FINE_H = TER_NI * TER_C * 0.5;  // fine ring half-span (816)
const TR_RIM = TER_FADE0 * TER_R;        // terBuild's rim fade starts here
const TR_TAU = Math.PI * 2;

// species meshes. LITE species are the far versions of conifer / broadleaf.
const SP_CONIFER = 0, SP_BROAD = 1, SP_PALM = 2, SP_BUSH = 3, SP_SNAG = 4;
const SP_ROCK = 5, SP_REED = 6, SP_CON_LITE = 7, SP_BROAD_LITE = 8;
const SP_LITE = [SP_CON_LITE, SP_BROAD_LITE, -1, -1, -1, -1, -1];
const ROLE_FULL = 0, ROLE_LITE = 1, ROLE_SOLO = 2;
const B_INSTANT = -1e4, B_SWAP = -2e4;   // instAdd birth codes (see there)

// ─────────────────────── palette ───────────────────────
// Deep, varied greens that sit ON the forest floor world.js paints under a stand
// (C_NAT_FOREST #2e4425 … #465c2c): a lit crown top lands near the floor's tone, the
// rest of the crown is darker — a canopy is darker than meadow, never lime.
const C_TRUNK = new THREE.Color('#3f3226');
const C_PALM_TRUNK = new THREE.Color('#6e5e48');
const C_CONIFER = new THREE.Color('#223f2a');
const C_CONIFER_TIP = new THREE.Color('#3a5734');
const C_BROAD = new THREE.Color('#33481f');
const C_BROAD_TOP = new THREE.Color('#4b6030');
const C_FROND = new THREE.Color('#4a6630');
const C_BUSH = new THREE.Color('#354a24');
const C_SNAG = new THREE.Color('#6d6252');
const C_ROCK = new THREE.Color('#77726a');
const C_ROCK_TOP = new THREE.Color('#9a948a');
const C_REED = new THREE.Color('#3a4a22');
const C_REED_TIP = new THREE.Color('#7c7a44');
// the forest floor's mid tone (world.js C_NAT_FOREST/2): far crowns merge toward it
const C_FLOOR = new THREE.Color('#3a5029');

let _gp, _gc;                            // builder scratch: positions / colours
function gTri(ax, ay, az, bx, by, bz, cx, cy, cz, ca, ka, cb, kb, cc, kc) {
  _gp.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  _gc.push(ca.r * ka, ca.g * ka, ca.b * ka, cb.r * kb, cb.g * kb, cb.b * kb,
    cc.r * kc, cc.g * kc, cc.b * kc);
}
/** n-sided prism (sides only) from (x0,y0,z0) r0 to (x1,y1,z1) r1. */
function gPrism(n, x0, y0, z0, r0, x1, y1, z1, r1, col, k0, k1, rot = 0) {
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * TR_TAU, b = rot + ((i + 1) / n) * TR_TAU;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    if (r1 > 0) {
      gTri(x0 + ca * r0, y0, z0 + sa * r0, x1 + ca * r1, y1, z1 + sa * r1, x1 + cb * r1, y1, z1 + sb * r1,
        col, k0, col, k1, col, k1);
    }
    gTri(x0 + ca * r0, y0, z0 + sa * r0, x1 + cb * r1, y1, z1 + sb * r1, x0 + cb * r0, y0, z0 + sb * r0,
      col, k0, col, k1, col, k0);
  }
}
/** open cone: base ring at yb (radius r), apex at ya. */
function gCone(n, yb, ya, r, rot, col, tip, kb, kt) {
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * TR_TAU, b = rot + ((i + 1) / n) * TR_TAU;
    gTri(Math.cos(a) * r, yb, Math.sin(a) * r, 0, ya, 0, Math.cos(b) * r, yb, Math.sin(b) * r,
      col, kb, tip, kt, col, kb);
  }
}
/** Unit-height geometry from the scratch buffers; the instance attributes place it. */
function gFinish() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(_gp, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(_gc, 3));
  // flatShading takes its normal from screen derivatives (like the terrain), so no
  // normal attribute; the bounds are never used (frustumCulled is off)
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  return g;
}

// Unit height (base at 0, top near 1); the instance attributes scale to world size.
// The trunk runs 0.15 BELOW the base so a tree on a slope is planted, never perched.
// Vertex colours are LINEAR (THREE.Color converts the hex), darkened toward the
// bottom of every crown — there are no shadow maps, and this baked self-shadow is
// what stops a stand of trees reading as cut-out paper.
function geoConifer() {
  _gp = []; _gc = [];
  gPrism(3, 0, -0.15, 0, 0.05, 0, 0.2, 0, 0.035, C_TRUNK, 0.7, 0.9);
  // three stacked tiers, each rotated half a facet so the silhouette is jagged
  gCone(5, 0.12, 0.60, 0.36, 0.0, C_CONIFER, C_CONIFER_TIP, 0.55, 0.95);
  gCone(5, 0.36, 0.82, 0.27, 0.63, C_CONIFER, C_CONIFER_TIP, 0.62, 1.0);
  gCone(5, 0.59, 1.00, 0.17, 1.26, C_CONIFER, C_CONIFER_TIP, 0.70, 1.05);
  return gFinish();
}
function geoBroad() {
  _gp = []; _gc = [];
  gPrism(3, 0, -0.15, 0, 0.06, 0, 0.42, 0, 0.04, C_TRUNK, 0.7, 0.9);
  // an icosahedron crown with lattice-hashed dents: round, but never a ball
  const t = (1 + Math.sqrt(5)) / 2;
  const V = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  const F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4],
    [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const P = V.map((v, i) => {
    const l = Math.hypot(v[0], v[1], v[2]), j = 0.86 + 0.26 * natHash(i, 3, 701);
    return [v[0] / l * 0.42 * j, 0.63 + v[1] / l * 0.34 * j, v[2] / l * 0.42 * j];
  });
  const sh = (y) => 0.48 + 0.52 * clamp01((y - 0.30) / 0.66);     // dark underside → lit top
  for (const f of F) {
    const a = P[f[0]], b = P[f[1]], c = P[f[2]];
    const ca = a[1] > 0.78 ? C_BROAD_TOP : C_BROAD, cb = b[1] > 0.78 ? C_BROAD_TOP : C_BROAD;
    const cc = c[1] > 0.78 ? C_BROAD_TOP : C_BROAD;
    gTri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], ca, sh(a[1]), cb, sh(b[1]), cc, sh(c[1]));
  }
  return gFinish();
}
function geoPalm() {
  _gp = []; _gc = [];
  // a curved trunk in two leaning segments, top at (0.22, 0.95)
  gPrism(3, 0, -0.15, 0, 0.045, 0.07, 0.48, 0, 0.034, C_PALM_TRUNK, 0.75, 0.9);
  gPrism(3, 0.07, 0.48, 0, 0.034, 0.22, 0.93, 0, 0.026, C_PALM_TRUNK, 0.9, 1.0);
  const tx = 0.22, ty = 0.95;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TR_TAU + 0.3, dx = Math.cos(a), dz = Math.sin(a), px = -dz, pz = dx;
    const L = 0.44 + 0.08 * natHash(i, 1, 702);
    const mx = tx + dx * L * 0.5, my = ty + 0.07, mz = dz * L * 0.5;
    const ex = tx + dx * L, ey = ty - 0.20, ez = dz * L, w = 0.085;
    // one blade = two triangles meeting at the mid rib: it droops like a frond
    gTri(tx, ty, 0, mx + px * w, my, mz + pz * w, mx - px * w, my, mz - pz * w,
      C_FROND, 0.7, C_FROND, 1.0, C_FROND, 1.0);
    gTri(mx + px * w, my, mz + pz * w, ex, ey, ez, mx - px * w, my, mz - pz * w,
      C_FROND, 1.0, C_FROND, 0.85, C_FROND, 1.0);
  }
  return gFinish();
}
/** A low dented dome: a buried ring, a narrower one above it turned half a facet, a cap. */
function geoDome(n, col, top, rLo, yLo, rUp, yUp, yTop, salt, kLo, kUp, kTop) {
  _gp = []; _gc = [];
  const lo = [], up = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TR_TAU, b = a + TR_TAU / (2 * n);
    const j = 0.85 + 0.3 * natHash(i, 2, salt), k = 0.85 + 0.3 * natHash(i, 5, salt);
    lo.push([Math.cos(a) * rLo * j, yLo, Math.sin(a) * rLo * j]);
    up.push([Math.cos(b) * rUp * k, yUp + 0.1 * natHash(i, 7, salt), Math.sin(b) * rUp * k]);
  }
  const tp = [0.05, yTop, -0.03];
  for (let i = 0; i < n; i++) {
    const a = lo[i], b = lo[(i + 1) % n], c = up[i], d = up[(i + 1) % n];
    gTri(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2], col, kLo, col, kUp, col, kLo);
    gTri(b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2], col, kLo, col, kUp, col, kUp);
    gTri(c[0], c[1], c[2], tp[0], tp[1], tp[2], d[0], d[1], d[2], top, kUp, top, kTop, top, kUp);
  }
  return gFinish();
}
function geoBush() {
  // a pointed octahedron read as a field of green tents; this is a dented dome
  return geoDome(5, C_BUSH, C_BUSH, 0.62, -0.12, 0.46, 0.55, 0.92, 703, 0.5, 0.92, 1.08);
}
function geoRock() {
  // a boulder: squat, four-sided, a third of it under the ground
  return geoDome(4, C_ROCK, C_ROCK_TOP, 0.62, -0.30, 0.50, 0.40, 0.72, 704, 0.55, 0.9, 1.05);
}
function geoSnag() {
  _gp = []; _gc = [];
  // a dead, bleached trunk and two broken limbs: three thin tapering pyramids
  gPrism(3, 0, -0.15, 0, 0.05, 0.02, 1.0, 0, 0, C_SNAG, 0.65, 1.0);
  gPrism(3, 0, 0.48, 0, 0.022, 0.26, 0.80, 0.05, 0, C_SNAG, 0.8, 1.0, 0.4);
  gPrism(3, 0.01, 0.64, 0, 0.018, -0.20, 0.90, -0.07, 0, C_SNAG, 0.8, 1.0, 1.1);
  return gFinish();
}
function geoReed() {
  _gp = []; _gc = [];
  // a tuft of five thin leaning blades, green at the root and straw at the tips
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TR_TAU + 0.4 * natHash(i, 1, 705), l = 0.10 + 0.22 * natHash(i, 2, 705);
    const bx = Math.cos(a) * 0.10, bz = Math.sin(a) * 0.10, w = 0.035;
    const tx = Math.cos(a) * (0.10 + l), tz = Math.sin(a) * (0.10 + l), ty = 0.75 + 0.25 * natHash(i, 3, 705);
    gTri(bx - bz * w * 8, -0.1, bz + bx * w * 8, tx, ty, tz, bx + bz * w * 8, -0.1, bz - bx * w * 8,
      C_REED, 0.7, C_REED_TIP, 1.0, C_REED, 0.7);
  }
  return gFinish();
}
// the far versions — cheap, closed from above, no trunk
function geoConLite() {
  _gp = []; _gc = [];
  gCone(4, 0.10, 1.0, 0.37, 0.4, C_CONIFER, C_CONIFER_TIP, 0.72, 1.05);
  return gFinish();
}
function geoBroadLite() {
  _gp = []; _gc = [];
  // a triangular bipyramid: a lit top and a dark underside, round enough at range
  const yb = 0.30, ym = 0.64, yt = 0.98, r = 0.46;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TR_TAU + 0.2, b = ((i + 1) / 3) * TR_TAU + 0.2;
    const ax = Math.cos(a) * r, az = Math.sin(a) * r, bx = Math.cos(b) * r, bz = Math.sin(b) * r;
    gTri(ax, ym, az, 0, yt, 0, bx, ym, bz, C_BROAD, 0.85, C_BROAD_TOP, 1.0, C_BROAD, 0.85);
    gTri(ax, ym, az, bx, ym, bz, 0, yb, 0, C_BROAD, 0.85, C_BROAD, 0.85, C_BROAD, 0.5);
  }
  return gFinish();
}

// ─────────────────────── the tree material (one shader, three roles) ───────────────────────
// Instance attributes: aA = (x, base y, z, height), aB = (crown width, yaw, lean, birth
// time), aC = (tint r, g, b, outer fade radius). The vertex shader builds the tree,
// and works out how much of it is there: the tier's outer fade (each tree's own radius
// jittered inside the band), the LOD cross-fade, and the late-arrival fade-in. The
// fragment shader turns that into a screen-door dither — FULL and LITE use
// complementary thresholds, so a tree's two versions never both drop a pixel.
const TR_U = { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 },
  uFloor: { value: new THREE.Color() } };
const TR_VERT_PARS = `
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
uniform vec3 uCam;
uniform float uTime;
uniform vec3 uFloor;
varying vec2 vTrF;`;
const TR_VERT = `
vec3 transformed = vec3( position );
vec3 trQ = aA.xyz - uCam; trQ.y *= ${TR_ALT_W.toFixed(2)};
float trD = length( trQ );
float trR = fract( aB.y * 13.7 );
#if TR_ROLE == 1
// fewer, bigger trees with distance: as each tier thins out, the survivors grow (wider
// faster than taller), so the canopy's cover holds while its count falls
float trG = smoothstep( 750.0, 1050.0, trD ) + smoothstep( 1350.0, 1700.0, trD );
float trW = aB.x * ( 1.0 + 0.45 * trG + 0.25 * smoothstep( 2000.0, 2700.0, trD ) );
float trH = aA.w * ( 1.0 + 0.16 * trG );
#else
float trW = aB.x, trH = aA.w;
#endif
transformed.xz *= trW;
transformed.y *= trH;
float trC = cos( aB.y ), trS = sin( aB.y );
transformed.xz = vec2( trC * transformed.x - trS * transformed.z, trS * transformed.x + trC * transformed.z );
float trL = aB.y * 3.0 + 1.0;
transformed.xz += transformed.y * aB.z * vec2( cos( trL ), sin( trL ) );
transformed += aA.xyz;
float trF = 0.18 * aC.w, trE = aC.w - trF * 0.7 * trR;
float trA = ( 1.0 - smoothstep( trE - 0.3 * trF, trE, trD ) ) * clamp( ( uTime - aB.w ) / ${TR_FADE_IN.toFixed(2)}, 0.0, 1.0 );
float trN = ${TR_N0.toFixed(1)} + ${TR_NJ.toFixed(1)} * trR;
vTrF = vec2( trA, smoothstep( trN, trN + ${TR_NB.toFixed(1)}, trD ) );
vColor.rgb *= aC.rgb;
vColor.rgb = mix( vColor.rgb, uFloor, 0.5 * smoothstep( 350.0, 1700.0, trD ) );`;
const TR_FRAG = `
#include <clipping_planes_fragment>
{
  float trB = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
  if ( vTrF.x <= trB ) discard;
#if TR_ROLE == 0
  if ( vTrF.y >= 1.0 - trB ) discard;
#elif TR_ROLE == 1
  if ( vTrF.y < 1.0 - trB ) discard;
#endif
}`;
function treeMaterial(role) {
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0,
    // open cones and single-sided fronds: the inside of a tier, seen from under a
    // canyon rim, must still be foliage and not a hole. The far LITE shapes are only
    // ever seen from outside.
    side: role === ROLE_LITE ? THREE.FrontSide : THREE.DoubleSide,
  });
  m.defines.TR_ROLE = role;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, TR_U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + TR_VERT_PARS)
      .replace('#include <begin_vertex>', TR_VERT);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vTrF;')
      .replace('#include <clipping_planes_fragment>', TR_FRAG);
  };
  m.customProgramCacheKey = () => 'trees' + role;
  return m;
}

// ─────────────────────── state (allocated only when NATURE is on) ───────────────────────
let MATS = [];
const SPECIES = [];   // { mesh, geo, A, B, C (Float32Array), owner, count, cap, tris, d*/n*/st*: dirty lists per attribute }
// records: one per lattice candidate, layer-major then slot-major, so a candidate's
// record id is fixed. recD / recL: its FULL and LITE instance index (-1 = none).
let recX, recY, recZ, recIY, recH, recW, recRY, recLean, recCol, recFR, recD, recL, recSp, recIsl, recFl;
let triUsed = 0, _stamp = 1;
let islSX, islSZ, islSR, islSRot, islSSx, islSLive;
let _lastOX = 1e9, _lastOZ = 1e9, _camX = 1e9, _camZ = 1e9;
const workL = new Int32Array(TR_WORK), workS = new Int32Array(TR_WORK), workD = new Float32Array(TR_WORK);
let workN = 0;
let _isN = -1;                           // slotIslY output: which island won
const FL_RIVER = 1;                      // record flag: stands in the river's domain

// ─────────────────────── ground under a tree ───────────────────────
/**
 * Which drawn surface covers bucket (bx, bz) of layer L under the current clipmap: 1 =
 * wholly in the fine ring's interior (raw lattice heights, the same triangles whatever
 * the snap), 2 = wholly in the coarse ring clear of the hole and of the rim fade
 * (likewise), -1 = anything that moves with the snap origin — it touches the stitched
 * seam row, spans both rings or reaches the sinking rim — and is re-read on every
 * re-snap. A bucket whose key changes is re-read too (it moved from one ring to the other).
 */
function slotKeyFor(L, bx, bz) {
  const x0 = bx * L.cell - _terOX, x1 = x0 + L.cell;
  const z0 = bz * L.cell - _terOZ, z1 = z0 + L.cell;
  const fi = TR_FINE_H - TER_C;              // the seam row's quads start here
  if (x0 >= -fi && x1 <= fi && z0 >= -fi && z1 <= fi) return 1;
  const outside = x1 <= -TR_FINE_H || x0 >= TR_FINE_H || z1 <= -TR_FINE_H || z0 >= TR_FINE_H;
  const m = Math.max(Math.abs(x0), Math.abs(x1), Math.abs(z0), Math.abs(z1));
  return outside && m <= TR_RIM - TER_CC ? 2 : -1;     // (a quad reaches one cell past)
}

/** Does island n's footprint touch bucket (bx, bz) of layer L? */
function islTouches(L, n, bx, bz) {
  const o = islands[n];
  if (!o.live) return false;
  const dx = (bx + 0.5) * L.cell - o.x, dz = (bz + 0.5) * L.cell - o.z;
  const rr = o.R * 2.0 + L.cell * 0.72;
  return dx * dx + dz * dz < rr * rr;
}

/** Highest island surface at a point among slot s's islands (-1e9 = none). */
function slotIslY(L, s, x, z) {
  const mask = L.isl[s];
  let best = -1e9;
  _isN = -1;
  if (!mask) return best;
  for (let k = 0; k < ISL_N; k++) {
    if (!(mask & (1 << k))) continue;
    const y = islRenderedY(k, x, z);
    if (y > best && y >= 0) { best = y; _isN = k; }
  }
  return best;
}

/** Visible ground under record r: whichever surface the renderer draws on top. */
function recGround(r) {
  const m = terRenderedY(recX[r], recZ[r]);
  return recIY[r] > m ? recIY[r] : m;
}

// ─────────────────────── the river's drawn water ───────────────────────
const TR_FV = (TER_NI + 1) * (TER_NI + 1);
let rvPosA = null, rvDatA = null, _rvVer = -1;
/**
 * Highest drawn water around (x, z): the river sheet's water line at any wet corner
 * of the lattice quad covering the point (the sheet is the terrain's own two rings
 * around rvMesh.position), or -1e9 where it draws none.
 */
function rvWaterY(x, z) {
  if (!rvPosA || !rvMesh.visible) return -1e9;
  const ox = rvMesh.position.x, oz = rvMesh.position.z;
  let n1, q;
  const fi = (x - ox) / TER_C + TER_NI * 0.5, fj = (z - oz) / TER_C + TER_NI * 0.5;
  if (fi >= 0 && fj >= 0 && fi < TER_NI && fj < TER_NI) {
    n1 = TER_NI + 1; q = Math.floor(fj) * n1 + Math.floor(fi);
  } else {
    const gi = (x - ox) / TER_CC + TER_NO * 0.5, gj = (z - oz) / TER_CC + TER_NO * 0.5;
    if (!(gi >= 0 && gj >= 0 && gi < TER_NO && gj < TER_NO)) return -1e9;
    n1 = TER_NO + 1; q = TR_FV + Math.floor(gj) * n1 + Math.floor(gi);
    // the far ring's ribbon is DRAPED a fixed height over the drawn bed across every
    // quad it touches (rivers.js RV_DRAPE), so a corner water line means nothing there:
    // what decides is how opaque the ribbon is at the point — its coverage, lerped
    // across the quad. Where it clearly shows, the water is over anything on the bed.
    const u = gi - Math.floor(gi), v = gj - Math.floor(gj), D = rvDatA;
    const m = (D[q * 4 + 1] * (1 - u) + D[(q + 1) * 4 + 1] * u) * (1 - v)
            + (D[(q + n1) * 4 + 1] * (1 - u) + D[(q + n1 + 1) * 4 + 1] * u) * v;
    return m > TR_RIV_FAR_M ? 1e9 : -1e9;
  }
  let w = -1e9;
  for (const c of [q, q + 1, q + n1, q + n1 + 1]) {
    if (rvDatA[c * 4 + 1] > 0 && rvDatA[c * 4] > -0.25 && rvPosA[c * 3 + 1] > w) w = rvPosA[c * 3 + 1];
  }
  return w;
}

// ─────────────────────── instances ───────────────────────
// one dirty list per attribute: a re-placed tree sends only aA, a late arrival's birth
// time only aB; aC (tint, fade radius) changes only when an instance is added or moved
function dirtyA(S, i) { if (S.stA[i] !== _stamp) { S.stA[i] = _stamp; S.dA[S.nA++] = i; } }
function dirtyB(S, i) { if (S.stB[i] !== _stamp) { S.stB[i] = _stamp; S.dB[S.nB++] = i; } }
function dirtyC(S, i) { if (S.stC[i] !== _stamp) { S.stC[i] = _stamp; S.dC[S.nC++] = i; } }

/** Write record r's placement (aA) into instance i of S. */
function instPlace(S, i, r) {
  let h = recH[r];
  // a tree whose drawn ground went under the sea (a coarse-ring facet on a coast can
  // drop below the waterline; at that range a wading trunk does not read, so only a
  // clearly drowned one goes) or into the river hides — and one that comes back out
  // dissolves in again instead of popping
  if (recY[r] < TR_SEA_HIDE) h = 0;
  else if (recFl[r] & FL_RIVER) {
    const w = rvPosA ? rvWaterY(recX[r], recZ[r]) : RV_LEVEL + TR_RIV_DRY;
    if (recY[r] < w + TR_RIV_SHOW) h = 0;
  }
  const k = i * 4;
  if (h > 0 && S.A[k + 3] <= 0 && S.owner[i] === r) { S.B[k + 3] = G.realTime; dirtyB(S, i); }
  // (a re-read that lands on the same drawn ground is not sent again)
  const y = Math.fround(recY[r] - 0.4), hf = Math.fround(h);
  if (S.A[k] === recX[r] && S.A[k + 1] === y && S.A[k + 2] === recZ[r] && S.A[k + 3] === hf) return;
  S.A[k] = recX[r]; S.A[k + 1] = y; S.A[k + 2] = recZ[r]; S.A[k + 3] = hf;
  dirtyA(S, i);
}
/**
 * Would instance (record r, in a mesh of `role`) show right now — inside its tier's
 * fade and on its side of the LOD cross-fade, as the shader works it out (with the
 * per-tree jitter at its widest)? An instance that would must dissolve in, not pop.
 */
function instVisible(r, role) {
  const c = camera.position, dx = recX[r] - c.x, dy = (recY[r] - c.y) * TR_ALT_W, dz = recZ[r] - c.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d > recFR[r]) return false;
  if (role === ROLE_FULL) return d < TR_N0 + TR_NJ + TR_NB;
  if (role === ROLE_LITE) return d > TR_N0;
  return true;
}
/**
 * Append record r to species mesh sp; returns the instance index or -1 (full).
 * `birth`: the time it starts to dissolve in (now), or B_SWAP for a LOD swap or a
 * re-add — instant while the shader's distance fades still hide it, faded otherwise
 * — or B_INSTANT (boot, teleports: a new scene, nothing to pop from).
 */
function instAdd(sp, r, birth) {
  const S = SPECIES[sp];
  if (S.count >= S.cap || triUsed + S.tris > TR_TRI_BUDGET) return -1;
  const i = S.count++;
  S.geo.instanceCount = S.count; S.mesh.visible = true;
  S.owner[i] = r;
  triUsed += S.tris;
  instPlace(S, i, r);
  const k = i * 4, c = recCol[r];
  if (birth === B_SWAP) birth = instVisible(r, S.role) ? G.realTime : B_INSTANT;
  S.B[k] = recW[r] * recH[r]; S.B[k + 1] = recRY[r]; S.B[k + 2] = recLean[r]; S.B[k + 3] = birth;
  S.C[k] = (c & 1023) / 512; S.C[k + 1] = ((c >>> 10) & 1023) / 512; S.C[k + 2] = ((c >>> 20) & 1023) / 512;
  S.C[k + 3] = recFR[r];
  dirtyB(S, i); dirtyC(S, i);
  return i;
}
/** Remove instance i of mesh sp (swap-remove: the last one moves into the hole). */
function instKill(sp, i) {
  const S = SPECIES[sp], last = S.count - 1;
  if (i !== last) {
    S.A.copyWithin(i * 4, last * 4, last * 4 + 4);
    S.B.copyWithin(i * 4, last * 4, last * 4 + 4);
    S.C.copyWithin(i * 4, last * 4, last * 4 + 4);
    const rr = S.owner[last];
    S.owner[i] = rr;
    if (recD[rr] === last && recSp[rr] === sp) recD[rr] = i; else recL[rr] = i;
    dirtyA(S, i); dirtyB(S, i); dirtyC(S, i);
  }
  S.count = last; S.geo.instanceCount = last; S.mesh.visible = last > 0;
  triUsed -= S.tris;
}
/** Show record r in its FULL and/or LITE mesh, per its bucket's LOD state (bit 1 / 2). */
function recShow(r, lod, birth) {
  const sp = recSp[r], li = SP_LITE[sp];
  const wantD = li < 0 || (lod & 1), wantL = li >= 0 && (lod & 2);
  if (wantD && recD[r] < 0) recD[r] = instAdd(sp, r, birth);
  else if (!wantD && recD[r] >= 0) { instKill(sp, recD[r]); recD[r] = -1; }
  if (wantL && recL[r] < 0) recL[r] = instAdd(li, r, birth);
  else if (!wantL && recL[r] >= 0) { instKill(li, recL[r]); recL[r] = -1; }
}
function recKill(r) {
  if (recD[r] >= 0) { instKill(recSp[r], recD[r]); recD[r] = -1; }
  if (recL[r] >= 0) { instKill(SP_LITE[recSp[r]], recL[r]); recL[r] = -1; }
}
const recLive = (r) => recD[r] >= 0 || recL[r] >= 0;
function recReplace(r) {
  if (recD[r] >= 0) instPlace(SPECIES[recSp[r]], recD[r], r);
  if (recL[r] >= 0) instPlace(SPECIES[SP_LITE[recSp[r]]], recL[r], r);
}

// ─────────────────────── one candidate ───────────────────────
/** Pack a linear tint (each channel 0..2) into 30 bits. */
function packCol(r, g, b) {
  const q = (v) => Math.max(0, Math.min(1023, Math.round(v * 512)));
  return (q(r) | (q(g) << 10) | (q(b) << 20)) >>> 0;
}
/**
 * Decide and plant the tree (if any) for candidate (u, v) of tier t in slot s of
 * layer L. Everything that decides WHETHER and WHAT is hashed from the world lattice
 * cell; only the base height reads the current clipmap. An empty candidate just
 * leaves its record unplanted.
 */
function plant(L, s, t, u, v, birth) {
  const T = L.tiers[t];
  const r = L.base + s * L.cand + T.off + v * T.n + u;
  if (recLive(r)) return;
  const n = T.n, sp = L.cell / n;
  const gx = L.bx[s] * n + u, gz = L.bz[s] * n + v, salt = T.salt;
  // the jitter spans the whole cell: no rows, no columns
  const x = (gx + natHash(gx, gz, salt)) * sp;
  const z = (gz + natHash(gx, gz, salt + 1)) * sp;
  const cvx = x - carrier.position.x, cvz = z - carrier.position.z;
  if (cvx * cvx + cvz * cvz < TR_CV_CLEAR * TR_CV_CLEAR) return;

  // ── ground: the BIOME comes from the mainland field or an island, whichever is
  //    higher in truth; the base sits on whichever surface is drawn on top here,
  //    because a coarse-ring facet can stand above the shore of an island ──
  const kind = T.kind, ground = kind === K_GROUND;
  const e = terrainElev(x, z), iy = slotIslY(L, s, x, z);
  let ge = e, onIsl = -1;
  if (iy > e) { ge = iy; onIsl = _isN; }
  else if (L.far[s]) return;             // mainland, beyond where its trees are drawn
  if (ge < TR_DRY || ge > (ground ? TREELINE + 70 : TREELINE)) return;
  let slope, rip = 0, flo = 0, fl = 0;
  if (onIsl < 0) {
    // the canyon river: its floor belongs to the water, its banks to the willows
    const gor = terGorge(x, z);
    if (gor > TR_RIV_G) {
      if (e < (rvPosA ? TR_RIV_LOW : RV_LEVEL + TR_RIV_DRY)) return;
      fl = FL_RIVER;
      rip = smoothstep(TR_RIV_G, 0.75, gor) * (1 - smoothstep(RV_LEVEL + 8, RV_LEVEL + 30, e));
      flo = smoothstep(0.86, 0.97, gor) * (1 - smoothstep(RV_LEVEL + 4, RV_LEVEL + 12, e));
      // the bank's growth comes in THICKETS with open gravel between, not as a carpet
      rip *= 0.15 + 0.85 * smoothstep(0.42, 0.68, natNoiseRot(x, z, 70, 0.276, 0.961, 77));
    }
    slope = terSlopeAt(x, z);            // the painter's own forest slope (one definition)
  } else slope = islSlopeAt(onIsl, x, z);

  const dens = forestDensity(x, z, ge, slope);
  const hA = natHash(gx, gz, salt + 2), hB = natHash(gx, gz, salt + 3);
  const hC = natHash(gx, gz, salt + 4), hD = natHash(gx, gz, salt + 5);
  const hE = natHash(gx, gz, salt + 8);
  const alp = smoothstep(FOREST_E1, TREELINE, ge);           // 0 in the forest, 1 at the tree line
  let spc = -1, h = 0, wid = 1;
  let cr = 1, cg = 1, cb = 1;

  if (ground) {
    // ── the ground cover: reeds and scrub on the river banks, boulders on the gorge
    //    floor, the scree and the high country, the odd one anywhere ──
    const pReed = rip > 0 && e < RV_LEVEL + 6 && slope < 0.35 ? 0.30 * rip : 0;
    const pRock = 0.08 * smoothstep(0.1, 0.6, rip) + 0.035 * smoothstep(0.45, 0.95, slope) * smoothstep(26, 40, ge)
      + 0.04 * smoothstep(FOREST_E1 - 10, TREELINE + 10, ge) + 0.008;
    // the scrub: thickest along a stand's margin, some under the canopy, scattered on
    // the meadows and through the alpine band, and in the bank's thickets
    const pBush = slope < 0.75 ? (0.24 + 0.22 * flo) * rip + (0.42 * dens * (1 - dens) + 0.07 * dens + 0.025) * (1 - alp)
      + 0.16 * alp : 0;
    if (hA < pReed) {
      spc = SP_REED; h = 2.2 + 2.0 * hC; wid = 1.3 + 0.6 * hB;
      cr = 0.9 + 0.25 * hD; cg = 0.9 + 0.15 * hD; cb = 0.85;
    } else if (hA < pReed + pRock) {
      spc = SP_ROCK; h = 1.3 + 3.4 * hC * hC * hC; wid = 1.1 + 0.6 * hB;
      // warm sandstone in the gorge, cool granite elsewhere
      const w = fl ? 0.7 : 0.15 + 0.3 * hD;
      cr = 0.9 + 0.35 * w; cg = 0.92 + 0.12 * w; cb = 1.02 - 0.2 * w;
      const k = 0.85 + 0.3 * hE; cr *= k; cg *= k; cb *= k;
    } else if (hA < pReed + pRock + pBush) {
      spc = SP_BUSH; h = (2.4 + 3.0 * hC) * (1 - 0.3 * alp); wid = 1.1 + 0.5 * hB;
    } else return;
  } else {
    // ── trees ──
    // groves and openings inside a stand: a ~45-unit clump noise and ~130-unit glades
    const clump = natNoiseRot(x, z, 46, 0.423, 0.906, 71);
    const glade = natNoiseRot(x, z, 130, -0.616, 0.788, 73);
    const cl = (0.45 + 0.85 * smoothstep(0.22, 0.68, clump)) * smoothstep(0.16, 0.32, glade);
    // the bank's own trees: a willow line along the river, outside the forest rule
    // …and on the gorge floor ONLY the thickets: the flat floor scores as forest, but
    // a canyon run down a carpet of trees would read as a hedge maze
    const dRip = Math.max(dens, rip * 0.75) * (1 - flo) + rip * 0.8 * flo;
    let p = Math.pow(dRip, 0.75) * cl * (1 - 0.82 * flo);
    if (kind === K_CORE) p = smoothstep(0.55, 0.92, dens) * cl * 0.9;
    else if (kind === K_STAND) p *= 0.55 + 0.45 * dRip;
    // age: old in the core, young at the margins, in the glades and up at the tree line
    const age = clamp01(dRip * 1.15 - 0.1 + (hE - 0.5) * 0.45) * (0.55 + 0.45 * cl) * (1 - 0.35 * alp);
    const base = kind === K_OLD ? 17.5 : kind === K_MID ? 14 : 10.5;
    const size = base * (0.55 + 0.6 * age) * (0.85 + 0.3 * hC) * (kind === K_OLD && hD > 0.82 ? 1.25 : 1);
    // palms ring the island beaches, outside the forest rule (that one starts at 6 and
    // ramps in over the beach band, which is exactly where palms want to be)
    const palmP = onIsl >= 0 && slope < 0.55 && kind !== K_CORE ? 0.42 * (1 - smoothstep(13, 24, ge)) : 0;
    if (hA < palmP) {
      spc = SP_PALM; h = 10 + 5 * hC; wid = 1.0 + 0.3 * hD;
    } else if (hA < palmP + p) {
      // species come in stands: conifers climb, broadleaf holds the lowlands and the
      // river banks, and a sharpened slow noise swaps whole groves between them
      const mix = natNoiseRot(x, z, 330, 0.857, -0.515, 41) - 0.5;
      const pc0 = onIsl >= 0 ? 0.04 + 0.75 * smoothstep(60, 135, ge) : 0.10 + 0.82 * smoothstep(32, 112, ge);
      const pc = smoothstep(0.25, 0.75, pc0 + mix * 1.5 - rip * 0.6);
      if (kind !== K_OLD && hB < 0.02 + 0.07 * alp) { spc = SP_SNAG; h = size * 0.85; wid = 1.0 + 0.4 * hD; }
      else if (hD < pc) {
        spc = SP_CONIFER; h = size * 1.12 * (1 - 0.3 * alp); wid = (0.82 + 0.3 * hB) * (1 + 0.22 * dens);
        // blue-black spruce to warmer pine, a touch greyer up high
        const k = 0.86 + 0.16 * hE;
        cr = k * (0.95 + 0.12 * hC); cg = k; cb = k * (1.0 + 0.10 * alp + 0.08 * (hB - 0.5));
      } else {
        spc = SP_BROAD; h = size * 0.95; wid = (0.92 + 0.35 * hB) * (1 + 0.45 * dens);
        const k = 0.84 + 0.18 * hE;
        // olive to bronze, and the odd autumn crown
        const br = hC * hC;
        cr = k * (0.96 + 0.30 * br); cg = k * (1.0 - 0.06 * br); cb = k * (0.92 - 0.25 * br);
        if (hB > 0.955) { cr *= 1.85; cg *= 1.12; cb *= 0.55; }
        else if (hB > 0.93) { cr *= 1.6; cg *= 0.82; cb *= 0.5; }
        if (rip > 0.3) { cr *= 1.10; cg *= 1.12; cb *= 0.92; h *= 0.85; wid *= 1 - 0.25 * flo; }   // willows
      }
    }
    if (spc < 0) return;
    if (spc !== SP_BUSH) h = h < 6 ? 6 : h > 26 ? 26 : h;
    if (flo > 0 && spc !== SP_BUSH) h = Math.min(h, 10 - 3 * flo);   // low willows on the floor
  }
  if (spc === SP_BUSH) { const k = 0.85 + 0.2 * hE; cr *= k * (1 + 0.1 * (hC - 0.5)); cg *= k; cb *= k * 0.95; }

  recX[r] = x; recZ[r] = z; recIY[r] = iy; recY[r] = recGround(r); recH[r] = h; recW[r] = wid;
  recRY[r] = natHash(gx, gz, salt + 6) * TR_TAU;
  recLean[r] = (natHash(gx, gz, salt + 7)) * (spc === SP_ROCK ? 0 : 0.07);
  recIsl[r] = onIsl; recSp[r] = spc; recFl[r] = fl;
  recCol[r] = packCol(cr, cg, cb);
  // (never past the tier's own radius: the bucket drops the tier just beyond it, and a
  //  tree still drawn then would vanish whole)
  recFR[r] = Math.min(spc === SP_PALM ? 1300 : spc === SP_SNAG ? 900 : T.R, T.R, onIsl < 0 ? TR_MAIN_R : TR_ISL_R);
  if (fl) L.riv[s] = 1;
  recShow(r, L.lod[s], birth);
}

// ─────────────────────── buckets ───────────────────────
function slotClearTier(L, s, t) {
  const T = L.tiers[t], r0 = L.base + s * L.cand + T.off, r1 = r0 + T.n * T.n;
  for (let r = r0; r < r1; r++) if (recLive(r)) recKill(r);
}
function slotAssign(L, s, bx, bz) {
  for (let t = 0; t <= L.lv[s]; t++) slotClearTier(L, s, t);
  L.bx[s] = bx; L.bz[s] = bz; L.lv[s] = -1; L.dirty[s] = 0; L.riv[s] = 0; L.far[s] = 0; L.lod[s] = L.hasLite ? 0 : 1;
  L.key[s] = slotKeyFor(L, bx, bz);
  let m = 0;
  for (let n = 0; n < ISL_N; n++) if (islTouches(L, n, bx, bz)) m |= 1 << n;
  L.isl[s] = m;
}
/** Plant every empty candidate of tier t. Returns the candidates evaluated. */
function slotFillTier(L, s, t, birth) {
  const n = L.tiers[t].n;
  for (let v = 0; v < n; v++) for (let u = 0; u < n; u++) plant(L, s, t, u, v, birth);
  return n * n;
}
/** A bucket's FULL/LITE state changed: show or drop the matching instances. */
function slotRelod(L, s) {
  const r0 = L.base + s * L.cand, r1 = r0 + L.cand, lod = L.lod[s];
  for (let r = r0; r < r1; r++) if (recLive(r)) recShow(r, lod, B_SWAP);
}
/**
 * Re-read the ground under a bucket's trees — after a clipmap re-snap, or with
 * `isl` after an island recycled over it (a new shore can bury a tree).
 */
function slotReheight(L, s, isl) {
  const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
  for (let r = r0; r < r1; r++) {
    if (!recLive(r)) continue;
    if (isl) recIY[r] = slotIslY(L, s, recX[r], recZ[r]);
    recY[r] = recGround(r);
    recReplace(r);
  }
}

/**
 * Walk every layer's table: re-key slots onto the buckets of the current window, set
 * each bucket's LOD state, drop tiers that fell out of range, and grow the NEAREST
 * buckets that want more, one tier at a time under a candidate budget. `sync` (boot,
 * teleports) fills everything within that radius in place, at once and unfaded.
 */
function treeScan(cx, cy, cz, sync) {
  const ay = cy * TR_ALT_W, ay2 = ay * ay;
  workN = 0;
  for (let li = 0; li < LAYERS.length; li++) {
    const L = LAYERS[li], tb = L.tbl, h0 = tb >> 1, hd = L.cell * 0.7072;
    const ocx = Math.round(_terOX / L.cell), ocz = Math.round(_terOZ / L.cell);
    for (let s = 0; s < L.slots; s++) {
      const sx = s % tb, sz = (s / tb) | 0;
      const bx = ocx - h0 + ((((sx - (ocx - h0)) % tb) + tb) % tb);
      const bz = ocz - h0 + ((((sz - (ocz - h0)) % tb) + tb) % tb);
      if (L.bx[s] !== bx || L.bz[s] !== bz) slotAssign(L, s, bx, bz);
      let want = -1, d = 1e9;
      const lv = L.lv[s];
      if (bx - ocx >= -L.win && bx - ocx < L.win && bz - ocz >= -L.win && bz - ocz < L.win) {
        const dx = (bx + 0.5) * L.cell - cx, dz = (bz + 0.5) * L.cell - cz;
        d = Math.sqrt(dx * dx + dz * dz + ay2);
        for (let t = 0; t < L.tiers.length; t++) {
          if (d < L.tiers[t].R + hd + TR_PAD + (lv >= t ? TR_HYST : 0)) want = t; else break;
        }
      }
      while (L.lv[s] > want) slotClearTier(L, s, L.lv[s]--);
      // LOD: FULL while any of its trees can be nearer than the cross-fade's far end,
      // LITE while any can be past its near end (both, across the band)
      if (L.hasLite) {
        const o = L.lod[s];
        const dOn = TR_N0 + TR_NJ + TR_NB + hd + TR_PAD, lOn = TR_N0 - hd - TR_PAD;
        const nd = (o & 1) ? d < dOn + TR_HYST : d < dOn;
        const nl = (o & 2) ? d > lOn - TR_HYST : d > lOn;
        const nlod = (nd ? 1 : 0) | (nl ? 2 : 0);
        if (nlod !== o) { L.lod[s] = nlod; if (L.lv[s] >= 0) slotRelod(L, s); }
      }
      // OLD buckets past the mainland's tree range hold island trees only; coming back
      // in, they refill (the new trees are still past every fade, so nothing shows)
      if (L.cell > 136) {
        const lim = TR_MAIN_R + hd + TR_PAD, f = L.far[s] ? d > lim - TR_HYST : d > lim;
        if (f !== (L.far[s] === 1)) {
          L.far[s] = f ? 1 : 0;
          if (f) {
            const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
            for (let r = r0; r < r1; r++) if (recLive(r) && recIsl[r] < 0) recKill(r);
          } else if (L.lv[s] >= 0) L.dirty[s] = 1;
        }
      }
      if (want < 0 && L.lv[s] < 0) continue;
      if (sync && d < sync) {
        if (L.dirty[s]) { for (let t = 0; t <= L.lv[s]; t++) slotFillTier(L, s, t, B_INSTANT); L.dirty[s] = 0; }
        while (L.lv[s] < want) slotFillTier(L, s, ++L.lv[s], B_INSTANT);
        continue;
      }
      if (want <= L.lv[s] && !(L.dirty[s] && L.lv[s] >= 0)) continue;
      // keep the TR_WORK nearest (over all layers) in a tiny sorted list
      let k;
      if (workN < TR_WORK) k = workN++;
      else if (d < workD[TR_WORK - 1]) k = TR_WORK - 1;
      else continue;
      while (k > 0 && workD[k - 1] > d) { workS[k] = workS[k - 1]; workL[k] = workL[k - 1]; workD[k] = workD[k - 1]; k--; }
      workS[k] = s; workL[k] = li; workD[k] = d;
    }
  }
  if (sync >= 1e8) return;
  let budget = TR_EVAL;
  // (a budgeted fill is a late arrival only if it would show: B_SWAP decides per tree)
  for (let w = 0; w < workN && budget > 0; w++) {
    const L = LAYERS[workL[w]], s = workS[w], d = workD[w], hd = L.cell * 0.7072;
    if (L.dirty[s]) {
      for (let t = 0; t <= L.lv[s]; t++) budget -= slotFillTier(L, s, t, B_SWAP);
      L.dirty[s] = 0;
    }
    const t = L.lv[s] + 1;
    if (t < L.tiers.length && d < L.tiers[t].R + hd + TR_PAD) { budget -= slotFillTier(L, s, t, B_SWAP); L.lv[s] = t; }
  }
}

/** Islands recycle: when a record changes, its old trees go and its buckets refill. */
function treeIslands() {
  for (let n = 0; n < ISL_N; n++) {
    const o = islands[n];
    if (o.x === islSX[n] && o.z === islSZ[n] && o.R === islSR[n] && o.rot === islSRot[n]
        && o.sx === islSSx[n] && (o.live ? 1 : 0) === islSLive[n]) continue;
    const bit = 1 << n;
    for (let li = 0; li < LAYERS.length; li++) {
      const L = LAYERS[li];
      for (let s = 0; s < L.slots; s++) {
        const was = (L.isl[s] & bit) !== 0, now = islTouches(L, n, L.bx[s], L.bz[s]);
        if (was) {
          const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
          for (let r = r0; r < r1; r++) if (recLive(r) && recIsl[r] === n) recKill(r);
        }
        if (now) { L.isl[s] |= bit; L.dirty[s] = 1; } else L.isl[s] &= ~bit;
        if ((was || now) && L.lv[s] >= 0) slotReheight(L, s, true);
      }
    }
    islSX[n] = o.x; islSZ[n] = o.z; islSR[n] = o.R; islSRot[n] = o.rot; islSSx[n] = o.sx;
    islSLive[n] = o.live ? 1 : 0;
  }
}

/** The river rewrote its sheet (it follows the snap, a refill can land frames later). */
function treeRiver() {
  if (!rvPosA) return;
  const v = rvMesh.geometry.attributes.position.version;
  if (v === _rvVer) return;
  _rvVer = v;
  for (let li = 0; li < LAYERS.length; li++) {
    const L = LAYERS[li];
    for (let s = 0; s < L.slots; s++) {
      if (!L.riv[s] || L.lv[s] < 0) continue;
      const r0 = L.base + s * L.cand, r1 = r0 + L.cand;
      for (let r = r0; r < r1; r++) if ((recFl[r] & FL_RIVER) && recLive(r)) recReplace(r);
    }
  }
}

/** The clipmap re-snapped: re-read the ground under every bucket whose ring changed. */
function treeResnap() {
  if (_terOX === _lastOX && _terOZ === _lastOZ) return;
  _lastOX = _terOX; _lastOZ = _terOZ;
  for (let li = 0; li < LAYERS.length; li++) {
    const L = LAYERS[li];
    for (let s = 0; s < L.slots; s++) {
      const k = slotKeyFor(L, L.bx[s], L.bz[s]);
      // an EMPTY bucket's key must follow the snap too: it is what tells the next
      // re-snap which ring its trees were planted on
      if (L.lv[s] < 0) { L.key[s] = k; continue; }
      if (k !== L.key[s] || k === -1) { L.key[s] = k; slotReheight(L, s, false); }
    }
  }
}

/**
 * Hand the touched instances to the renderer: each attribute's dirty list is sorted and
 * coalesced into at most TR_RUNS update ranges, so a frame uploads what changed. The
 * gap bridged between two runs doubles until the runs fit, so the ranges stay tight
 * (never one range from the first dirty instance to the last).
 */
const TR_RUNS = 24;
let _sortA = new Int32Array(0);
function flushList(list, n, at) {
  if (n === 0) return;
  if (_sortA.length < n) _sortA = new Int32Array(n * 2);
  const a = _sortA.subarray(0, n);
  a.set(list.subarray(0, n)); a.sort();
  // a frame that never rendered (hidden tab) leaves its ranges queued: collapse them
  if (at.updateRanges.length > 48) at.clearUpdateRanges(), at.addUpdateRange(0, at.array.length);
  let gap = 12;
  for (;;) {
    let runs = 1;
    for (let k = 1; k < n; k++) if (a[k] - a[k - 1] > gap) runs++;
    if (runs <= TR_RUNS) break;
    gap *= 2;
  }
  let i0 = a[0], i1 = a[0];
  for (let k = 1; k < n; k++) {
    const i = a[k];
    if (i - i1 <= gap) { i1 = i; continue; }
    at.addUpdateRange(i0 * 4, (i1 - i0 + 1) * 4); i0 = i1 = i;
  }
  at.addUpdateRange(i0 * 4, (i1 - i0 + 1) * 4);
  at.needsUpdate = true;
}
function treeFlush() {
  for (let k = 0; k < SPECIES.length; k++) {
    const S = SPECIES[k];
    flushList(S.dA, S.nA, S.aA);
    flushList(S.dB, S.nB, S.aB);
    flushList(S.dC, S.nC, S.aC);
    S.nA = 0; S.nB = 0; S.nC = 0;
  }
  _stamp = (_stamp + 1) >>> 0 || 1;
}

// ─────────────────────── boot ───────────────────────
function treesBoot() {
  // three's UUIDs draw from Math.random — give them a private stream (see the banner)
  natQuiet(() => {
    MATS = [treeMaterial(ROLE_FULL), treeMaterial(ROLE_LITE), treeMaterial(ROLE_SOLO)];
    const defs = [[geoConifer, 5500, ROLE_FULL], [geoBroad, 5500, ROLE_FULL], [geoPalm, 900, ROLE_SOLO],
      [geoBush, 6000, ROLE_SOLO], [geoSnag, 900, ROLE_SOLO], [geoRock, 3000, ROLE_SOLO],
      [geoReed, 3000, ROLE_SOLO], [geoConLite, 10000, ROLE_LITE], [geoBroadLite, 10000, ROLE_LITE]];
    const setCam = (r, sc, cam) => { cam.getWorldPosition(TR_U.uCam.value); };
    for (let k = 0; k < defs.length; k++) {
      const geo = defs[k][0](), cap = defs[k][1];
      const A = new Float32Array(cap * 4), B = new Float32Array(cap * 4), C = new Float32Array(cap * 4);
      const aA = new THREE.InstancedBufferAttribute(A, 4), aB = new THREE.InstancedBufferAttribute(B, 4);
      const aC = new THREE.InstancedBufferAttribute(C, 4);
      for (const a of [aA, aB, aC]) a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aA', aA); geo.setAttribute('aB', aB); geo.setAttribute('aC', aC);
      geo.instanceCount = 0;
      const mesh = new THREE.Mesh(geo, MATS[defs[k][2]]);
      mesh.frustumCulled = false;       // instances span the whole window
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      mesh.onBeforeRender = setCam;
      scene.add(mesh);
      SPECIES.push({ mesh, geo, A, B, C, aA, aB, aC, role: defs[k][2],
        owner: new Int32Array(cap), count: 0, cap, tris: geo.attributes.position.count / 3,
        dA: new Int32Array(cap), dB: new Int32Array(cap), dC: new Int32Array(cap), nA: 0, nB: 0, nC: 0,
        stA: new Uint32Array(cap), stB: new Uint32Array(cap), stC: new Uint32Array(cap) });
    }
  }, 0x7EE5);
  TR_U.uFloor.value.copy(C_FLOOR);
  let NR = 0;
  for (const L of LAYERS) {
    let off = 0;
    for (const T of L.tiers) { T.off = off; off += T.n * T.n; }
    L.cand = off; L.slots = L.tbl * L.tbl; L.base = NR; NR += L.slots * L.cand;
    L.hasLite = L.tiers.some((T) => T.kind !== K_GROUND && T.kind !== K_CORE);
    L.bx = new Int32Array(L.slots).fill(1 << 30); L.bz = new Int32Array(L.slots).fill(1 << 30);
    L.lv = new Int8Array(L.slots).fill(-1); L.dirty = new Uint8Array(L.slots);
    L.lod = new Uint8Array(L.slots).fill(L.hasLite ? 0 : 1); L.key = new Int32Array(L.slots); L.isl = new Uint16Array(L.slots);
    L.riv = new Uint8Array(L.slots); L.far = new Uint8Array(L.slots);
  }
  recX = new Float32Array(NR); recY = new Float32Array(NR); recZ = new Float32Array(NR);
  recIY = new Float32Array(NR); recH = new Float32Array(NR); recW = new Float32Array(NR);
  recRY = new Float32Array(NR); recLean = new Float32Array(NR); recCol = new Uint32Array(NR);
  recFR = new Float32Array(NR);
  recD = new Int32Array(NR).fill(-1); recL = new Int32Array(NR).fill(-1);
  recSp = new Uint8Array(NR); recIsl = new Int8Array(NR); recFl = new Uint8Array(NR);
  islSX = new Float64Array(ISL_N); islSZ = new Float64Array(ISL_N); islSR = new Float64Array(ISL_N);
  islSRot = new Float64Array(ISL_N); islSSx = new Float64Array(ISL_N); islSLive = new Int8Array(ISL_N);
  for (let n = 0; n < ISL_N; n++) {
    const o = islands[n];
    islSX[n] = o.x; islSZ[n] = o.z; islSR[n] = o.R; islSRot[n] = o.rot; islSSx[n] = o.sx;
    islSLive[n] = o.live ? 1 : 0;
  }
  _lastOX = _terOX; _lastOZ = _terOZ;
  // the river's drawn sheet, if it is the terrain-lattice sheet this file knows how to read
  const rg = rvMesh && rvMesh.geometry;
  if (rg && rg.attributes.rvData && rg.attributes.position
      && rg.attributes.position.count === TR_FV + (TER_NO + 1) * (TER_NO + 1)) {
    rvPosA = rg.attributes.position.array; rvDatA = rg.attributes.rvData.array;
    _rvVer = rg.attributes.position.version;
  }
  // the whole window, before frame 1: a headless shot is a single frame
  const c = camera.position, p = G.player.root.position;
  const bx = c.lengthSq() > 0 ? c : p;
  _camX = bx.x; _camZ = bx.z;
  TR_U.uCam.value.copy(bx);
  treeScan(bx.x, bx.y, bx.z, 1e9);
  treeFlush();

  registerSystem('trees', 36, () => {
    for (const m of MATS) m.color.copy(islMat.color);   // the day→dusk land tint, so trees grade with the ground
    TR_U.uTime.value = G.realTime;
    treeIslands();
    treeResnap();
    treeRiver();
    const cp = camera.position;
    const jx = cp.x - _camX, jz = cp.z - _camZ;
    _camX = cp.x; _camZ = cp.z;
    treeScan(cp.x, cp.y, cp.z, jx * jx + jz * jz > TR_JUMP * TR_JUMP ? TR_SYNC : 0);
    treeFlush();
  }, { always: true });

  if (G.dev) window.__TREES = { SPECIES, LAYERS, tris: () => triUsed,
    rec: () => ({ recX, recY, recZ, recIY, recD, recL, recSp, recIsl, slotKeyFor, recGround }),
    count: () => SPECIES.map((S) => S.count),
    /** every visible instance as [x, ground y, z, height, species] — for ground probes */
    bases: () => {
      const o = [];
      for (let k = 0; k < SPECIES.length; k++) {
        const S = SPECIES[k];
        for (let i = 0; i < S.count; i++) if (S.A[i * 4 + 3] > 0) o.push([S.A[i * 4], S.A[i * 4 + 1] + 0.4, S.A[i * 4 + 2], S.A[i * 4 + 3], k]);
      }
      return o;
    } };
}

if (NATURE) treesBoot();
