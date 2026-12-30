// VAPOR STRIKE — src/enemies/bomber.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { FX_LOW, renderer, scene } from '../render/renderer.js';
import { SUN_DIR } from '../render/sky.js';
import { NATURE, natQuiet, natRng } from '../world/nature.js';
import { HULL } from '../world/haze.js';
import { natBake, natCompile, natSoon } from '../world/landArt.js';
import { M, clamp, curve, foil, line, mix, newPart, pack, shade, smooth, soft, span, step, vert, web, wing } from '../entities/su57/airframe.js';
import { SKIN, pen } from '../entities/su57/skin.js';
import { BOSS_K, BOSS_NAC_X, BOSS_TURRETS } from './boss.js';

// ══════════════════════════════════════════════════════════════
// SECTION: BOMBER — the boss's true shape and skin  (NATURE only)
//
// boss.js still builds its bomber of plates and boxes, flies it, shoots from it and breaks it up,
// because all that is the game. This module hangs a real one on the same twelve meshes: hull,
// two wings, fins, cockpit panes and six turrets, each a part that can come off.
//  • Hull and wings are one skin, like the jets' (airframe.js, whose tools it is built with): two
//    height fields, top() and belly(), over one outline. Here the rows of points run along the
//    flight, one at every `s` from the middle (0) out to the tip, where the wing bends up into its
//    winglet: s goes on along the bend.
//  • A turret stands on a swelling of that skin, at the very place boss.js shoots from.
//  • Four engines hang under it, in pairs, with intakes to look into. The flames are burner.js's.
//  • It is lit, painted and lined like the jets (skin.js: SKIN, pen), and throws a shadow on itself:
//    fins and turrets on its back.
// All measures are boss.js's design units (nose to -Z); BOSS_K makes them the world's.
// Visual only: nothing here is asked by the game. No THREE object is made after boot.
// ══════════════════════════════════════════════════════════════
const XJ = 13.2;                                  // where a wing is bolted to the hull
const XT = 44, XE = 52.8;                         // from where on it bends up; the end of the winglet
/** The sheets: the top in the left half, the belly in the right, |x| across, z down. In their empty front corners lie the fins and a
 *  turret's plan (left), and the engines' flanks (right). */
const SHEET = { X: 54, Z0: -39, ZL: 76 }, RS = 2048;
const FINS = { x: 36, z: -55.5 }, GUNS = { x: 21, z: -30 }, FLANKS = { x: 23, z: -38, w: 19 };

// ── the outline: where skin begins and ends at s
const LEAD = curve([[0, -38], [0.7, -37.75], [1.8, -36.9], [3.6, -34.7], [6.2, -30.0], [8.6, -24.2], [10.8, -18.2], [13.0, -12.6], [16.0, -8.2], [20.0, -4.0], [46.5, 22.4]]);
const TRAIL = curve([[0, 35.4], [3, 34.8], [6.5, 32.6], [10, 28.6], [12.8, 25.6], [16, 24.6], [20, 25.2], [30, 27.7], [40, 30.0], [46.5, 31.4]]);
const tipLead = line([[XT, LEAD(XT)[1]], [47.4, 23.5], [XE - 0.5, 28.6], [XE, 29.8]]), tipTrail = line([[XT, TRAIL(XT)[1]], [47.4, 31.7], [XE - 0.5, 32.5], [XE, 32.2]]);
const lead = (s) => (s <= XT ? LEAD(s)[1] : tipLead(s)), trail = (s) => (s <= XT ? TRAIL(s)[1] : tipTrail(s));
/** Half the hull's width at z, in front of the wings. */
const EDGE = curve(Array.from({ length: 41 }, (_, i) => { const x = 13.6 * Math.pow(i / 40, 1.4); return [LEAD(x)[1], x]; }));
/** The plane the wing lies in: it droops outward. */
const datum = (x) => -2.2 * Math.pow(clamp((Math.abs(x) - 14) / 32, 0, 1.2), 2);
const THICK = curve([[0, 2.3], [10, 2.2], [XJ, 2.05], [17, 1.72], [24, 1.30], [33, 0.92], [XT, 0.55], [47.4, 0.36], [XE, 0.16]]);      // half the wing's thickness
/** The body: [z, above the plane, below it]. */
const BODY = curve([[-38, 0.03, 0.03], [-37.2, 0.55, 0.50], [-36, 0.98, 0.85], [-34, 1.42, 1.20], [-31, 1.85, 1.60], [-27, 2.25, 2.00], [-22, 2.65, 2.40], [-16, 3.02, 2.75], [-10, 3.20, 3.00], [0, 3.30, 3.15],
  [10, 3.30, 3.05], [18, 3.10, 2.60], [25, 2.30, 1.90], [30, 1.35, 1.10], [33.5, 0.60, 0.50], [35.4, 0.12, 0.10]]);
