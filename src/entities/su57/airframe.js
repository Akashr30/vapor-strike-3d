// VAPOR STRIKE — src/entities/su57/airframe.js

import * as THREE from 'three';
import { NAC_X } from './stations.js';

// ══════════════════════════════════════════════════════════════
// SECTION: AIRFRAME — the jet's true shape  (NATURE only)
//
// The classic jet is boxes, plates and coarse lofts stuck into each other. The real one is a
// single skin: a flat body that swells over the engines and runs out into the wings with no
// seam. So here the top and the belly are two height fields over one traced outline,
//   top(x, z), belly(x, z)
// made of a few soft shapes (fuselage, engine humps, wing) that melt into each other where they
// meet (soft()), and meet in a sharp edge along the outline: chine, wing, tail.
//  • Rows of points run across, at every z where the outline turns and as many between as it
//    takes; along a row they gather where it curves.
//  • What no height field can hold is its own part: the engine trunks with the intakes you can
//    look into, fins and tailplanes (thin wings), nozzles, canopy, seat and pilot.
//  • How much sky each point sees is worked out once, from a coarse picture of the jet in small
//    cubes (shade()): dark between the engines, under the root of a fin, in an intake.
// Everything a pixel must know that its place does not say is in the points:
//   uv   where on the sheets of panel lines (skin.js) it lies
//   aCam where on the sheet of paint
//   aAtt sky it sees · what it is made of (M) · which moving surface it is part of (H) · charred
// The nose points to -Z, one unit is about 1.45 m. Engines, wing tips and fins stay where the
// classic jet has them: flames, vapour and smoke are hung on those places.
// ══════════════════════════════════════════════════════════════
/** What a point is made of (skin.js knows how each looks). */
const M = { PAINT: 0, NOZZLE: 1, VOID: 2, TRIM: 3, SEAT: 4, HELMET: 5, LENS: 6, SUIT: 7, DUCT: 8, STRUT: 9 };
/** Which moving surface it belongs to: 0 none, then left and right of each pair. (NOSE is one: the nose wheel.) */
const H = { TAIL: 1, FIN: 3, LEVCON: 5, FLAP: 7, AILERON: 9, WHEEL: 11, NOSE: 13 };
/** Where the ground is under a jet on its wheels. carrier.js has its middle 1.05 over the deck, so it is drawn LIFT higher there. */
const GROUND = -1.92, LIFT = -1.05 - GROUND;
/** The sheet of panel lines: the top in its left half, the belly in its right, |x| across, z down. */
const SHEET = { X: 4.96, Z0: -7.42, ZL: 13.34 };
/** The sheet of paint: the whole plan, x across, z down. The fins lie in its two empty front corners. */
const PLAN = { X0: -5.5, W: 11, Z0: -7.42, L: 13.34 };
const NOSE_Z = -7.30, END_Z = 5.15;               // where the engine trunks end and the nozzles begin

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v), mix = (a, b, t) => a + (b - a) * t;
const step = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
/** The larger of two heights, melted into each other over k. */
const soft = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
/** A smooth curve through rows [z, a, b, …] that never overshoots them (monotone cubic). */
function curve(rows) {
  const n = rows.length, m = rows[0].length, T = rows.map(() => new Array(m).fill(0));
  for (let c = 1; c < m; c++) {
    const d = [];
    for (let i = 0; i < n - 1; i++) d.push((rows[i + 1][c] - rows[i][c]) / (rows[i + 1][0] - rows[i][0]));
    T[0][c] = d[0]; T[n - 1][c] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      const a = d[i - 1], b = d[i], h0 = rows[i][0] - rows[i - 1][0], h1 = rows[i + 1][0] - rows[i][0], w0 = 2 * h1 + h0, w1 = h1 + 2 * h0;
      T[i][c] = a * b <= 0 ? 0 : (w0 + w1) / (w0 / a + w1 / b);
    }
  }
  return (z) => {
    if (z <= rows[0][0]) return rows[0]; if (z >= rows[n - 1][0]) return rows[n - 1];
    let i = 0; while (z > rows[i + 1][0]) i++;
    const A = rows[i], B = rows[i + 1], h = B[0] - A[0], t = (z - A[0]) / h, t2 = t * t, t3 = t2 * t, o = [z];
    for (let c = 1; c < m; c++) o.push(A[c] * (2 * t3 - 3 * t2 + 1) + T[i][c] * h * (t3 - 2 * t2 + t) + B[c] * (3 * t2 - 2 * t3) + T[i + 1][c] * h * (t3 - t2));
    return o;
  };
}
/** A broken line through [k, v] points. */
const line = (pts) => (k) => {
  if (k <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (k <= pts[i][0]) { const a = pts[i - 1], b = pts[i]; return b[0] === a[0] ? b[1] : mix(a[1], b[1], (k - a[0]) / (b[0] - a[0])); }
  return pts[pts.length - 1][1];
};

// ── the fuselage, from the tip of the nose to the sting: [z, half width at the chine, height of the chine, above it, below it]
const FUSE = curve([
  [-7.30, 0.012, -0.170, 0.010, 0.010], [-7.12, 0.092, -0.166, 0.070, 0.060], [-6.75, 0.215, -0.156, 0.155, 0.128], [-6.25, 0.350, -0.140, 0.238, 0.200],
  [-5.65, 0.490, -0.118, 0.316, 0.272], [-5.00, 0.628, -0.092, 0.392, 0.345], [-4.20, 0.780, -0.066, 0.476, 0.415], [-3.50, 0.920, -0.046, 0.560, 0.462],
  [-2.80, 1.060, -0.030, 0.640, 0.480], [-2.00, 1.180, -0.018, 0.672, 0.478], [-1.00, 1.250, -0.008, 0.632, 0.452], [0.40, 1.170, 0.000, 0.520, 0.415],
  [1.80, 1.000, 0.000, 0.392, 0.372], [3.20, 0.830, 0.000, 0.280, 0.310], [4.40, 0.680, 0.000, 0.205, 0.225], [5.20, 0.520, 0.000, 0.145, 0.150], [5.80, 0.300, 0.000, 0.060, 0.060],
]);
// ── the outline on the right side: LEVCON (the wing root's own moving leading edge), wing, clipped tip, trailing edge, the shelf that carries the tails
const LEAD = [[0.92, -3.50], [0.98, -3.47], [2.16, -2.18], [2.20, -2.02], [4.80, 0.87], [4.90, 1.05]];
const TRAIL = [[4.90, 1.70], [4.82, 1.93], [2.30, 2.87], [2.235, 3.02], [2.20, 3.50], [2.16, 4.85], [2.085, 5.15]];
const WIDE = (() => {
  const back = line([...LEAD, ...TRAIL].map(([x, z]) => [z, x]));
  return (z) => (z < -3.5 ? FUSE(z)[1] : back(z));
})();
const NOSE_PTS = Array.from({ length: 40 }, (_, i) => { const z = mix(NOSE_Z, -3.5, i / 40); return [FUSE(z)[1], z]; });
const zLead = line([...NOSE_PTS, ...LEAD]), zTrail = line([[0, 5.8], [2.085, 5.6], [2.22, 4.2], [2.30, 2.87], [4.82, 1.93], [4.90, 1.70]]);
const WING_T = line([[0, 0.150], [1.0, 0.150], [2.2, 0.120], [2.6, 0.094], [4.9, 0.026]]);     // half its thickness
/** How a wing's thickness runs from its leading (0) to its trailing edge (1). */
const foil = (c) => { c = clamp(c); return 10 * (0.2969 * Math.sqrt(c) - 0.1260 * c - 0.3516 * c * c + 0.2843 * c * c * c - 0.1036 * c * c * c * c); };
// ── the engines' humps on the top: [z, height over their middle, half width, how softly they melt into the rest]
const HUMP = curve([[-2.6, 0.02, 0.50, 0.30], [-1.6, 0.11, 0.55, 0.32], [-0.6, 0.255, 0.60, 0.32], [0.6, 0.385, 0.625, 0.27], [1.8, 0.480, 0.625, 0.20], [3.0, 0.535, 0.615, 0.14], [4.2, 0.555, 0.590, 0.10], [5.15, 0.548, 0.548, 0.07]]);
/** The plane both skins are measured from: the chine in front, the wings with a slight droop outward. */
const datum = (x, F) => F[2] - 0.150 * Math.pow(clamp((x - 2.05) / 2.85), 1.4);
const slab = (x, z) => WING_T(x) * foil((z - zLead(x)) / Math.max(zTrail(x) - zLead(x), 0.05)) * step(-4.6, -2.6, z);

const COCKPIT = [-4.80, -2.96, 0.270];            // the hole for the pilot: from, to, half width
function top(x, z) {
  const F = FUSE(z), N = HUMP(z), t = x / F[1], e = clamp((WIDE(z) - x) / 0.30);
  let y = soft(F[2] + F[3] * (1 - Math.pow(t, 2.2)), datum(x, F) + slab(x, z), 0.004 + 0.20 * e);
  const u = Math.abs(x - NAC_X) / N[2], hump = -0.04 + (u < 1 ? N[1] * Math.pow(1 - Math.pow(u, 2.35), 0.5) : -2.4 * (u - 1));
  return soft(y, hump, 0.004 + N[3] * e);
}
function belly(x, z) {
  const F = FUSE(z), t = x / F[1], e = clamp((WIDE(z) - x) / 0.30), dt = datum(x, F);
  let y = soft(-F[2] + F[4] * (1 - Math.pow(t, 2.8)), -dt + slab(x, z) * 0.92, 0.004 + 0.14 * e);
  // the side bays: a slim pod for one missile under each wing root
  const b = (z + 1.25) / 3.3, s = (x - 2.46) / 0.185;
  if (b > 0 && b < 1 && Math.abs(s) < 1.6) y = soft(y, -dt + 0.205 * Math.pow(foil(b), 0.8) * (1 - s * s), 0.05);
  return -y;
}

// ── parts: a list of points, each {p, n?, uv, cam, ao, m, h}, and triangles between them ──
const topUV = (x, z) => [Math.abs(x) / SHEET.X * 0.5, 1 - (z - SHEET.Z0) / SHEET.ZL], bellyUV = (x, z) => [0.5 + Math.abs(x) / SHEET.X * 0.5, 1 - (z - SHEET.Z0) / SHEET.ZL];
const planUV = (x, z) => [(x - PLAN.X0) / PLAN.W, 1 - (z - PLAN.Z0) / PLAN.L];
const newPart = () => ({ V: [], I: [] });
const vert = (P, p, uv, cam, m = M.PAINT, h = 0, ao = 1) => { P.V.push({ p, n: null, uv, cam, m, h, ao }); return P.V.length - 1; };
/** Quads between rows of equally many points. Quads with no area are left out; smooth() sees to which side is out. */
function web(P, rows) {
  const area = (a, b, c) => { const A = P.V[a].p, B = P.V[b].p, C = P.V[c].p, ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 1e-7; };
  const tri = (a, b, c) => { if (area(a, b, c)) P.I.push(a, b, c); };
  for (let i = 0; i + 1 < rows.length; i++) {
    const A = rows[i], B = rows[i + 1], n = A.length;
    for (let j = 0; j + 1 < n; j++) {
      const a = A[j], b = A[j + 1], c = B[j + 1], d = B[j];
      // the shorter diagonal, so a ridge is not notched
      const D = (u, v) => { const p = P.V[u].p, q = P.V[v].p; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
      if (D(a, c) <= D(b, d)) { tri(a, b, c); tri(a, c, d); } else { tri(a, b, d); tri(b, c, d); }
    }
  }
  return P;
}
/** Smooth normals over one part: every corner counts by its angle. Points that share a place share a normal.
 *  `out(p)` points roughly away from the jet's inside there: a part whose faces look the other way is turned round. */
function smooth(P, out) {
  if (out) {
    let sum = 0;
    for (let i = 0; i < P.I.length; i += 3) {
      const [a, b, c] = [P.V[P.I[i]].p, P.V[P.I[i + 1]].p, P.V[P.I[i + 2]].p], u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], o = out([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]);
      sum += (u[1] * v[2] - u[2] * v[1]) * o[0] + (u[2] * v[0] - u[0] * v[2]) * o[1] + (u[0] * v[1] - u[1] * v[0]) * o[2];
    }
    if (sum < 0) for (let i = 0; i < P.I.length; i += 3) [P.I[i + 1], P.I[i + 2]] = [P.I[i + 2], P.I[i + 1]];
  }
  const key = (p) => Math.round(p[0] * 4096) + ',' + Math.round(p[1] * 4096) + ',' + Math.round(p[2] * 4096), at = new Map(), S = P.V.map((v) => { const k = key(v.p); let s = at.get(k); if (!s) at.set(k, s = [0, 0, 0]); return s; });
  for (let i = 0; i < P.I.length; i += 3) {
    const v = [P.I[i], P.I[i + 1], P.I[i + 2]], p = v.map((k) => P.V[k].p), e = [0, 1, 2].map((k) => { const a = p[k], b = p[(k + 1) % 3]; return [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; });
    const n = [e[0][1] * e[1][2] - e[0][2] * e[1][1], e[0][2] * e[1][0] - e[0][0] * e[1][2], e[0][0] * e[1][1] - e[0][1] * e[1][0]], l = Math.hypot(...n) || 1, len = e.map((q) => Math.hypot(...q) || 1);
    for (let k = 0; k < 3; k++) {
      const a = e[k], b = e[(k + 2) % 3], w = Math.acos(clamp(-(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (len[k] * len[(k + 2) % 3]), -1, 1)), s = S[v[k]];
      s[0] += n[0] / l * w; s[1] += n[1] / l * w; s[2] += n[2] / l * w;
    }
  }
  P.V.forEach((v, i) => { const s = S[i], l = Math.hypot(...s) || 1; v.n = [s[0] / l, s[1] / l, s[2] / l]; });
  return P;
}
/** The same part on the left side. Its moving surface is the pair's left one; paint is not mirrored. */
function left(P) {
  const Q = newPart();
  for (const v of P.V) Q.V.push({ ...v, p: [-v.p[0], v.p[1], v.p[2]], n: v.n && [-v.n[0], v.n[1], v.n[2]], cam: v.camL || [2 * planUV(0, 0)[0] - v.cam[0], v.cam[1]], h: v.h });
  for (const v of Q.V) if (v.h) v.h -= 1;
  for (let i = 0; i < P.I.length; i += 3) Q.I.push(P.I[i], P.I[i + 2], P.I[i + 1]);
  return Q;
}

/** Which moving surface a point of the wing is part of (the right one of each pair), if any. */
function movesOf(x, z) {
  if (x > 1.0 && x < 2.21 && z < -2.35 + (x - 1.0) * 0.27) return H.LEVCON + 1;
  if (x > 2.36 && x < 3.56 && z > 2.27 - (x - 2.36) * 0.373) return H.FLAP + 1;
  if (x > 3.60 && x < 4.74 && z > 1.80 - (x - 3.60) * 0.373) return H.AILERON + 1;
  return 0;
}

/** The skin: top or belly, right half. Rows at the outline's corners and between them; along a row, points gather where it bends. */
function skin(under, hi) {
  const P = newPart(), f = under ? belly : top, cols = hi ? (under ? 34 : 44) : (under ? 16 : 22), gap = hi ? 0.135 : 0.36;
  const keys = [NOSE_Z, -7.22, -7.08, -6.85, -3.50, -3.47, -2.18, -2.02, 0.87, 1.05, 1.70, 1.93, 2.87, 3.02, 4.85, END_Z], zs = [];
  if (!under) keys.push(COCKPIT[0], COCKPIT[1]);
  keys.sort((a, b) => a - b);
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i], b = keys[i + 1], n = Math.max(1, Math.ceil((b - a) / (a >= 1.93 && a < 2.87 ? gap * 0.5 : gap)));
    for (let k = 0; k < n; k++) zs.push(mix(a, b, k / n));
  }
  zs.push(END_Z);
  const N = 150, X = new Float64Array(N + 1), Y = new Float64Array(N + 1), L = new Float64Array(N + 1), rows = [];
  let U = zs.map((z) => {
    const w = WIDE(z), edge = datum(w, FUSE(z));
    for (let i = 0; i <= N; i++) { const u = i / N; X[i] = w * (u + 0.10 * Math.sin(Math.PI * u) * u); Y[i] = i === N ? edge : f(X[i], z); }
    L[0] = 0;
    for (let i = 1; i <= N; i++) {
      const dx = X[i] - X[i - 1], dy = Y[i] - Y[i - 1], j = Math.min(i, N - 1), k = Math.max(j - 1, 0), bend = Math.abs(Math.atan2(Y[j + 1] - Y[j], X[j + 1] - X[j]) - Math.atan2(Y[j] - Y[k], X[j] - X[k] || 1e-6));
      L[i] = L[i - 1] + Math.hypot(dx, dy) + 0.42 * Math.min(bend, 0.6);
    }
    const row = []; let k = 0;
    for (let j = 0; j < cols; j++) {
      const s = L[N] * j / (cols - 1); while (k < N - 1 && L[k + 1] < s) k++;
      row.push(j === cols - 1 ? 1 : mix(X[k], X[k + 1], clamp((s - L[k]) / (L[k + 1] - L[k] || 1))) / w);
    }
    return row;
  });
  // the points of one row stay in line with those of the next, or the triangles between them twist and it shows as creases
  for (let n = 0; n < 6; n++) U = U.map((u, i) => (i === 0 || i === U.length - 1 ? u : u.map((v, j) => (U[i - 1][j] + 2 * v + U[i + 1][j]) / 4)));
  // one line of points runs along the edge of the hole for the pilot
  let rim = -1;
  if (!under) {
    const m = zs.findIndex((z) => z > (COCKPIT[0] + COCKPIT[1]) / 2), w = WIDE(zs[m]); rim = U[m].reduce((b, u, j) => (Math.abs(u * w - COCKPIT[2]) < Math.abs(U[m][b] * w - COCKPIT[2]) ? j : b), 1);
    U = U.map((u, i) => { const k = step(COCKPIT[0] - 0.7, COCKPIT[0], zs[i]) * step(COCKPIT[1] + 0.7, COCKPIT[1], zs[i]), a = u[rim], b = mix(a, COCKPIT[2] / WIDE(zs[i]), k); return u.map((v, j) => (j <= rim ? v * b / a : b + (v - a) * (1 - b) / (1 - a))); });
  }
  zs.forEach((z, i) => {
    const w = WIDE(z), edge = datum(w, FUSE(z));
    // (paint runs on down a steep side instead of being drawn out along it)
    rows.push(U[i].map((u, j) => { const x = u * w, y = j === cols - 1 ? edge : f(x, z); return vert(P, [x, y, z], (under ? bellyUV : topUV)(x, z), planUV(x, z + (under ? 0.35 : 0) * Math.abs(y)), M.PAINT, movesOf(x, z)); }));
  });
  if (under) web(P, rows);
  else {
    const a = zs.indexOf(COCKPIT[0]), b = zs.indexOf(COCKPIT[1]);
    web(P, rows.slice(0, a + 1)); web(P, rows.slice(a, b + 1).map((r) => r.slice(rim))); web(P, rows.slice(b));
  }
  return smooth(P, () => [0, under ? -1 : 1, 0]);
}
/** The hole itself: walls and a floor, dark. */
function tub() {
  const P = newPart(), rows = [], [a, b, w] = COCKPIT, n = 9;
  const at = (x, y, z, ao) => { const id = vert(P, [x, y, z], [0.985, 0.985], planUV(0, z), M.TRIM, 0, ao); P.V[id].fixed = true; return id; };
  for (let i = 0; i < n; i++) { const z = mix(a, b, i / (n - 1)), y = top(w, z); rows.push([at(w, y, z, 0.5), at(w - 0.012, y - 0.10, z, 0.28), at(w - 0.02, 0.06, z, 0.12), at(0, 0.05, z, 0.12)]); }
  web(P, rows); smooth(P, (p) => [-p[0], 1, 0]);
  const E = newPart();
  for (const z of [a, b]) { const r = [0, 0.5, 1].map((t) => [top(w * t, z), 0.05].map((y, k) => { const id = vert(E, [w * t, y, z], [0.985, 0.985], planUV(0, z), M.TRIM, 0, k ? 0.12 : 0.5); E.V[id].fixed = true; return id; })); web(E, r); }
  smooth(E);
  // (its ends face each other)
  for (let i = 0; i < E.I.length; i += 3) { const v = E.V[E.I[i]], want = v.p[2] < (a + b) / 2 ? 1 : -1, A = E.V[E.I[i]].p, B = E.V[E.I[i + 1]].p, C = E.V[E.I[i + 2]].p, nz = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]); if (nz * want < 0) [E.I[i + 1], E.I[i + 2]] = [E.I[i + 2], E.I[i + 1]]; }
  E.V.forEach((v) => { v.n = [0, 0, v.p[2] < (a + b) / 2 ? 1 : -1]; });
  return [P, left(P), E, left(E)];
}

