// VAPOR STRIKE — src/world/birds.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { camera } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';
import { HAZE_U } from './haze.js';
import { ISL_N, islRenderedY, islandHeightAt } from './world.js';
import { terRenderedY, terrainHeightAt } from './terrain.js';
import { _catPhase, carrier } from './carrier.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _bv1 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: BIRDS — gulls round the carrier on the START SCREEN only  (order 38, nature)
//
// A jet at 100+ u/s cannot have birds that are both visible and real: a true-size
// gull is under a pixel from 150 units, and blowing it up to stay visible turns it
// into a sticker hanging in the air. So there are NO birds in flight. What there is,
// is the opening shot: the jet parked on the catapult, the lens still, the ship's
// island beside it — and a handful of herring gulls working the air round the ship,
// true size (1.4 span against the jet's 19), flapping and gliding like the real thing.
// They are there whenever the START SCREEN is (the page load, the multiplayer lobby
// after a match), stay through the catapult stroke that leaves it (nothing pops at the
// click) and fade once the sortie is flying. The relaunch after a crash is not the
// start screen: it cuts straight to a fresh deck and the launch, without them.
//
// ONE InstancedMesh (one draw call, 8 gulls x 76 triangles) parented to the carrier, so
// every path is written in SHIP-LOCAL units (x starboard, y up from the waterline, z
// aft) and follows the ship wherever it is placed. Nothing per-bird is a vertex
// attribute: each gull's row of the table below is packed once into a uniform array
// (8 vec4 per bird, read by gl_InstanceID), and its position, heading, bank, wing-beat
// and glide are computed in the vertex shader from one time uniform. The per-frame CPU
// is a visibility fade and two uniform writes.
//
// THE PATHS are closed forms. A RACETRACK (x = rx sin th, z = rz (cos th - q cos 3th);
// q = 1/9 makes the sides dead straight to fourth order) or a FIGURE-EIGHT, whose
// centre wanders on a slow circle, with one climb and one sink per loop. So the bird
// flies long wings-level legs and banks only round the ends — 35-45° at the peak, the
// bank the turn itself needs: it faces its velocity and its up vector is the real lift
// vector (acceleration + gravity, less the along-track part). Its speed is NOT even:
// a time warp th(ps), fitted once at boot (brdFit: four Fourier harmonics of the real
// arc-length schedule), makes it fly quickest at the bottom of its sink and slowest at
// the top of its climb (±15%), the way a gliding bird trades height for speed.
//
// THE WINGS are two panels a side (arm + hand) with a thin leading-edge web, so a wing
// seen edge-on is still an unbroken line. A beat drives the arm, the hand follows a
// fraction of a cycle later (the tips trail the stroke) and folds back on the
// upstroke; the body heaves against the stroke. Flapping comes in BOUTS, and the bouts
// pay for the height: each bird lays its beats in slots (12-15 beats at 2.7-3.2 Hz,
// every bird's grid offset differently), and a slot's bout is long (8-12 beats) while
// the bird is climbing and short (2-4) while it sinks, starting at a seeded place in
// the slot — so no two birds keep step and no bird keeps a beat-perfect period. A
// glide holds the wings bowed (arm up, hand down and swept) and keeps correcting:
// rolling and pitching a few degrees, flexing one wrist then the other. Bout edges
// ramp over one beat, so a stroke never starts or stops dead.
//
// LAND: the ship can be parked beside a coast (cvPlaceUnder on the lobby after a
// match). Each time it is parked, every gull's whole footprint (its loop, widened by
// its wander) is tested against the RENDERED ground and the height field; a gull whose
// air would meet a hillside is not drawn there (uBK, eight floats).
//
// VISUAL ONLY: never solid, never a Target, never on radar; it reads only the carrier's
// launch phase and placement, the camera and the ground samplers, and writes nothing
// but its own uniforms. ?nature=0 builds none of it.
//
// RANDOM-STREAM NOTE: three r160's generateUUID() draws Math.random() four times for
// every Object3D / Material / BufferGeometry it constructs, and the game's stream
// drives enemy spawns and island shapes. All construction below runs once at boot
// inside nature.js natQuiet() (its own seed), and nothing THREE is built after boot.
// The mesh is in the scene from boot, so natureWarm.js compiles its program on frame 1.
// ══════════════════════════════════════════════════════════════
const BRD_FADE = 1.8;        // s the flock takes to fade out once the sortie is flying
const BRD_DROP = 900;        // …or gone at once if the lens is this far from the ship
const BRD_NEAR = 2.5;        // a gull this close to the lens is skipped, not drawn huge
const BRD_LAND = 8;          // a gull's air must clear the ground under it by this much
// the flock's clock at page load: a moment (picked against the menu camera) when six
// of the eight are in frame, mid-rhythm, one of them on its near pass along the port side
const BRD_T0 = 145;

