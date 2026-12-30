// VAPOR STRIKE — src/world/shipArt.js

import * as THREE from 'three';
import { clamp01, lerp } from '../core/math.js';
import { renderer } from '../render/renderer.js';
import { NATURE, natQuiet, natRng } from './nature.js';
import { natBake, natCompile } from './landArt.js';
import { CV_CAT_X, CV_CAT_Z0, CV_CAT_Z1, CV_DECK_PLAN, CV_DECK_Y, CV_HULL_PLAN, CV_PARKED } from './carrier.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SHIP ART — the carrier's shape and the paint on its deck (NATURE only)
//
// carrier.js owns the ship: where it is, that its deck and island are solid, the catapult.
// This is what it LOOKS like, and it keeps to those measures: deck at CV_DECK_Y, the island
// inside the box cvHeightAt() calls solid. Everything is laid down in ship coordinates (bow
// −z, starboard +x) into ONE vertex list, so the whole ship is one draw:
//   aC = colour (as light, not sRGB) and how open to the sky it is
//   aK = (what it is, plating, gloss, 1 = not at its place on the ship: the turning aerial) — ship.js turns that into a surface
//   uv = place on its own face, in units (window panes, louvres)
// What stands above the deck comes last in the list: that part also throws the shadows.
//
// The deck's paint is baked once: R white, G yellow, B rubber and steel, A inside the deck.
// ══════════════════════════════════════════════════════════════
const D = CV_DECK_Y, UND = 17.2;                       // flight deck, and its underside
const K = { steel: 0, hull: 1, glass: 2, hole: 3, plain: 4, louvre: 5, lamp: 6, grate: 7 };
const HAZE = [0.205, 0.246, 0.285], DARK = [0.050, 0.055, 0.060], WHITE = [0.56, 0.58, 0.58], BLACK = [0.018, 0.019, 0.021];
const YEL = [0.44, 0.265, 0.035], RED = [0.33, 0.035, 0.022], PALE = [0.33, 0.355, 0.37];

// ─────────────────────── a small modelling kit ───────────────────────
const V = [], I = [], NV = 16;                         // position 3, normal 3, uv 2, colour 4, kind 4
let mx = 0, my = 0, mz = 0, mc = 1, ms = 0;            // where the next piece goes: moved, turned about y
let col = HAZE, kind = K.steel, plate = 1, gloss = 0.35, open = 1, loose = 0;
/** Put what follows at (x, y, z), its own +z turned to look along yaw. */
const at = (x, y, z, yaw = 0) => { mx = x; my = y; mz = z; mc = Math.cos(yaw); ms = Math.sin(yaw); };
/** The brush: colour, what it is, plating 0..1, gloss 0..1, how open to the sky. */
const ink = (c, k = K.steel, p = 1, g = 0.35, o = 1) => { col = c; kind = k; plate = p; gloss = g; open = o; };
function vert(x, y, z, nx, ny, nz, u, v, ao = 1) {
  V.push(mx + x * mc + z * ms, my + y, mz - x * ms + z * mc, nx * mc + nz * ms, ny, -nx * ms + nz * mc, u, v,
    col[0], col[1], col[2], open * ao, kind, plate, gloss, loose);
  return V.length / NV - 1;
}
/** A flat face a b c d, seen from outside anticlockwise; `lo` = light left at a and b (its foot). */
function quad(a, b, c, d, lo = 1, hi = 1) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1, w = Math.hypot(ux, uy, uz), h = Math.hypot(vx, vy, vz);
  nx /= l; ny /= l; nz /= l;
  const i = vert(...a, nx, ny, nz, 0, 0, lo); vert(...b, nx, ny, nz, w, 0, lo); vert(...c, nx, ny, nz, w, h, hi); vert(...d, nx, ny, nz, 0, h, hi);
  I.push(i, i + 1, i + 2, i, i + 2, i + 3);
}
/** Upright prism on polygon P ([x, z], either way round) from y0 to y1; `Q` = its top outline. */
function prism(P, y0, y1, { Q = P, top = true, bottom = false, lo = 1, hi = 1 } = {}) {
  let s = 0;
  for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; s += a[0] * b[1] - b[0] * a[1]; }
  const A = s > 0 ? [...P].reverse() : P, B = s > 0 ? [...Q].reverse() : Q, n = A.length;
  for (let i = 0; i < n; i++) {
    const a = A[i], b = A[(i + 1) % n], c = B[(i + 1) % n], d = B[i];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-3) quad([a[0], y0, a[1]], [b[0], y0, b[1]], [c[0], y1, c[1]], [d[0], y1, d[1]], lo, hi);
  }
  const cap = (O, y, up) => {
    const t = THREE.ShapeUtils.triangulateShape(O.map((p) => new THREE.Vector2(p[0], -p[1])), []);
    const i0 = V.length / NV; for (const p of O) vert(p[0], y, p[1], 0, up, 0, p[0], p[1], up > 0 ? 1 : 0.4);
    for (const f of t) I.push(i0 + f[0], i0 + f[up > 0 ? 1 : 2], i0 + f[up > 0 ? 2 : 1]);
  };
  if (top) cap(B, y1, 1);
  if (bottom) cap(A, y0, -1);
}
const rect = (x0, x1, z0, z1, c = 0) => c ? [[x0 + c, z0], [x1 - c, z0], [x1, z0 + c], [x1, z1 - c], [x1 - c, z1], [x0 + c, z1], [x0, z1 - c], [x0, z0 + c]]
  : [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const box = (x0, x1, y0, y1, z0, z1, o) => prism(rect(x0, x1, z0, z1), y0, y1, o);
/** A round bar from a to b. */
function bar(a, b, r0, r1 = r0, seg = 6, cap = false) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz) || 1, w = [dx / l, dy / l, dz / l];
  let p = Math.abs(w[1]) < 0.9 ? [w[2], 0, -w[0]] : [1, 0, 0];
  const d = p[0] * w[0] + p[1] * w[1] + p[2] * w[2]; p = [p[0] - w[0] * d, p[1] - w[1] * d, p[2] - w[2] * d];
  const pl = Math.hypot(...p); p = p.map((v) => v / pl);
  const q = [w[1] * p[2] - w[2] * p[1], w[2] * p[0] - w[0] * p[2], w[0] * p[1] - w[1] * p[0]], i0 = V.length / NV;
  for (let k = 0; k <= seg; k++) {
    const t = k / seg * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), n = [0, 1, 2].map((j) => p[j] * c + q[j] * s);
    vert(a[0] + n[0] * r0, a[1] + n[1] * r0, a[2] + n[2] * r0, ...n, t * r0, 0); vert(b[0] + n[0] * r1, b[1] + n[1] * r1, b[2] + n[2] * r1, ...n, t * r0, l);
    if (k) { const j = i0 + k * 2; I.push(j - 2, j - 1, j, j, j - 1, j + 1); }
  }
  if (!cap) return;
  for (const [e, r, sg] of [[a, r0, -1], [b, r1, 1]]) {
    const c0 = vert(...e, w[0] * sg, w[1] * sg, w[2] * sg, 0, 0);
    for (let k = 0; k <= seg; k++) {
      const t = k / seg * Math.PI * 2, c = Math.cos(t) * r, s = Math.sin(t) * r;
      vert(e[0] + p[0] * c + q[0] * s, e[1] + p[1] * c + q[1] * s, e[2] + p[2] * c + q[2] * s, w[0] * sg, w[1] * sg, w[2] * sg, 0, 0);
      if (k) I.push(c0, c0 + (sg > 0 ? k : k + 1), c0 + (sg > 0 ? k + 1 : k));
    }
  }
}
function ball(x, y, z, r, seg = 12, y0 = -1) {
  const m = Math.max(5, seg >> 1), i0 = V.length / NV;
  for (let j = 0; j <= m; j++) for (let i = 0; i <= seg; i++) {
    const e = Math.asin(lerp(y0, 1, Math.pow(j / m, 0.9))), a = i / seg * Math.PI * 2, n = [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)];
    vert(x + n[0] * r, y + n[1] * r, z + n[2] * r, ...n, a * r, e * r, 0.75 + 0.25 * n[1]);
    if (j && i) { const k = i0 + j * (seg + 1) + i; I.push(k - seg - 2, k - seg - 1, k, k - seg - 2, k, k - 1); }
  }
}
/** Guard rail along the points: posts, and three bars. */
function rail(P, h = 1.05, r = 0.035, gap = 1.7) {
  ink(PALE, K.plain, 0, 0.3, 0.9);
  for (let i = 1; i < P.length; i++) {
    const a = P[i - 1], b = P[i], l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), n = Math.max(1, Math.round(l / gap));
    for (const k of [1, 0.66, 0.33]) bar([a[0], a[1] + h * k, a[2]], [b[0], b[1] + h * k, b[2]], r, r, 3);
    for (let j = i > 1 ? 1 : 0; j <= n; j++) { const t = j / n, x = lerp(a[0], b[0], t), y = lerp(a[1], b[1], t), z = lerp(a[2], b[2], t); bar([x, y, z], [x, y + h, z], r * 1.15, r * 1.15, 3); }
  }
}