/** The flat tail between the engines, and the sting it ends in. */
function sting(hi) {
  const out = line([[5.10, 0.99], [5.15, 0.985], [5.30, 0.86], [5.44, 0.50], [5.62, 0.29], [5.80, 0.22]]), parts = [];
  for (const under of [false, true]) {
    const P = newPart(), rows = [], f = under ? belly : top;
    for (const z of [5.10, 5.15, 5.22, 5.30, 5.37, 5.44, 5.53, 5.62, 5.72, 5.80]) {
      const w = out(z), row = [], n = hi ? 9 : 5;
      for (let j = 0; j < n; j++) { const u = j / (n - 1), x = w * u, F = FUSE(z), y0 = f(Math.min(x, 0.94), Math.min(z, 5.15)), k = z < 5.15 ? 1 : 1 - 0.55 * step(5.15, 5.8, z);
        row.push(vert(P, [x, j === n - 1 ? 0 : (y0 * k) * Math.pow(1 - Math.pow(u, 6), 0.7), z], (under ? bellyUV : topUV)(x, z), planUV(x, z))); void F; }
      rows.push(row);
    }
    web(P, rows); smooth(P, () => [0, under ? -1 : 1, 0]); parts.push(P, left(P));
  }
  const C = newPart(), c = [], z = 5.80;          // its blunt end
  const w = out(z), t = top(0, 5.15) * 0.45, b = belly(0, 5.15) * 0.45;
  for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; c.push(vert(C, [Math.cos(a) * w * 0.98, Math.sin(a) > 0 ? Math.sin(a) * t : -Math.sin(a) * b, z], topUV(0, 5.5), planUV(0, 5.5), M.TRIM)); }
  const m = vert(C, [0, 0, z + 0.03], topUV(0, 5.5), planUV(0, 5.5), M.TRIM);
  for (let i = 0; i < 12; i++) C.I.push(m, c[i], c[(i + 1) % 12]);
  parts.push(smooth(C, () => [0, 0, 1]));
  return parts;
}