/** The raised roof over the crew: [z, how high, half as wide]. */
const HOOD = curve([[-32.6, 0, 2.0], [-31.8, 0.28, 2.3], [-30.4, 1.00, 2.7], [-29.2, 1.46, 2.9], [-27.5, 1.62, 3.0], [-25.5, 1.45, 3.0], [-23, 0.90, 2.8], [-21, 0.42, 2.5], [-19.5, 0.12, 2.2], [-18, 0, 2.0]]);
const bodyWide = (z) => mix(EDGE(z)[1], 14 - 3.6 * step(14, 34, z), step(-14, -5, z));
const near = (x, z) => clamp(Math.min(z - lead(x), trail(x) - z) / 3.5);
function top(x, z) {
  x = Math.abs(x);
  const a = lead(x), c = (z - a) / (trail(x) - a), u = x / bodyWide(z), C = HOOD(z), v = x / C[2];
  let y = soft(u < 1 ? BODY(z)[1] * Math.pow(1 - Math.pow(u, 2.4), 0.85) : -8 * (u - 1), datum(x) + THICK(x)[1] * foil(c), 0.02 + 1.1 * near(x, z));
  if (v < 1) y += C[1] * Math.pow(1 - Math.pow(v, 2.8), 0.9);
  // a turret stands on a swelling: level under it, and running out behind
  for (const [tx, ty, tz] of BOSS_TURRETS) {
    if (tx < 0 || Math.abs(x - tx) > 6.3) continue;
    const r = Math.hypot((x - tx) / 6.3, (z - tz) / (z < tz ? 6.6 : 12));
    if (r < 1) y = mix(y, Math.max(y, ty - 0.12), 1 - step(0.68, 1, r));
  }
  return y;
}
function belly(x, z) {
  x = Math.abs(x);
  const a = lead(x), c = (z - a) / (trail(x) - a), u = x / bodyWide(z);
  return -soft(u < 1 ? BODY(z)[2] * Math.pow(1 - Math.pow(u, 3.0), 0.9) : -8 * (u - 1), -datum(x) + 0.80 * THICK(x)[1] * foil(c), 0.02 + 0.9 * near(x, z));
}
/** The bend at the tip: where s is there, and how far the wing is tilted. */
const TILT = Math.atan((datum(XT) - datum(XT - 0.1)) / 0.1), BEND = 2.6, UP = 1.18, S1 = XT + BEND * (UP - TILT);
const bend = (s) => {
  const q = TILT + (Math.min(s, S1) - XT) / BEND, r = Math.max(s - S1, 0);
  return [XT + BEND * (Math.sin(q) - Math.sin(TILT)) + r * Math.cos(UP), datum(XT) - BEND * (Math.cos(q) - Math.cos(TILT)) + r * Math.sin(UP), q * step(XT, XT + 1, s)];
};
/** A point of the skin: `s` out along the wing, `v` from the leading edge (0) to the trailing edge (1), close together in front. */
function surf(s, v, under) {
  const o = Math.abs(s), a = lead(o), c = v * v, z = a + (trail(o) - a) * c;
  if (o <= XT) return [s, v <= 0 || v >= 1 ? datum(o) : under ? belly(o, z) : top(o, z), z];
  const [x, y, q] = bend(o), t = THICK(o)[1] * foil(c) * (under ? -0.8 : 1);
  return [x - Math.sin(q) * t, y + Math.cos(q) * t, z];
}
/** …and which way it faces: from the slopes themselves, so nothing shows where two parts meet. */
function facing(s, v, under) {
  const v0 = Math.max(v - 0.004, 0), v1 = Math.min(v + 0.004, 1), s0 = s - 0.04, s1 = Math.min(s + 0.04, XE), a = surf(s0, v, under), b = surf(s1, v, under), c = surf(s, v0, under), d = surf(s, v1, under);
  const p = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], q = [d[0] - c[0], d[1] - c[1], d[2] - c[2]], k = under ? 1 : -1, n = [k * (p[1] * q[2] - p[2] * q[1]), k * (p[2] * q[0] - p[0] * q[2]), k * (p[0] * q[1] - p[1] * q[0])], l = Math.hypot(...n) || 1;
  return n.map((e) => e / l);
}

const topUV = (x, z) => [Math.abs(x) / SHEET.X * 0.5, 1 - (z - SHEET.Z0) / SHEET.ZL], bellyUV = (x, z) => [0.5 + Math.abs(x) / SHEET.X * 0.5, 1 - (z - SHEET.Z0) / SHEET.ZL];
const put = (P, p, uv, m = M.PAINT, ao = 1, h = 0) => vert(P, p, uv, uv, m, h, ao);
const plain = [0.995, 0.995], red = bellyUV(52.9, -34);                     // a bare corner of the sheets; a red one
/** The same part on the left. */
function other(P) {
  const Q = newPart();
  for (const v of P.V) Q.V.push({ ...v, p: [-v.p[0], v.p[1], v.p[2]], n: v.n && [-v.n[0], v.n[1], v.n[2]] });
  for (let i = 0; i < P.I.length; i += 3) Q.I.push(P.I[i], P.I[i + 2], P.I[i + 1]);
  return Q;
}
/** Turn the faces of a part whose points know which way they look. */
function outward(P) {
  for (let i = 0; i < P.I.length; i += 3) {
    const [a, b, c] = [P.V[P.I[i]], P.V[P.I[i + 1]], P.V[P.I[i + 2]]], u = [0, 1, 2].map((k) => b.p[k] - a.p[k]), v = [0, 1, 2].map((k) => c.p[k] - a.p[k]), n = [0, 1, 2].map((k) => a.n[k] + b.n[k] + c.n[k]);
    if ((u[1] * v[2] - u[2] * v[1]) * n[0] + (u[2] * v[0] - u[0] * v[2]) * n[1] + (u[0] * v[1] - u[1] * v[0]) * n[2] < 0) [P.I[i + 1], P.I[i + 2]] = [P.I[i + 2], P.I[i + 1]];
  }
  return P;
}

/** Hull and wing, right half: { core, wing }, lists of parts. */
function skin() {
  const S = [0, 0.4, 0.9, 1.4, 1.9, 2.35, 2.7, 3.0, 3.5, 4.2, 5.0, 5.8, 6.7, 7.7, 8.8, 9.9, 11.0, 12.1, XJ];
  for (let s = XJ + 0.75; s < 23.6; s += 0.75) S.push(s); S.push(24.6, 25.8); for (let s = 26.7; s < 39.8; s += 0.75) S.push(s); S.push(40.6, 41.8, 43, XT);
  for (let i = 1; i <= 7; i++) S.push(mix(XT, S1, i / 7)); for (const q of [0.3, 0.6, 0.85]) S.push(mix(S1, XE - 0.5, q)); S.push(XE - 0.5, XE - 0.2, XE);
  const j = S.indexOf(XJ), core = [], out = [], N = 260;
  for (const under of [false, true]) {
    const cols = under ? 42 : 70;
    // points gather where it curves
    let U = S.map((s) => {
      const L = [0], Q = Array.from({ length: N + 1 }, (_, i) => surf(s, i / N, under));
      for (let i = 1; i <= N; i++) {
        const a = Q[Math.max(i - 2, 0)], b = Q[i - 1], c = Q[i], w = Math.abs(Math.atan2(c[1] - b[1], c[2] - b[2]) - Math.atan2(b[1] - a[1], b[2] - a[2] || 1e-6));
        L.push(L[i - 1] + Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]) + (i > 1 ? 1.7 * Math.min(w, 0.6) : 0));
      }
      const row = []; let k = 0;
      for (let i = 0; i < cols; i++) { const t = L[N] * i / (cols - 1); while (k < N - 1 && L[k + 1] < t) k++; row.push(i === cols - 1 ? 1 : (k + clamp((t - L[k]) / (L[k + 1] - L[k] || 1))) / N); }
      return row;
    });
    // …and stay in line with those of the next row
    for (let n = 0; n < 5; n++) U = U.map((u, i) => (i === 0 || i === U.length - 1 ? u : u.map((v, k) => (U[i - 1][k] + 2 * v + U[i + 1][k]) / 4)));
    for (const [list, a, b] of [[core, 0, j + 1], [out, j, S.length]]) {
      const P = newPart();
      web(P, S.slice(a, b).map((s, i) => U[a + i].map((v) => { const p = surf(s, v, under), id = put(P, p, (under ? bellyUV : topUV)(s, p[2])); P.V[id].n = facing(s, v, under); if (s === 0) { P.V[id].n[0] = 0; } return id; })));
      list.push(outward(P));
    }
  }
  // where a wing was torn off: a rib, dark, on either side of the gap
  for (const [list, d, n] of [[core, 0.02, 1], [out, -0.02, -1]]) {
    const P = newPart();
    web(P, [0, 1].map((k) => Array.from({ length: 25 }, (_, i) => { const p = surf(XJ, i / 24, k === 1), id = put(P, [XJ + d * 0, p[1], p[2]], plain, M.TRIM, 0.5); P.V[id].n = [n, 0, 0]; P.V[id].fixed = true; return id; })));
    list.push(outward(P));
  }
  return { core, out };
}