// ─────────────────────── hull ───────────────────────
// the bow: [z of the top edge, half breadth up there, and at the water] — a knife below, as wide
// as the flight deck above, so the sides flare out to meet it
const BOW = [[-132.4, 0, 0], [-131.4, 3.6, 0.4], [-130.2, 6.0, 0.8], [-127.6, 8.8, 1.5], [-117, 13.0, 3.9], [-104, 15.2, 6.9], [-88, 16.0, 10.3], [-66, 15.5, 12.7], [-50, 15.0, 13.47]];
/** Half breadth at the top edge and at the water (CV_HULL_PLAN runs bow to stern). */
function breadth(z) {
  if (z < -50) for (let i = 1; i < BOW.length; i++) if (z <= BOW[i][0]) { const a = BOW[i - 1], b = BOW[i], t = clamp01((z - a[0]) / (b[0] - a[0])); return [lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
  const P = CV_HULL_PLAN; let x = P[P.length - 2][0];
  for (let i = 1; i < P.length - 1; i++) if (z <= P[i][1]) { x = lerp(P[i - 1][0], P[i][0], clamp01((z - P[i - 1][1]) / (P[i][1] - P[i - 1][1]))); break; }
  return [x, x * 0.898];
}
/** A point of the hull's skin: station (its z at the top edge) and height. */
function skin(zt, y) {
  const [xt, xw] = breadth(zt), k = clamp01((-zt - 50) / 60), bow = clamp01((-zt - 84) / 46);
  return [y > 0 ? lerp(xw, xt, Math.pow(Math.min(1, y / 17.4), lerp(1, 2.1, k))) : xw * (1 + 0.012 * y), y, zt + bow * bow * (17.5 - y) * 0.62];
}
/** Half breadth at a place z and height y (undoing the rake of the bow). */
function sideAt(z, y) {
  let zt = z;
  for (let k = 0; k < 6; k++) zt = z - (skin(zt, y)[2] - zt);
  return skin(Math.max(-132.4, zt), y)[0];
}
function hull() {
  const Z = [], Y = [-14, -7, -3, 0, 3, 6, 9, 12, 15, 17.4];
  for (const b of BOW) Z.push(b[0]);
  for (let z = -125; z < -52; z += 3.1) Z.push(z);
  for (let z = -42; z < 130; z += 9) Z.push(z);
  for (const p of CV_HULL_PLAN) if (p[1] > -50 && !Z.includes(p[1])) Z.push(p[1]);
  Z.sort((a, b) => a - b);
  at(0, 0, 0); ink(HAZE, K.hull, 1, 0.42);
  for (const s of [1, -1]) {
    const i0 = V.length / NV;
    for (let i = 0; i < Z.length; i++) for (let j = 0; j < Y.length; j++) {
      const p = skin(Z[i], Y[j]), a = skin(Math.max(-132.4, Z[i] - 1.2), Y[j]), b = skin(Math.min(130, Z[i] + 1.2), Y[j]), c = skin(Z[i], Y[j] - 0.8), d = skin(Z[i], Y[j] + 0.8);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
      let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = -Math.hypot(...n) || 1; n = n.map((q) => q / l);
      // (under the deck's edge less of the sky is seen)
      vert(p[0] * s, p[1], p[2], n[0] * s, n[1], n[2], p[2], p[1], lerp(1, 0.52, clamp01((Y[j] - 6) / 11)));
      if (i && j) { const q = i0 + i * Y.length + j, r = q - Y.length; if (s > 0) I.push(r - 1, r, q, r - 1, q, q - 1); else I.push(r - 1, q, r, r - 1, q - 1, q); }
    }
  }
  // the stern, flat, with the opening every carrier has there
  const T = Y.map((y) => skin(130, y));
  for (let j = 1; j < T.length; j++) { const a = T[j - 1], b = T[j], ao = lerp(1, 0.6, clamp01((a[1] - 6) / 11)); quad([-a[0], a[1], a[2]], [a[0], a[1], a[2]], [b[0], b[1], b[2]], [-b[0], b[1], b[2]], ao, ao); }
  ink(DARK, K.hole, 0, 0.1, 0.35); quad([-8.5, 8.6, 130.06], [8.5, 8.6, 130.06], [8.5, 13.4, 130.06], [-8.5, 13.4, 130.06]);
  ink(HAZE, K.steel, 0.2, 0.3, 0.8);
  for (const x of [-8.7, -3, 3, 8.7]) box(x - 0.18, x + 0.18, 8.6, 13.5, 130, 130.4);
  box(-9, 9, 8.2, 8.6, 129.9, 131.3); rail([[-8.9, 8.6, 131.2], [8.9, 8.6, 131.2]]);
  // her number on the bow
  ink(WHITE, K.hull, 0, 0.4, 0.9);
  for (const s of [1, -1]) figures('07', 0, 8.6, 3.1, 4.2, 0.85, (q) => quad(...q.map(([u, y]) => { const z = s > 0 ? -87 - u : -95 + u; return [(sideAt(z, y) + 0.10) * s, y, z]; })));
  // anchors
  ink(HAZE, K.hull, 0.2, 0.3, 0.75);
  for (const s of [1, -1]) {
    const x = sideAt(-104, 11.6) * s;
    at(x + 0.2 * s, 11.6, -104, s > 0 ? Math.PI / 2 - 0.42 : -Math.PI / 2 + 0.42);
    ink(BLACK, K.plain, 0, 0.2, 0.6); bar([0, 0.4, -0.2], [0, 0.9, 0.35], 0.75, 0.75, 10, true);
    ink(DARK, K.plain, 0, 0.3, 0.8); bar([0, 0.2, 0.4], [0, -2.4, 0.3], 0.16); bar([-1.1, -1.7, 0.5], [0, -2.5, 0.4], 0.24, 0.3); bar([1.1, -1.7, 0.5], [0, -2.5, 0.4], 0.24, 0.3);
    at(0, 0, 0); ink(HAZE, K.hull, 0.2, 0.3, 0.75);
  }
}

// ─────────────────────── what carries the deck's overhang ───────────────────────
/** The deck's outline with its corners taken off. */
const EDGE = CV_DECK_PLAN.flatMap((p, i, P) => {
  const a = P[(i + P.length - 1) % P.length], b = P[(i + 1) % P.length], to = (q) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]), t = Math.min(0.42, 2.6 / l); return [lerp(p[0], q[0], t), lerp(p[1], q[1], t)]; };
  const u = to(a), v = to(b); return [u, [(u[0] + v[0] + p[0] * 2) / 4, (u[1] + v[1] + p[1] * 2) / 4], v];
});
const STAR = [[1.5, -133], [11, -126], [16.5, -112], [18.5, -92], [21.5, -34], [21.5, 62], [18, 96], [16, 128]];
const PORT = [[-8, -128], [-16.5, -100], [-16.5, -20], [-33.5, 104], [-19, 131]];
const edgeAt = (P, z) => { for (let i = 1; i < P.length; i++) if (z <= P[i][1]) return lerp(P[i - 1][0], P[i][0], clamp01((z - P[i - 1][1]) / (P[i][1] - P[i - 1][1]))); return P[P.length - 1][0]; };
/** Lifts: the deck there is a platform, and the hangar stands open behind it. */
const BAYS = { 1: [[-21, 9], [55, 81]], [-1]: [[84, 108]] };
function overhang() {
  const rnd = natRng(0x53484950);
  at(0, 0, 0);
  for (const s of [1, -1]) {
    const P = s > 0 ? STAR : PORT, z0 = -81, z1 = 126, bays = BAYS[s];
    const cuts = [z0, ...bays.flat(), z1];
    const form = (z) => {                               // outer wall, its foot, and where the slope meets the hull
      const x = Math.abs(edgeAt(P, z)) - 0.9, over = x - sideAt(z, 12), y = Math.max(6.6, 13.2 - Math.max(1.0, over * 0.62));
      return { x: Math.max(x, sideAt(z, 13.2) + 0.12), y, h: Math.max(sideAt(z, y) - 0.1, 0) };
    };
    for (let c = 0; c < cuts.length; c += 2) {
      const a = cuts[c], b = cuts[c + 1], n = Math.max(1, Math.round((b - a) / 8));
      for (let i = 0; i < n; i++) {
        const za = lerp(a, b, i / n), zb = lerp(a, b, (i + 1) / n), A = form(za), B = form(zb);
        const f = (p, q, r, t, lo, hi) => (s > 0 ? quad(q, p, t, r, lo, hi) : quad(p, q, r, t, lo, hi));
        ink(HAZE, K.steel, 1, 0.35);
        f([A.x * s, 13.2, za], [B.x * s, 13.2, zb], [B.x * s, UND, zb], [A.x * s, UND, za], 0.92, 0.60);
        f([A.h * s, A.y, za], [B.h * s, B.y, zb], [B.x * s, 13.2, zb], [A.x * s, 13.2, za], 0.60, 0.82);
        // hatches and boat bays let into the gallery
        if (rnd() < 0.42 && zb - za > 5) {
          const w = 1.3 + rnd() * 1.7, zc = lerp(za, zb, 0.5), t = (z) => lerp(A.x, B.x, (z - za) / (zb - za)) * s + 0.04 * s;
          ink(DARK, K.hole, 0, 0.1, 0.4); f([t(zc - w), 13.9, zc - w], [t(zc + w), 13.9, zc + w], [t(zc + w), 16.2, zc + w], [t(zc - w), 16.2, zc - w]);
        }
      }
      ink(HAZE, K.steel, 0.6, 0.35);
      for (const [z, w] of [[a, -1], [b, 1]]) {         // the ends of each stretch
        const A = form(z), p = [[A.h * s, A.y, z], [A.x * s, 13.2, z], [A.x * s, UND, z], [A.h * s, UND, z]];
        if (s * w > 0) quad(p[0], p[1], p[2], p[3], 0.5, 0.6); else quad(p[1], p[0], p[3], p[2], 0.5, 0.6);
      }
    }
    for (const [a, b] of bays) {                         // the hangar door, in strips that follow the hull
      const x = (z, y) => (sideAt(z, y) + 0.06) * s, f = (z, w, y0, y1, d) => [[(x(z, y0)) + d * s, y0, z], [x(w, y0) + d * s, y0, w], [x(w, y1) + d * s, y1, w], [x(z, y1) + d * s, y1, z]];
      const q = (Q, lo, hi) => (s > 0 ? quad(Q[1], Q[0], Q[3], Q[2], lo, hi) : quad(...Q, lo, hi));
      const cut = [a + 2, b - 2, ...[-15, -6, -1, 60, 64, 71, 88, 97, 102].filter((z) => z > a + 2.5 && z < b - 2.5)].sort((u, v) => u - v);
      ink(DARK, K.hole, 1, 0.1, 0.35); for (let i = 1; i < cut.length; i++) q(f(cut[i - 1], cut[i], 7.2, 15.4, 0.06));
      ink(PALE, K.steel, 0.5, 0.3, 0.7); q(f(a + 1.2, a + 2, 6.8, 16.2, 0.24)); q(f(b - 2, b - 1.2, 6.8, 16.2, 0.24));
      for (let i = 1; i < cut.length; i++) { q(f(cut[i - 1], cut[i], 15.4, 16.2, 0.24)); q(f(cut[i - 1], cut[i], 6.8, 7.2, 0.24)); }
    }
    // the gallery walk outside the deck's edge, its rail, and the rafts in their canisters
    for (let c = 0; c < cuts.length; c += 2) {
      const pts = [];
      for (let z = Math.max(cuts[c] + 1, -80); z <= cuts[c + 1] - 1; z += 7.5) pts.push([edgeAt(P, z), z]);
      for (let i = 1; i < pts.length; i++) {
        const [xa, za] = pts[i - 1], [xb, zb] = pts[i];
        ink(HAZE, K.grate, 0, 0.2, 0.85); prism([[xa, za], [xb, zb], [xb + 1.5 * s, zb], [xa + 1.5 * s, za]], 17.0, 17.2, { bottom: true });
        if (rnd() < 0.30) { ink(WHITE, K.plain, 0, 0.45, 0.8); for (let k = 0; k < 4; k++) { const z = lerp(za, zb, 0.2 + k * 0.2); bar([lerp(xa, xb, 0.2 + k * 0.2) + 1.95 * s, 16.7, z - 0.55], [lerp(xa, xb, 0.2 + k * 0.2) + 1.95 * s, 16.7, z + 0.55], 0.36, 0.36, 8, true); } }
      }
      rail(pts.map(([x, z]) => [x + 1.45 * s, 17.2, z]));
    }
  }
  // the deck's own edge, and its underside
  ink([0.125, 0.150, 0.172], K.steel, 0.5, 0.3, 0.95); prism(EDGE, UND, D - 0.02, { top: false, bottom: true, lo: 0.8 });
}