// ── the engine trunks under the wings: [z, middle x, half width, bottom, how square (2 = round)]
const TRUNK = curve([[-2.62, 1.475, 0.480, -0.830, 7.0], [-1.90, 1.485, 0.525, -0.870, 5.4], [-1.00, 1.500, 0.565, -0.885, 4.4], [0.20, 1.515, 0.600, -0.870, 3.6], [1.50, 1.520, 0.612, -0.830, 3.0], [3.00, 1.520, 0.605, -0.765, 2.5], [4.20, 1.520, 0.582, -0.680, 2.2], [5.15, 1.520, 0.548, -0.588, 2.0]]);
const TRUNK_TOP = line([[-2.62, -0.075], [-1.6, -0.03], [0, -0.02], [5.15, -0.04]]);
/** How far the lip of the intake is raked: its roof reaches forward, its floor and its outer corner hang back. */
const rake = (dx, y, z) => (0.62 * clamp((-0.10 - y) / 0.75) + 0.52 * clamp((dx + 0.48) / 0.96) - 0.50) * (1 - step(-2.62, -1.5, z));
function trunk(hi) {
  const out = newPart(), duct = newPart(), rows = [], inside = [], n = hi ? 30 : 16;
  /** A point of the ring at z: `a` runs from the outer side (0) down and round to the inner side (1); `sh` shrinks it. */
  const ring = (z, a, sh) => {
    const T = TRUNK(z), yt = TRUNK_TOP(z), yb = T[3] + sh, w = T[2] - sh, q = -0.10 + a * (Math.PI + 0.20), c = Math.cos(q), s = Math.sin(q), e = 2 / T[4];
    const dx = Math.sign(c) * Math.pow(Math.abs(c), e) * w, y = yt + (s > 0 ? -(yt - yb) * Math.pow(s, e) : 0.10 - sh);
    return [T[1] + dx, y, z + rake(dx, y, z)];
  };
  const zs = hi ? [-2.62, -2.56, -2.4, -2.15, -1.85, -1.5, -1.1, -0.6, 0, 0.6, 1.2, 1.8, 2.4, 3.0, 3.5, 4.0, 4.4, 4.8, 5.15] : [-2.62, -2.45, -1.9, -1.2, 0, 1.2, 2.4, 3.4, 4.3, 5.15];
  for (const z of zs) {
    const row = []; let run = 0, was = null;
    for (let i = 0; i < n; i++) {
      const p = ring(z, i / (n - 1), 0); if (was) run += Math.hypot(p[0] - was[0], p[1] - was[1]); was = p;
      // the flanks have a strip of the sheet to themselves (skin.js, "flanks"); the floor lies in the belly's plan
      row.push({ p, run });
    }
    const all = run;
    rows.push(row.map(({ p, run }) => vert(out, p, flankUV(p[2], run / all), planUV(2.1 + (run < all / 2 ? run : all - run) * 0.8, p[2]))));
  }
  const axis = (p) => [p[0] - TRUNK(p[2])[1], p[1] - (TRUNK_TOP(p[2]) + TRUNK(p[2])[3]) / 2, 0];
  web(out, rows); smooth(out, axis);
  // the inside: a lip, then a duct that runs back into the dark
  for (const [k, sh, m, ao] of [[0, 0, M.PAINT, 1], [-0.006, 0.012, M.PAINT, 1], [0.03, 0.030, M.DUCT, 0.8], [0.35, 0.045, M.DUCT, 0.42], [0.8, 0.07, M.DUCT, 0.16], [1.5, 0.13, M.VOID, 0.05]]) {
    const row = [], z = -2.62 + k;
    for (let i = 0; i <= n; i++) {              // (a whole ring here: it has a roof)
      const a = i / n; let p;
      if (a < 0.72) p = ring(z, a / 0.72, sh); else { const t = (a - 0.72) / 0.28, A = ring(z, 1, sh), B = ring(z, 0, sh); p = [mix(A[0], B[0], t), mix(A[1], B[1], t), mix(A[2], B[2], t)]; }
      if (k > 0 || k < 0) p[2] = p[2] - rake(p[0] - TRUNK(z)[1], p[1], z) + rake(p[0] - TRUNK(-2.62)[1], p[1], -2.62) * (1 - 0.5 * clamp(k));
      const id = vert(duct, p, [0.985, 0.985], planUV(1.5, -2), m, 0, ao); duct.V[id].fixed = true; row.push(id);
    }
    inside.push(row);
  }
  web(duct, inside); smooth(duct, (p) => axis(p).map((v) => -v));
  const end = newPart(), row = inside[inside.length - 1].map((i) => vert(end, duct.V[i].p, [0.985, 0.985], planUV(1.5, -2), M.VOID, 0, 0.02)), c = [0, 0, 0];
  for (const i of row) for (let k = 0; k < 3; k++) c[k] += end.V[i].p[k] / row.length;
  const m = vert(end, c, [0.985, 0.985], planUV(1.5, -2), M.VOID, 0, 0.02); end.V.forEach((v) => { v.fixed = true; });
  for (let i = 0; i + 1 < row.length; i++) end.I.push(m, row[i], row[i + 1]);
  smooth(end, () => [0, 0, -1]);
  return [out, left(out), duct, left(duct), end, left(end)];
}
/** The strip for the engine trunks: along them down the sheet's empty front corner of the belly, round them across. */
const FLANK = { u0: 0.655, u1: 0.985, v0: 0.745, v1: 0.965 };
const flankUV = (z, a) => [mix(FLANK.u0, FLANK.u1, clamp((z + 3.3) / 8.5)), mix(FLANK.v1, FLANK.v0, a)];