// ── the engines: [z, how far along to its nozzle's place, half width, roof, floor, how square]
const POD = curve([[-3, 0, 3.12, -1.30, -5.90, 8], [0, 0.05, 3.14, -1.00, -6.15, 7], [6, 0.20, 3.16, -0.60, -6.20, 6], [12, 0.45, 3.15, -0.20, -6.00, 5], [18, 0.75, 3.08, 0.10, -5.65, 4], [23, 0.95, 2.95, 0.30, -5.30, 3], [26, 1.00, 2.80, 0.40, -5.20, 2.2]]);
const MOUTH = [6.72, 13.02], NOZ_Y = -2.4;        // the middles of the two intakes
function pods() {
  const parts = [], n = 37;
  [BOSS_NAC_X[2], BOSS_NAC_X[3]].forEach((xn, e) => {
    const mid = (z) => mix(MOUTH[e], xn, POD(z)[1]);
    /** How far the lip is raked: its roof reaches forward. */
    const rake = (y, z) => (2.6 * clamp((-1.3 - y) / 4.6) - 1.0) * (1 - step(-3, 3, z));
    const ring = (z, a, sh) => {
      const T = POD(z), q = a * Math.PI * 2, c = Math.cos(q), s = Math.sin(q), k = 2 / T[5], y = (T[3] + T[4]) / 2 + Math.sign(s) * Math.pow(Math.abs(s), k) * ((T[3] - T[4]) / 2 - sh);
      return [mid(z) + Math.sign(c) * Math.pow(Math.abs(c), k) * (T[2] - sh), y, z + rake(y, z)];
    };
    const out = newPart(), axis = (p) => [p[0] - mid(p[2]), p[1] - (POD(p[2])[3] + POD(p[2])[4]) / 2, 0];
    web(out, [-3, -2.8, -2.2, -1.2, 0, 2, 4.5, 7.5, 10.5, 13.5, 16.5, 19, 21.5, 23.5, 25, 26].map((z) => Array.from({ length: n }, (_, i) => { const p = ring(z, i / (n - 1), 0); return put(out, p, bellyUV(FLANKS.x + clamp(z, -3, 26), FLANKS.z + i / (n - 1) * FLANKS.w)); })));
    smooth(out, axis);
    const duct = newPart(), rows = [];
    // (what a face is made of hangs on its points, so where that changes there are two rows in one place)
    for (const [k, sh, m, ao] of [[0, 0, M.PAINT, 1], [-0.03, 0.06, M.PAINT, 1], [0.15, 0.16, M.PAINT, 0.9], [0.15, 0.16, M.DUCT, 0.62], [1.7, 0.24, M.DUCT, 0.34], [4, 0.36, M.DUCT, 0.12], [7.5, 0.70, M.DUCT, 0.02]])
      rows.push(Array.from({ length: n }, (_, i) => { const p = ring(-3, i / (n - 1), sh); p[2] += k - (k > 1 ? rake(p[1], -3) * clamp((k - 1) / 5) : 0); const id = put(duct, p, plain, m, ao); duct.V[id].fixed = true; return id; }));
    web(duct, rows); smooth(duct, (p) => axis([p[0], p[1], -3]).map((v) => -v));
    const end = newPart(), hub = put(end, [mid(-3), -3.6, 5.2], plain, M.VOID, 0.03), rim = rows[rows.length - 1].map((i) => put(end, duct.V[i].p, plain, M.VOID, 0.03));
    for (let i = 0; i + 1 < n; i++) end.I.push(hub, rim[i], rim[i + 1]);
    end.V.forEach((v) => { v.fixed = true; }); smooth(end, () => [0, 0, -1]);
    parts.push(out, duct, end, ...nozzle(xn));
  });
  return parts;
}
/** Sixteen flaps round the mouth. burner.js puts its lid at z 28.62, with as many petals. */
function nozzle(x) {
  const P = newPart(), Q = newPart(), R = newPart(), C = newPart(), n = 16, sub = 5, prof = curve([[25.8, 2.72], [26.3, 2.76], [26.8, 2.72], [27.6, 2.58], [28.4, 2.38], [29.1, 2.28]]);
  const at = (r, a, z) => [x + Math.cos(a) * r, NOZ_Y + Math.sin(a) * r, z];
  for (let k = 0; k < n; k++) {
    const half = Math.PI / n, rows = [];
    for (const v of [0, 0.14, 0.3, 0.55, 0.8, 1]) rows.push(Array.from({ length: sub }, (_, i) => { const u = i / (sub - 1) * 2 - 1, z = mix(25.8, mix(29.0, 28.3, Math.abs(u)), v), r = prof(z)[1] - (z > 26.2 ? 0.05 * (Math.abs(u) > 0.99 ? 1 : 0) + 0.01 * u * u : 0); return put(P, at(r, k / n * Math.PI * 2 + u * half * 1.004, z), [0.01 + 0.09 * (0.5 + 0.5 * u), 0.97], M.NOZZLE); }));
    web(P, rows);
  }
  smooth(P, (p) => [p[0] - x, p[1] - NOZ_Y, 0]);
  // the inner side of their points, and the dark behind: what is seen of an engine that is out
  for (let k = 0; k < n; k++) { const m = k / n * Math.PI * 2, h = Math.PI / n; Q.I.push(...[[2.29, m, 28.98], [2.32, m + h, 28.3], [2.32, m - h, 28.3]].map(([r, a, z]) => put(Q, at(r, a, z), [0.05, 0.97], M.NOZZLE, 0.45))); }
  smooth(Q, (p) => [x - p[0], NOZ_Y - p[1], 0]);
  { const hub = put(C, at(0, 0, 27.4), plain, M.VOID, 0.2), rim = Array.from({ length: 25 }, (_, i) => put(C, at(2.6, i / 24 * Math.PI * 2, 27.5), plain, M.VOID, 0.3)); for (let i = 0; i < 24; i++) C.I.push(hub, rim[i], rim[i + 1]); smooth(C, () => [0, 0, 1]); }
  web(R, [[2.82, 25.98, 0.5], [2.0, 26.1, 0.2]].map(([r, z, ao]) => Array.from({ length: 33 }, (_, i) => put(R, at(r, i / 32 * Math.PI * 2, z), plain, M.TRIM, ao)))); smooth(R, () => [0, 0, 1]);
  return [P, Q, R, C];
}

