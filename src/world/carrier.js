// VAPOR STRIKE — src/world/carrier.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, SYSTEMS, registerSystem } from '../core/boot.js';
import { clamp01, lerp, smoothstep } from '../core/math.js';
import { bossIndex, bossUV } from '../core/geometry.js';
import { camera, scene } from '../render/renderer.js';
import { natQuiet } from './nature.js';
import { seaHeight, seaShore } from './ocean.js';
import { _h } from '../entities/su57/shared.js';
import { plateGeom } from '../entities/su57/geometry.js';
import { su57Materials } from '../entities/su57/materials.js';
import { _geoCache, createSu57 } from '../entities/su57/factory.js';
import { LIFT } from '../entities/su57/airframe.js';
import { JET } from '../entities/su57/skin.js';
import { _camAim, _camRoll } from '../camera/camera.js';
import { islandHeightAt } from './world.js';
import { terrainElev } from './terrain.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get _catPhase() { return _catPhase; },
  get _cvSolid() { return _cvSolid; },
  get cvHeightAt() { return cvHeightAt; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: CARRIER — the deck you launch from  (order 25)
//
// One ship, six draw calls, and it does three jobs:
//
//  1. THE OPENING. The start screen is the jet PARKED on the bow catapult, and the
//     click that dismisses it fires the cat: a scripted 3.8 s launch (hold → stroke
//     → climb-out) during which G.state is 'launch'. Everything downstream already
//     treats 'launch' as live, so the HUD, the audio and the FX all come along; the
//     only thing that changes is who writes the jet's pose. This system runs at
//     order 25, AFTER flight at 20, and simply overwrites it — including FLIGHT's
//     public G.player.bank/climb, which is what makes the hand-back seamless.
//  2. SOLIDITY. The ship contributes to groundHeightAt() through cvHeightAt(), so
//     step 12's whole terrain contract applies to it for free: the envelope lifts you
//     over the deck, PULL UP sounds if you dive at it, a belly-scrape costs hull, and
//     the AI is clamped above it. Nothing in the TERRAIN section had to learn about
//     ships. The hook is disarmed while the catapult owns the jet, or the deck the
//     jet is standing on would read as a hit.
//  3. THE FLYBY. A cleared wave arms a bonus and, if the ship is over the horizon,
//     recycles it ahead of you (the same trick step 10's islands and clouds use).
//     Fly low past it before the next wave closes and it pays.
// ══════════════════════════════════════════════════════════════
const CV_DECK_Y = 19.0;        // flight deck above mean sea level (crests reach +8.6)
const CV_JET_Y  = 1.05;        // …and where a parked airframe's origin sits on it
const CV_ISL_TOP = CV_DECK_Y + 22;   // collision top of the island: the mast is scenery

// Flight-deck outline, (x, z), starboard +x, bow −z, wound like PLAN_HALF. The port
// edge is ONE straight line 7.8° off the keel — the angled landing deck is the cue
// that reads "supercarrier" from any distance, and it costs two vertices.
const CV_DECK_PLAN = [
  [  1.5, -133.0], [ 11.0, -126.0], [ 16.5, -112.0], [ 18.5, -92.0],
  [ 21.5,  -34.0], [ 21.5,   62.0], [ 18.0,   96.0], [ 16.0, 128.0],
  [-19.0,  131.0], [-33.5,  104.0], [-16.5,  -20.0], [-16.5, -100.0], [-8.0, -128.0],
];
// Hull half-outline (x ≥ 0), bow to stern on the centreline at both ends, so the
// mirror closes it — exactly the PLAN_HALF convention.
const CV_HULL_PLAN = [
  [ 0.0, -130.0], [ 4.4, -122.0], [ 8.8, -108.0], [12.4, -86.0], [15.0, -50.0],
  [16.2,   -6.0], [16.2,   64.0], [15.2,  102.0], [13.6, 124.0], [12.6, 130.0],
  [ 0.0,  130.0],
];

// Bow catapult: a 96-unit stroke, slightly starboard of the keel. The numbers are
// picked from the timing, not the other way round — ½·a·t² with t = CV_STROKE_T and
// a = CV_ACC lands the jet on the bow tip at 104 units/s, comfortably over cruise.
// It is a WAIST catapult, on the angled deck abeam the island, not a bow cat — and
// that is a framing decision, not a modelling one: launching from the bow points the
// lens down 130 units of empty deck, while from the waist the shot runs PAST the
// island, which is the one shape that says "carrier" in a single frame.
const CV_CAT_X = -9.0, CV_CAT_Z0 = 54.0, CV_CAT_Z1 = -42.0;
const CV_HOLD_T = 0.85, CV_STROKE_T = 1.85, CV_CLIMB_T = 1.05;
const CV_ACC = 2 * (CV_CAT_Z0 - CV_CAT_Z1) / (CV_STROKE_T * CV_STROKE_T);
const CV_V_END = CV_ACC * CV_STROKE_T;

// Parked aircraft, ship-local [x, z, yaw]. Kept off the bow: the catapult track and
// the shot's own line of sight have to stay clear.
const CV_PARKED = [
  [ 16.5,  50.0,  0.62], [ 15.0,  82.0, -0.34], [-25.0, 110.0,  2.45],
];

const CV_VIS = 2800;           // past this the ship is pure haze — do not even cull it
const CV_AIR_VIS = 760;        // parked airframes + the spinning antenna: close-range only
const CV_AHEAD = 780;          // where a recycled ship is put, down the flight vector
const CV_RECY = 1400;          // …and how far away it has to be for that to be invisible
const CV_ARM_T = 18.0;         // seconds a cleared wave leaves the flyby bonus open
const CV_HINT_T = 4.2;         // …and how long to wait: the flow system's WAVE CLEAR
                               // toast owns 0-2 s and startWave's WAVE n banner 1.9-3.9 s
const CV_FLY_R = 200;          // horizontal radius of the flyby gate
// …and how far above the deck still counts as "low". MEASURED: hands off the stick,
// step 12's envelope lifts the jet to ~104 over the island (floor = island + 26, and
// it settles ~10 above whatever floor it is handed), so a gate of 70 paid for a pass
// ALONGSIDE the ship and silently refused a dead-centre overflight — the more
// spectacular of the two. 110 covers both and still excludes anyone cruising high.
const CV_FLY_ALT = 110;
const CV_FLY_PTS = 600;

// dedicated scratch: orders 20/32 hold _v1.._v6, the WORLD section holds _wl1.._wl3
// and TERRAIN holds _tv1/_tv2, all mid-frame
const _cv1 = new THREE.Vector3(), _cv2 = new THREE.Vector3(), _cv3 = new THREE.Vector3();
const _cv4 = new THREE.Vector3(), _cv5 = new THREE.Vector3();

// ── procedural steel: one tiling plate atlas for the hull and the island ──
function cvHullTexture() {
  const S = 256;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = '#6f767c'; g.fillRect(0, 0, S, S);
  // ships are STRAKES, not squares: wide horizontal plates with vertical butt seams
  const ROWS = 6, rh = S / ROWS;
  for (let j = 0; j < ROWS; j++) {
    const t = _h(j, 3, 41);
    g.fillStyle = 'rgb(' + ((100 + t * 26) | 0) + ',' + ((106 + t * 26) | 0) + ',' + ((112 + t * 24) | 0) + ')';
    g.fillRect(0, j * rh, S, rh + 1);
    for (let i = 0; i < 5; i++) {              // butt-strap plates inside the strake
      const w = S * (0.14 + _h(i, j, 42) * 0.20);
      g.globalAlpha = 0.30 + _h(i, j, 43) * 0.34;
      g.fillStyle = _h(i, j, 44) > 0.5 ? '#848b91' : '#5f666c';
      g.fillRect(_h(i, j, 45) * (S - w), j * rh, w, rh + 1);
    }
  }
  g.globalAlpha = 1;
  g.strokeStyle = 'rgba(24,29,34,0.55)'; g.lineWidth = 1;
  for (let j = 0; j <= ROWS; j++) { g.beginPath(); g.moveTo(0, j * rh); g.lineTo(S, j * rh); g.stroke(); }
  for (let i = 0; i < 4; i++) {
    const x = (i + _h(i, 7, 46) * 0.6) * (S / 4);
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, S); g.stroke();
  }
  // rust weeping down from the seams — the one detail that says "at sea", not "CAD"
  for (let k = 0; k < 34; k++) {
    const x = _h(k, 1, 47) * S, y = ((_h(k, 2, 48) * ROWS) | 0) * rh;
    g.fillStyle = 'rgba(112,72,44,' + (0.05 + _h(k, 3, 49) * 0.13).toFixed(3) + ')';
    g.fillRect(x, y, 1 + _h(k, 4, 50) * 2, rh * (0.3 + _h(k, 5, 51) * 0.7));
  }
  g.fillStyle = 'rgba(28,34,40,0.34)';         // rivet runs on every strake seam
  for (let j = 0; j <= ROWS; j++) for (let i = 0; i < 64; i++) g.fillRect(i * (S / 64), j * rh - 1, 1, 1);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

// ── procedural deck markings: ONE non-tiling texture drawn in DECK COORDINATES ──
// The 2D transform below means every number here is a world-unit offset on the real
// deck, so the markings cannot drift out of register with the geometry.
const CV_TEX_W = 384, CV_TEX_H = 1536;
const CV_UV_X0 = -35, CV_UV_X1 = 23, CV_UV_Z0 = -136, CV_UV_Z1 = 134;
function cvDeckTexture() {
  const cv = document.createElement('canvas');
  cv.width = CV_TEX_W; cv.height = CV_TEX_H;
  const g = cv.getContext('2d');
  g.fillStyle = '#575f65'; g.fillRect(0, 0, CV_TEX_W, CV_TEX_H);
  // deck space → texture space. v runs bow(0) → stern(1), matching cvPlanUV.
  const kx = CV_TEX_W / (CV_UV_X1 - CV_UV_X0), kz = CV_TEX_H / (CV_UV_Z1 - CV_UV_Z0);
  g.setTransform(kx, 0, 0, kz, -CV_UV_X0 * kx, -CV_UV_Z0 * kz);
  g.lineCap = 'butt';

  // non-skid wear: broad blotches, so 264 units of deck is not one flat grey
  for (let k = 0; k < 90; k++) {
    const x = lerp(CV_UV_X0, CV_UV_X1, _h(k, 1, 71)), z = lerp(CV_UV_Z0, CV_UV_Z1, _h(k, 2, 72));
    g.fillStyle = _h(k, 3, 73) > 0.5 ? 'rgba(72,80,84,0.36)' : 'rgba(38,43,47,0.44)';
    g.fillRect(x, z, 6 + _h(k, 4, 74) * 26, 8 + _h(k, 5, 75) * 40);
  }
  // ── the angled landing area, darker, with its 7.8° centreline ──
  const AX0 = -25.5, AZ0 = 118, AX1 = -8.0, AZ1 = -26;      // runway centreline
  const ang = Math.atan2(AX1 - AX0, AZ1 - AZ0);
  g.save();
  g.translate(AX0, AZ0); g.rotate(-ang);
  const rl = Math.hypot(AX1 - AX0, AZ1 - AZ0);
  g.fillStyle = 'rgba(38,43,47,0.75)'; g.fillRect(-15, -rl, 30, rl + 8);
  g.fillStyle = '#f0f5f8';                                   // dashed centreline
  for (let s = 4; s < rl - 6; s += 22) g.fillRect(-0.9, -s - 13, 1.8, 13);
  g.fillStyle = '#d3ac3c';                                   // foul lines, both sides
  g.fillRect(-13.6, -rl, 1.3, rl);
  for (let s = 0; s < rl; s += 14) g.fillRect(12.4, -s - 8, 1.3, 8);
  g.fillStyle = 'rgba(234,241,244,0.92)';                    // four arresting wires
  for (let i = 0; i < 4; i++) g.fillRect(-11, -18 - i * 15, 22, 1.2);
  // landing-area number at the round-down, along the runway
  g.fillStyle = '#eef3f6';
  g.font = 'bold 22px "Courier New",monospace';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.save(); g.scale(1, -1); g.fillText('07', 0, -14); g.restore();
  g.restore();

  // ── catapult tracks: the waist cat this game launches from, plus the bow pair ──
  const cat = (cx, z1, z0, jbd) => {
    g.fillStyle = 'rgba(18,22,26,0.90)';
    g.fillRect(cx - 1.1, z1, 2.2, z0 - z1 + 5);              // the slot itself
    g.fillStyle = 'rgba(236,242,245,0.80)';                  // track rails
    g.fillRect(cx - 2.6, z1, 0.9, z0 - z1 + 5);
    g.fillRect(cx + 1.7, z1, 0.9, z0 - z1 + 5);
    g.fillStyle = '#d3ac3c';                                 // launch line, both sides
    g.fillRect(cx - 7.2, z1 + 4, 1.1, z0 - z1 - 4);
    g.fillRect(cx + 6.1, z1 + 4, 1.1, z0 - z1 - 4);
    if (!jbd) return;
    g.fillStyle = 'rgba(24,28,32,0.80)';                     // JBD, up behind the shuttle
    g.fillRect(cx - 7, z0 + 3, 14, 8);
    g.fillStyle = 'rgba(226,132,58,0.62)';
    for (let i = 0; i < 7; i++) g.fillRect(cx - 7 + i * 2, z0 + 3, 1, 8);
  };
  cat(CV_CAT_X, CV_CAT_Z1, CV_CAT_Z0, true);
  cat(4.5, -124, -46, true);
  cat(-7.0, -126, -50, false);
  // hull number on the bow deck, read from the bow
  g.fillStyle = 'rgba(240,246,249,0.95)';
  g.font = 'bold 30px "Courier New",monospace';
  g.save(); g.translate(1, -100); g.scale(1, -1); g.fillText('07', 0, 0); g.restore();

  // ── elevators, spotting circles, and the deck-edge dashes ──
  g.strokeStyle = 'rgba(226,234,238,0.72)'; g.lineWidth = 0.7;
  for (const e of [[17.5, -6, 15, 30], [17.5, 68, 15, 26], [-24, 122, 16, 16]])
    g.strokeRect(e[0] - e[2] / 2, e[1] - e[3] / 2, e[2], e[3]);
  g.strokeStyle = 'rgba(201,166,58,0.62)';
  for (const s of CV_PARKED) {
    g.beginPath(); g.ellipse(s[0], s[1], 9, 9, 0, 0, Math.PI * 2); g.stroke();
  }
  g.fillStyle = 'rgba(232,238,241,0.55)';                    // perimeter dashes
  for (let z = CV_UV_Z0 + 4; z < CV_UV_Z1; z += 11) {
    g.fillRect(20.4, z, 1.4, 5); g.fillRect(-17.6, z, 1.4, 5);
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// ── procedural foam: the wake, shaped entirely in the alpha of ONE strip ──
function cvWakeTexture() {
  const W = 128, H = 512;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  // written as ImageData, not 65k fillRects: this runs once at load and a per-pixel
  // canvas path here cost ~300 ms of it
  const img = g.createImageData(W, H), d = img.data;
  // Two regimes, because a wake is two different things: alongside the hull it is a
  // tight boundary-layer seam, and aft of the transom it is a broad churn opening into
  // a V. My first pass decayed the amplitude faster than the V opened, which rendered
  // as a searchlight beam — the fade has to OUTLIVE the spread.
  const STERN = 0.50, HULL_U = 0.70;
  for (let j = 0; j < H; j++) {
    const v = j / H;
    const fwd = v < STERN;
    const aft = fwd ? 0 : (v - STERN) / (1 - STERN);
    const centre = fwd ? HULL_U : 0.45 + 0.45 * aft;   // where the crest sits, in strip units
    const wide = fwd ? 0.09 : 0.13 + 0.10 * aft;
    const amp = fwd ? 0.55 * smoothstep(0.03, 0.22, v) : 0.95 * Math.pow(1 - aft, 0.75);
    const inner = fwd ? 0.10 : 0.30 + 0.55 * clamp01(1 - aft / 0.20);   // the transom boil
    for (let i = 0; i < W; i++) {
      const u = (i / W - 0.5) * 2;             // −1..1 across the strip
      const e = (Math.abs(u) - centre) / wide;
      const fill = clamp01(1 - Math.abs(u) / (centre + 0.08)) * inner;
      const n = 0.58 + 0.42 * _h(i, j, 82);
      const k = (j * W + i) * 4;
      d[k] = d[k + 1] = d[k + 2] = 255;
      d[k + 3] = clamp01((Math.exp(-e * e) * 0.95 + fill) * amp * n) * 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

const cvMats = {
  // ONE material for the whole ship, tinted per part through vertex colours (see
  // cvShade) — that is what keeps a 264-unit vessel at a single draw call.
  steel: new THREE.MeshStandardMaterial({
    map: cvHullTexture(), color: 0xb9c1c6, vertexColors: true,
    roughness: 0.82, metalness: 0.22, flatShading: true,
  }),
  deck: new THREE.MeshStandardMaterial({
    map: cvDeckTexture(), color: 0xe2e9ed, vertexColors: true,
    roughness: 0.95, metalness: 0.04, flatShading: true,
  }),
  glass: new THREE.MeshStandardMaterial({
    color: 0x1b2a30, roughness: 0.10, metalness: 0.55, transparent: true, opacity: 0.80,
    emissive: 0x14232a, emissiveIntensity: 0.5,
  }),
  foam: new THREE.MeshStandardMaterial({
    map: cvWakeTexture(), color: 0xffffff, transparent: true, opacity: 0.78,
    roughness: 1, metalness: 0, depthWrite: false, side: THREE.DoubleSide,
    forceSinglePass: true,        // see vapTrail: DoubleSide+transparent draws twice
  }),
};

/** Half-outline → full mirrored Shape, in the (x, −z) authoring space. */
function cvHalfShape(P) {
  const s = new THREE.Shape();
  s.moveTo(P[0][0], -P[0][1]);
  for (let i = 1; i < P.length; i++) s.lineTo(P[i][0], -P[i][1]);
  for (let i = P.length - 2; i >= 1; i--) s.lineTo(-P[i][0], -P[i][1]);
  s.closePath();
  return s;
}
/** Closed asymmetric outline (the flight deck) → Shape. */
function cvLoopShape(P) {
  const s = new THREE.Shape();
  s.moveTo(P[0][0], -P[0][1]);
  for (let i = 1; i < P.length; i++) s.lineTo(P[i][0], -P[i][1]);
  s.closePath();
  return s;
}

/**
 * Flat vertex tint. The ship is one material, so this is how a radar panel reads
 * white and a catwalk reads dark: `base` scales the map, and everything below the
 * waterline is dragged down into boot-topping and shadow.
 */
function cvShade(geo, base) {
  const p = geo.attributes.position, n = geo.attributes.normal, c = p.count;
  const col = new Float32Array(c * 3), pa = p.array, na = n ? n.array : null;
  for (let i = 0; i < c; i++) {
    const y = pa[i * 3 + 1], ny = na ? na[i * 3 + 1] : 0;
    let s = base * (0.93 + 0.12 * ny + 0.07 * (1 - Math.abs(ny)));
    if (y < 3.0) s *= lerp(0.30, 1, clamp01((y + 3.0) / 6.0));
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = s;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Box helper: size + centre in ship-local units, UV'd off the hull atlas scale. */
const CV_UVK = 1 / 26;         // one 256px strake atlas every 26 units
function cvBox(w, h, d, x, y, z, ui, vi) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return bossUV(g, ui === undefined ? 0 : ui, vi === undefined ? 1 : vi, CV_UVK);
}
/** Planar UV in DECK coordinates, so cvDeckTexture's markings land in register. */
function cvPlanUV(geo) {
  const p = geo.attributes.position, a = p.array, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = (a[i * 3] - CV_UV_X0) / (CV_UV_X1 - CV_UV_X0);
    uv[i * 2 + 1] = 1 - (a[i * 3 + 2] - CV_UV_Z0) / (CV_UV_Z1 - CV_UV_Z0);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * Merge with VERTEX COLOURS carried through. mergeGeos() deliberately copies only
 * position/normal/uv — the jet and the bomber bake their AO after merging — but the
 * whole ship is one material tinted per part, so the colours have to survive the
 * merge. Inputs without a colour attribute default to white, which is also what lets
 * the parked airframes (whose 'body' bucket IS baked) merge without going black.
 */
function cvMerge(list) {
  let vc = 0, ic = 0;
  for (const g of list) { vc += g.attributes.position.count; ic += g.index.count; }
  const pos = new Float32Array(vc * 3), nor = new Float32Array(vc * 3);
  const uv = new Float32Array(vc * 2), col = new Float32Array(vc * 3);
  const idx = vc > 65535 ? new Uint32Array(ic) : new Uint16Array(ic);
  let vo = 0, io = 0;
  for (const g of list) {
    const p = g.attributes.position, n = g.attributes.normal;
    const u = g.attributes.uv, c = g.attributes.color, gi = g.index.array;
    pos.set(p.array, vo * 3);
    if (n) nor.set(n.array, vo * 3);
    if (u) uv.set(u.array, vo * 2);
    if (c) col.set(c.array, vo * 3);
    else col.fill(1, vo * 3, (vo + p.count) * 3);
    for (let k = 0; k < gi.length; k++) idx[io + k] = vo + gi[k];
    io += gi.length; vo += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

// ─────────────────────── the ship ───────────────────────
const carrier = new THREE.Group();
let cvAir = null, cvRadar = null, cvWake = null, cvWakeGeo = null;
const CV_WK_NX = 6, CV_WK_NZ = 16;             // wake strip: 7 × 17 verts, 1 draw call
const cvWkLX = new Float32Array((CV_WK_NX + 1) * (CV_WK_NZ + 1));
const cvWkLZ = new Float32Array((CV_WK_NX + 1) * (CV_WK_NZ + 1));

function cvBuild() {
  const steel = [];

  // ── hull: one slab off the plan outline, then raked at the stem and drawn in at
  //    the keel. A box would read as a barge; twelve lines of vertex work fixes it. ──
  {
    // plateGeom's bevel adds 0.42·thick at BOTH ends, so the real span is 1.84·thick
    // centred on zero — ask for 31 and you get a 57-unit slab whose top stands proud
    // of the flight deck. Every thickness here is therefore derived from the span.
    const g = bossIndex(plateGeom(cvHalfShape(CV_HULL_PLAN), (17.5 + 14) / 1.84, 2.2, 1));
    g.translate(0, (17.5 - 14) / 2, 0);        // spans y −14.0 … +17.5
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const dn = clamp01((-z - 84) / 46);      // 0 amidships → 1 at the stem
      p.setZ(i, z + dn * dn * (17.5 - y) * 0.62);          // raked bow
      p.setX(i, x * (0.84 + 0.16 * clamp01((y + 6) / 22))); // narrows toward the keel
    }
    g.computeVertexNormals();
    steel.push(cvShade(bossUV(g, 0, 1, CV_UVK), 1.0));
  }
  // hangar-deck band + the deck slab the markings sit on top of
  // …and the slab's top must land just UNDER the markings plane at CV_DECK_Y, or the
  // deck you see is bare steel and every marking is buried.
  steel.push(cvShade(bossUV(bossIndex(plateGeom(cvLoopShape(CV_DECK_PLAN), 2.38 / 1.84, 0.5, 1))
    .translate(0, CV_DECK_Y - 1.21, 0), 0, 1, CV_UVK), 0.86));
  // sponsons + catwalks hanging under the deck edge: what gives the overhang mass
  for (const s of [[19, 16.6, -70], [19, 16.6, 40], [-15, 16.4, 108], [19, 16.6, 116]])
    steel.push(cvShade(cvBox(9, 4.4, 15, s[0], s[1], s[2]), 0.68));

  // ── the island: a starboard tower of boxes. The silhouette is the whole point —
  //    bridge, funnel, mast — so it reads as a warship at 700 units. ──
  steel.push(cvShade(cvBox(13, 22, 50, 14, CV_DECK_Y + 11, 8), 1.06));
  steel.push(cvShade(cvBox(17.5, 1.6, 9, 14, CV_DECK_Y + 16.4, -9), 1.14));  // bridge wings
  steel.push(cvShade(cvBox(11, 4.4, 14, 14, CV_DECK_Y + 24.2, -6), 1.02));   // pilot house
  steel.push(cvShade(cvBox(9, 8, 15, 14, CV_DECK_Y + 26, 19), 0.96));        // funnel
  steel.push(cvShade(cvBox(3.4, 4, 3.4, 14, CV_DECK_Y + 31.5, 19), 0.88));   // stack cap
  {
    const m = new THREE.CylinderGeometry(0.7, 1.6, 21, 6);
    m.translate(14, CV_DECK_Y + 32, 1);
    steel.push(cvShade(bossUV(m, 0, 1, CV_UVK), 1.0));                       // mast
  }
  steel.push(cvShade(cvBox(15, 0.7, 0.9, 14, CV_DECK_Y + 36, 1), 1.0));      // yardarm
  // four flat phased-array panels, bright so they catch the eye like the real thing
  steel.push(cvShade(cvBox(8, 8, 0.8, 14, CV_DECK_Y + 15, -17.2), 1.62));
  steel.push(cvShade(cvBox(8, 8, 0.8, 14, CV_DECK_Y + 15, 33.2), 1.62));
  steel.push(cvShade(cvBox(0.8, 8, 8, 20.7, CV_DECK_Y + 15, 4, 2, 1), 1.62));
  steel.push(cvShade(cvBox(0.8, 8, 8, 7.3, CV_DECK_Y + 15, 4, 2, 1), 1.62));
  // CIWS tubs, port and starboard
  steel.push(cvShade(cvBox(4, 3, 4, 20.5, CV_DECK_Y + 1.4, -46), 0.9));
  steel.push(cvShade(cvBox(4, 3, 4, -16, CV_DECK_Y + 1.4, 120), 0.9));

  const hull = new THREE.Mesh(cvMerge(steel), cvMats.steel);
  hull.frustumCulled = false;                  // one 264-unit object: culling it is a coin flip
  carrier.add(hull);

  // ── the deck surface: a FLAT triangulated polygon, separate from the slab, so the
  //    markings texture never wraps onto the overhang underside. ──
  const top = bossIndex(new THREE.ShapeGeometry(cvLoopShape(CV_DECK_PLAN)));
  top.rotateX(-Math.PI / 2);
  top.translate(0, CV_DECK_Y, 0);
  const deck = new THREE.Mesh(cvShade(cvPlanUV(top), 1.0), cvMats.deck);
  deck.frustumCulled = false;
  carrier.add(deck);

  // bridge glazing
  const glass = new THREE.Mesh(cvMerge([
    cvBox(13.4, 3.4, 13.4, 14, CV_DECK_Y + 19.1, -8),
    cvBox(11.2, 2.2, 14.2, 14, CV_DECK_Y + 24.6, -6),
  ]), cvMats.glass);
  carrier.add(glass);

  // ── the air-search antenna, its OWN mesh purely so it can turn: a ship that is
  //    perfectly still reads as scenery, and this is the cheapest possible sign of life. ──
  cvRadar = new THREE.Mesh(cvMerge([
    cvShade(cvBox(9, 0.6, 2.0, 0, 0, 0), 1.5),
    cvShade(cvBox(1.4, 1.6, 1.4, 0, -1.1, 0), 1.0),
  ]), cvMats.steel);
  cvRadar.position.set(14, CV_DECK_Y + 43.5, 1);
  carrier.add(cvRadar);

  // ── parked aircraft: three low-detail airframes MERGED per material, so the whole
  //    flight line costs what one jet costs (7 calls, not 21). ──
  cvAir = new THREE.Group();
  {
    const M = su57Materials('player', 'low');
    const src = _geoCache.get('low') || (createSu57({ detail: 'low' }), _geoCache.get('low'));
    const m4 = new THREE.Matrix4(), e = new THREE.Euler();
    for (const [key, geo] of src) {
      const list = [];
      for (const s of CV_PARKED) {
        e.set(0, s[2], 0);
        m4.makeRotationFromEuler(e);
        m4.setPosition(s[0], CV_DECK_Y + CV_JET_Y, s[1]);
        list.push(geo.clone().applyMatrix4(m4));
      }
      cvAir.add(new THREE.Mesh(cvMerge(list), M[key]));
    }
    // NATURE: the real shape instead, on its wheels
    if (JET.low) natQuiet(() => {
      for (const m of cvAir.children.slice()) cvAir.remove(m);
      for (const s of CV_PARKED) for (const [g, m] of [[JET.low.skin, JET.skin.parked], [JET.low.glass, JET.glass]]) {
        const o = new THREE.Mesh(g, m); o.position.set(s[0], CV_DECK_Y + CV_JET_Y + LIFT, s[1]); o.rotation.y = s[2]; cvAir.add(o);
      }
    }, 0x5041524B);
  }
  carrier.add(cvAir);

  // ── wake: a trapezoid strip whose vertices ride the real swell every frame, so the
  //    foam hugs the water instead of hovering over it. ──
  {
    const nv = (CV_WK_NX + 1) * (CV_WK_NZ + 1);
    const pos = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = [];
    for (let j = 0; j <= CV_WK_NZ; j++) {
      const v = j / CV_WK_NZ;
      const z = lerp(-138, 430, v);
      const hw = lerp(23, 60, smoothstep(0.35, 1, v));
      for (let i = 0; i <= CV_WK_NX; i++) {
        const k = j * (CV_WK_NX + 1) + i, u = i / CV_WK_NX;
        cvWkLX[k] = lerp(-hw, hw, u); cvWkLZ[k] = z;
        pos[k * 3] = cvWkLX[k]; pos[k * 3 + 2] = z;
        uv[k * 2] = u; uv[k * 2 + 1] = 1 - v;
      }
    }
    for (let j = 0; j < CV_WK_NZ; j++) for (let i = 0; i < CV_WK_NX; i++) {
      const a = j * (CV_WK_NX + 1) + i, b = a + 1, c = a + CV_WK_NX + 1, d = c + 1;
      idx.push(a, c, d, a, d, b);
    }
    cvWakeGeo = new THREE.BufferGeometry();
    cvWakeGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    cvWakeGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    cvWakeGeo.setIndex(idx);
    cvWakeGeo.computeVertexNormals();
    cvWakeGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 150), 400);
    if (seaShore) seaShore.ride(cvMats.foam, 0.35, false);
    cvWake = new THREE.Mesh(cvWakeGeo, cvMats.foam);
    cvWake.frustumCulled = false;
    carrier.add(cvWake);
  }
}
cvBuild();
scene.add(carrier);

// ── placement. cos/sin of the heading are cached because cvHeightAt() runs ~12×
//    per frame out of the terrain scan and must not trigonometry itself to death. ──
let _cvCos = 1, _cvSin = 0;
function cvPlace(x, z, yaw) {
  carrier.position.set(x, 0, z);
  carrier.rotation.y = yaw;
  _cvCos = Math.cos(yaw); _cvSin = Math.sin(yaw);
  carrier.updateMatrixWorld(true);
}

/**
 * Step 12's groundHeightAt() calls this, which is the whole of the ship's physics:
 * the deck IS ground, so the envelope lifts you over it, PULL UP warns about it and a
 * belly-scrape costs hull — all of it already written. `_cvSolid` is a bare `var` so
 * that groundHeightAt (an EARLIER section, called at module scope by islRecycle before
 * this section is even evaluated) reads it as undefined instead of throwing on a TDZ.
 */
var _cvSolid;
function cvHeightAt(x, z) {
  if (!_cvSolid) return 0;
  const dx = x - carrier.position.x, dz = z - carrier.position.z;
  const lx = dx * _cvCos - dz * _cvSin, lz = dx * _cvSin + dz * _cvCos;
  if (lx < -34 || lx > 22 || lz < -134 || lz > 132) return 0;
  // the island is the only thing above deck level that a jet can hit; the mast and
  // the antenna are deliberately NOT solid
  if (lx > 6 && lx < 22 && lz > -19 && lz < 35) return CV_ISL_TOP;
  return CV_DECK_Y;
}

/**
 * How much water is under a hull placed here — the SHALLOWEST of bow, midships and
 * stern, so a 264-unit vessel cannot be scored by its lucky middle. Negative means
 * land. Deliberately avoids groundHeightAt(): that now includes the carrier, so it
 * would score the ship against itself.
 */
const CV_MIN_DEPTH = 14;
function cvDepthAt(x, z, yaw) {
  let s = 1e9;
  for (const l of [-130, 0, 130]) {
    const sx = x + l * Math.sin(yaw), sz = z + l * Math.cos(yaw);
    const d = -terrainElev(sx, sz) - islandHeightAt(sx, sz) * 40;
    if (d < s) s = d;
  }
  return s;
}

/** Golden-angle spiral out from a point, deepest water wins, closest breaks ties. */
function cvSpiralPlace(x0, z0, yaw, maxR, n) {
  let bx = x0, bz = z0, bs = -1e9;
  for (let k = 0; k < n; k++) {
    const a = k * 2.39996, r = Math.sqrt(k / n) * maxR;
    const x = x0 + Math.sin(a) * r, z = z0 + Math.cos(a) * r;
    const s = cvDepthAt(x, z, yaw) - r * 0.004;
    if (s > bs) { bs = s; bx = x; bz = z; }
  }
  cvPlace(bx, bz, yaw);
  return bs;
}

/**
 * Put the ship in open water ahead of the jet. Best-of-N, like islRecycle — a
 * first-fit search happily parks a carrier on a reef. And if the whole forward wedge
 * is dry (a wave cleared over the mainland, or ?ter=canyon), it FALLS BACK to a wide
 * spiral: a beached carrier with its island poking out of a mountainside is the one
 * failure mode that cannot be excused, and it is what this fallback exists for.
 */
function cvPlaceAhead(dist) {
  const p = G.player, pos = p.root.position;
  p.forward(_cv1); _cv1.y = 0; _cv1.normalize();
  const base = Math.atan2(-_cv1.x, -_cv1.z);
  let bx = pos.x + _cv1.x * dist, bz = pos.z + _cv1.z * dist, byaw = base, bs = -1e9;
  for (let k = 0; k < 10; k++) {
    // presented at an angle, not head-on: you fly ALONG the deck, not down its keel
    const yaw = base + (k % 2 ? 0.42 : -0.42);
    const d = dist + (k & 3) * 90;
    const off = (((k * 37) % 7) - 3) * 62;
    const x = pos.x + _cv1.x * d - Math.cos(base) * off;
    const z = pos.z + _cv1.z * d + Math.sin(base) * off;
    const s = cvDepthAt(x, z, yaw);
    if (s > bs) { bs = s; bx = x; bz = z; byaw = yaw; }
  }
  if (bs >= CV_MIN_DEPTH) cvPlace(bx, bz, byaw);
  else cvSpiralPlace(bx, bz, byaw, 5200, 600);
}

/** Open water NEAR the jet — a restart has to bring the deck to the wreck. */
function cvPlaceUnder() {
  const p = G.player, pos = p.root.position;
  p.forward(_cv1); _cv1.y = 0; _cv1.normalize();
  cvSpiralPlace(pos.x, pos.z, Math.atan2(-_cv1.x, -_cv1.z), 3600, 700);
}

/**
 * Put the jet on the shuttle. `s` is how far down the catapult track it has run, so
 * the same function serves the ready pose, every frame of the stroke and the skip.
 * G.player.bank/climb are written too: this system runs AFTER flight at order
 * 20 and overwrites its output, and seeding its state is what makes the hand-back at
 * the end of the sequence continuous instead of a one-frame snap.
 */
function cvSetOnDeck(s, pitch) {
  const p = G.player, lz = CV_CAT_Z0 - s;
  p.root.position.set(
    carrier.position.x + CV_CAT_X * _cvCos + lz * _cvSin,
    CV_DECK_Y + CV_JET_Y,
    carrier.position.z - CV_CAT_X * _cvSin + lz * _cvCos);
  p.root.rotation.set(pitch, carrier.rotation.y, 0);   // order YXZ: x is climb, y heading
  p.bank = 0; p.climb = pitch; p.turn01 = 0;           // §2: FLIGHT reads these back
  p.model.rotation.set(0, 0, 0);
  p.model.position.y = 0;
  p.root.updateMatrixWorld(true);
}

/** Re-seat the camera instantly. rdt = 10 makes every exponential damping in the
 *  chain an exact snap — the same trick step 12's ?ter= teleport uses, rather than
 *  duplicating seatCamera(). Two passes because the sky dome is pinned to the camera
 *  at order 31, i.e. BEFORE the camera moves at 90. */
function cvSnap() {
  G.player.root.updateMatrixWorld(true);
  for (let pass = 0; pass < 2; pass++)
    for (let i = 0; i < SYSTEMS.length; i++) {
      const n = SYSTEMS[i].name;
      if (n === 'camera' || n === 'launchcam' || n === 'sky') SYSTEMS[i].update(0, G.time, 10);
    }
}

/** Ship-local direction → world, written into `out`. Yaw only; the ship never heels. */
function cvOff(out, lx, ly, lz) {
  return out.set(lx * _cvCos + lz * _cvSin, ly, -lx * _cvSin + lz * _cvCos);
}

// ── launch state. 0 = the ship is scenery, 1 = jet on the shuttle waiting for the
//    click, 2 = the sequence is running (G.state 'launch'). ──
let _catPhase = 0, _catT = -1, _catFired = false, _catBeep = 0;
let _catSkip = false, _catSnap = false;
let _cvArmT = 0, _cvFlyDone = true, _cvClearSeen = -1, _cvHintT = 0;
const _cvSteam = { water: true };              // FX.explosion opts: white spray, not fire
const CV_T1 = CV_HOLD_T, CV_T2 = CV_HOLD_T + CV_STROKE_T;
const CV_T3 = CV_T2 + CV_CLIMB_T;

// ?ter= already teleported the jet, and ?autostart=1 is what every earlier step's
// verification and probes ride on — neither may be dragged onto a deck. ?launch
// forces the sequence anyway, which is the only way to photograph it.
const CV_LAUNCH_ON = !QS.has('ter') && (!G.autostart || QS.has('launch'));
const DEV_CV = Math.max(0, parseFloat(QS.get('cv') || '0') || 0);

/**
 * §13 hook — GAME FLOW's startGame() calls this to decide how a sortie opens, and flies
 * the jet from the CARRIER system at order 25 until launchComplete() hands control back.
 * Returns true if the sortie opens on the catapult, false if it should just open in
 * the air (autostart, or a dev teleport).
 */
function catapultStart() {
  if (!CV_LAUNCH_ON) return false;
  if (_catPhase !== 1) { cvPlaceUnder(); cvPark(); }   // a re-start: fresh deck, fresh jet
  _catPhase = 2; _catT = 0; _catFired = false; _catBeep = 0; _catSkip = false;
  _cvCamOn = false;
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('ENTER TO SKIP');
  return true;
}

/** Multiplayer opens in the air at a spawn point, never on the catapult: forget the
 *  deck parking (phase 1) so the launch system stops holding the jet to the shuttle. */
function cvRelease() {
  _catPhase = 0; _catT = -1; _catSkip = false; _cvCamOn = false;
}

/** …and its way back to the lobby: ship under the jet, jet on the shuttle, the same
 *  start-screen pose (phase 1) the page opened on. Only multiplayer calls this. */
function cvMenuPark() {
  cvPlaceUnder();
  _catPhase = 1; _catT = -1; _catSkip = false; _cvCamOn = false;
  cvPark();
}

/** Park the jet on the shuttle and seat the camera behind it. */
function cvPark() {
  cvSetOnDeck(0, 0);
  const p = G.player;
  p.speed = 0; p.boost01 = 0; p.boosting = false;
  cvSnap();
}

// A skip is a CUT, not a fast-forward. Edge-triggered here, consumed at order 25 —
// the same shape as SPACE's lock and C's flares. ENTER and nothing else: it is the one key
// no pilot touches. It used to be any key and any click, so the second half of a double-click
// on the start screen, a pull of the trigger or a hand on the stick cut the take-off short.
addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.repeat && _catPhase === 2) _catSkip = true;
});

let _cvSeed = QS.has('launch') || QS.has('flyby');

registerSystem('launch', 25, (dt, t, rdt) => {
  const p = G.player, pos = p.root.position;
  if (_cvSeed) { _cvSeed = false; cvDevSeed(); }

  if (_catPhase === 1) {
    cvSetOnDeck(0, 0);                         // hold the ready pose behind the start screen
    p.speed = 0; p.boost01 = 0; p.boosting = false;
  } else if (_catPhase === 2) {
    // the wave machine waits: bandits vectoring onto a jet the player cannot yet fly
    // is not an opening, it is an ambush
    G.waveState = 'active'; G.waveGrace = 0.6;
    _catT += dt;
    if (_catSkip) {
      _catSkip = false;
      cvSetOnDeck(CV_CAT_Z0 - CV_CAT_Z1 + 150, 0.28);
      pos.y = CV_DECK_Y + 52; p.speed = 96; p.boost01 = 0.10;
      cvSnap();
      _catPhase = 0; _catT = -1; G.waveState = 'idle';
      late.launchComplete();
    } else if (_catT < CV_T1) {
      // ── hold: engines up against the holdback, deck shaking, three beats ──
      cvSetOnDeck(0, 0);
      p.speed = 0;
      p.boost01 = smoothstep(0, CV_T1, _catT) * 0.5;
      p.boosting = _catT > CV_T1 * 0.45;
      late.FX.shake(0.13 * (0.35 + 0.65 * _catT / CV_T1) * 4.6 * dt);
      if (_catBeep < 3 && _catT >= 0.10 + _catBeep * 0.28) {
        _catBeep++;
        if (typeof late.SFX !== 'undefined') late.SFX.play('uiClick');
      }
    } else if (_catT < CV_T2) {
      // ── the stroke: constant acceleration down 96 units of track ──
      const u = _catT - CV_T1;
      if (!_catFired) {
        _catFired = true;
        late.FX.shake(0.75);
        p.model.localToWorld(_cv2.set(0, -0.4, 6.4));
        late.FX.explosion(_cv2, 0.55, _cvSteam);    // catapult steam off the shuttle
        if (typeof late.SFX !== 'undefined') late.SFX.play('cat');
        if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('LAUNCH');
      }
      cvSetOnDeck(0.5 * CV_ACC * u * u, smoothstep(0.74, 1, u / CV_STROKE_T) * 0.09);
      p.speed = CV_ACC * u;
      p.boost01 = 1; p.boosting = true;
      late.FX.shake(0.40 * 4.6 * dt);
    } else if (_catT < CV_T3) {
      // ── climb-out: the position is FLIGHT's again, only the attitude is scripted,
      //    so by the hand-over there is nothing left to snap ──
      const w = (_catT - CV_T2) / CV_CLIMB_T;
      p.bank = 0; p.climb = lerp(0.09, 0.30, smoothstep(0, 1, w));
      p.root.rotation.x = p.climb;
      p.root.rotation.y = carrier.rotation.y;
      p.model.rotation.z = 0;
      p.turn01 = 0;
      p.speed = lerp(CV_V_END, 96, w);
      p.boost01 = clamp01(1 - w * 0.85); p.boosting = w < 0.5;
      p.root.updateMatrixWorld(true);
      late.FX.shake(0.10 * 4.6 * dt);
    } else {
      _catPhase = 0; _catT = -1;
      p.boosting = false;
      G.waveState = 'idle';                    // …and the fight opens
      late.launchComplete();
    }
    if (_catSnap) { _catSnap = false; cvSnap(); }
  } else if (G.state === 'playing') {
    cvFlyby(dt);
  }

  // The deck is only ground once nothing is standing on it: while the catapult owns the
  // jet, step 12's contact test would read the deck under the wheels as a strike. Set
  // AFTER the phase logic (and before the terrain system at order 34) so the frame a
  // skip or a hand-over lands on is already solid.
  _cvSolid = _catPhase === 0;

  // ── scenery upkeep: distance LOD, the turning antenna, the wake on the swell ──
  const dx = pos.x - carrier.position.x, dz = pos.z - carrier.position.z;
  const d2 = dx * dx + dz * dz;
  const vis = d2 < CV_VIS * CV_VIS;
  if (carrier.visible !== vis) carrier.visible = vis;
  if (!vis) return;
  const near = d2 < CV_AIR_VIS * CV_AIR_VIS;
  if (cvAir.visible !== near) { cvAir.visible = near; cvRadar.visible = near; }
  if (near) cvRadar.rotation.y -= rdt * 0.5;
  const wk = d2 < 1500 * 1500;
  if (cvWake.visible !== wk) cvWake.visible = wk;
  if (wk) cvWakeStep(t);
}, { always: true });

// ── the launch camera (order 90.5: AFTER step 2's chase cam at 90, BEFORE the shake
//    at 91, so the rumble still lands on top of it). It is a deck-edge camera abeam
//    the shuttle, and it is deliberately SLOW: during the stroke the jet rips away
//    from the lens, which is the entire shot. It then BLENDS to the chase pose and
//    reaches it exactly at hand-over, so control changes hands with nothing to snap.
const CV_CAM = [-13, 15, 41], CV_CAM_AIM = [0, 1.0, -16];
// The START SCREEN gets its own pose. The launch pose looks straight down an empty deck,
// so the bottom half of the menu was bare grey apron. This one sits OUTBOARD OF THE PORT
// DECK EDGE, low and level with the hero jet: water and the ship's flank in the lower
// third, the deck and the jet across the middle, sky above. Off the PORT side on purpose
// — the island tower is at local x +14 rising to +36 over the deck, and a starboard pose
// with the jet parked at (-9, 54) put the lens inside it (that grey slab across the top
// third of the old menu was the inside of the bridge).
const CV_CAM_MENU = [-22, 6, 16], CV_CAM_MENU_AIM = [-2, 0.5, -9];
const CV_CAM_K = 3.4;
const _cvCamP = new THREE.Vector3();
let _cvCamOn = false;

registerSystem('launchcam', 90.5, (dt, t, rdt) => {
  if (_catPhase === 0) return;
  const pos = G.player.root.position;
  let blend = 0;                               // 0 = deck camera, 1 = step 2's chase cam
  if (_catPhase === 2) {
    if (_catT >= CV_T2) blend = lerp(0.55, 1, smoothstep(0, 1, (_catT - CV_T2) / CV_CLIMB_T));
    else if (_catT >= CV_T1) blend = smoothstep(0.62, 1, (_catT - CV_T1) / CV_STROKE_T) * 0.55;
  }
  if (blend >= 0.999) return;
  const C = _catPhase === 1 ? CV_CAM_MENU : CV_CAM;
  const A = _catPhase === 1 ? CV_CAM_MENU_AIM : CV_CAM_AIM;
  cvOff(_cv3, C[0], C[1], C[2]).add(pos);
  // rdt, never dt: a camera move is not slow-motion
  if (_cvCamOn) _cvCamP.lerp(_cv3, 1 - Math.exp(-CV_CAM_K * rdt));
  else { _cvCamOn = true; _cvCamP.copy(_cv3); }
  cvOff(_cv4, A[0], A[1], A[2]).add(pos);
  _cv5.copy(camera.position);                  // the chase pose order 90 just wrote
  camera.position.lerpVectors(_cvCamP, _cv5, blend);
  _cv4.lerp(_camAim, blend);
  camera.lookAt(_cv4);
  camera.rotateZ(_camRoll * blend);
}, { always: true });

/** The foam rides the real swell — a flat strip over 8.6-unit waves reads as a decal. */
function cvWakeStep(t) {
  const a = cvWakeGeo.attributes.position, arr = a.array;
  const cx = carrier.position.x, cz = carrier.position.z;
  for (let k = 0; k < cvWkLX.length; k++) {
    const lx = cvWkLX[k], lz = cvWkLZ[k];
    arr[k * 3 + 1] = seaHeight(cx + lx * _cvCos + lz * _cvSin,
      cz - lx * _cvSin + lz * _cvCos, t) + 0.45;
  }
  a.needsUpdate = true;
}

/**
 * The flyby bonus. A cleared wave arms it for CV_ARM_T and, if the ship is already
 * over the horizon, recycles it ahead of the jet — the same sleight of hand step 10
 * uses for islands and clouds, and the only way a fixed vessel is ever reachable
 * again once you are 4 km downrange.
 */
function cvFlyby(dt) {
  const pos = G.player.root.position;
  if (G.waveState === 'clearing' && _cvClearSeen !== G.wave) {
    _cvClearSeen = G.wave;
    const dx = pos.x - carrier.position.x, dz = pos.z - carrier.position.z;
    if (dx * dx + dz * dz > CV_RECY * CV_RECY) cvPlaceAhead(CV_AHEAD);
    _cvArmT = CV_ARM_T; _cvFlyDone = false; _cvHintT = CV_HINT_T;
  }
  if (_cvArmT <= 0) return;
  _cvArmT -= dt;
  if (_cvHintT > 0) {
    _cvHintT -= dt;
    // deliberately late: the flow system's own WAVE CLEAR toast owns the first 2 s
    if (_cvHintT <= 0 && !_cvFlyDone && typeof late.HUD !== 'undefined' && late.HUD.toast)
      late.HUD.toast('CARRIER AHEAD - LOW PASS');
  }
  if (_cvFlyDone || G.boss) return;
  const dx = pos.x - carrier.position.x, dz = pos.z - carrier.position.z;
  if (dx * dx + dz * dz > CV_FLY_R * CV_FLY_R) return;
  if (pos.y > CV_DECK_Y + CV_FLY_ALT) return;
  _cvFlyDone = true;
  _cv2.set(carrier.position.x, CV_DECK_Y + 30, carrier.position.z);
  late.addScore(CV_FLY_PTS, _cv2);
  late.FX.shake(0.5);                               // the salute
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('CARRIER FLYBY  +' + CV_FLY_PTS);
  if (typeof late.SFX !== 'undefined') late.SFX.play('uiClick');
}

/**
 * §9 hook — resetRun() calls this so the section keeps ownership of its own state.
 * Without it a restart carried the flyby statics over: _cvClearSeen still held the last
 * cleared wave (so with ?wave=N the repeated wave could never arm), and a run that ended
 * inside the CV_ARM_T window arrived with _cvArmT > 0 and _cvFlyDone false, which paid
 * the flyby bonus out on the opening pass of a fresh sortie.
 */
function cvResetRun() { _cvArmT = 0; _cvFlyDone = true; _cvClearSeen = -1; _cvHintT = 0; }

// ── initial placement. With the catapult on, the ship is put so the shuttle sits at
//    the world origin — which is where step 12 deliberately left 2400 units of open
//    water, with the first coastline down the launch heading. ──
if (CV_LAUNCH_ON) { cvPlace(-CV_CAT_X, -CV_CAT_Z0, 0); _catPhase = 1; cvPark(); }
else cvPlaceAhead(DEV_CV > 0 ? DEV_CV : 560);

/**
 * dev: ?launch=<t> forces the sequence and ages it to t seconds (headless Chrome only
 * ever renders ~frame 1, so this is the only way to photograph the stroke), ?flyby=1
 * puts the ship under the nose with the bonus armed, ?cv=<d> sets the standoff of the
 * airborne placement. Screenshot only — absent from normal play.
 */
function cvDevSeed() {
  const L = QS.get('launch');
  if (L !== null) {
    if (_catPhase === 1) late.startGame();           // → catapultStart(), so phase 2 is real
    if (_catPhase === 2) {                      // (?autostart already ran startGame)
      const age = parseFloat(L);
      _catT = (isNaN(age) || age <= 0) ? CV_T1 + CV_STROKE_T * 0.62 : age;
      _catFired = _catT >= CV_T1; _catBeep = 3; // no SFX/FX replay for a frame-1 pose
      // the climb-out hands the POSITION back to FLIGHT, so an aged frame has to be
      // flown there by hand — one frame of integration would leave it on the shuttle
      if (_catT > CV_T2) {
        const w = clamp01((_catT - CV_T2) / CV_CLIMB_T);
        const pitch = lerp(0.09, 0.30, smoothstep(0, 1, w));
        const d = (CV_V_END + 96) * 0.5 * (_catT - CV_T2);
        cvSetOnDeck(CV_CAT_Z0 - CV_CAT_Z1 + d * Math.cos(pitch * 0.6), pitch);
        G.player.root.position.y += d * Math.sin(pitch * 0.6);
      }
      _catSnap = true;
    }
  }
  if (QS.get('flyby') === '1') {
    const p = G.player, pos = p.root.position;
    p.forward(_cv1); _cv1.y = 0; _cv1.normalize();
    // offset to starboard so the pass runs down the port side of the island rather
    // than straight through it
    cvPlace(pos.x + _cv1.x * 122 - _cv1.z * 26, pos.z + _cv1.z * 122 + _cv1.x * 26,
      Math.atan2(-_cv1.x, -_cv1.z) - 0.55);
    pos.y = CV_DECK_Y + 56;   // above the mast, so the pass is not a near miss
    _cvArmT = CV_ARM_T; _cvFlyDone = false; _cvHintT = 0;
    // park the wave machine: startWave's own banner would land on the same frame and
    // overwrite the toast this flag exists to photograph
    G.waveState = 'active'; G.waveCount = 0; G.waveSpawned = 0; G.waveGrace = 60;
    cvSnap();
  }
}

export {
  CV_ACC,
  CV_AHEAD,
  CV_ARM_T,
  CV_CAT_X,
  CV_CAT_Z0,
  CV_CAT_Z1,
  CV_DECK_PLAN,
  CV_DECK_Y,
  CV_FLY_ALT,
  CV_FLY_PTS,
  CV_FLY_R,
  CV_HULL_PLAN,
  CV_ISL_TOP,
  CV_LAUNCH_ON,
  CV_PARKED,
  CV_RECY,
  CV_T1,
  CV_T2,
  CV_T3,
  CV_V_END,
  _catPhase,
  _catT,
  _cvArmT,
  _cvFlyDone,
  _cvSolid,
  carrier,
  catapultStart,
  cvAir,
  cvDepthAt,
  cvFlyby,
  cvHeightAt,
  cvMats,
  cvMenuPark,
  cvPark,
  cvPlace,
  cvPlaceAhead,
  cvPlaceUnder,
  cvRadar,
  cvRelease,
  cvResetRun,
  cvSetOnDeck,
  cvSnap,
  cvWakeStep,
};