// ── <paths> the flock, ship-local. Per bird:
//    c: loop centre; yaw: the loop's heading; r: half-axes [along the legs, across];
//    q: leg flattening (racetrack sides); m8: 1 = figure-eight; v: mean speed u/s (its
//    sign is the direction round); e: speed swing; ps0: phase; ay, py: climb amplitude
//    and phase; wd: centre wander [radius, rad/s, phase]; size; hz: beats/s; bp: beat
//    phase; L: slot length in beats; seed: the bout hash; n: bout beats [sinking,
//    climbing]; off: the slot grid's offset in beats.
//    Distances are from the menu camera; pixel spans are CSS px at 1280x713.
const GULLS = [
  // A — the top left: a long racetrack across the frame over the port quarter, 42-80 u
  { c: [-30, 43, 14], yaw: -0.67, r: [26, 11], q: 0.11, m8: 0, v: 8.5, e: 0.15, ps0: 0.0, ay: 3, py: 1.57,
    wd: [3, 0.03, 0], size: 1, hz: 2.9, bp: 0.1, L: 12, seed: 11, n: [2, 9], off: 5 },
  // B — over the after deck behind the island, the top of the frame right of centre, 37-72 u
  { c: [10, 42, 50], yaw: -0.4, r: [26, 11], q: 0.11, m8: 0, v: -9, e: 0.15, ps0: 1.0, ay: 3, py: 1.57,
    wd: [3, 0.025, 1], size: 1.04, hz: 2.7, bp: 0.55, L: 14, seed: 23, n: [2, 10], off: 2 },
  // C — the right edge: out along the starboard beam and back, 36-95 u
  { c: [34, 35, 68], yaw: 0, r: [26, 11], q: 0.11, m8: 0, v: 9, e: 0.15, ps0: 2.0, ay: 3.5, py: 1.57,
    wd: [4, 0.02, 2], size: 0.97, hz: 3.2, bp: 0.3, L: 13, seed: 37, n: [2, 9], off: 7 },
  // D — low over the water off the port bow, below deck height: the bottom left, 31-92 u
  { c: [-49.5, 15, 12], yaw: 1.80, r: [30, 11], q: 0.11, m8: 0, v: 8.5, e: 0.15, ps0: 0.5, ay: 2.5, py: 1.57,
    wd: [2, 0.03, 3], size: 1.02, hz: 2.8, bp: 0.8, L: 15, seed: 41, n: [2, 8], off: 3 },
  // E — along the port side at deck height, the nearest pass: the left edge, 22-67 u
  { c: [-46, 21, 28], yaw: 1.80, r: [22, 10], q: 0.11, m8: 0, v: -8.5, e: 0.15, ps0: 3.0, ay: 2.5, py: 1.57,
    wd: [2, 0.04, 4], size: 0.96, hz: 3.0, bp: 0.2, L: 15, seed: 53, n: [2, 9], off: 9 },
  // F — over the starboard quarter, coming at the lens and turning away: the top right, 46-67 u
  { c: [22, 40, 60], yaw: 1.57, r: [17, 8], q: 0.11, m8: 0, v: 7.5, e: 0.15, ps0: 4.0, ay: 2.5, py: 1.57,
    wd: [1.5, 0.03, 5], size: 1, hz: 3.1, bp: 0.65, L: 14, seed: 67, n: [2, 9], off: 4 },
  // G — a lazy figure-eight over the port bow: the top left corner, 42-96 u
  { c: [-45, 41, 2], yaw: -0.67, r: [28, 13], q: 0, m8: 1, v: -9, e: 0.15, ps0: 5.0, ay: 3, py: 1.5,
    wd: [4, 0.02, 6], size: 1, hz: 2.8, bp: 0.45, L: 15, seed: 79, n: [2, 9], off: 11 },
  // H — above the parked jet, the top centre, 35-52 u
  { c: [-5, 39.5, 44], yaw: -0.5, r: [19, 8.5], q: 0.11, m8: 0, v: -7.5, e: 0.15, ps0: 1.3, ay: 2.5, py: 1.57,
    wd: [2, 0.05, 2.5], size: 1, hz: 3.15, bp: 0.35, L: 13, seed: 89, n: [2, 9], off: 6 },
];
const BRD_G = 9.8;           // gravity in the lift vector

