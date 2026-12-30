// VAPOR STRIKE — src/entities/su57/factory.js

import * as THREE from 'three';
import { _clamp01, boxUV, planarUV, sideUV } from './shared.js';
import { bakeAO, finGeom, loft, makeBodyPlate, mergeGeos, nozzleGeom, stations, surfGeom } from './geometry.js';
import { BAY_ST, BODY_ST, CANOPY_ST, INTAKE_ST, INTAKE_X, LEVCON_PTS, NAC_ST, NAC_X, SPINE_ST, STAB_PTS, TAIL_PTS, TIP_ST, VENT_PTS } from './stations.js';
import { su57Materials } from './materials.js';

// ══════════════════════════════════════════════════════════════
// SECTION: Su-57 — FACTORY
// ══════════════════════════════════════════════════════════════
const _xf = new THREE.Object3D();
// transform spec for put(): position, XYZ euler, scale — matches Object3D exactly
function at(px, py, pz, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _xf.position.set(px, py, pz); _xf.rotation.set(rx, ry, rz); _xf.scale.set(sx, sy, sz);
  _xf.updateMatrix();
  return _xf.matrix;
}

const _geoCache = new Map();   // built geometry per detail level, shared by all jets
/** NATURE: skin.js puts a function here that hangs the real shape and paint on a jet made below. */
const DRESS = { jet: null };