// ── the fins
const FIN = { x: 9.0, y: 0.6, lean: 0.42, root: [17.5, 31.2], tip: [26.0, 32.6], h: 13.4 };
function fins() {
  const c = Math.cos(FIN.lean), s = Math.sin(FIN.lean), at = (q) => (q > 0.97 ? [mix(FIN.root[0], FIN.tip[0], 0.97) + (q - 0.97) * 60, FIN.tip[1] - (q - 0.97) * 26] : [mix(FIN.root[0], FIN.tip[0], q), mix(FIN.root[1], FIN.tip[1], q)]);
  const w = wing(at, (q) => 0.62 - 0.36 * q, [...span(10).map((v) => v * 0.97), 0.985, 1], [0, 0.003, 0.012, 0.03, 0.07, 0.14, 0.26, 0.42, 0.6, 0.8, 1], (q, z, t) => [FIN.x + (q * FIN.h - 0.4) * s + t * c, FIN.y + (q * FIN.h - 0.4) * c - t * s, z],
    (q, z) => { const uv = topUV(FINS.x + q * FIN.h, z + FINS.z); return { uv, cam: uv }; }, 0, [c, -s, 0], [s, c, 0]);
  // the stub it stands on
  const stub = wing((q) => [mix(14.6, 19.0, q), mix(32.4, 31.6, q)], (q) => 1.0 - 0.36 * q, [0, 0.4, 0.8, 1], [0, 0.01, 0.04, 0.1, 0.25, 0.5, 0.8, 1], (q, z, t) => [FIN.x + (q * 2.2 - 1.2) * s + t * c, FIN.y + (q * 2.2 - 1.2) * c - t * s, z],
    (q, z) => { const uv = topUV(FINS.x + q * 1.6, z + FINS.z); return { uv, cam: uv }; }, 0, [c, -s, 0], [s, c, 0]);
  return [...w, ...stub];
}

/** The panes before the crew: three a side, let into the roof. */
function panes() {
  const parts = [];
  for (const Q of [[[0.10, -31.35], [1.16, -31.15], [1.20, -29.55], [0.10, -29.65]], [[1.34, -31.05], [2.16, -30.45], [2.14, -29.05], [1.36, -29.48]], [[2.32, -30.15], [2.62, -29.35], [2.62, -27.55], [2.34, -28.45]]]) {
    const P = newPart(), n = 6;
    web(P, Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, k) => { const u = k / (n - 1), v = i / (n - 1), x = mix(mix(Q[0][0], Q[1][0], u), mix(Q[3][0], Q[2][0], u), v), z = mix(mix(Q[0][1], Q[1][1], u), mix(Q[3][1], Q[2][1], u), v); return put(P, [x, top(x, z) + 0.035, z], plain, M.LENS); })));
    smooth(P, () => [0, 1, -0.4]); parts.push(P, other(P));
  }
  return parts;
}