/** The flap schedule's hash — the same integer mix in the shader (uint) and here. */
function brdHash(k, seed) {
  let x = (Math.imul(k | 0, 0x9E3779B9) + (seed | 0)) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/** The loop as a function of th, before its yaw: [x, y, z] and its first and second
 *  th-derivatives. (Mirrored in the shader.) */
function brdLoop(b, th) {
  const [rx, rz] = b.r, q = b.q, mh = 1 + b.m8;
  const s = Math.sin(th), c = Math.cos(th);
  let z, z1, z2;
  if (b.m8) {
    const s2 = Math.sin(2 * th), c2 = Math.cos(2 * th), s6 = Math.sin(6 * th), c6 = Math.cos(6 * th);
    z = rz * (s2 - q * s6); z1 = rz * (2 * c2 - 6 * q * c6); z2 = rz * (-4 * s2 + 36 * q * s6);
  } else {
    const s3 = Math.sin(3 * th), c3 = Math.cos(3 * th);
    z = rz * (c - q * c3); z1 = rz * (-s + 3 * q * s3); z2 = rz * (-c + 9 * q * c3);
  }
  const ph = mh * th + b.py, sp = Math.sin(ph), cp = Math.cos(ph);
  return [[rx * s, b.ay * sp, z], [rx * c, b.ay * mh * cp, z1], [-rx * s, -b.ay * mh * mh * sp, z2]];
}

/**
 * Fit the time warp th(ps) = ps + sum_k c_k sin k ps + d_k cos k ps (k = 1..4) so the
 * bird flies its loop at |v| (1 - e sin ph): quickest at the bottom of the sink,
 * slowest at the top of the climb. The exact schedule is integrated along the loop,
 * inverted, and its first four harmonics kept. Pure maths, once per bird at boot.
 * Returns { om (the warp's rate, rad/s, signed), c: [4], d: [4] }.
 */
function brdFit(b) {
  const N = 1024, T = new Float64Array(N + 1), mh = 1 + b.m8, sp = Math.abs(b.v);
  for (let i = 0; i < N; i++) {
    const th = (i + 0.5) / N * 2 * Math.PI, d1 = brdLoop(b, th)[1];
    const vt = sp * (1 - b.e * Math.sin(mh * th + b.py));
    T[i + 1] = T[i] + Math.hypot(d1[0], d1[1], d1[2]) / vt * (2 * Math.PI / N);
  }
  const tot = T[N], g = new Float64Array(N);
  for (let i = 0, j = 0; i < N; i++) {            // invert: th at evenly spaced times
    const tt = i / N * tot;
    while (T[j + 1] < tt) j++;
    g[i] = (j + (tt - T[j]) / (T[j + 1] - T[j])) / N * 2 * Math.PI - i / N * 2 * Math.PI;
  }
  const c = [0, 0, 0, 0], d = [0, 0, 0, 0];
  for (let k = 1; k <= 4; k++) {
    for (let i = 0; i < N; i++) {
      const ps = i / N * 2 * Math.PI;
      c[k - 1] += g[i] * Math.sin(k * ps) * 2 / N; d[k - 1] += g[i] * Math.cos(k * ps) * 2 / N;
    }
  }
  return { om: Math.sign(b.v) * 2 * Math.PI / tot, c, d };
}
const BRD_FIT = GULLS.map(brdFit);

/** th(ps): the warp alone (mirrored in the shader). */
function brdWarp(f, ps) {
  let th = ps;
  for (let k = 1; k <= 4; k++) th += f.c[k - 1] * Math.sin(k * ps) + f.d[k - 1] * Math.cos(k * ps);
  return th;
}

/**
 * Is beat k of bird i a flapping beat? Beats are laid in slots of L (the grid offset
 * by `off`); a slot's bout is long while the bird climbs and short while it sinks (the
 * climb is read at the slot's middle), give or take a seeded 0-2 beats, and it starts
 * at a seeded place inside the slot. Mirrored exactly in the shader.
 */
function brdBeatOn(i, k) {
  const b = GULLS[i], f = BRD_FIT[i];
  const L = b.L, kq = k + b.off, j = Math.floor(kq / L), kk = kq - j * L;
  const ts = ((j + 0.5) * L - b.off - b.bp) / b.hz;
  const w = brdWarp(f, f.om * ts + b.ps0);
  const rise = 0.5 + 0.5 * Math.cos((1 + b.m8) * w + b.py) * Math.sign(f.om);
  const n = Math.min(L, Math.floor(b.n[0] + (b.n[1] - b.n[0]) * rise + brdHash(j, b.seed) * 2.99));
  const s0 = Math.floor(brdHash(j, b.seed + 9) * (L - n + 0.999));
  return kk >= s0 && kk < s0 + n ? 1 : 0;
}

/**
 * Bird i at bird-time t, ship-local: position p, velocity v, acceleration a (each
 * [x, y, z]) and the flap envelope — the exact mirror of the vertex program, for the
 * dev probes and the layout checks.
 */
function brdAt(i, t) {
  const b = GULLS[i], f = BRD_FIT[i], om = f.om, ps = om * t + b.ps0;
  let th = ps, t1 = 1, t2 = 0;
  for (let k = 1; k <= 4; k++) {
    const sk = Math.sin(k * ps), ck = Math.cos(k * ps), C = f.c[k - 1], D = f.d[k - 1];
    th += C * sk + D * ck; t1 += k * (C * ck - D * sk); t2 -= k * k * (C * sk + D * ck);
  }
  t1 *= om; t2 *= om * om;
  const [F0, F1, F2] = brdLoop(b, th);
  const L1 = F1.map((x) => x * t1), L2 = F2.map((x, k) => x * t1 * t1 + F1[k] * t2);
  const cy = Math.cos(b.yaw), sy = Math.sin(b.yaw);
  const rot = (u) => [u[0] * cy + u[2] * sy, u[1], -u[0] * sy + u[2] * cy];
  const R0 = rot(F0), R1 = rot(L1), R2 = rot(L2);
  const [dr, dw, dp] = b.wd, a = dw * t + dp, sd = Math.sin(a), cd = Math.cos(a);
  const p = [b.c[0] + R0[0] + dr * sd, b.c[1] + R0[1], b.c[2] + R0[2] + dr * cd];
  const v = [R1[0] + dr * dw * cd, R1[1], R1[2] - dr * dw * sd];
  const ac = [R2[0] - dr * dw * dw * sd, R2[1], R2[2] - dr * dw * dw * cd];
  const beat = b.hz * t + b.bp, k = Math.floor(beat), u = beat - k;
  const e0 = brdBeatOn(i, k), e1 = brdBeatOn(i, k + 1), w = u * u * (3 - 2 * u);
  return { p, v, a: ac, flap: e0 + (e1 - e0) * w, beat };
}
// ── </paths>

/** The table packed for the shader: 8 vec4 per bird (see BRD_VERT_PARS). */
function brdPack() {
  const n = GULLS.length, A = new Float32Array(n * 32);
  GULLS.forEach((b, i) => {
    const f = BRD_FIT[i];
    A.set([
      b.c[0], b.c[1], b.c[2], b.yaw,
      b.r[0], b.r[1], f.om, b.ps0,
      b.m8, b.q, b.ay, b.py,
      b.wd[0], b.wd[1], b.wd[2], b.size,
      f.c[0], f.c[1], f.c[2], f.c[3],
      f.d[0], f.d[1], f.d[2], f.d[3],
      b.hz, b.bp, b.L, b.seed,
      b.n[0], b.n[1], b.off, 1 + b.m8,
    ], i * 32);
  });
  return A;
}

/**
 * Which gulls may fly where the ship now lies: 1, or 0 for a gull whose air (its
 * loop, widened by its wander, at the bottom of its sink) comes within BRD_LAND of
 * the ground — the rendered terrain and islands, and the height fields under them.
 */
function brdLandMask(out) {
  carrier.updateMatrixWorld();
  for (let i = 0; i < GULLS.length; i++) {
    const b = GULLS[i], cy = Math.cos(b.yaw), sy = Math.sin(b.yaw), y = b.c[1] - Math.abs(b.ay);
    let ok = 1;
    for (let s = 0; s < 24 && ok; s++) {
      const P = brdLoop(b, s / 24 * 2 * Math.PI)[0];
      for (let w = 0; w < 5 && ok; w++) {
        const r = w ? b.wd[0] : 0, a = w * Math.PI / 2;
        _bv1.set(b.c[0] + P[0] * cy + P[2] * sy + r * Math.sin(a), y,
          b.c[2] - P[0] * sy + P[2] * cy + r * Math.cos(a));
        carrier.localToWorld(_bv1);
        let g = Math.max(terrainHeightAt(_bv1.x, _bv1.z), islandHeightAt(_bv1.x, _bv1.z),
          terRenderedY(_bv1.x, _bv1.z));
        for (let n = 0; n < ISL_N; n++) g = Math.max(g, islRenderedY(n, _bv1.x, _bv1.z));
        if (_bv1.y - g < BRD_LAND) ok = 0;
      }
    }
    out[i] = ok;
  }
}

// ── the gull, authored as ONE side (+x) in real units (+z = bill, +y = back) and
//    mirrored at build: 38 triangles a side. Per vertex: top colour, under colour and
//    a wing flag (the shader folds wing vertices about the shoulder and the wrist). ──
const BRD_SHOULDER = 0.05, BRD_WRIST = 0.32;   // semi-span 0.70 → a 1.40 wingspan
const W_ = '#f4f4f0', WU = '#eceeee', GR = '#a9b2ba', GE = '#c9cfd4';
const BK = '#18181a', BU = '#3b3c40', YB = '#e2b22c';
// body points
const PB = [0, -0.004, 0.37], PHN = [0, 0.012, 0.30], PBS = [0.013, 0.004, 0.30], PBL = [0, -0.014, 0.30];
const PHT = [0, 0.056, 0.25], PHS = [0.036, 0.022, 0.25], PHB = [0, -0.026, 0.26];
const PNT = [0, 0.062, 0.12], PNS = [0.066, 0.006, 0.10], PBB = [0, -0.066, 0.06];
const PRT = [0, 0.040, -0.12], PRS = [0.046, 0.002, -0.10], PRB = [0, -0.030, -0.10];
const PTT = [0, 0.022, -0.28], PTS = [0.072, 0.022, -0.25];
// wing points (y = 0.03, the wing root sits a little above the body's centre line)
const QSL = [BRD_SHOULDER, 0.03, 0.13], QST = [BRD_SHOULDER, 0.03, -0.09];
const QWL = [BRD_WRIST, 0.03, 0.135], QWT = [BRD_WRIST, 0.03, -0.075];
const QHL = [0.50, 0.026, 0.095], QHT = [0.50, 0.026, -0.065];
const QKL = [0.54, 0.025, 0.085], QKT = [0.54, 0.025, -0.06];
const QML = [0.625, 0.023, 0.045], QMT = [0.62, 0.023, -0.045], QMI = [0.665, 0.022, -0.012];
const QP = [0.70, 0.02, -0.035];
// [a, b, c, top colour(s), under colour, wing]  — a colour may be [ca, cb, cc] per vertex
const BRD_TRIS = [
  [PB, PHN, PBS, YB, YB, 0], [PB, PBS, PBL, YB, YB, 0],                       // bill
  [PHN, PHT, PHS, W_, W_, 0], [PHN, PHS, PBS, W_, W_, 0], [PBS, PHS, PHB, W_, W_, 0],
  [PBL, PBS, PHB, W_, W_, 0],                                                   // head
  [PHT, PNT, PNS, W_, W_, 0], [PHT, PNS, PHS, W_, W_, 0], [PHS, PNS, PBB, W_, W_, 0],
  [PHS, PBB, PHB, W_, W_, 0],                                                   // neck, breast
  [PNT, PRT, PRS, GR, GR, 0], [PNT, PRS, PNS, GR, GR, 0],                       // mantle
  [PNS, PRS, PRB, W_, W_, 0], [PNS, PRB, PBB, W_, W_, 0],                       // belly
  [PRT, PTS, PTT, W_, W_, 0], [PRT, PRS, PTS, W_, W_, 0], [PRS, PRB, PTS, W_, W_, 0],
  // arm: grey above (whiter toward the trailing edge — the secondaries' white tips)
  [QSL, QWL, QWT, [GR, GR, GE], WU, 1], [QSL, QWT, QST, [GR, GE, GE], WU, 1],
  // hand
  [QWL, QHL, QHT, [GR, GR, GE], WU, 1], [QWL, QHT, QWT, [GR, GE, GE], WU, 1],
  [QHL, QKL, QKT, GR, WU, 1], [QHL, QKT, QHT, GR, WU, 1],
  // black primaries with the white "mirror" spot set in from the tip
  [QKL, QML, QMT, BK, BU, 1], [QKL, QMT, QKT, BK, BU, 1],
  [QML, QP, QMI, BK, BU, 1], [QMI, QP, QMT, BK, BU, 1], [QML, QMI, QMT, W_, WU, 1],
];
// the leading-edge web: a strip BRD_WEB deep under the leading edge, shoulder to tip,
// so a wing seen exactly edge-on still covers an unbroken row of pixels (flag 2: a
// wing vertex whose winding is left as authored — the strip is vertical)
const BRD_WEB = 0.03;
{
  const LE = [QSL, QWL, QHL, QKL, QML, QP], dn = (p) => [p[0], p[1] - BRD_WEB, p[2]];
  for (let i = 1; i < LE.length; i++) {
    const a = LE[i - 1], b = LE[i], col = i < 4 ? GR : BK, und = i < 4 ? WU : BU;
    BRD_TRIS.push([a, b, dn(b), col, und, 2], [a, dn(b), dn(a), col, und, 2]);
  }
}

// ── the vertex program: path → lift-vector basis → wing fold. ──
const BRD_N = GULLS.length;
const BRD_VERT_PARS = /* glsl */`
uniform float uBT;
uniform vec4 uGull[${BRD_N * 8}];   // per bird (gl_InstanceID * 8 + …):
  // 0 centre xyz, yaw · 1 half-axes x/z, warp rate, phase · 2 eight, flattening,
  // climb amplitude, climb phase · 3 wander radius, rate, phase; size · 4/5 warp sin/cos
  // harmonics 1-4 · 6 beat Hz, beat phase, slot beats, seed · 7 bout beats sinking,
  // climbing; slot offset; climbs per loop
uniform float uBK[${BRD_N}];        // 1 = fly, 0 = this gull's air meets land here
attribute float aWing;
attribute vec3 aUnder;
varying vec3 vBirdUnder;
uint brdMix(uint x) {
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return x;
}
float brdHash(float k, float seed) {
  return float(brdMix(uint(int(k)) * 0x9E3779B9u + uint(int(seed)))) / 4294967296.0;
}
float brdWarp(int gi, float ps) {
  vec4 C = uGull[gi + 4], D = uGull[gi + 5];
  return ps + C.x * sin(ps) + D.x * cos(ps) + C.y * sin(2.0 * ps) + D.y * cos(2.0 * ps)
            + C.z * sin(3.0 * ps) + D.z * cos(3.0 * ps) + C.w * sin(4.0 * ps) + D.w * cos(4.0 * ps);
}
float brdBeatOn(int gi, float k) {
  vec4 E = uGull[gi + 6], N = uGull[gi + 7], B = uGull[gi + 1];
  float L = E.z, kq = k + N.z, j = floor(kq / L), kk = kq - j * L;
  float ts = ((j + 0.5) * L - N.z - E.y) / E.x;
  float w = brdWarp(gi, B.z * ts + B.w);
  float rise = 0.5 + 0.5 * cos(N.w * w + uGull[gi + 2].w) * sign(B.z);
  float n = min(L, floor(N.x + (N.y - N.x) * rise + brdHash(j, E.w) * 2.99));
  float s0 = floor(brdHash(j, E.w + 9.0) * (L - n + 0.999));
  return (kk >= s0 && kk < s0 + n) ? 1.0 : 0.0;
}
`;
const BRD_VERT_BODY = /* glsl */`
  int gi = gl_InstanceID * 8;
  vec4 GA = uGull[gi], GB = uGull[gi + 1], GC = uGull[gi + 2], GD = uGull[gi + 3];
  vec4 WC = uGull[gi + 4], WD = uGull[gi + 5], GE = uGull[gi + 6], GN = uGull[gi + 7];
  float t = uBT, om = GB.z, ps = om * t + GB.w;
  // the fitted time warp (birds.js brdFit) and its exact derivatives
  float th = ps, t1 = 1.0, t2 = 0.0;
  for (int i = 0; i < 4; i++) {
    float kf = float(i + 1), sk = sin(kf * ps), ck = cos(kf * ps);
    th += WC[i] * sk + WD[i] * ck;
    t1 += kf * (WC[i] * ck - WD[i] * sk);
    t2 -= kf * kf * (WC[i] * sk + WD[i] * ck);
  }
  t1 *= om; t2 *= om * om;
  // the loop as a function of th (value, d/dth, d2/dth2), before its yaw
  float rx = GB.x, rz = GB.y, q = GC.y, mh = GN.w;
  float s = sin(th), c = cos(th);
  vec3 F0 = vec3(rx * s, 0.0, 0.0), F1 = vec3(rx * c, 0.0, 0.0), F2 = vec3(-rx * s, 0.0, 0.0);
  if (GC.x > 0.5) {
    float s2 = sin(2.0 * th), c2 = cos(2.0 * th), s6 = sin(6.0 * th), c6 = cos(6.0 * th);
    F0.z = rz * (s2 - q * s6); F1.z = rz * (2.0 * c2 - 6.0 * q * c6); F2.z = rz * (-4.0 * s2 + 36.0 * q * s6);
  } else {
    float s3 = sin(3.0 * th), c3 = cos(3.0 * th);
    F0.z = rz * (c - q * c3); F1.z = rz * (-s + 3.0 * q * s3); F2.z = rz * (-c + 9.0 * q * c3);
  }
  // one climb and one sink per loop (per lobe of an eight)
  float ph = mh * th + GC.w;
  F0.y = GC.z * sin(ph); F1.y = GC.z * mh * cos(ph); F2.y = -GC.z * mh * mh * sin(ph);
  // …then the chain rule to time
  vec3 L0 = F0, L1 = F1 * t1, L2 = F2 * (t1 * t1) + F1 * t2;
  float cy = cos(GA.w), sy = sin(GA.w);
  mat2 Ry = mat2(cy, -sy, sy, cy);     // (x, z) → (x cy + z sy, -x sy + z cy)
  L0.xz = Ry * L0.xz; L1.xz = Ry * L1.xz; L2.xz = Ry * L2.xz;
  // …and the whole loop wandering on a slow circle
  float dw = GD.y * t + GD.z, sd = sin(dw), cd = cos(dw);
  vec3 P = GA.xyz + L0 + vec3(GD.x * sd, 0.0, GD.x * cd);
  vec3 V = L1 + vec3(GD.x * GD.y * cd, 0.0, -GD.x * GD.y * sd);
  vec3 Ac = L2 - vec3(GD.x * GD.y * GD.y * sd, 0.0, GD.x * GD.y * GD.y * cd);
  // basis: nose down the velocity, back along the lift (acceleration + g, less drag)
  vec3 Z = normalize(V);
  vec3 lift = Ac + vec3(0.0, ${BRD_G.toFixed(2)}, 0.0);
  vec3 Y = normalize(lift - dot(lift, Z) * Z);
  vec3 X = cross(Y, Z);
  // WING-BEAT: bouts of whole beats, the envelope ramping across one beat at each edge
  float beat = GE.x * t + GE.y, k = floor(beat), u = beat - k;
  float env = mix(brdBeatOn(gi, k), brdBeatOn(gi, k + 1.0), smoothstep(0.0, 1.0, u));
  float phi = 6.2831853 * beat, sp = sin(phi), sw0 = GE.w;
  float glide = 1.0 - env;
  // a glide keeps correcting: rolling and pitching a few degrees, never on rails
  float roll = glide * (0.11 * sin(1.31 * t + sw0) + 0.06 * sin(2.93 * t + 1.7 * sw0));
  float pitch = glide * (0.05 * sin(1.07 * t + 2.3 * sw0) + 0.03 * sin(2.41 * t + 0.6 * sw0));
  float cr = cos(roll), sr = sin(roll), cp = cos(pitch), spt = sin(pitch);
  vec3 Xb = X * cr + Y * sr, Yb = Y * cr - X * sr;
  vec3 Zb = Z * cp + Yb * spt; Yb = Yb * cp - Z * spt;
  // arm: raised a little in the glide, ±0.50 rad in the stroke
  float A1 = mix(0.09 + 0.04 * sin(0.8 * t + sw0), 0.10 + 0.50 * sp, env);
  // hand: bowed down in the glide; in the stroke it LAGS the arm, so the tip trails
  float A2 = mix(-0.24, -0.04 + 0.38 * sin(phi - 0.9), env);
  // hand sweep: swept back in the glide (the gull's M), folded on every upstroke
  float up = max(cos(phi), 0.0);
  float Sw = mix(0.36 + 0.08 * sin(0.9 * t + 1.3 * sw0), 0.10 + 0.50 * up * up, env);
  vec3 lp = position * GD.w;
  if (aWing > 0.5) {
    float d = abs(lp.x), sg = sign(lp.x);
    // gliding, one wrist then the other flexes: the hand trims the roll
    float A2s = A2 + glide * 0.10 * sin(1.7 * t + sw0) * sg;
    float e0 = ${BRD_SHOULDER.toFixed(3)} * GD.w, e1 = ${BRD_WRIST.toFixed(3)} * GD.w;
    float ri = clamp(d, e0, e1) - e0, ro = max(d - e1, 0.0);
    float rs = ro * cos(Sw);
    lp.z -= ro * sin(Sw);
    lp.x = sg * (e0 + ri * cos(A1) + rs * cos(A1 + A2s));
    lp.y += ri * sin(A1) + rs * sin(A1 + A2s);
  }
  lp.y -= 0.04 * GD.w * env * sp;      // the body heaves against the stroke
  // a gull about to pass through the lens is skipped for those frames, and one whose
  // air meets land where the ship lies is not drawn at all
  vec4 wc = modelMatrix * vec4(P, 1.0);
  float keep = uBK[gl_InstanceID] * smoothstep(${(BRD_NEAR * 0.5).toFixed(2)}, ${BRD_NEAR.toFixed(2)}, distance(wc.xyz, cameraPosition));
  vec3 transformed = P + (Xb * lp.x + Yb * lp.y + Zb * lp.z) * keep;
  vBirdUnder = aUnder;
`;

let brdMesh = null, brdUni = null, brdVis = null, brdGull = null, brdKeep = null;
let _bt = BRD_T0, _bvis = 0, _bArm = false, _bPX = NaN, _bPZ = NaN, _bPY = NaN;

/** Build the one mesh: geometry, material, the packed table. */
function brdBuild() {
  const pos = [], col = [], und = [], wing = [];
  const cv = new THREE.Color(), cu = new THREE.Color();
  const push = (a, b, c, top, under, w) => {
    // wing panels are wound back-face-DOWN, so gl_FrontFacing picks back vs belly
    if (w === 1) {
      const ux = b[0] - a[0], uz = b[2] - a[2], vx = c[0] - a[0], vz = c[2] - a[2];
      if (uz * vx - ux * vz < 0) { const t = b; b = c; c = t; top = Array.isArray(top) ? [top[0], top[2], top[1]] : top; }
    }
    cu.set(under);
    [a, b, c].forEach((p, i) => {
      cv.set(Array.isArray(top) ? top[i] : top);
      pos.push(p[0], p[1], p[2]); col.push(cv.r, cv.g, cv.b); und.push(cu.r, cu.g, cu.b);
      wing.push(w ? 1 : 0);
    });
  };
  const m = (p) => [-p[0], p[1], p[2]];
  for (const t of BRD_TRIS) {
    push(t[0], t[1], t[2], t[3], t[4], t[5]);
    const tm = Array.isArray(t[3]) ? [t[3][0], t[3][2], t[3][1]] : t[3];
    push(m(t[0]), m(t[2]), m(t[1]), tm, t[4], t[5]);   // …and its mirror image
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aUnder', new THREE.Float32BufferAttribute(und, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0,
    side: THREE.DoubleSide,
  });
  mat.defines = { STANDARD: '' };
  mat.customProgramCacheKey = () => 'gulls';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, HAZE_U);
    sh.uniforms.uBT = brdUni; sh.uniforms.uBV = brdVis;
    sh.uniforms.uGull = brdGull; sh.uniforms.uBK = brdKeep;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + BRD_VERT_PARS)
      .replace('#include <begin_vertex>', BRD_VERT_BODY);
    // the fade is a screen-space dither (no blending, so no second program)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uBV;\nvarying vec3 vBirdUnder;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' +
        '  if (uBV < 1.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= uBV) discard;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= gl_FrontFacing ? vColor : vBirdUnder;')
      // light bounced off the sea and the sky: a gull's white belly still reads white
      // from below, where the sun alone would leave it a grey silhouette
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' +
        '  totalEmissiveRadiance += diffuseColor.rgb * (gl_FrontFacing ? 0.05 : 0.24);');
  };
  const mesh = new THREE.InstancedMesh(geo, mat, BRD_N);
  mesh.frustumCulled = false;          // every vertex is placed by the shader
  mesh.matrixAutoUpdate = false;       // identity under the carrier: paths are ship-local
  carrier.add(mesh);
  return mesh;
}