// ─────────────────────── the island ───────────────────────
/** A door in the wall at u, its sill at y. */
function door(u, y) { ink(PALE, K.steel, 0, 0.3); box(u - 0.62, u + 0.62, y, y + 2.25, 0, 0.12); ink([0.16, 0.18, 0.20], K.steel, 0, 0.3); box(u - 0.46, u + 0.46, y + 0.18, y + 2.05, 0, 0.17); ink(BLACK, K.plain, 0, 0.6); bar([u - 0.22, y + 1.12, 0.21], [u + 0.22, y + 1.12, 0.21], 0.035, 0.035, 4); }
function vent(u0, u1, y0, y1) { ink(PALE, K.steel, 0, 0.3); box(u0 - 0.14, u1 + 0.14, y0 - 0.14, y1 + 0.14, 0, 0.14); ink(DARK, K.louvre, 0, 0.2, 0.7); quad([u0, y0, 0.16], [u1, y0, 0.16], [u1, y1, 0.16], [u0, y1, 0.16]); }
/** A walk along a wall, with its rail and the brackets under it. */
function ledge(u0, u1, y, d = 1.1) {
  ink(HAZE, K.steel, 0, 0.25, 0.9); box(u0, u1, y - 0.16, y, 0, d, { bottom: true });
  for (let u = u0 + 0.6; u < u1; u += 2.6) { ink(HAZE, K.steel, 0, 0.25, 0.6); bar([u, y - 0.14, d * 0.9], [u, y - 1.0, 0.02], 0.05, 0.05, 4); }
  rail([[u0, y, 0.05], [u0, y, d - 0.05], [u1, y, d - 0.05], [u1, y, 0.05]]);
}
function ladder(u, y0, y1) { ink(PALE, K.plain, 0, 0.3, 0.85); for (const s of [-0.24, 0.24]) bar([u + s, y0, 0.22], [u + s, y1, 0.22], 0.035, 0.035, 4); for (let y = y0 + 0.35; y < y1; y += 0.36) bar([u - 0.24, y, 0.22], [u + 0.24, y, 0.22], 0.025, 0.025, 3); }
/** A band of windows round the outside of P, leaning out by `lean`, with a sill and a brow. */
function windows(P, y0, y1, lean = 0.25) {
  const cx = P.reduce((a, p) => a + p[0], 0) / P.length, cz = P.reduce((a, p) => a + p[1], 0) / P.length;
  const out = (d) => P.map(([x, z]) => [x + Math.sign(x - cx) * d, z + Math.sign(z - cz) * d]);
  ink(BLACK, K.glass, 0, 1, 1);
  prism(out(0.06), y0, y1, { Q: out(0.06 + lean), top: false });
  ink(HAZE, K.steel, 0, 0.3); prism(out(0.16), y0 - 0.34, y0, { bottom: true }); prism(out(lean + 0.30), y1, y1 + 0.32, { bottom: true });
}
/** Block figures, w × h, as wide strokes. */
function figures(txt, u, y, w, h, t, face) {
  for (const ch of txt) {
    if (ch === '0') { const c = t * 0.8; face([[u + c, y], [u + w - c, y], [u + w - c, y + t], [u + c, y + t]]); face([[u + c, y + h - t], [u + w - c, y + h - t], [u + w - c, y + h], [u + c, y + h]]);
      for (const [a, b] of [[u, u + t], [u + w - t, u + w]]) face([[a, y + c], [b, y + c], [b, y + h - c], [a, y + h - c]]);
      face([[u, y + c], [u + c, y], [u + c, y + t], [u + t, y + c]]); face([[u + w - c, y], [u + w, y + c], [u + w - t, y + c], [u + w - c, y + t]]);
      face([[u + t, y + h - c], [u + c, y + h - t], [u + c, y + h], [u, y + h - c]]); face([[u + w - t, y + h - c], [u + w, y + h - c], [u + w - c, y + h], [u + w - c, y + h - t]]);
    } else if (ch === '7') { face([[u, y + h - t], [u + w, y + h - t], [u + w, y + h], [u, y + h]]); face([[u + w * 0.22, y], [u + w * 0.22 + t * 1.12, y], [u + w, y + h - t], [u + w - t * 1.12, y + h - t]]); }
    u += w * 1.28;
  }
}
const painted = (d) => (q) => quad(...q.map(([u, y]) => [u, y, d]));