// ── a turret, barrels to -Z. What aAtt.z marks with 1 tips up and down with the barrels, round PIVOT.
const PIVOT = [0, 3.10, -2.2];
function turret() {
  const parts = [], plan = (x, z) => topUV(GUNS.x + x, GUNS.z + z);
  /** Rings round an axis: 'y' upright, 'z' along the barrels, 'x' across. */
  const lathe = (axis, rows, c, m, h = 0, n = 28, ao = 1, uv = null) => {
    const P = newPart();
    web(P, rows.map(([l, r]) => Array.from({ length: n + 1 }, (_, i) => { const a = i / n * Math.PI * 2, u = Math.cos(a) * r, v = Math.sin(a) * r, p = axis === 'y' ? [c[0] + u, c[1] + l, c[2] + v] : axis === 'z' ? [c[0] + u, c[1] + v, c[2] + l] : [c[0] + l, c[1] + u, c[2] + v]; return put(P, p, uv || (m === M.PAINT ? plan(p[0], p[2]) : plain), m, ao, h); })));
    const from = (p) => (axis === 'y' ? [p[0] - c[0], 0.15, p[2] - c[2]] : axis === 'z' ? [p[0] - c[0], p[1] - c[1], 0] : [0, p[1] - c[1], p[2] - c[2]]);
    parts.push(smooth(P, from)); return P;
  };
  // the ring it turns in (closed below: one that is torn off shows its foot), and the drum on it
  lathe('y', [[-1.5, 0.01], [-1.5, 2.9], [-0.7, 3.1], [-0.7, 4.15]], [0, 0, 0], M.TRIM, 0, 40, 0.8);
  lathe('y', [[-0.7, 4.15], [0.10, 4.12], [0.32, 3.98], [0.40, 3.72]], [0, 0, 0], M.PAINT, 0, 40); lathe('y', [[0.40, 3.72], [0.30, 3.52], [0.30, 3.40]], [0, 0, 0], M.TRIM, 0, 40, 0.4);
  lathe('y', [[0.20, 3.36], [0.46, 3.355]], [0, 0, 0], M.PAINT, 0, 40); lathe('y', [[0.46, 3.355], [0.80, 3.345]], [0, 0, 0], M.PAINT, 0, 40, 1, red); lathe('y', [[0.80, 3.345], [0.92, 3.34], [1.12, 3.20], [1.22, 2.6], [1.26, 0.01]], [0, 0, 0], M.PAINT, 0, 40);
  /** A body with round edges: rings along z, [z, half width, bottom, top, how square]. */
  const block = (rows, cx, m = M.PAINT, h = 0, n = 32) => {
    const P = newPart(), R = curve(rows), last = rows.length - 1;
    const ring = (z, k) => Array.from({ length: n + 1 }, (_, i) => { const T = R(z), a = i / n * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), e = 2 / T[4], p = [cx + Math.sign(c) * Math.pow(Math.abs(c), e) * T[1] * k, (T[2] + T[3]) / 2 + Math.sign(s) * Math.pow(Math.abs(s), e) * (T[3] - T[2]) / 2 * k, z]; return put(P, p, m === M.PAINT ? plan(p[0], p[2]) : plain, m, 1, h); });
    const zs = []; for (let i = 0; i < last; i++) for (let k = 0; k < 3; k++) zs.push(mix(rows[i][0], rows[i + 1][0], k / 3)); zs.push(rows[last][0]);
    web(P, [ring(rows[0][0], 0.001), ...zs.map((z) => ring(z, 1)), ring(rows[last][0], 0.001)]);
    const mid = (z) => (R(z)[2] + R(z)[3]) / 2; parts.push(smooth(P, (p) => [p[0] - cx, p[1] - mid(p[2]), (p[2] - (rows[0][0] + rows[last][0]) / 2) * 0.3]));
  };
  block([[-2.62, 1.35, 1.75, 3.35, 3.4], [-2.35, 1.90, 1.40, 4.00, 3.8], [-1.2, 2.25, 1.16, 4.42, 4.2], [0.6, 2.42, 1.10, 4.60, 4.4], [2.2, 2.34, 1.10, 4.46, 4.2], [3.1, 2.02, 1.25, 4.05, 3.8], [3.45, 1.40, 1.70, 3.40, 3.2]], 0);
  for (const s of [-1, 1]) block([[-1.1, 0.28, 1.6, 2.7, 3], [-0.8, 0.50, 1.35, 3.0, 4], [1.6, 0.50, 1.35, 3.0, 4], [1.9, 0.28, 1.6, 2.7, 3]], s * 2.72);      // the belts' boxes
  // the drum the guns lie in, and the guns
  lathe('x', [[-1.74, 0.01], [-1.74, 0.80], [-1.60, 0.96], [1.60, 0.96], [1.74, 0.80], [1.74, 0.01]], PIVOT, M.PAINT, 1, 24);
  for (const s of [-1, 1]) lathe('z', [[-0.6, 0.52], [-2.15, 0.50], [-2.30, 0.36], [-4.90, 0.31], [-4.98, 0.46], [-5.70, 0.44], [-5.70, 0.24], [-5.30, 0.22]], [s * 1.02, PIVOT[1], PIVOT[2]], M.TRIM, 1, 14);
  // its eye
  lathe('y', [[4.40, 0.80], [4.66, 0.80], [4.74, 0.70]], [1.30, 0, 0.3], M.PAINT, 0, 18); block([[-0.62, 0.20, 4.98, 5.42, 2.4], [-0.45, 0.50, 4.75, 5.70, 2.4], [0.2, 0.62, 4.66, 5.86, 2.6], [0.8, 0.48, 4.75, 5.70, 2.4], [1.0, 0.2, 5.0, 5.4, 2.4]], 1.30, M.PAINT, 0, 20);
  lathe('z', [[-0.60, 0.42], [-0.66, 0.36], [-0.68, 0.01]], [1.30, 5.22, 0.3], M.LENS, 0, 16);
  for (const P of parts) for (const v of P.V) v.ao *= clamp(0.50 + 0.16 * v.p[1] + 0.25 * Math.max(v.n[1], 0), 0.3, 1);      // (nearer its foot it sees less sky)
  return parts;
}