/** A thin wing: `at(s)` gives the leading and trailing edge of the section s (0 root … 1 tip), `thick(s)` half its thickness, `map` where a point (chord c, side ±1, height t) goes. */
function wing(at, thick, spans, chords, map, paint, h, side1, tipward) {
  const P = newPart(), rows = [], tip = [];
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i], [a, b] = at(s), row = [];
    for (let k = 0; k < chords.length * 2 - 1; k++) {
      const side = k < chords.length ? 1 : -1, c = chords[k < chords.length ? chords.length - 1 - k : k - chords.length + 1], t = thick(s) * foil(c) * side;
      const { p, uv, cam, camL } = paint(s, mix(a, b, c), side), id = vert(P, map(s, mix(a, b, c), t), uv, cam, M.PAINT, h); P.V[id].camL = camL; void p; row.push(id);
    }
    rows.push(row); tip.push(row);
  }
  web(P, rows); smooth(P);
  // (one side of the first section tells which way is out)
  { const v = P.V[rows[1][1]], o = side1; if (v.n[0] * o[0] + v.n[1] * o[1] + v.n[2] * o[2] < 0) { for (let i = 0; i < P.I.length; i += 3) [P.I[i + 1], P.I[i + 2]] = [P.I[i + 2], P.I[i + 1]]; smooth(P); } }
  // the edges stay sharp: only the leading edge is round
  const cap = newPart(), last = tip[tip.length - 1], n = chords.length, r = last.map((i) => { const v = P.V[i], id = vert(cap, v.p.slice(), v.uv, v.cam, M.PAINT, h); cap.V[id].camL = v.camL; return id; });
  for (let k = 0; k + 1 < n; k++) { const a = r[k], b = r[k + 1], c = r[2 * n - 3 - k] , d = r[2 * n - 2 - k]; if (k < n - 1) cap.I.push(a, b, d, b, c, d); }
  smooth(cap, () => tipward);
  return [P, cap];
}
const CHORD_HI = [0, 0.004, 0.015, 0.04, 0.09, 0.18, 0.32, 0.5, 0.7, 0.88, 1], CHORD_LO = [0, 0.02, 0.10, 0.35, 0.7, 1];
const span = (n) => Array.from({ length: n }, (_, i) => i / (n - 1));