function island() {
  const rnd = natRng(0x49534C45);
  at(0, D, 0);
  // the tower: four decks, a step in every few
  ink(HAZE, K.steel, 1, 0.38);
  prism(rect(8.2, 20.3, -15, 31, 1.4), 0, 7.4, { lo: 0.62 });
  prism(rect(7.6, 20.5, -16.6, 30, 1.6), 7.4, 11.2, { bottom: true });
  prism(rect(7.9, 20.2, -17, 26.5, 1.6), 11.2, 15.9);
  prism(rect(8.4, 19.8, -17.4, 25, 1.4), 15.9, 21.6);
  // flag bridge, navigation bridge with its wings, the pilot house on top
  windows(rect(7.7, 20.4, -17.2, -7, 1.6), 12.4, 14.2, 0.12);
  ink(HAZE, K.steel, 1, 0.38); prism(rect(6.2, 21.8, -18.9, -5.5, 1.9), 15.9, 17.2, { bottom: true });
  windows(rect(6.6, 21.4, -18.6, -6, 1.7), 17.5, 19.6, 0.42);
  ink(HAZE, K.steel, 0.8, 0.38); prism(rect(6.1, 21.9, -19.1, -5.4, 1.9), 19.9, 20.6, { bottom: true });
  prism(rect(9, 19, -14.5, 3, 1.2), 21.6, 25.4); windows(rect(8.9, 19.1, -14.6, -8, 1.2), 22.7, 24.1, 0.2);
  ink(HAZE, K.steel, 0.8, 0.38); prism(rect(10, 18, -12, 1.6, 1), 25.4, 27.2);
  // the tower that runs the flight deck: out over it, aft, glass all round
  ink(HAZE, K.steel, 0.6, 0.38); prism(rect(5.2, 9, 11, 21.5, 0.9), 13.6, 15.0, { bottom: true });
  windows(rect(5.4, 9, 11.2, 21.3, 0.8), 15.3, 17.5, 0.36);
  ink(HAZE, K.steel, 0.6, 0.38); prism(rect(5.0, 9.2, 10.8, 21.7, 0.9), 17.8, 18.5, { bottom: true });
  // funnel: leaning back, black at the top, its pipes
  ink(HAZE, K.steel, 0.9, 0.38); prism(rect(9.6, 18.6, 9.5, 24, 1.8), 21.6, 28.2, { Q: rect(10.4, 17.8, 11.5, 24.6, 1.8), top: false });
  ink(BLACK, K.steel, 0.4, 0.25); prism(rect(10.4, 17.8, 11.5, 24.6, 1.8), 28.2, 30.6, { Q: rect(10.8, 17.4, 12.3, 24.8, 1.8) });
  for (const [x, z] of [[12.4, 14.4], [15.8, 14.4], [12.4, 18.4], [15.8, 18.4], [12.4, 22.4], [15.8, 22.4]]) { ink(BLACK, K.plain, 0, 0.2); bar([x, 30.4, z], [x, 31.9, z + 0.4], 1.0, 0.95, 12); ink(BLACK, K.hole, 0, 0.1, 0.1); bar([x, 31.4, z + 0.26], [x, 31.45, z + 0.27], 0.9, 0.9, 12, true); }
  at(9.98, D, 0, -Math.PI / 2); for (let u = 12.5; u < 22; u += 4.6) vent(u, u + 3.4, 23, 26);
  at(18.22, D, 0, Math.PI / 2); for (let u = -22; u < -12; u += 4.6) vent(u, u + 3.4, 23, 26);

  // the port wall, over the flight deck
  at(8.2, D, 0, -Math.PI / 2);
  door(27.4, 0.25); door(14.2, 0.25); door(-3.0, 0.25); vent(18.4, 22.8, 1.4, 4.6); vent(3.6, 8.2, 3.2, 5.8);
  ledge(-13, 9.5, 7.4, 1.25); ledge(16.5, 29.5, 7.4, 1.25); ladder(25.2, 0.1, 8.4); ladder(-7.6, 0.1, 8.4);
  ink(RED, K.plain, 0, 0.5); for (const u of [11.4, -5.6, 24]) box(u - 0.4, u + 0.4, 0.9, 1.9, 0, 0.38);
  ink(HAZE, K.steel, 0, 0.35, 0.8); for (const u of [0.6, 1.2, 16.6, 29.2]) bar([u, 0, 0.24], [u, 7.3, 0.24], 0.13, 0.13, 6);
  at(7.6, D, 0, -Math.PI / 2); door(8.6, 7.7); door(23.6, 7.7); vent(12, 16.4, 8.2, 10.4);
  at(7.9, D, 0, -Math.PI / 2); ledge(3.4, 9.0, 11.4, 1.0);
  ink(WHITE, K.steel, 0, 0.4); figures('07', -5.2, 11.9 + 0.35, 3.0, 3.4, 0.72, painted(0.035));
  // the starboard wall, over the sea
  at(20.3, D, 0, Math.PI / 2);
  door(-26, 0.25); door(8, 0.25); vent(-20, -14.6, 1.6, 4.8); vent(-4, 2, 2, 5); ledge(-29, -10, 7.4, 1.0); ledge(0, 13, 7.4, 1.0); ladder(-12, 0.1, 8.4);
  ink(HAZE, K.steel, 0, 0.35, 0.8); for (const u of [-7.2, -6.6, 10.6]) bar([u, 0, 0.24], [u, 7.3, 0.24], 0.13, 0.13, 6);
  at(20.2, D, 0, Math.PI / 2); ink(WHITE, K.steel, 0, 0.4); figures('07', -4.2, 11.9 + 0.35, 3.0, 3.4, 0.72, painted(0.035));
  // aft: stairs, doors, a big grille
  at(14.2, D, 31);
  door(-3.6, 0.25); vent(-0.6, 4.2, 1.2, 5.2); ladder(-5, 0.1, 8.4); ledge(-5.4, 5.4, 7.4, 1.4);
  ink(RED, K.plain, 0, 0.5); box(-2.4, -1.6, 0.9, 1.9, 0, 0.38);
  at(14.2, D, 26.5); door(2.6, 11.5); vent(-3.6, 0.6, 12, 14.8);
  at(14.1, D, 25); vent(-3.4, 3.4, 17, 20.4);
  // flat radar faces, eight-sided, one looking each way
  const face = (x, y, z, yaw, r) => { at(x, D + y, z, yaw); const P = (q, d) => Array.from({ length: 8 }, (_, i) => { const a = (i + 0.5) * Math.PI / 4; return [Math.cos(a) * q, Math.sin(a) * q, d]; });
    ink(PALE, K.steel, 0, 0.4); const A = P(r + 0.28, 0.0), B = P(r + 0.18, 0.34); for (let i = 0; i < 8; i++) { const j = (i + 1) % 8; quad(A[i], A[j], B[j], B[i]); }
    const F = (Q) => { const i0 = V.length / NV; for (const p of Q) vert(...p, 0, 0, 1, p[0], p[1]); for (let i = 1; i < 7; i++) I.push(i0, i0 + i, i0 + i + 1); }; F(B);
    ink([0.40, 0.42, 0.40], K.plain, 0, 0.5); F(P(r, 0.37)); };
  face(8.4, 18.8, 5.2, -Math.PI / 2, 2.1); face(19.8, 18.8, 5.2, Math.PI / 2, 2.1);
  // roofs: rails, boxes, lamps
  at(0, D, 0);
  rail([[8.6, 21.6, 3.4], [8.6, 21.6, 9]]); rail([[19.6, 21.6, 3.4], [19.6, 21.6, 9]]);
  rail([[8.8, 15.9, 26.3], [19.4, 15.9, 26.3], [19.9, 15.9, 25.2]]); rail([[8.4, 11.2, 27], [8.4, 11.2, 29.4], [19.6, 11.2, 29.4], [19.6, 11.2, 27]]);
  rail([[6.8, 20.6, -6], [6.8, 20.6, -17.6], [8.2, 20.6, -18.7], [19.8, 20.6, -18.7], [21.2, 20.6, -17.6], [21.2, 20.6, -6]]);
  for (let i = 0; i < 26; i++) {
    const hi = i % 2, x = lerp(9.6, 18.4, rnd()), z = hi ? lerp(3.8, 8.6, rnd()) : lerp(26.8, 29, rnd()), y = hi ? 21.6 : 11.2, w = 0.3 + 0.55 * rnd(), h = 0.4 + 0.9 * rnd();
    ink(rnd() < 0.25 ? PALE : HAZE, K.steel, 0, 0.35, 0.85); box(x - w, x + w, y, y + h, z - w * 0.8, z + w * 0.8, { lo: 0.7 });
  }
  for (const [x, y, z] of [[7.4, 19.0, 9.8], [7.4, 19.0, 23], [9.4, 16.4, 26.2], [18.6, 16.4, 26.2], [7.3, 11.9, 26.4]]) { ink(DARK, K.plain, 0, 0.4); box(x - 0.5, x + 0.5, y, y + 0.55, z - 0.35, z + 0.35); ink([0.9, 0.86, 0.7], K.lamp, 0, 0.5); box(x - 0.42, x + 0.42, y + 0.08, y + 0.46, z - 0.39, z + 0.39, { top: false }); }
  ink(WHITE, K.plain, 0, 0.5); ball(17.2, 13.4, 28, 1.7, 16, -0.75); ball(10.9, 28.4, -8.6, 1.35, 14, -0.7); ball(17.1, 28.4, -8.6, 1.35, 14, -0.7); ball(14, 28.7, -3.8, 1.0, 12, -0.7);
  ink(HAZE, K.plain, 0, 0.3); bar([17.2, 11.2, 28], [17.2, 12.4, 28], 0.9, 0.8, 8); bar([10.9, 27, -8.6], [10.9, 27.8, -8.6], 0.7, 0.6, 8); bar([17.1, 27, -8.6], [17.1, 27.8, -8.6], 0.7, 0.6, 8); bar([14, 27, -3.8], [14, 28.2, -3.8], 0.5, 0.45, 8);

  // the mast: a tapering pole on three legs, stages with their gear, a yard
  ink(HAZE, K.plain, 0, 0.35);
  bar([14, 21.6, 4.6], [14, 44.2, 1], 0.95, 0.42, 10); bar([11.2, 21.6, 1.2], [13.8, 36, 1.4], 0.32, 0.22, 7); bar([16.8, 21.6, 1.2], [14.2, 36, 1.4], 0.32, 0.22, 7);
  for (let y = 25; y < 36; y += 3) { const k = (y - 21.6) / 14.4, w = lerp(2.8, 0.3, k); bar([14 - w, y, 1.25], [14 + w, y, 1.25], 0.10, 0.10, 5); bar([14 - w, y, 1.25], [14, y + 1.8, lerp(4.6, 1, k)], 0.08, 0.08, 4); bar([14 + w, y, 1.25], [14, y + 1.8, lerp(4.6, 1, k)], 0.08, 0.08, 4); }
  for (const [y, r] of [[31, 2.3], [36.4, 1.9], [40.6, 1.5]]) {
    const z = lerp(4.6, 1, (y - 21.6) / 22.6), P = Array.from({ length: 8 }, (_, i) => [14 + Math.cos((i + 0.5) * Math.PI / 4) * r, z + Math.sin((i + 0.5) * Math.PI / 4) * r]);
    ink(HAZE, K.steel, 0, 0.3); prism(P, y - 0.18, y, { bottom: true }); rail([...P, P[0]].map(([x, w]) => [x, y, w]), 0.9, 0.03, 9);
  }
  ink(HAZE, K.plain, 0, 0.35); bar([6.2, 36.1, 1.8], [21.8, 36.1, 1.8], 0.17, 0.17, 6); for (const x of [6.6, 8.8, 11, 17, 19.2, 21.4]) { bar([x, 36.1, 1.8], [x, 37.6, 1.8], 0.05, 0.05, 4); bar([x, 36, 1.8], [x, 34.9, 1.8], 0.035, 0.035, 3); }
  for (const x of [9.6, 18.4]) bar([x, 36.1, 1.8], [14, 40.4, 1.4], 0.03, 0.03, 3);
  ink(WHITE, K.plain, 0, 0.5); ball(12.2, 32.2, 3.3, 0.75, 10); ball(15.8, 32.2, 3.3, 0.75, 10); ball(12.8, 37.4, 1.6, 0.5, 9); ball(15.2, 37.4, 1.6, 0.5, 9);
  ink(PALE, K.steel, 0, 0.4); box(12.2, 13.2, 31, 32.4, 0.6, 1.4); box(14.8, 15.8, 31, 32.4, 0.6, 1.4); box(13.2, 14.8, 40.6, 41.8, -0.6, 0.4);
  ink(DARK, K.plain, 0, 0.3); for (const [x, z, h] of [[13.3, 2, 6.2], [14.8, 2, 6.8], [15.2, 0.4, 5.4]]) bar([x, 40.6, z], [x, 40.6 + h, z], 0.05, 0.025, 4);
  ink([0.9, 0.06, 0.03], K.lamp, 0, 0.5); ball(14, 47.6, 1.0, 0.24, 8);
  ink(HAZE, K.plain, 0, 0.35); bar([14, 44, 1], [14, 47.4, 1], 0.12, 0.08, 6);
  // whips along the deck's edge and on the roofs
  ink(DARK, K.plain, 0, 0.3); for (const [x, y, z, dx] of [[9.4, 21.6, 24.4, -0.5], [19, 21.6, 8.4, 0.8], [19.2, 15.9, 25.8, 1.0], [8.4, 25.4, -6, -0.6]]) bar([x, y, z], [x + dx, y + 8.6, z + 0.4], 0.07, 0.025, 4);
}