/** The lines on it: joints, hatches, doors, flaps, dirt. */
function drawLines() {
  const cv = document.createElement('canvas'), S = RS, g = cv.getContext('2d'), rnd = natRng(0x424F4D42), sx = S / 2 / SHEET.X, sz = S / SHEET.ZL;
  cv.width = cv.height = S; g.fillStyle = '#000'; g.fillRect(0, 0, S, S); g.globalCompositeOperation = 'lighter';
  const { path, groove, seam, hatch, streaks, door, box } = pen(g, rnd, 8.5), sheet = (half, dx = 0, dz = 0) => g.setTransform(sx, 0, 0, sz, half * S / 2 + dx * sx, (dz - SHEET.Z0) * sz);
  const at = (x, c) => [x, lead(x) + (trail(x) - lead(x)) * c], run = (x0, x1, c, n = 12) => Array.from({ length: n + 1 }, (_, i) => at(mix(x0, x1, i / n), c)), xs = Array.from({ length: 60 }, (_, i) => XE * i / 59);
  const deep = 0.030, thin = 0.013;
  for (const under of [0, 1]) {
    sheet(under); g.save(); path([...xs.map((x) => [x, lead(x) - 0.2]), ...xs.slice().reverse().map((x) => [x, trail(x) + 0.2])], true); g.clip();
    // the hull: frames across, long seams along
    for (let z = -34.6; z < 32; z += 3.35 + 0.5 * rnd()) seam([[0, z], [Math.min(z < -12 ? EDGE(z)[1] : XJ, XJ) - 0.3, z + 0.4]], thin, 0.6);
    for (const [x, a, b] of [[2.9, -18, 33], [5.9, -26, 31], [9.4, -20, 28]]) seam([[x, a], [x, b]], thin, 0.62);
    groove([[0, -34.2], [0.9, -33.9], [2.6, -32.9], [4.4, -31.6]], deep, 1);                                         // the nose cone's joint
    groove(run(XJ, XJ + 0.01, 0, 1).concat([at(XJ, 1)]), deep, 1);                                                      // where the wing is bolted on
    // the wing: its edge, spars, ribs
    groove(run(XJ, XT, 0.11), 0.024, 0.95); groove(run(1.2, XJ, 0).map(([x, z]) => [Math.max(x - 1.4, 0), z + 1.3]), 0.018, 0.8);
    for (const c of [0.30, 0.52, 0.76]) seam(run(XJ, XT, c), thin, 0.62);
    for (let x = 15.6, i = 0; x < 45; x += 2.3 + 0.5 * rnd(), i++) seam([at(x, i % 3 ? 0.11 : 0), at(x + 0.1, 0.76)], thin, 0.58);
    // elevons: split in five along the trailing edge
    const E = [14.6, 21.4, 28.0, 34.4, 40.2, 44.6]; groove(run(E[0], E[5], 0.79), 0.036, 1); for (const x of E) groove([at(x, 0.79), at(x, 1)], 0.036, 1);
    for (let i = 0; i < 5; i++) streaks(E[i], E[i + 1], lead(E[i]) + (trail(E[i]) - lead(E[i])) * 0.72, 7, 26, 0.34);
    // hatches here and there, each of its own size
    for (let i = 0; i < 26; i++) { const x = 14.6 + 28 * rnd(), c = 0.14 + 0.52 * rnd(), [, z] = at(x, c), w = 0.7 + 1.2 * rnd(), h = 0.6 + 1.6 * rnd(); if (rnd() < 0.35) door(x, z, x + w, z + h, 1 + Math.round(rnd() * 2), 0.5); else box(x, z, x + w, z + h, 0.014, 0.6); }
    for (let i = 0; i < 20; i++) { const z = -24 + 52 * rnd(), x = 0.4 + (Math.min(z < -12 ? EDGE(z)[1] : 12, 12) - 2.6) * rnd(), w = 0.7 + 1.1 * rnd(), h = 0.7 + 1.5 * rnd(); if (under && x < 3.2 && z > -17) continue; if (rnd() < 0.5) door(x, z, x + w, z + h, 1 + Math.round(rnd()), 0.5); else box(x, z, x + w, z + h, 0.014, 0.6); }
    if (!under) {
      // long lids over the engines; grilles; the split flaps at the tail; soot behind the nozzles' roof
      for (const [a, b] of [[4.0, 8.6], [10.0, 12.9]]) { door(a, 3.2, b, 11.6, 4, 0.9, 0.022); door(a, 12.2, b, 20.4, 4, 0.9, 0.022); }
      for (const [x, z, n] of [[4.4, 23.4, 9], [7.2, 22.2, 7], [1.0, -9.2, 8]]) { box(x, z, x + 1.9, z + 2.6, 0.02, 2); for (let i = 1; i < n; i++) groove([[x + 0.15, z + 2.6 * i / n], [x + 1.75, z + 2.6 * i / n]], 0.022, 0.95); }
      groove([[0.2, 34.9], [0.2, 30.4], [6.4, 28.6], [6.4, 32.4]], deep, 1);
      streaks(3.4, 12.6, 20, 11, 110, 0.36); streaks(0, 13, -6, 14, 70, 0.20); for (const [tx, , tz] of BOSS_TURRETS) if (tx >= 0) streaks(Math.max(tx - 4, 0), tx + 4, tz + 4, 12, 46, 0.34);
    } else {
      // two bomb bays, one behind the other; the wheels' doors
      door(0.02, -15.6, 2.9, 2.2, 4, 1.0, 0.034); door(0.02, 4.4, 2.9, 20.6, 4, 1.0, 0.034); groove([[1.48, -14.6], [1.48, 1.4]], thin, 0.7); groove([[1.48, 5.4], [1.48, 19.8]], thin, 0.7);
      door(0.02, -30.4, 1.5, -22.6, 1, 0.7, 0.028); door(17.4, 1.2, 19.9, 13.0, 2, 0.9, 0.028); door(20.0, 1.8, 21.6, 12.6, 2, 0.8, 0.024);
      streaks(0, 3, 2, 10, 50, 0.4); streaks(0, 3, 20, 12, 60, 0.42); streaks(17.4, 21.6, 13, 10, 46, 0.4);
    }
    g.restore();
  }
  // the engines' flanks: along them = across, round them = down
  sheet(1, FLANKS.x, FLANKS.z);
  for (const z of [-1, 2.6, 6, 9.6, 13, 16.6, 20.2, 23.4]) seam([[z, 0], [z, FLANKS.w]], thin, 0.7); for (const a of [2.4, 7.1, 11.9, 16.6]) groove([[-3, a], [26, a]], 0.010, 0.6);
  for (const [a, b, c, d] of [[3, 10.2, 12.4, 13.6], [13.4, 10.2, 20, 13.6], [7, 7.6, 9.4, 9.4], [10, 15, 15.8, 16.3], [17, 7.5, 19.8, 9.5], [2.9, 15, 5.6, 16.3]]) hatch([[a, b], [c, b], [c, d], [a, d]], 0.02, 0.9, 0);
  for (let i = 0; i < 130; i++) { const z = -2 + 24 * rnd(), l = 2 + 8 * rnd(), a = FLANKS.w * rnd(), k = (0.10 + 0.3 * rnd()) * (z > 14 ? 1.5 : 1), q = g.createLinearGradient(z, 0, z + l, 0); q.addColorStop(0, `rgba(0,255,0,${k})`); q.addColorStop(1, 'rgba(0,255,0,0)'); g.fillStyle = q; g.fillRect(z, a, l, 0.06 + 0.2 * rnd()); }
  // the fins: up them = across, along the flight = down
  { sheet(0, FINS.x, FINS.z); const F = (q) => mix(FIN.root[0], FIN.tip[0], q), B = (q) => mix(FIN.root[1], FIN.tip[1], q), H = FIN.h;
    groove([[0.5, F(0.04) + 1.6], [H - 0.3, F(0.98) + 1.0]], 0.022, 0.9); groove([[1.4, B(0.1) - 4.0], [H * 0.86, B(0.86) - 2.0]], 0.034, 1); groove([[H * 0.86, F(0.86)], [H * 0.86, B(0.86)]], 0.024, 0.9); groove([[1.4, B(0.1) - 4.0], [1.4, B(0.1)]], 0.034, 1);
    for (const q of [0.22, 0.42, 0.63]) seam([[q * H, F(q) + 1.4], [q * H, B(q)]], thin, 0.6); seam([[1.0, 22.6], [H * 0.86, F(0.86) + 2.4]], thin, 0.6);
    hatch([[3.6, 24.6], [5.4, 24.9], [5.4, 26.6], [3.6, 26.6]], 0.016); hatch([[8.8, 26.4], [10.6, 26.9], [10.6, 28.4], [8.8, 28.4]], 0.016); streaks(1.4, 11, 26, 6, 40, 0.32); }
  // a turret seen from above
  { sheet(0, GUNS.x, GUNS.z); for (const x of [-1.3, 1.3]) seam([[x, -2.3], [x, 3.2]], thin, 0.7); for (const z of [-1.4, 0.5, 2.2]) seam([[-2.4, z], [2.4, z]], thin, 0.7); box(-0.9, 0.8, 0.9, 1.9, 0.02, 0); for (let i = 0; i < 24; i++) { const a = i / 24 * Math.PI * 2; groove([[Math.cos(a) * 3.76, Math.sin(a) * 3.76], [Math.cos(a) * 4.0, Math.sin(a) * 4.0]], 0.012, 0.7); } streaks(-2, 2, -1, 4, 24, 0.3); }
  return cv;
}

