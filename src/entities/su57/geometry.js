// VAPOR STRIKE — src/entities/su57/geometry.js

import * as THREE from 'three';
import { _clamp01 } from './shared.js';

// ══════════════════════════════════════════════════════════════
// SECTION: Su-57 — GEOMETRY HELPERS (loft, plates, fins, nozzle, merge)
// ══════════════════════════════════════════════════════════════

// sections: arrays of [x,y,z], equal point counts, ordered CCW in XY and by
// increasing z, which makes the generated normals face outward.
function loft(sections, capStart, capEnd) {
  const N = sections.length, M = sections[0].length;
  const pos = new Float32Array(N * M * 3), idx = [];
  for (let i = 0, k = 0; i < N; i++) for (let j = 0; j < M; j++) {
    const p = sections[i][j];
    pos[k++] = p[0]; pos[k++] = p[1]; pos[k++] = p[2];
  }
  for (let i = 0; i < N - 1; i++) for (let j = 0; j < M; j++) {
    const j2 = (j + 1) % M, a = i * M + j, b = i * M + j2, c = (i + 1) * M + j2, d = (i + 1) * M + j;
    idx.push(a, b, c, a, c, d);
  }
  if (capStart) for (let j = 1; j < M - 1; j++) idx.push(0, j + 1, j);
  if (capEnd) { const o = (N - 1) * M; for (let j = 1; j < M - 1; j++) idx.push(o, o + j, o + j + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// Cross-section profiles. 'diamond' = chined (hard side edge at y≈0) — the
// Su-57 forebody. 'round' = soft box (nacelles, bulges, spine, canopy).
// 'caret' = flat-roofed raked trapezoid — the intake ducts.
function sec(kind, z, cx, yc, w, ht, hb) {
  const P = kind === 'diamond'
    ? [[0, ht], [-0.50 * w, 0.58 * ht], [-w, 0.03 * ht], [-0.56 * w, -0.62 * hb],
       [0, -hb], [0.56 * w, -0.62 * hb], [w, 0.03 * ht], [0.50 * w, 0.58 * ht]]
    : kind === 'caret'
    ? [[0, ht], [-w, ht], [-0.80 * w, -0.55 * hb], [-0.62 * w, -hb],
       [0, -hb], [0.62 * w, -hb], [0.80 * w, -0.55 * hb], [w, ht]]
    : [[0, ht], [-0.60 * w, 0.90 * ht], [-w, 0.30 * ht], [-w, -0.30 * hb], [-0.60 * w, -0.90 * hb],
       [0, -hb], [0.60 * w, -0.90 * hb], [w, -0.30 * hb], [w, 0.30 * ht], [0.60 * w, 0.90 * ht]];
  const out = new Array(P.length);
  for (let i = 0; i < P.length; i++) out[i] = [cx + P[i][0], yc + P[i][1], z];
  return out;
}

// station table [z, yCentre, halfWidth, up, down] -> sections, decimated when low
function stations(kind, rows, cx, step) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    if (step > 1 && i % step !== 0 && i !== rows.length - 1) continue;
    const r = rows[i];
    out.push(sec(kind, r[0], cx, r[1], r[2], r[3], r[4]));
  }
  return out;
}

// ── planform: the whole silhouette as one traced half-outline (x, z) ──
// Nose -Z, tail +Z. Straight chine wedge -> LERX flare over the intakes ->
// ~49° straight wing LE -> clipped tip -> wing TE -> nacelle shelf -> tail sting.
const PLAN_HALF = [
  [0.00, -6.00], [0.18, -5.70], [0.38, -5.18], [0.60, -4.52], [0.80, -3.84],
  [1.15, -3.30],                                    // forebody chine
  [1.62, -2.95], [2.00, -2.55], [2.24, -2.20],      // LERX flare over the intakes
  [3.30, -0.94], [4.25, 0.16], [4.80, 0.80],        // wing LE, ~49°
  [4.86, 1.42], [4.78, 1.95],                       // clipped (blunt) tip
  [3.70, 2.26], [2.85, 2.62], [2.30, 2.88],         // wing TE
  [2.02, 3.55], [1.97, 4.40], [1.90, 5.05], [1.78, 5.35],  // nacelle outer wall
  [1.20, 5.44], [0.60, 5.62], [0.00, 5.72],         // central tail sting
];

function planformShape() {
  const s = new THREE.Shape(), P = PLAN_HALF;
  s.moveTo(P[0][0], -P[0][1]);
  for (let i = 1; i < P.length; i++) s.lineTo(P[i][0], -P[i][1]);
  for (let i = P.length - 2; i >= 1; i--) s.lineTo(-P[i][0], -P[i][1]);
  s.closePath();
  return s;
}

// Extrude a planform-space Shape (X=x, Y=-z) into a thin XZ plate.
function plateGeom(shape, thick, bevel, segs) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: thick, bevelEnabled: true, bevelThickness: thick * 0.42,
    bevelSize: bevel, bevelOffset: 0, bevelSegments: segs, steps: 1, curveSegments: 1,
  });
  g.translate(0, 0, -thick / 2);
  g.rotateX(-Math.PI / 2);            // shape Y becomes world -Z
  return g;
}