// ─────────────────────── round the deck ───────────────────────
/** The runway, along the port edge: from its middle at the stern (AX0, AZ0) along s, u to the side. */
const AX0 = -24.7, AZ0 = 122, AX1 = -3.6, AZ1 = -32, RL = Math.hypot(AX1 - AX0, AZ1 - AZ0), RC = (AZ0 - AZ1) / RL, RS = (AX1 - AX0) / RL;
const run = (u, s) => [AX0 + u * RC + s * RS, AZ0 + u * RS - s * RC];
function gear() {
  // close-in guns in their white domes, each on a tub outside the edge
  for (const [x, z, s] of [[23.2, -46, 1], [-19.4, -96, -1], [18.9, 119, 1]]) {
    at(x, 16.4, z, s > 0 ? Math.PI / 2 : -Math.PI / 2);
    ink(HAZE, K.steel, 0.5, 0.35, 0.9); prism(rect(-2.6, 2.6, -3.0, 2.4, 1.0), -1.6, 0.2, { bottom: true, lo: 0.6 }); rail([[-2.5, 0.2, -1.4], [-2.5, 0.2, 1.4], [-1.5, 0.2, 2.3], [1.5, 0.2, 2.3], [2.5, 0.2, 1.4], [2.5, 0.2, -1.4]]);
    ink(PALE, K.steel, 0, 0.4); prism(rect(-0.9, 0.9, -0.9, 0.9, 0.3), 0.2, 1.7); ink(WHITE, K.plain, 0, 0.5); bar([0, 1.7, -0.1], [0, 3.5, -0.1], 0.74, 0.74, 12); ball(0, 3.5, -0.1, 0.74, 12, 0);
    ink(BLACK, K.plain, 0, 0.5); bar([0, 1.6, 0.6], [0, 2.0, 2.3], 0.17, 0.14, 7, true);
  }
  at(0, 0, 0);
  // whips leaning out over the sea
  ink(DARK, K.plain, 0, 0.3); for (const [x, z, s] of [[20.6, -84, 1], [21.4, -70, 1], [23, 100, 1], [21, 110, 1], [-18.6, -74, -1], [-18.6, -58, -1]]) bar([x, 17, z], [x + 3.4 * s, 26, z], 0.09, 0.03, 5);
  // four wires across the landing deck
  ink([0.10, 0.10, 0.10], K.plain, 0, 0.6); for (let i = 0; i < 4; i++) { const a = run(-9.9, 22 + i * 15), b = run(9.9, 22 + i * 15); bar([a[0], D + 0.10, a[1]], [b[0], D + 0.10, b[1]], 0.075, 0.075, 5); }
  // the lights a pilot lands by, on the port edge
  at(-27.6, D - 0.6, 48, Math.PI); ink(DARK, K.steel, 0, 0.35); box(-0.35, 0.35, 0, 2.4, -0.4, 0.2); box(-2.7, 2.7, 1.0, 1.25, -0.3, 0.1);
  ink([0.9, 0.5, 0.06], K.lamp, 0, 0.5); box(-0.22, 0.22, 0.9, 1.35, -0.46, -0.38); ink([0.05, 0.75, 0.3], K.lamp, 0, 0.5); for (const u of [-2.4, -1.8, -1.2, 1.2, 1.8, 2.4]) box(u - 0.15, u + 0.15, 1.0, 1.26, -0.36, -0.3);
  // tow tractors and the crash crane, tucked in by the island
  const wheel = (x, z, r) => { ink(BLACK, K.plain, 0, 0.25); bar([x - 0.18, r, z], [x + 0.18, r, z], r, r, 10, true); };
  for (const [x, z, yaw] of [[4.6, 35.4, 0.5], [5.2, -21.5, 2.7], [18.4, -21.6, -0.3]]) {
    at(x, D, z, yaw); ink(YEL, K.steel, 0, 0.5); box(-0.85, 0.85, 0.35, 0.95, -1.6, 1.6, { lo: 0.55 }); prism(rect(-0.78, 0.78, -1.5, 0.0, 0.1), 0.95, 1.32, { Q: rect(-0.68, 0.68, -1.25, -0.12, 0.1) }); ink(BLACK, K.plain, 0, 0.3); box(-0.5, 0.5, 1.0, 1.65, 0.7, 0.95); box(-0.5, 0.5, 1.0, 1.2, 0.2, 0.8); bar([0, 1.3, 0.0], [0, 1.72, 0.18], 0.03, 0.03, 4);
    for (const s of [-0.86, 0.86]) { wheel(s, -1.0, 0.42); wheel(s, 1.0, 0.42); }
  }
  at(13.4, D, 36, Math.PI / 2); ink(YEL, K.steel, 0, 0.5); prism(rect(-1.35, 1.35, -3.4, 3.4, 0.25), 0.7, 1.7, { lo: 0.55 }); prism(rect(-1.1, 0.1, 1.2, 2.9, 0.12), 1.7, 3.1, { Q: rect(-1.0, 0.0, 1.35, 2.6, 0.12) }); ink(BLACK, K.glass, 0, 1); box(-1.13, 0.13, 2.1, 2.9, 1.4, 2.93, { top: false });
  ink(YEL, K.steel, 0, 0.5); prism(rect(-0.7, 1.1, -2.8, -0.2, 0.2), 1.7, 2.6, { Q: rect(-0.55, 0.95, -2.6, -0.5, 0.2) }); bar([0.6, 2.5, -2.2], [0.6, 4.6, 5.6], 0.26, 0.2, 6, true); ink(DARK, K.plain, 0, 0.3); bar([0.6, 4.5, 5.5], [0.6, 2.3, 5.5], 0.03, 0.03, 3);
  for (const s of [-1.35, 1.35]) for (const z of [-2.4, 0, 2.4]) wheel(s, z, 0.72);
}
/** The turning aerial: its own piece, round its own axle. */
function aerial() {
  at(0, 0, 0); loose = 1; ink(PALE, K.plain, 0, 0.4); bar([0, -1.9, 0], [0, 0.2, 0], 0.34, 0.26, 8);
  const N = 11, X = (i) => lerp(-4.4, 4.4, i / N), Z = (i, k) => 0.35 + 0.9 * (X(i) / 4.4) ** 2 * k;
  ink(PALE, K.louvre, 0, 0.4); for (let i = 0; i < N; i++) for (const s of [1, -1]) { const a = [X(i), -0.75, Z(i, 1)], b = [X(i + 1), -0.75, Z(i + 1, 1)], c = [X(i + 1), 0.95, Z(i + 1, 1) - 0.25], d = [X(i), 0.95, Z(i, 1) - 0.25]; if (s > 0) quad(a, b, c, d); else quad(b, a, d, c); }
  ink(DARK, K.plain, 0, 0.4); bar([0, 0, 0.2], [0, 0.2, -1.6], 0.07, 0.07, 5); bar([-1.4, -0.1, 0.4], [0, 0.2, -1.6], 0.04, 0.04, 4); bar([1.4, -0.1, 0.4], [0, 0.2, -1.6], 0.04, 0.04, 4); box(-0.5, 0.5, 0, 0.42, -1.8, -1.4);
}