/** Its paint: dark grey, a shade lighter where radar has to pass, stars, a red band on the fins. */
function drawPaint() {
  const S = RS, cv = document.createElement('canvas'), g = cv.getContext('2d'), rnd = natRng(0x5041), sx = S / 2 / SHEET.X, sz = S / SHEET.ZL, sheet = (half, dx = 0, dz = 0) => g.setTransform(sx, 0, 0, sz, half * S / 2 + dx * sx, (dz - SHEET.Z0) * sz);
  cv.width = cv.height = S; g.fillStyle = '#3c4248'; g.fillRect(0, 0, S / 2, S); g.fillStyle = '#424950'; g.fillRect(S / 2, 0, S / 2, S);
  const poly = (Q, c, a = 1) => { g.beginPath(); Q.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z))); g.closePath(); g.globalAlpha = a; g.fillStyle = c; g.fill(); g.globalAlpha = 1; };
  const star = (x, z, r, turn = 0) => { for (const [k, c] of [[1.24, '#b9bab6'], [1, '#a8242b']]) { g.beginPath(); for (let i = 0; i < 10; i++) { const a = turn - Math.PI / 2 + i * Math.PI / 5, q = r * k * (i % 2 ? 0.40 : 1); g.lineTo(x + Math.cos(a) * q, z + Math.sin(a) * q); } g.closePath(); g.fillStyle = c; g.fill(); } };
  const xs = Array.from({ length: 60 }, (_, i) => XE * i / 59), band = (w0, w1) => [...xs.map((x) => [x, lead(x) - 0.4]), ...xs.slice().reverse().map((x) => [x, lead(x) + mix(w0, w1, x / XE)])];
  for (const under of [0, 1]) {
    sheet(under);
    // sheets of metal are never quite the same grey
    for (let i = 0; i < 70; i++) { const x = 50 * rnd(), z = -36 + 68 * rnd(), w = 1.6 + 4.6 * rnd(), h = 1.6 + 3.4 * rnd(); poly([[x, z], [x + w, z + w * 0.1], [x + w, z + h], [x, z + h]], rnd() < 0.5 ? '#4b5259' : '#2f3439', 0.22 + 0.3 * rnd()); }
    poly(band(2.6, 1.2), '#565e65'); poly([[0, -39], [6, -39], [4.4, -31.6], [2.6, -32.9], [0.9, -33.9], [0, -34.2]], '#282c30');
    star(25.4, 17.4, 2.5);
    if (!under) {
      // where one may walk; a dark matt shield before the crew
      g.lineWidth = 0.13; g.strokeStyle = 'rgba(150,154,152,.42)'; g.setLineDash([1.1, 0.7]); for (const x of [3.6, 12.4]) { g.beginPath(); g.moveTo(x, -8); g.lineTo(x, 26); g.stroke(); } g.beginPath(); xs.filter((x) => x > 14 && x < 43).forEach((x, i) => { const z = lead(x) + (trail(x) - lead(x)) * 0.60; if (i) g.lineTo(x, z); else g.moveTo(x, z); }); g.stroke(); g.setLineDash([]);
      for (const [tx, , tz] of BOSS_TURRETS) if (tx >= 0) { g.fillStyle = '#121416'; g.beginPath(); g.ellipse(tx, tz, 3.9, 3.9, 0, 0, 7); g.fill(); }      // (the hole one leaves)
      poly([[0, -34.1], [1.9, -33.2], [2.6, -31.4], [2.9, -27.4], [0, -27.0]], '#1c1f22');
    } else { g.lineWidth = 0.16; g.strokeStyle = 'rgba(160,44,44,.7)'; for (const [a, b] of [[-15.6, 2.2], [4.4, 20.6]]) { g.beginPath(); g.moveTo(3.25, a); g.lineTo(3.25, b); g.stroke(); } }
  }
  sheet(0, FINS.x, FINS.z); poly([[-1, 14], [15, 14], [15, 36], [-1, 36]], '#3c4248'); poly([[0, FIN.root[0] - 0.5], [13.6, FIN.tip[0] - 0.3], [13.6, FIN.tip[0] + 1.0], [0, FIN.root[0] + 1.6]], '#565e65'); poly([[11.7, 20], [13.0, 20], [13.0, 34], [11.7, 34]], '#8d1f26'); star(7.4, 27.3, 1.9, -Math.PI / 2);
  sheet(0, GUNS.x, GUNS.z); poly([[-5, -8.6], [5, -8.6], [5, 5], [-5, 5]], '#30353a');
  sheet(1); poly([[51.6, -36.5], [54, -36.5], [54, -31.5], [51.6, -31.5]], '#8d1f26');
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return t;
}

