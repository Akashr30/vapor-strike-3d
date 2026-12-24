// VAPOR STRIKE — src/entities/su57/shared.js

import * as THREE from 'three';

// ══════════════════════════════════════════════════════════════
// SECTION: PROCEDURAL TEXTURES
// §0.3: every texture in this file is drawn into an offscreen <canvas> and wrapped in
// a THREE.CanvasTexture. There is no shared generator here on purpose — a texture is
// authored next to the geometry that consumes it, because the two are tuned together
// (UV scale, tile size, where a panel line has to land). This banner is the INDEX:
//
//   sea ripple normal map ..... SECTION: OCEAN — makeRippleNormalMap()
//   carrier wake / deck ....... SECTION: CARRIER — cvWakeTexture() and friends
//   jet camo / fins / nozzle .. SECTION: Su-57 — LIVERIES & PROCEDURAL TEXTURES
//   island + terrain sheets ... SECTION: TERRAIN
//   cloud billboard sprite .... SECTION: WORLD
//   sun disc / glow / flare ... SECTION: SKY & LIGHTING (radialTex), ATMOSPHERE (flareTex)
//   boss hull plating ......... SECTION: BOSS — makeBossHullTexture()
//   reticle ring / brackets ... SECTION: LOCK-ON — mkLockTex()
//   tracer streak ............. SECTION: PLAYER WEAPONS — cannon & tracers
//   fire / smoke / vapour ..... SECTION: EFFECTS/FX — fxTex(), vapEdgeTex()
//
// mkLockTex(w, h, draw) in LOCK-ON is the closest thing to a shared helper; the
// tracer and vapour sheets both go through it.
// ══════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════
// SECTION: JET FACTORY — Su-57 "Felon"
// Core three only. No addons, no assets: the planform is a THREE.Shape,
// volume comes from hand-rolled lofts, and every texture is a CanvasTexture.
// Public API:  createSu57({ livery:'player'|'enemy', detail:'high'|'low' }) -> Group
// Nose at local -Z, wings along ±X, canopy +Y, ~12.2 units long.
// Everything is merged down to ~8 draw calls and cached per (livery, detail).
// ══════════════════════════════════════════════════════════════

// ────────────────────────────────────────────── tiny utils
const _clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Deterministic hash noise — stable across runs, allocates nothing.
function _h(i, j, s) {
  let n = (i * 374761393 + j * 668265263 + s * 362437) | 0;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967296;
}

// ────────────────────────────────────────────── texture UV frame
// ONE planar top-down atlas covers the whole airframe. Because the mapping is
// expressed in model units, painted panel lines / bays / insignia land exactly
// on the features they belong to instead of floating in tile space.
const UVW = 10.9;            // model X span the atlas covers
const UVZ0 = -6.6, UVL = 13.2; // model Z window (nose .. tail)

function planarUV(geo) {
  const p = geo.attributes.position, n = p.count;
  const uv = new Float32Array(n * 2), a = p.array;
  for (let i = 0; i < n; i++) {
    uv[i * 2] = a[i * 3] / UVW + 0.5;
    uv[i * 2 + 1] = 1 - (a[i * 3 + 2] - UVZ0) / UVL;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * UV for parts whose SIDE faces carry most of the visible area — the dorsal spine, the
 * nacelles, the intake lofts, the bay bulges, the tip fairings. planarUV is a pure
 * top-down XZ projection, so a near-vertical face spans a tiny x range and a large z
 * range: it samples a one-texel-wide vertical strip of the atlas stretched down the
 * whole face, which photographed as long cream-and-navy DRIPS with the panel lines
 * compressing toward the bottom. Here u follows model Z and v follows model Y, both at
 * the SAME model-units-per-uv as planarUV, so the camo is the same physical size on a
 * nacelle wall as it is on the wing.
 */
function sideUV(geo) {
  const p = geo.attributes.position, n = p.count;
  const uv = new Float32Array(n * 2), a = p.array;
  for (let i = 0; i < n; i++) {
    uv[i * 2] = (a[i * 3 + 2] - UVZ0) / UVL;
    uv[i * 2 + 1] = 0.5 + a[i * 3 + 1] / UVW;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

// UV from two bbox axes — for vertical surfaces the top-down atlas would smear.
function boxUV(geo, ui, vi) {
  geo.computeBoundingBox();
  const b = geo.boundingBox, mn = b.min.toArray(), mx = b.max.toArray();
  const du = mx[ui] - mn[ui] || 1, dv = mx[vi] - mn[vi] || 1;
  const p = geo.attributes.position, a = p.array, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = (a[i * 3 + ui] - mn[ui]) / du;
    uv[i * 2 + 1] = (a[i * 3 + vi] - mn[vi]) / dv;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

export {
  UVL,
  UVW,
  UVZ0,
  _clamp01,
  _h,
  boxUV,
  planarUV,
  sideUV,
};