if (NATURE) {
  natQuiet(() => {
    brdUni = { value: 0 }; brdVis = { value: 1 };
    brdGull = { value: brdPack() }; brdKeep = { value: new Float32Array(BRD_N).fill(1) };
    brdMesh = brdBuild();
  }, 0x5EAB12D);
  // the page opens on the deck: there from the first frame, no fade-in
  _bArm = _catPhase === 1;
  _bvis = _catPhase !== 0 ? 1 : 0;
  brdMesh.visible = _bvis > 0;

  // always:true — the start screen is where they live. Their clock follows scaled
  // time (slow-mo slows them too), stops on pause, and only runs while they show.
  registerSystem('birds', 38, (dt, t, rdt) => {
    if (_catPhase === 1) { _bArm = true; _bvis = 1; }       // the start screen
    else if (_catPhase === 2) _bvis = _bArm ? 1 : 0;          // its stroke, not a relaunch's
    else {
      _bArm = false;
      if (_bvis > 0) {
        // the sortie is flying: fade while the ship falls away (they are sub-pixel by
        // the end); a jump far from the ship (a match spawn) drops them at once
        camera.getWorldPosition(_bv1);
        const dx = _bv1.x - carrier.position.x, dz = _bv1.z - carrier.position.z;
        _bvis = dx * dx + dz * dz > BRD_DROP * BRD_DROP ? 0 : Math.max(0, _bvis - rdt / BRD_FADE);
      }
    }
    const on = _bvis > 0;
    if (brdMesh.visible !== on) brdMesh.visible = on;
    if (!on) return;
    // the ship was (re)parked: which gulls' air is clear of land here
    const cp = carrier.position;
    if (cp.x !== _bPX || cp.z !== _bPZ || carrier.rotation.y !== _bPY) {
      _bPX = cp.x; _bPZ = cp.z; _bPY = carrier.rotation.y;
      brdLandMask(brdKeep.value);
    }
    if (G.state !== 'paused') _bt += dt;
    brdUni.value = _bt;
    brdVis.value = _bvis;
  }, { always: true });

  // dev handle for probes: the flock table, the path mirror (brdAt(i, t)), the land
  // mask, a clock seek (to stage a frame), live ship-local + world positions of every gull
  if (G.dev) {
    window.__BIRDS = {
      gulls: GULLS, fit: BRD_FIT, at: brdAt, mesh: brdMesh, t: () => _bt, vis: () => _bvis,
      seek: (t) => { _bt = t; },
      keep: () => Array.from(brdKeep.value),
      positions: () => GULLS.map((b, i) => {
        const s = brdAt(i, _bt);
        const w = carrier.localToWorld(new THREE.Vector3(s.p[0], s.p[1], s.p[2]));
        return { local: s.p, world: [w.x, w.y, w.z], speed: Math.hypot(s.v[0], s.v[1], s.v[2]), flap: s.flap, keep: brdKeep.value[i] };
      }),
    };
  }
}

export {
  GULLS,
  brdAt,
};