if (NATURE) natQuiet(() => {
  const K = BOSS_K, { core, out } = skin(), P = pods(), F = fins(), W = panes(), T = turret(), both = (L) => [...L, ...L.map(other)];
  // how much sky each point sees: hull, engines and fins stand in each other's way
  shade([...core, ...out, ...P, ...F], { h: 0.95, X0: -51.3, Y0: -8.2, Z0: -40.5, nx: 108, ny: 24, nz: 80 }, (x, z) => (x < XT && z > lead(x) && z < trail(x) ? [belly(x, z), top(x, z)] : [9, -9]), (x, y, z) => {
    if (z > -2 && z < 28.6) for (let e = 0; e < 2; e++) { const D = POD(Math.min(z, 26)), c = mix(MOUTH[e], BOSS_NAC_X[2 + e], D[1]); if (Math.abs(x - c) < D[2] && y < D[3] && y > D[4]) return 1; }
    const s = Math.sin(FIN.lean), c = Math.cos(FIN.lean), up = (x - FIN.x) * s + (y - FIN.y) * c, off = Math.abs((x - FIN.x) * c - (y - FIN.y) * s), q = clamp(up / FIN.h);
    return up > -1 && up < FIN.h && off < 0.8 && z > mix(FIN.root[0], FIN.tip[0], q) && z < mix(FIN.root[1], FIN.tip[1], q) ? 0.8 : 0;
  });
  const geo = { core: pack(both([...core, ...P]), null, K), right: pack(out, null, K), left: pack(out.map(other), null, K), tail: pack(both(F), null, K), glass: pack(W, null, K), gun: pack(T, null, K) };

  const relief = SKIN.reliefOf(drawLines()), paint = drawPaint(); renderer.initTexture(paint);
  const SH = 1536, BOX = 96, depth = new THREE.DepthTexture(SH, SH, THREE.UnsignedIntType); depth.compareFunction = THREE.LessEqualCompare; depth.magFilter = depth.minFilter = THREE.LinearFilter;
  const dark = new THREE.WebGLRenderTarget(SH, SH, { format: THREE.RedFormat, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: depth });
  natBake(dark, () => renderer.clear());

  // ── the barrels follow the pilot: his place in the turret's own axes says how steep
  const MOVE = `
uniform vec3 uAim; uniform float uLive;
attribute vec4 aAtt;
void jetMove( inout vec3 p, inout vec3 n ) {
  if ( aAtt.z < 0.5 ) return;
  const vec3 o = vec3( ${PIVOT.map((v) => (v * K).toFixed(3)).join(', ')} );
  vec3 q = ( uAim - modelMatrix[ 3 ].xyz ) * mat3( modelMatrix ) - o; float a = mix( 0.35, clamp( atan( q.y, max( length( q.xz ), 1.0 ) ), -0.10, 1.30 ), uLive ), c = cos( a ), s = sin( a );
  p -= o; p.yz = mat2( c, s, -s, c ) * p.yz; p += o; n.yz = mat2( c, s, -s, c ) * n.yz;
}`;
  const U = { ...SKIN.NOW, uRelief: { value: relief.texture }, uPaint: { value: paint }, uUnder: { value: new THREE.Color('#424950') }, uOwnT: { value: depth }, uOwnM: { value: new THREE.Matrix4() }, uOwn: { value: 0 }, uAim: { value: new THREE.Vector3() }, uLive: { value: 1 } };
  const FRAG = SKIN.frag({ noz: [25.8 * K, 3.2 * K], off: 0.42, lean: 0.0042 * RS * 11, paint: `
    float tone = r.a * 2.0 - 1.0;
    alb = p * ( 1.0 + 0.50 * tone ) * ( 1.0 - 0.55 * r.b ); rough = 0.56 - 0.14 * tone + 0.20 * r.b;` });
  const hull = new THREE.ShaderMaterial({ ...HULL, uniforms: U, vertexShader: SKIN.vert(MOVE, '0.7 * ( 1.0 - uLive )'), fragmentShader: FRAG });
  // (a part that has come off is burnt, and its guns hang where they hung)
  const burnt = new THREE.ShaderMaterial({ uniforms: { ...U, uOwn: { value: 0 }, uLive: { value: 0.22 } }, vertexShader: hull.vertexShader, fragmentShader: FRAG });

  // ── hanging it on what boss.js has built
  const shapeOf = (R) => [[R.core, geo.core], [R.wings[0], geo.right], [R.wings[1], geo.left], [R.tail, geo.tail], [R.glass, geo.glass], ...R.turrets.map((m) => [m, geo.gun])];
  function dressBoss(R) { for (const [m, g] of shapeOf(R)) { m.geometry = g; m.material = hull; } }
  function burnPart(m) { if (m.material === hull) m.material = burnt; }
  provide({ get dressBoss() { return dressBoss; }, get burnPart() { return burnPart; } });
  // (hidden, never shown: so that natureWarm.js finds every pair of shape and stuff, and has it built and sent before it is needed)
  const park = new THREE.Group(); park.visible = false; for (const g of Object.values(geo)) park.add(new THREE.Mesh(g, hull)); park.add(new THREE.Mesh(geo.gun, burnt)); scene.add(park); natSoon(park);
  if (G.boss) dressBoss(G.boss.rig);

  // ── the shadow it throws on itself, from the sun's side
  const cast = new THREE.ShaderMaterial({ colorWrite: false, side: THREE.DoubleSide, uniforms: { uM: { value: new THREE.Matrix4() }, uAim: U.uAim, uLive: U.uLive },
    vertexShader: `uniform mat4 uM;${MOVE}\nvoid main() { vec3 p = position, n = normal; jetMove( p, n ); gl_Position = uM * modelMatrix * vec4( p, 1.0 ); }`, fragmentShader: 'void main() { gl_FragColor = vec4( 1.0 ); }' });
  const sc = new THREE.Scene(), cam = new THREE.Camera(), X = new THREE.Vector3(), Y = new THREE.Vector3(), O = new THREE.Vector3(), twins = Array.from({ length: 11 }, () => { const m = new THREE.Mesh(geo.gun, cast); m.frustumCulled = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false; sc.add(m); return m; });
  sc.matrixWorldAutoUpdate = false; natCompile(dark, sc, cam);
  function step91() {
    const b = G.boss; U.uOwn.value = 0;
    if (!b) return;
    U.uAim.value.copy(G.player.root.position);
    if (FX_LOW || b.dying) return;
    const w = clamp((SUN_DIR.y - 0.015) / 0.055); if (w <= 0) return;
    U.uOwn.value = w;
    shapeOf(b.rig).forEach(([m, g], i) => { const t = twins[i]; t.visible = m.visible && m.material === hull; t.geometry = g; t.matrixWorld.copy(m.matrixWorld); });
    O.set(0, 0, 2 * K).applyMatrix4(b.model.matrixWorld); X.set(SUN_DIR.z, 0, -SUN_DIR.x).normalize(); Y.crossVectors(SUN_DIR, X);
    const s = 0.5 / BOX;
    U.uOwnM.value.set(X.x * s, X.y * s, X.z * s, 0.5 - O.dot(X) * s, Y.x * s, Y.y * s, Y.z * s, 0.5 - O.dot(Y) * s, -SUN_DIR.x * s, -SUN_DIR.y * s, -SUN_DIR.z * s, 0.5 + O.dot(SUN_DIR) * s, 0, 0, 0, 1);
    cast.uniforms.uM.value.multiplyMatrices(SKIN.clip, U.uOwnM.value);
    const keep = renderer.getRenderTarget(), auto = renderer.autoClear;
    renderer.setRenderTarget(dark); renderer.autoClear = false; renderer.clear(true, true, false); renderer.render(sc, cam);
    renderer.setRenderTarget(keep); renderer.autoClear = auto;
  }
  registerSystem('bomber', 91.16, step91, { always: true });
  if (G.dev) window.__BOMBER = { geo, U, hull, burnt, relief, paint, dark, top, belly, dressBoss };
  void late;
}, 0x424F5353);

export {
  belly,
  top,
};