// ── fins: they stand on the shelves beside the engines, lean out by 26°, and turn as a whole on a fixed stub
const FIN = { x: 1.80, y: 0.40, lean: 0.4538, root: [2.36, 4.72], tip: [3.86, 4.80], h: 1.62 };
/** Where the fin lies on both sheets: its own corner of each. `c` along z, `s` up it. On the paint sheet the right corner holds
 *  the faces seen from the right (the nose to their right), the left corner those seen from the left. */
const finUV = (z, s) => [0.150 + (s * FIN.h + 0.25) / 2.05 * 0.33, 0.985 - (z - 1.55) / 3.4 * 0.235];
const finCam = (z, s, right) => { const k = (z - 1.55) / 3.4; return [right ? 0.985 - k * 0.30 : 0.015 + k * 0.30, 0.735 + (s * FIN.h + 0.25) / 2.05 * 0.235]; };
function fins(hi) {
  const c = Math.cos(FIN.lean), s = Math.sin(FIN.lean), out = [], ch = hi ? CHORD_HI : CHORD_LO;
  const put = (up, z, t) => [FIN.x + up * s + t * c, FIN.y + up * c - t * s, z];
  const paint = (q, z, side, up) => ({ uv: finUV(z, up), cam: finCam(z, up, side > 0), camL: finCam(z, up, side < 0) });
  // the fin itself
  const at = (q) => { const k = q; return q > 0.985 ? [mix(FIN.root[0], FIN.tip[0], 0.985) + (k - 0.985) * 9, FIN.tip[1] - (k - 0.985) * 4] : [mix(FIN.root[0], FIN.tip[0], k), mix(FIN.root[1], FIN.tip[1], k)]; };
  out.push(...wing(at, (q) => 0.058 - 0.030 * q, [...span(hi ? 9 : 4).map((v) => v * 0.985), 1], ch, (q, z, t) => put(0.17 + q * (FIN.h - 0.17), z, t), (q, z, side) => paint(q, z, side, (0.17 + q * (FIN.h - 0.17)) / FIN.h), H.FIN + 1, [c, -s, 0], [s, c, 0]));
  // the stub it turns on, thicker, with a scoop in its nose
  out.push(...wing((q) => [mix(1.72, 1.98, q), mix(5.02, 4.86, q)], (q) => 0.115 - 0.030 * q, [0, 0.5, 1], ch, (q, z, t) => put(-0.30 + q * 0.455, z, t), (q, z, side) => paint(q, z, side, (-0.25 + q * 0.40) / FIN.h), 0, [c, -s, 0], [s, c, 0]));
  return [...out, ...out.map(left)];
}
// ── tailplanes: thin wings beside the engines, each turning as a whole
const TAILP = { root: [3.10, 5.58], tip: [5.02, 5.42], x0: 2.10, x1: 3.82 };
function tails(hi) {
  const at = (q) => (q > 0.985 ? [mix(TAILP.root[0], TAILP.tip[0], 0.985) + (q - 0.985) * 5, TAILP.tip[1] - (q - 0.985) * 3] : [mix(TAILP.root[0], TAILP.tip[0], q), mix(TAILP.root[1], TAILP.tip[1], q)]);
  const x = (q) => mix(TAILP.x0, TAILP.x1, q);
  const out = wing(at, (q) => 0.066 - 0.042 * q, [...span(hi ? 8 : 4).map((v) => v * 0.985), 1], hi ? CHORD_HI : CHORD_LO, (q, z, t) => [x(q), -0.035 - 0.03 * q + t, z], (q, z, side) => ({ uv: (side > 0 ? topUV : bellyUV)(x(q), z), cam: planUV(x(q), z) }), H.TAIL + 1, [0, 1, 0], [1, 0, 0]);
  return [...out, ...out.map(left)];
}

// ── nozzles: flaps of burnt steel that close in toward the mouth, each a plate of its own with a dark gap beside it.
//    The mouth is where fx/burner.js has its lid (z 5.835, radius 0.402): notches at 5.64, points at 5.98.
const FLAPS = 14;
function nozzle(hi) {
  const P = newPart(), Q = newPart(), n = FLAPS, sub = hi ? 5 : 3, yaw = -0.05, cy = Math.cos(yaw), sy = Math.sin(yaw);
  const put = (r, a, z) => { const x = Math.cos(a) * r, y = Math.sin(a) * r; return [NAC_X + x * cy + z * sy, -0.04 + y, 5.22 - x * sy + z * cy]; };
  const prof = curve([[-0.10, 0.532], [0.0, 0.536], [0.05, 0.530], [0.22, 0.508], [0.45, 0.462], [0.66, 0.425], [0.76, 0.410]]);
  for (let k = 0; k < n; k++) {
    // (its middle runs to a point, the gaps beside it end in the notches)
    const mid = k / n * Math.PI * 2, half = Math.PI / n, rows = [];
    for (const v of [0, 0.12, 0.2, 0.45, 0.7, 0.88, 1]) {
      const row = [];
      for (let i = 0; i < sub; i++) {
        const u = i / (sub - 1) * 2 - 1, end = mix(0.76, 0.42, Math.abs(u)), z = mix(-0.10, end, v), edge = Math.abs(u) > 0.99 ? 1 : 0;
        const r = prof(z)[1] - (z > 0.0 ? 0.020 * edge + 0.006 * u * u : 0);
        row.push(vert(P, put(r, mid + u * half * 1.004, z), [0.01 + 0.09 * (0.5 + 0.5 * u), 0.03 + 0.10 * v], planUV(0, 5.5), M.NOZZLE, 0, 1));
      }
      rows.push(row);
    }
    web(P, rows);
    // the inner side of its point, seen from behind
    const a = put(0.402, mid, 0.755), b = put(0.440, mid + half, 0.418), c = put(0.440, mid - half, 0.418), ids = [a, b, c].map((p) => vert(Q, p, [0.05, 0.05], planUV(0, 5.5), M.NOZZLE, 0, 0.45));
    Q.I.push(ids[0], ids[1], ids[2]);
  }
  const spoke = (p) => [p[0] - NAC_X, p[1] + 0.04, 0];
  smooth(P, spoke); smooth(Q, (p) => spoke(p).map((v) => -v));
  // the ring the flaps hang on closes the end of the trunk
  const R = newPart(), a = [], b = [], m = hi ? 28 : 14;
  for (let i = 0; i <= m; i++) { const q = i / m * Math.PI * 2; a.push(vert(R, put(0.560, q, -0.075), [0.05, 0.05], planUV(0, 5.5), M.TRIM, 0, 0.5)); b.push(vert(R, put(0.40, q, -0.06), [0.05, 0.05], planUV(0, 5.5), M.VOID, 0, 0.3)); }
  web(R, [a, b]); smooth(R, () => [0, 0, 1]);
  // (what is seen of a cold engine: dark. burner.js puts its lid before it)
  const C = newPart(), rim = [], hub = vert(C, put(0, 0, 0.40), [0.05, 0.05], planUV(0, 5.5), M.VOID, 0, 0.2); for (let i = 0; i <= m; i++) rim.push(vert(C, put(0.455, i / m * Math.PI * 2, 0.42), [0.05, 0.05], planUV(0, 5.5), M.VOID, 0, 0.3)); for (let i = 0; i < m; i++) C.I.push(hub, rim[i], rim[i + 1]); smooth(C, () => [0, 0, 1]);
  const all = [P, Q, R, C];
  return [...all, ...all.map(left)];
}