function geometryOf() {
  const n = V.length / NV, g = new THREE.BufferGeometry(), take = (o, k, T, m) => { const a = new T(n * k); for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) a[i * k + j] = m ? Math.round(clamp01(V[i * NV + o + j] * m) * 255) : V[i * NV + o + j]; return a; };
  g.setAttribute('position', new THREE.BufferAttribute(take(0, 3, Float32Array), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(take(3, 3, Float32Array), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(take(6, 2, Float32Array), 2));
  g.setAttribute('aC', new THREE.BufferAttribute(take(8, 4, Uint8Array, 1), 4, true));
  const k = take(12, 4, Uint8Array, 1); for (let i = 0; i < n; i++) k[i * 4] = V[i * NV + 12];
  g.setAttribute('aK', new THREE.BufferAttribute(k, 4, false));
  g.setIndex(new THREE.BufferAttribute(n > 65535 ? new Uint32Array(I) : new Uint16Array(I), 1));
  V.length = 0; I.length = 0;
  return g;
}

// ─────────────────────── the paint on the deck ───────────────────────
const DK_W = 1024, DK_H = 4096, DK_X0 = -35, DK_X1 = 23, DK_Z0 = -136, DK_Z1 = 134;
/** Triangles in deck coordinates; colour = (white, yellow, dark), 0..1. */
function deckPaint() {
  const P = [], C = []; let f = (x, z) => [x, z];
  const tri = (a, b, c, ca, cb = ca, cc = ca) => { for (const [p, q] of [[a, ca], [b, cb], [c, cc]]) { const [x, z] = f(p[0], p[1]); P.push((x - DK_X0) / (DK_X1 - DK_X0) * 2 - 1, (z - DK_Z0) / (DK_Z1 - DK_Z0) * 2 - 1, 0); C.push(...q); } };
  const face = (c) => (q) => { tri(q[0], q[1], q[2], c); tri(q[0], q[2], q[3], c); };
  const R = (x0, x1, z0, z1, c) => face(c)([[x0, z0], [x1, z0], [x1, z1], [x0, z1]]);
  const ring = (x, z, r, w, c, a0 = 0, a1 = 6.2832) => { const n = 40; for (let i = 0; i < n; i++) { const a = lerp(a0, a1, i / n), b = lerp(a0, a1, (i + 1) / n), q = (t, k) => [x + Math.cos(t) * k, z + Math.sin(t) * k]; face(c)([q(a, r - w / 2), q(b, r - w / 2), q(b, r + w / 2), q(a, r + w / 2)]); } };
  const spot = (x, z, rx, rz, k) => { for (let i = 0; i < 24; i++) { const a = i / 24 * 6.2832, b = (i + 1) / 24 * 6.2832; tri([x, z], [x + Math.cos(a) * rx, z + Math.sin(a) * rz], [x + Math.cos(b) * rx, z + Math.sin(b) * rz], [0, 0, k], [0, 0, 0], [0, 0, 0]); } };
  const W = [0.95, 0, 0], Y = [0, 0.95, 0], B = (k) => [0, 0, k], r = natRng(0x4445434B);
  // the runway
  f = (u, s) => run(u, s);
  for (let i = 0; i < 90; i++) { const u = (r() + r() + r() - 1.5) * 5.2, s = 8 + r() * 66, l = 10 + r() * 38, w = 0.18 + r() * 0.22, k = 0.22 + r() * 0.42; for (const e of [-1.7, 1.7]) { const x = u + e; tri([x - w, s], [x + w, s], [x + w, s + l], B(k), B(k), B(0)); tri([x - w, s], [x + w, s + l], [x - w, s + l], B(k), B(0), B(0)); } }
  for (let s = 9; s < RL - 4; s += 11) R(-0.45, 0.45, s, s + 6.4, W);
  R(-9.8, -9.1, -2, RL + 2, W); R(9.1, 9.8, -2, RL + 2, W); R(-9.8, 9.8, -2.7, -1.9, W);
  for (let u = -7.6; u < 8; u += 1.9) R(u - 0.42, u + 0.42, -0.8, 5.2, W);
  for (let s = 0; s < RL + 6; s += 5.4) { R(11.2, 11.8, s, s + 2.7, [0.9, 0.35, 0]); }
  // the catapults: slot, cover plates, launch line; the plates that rise behind a jet
  f = (x, z) => [x, z];
  const cat = (x, z1, z0, jbd) => {
    R(x - 1.05, x + 1.05, z1 - 1, z0 + 4, B(0.42)); R(x - 0.13, x + 0.13, z1, z0 + 2, B(1));
    for (let z = z1; z < z0 + 4; z += 3.4) R(x - 1.05, x + 1.05, z, z + 0.12, B(0.8));
    for (const s of [-1.35, 1.22]) R(x + s, x + s + 0.13, z1 - 1, z0 + 4, [0.75, 0, 0]);
    for (const s of [-6.6, 6.2]) for (let z = z1 + 3; z < z0 - 2; z += 8) R(x + s, x + s + 0.42, z, z + 5.4, Y);
    if (!jbd) return;
    R(x - 6.6, x + 6.6, z0 + 5.2, z0 + 11.4, B(0.50));
    for (const s of [-6.6, -2.2, 2.2, 6.6]) R(x + s - 0.09, x + s + 0.09, z0 + 5.2, z0 + 11.4, B(1));
    R(x - 6.6, x + 6.6, z0 + 5.1, z0 + 5.3, B(1)); R(x - 6.6, x + 6.6, z0 + 8.2, z0 + 8.34, B(0.9));
    for (let k = 0; k < 11; k++) face([0.25, 0.85, 0])([[x - 6.6 + k * 1.2, z0 + 11.5], [x - 6.0 + k * 1.2, z0 + 11.5], [x - 5.6 + k * 1.2, z0 + 12.2], [x - 6.2 + k * 1.2, z0 + 12.2]]);
    spot(x, z0 + 9, 9, 11, 0.55);
  };
  cat(CV_CAT_X, CV_CAT_Z1, CV_CAT_Z0, true); cat(4.5, -124, -46, true); cat(-7, -126, -50, false);
  // number, lifts, where aircraft stand, the walk round the island
  f = (x, z) => [1 + x, -100 - z]; figures('07', -11.6, -9, 9.6, 18, 2.4, face([0.92, 0, 0]));
  f = (x, z) => [x, z];
  for (const [x, z, w, d] of [[17.2, -6, 8.4, 30], [17.2, 68, 8.0, 26], [-28, 96, 7.6, 24]]) { for (const s of [-1, 1]) { R(x + s * w / 2 - 0.12, x + s * w / 2 + 0.12, z - d / 2, z + d / 2, B(0.9)); R(x - w / 2, x + w / 2, z + s * d / 2 - 0.12, z + s * d / 2 + 0.12, B(0.9)); }
    for (let t = -d / 2; t < d / 2; t += 1.8) R(x - w / 2 - 0.62, x - w / 2 - 0.22, z + t, z + t + 0.9, [0.3, 0.9, 0]); }
  for (const s of CV_PARKED) { ring(s[0], s[1], 7.6, 0.22, [0, 0.6, 0], 0.5, 2.6); ring(s[0], s[1], 7.6, 0.22, [0, 0.6, 0], 3.6, 5.8); spot(s[0], s[1], 6.6, 7.2, 0.5); }
  const isl = [[6.1, 34.4], [6.1, -21], [22, -21], [22, 34.4]]; for (let i = 0; i < 4; i++) { const a = isl[i], b = isl[(i + 1) % 4], l = Math.hypot(b[0] - a[0], b[1] - a[1]); for (let t = 0; t < l; t += 1.5) { const k = (q) => [lerp(a[0], b[0], q / l), lerp(a[1], b[1], q / l)], n = [(b[1] - a[1]) / l * 0.3, -(b[0] - a[0]) / l * 0.3], p = k(t), q = k(Math.min(l, t + 0.9)); face([0.35, 0.85, 0])([p, q, [q[0] + n[0], q[1] + n[1]], [p[0] + n[0], p[1] + n[1]]]); } }
  // oil, soot and wheels everywhere
  for (let i = 0; i < 70; i++) spot(lerp(-28, 21, r()), lerp(-120, 128, r()), 0.6 + 2.6 * r() * r(), 0.6 + 3.4 * r() * r(), 0.15 + 0.45 * r());
  for (let i = 0; i < 46; i++) { const x = lerp(-20, 14, r()), z = lerp(-60, 110, r()), a = (r() - 0.5) * 1.2, l = 8 + 26 * r(), k = 0.10 + 0.22 * r(); for (const e of [-1.3, 1.3]) { const c = Math.cos(a), s = Math.sin(a), q = (u, v) => [x + (e + u) * c + v * s, z - (e + u) * s + v * c]; tri(q(-0.12, 0), q(0.12, 0), q(0.12, l), B(k), B(k), B(0)); tri(q(-0.12, 0), q(0.12, l), q(-0.12, l), B(k), B(0), B(0)); } }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3)); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(C), 3));
  return g;
}