// The flat wide blended wing-body: thin the outer panels, add anhedral, and
// razor the forebody so the cross-section becomes a chined diamond.
function makeBodyPlate(detail) {
  const g = plateGeom(planformShape(), 0.20, 0.085, detail === 'high' ? 2 : 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i); let y = p.getY(i);
    const t = _clamp01((Math.abs(x) - 2.05) / 2.8);   // wings: thinner + anhedral
    y *= 1 - 0.38 * t; y -= 0.10 * t * t;
    const n = _clamp01((-z - 2.1) / 3.5);             // forebody chine
    y *= 1 - 0.34 * n;
    p.setY(i, y);
  }
  g.computeVertexNormals();
  return g;
}

// Thin lifting surface from a planform half-outline — LEVCONs, stabilators.
function surfGeom(pts, thick) {
  const s = new THREE.Shape();
  s.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], -pts[i][1]);
  s.closePath();
  return plateGeom(s, thick, 0.03, 1);
}

// Fin in the ZY plane: pts are [z_world, height]. Thickness ends up on world X.
function finGeom(pts, thick) {
  const s = new THREE.Shape();
  s.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: thick, bevelEnabled: true, bevelThickness: thick * 0.45,
    bevelSize: 0.035, bevelOffset: 0, bevelSegments: 1, steps: 1, curveSegments: 1,
  });
  g.translate(0, 0, -thick / 2);
  g.rotateY(-Math.PI / 2);            // shape X becomes world Z
  return g;
}

// rings: [radius, z, sawDepth]. A non-zero sawDepth pulls alternate vertices
// forward, turning the aft ring edge into the Su-57 sawtooth petal line.
function nozzleGeom(rings, n) {
  const R = rings.length;
  const pos = new Float32Array(R * n * 3), uv = new Float32Array(R * n * 2), idx = [];
  for (let k = 0, o = 0, u = 0; k < R; k++) {
    const r = rings[k][0], z = rings[k][1], saw = rings[k][2] || 0;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pos[o++] = Math.cos(a) * r; pos[o++] = Math.sin(a) * r;
      pos[o++] = z - (saw && i % 2 ? saw : 0);
      uv[u++] = (i / n) * 2; uv[u++] = 1 - k / (R - 1);   // v=0 aft => scorched
    }
  }
  for (let k = 0; k < R - 1; k++) {
    const o = k * n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(o + i, o + j, o + n + j, o + i, o + n + j, o + n + i);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// Hand-rolled merge (BufferGeometryUtils is an addon, so off-limits).
// One draw call per material keeps a jet at ~8 instead of ~45.
function mergeGeos(list) {
  if (list.length === 1) return list[0];
  let vc = 0, ic = 0;
  for (const g of list) { vc += g.attributes.position.count; ic += g.index.count; }
  const pos = new Float32Array(vc * 3), nor = new Float32Array(vc * 3), uv = new Float32Array(vc * 2);
  const idx = vc > 65535 ? new Uint32Array(ic) : new Uint16Array(ic);
  let vo = 0, io = 0;
  for (const g of list) {
    const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv, gi = g.index.array;
    pos.set(p.array, vo * 3);
    if (n) nor.set(n.array, vo * 3);
    if (u) uv.set(u.array, vo * 2);
    const flip = g.userData.flip === true;      // mirrored parts need reversed winding
    for (let k = 0; k < gi.length; k += 3) {
      idx[io + k] = vo + gi[k];
      idx[io + k + 1] = vo + gi[flip ? k + 2 : k + 1];
      idx[io + k + 2] = vo + gi[flip ? k + 1 : k + 2];
    }
    io += gi.length; vo += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

// Bake cheap AO/curvature into vertex colours: bright upper surfaces, dark
// belly, hot chine edges. Costs nothing at runtime and stops the flat read.
function bakeAO(geo) {
  const p = geo.attributes.position, n = geo.attributes.normal, c = p.count;
  const col = new Float32Array(c * 3), na = n.array, pa = p.array;
  for (let i = 0; i < c; i++) {
    const ny = na[i * 3 + 1], y = pa[i * 3 + 1];
    const side = 1 - Math.abs(ny);
    let s = 0.93 + 0.09 * ny + 0.14 * side * side;
    if (y < -0.10) s *= 0.93;                    // shaded underside
    if (s < 0.72) s = 0.72; else if (s > 1.08) s = 1.08;
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = s;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export {
  bakeAO,
  finGeom,
  loft,
  makeBodyPlate,
  mergeGeos,
  nozzleGeom,
  plateGeom,
  stations,
  surfGeom,
};