// ── the canopy: a frame, two panes, and a man under them
const GLASS = curve([[-5.10, 0.030, 0.000], [-5.00, 0.115, 0.050], [-4.80, 0.205, 0.140], [-4.50, 0.285, 0.265], [-4.15, 0.335, 0.375], [-3.80, 0.352, 0.428], [-3.40, 0.345, 0.425], [-3.05, 0.315, 0.370], [-2.75, 0.262, 0.270], [-2.50, 0.190, 0.150], [-2.36, 0.120, 0.060], [-2.30, 0.060, 0.000]]);
const hood = (z, a, out = 0) => { const G = GLASS(z), x = Math.cos(a) * (G[1] + out), s = Math.sin(a), base = top0(G[1], z) - 0.018; return [x, base + (G[2] + 0.018 + out) * Math.pow(Math.max(s, 0), 0.86), z]; };
/** The top without the pit: what the canopy sits on. */
const top0 = (x, z) => { const F = FUSE(z); return F[2] + F[3] * (1 - Math.pow(x / F[1], 2.2)); };
function cockpit(hi) {
  const parts = [], glass = newPart(), n = hi ? 21 : 11, zs = hi ? [-5.10, -5.05, -5.0, -4.9, -4.8, -4.65, -4.5, -4.35, -4.2, -4.0, -3.8, -3.6, -3.4, -3.2, -3.05, -2.9, -2.75, -2.62, -2.5, -2.42, -2.36, -2.30] : [-5.10, -5.0, -4.8, -4.5, -4.15, -3.8, -3.4, -3.05, -2.75, -2.5, -2.30];
  web(glass, zs.map((z) => Array.from({ length: n }, (_, i) => vert(glass, hood(z, i / (n - 1) * Math.PI), [i / (n - 1), (z + 5.1) / 2.8], [0, 0]))));
  const up = (p) => [p[0], p[1] - 0.25, 0];
  smooth(glass, up);
  /** A band over the glass: frames and sills. */
  const band = (path, w, lift) => { const B = newPart(); web(B, path.map(([z, a, dz, da]) => [-1, -0.8, 0.8, 1].map((s) => vert(B, hood(z + dz * s * w, a + da * s * w, Math.abs(s) > 0.9 ? -0.006 : lift), topUV(0.3, z), planUV(0, z), M.TRIM)))); return smooth(B, up); };
  const m = hi ? 17 : 9;
  parts.push(band(Array.from({ length: m }, (_, i) => { const a = i / (m - 1) * Math.PI; return [-4.36 + 0.20 * Math.pow(Math.abs(Math.cos(a)), 2), a, 1, 0]; }), 0.030, 0.012));          // the bow behind the windscreen
  for (const s of [0, 1]) parts.push(band(zs.filter((z) => z >= -5.0 && z <= -2.42).map((z) => [z, s ? Math.PI - 0.055 : 0.055, 0, 0.055]), 1, 0.010));
  // seat, pilot, the hood over the instruments
  const ball = (x, y, z, rx, ry, rz, mat, u = hi ? 14 : 8, v = hi ? 10 : 6) => { const B = newPart(); web(B, Array.from({ length: v + 1 }, (_, i) => { const f = i / v * Math.PI; return Array.from({ length: u + 1 }, (_, j) => { const a = j / u * Math.PI * 2; vert(B, [x + Math.sin(f) * Math.cos(a) * rx, y + Math.cos(f) * ry, z + Math.sin(f) * Math.sin(a) * rz], [0.05, 0.05], planUV(0, 0), mat, 0, 0.75); B.V[B.V.length - 1].fixed = true; return B.V.length - 1; }); })); return smooth(B, (p) => [p[0] - x, p[1] - y, p[2] - z]); };
  const box = (x, y, z, sx, sy, sz, tilt, mat, ao = 0.6) => { const g = new THREE.BoxGeometry(sx, sy, sz).rotateX(tilt).translate(x, y, z), B = newPart(), p = g.attributes.position; for (let i = 0; i < p.count; i++) vert(B, [p.getX(i), p.getY(i), p.getZ(i)], [0.05, 0.05], planUV(0, 0), mat, 0, ao); B.V.forEach((v) => { v.fixed = true; }); B.I.push(...g.index.array); B.V.forEach((v, i) => { v.n = [g.attributes.normal.getX(i), g.attributes.normal.getY(i), g.attributes.normal.getZ(i)]; }); g.dispose(); return B; };
  parts.push(box(0, 0.44, -3.36, 0.26, 0.56, 0.10, -0.24, M.SEAT), box(0, 0.665, -3.36, 0.20, 0.17, 0.11, -0.24, M.SEAT, 0.9), box(0, 0.27, -3.66, 0.26, 0.10, 0.46, 0.05, M.SEAT));
  for (const s of [-1, 1]) parts.push(box(s * 0.105, 0.70, -3.42, 0.03, 0.14, 0.14, -0.24, M.TRIM, 0.9));
  parts.push(ball(0, 0.655, -3.56, 0.086, 0.098, 0.106, M.HELMET), ball(0, 0.642, -3.582, 0.0885, 0.056, 0.100, M.LENS), ball(0, 0.578, -3.632, 0.044, 0.044, 0.052, M.TRIM, 8, 6), ball(0, 0.440, -3.55, 0.190, 0.120, 0.105, M.SUIT), box(0, 0.30, -3.60, 0.26, 0.26, 0.16, 0, M.SUIT));
  for (const s of [-1, 1]) parts.push(ball(s * 0.175, 0.34, -3.70, 0.052, 0.060, 0.170, M.SUIT, 8, 6));
  parts.push(box(0, 0.385, -4.42, 0.40, 0.09, 0.34, 0.16, M.TRIM, 0.9), box(0, 0.45, -4.36, 0.15, 0.10, 0.16, 0.1, M.TRIM, 0.9));
  const hud = newPart(); web(hud, [0, 1].map((i) => [0, 1].map((j) => vert(hud, [(j - 0.5) * 0.15, 0.50 + i * 0.14, -4.34 + i * 0.07], [0.5, 0.5], [0, 0])))); hud.I.push(...hud.I.slice().reverse()); smooth(hud); hud.V.forEach((v) => { v.n = [0, 0.4, 0.9]; });
  // the eye in front of the windscreen, the warning lens behind the canopy, the probe on the nose
  parts.push(ball(0.155, top0(0.155, -5.32) + 0.030, -5.32, 0.082, 0.082, 0.092, M.LENS), ball(0.155, top0(0.155, -5.2) - 0.012, -5.20, 0.105, 0.080, 0.170, M.PAINT), ball(0, top0(0, -2.02) + 0.02, -2.02, 0.075, 0.060, 0.085, M.LENS, 10, 6));
  const rod = newPart(), rr = [[-8.02, 0.004], [-8.0, 0.010], [-7.62, 0.013], [-7.58, 0.020], [-7.22, 0.030]].map(([z, r]) => Array.from({ length: 9 }, (_, i) => { const a = i / 8 * Math.PI * 2; return vert(rod, [Math.cos(a) * r, -0.17 + Math.sin(a) * r, z], [0.05, 0.05], planUV(0, -7), M.TRIM); }));
  web(rod, rr); parts.push(smooth(rod, (p) => [p[0], p[1] + 0.17, 0]));
  return { parts, glass: [glass, hud] };
}