function buildSu57Geometry(detail) {
  const hi = detail === 'high';
  const step = hi ? 1 : 2;
  const buckets = new Map();   // material key -> geometry list
  // uv: 'plan' top-down atlas (default) | 'box' bbox-projected | 'side' ZY model-unit
  //     (for parts whose side faces dominate) | 'keep' as-authored
  const put = (key, geo, m4, uv) => {
    if (uv === 'box') boxUV(geo, 2, 1);
    if (m4) { geo.applyMatrix4(m4); if (m4.determinant() < 0) geo.userData.flip = true; }
    if (uv === 'side') sideUV(geo);
    else if (!uv || uv === 'plan') planarUV(geo);
    if (!geo.index) {                                   // ExtrudeGeometry is non-indexed
      const n = geo.attributes.position.count, a = new Array(n);
      for (let i = 0; i < n; i++) a[i] = i;
      geo.setIndex(a);
    }
    let arr = buckets.get(key); if (!arr) buckets.set(key, arr = []); arr.push(geo);
  };

  // 1/2 — flat wide blended wing-body plate: the whole planform silhouette
  put('body', makeBodyPlate(detail));

  // 8 — chined forebody + aft body: one continuous diamond-section loft
  put('body', loft(stations('diamond', BODY_ST, 0, step), true, true));
  // 9 — dorsal spine ridge.  'side': from the chase camera the spine's two flanks are a
  // large share of the jet's visible area, and a top-down projection smears them.
  put('body', loft(stations('round', SPINE_ST, 0, step), true, true), null, 'side');

  // 4 — twin engine nacelles, set wide apart with a flat tunnel between them
  for (const s of [-1, 1]) put('body', loft(stations('round', NAC_ST, s * NAC_X, step), false, false),
    null, 'side');

  // 11 — belly weapon-bay bulges
  for (const s of [-1, 1]) put('body', loft(stations('round', BAY_ST, s * 0.44, step), true, true),
    null, 'side');

  // 10 — caret intakes under the wing roots, mouth raked back at the roof
  for (const s of [-1, 1]) {
    const secs = stations('caret', INTAKE_ST, s * INTAKE_X, 1);
    const r = INTAKE_ST[0], lo = r[1] - r[4], hgt = r[3] + r[4];
    for (const p of secs[0]) p[2] += 0.62 * ((p[1] - lo) / hgt) - 0.30;   // caret rake
    put('body', loft(secs, false, false), null, 'side');
    put('hole', new THREE.PlaneGeometry(0.88, 0.70), at(s * INTAKE_X, -0.46, -2.92, -0.62));
    put('dark', new THREE.BoxGeometry(0.05, 0.46, 1.5),                  // BL splitter plate
      at(s * (INTAKE_X - 0.44), -0.44, -2.45));
  }

  // 3 — LEVCONs: stepped, drooped panels at the wing-root LE beside the intakes
  for (const s of [-1, 1]) {
    const g = surfGeom(LEVCON_PTS, 0.10);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++)
      p.setY(i, p.getY(i) - 0.34 * _clamp01((-p.getZ(i) - 2.02) / 1.2));
    g.computeVertexNormals();
    put('body', g, at(0, -0.03, 0, 0, 0, 0, s, 1, 1));
  }

  // 6 — twin all-moving vertical tails, canted outward 26°
  for (const s of [-1, 1]) put('fin', finGeom(TAIL_PTS, 0.10),
    at(s * 1.34, 0.18, 0, 0, -s * 0.03, -s * 0.4538), 'box');

  // 7 — twin ventral fins, also canted outward
  for (const s of [-1, 1]) put('fin', finGeom(VENT_PTS, 0.08),
    at(s * 1.58, -0.50, 0, 0, s * 0.05, s * 0.42), 'box');

  // 6b — all-moving stabilators outboard of the nacelles
  for (const s of [-1, 1]) put('body', surfGeom(STAB_PTS, 0.11), at(0, -0.05, 0, 0, 0, 0, s, 1, 1));

  // 5 — serrated nozzle petals, canted slightly outward, + exhaust
  const nSeg = hi ? 14 : 10;
  for (const s of [-1, 1]) {
    const outer = at(s * NAC_X, -0.04, 5.22, 0, -s * 0.05, 0).clone();
    put('hot', nozzleGeom([[0.58, -0.10], [0.56, 0.14], [0.48, 0.42], [0.41, 0.76, 0.34]], nSeg),
      outer, 'keep');
    const th = new THREE.CylinderGeometry(0.40, 0.34, 0.62, nSeg, 1, true);
    th.rotateX(Math.PI / 2); th.translate(0, 0, 0.30);
    put('hole', th, outer);
    const dc = new THREE.CircleGeometry(0.29, nSeg);      // faces +Z: glows from behind
    dc.translate(0, 0, 0.36);
    put('glow', dc, outer);
  }

  // 9 — teardrop canopy well forward, sill line, windscreen frame, cockpit
  put('glass', loft(stations('round', CANOPY_ST, 0, 1), true, true));
  put('dark', new THREE.BoxGeometry(0.78, 0.07, 2.80), at(0, 0.23, -3.22));  // sill line
  put('dark', new THREE.BoxGeometry(0.52, 0.05, 0.07), at(0, 0.40, -4.16, 0.52)); // windscreen bow
  if (hi) {
    put('dark', new THREE.BoxGeometry(0.38, 0.20, 0.76), at(0, 0.40, -3.05));   // seat/console
    put('accent', new THREE.BoxGeometry(0.22, 0.30, 0.18), at(0, 0.55, -2.80));  // headrest
    put('dark', new THREE.SphereGeometry(0.10, 8, 6), at(0, 0.60, -3.06));       // helmet
  }

  // IRST ball + air-data probe on the chined nose
  put('glass', new THREE.SphereGeometry(0.15, hi ? 10 : 6, hi ? 8 : 5),
    at(0.20, 0.30, -4.62, 0, 0, 0, 1, 0.8, 1));
  put('dark', new THREE.ConeGeometry(0.05, 0.75, hi ? 6 : 4), at(0, 0.03, -6.10, Math.PI / 2));

  // wingtip ECM fairings — they sell the clipped tip
  for (const s of [-1, 1]) put('body', loft(stations('round', TIP_ST, s * 4.80, step), true, true),
    at(0, -0.06, 0), 'side');

  return buckets;
}

function createSu57(opts = {}) {
  const livery = opts.livery === 'enemy' ? 'enemy' : 'player';
  const detail = opts.detail === 'low' ? 'low' : 'high';
  const M = su57Materials(livery, detail);

  let merged = _geoCache.get(detail);
  if (!merged) {
    merged = new Map();
    for (const [key, geos] of buildSu57Geometry(detail)) {
      const g = mergeGeos(geos);
      if (key === 'body') bakeAO(g);
      merged.set(key, g);
    }
    _geoCache.set(detail, merged);
  }

  const root = new THREE.Group();
  root.name = 'su57';
  for (const [key, geo] of merged) root.add(new THREE.Mesh(geo, M[key]));

  // enemy trim in 3D as well as in the camo, so the livery reads at any angle
  if (livery === 'enemy') {
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.26, 1.40, 6), M.accent);
    cap.rotation.x = Math.PI / 2; cap.position.set(0, 0.01, -5.42);
    root.add(cap);
  }
  if (DRESS.jet) DRESS.jet(root, livery, detail);
  return root;
}

export {
  DRESS,
  _geoCache,
  at,
  createSu57,
};