const SHIP = { geo: null, above: 0, deck: null, aerial: null, paint: null };
if (NATURE) natQuiet(() => {
  hull(); overhang();
  SHIP.above = I.length;
  island(); gear();
  SHIP.geo = geometryOf();
  aerial(); SHIP.aerial = geometryOf();
  {
    const t = THREE.ShapeUtils.triangulateShape(EDGE.map((p) => new THREE.Vector2(p[0], -p[1])), []), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(EDGE.flatMap((p) => [p[0], D, p[1]])), 3)); g.setIndex(t.flat());
    SHIP.deck = g;
  }
  // (drawn smooth-edged into a sheet that is thrown away again, then copied: those samples weigh four times the picture)
  const tmp = new THREE.WebGLRenderTarget(DK_W, DK_H, { depthBuffer: false, samples: 4, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const rt = new THREE.WebGLRenderTarget(DK_W, DK_H, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), sc = new THREE.Scene();
  const mat = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, side: THREE.DoubleSide, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    uniforms: { uA: { value: 0 } }, vertexShader: 'attribute vec3 color; varying vec3 vC; void main() { vC = color; gl_Position = vec4( position.xy, 0.0, 1.0 ); }', fragmentShader: 'varying vec3 vC; uniform float uA; void main() { gl_FragColor = vec4( vC, uA ); }' });
  const base = new THREE.BufferGeometry(), t = SHIP.deck.index.array, bp = [], bc = [];
  for (const i of t) { bp.push((EDGE[i][0] - DK_X0) / (DK_X1 - DK_X0) * 2 - 1, (EDGE[i][1] - DK_Z0) / (DK_Z1 - DK_Z0) * 2 - 1, 0); bc.push(0, 0, 0); }
  base.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bp), 3)); base.setAttribute('color', new THREE.BufferAttribute(new Float32Array(bc), 3));
  const m = new THREE.Mesh(base, mat), marks = deckPaint(); m.frustumCulled = false; sc.add(m);
  const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const copy = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { uT: { value: tmp.texture } }, vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: 'uniform sampler2D uT; void main() { gl_FragColor = texelFetch( uT, ivec2( gl_FragCoord.xy ), 0 ); }' });
  natCompile(rt, [mat, copy]);
  natBake(rt, () => {
    renderer.setRenderTarget(tmp); const keep = renderer.autoClear;
    m.material = mat; m.geometry = base; mat.uniforms.uA.value = 1; renderer.render(sc, cam);
    renderer.autoClear = false; m.geometry = marks; mat.uniforms.uA.value = 0; renderer.render(sc, cam); renderer.autoClear = keep;
    renderer.setRenderTarget(rt); m.material = copy; m.geometry = tri; renderer.render(sc, cam);
    tmp.dispose();
  });
  SHIP.paint = rt.texture;
}, 0x53484950);

export {
  DK_H,
  DK_W,
  DK_X0,
  DK_X1,
  DK_Z0,
  DK_Z1,
  K,
  SHIP,
};