// ── the wheels: down on the deck, folded away in the air (skin.js turns them round their tops, then shrinks them to nothing)
function gear(hi) {
  const out = [], n = hi ? 14 : 8;
  const put = (P, p, m, h) => { const id = vert(P, p, [0.985, 0.985], planUV(0, 0), m, h); return id; };
  /** A strut from a to b. */
  const strut = (a, b, ra, rb, m, h) => {
    const P = newPart(), d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d), z = d.map((v) => v / l), t = Math.abs(z[0]) < 0.8 ? [1, 0, 0] : [0, 0, 1], k = z[0] * t[0] + z[1] * t[1] + z[2] * t[2];
    let x = t.map((v, i) => v - z[i] * k); const xl = Math.hypot(...x); x = x.map((v) => v / xl); const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    web(P, [[a, ra], [b, rb]].map(([c, r]) => Array.from({ length: 9 }, (_, i) => { const q = i / 8 * Math.PI * 2; return put(P, [0, 1, 2].map((e) => c[e] + (x[e] * Math.cos(q) + y[e] * Math.sin(q)) * r), m, h); })));
    out.push(smooth(P, (p) => { const s = (p[0] - a[0]) * z[0] + (p[1] - a[1]) * z[1] + (p[2] - a[2]) * z[2]; return [p[0] - a[0] - z[0] * s, p[1] - a[1] - z[1] * s, p[2] - a[2] - z[2] * s]; }));
  };
  /** A wheel on an axle along x: rubber with round shoulders, a pale hub set into it. */
  const wheel = (x, y, z, r, w, h) => {
    for (const [prof, m] of [[[[-1, 0.62], [-1, 0.84], [-0.72, 0.97], [0, 1], [0.72, 0.97], [1, 0.84], [1, 0.62]], M.VOID], [[[-0.55, 0], [-0.72, 0.30], [-0.92, 0.62]], M.STRUT], [[[0.55, 0], [0.72, 0.30], [0.92, 0.62]], M.STRUT]]) {
      const P = newPart(), side = prof[0][0] < 0 ? -1 : 1;
      web(P, prof.map(([a, b]) => Array.from({ length: n + 1 }, (_, i) => { const q = i / n * Math.PI * 2; return put(P, [x + a * w, y + Math.cos(q) * b * r, z + Math.sin(q) * b * r], m === M.VOID ? M.TRIM : m, h); })));
      out.push(smooth(P, m === M.VOID ? (p) => [0, p[1] - y, p[2] - z] : () => [side, 0, 0]));
    }
  };
  /** A door: a thin plate, painted outside. */
  const plate = (Q, h) => { const P = newPart(), a = Q.map((p) => put(P, p, M.PAINT, h)); P.I.push(a[0], a[1], a[2], a[0], a[2], a[3]); const R = newPart(), b = Q.map((p) => put(R, p, M.STRUT, h)); R.I.push(b[0], b[2], b[1], b[0], b[3], b[2]); P.V.forEach((v) => { v.uv = bellyUV(1.9, 0); }); out.push(smooth(P), smooth(R)); };
  const g = GROUND, r = 0.355, w = [1.88, g + r, 1.02];
  strut([1.62, -0.70, 0.80], [1.70, -1.18, 0.86], 0.085, 0.075, M.STRUT, H.WHEEL + 1); strut([1.70, -1.14, 0.86], [1.735, -1.60, 0.95], 0.050, 0.050, M.STRUT, H.WHEEL + 1);
  strut([1.70, -1.56, 0.95], [w[0], w[1], w[2]], 0.055, 0.045, M.STRUT, H.WHEEL + 1); strut([1.60, -0.80, 1.55], [1.72, -1.28, 0.93], 0.035, 0.035, M.STRUT, H.WHEEL + 1); wheel(w[0], w[1], w[2], r, 0.115, H.WHEEL + 1);
  plate([[1.98, -0.62, 0.30], [1.98, -0.62, 1.55], [2.10, -1.22, 1.50], [2.10, -1.22, 0.38]], H.WHEEL + 1);
  const R = out.splice(0), nr = 0.215;
  strut([0, -0.38, -3.92], [0, -1.05, -3.86], 0.075, 0.065, M.STRUT, H.NOSE); strut([0, -1.02, -3.86], [0, g + nr + 0.06, -3.80], 0.042, 0.042, M.STRUT, H.NOSE); strut([0, -0.36, -3.25], [0, -1.02, -3.84], 0.032, 0.032, M.STRUT, H.NOSE);
  strut([-0.15, g + nr, -3.74], [0.15, g + nr, -3.74], 0.035, 0.035, M.STRUT, H.NOSE); strut([0, g + nr + 0.12, -3.82], [0, g + nr, -3.74], 0.045, 0.045, M.STRUT, H.NOSE);
  for (const s of [-1, 1]) { wheel(s * 0.135, g + nr, -3.74, nr, 0.060, H.NOSE); plate(s > 0 ? [[0.20, -0.36, -4.5], [0.20, -0.36, -3.5], [0.30, -0.78, -3.5], [0.30, -0.78, -4.4]] : [[-0.20, -0.36, -3.5], [-0.20, -0.36, -4.5], [-0.30, -0.78, -4.4], [-0.30, -0.78, -3.5]], H.NOSE); }
  return [...R, ...R.map(left), ...out];
}

/** How much sky each point sees. The whole is filled in as small cubes (`B`: how large h, from where X0 Y0 Z0, how many nx ny nz;
 *  symmetric in x), blurred to coarser and coarser ones, and every point looks out along a few cones: near it in the fine
 *  cubes, farther off in the coarse. `column(|x|, z)` = [bottom, top] of the skin there, `more(|x|, y, z)` = the parts beside it. */
function shade(parts, B, column, more) {
  const { h, X0, Y0, Z0, nx, ny, nz } = B, K = h / 0.115, L = [new Float32Array(nx * ny * nz)], S = [[nx, ny, nz, h]];
  for (let k = 0; k < nz; k++) for (let i = nx >> 1; i < nx; i++) {
    const z = Z0 + (k + 0.5) * h, ax = Math.abs(X0 + (i + 0.5) * h), [b, t] = column(ax, z);
    for (let j = 0; j < ny; j++) {
      const y = Y0 + (j + 0.5) * h; let v = clamp((t - y) / h + 0.5) * clamp((y - b) / h + 0.5);
      if (v < 1) v = Math.max(v, more(ax, y, z));
      L[0][(k * ny + j) * nx + i] = L[0][(k * ny + j) * nx + nx - 1 - i] = v;
    }
  }
  for (let l = 1; l < 4; l++) {
    const [ax, ay, az, ah] = S[l - 1], A = L[l - 1], bx = ax >> 1, by = ay >> 1, bz = az >> 1, B = new Float32Array(bx * by * bz);
    for (let k = 0; k < bz; k++) for (let j = 0; j < by; j++) for (let i = 0; i < bx; i++) { let s = 0; for (let c = 0; c < 8; c++) s += A[((k * 2 + (c >> 2)) * ay + j * 2 + (c >> 1 & 1)) * ax + i * 2 + (c & 1)]; B[(k * by + j) * bx + i] = s / 8; }
    L.push(B); S.push([bx, by, bz, ah * 2]);
  }
  const see = (l, x, y, z) => {
    const [sx, sy, sz, q] = S[l], A = L[l], fx = (x - X0) / q - 0.5, fy = (y - Y0) / q - 0.5, fz = (z - Z0) / q - 0.5, i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    if (i < 0 || j < 0 || k < 0 || i >= sx - 1 || j >= sy - 1 || k >= sz - 1) return 0;
    const u = fx - i, v = fy - j, w = fz - k, o = (k * sy + j) * sx + i, e = sx, f = sx * sy;
    return ((A[o] * (1 - u) + A[o + 1] * u) * (1 - v) + (A[o + e] * (1 - u) + A[o + e + 1] * u) * v) * (1 - w) + ((A[o + f] * (1 - u) + A[o + f + 1] * u) * (1 - v) + (A[o + f + e] * (1 - u) + A[o + f + e + 1] * u) * v) * w;
  };
  const seen = new Map();
  for (const P of parts) for (const v of P.V) {
    if (v.fixed) continue;
    const key = v.p.map((q) => Math.round(q * 200 / K)).join() + v.n.map((q) => Math.round(q * 4)).join(); let a = seen.get(key);
    if (a === undefined) {
      const n = v.n, t = Math.abs(n[1]) < 0.9 ? [n[2], 0, -n[0]] : [0, -n[2], n[1]], tl = Math.hypot(...t) || 1, T = t.map((q) => q / tl), B = [n[1] * T[2] - n[2] * T[1], n[2] * T[0] - n[0] * T[2], n[0] * T[1] - n[1] * T[0]];
      let sum = 0, all = 0;
      for (let c = 0; c < 7; c++) {
        const an = c / 6 * Math.PI * 2, k = c === 6 ? 0 : 1.15, w = c === 6 ? 1 : 0.72, d = [0, 1, 2].map((q) => n[q] + k * (Math.cos(an) * T[q] + Math.sin(an) * B[q])), dl = Math.hypot(...d); let open = 1;
        for (const [l, q] of [[0, 0.17], [1, 0.38], [2, 0.80], [3, 1.60]]) { const s = q * K, e = 0.05 * K; open *= 1 - Math.min(1, 1.15 * see(l, v.p[0] + n[0] * e + d[0] / dl * s, v.p[1] + n[1] * e + d[1] / dl * s, v.p[2] + n[2] * e + d[2] / dl * s)); }
        sum += w * open; all += w;
      }
      seen.set(key, a = sum / all);
    }
    v.ao *= clamp(0.06 + 1.02 * a);
  }
}
/** The jet as shade() wants it. */
const JET_BOX = { h: 0.115, X0: -5.06, Y0: -1.38, Z0: -7.76, nx: 88, ny: 32, nz: 122 };
const jetColumn = (x, z) => (z > NOSE_Z && z < 5.6 && x < WIDE(Math.min(z, END_Z - 0.01)) && (z < END_Z || x < 0.95) ? [belly(x, Math.min(z, END_Z)), top(x, Math.min(z, END_Z))] : [9, -9]);
const FIN_C = Math.cos(FIN.lean), FIN_S = Math.sin(FIN.lean);
function jetMore(x, y, z) {
  if (z > -2.3 && z < END_Z) { const T = TRUNK(z), yt = TRUNK_TOP(z), dx = Math.abs(x - T[1]) / T[2], dy = y > yt ? (y - yt) / 0.1 : (yt - y) / (yt - T[3]); if (Math.pow(dx, T[4]) + Math.pow(dy, T[4]) < 1) return 1; }
  if (z > 5.1 && z < 5.9 && Math.hypot(x - NAC_X, y + 0.04) < 0.5) return 1;
  let v = 0;
  const up = (x - FIN.x) * FIN_S + (y - FIN.y) * FIN_C, off = Math.abs((x - FIN.x) * FIN_C - (y - FIN.y) * FIN_S);
  if (up > -0.2 && up < FIN.h && off < 0.10) { const q = clamp(up / FIN.h); if (z > mix(FIN.root[0], FIN.tip[0], q) && z < mix(FIN.root[1], FIN.tip[1], q)) v = 0.75; }
  const q = (x - TAILP.x0) / (TAILP.x1 - TAILP.x0); if (q > 0 && q < 1 && Math.abs(y + 0.04) < 0.07 && z > mix(TAILP.root[0], TAILP.tip[0], q) && z < mix(TAILP.root[1], TAILP.tip[1], q)) v = Math.max(v, 0.7);
  return v;
}

/** All parts of one kind in one geometry. `ball` = its bounding sphere, `k` = how much larger to make it. */
function pack(parts, ball = null, k = 1) {
  let n = 0, m = 0; for (const P of parts) { n += P.V.length; m += P.I.length; }
  const p = new Float32Array(n * 3), nr = new Float32Array(n * 3), uv = new Float32Array(n * 2), cam = new Float32Array(n * 2), att = new Uint8Array(n * 4), I = n > 65535 ? new Uint32Array(m) : new Uint16Array(m);
  let o = 0, q = 0;
  for (const P of parts) {
    P.V.forEach((v, i) => { const e = o + i; for (let c = 0; c < 3; c++) p[e * 3 + c] = v.p[c] * k; nr.set(v.n, e * 3); uv.set(v.uv, e * 2); cam.set(v.cam, e * 2); att[e * 4] = Math.round(clamp(v.ao) * 255); att[e * 4 + 1] = v.m; att[e * 4 + 2] = v.h; });
    for (const i of P.I) I[q++] = o + i;
    o += P.V.length;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nr, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('aCam', new THREE.BufferAttribute(cam, 2)); g.setAttribute('aAtt', new THREE.BufferAttribute(att, 4));
  g.setIndex(new THREE.BufferAttribute(I, 1));
  if (ball) g.boundingSphere = ball; else g.computeBoundingSphere();
  return g;
}

/** The whole jet: { skin, glass }. `hi` for one that fills the screen, else for one of many. */
function buildAirframe(hi) {
  const T = skin(false, hi), B = skin(true, hi), pit = cockpit(hi);
  const parts = [T, left(T), B, left(B), ...tub(), ...sting(hi), ...trunk(hi), ...fins(hi), ...tails(hi), ...nozzle(hi), ...pit.parts, ...gear(hi)];
  shade(parts, JET_BOX, jetColumn, jetMore);
  const ball = () => new THREE.Sphere(new THREE.Vector3(0, 0, -0.7), 8.2);
  return { skin: pack(parts, ball()), glass: pack(pit.glass, ball()) };
}

// (the last ones, in small letters, are the tools it is made with: enemies/bomber.js builds the bomber with them)
export {
  CHORD_HI,
  COCKPIT,
  END_Z,
  FIN,
  FLANK,
  FLAPS,
  H,
  LIFT,
  M,
  NOSE_Z,
  PLAN,
  SHEET,
  TAILP,
  WIDE,
  belly,
  buildAirframe,
  clamp,
  curve,
  finCam,
  finUV,
  foil,
  line,
  mix,
  newPart,
  pack,
  shade,
  smooth,
  soft,
  span,
  step,
  top,
  vert,
  web,
  wing,
};
