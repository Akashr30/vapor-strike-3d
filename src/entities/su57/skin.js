// VAPOR STRIKE — src/entities/su57/skin.js

import * as THREE from 'three';
import { late } from '../../core/late.js';
import { G, registerSystem } from '../../core/boot.js';
import { clamp, damp, smoothstep } from '../../core/math.js';
import { FX_LOW, renderer, scene } from '../../render/renderer.js';
import { SUN_DIR, sunLight } from '../../render/sky.js';
import { NATURE, natQuiet, natRng } from '../../world/nature.js';
import { HAZE_U, HULL, SKY_GLSL } from '../../world/haze.js';
import { TILE_GLSL, natBake, natCompile, natLater, natSoon } from '../../world/landArt.js';
import { CLOUD_GLSL, SUN_U } from '../../world/land.js';
import { DRESS } from './factory.js';
import { FIN, H, LIFT, PLAN, SHEET, WIDE, buildAirframe, finCam } from './airframe.js';

// ══════════════════════════════════════════════════════════════
// SECTION: JET SKIN — what the jets are made of  (NATURE only)
//
// createSu57() still builds the classic jet, part by part, because its random numbers belong
// to the game. Then DRESS.jet() (factory.js calls it) hangs the shape of airframe.js on two of
// its meshes, the skin and the canopy, and stops drawing the rest.
//  • LINES: one sheet for every jet: panel joints, hatches with saw teeth, fasteners, dirt that
//    runs back from them. Drawn as ink, then turned into slopes once, by the GPU.
//  • PAINT: one sheet for the player, one for the bandits: splinter camouflage, stars, numbers.
//  • LIGHT: sun, sky, what the sea throws back, and the sky mirrored in satin paint: a flat top
//    seen from behind is as bright as the sky it looks at. Round the engines it is bare metal.
//  • The player's jet also throws a shadow on itself (a small depth map from the sun's side) and
//    moves its tailplanes, fins and flaps with the stick.
// Visual only. No THREE object is made after boot.
// ══════════════════════════════════════════════════════════════
const RS = 2048;                                  // the sheets, in texels
/** Colours by side. `share` = how much of the paint each tone gets. */
const PAINT = {
  player: { tones: ['#77838c', '#4a5660', '#9aa4ab'], share: [0.40, 0.38, 0.22], under: '#8fa0ac', edge: '#a4acb1', nose: '#5b666f', mark: '#b4252c', rim: '#e6e8e6', no: '57', trim: null },
  enemy: { tones: ['#3f454b', '#282d32', '#555c63'], share: [0.42, 0.40, 0.18], under: '#363c42', edge: '#5a6166', nose: '#23282c', mark: '#b8232b', rim: '#b9bab6', no: '', trim: '#971d25' },
};
/** What skin.js hands to carrier.js and crash.js: the shape for one of many, the bandits' and the player's material. All null with nature off. */
const JET = { low: null, skin: null, glass: null, wreck: null };

/** What the lines are drawn with on a sheet's canvas. Three inks: red = how deep a groove is, green = dirt, blue = a plate with
 *  a shade of its own. `k` = how much larger everything is than on a jet (the bomber's panels are). */
function pen(g, rnd, k = 1) {
  const path = (P, shut) => { g.beginPath(); P.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z))); if (shut) g.closePath(); };
  const groove = (P, w = 0.014, a = 0.8, shut = false) => { path(P, shut); g.lineWidth = w * k * 0.70; g.strokeStyle = `rgba(255,0,0,${a * 0.9})`; g.stroke(); };
  /** Fasteners along a line, a little to both sides of it. */
  const studs = (P, gap = 0.055, a = 0.22, off = 0.030) => {
    g.fillStyle = `rgba(255,0,0,${a})`; gap *= k; off *= k; const r = 0.0075 * k;
    for (let i = 0; i + 1 < P.length; i++) {
      const [x0, z0] = P[i], [x1, z1] = P[i + 1], l = Math.hypot(x1 - x0, z1 - z0), nx = -(z1 - z0) / l * off, nz = (x1 - x0) / l * off;
      for (let d = gap / 2; d < l; d += gap) for (const s of off ? [-1, 1] : [0]) { const t = d / l; g.beginPath(); g.ellipse(x0 + (x1 - x0) * t + nx * s, z0 + (z1 - z0) * t + nz * s, r, r, 0, 0, 7); g.fill(); }
    }
  };
  const seam = (P, w, a) => { groove(P, w, a); studs(P); };
  /** A hatch: its own shade, a groove round it, fasteners inside, dirt running back from its rear edge. */
  const hatch = (P, w = 0.015, a = 0.85, dirt = 1) => {
    path(P, true); g.fillStyle = `rgba(0,0,255,${0.12 + 0.76 * rnd()})`; g.fill(); groove(P, w, a, true);
    const c = P.reduce((s, p) => [s[0] + p[0] / P.length, s[1] + p[1] / P.length], [0, 0]); studs([...P, P[0]].map(([x, z]) => [x + (c[0] - x) * 0.0 + Math.sign(c[0] - x) * 0.032 * k, z + Math.sign(c[1] - z) * 0.032 * k]), 0.05, 0.22, 0);
    if (dirt) { const x = P.map((p) => p[0]), z = Math.max(...P.map((p) => p[1])); streaks(Math.min(...x), Math.max(...x), z, 0.5 * k, 10 * dirt, 0.30); }
  };
  /** Dirt carried back by the air: thin, fading streaks from a line across. */
  const streaks = (x0, x1, z, len, n, a) => {
    for (let i = 0; i < n; i++) {
      const x = x0 + (x1 - x0) * rnd(), l = len * (0.25 + 0.75 * rnd()), w = (0.008 + 0.03 * rnd() * rnd()) * k, h = a * (0.3 + 0.7 * rnd()), q = g.createLinearGradient(0, z, 0, z + l);
      q.addColorStop(0, `rgba(0,255,0,${h})`); q.addColorStop(0.25, `rgba(0,255,0,${h * 0.7})`); q.addColorStop(1, 'rgba(0,255,0,0)');
      g.fillStyle = q; g.fillRect(x - w / 2, z, w, l);
    }
  };
  /** A saw-toothed line from a to b. */
  const saw = (x0, z0, x1, z1, n, d) => { const P = [[x0, z0]]; for (let i = 0; i < n; i++) { P.push([x0 + (x1 - x0) * (i + 0.5) / n, z0 + (z1 - z0) * (i + 0.5) / n + d], [x0 + (x1 - x0) * (i + 1) / n, z0 + (z1 - z0) * (i + 1) / n]); } return P; };
  /** A door with saw teeth across both ends. */
  const door = (x0, z0, x1, z1, n = 2, d = 0.10, w) => hatch([...saw(x0, z0, x1, z0, n, -d), ...saw(x1, z1, x0, z1, n, d)], w);
  const box = (x0, z0, x1, z1, w, dirt) => hatch([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], w, 0.8, dirt);
  return { path, groove, studs, seam, hatch, streaks, door, box };
}

/** The jets' sheet of lines. */
function drawLines() {
  const cv = document.createElement('canvas'), S = RS, g = cv.getContext('2d'), rnd = natRng(0x4C494E45);
  cv.width = cv.height = S; g.fillStyle = '#000'; g.fillRect(0, 0, S, S); g.globalCompositeOperation = 'lighter';
  const sz = S / SHEET.ZL, half = S / 2, sx = half / SHEET.X;
  const top = () => g.setTransform(sx, 0, 0, sz, 0, -SHEET.Z0 * sz), belly = () => g.setTransform(sx, 0, 0, sz, half, -SHEET.Z0 * sz);
  const { path, groove, seam, hatch, streaks, door, box } = pen(g, rnd);
  const blade = (x) => 2.27 - (x - 2.36) * 0.373, ail = (x) => 1.80 - (x - 3.60) * 0.373, lead = (x) => -2.02 + (x - 2.2) * 1.1115, back = (x) => 2.87 - (x - 2.3) * 0.373;

  // ── what both sides of a wing share: the flap along its leading edge, spars, ribs, flaperon, aileron
  const wing = (skew) => {
    const at = (x, c) => [x, lead(x) + (back(x) - lead(x)) * c];
    groove([[2.24, -1.62], [2.30, lead(2.30) + 0.40], [4.86, lead(4.86) + 0.20]], 0.022, 0.95);
    for (const x of [3.12, 3.98]) groove([[x, lead(x) + 0.01], [x + 0.02, lead(x) + 0.33]], 0.016, 0.8);
    for (const c of [0.36, 0.60]) seam([at(2.26, c + skew), at(3.3, c + skew * 0.5), at(4.74, c - 0.04)], 0.012, 0.6);
    for (const [x, a, b] of [[2.78, 0.20, 0.60], [3.34, 0.36, 0.86], [3.80, 0.18, 0.60], [4.28, 0.36, 0.84]]) seam([at(x, a), at(x + 0.03, b)], 0.012, 0.6);
    groove([[2.36, 2.90], [2.36, blade(2.36)], [3.56, blade(3.56)], [3.56, 2.46]], 0.026, 1);
    groove([[3.60, 2.44], [3.60, ail(3.60)], [4.74, ail(4.74)], [4.74, 2.0]], 0.026, 1);
    streaks(2.36, 3.56, 2.05, 0.9, 34, 0.34); streaks(3.6, 4.74, 1.6, 0.8, 26, 0.30);
    groove([[4.62, 0.72], [4.62, 1.96]], 0.014, 0.7);
  };
  /** Frames across a body, each to the edge of what is there. */
  const frames = (list) => { for (const [z, x0, x1, dz = 0] of list) seam([[x0, z], [Math.min(x1, WIDE(z) - 0.02), z + dz]], 0.012, 0.62); };

  // ── the top
  top(); g.save(); path([[0, SHEET.Z0], [0, 6], [2.2, 6], ...[5.0, 4.0, 3.02, 2.9, 1.95, 1.7, 1.05, 0.87, -2.02, -2.18, -3.47, -3.5, -4, -4.6, -5.2, -5.8, -6.4, -7, -7.3].map((z) => [WIDE(z) + 0.03, z])], true); g.clip();
  groove([[0, -6.22], [0.20, -6.14], [0.60, -5.92]], 0.024, 1);                                                    // the radome's joint
  frames([[-5.55, 0, 1, 0.05], [-4.62, 0.34, 1], [-3.42, 0.36, 1.2, 0.10], [-2.42, 0.16, 1.4, 0.16], [-1.62, 0.17, 2.3], [-0.78, 0.17, 2.3], [0.10, 0.17, 2.3], [1.02, 0.17, 2.3], [1.92, 0.17, 2.3], [2.80, 0.17, 2.3], [3.64, 0.17, 1.0], [4.42, 0.60, 2.2], [4.80, 0.17, 1.0]]);
  seam([[0.17, -2.30], [0.17, 5.2]], 0.014, 0.75); seam([[0.68, -2.36], [0.74, 0.4], [0.70, 5.1]], 0.012, 0.6);
  seam([[2.235, -1.95], [2.235, 3.0]], 0.014, 0.75);
  groove([[1.0, -2.36], [2.22, -2.03]], 0.030, 1); groove([[1.0, -2.36], [0.98, -3.5]], 0.022, 0.9);               // the LEVCON and its hinge
  for (const [a, b] of [[-5.42, -4.92], [-4.82, -4.30]]) hatch([[0.44, a], [WIDE(a) - 0.08, a + 0.02], [WIDE(b) - 0.08, b], [0.47, b]]);
  door(0.78, -1.50, 1.24, -0.88); door(0.24, -1.52, 0.60, -0.90); door(1.36, -0.66, 1.98, -0.02, 3); door(0.24, 0.22, 0.62, 0.90); door(0.84, 0.24, 1.06, 0.90, 1);
  // the long lids over the engines
  door(1.17, 0.22, 1.87, 1.86, 3, 0.12, 0.020); door(1.17, 2.04, 1.87, 4.26, 3, 0.12, 0.020); seam([[1.52, 0.2], [1.52, 4.3]], 0.010, 0.5);
  door(0.24, 2.94, 0.60, 3.52); door(0.24, 1.16, 0.60, 1.80); box(1.98, 0.30, 2.14, 1.4, 0.013, 0);
  // grilles
  for (const [x0, z0, x1, z1, n] of [[0.28, -2.16, 0.52, -1.80, 6], [0.84, 1.14, 1.05, 1.62, 8], [0.84, 2.16, 1.05, 2.60, 7]]) { box(x0, z0, x1, z1, 0.016, 2); for (let i = 1; i < n; i++) groove([[x0 + 0.02, z0 + (z1 - z0) * i / n], [x1 - 0.02, z0 + (z1 - z0) * i / n]], 0.022, 0.95); }
  wing(0.0);
  for (const [x, c, r] of [[2.62, 0.47, 0.09], [3.06, 0.48, 0.08], [3.58, 0.48, 0.075], [4.04, 0.47, 0.07], [3.06, 0.72, 0.06], [2.60, 0.74, 0.07]]) { g.beginPath(); g.ellipse(x, lead(x) + (back(x) - lead(x)) * c, r, r * 1.5, 0, 0, 7); g.fillStyle = `rgba(0,0,255,${0.2 + 0.5 * rnd()})`; g.fill(); g.lineWidth = 0.012; g.strokeStyle = 'rgba(255,0,0,.75)'; g.stroke(); }
  streaks(0.2, 2.2, 1.9, 1.6, 60, 0.20); streaks(1.1, 1.95, 4.2, 0.9, 60, 0.55); streaks(0.2, 1.0, 3.4, 1.9, 40, 0.34); streaks(1.0, 2.2, -2.0, 1.6, 40, 0.20);
  // the tailplanes lie out here too
  groove([[2.30, 3.40], [2.30, 5.50]], 0.013, 0.7); groove([[2.24, 4.95], [3.80, 5.10]], 0.013, 0.6); seam([[2.62, 3.78], [2.62, 5.45]], 0.011, 0.5); seam([[3.20, 4.40], [3.20, 5.4]], 0.011, 0.5); streaks(2.2, 3.8, 5.0, 0.5, 16, 0.3);
  g.restore();

  // ── the belly
  belly(); g.save(); path([[0, SHEET.Z0], [0, 6], [4.96, 6], [4.96, -2.6], [1.5, -3.4], [1.0, -4.2], [0.9, -7.4]], true); g.clip();
  groove([[0, -6.22], [0.20, -6.14], [0.60, -5.92]], 0.024, 1);
  frames([[-5.50, 0, 1], [-4.90, 0.24, 1], [-3.05, 0.24, 1.2], [-2.36, 0, 1.1], [0.62, 0, 1.1], [3.42, 0, 1.0], [4.42, 0, 2.2], [-1.0, 1.9, 2.3], [0.9, 1.9, 2.3], [2.4, 1.9, 2.3]]);
  door(0.005, -4.72, 0.20, -3.16, 1, 0.09, 0.022);                                                                 // nose wheel
  door(0.012, -2.10, 0.44, 0.46, 2, 0.13, 0.026); door(0.012, 0.80, 0.44, 3.22, 2, 0.13, 0.026); door(0.52, -1.7, 0.86, 0.2, 2); door(0.52, 0.9, 0.86, 2.9, 2);          // the weapon bays
  seam([[0.0, -6.1], [0.0, -4.8]], 0.012, 0.6); box(0.24, -5.9, 0.38, -5.6); box(0.10, 3.7, 0.36, 4.2);
  groove([[2.30, -1.0], [2.30, 1.8]], 0.016, 0.8); groove([[2.63, -0.9], [2.63, 1.7]], 0.016, 0.8); groove([[2.46, -1.1], [2.46, 1.9]], 0.018, 0.9);          // the side bays split down the middle
  wing(0.03); box(2.78, 1.0, 3.2, 1.45); box(3.40, 0.5, 3.75, 0.95);
  streaks(0.0, 0.9, 0.5, 1.4, 40, 0.34); streaks(0.0, 0.9, 3.2, 1.8, 50, 0.4); streaks(2.2, 2.7, 1.9, 0.8, 14, 0.3);
  groove([[2.30, 3.40], [2.30, 5.50]], 0.013, 0.7); seam([[2.75, 3.95], [2.75, 5.45]], 0.011, 0.5); seam([[3.35, 4.55], [3.35, 5.4]], 0.011, 0.5);
  g.restore();

  // ── the engine trunks: along them = across the strip, round them = down it (0 the outer side, 1 the inner)
  { const zx = 0.33 / 8.5 * S, a0 = 0.035 * S, a1 = 0.22 * S; g.setTransform(zx, 0, 0, a1, (0.655 + 3.3 / 8.5 * 0.33) * S, a0);
    const ln = (z0, a, z1, b, w = 0.016, k = 0.75) => groove([[z0, a], [z1, b]], w, k), rect = (z0, a, z1, b, w = 0.018) => { g.beginPath(); g.rect(z0, a, z1 - z0, b - a); g.fillStyle = `rgba(0,0,255,${0.12 + 0.76 * rnd()})`; g.fill(); g.strokeStyle = 'rgba(255,0,0,.85)'; g.lineWidth = w; g.stroke(); };
    for (const z of [-2.2, -1.5, -0.7, 0.3, 1.3, 2.3, 3.3, 4.42]) ln(z, 0, z, 1); for (const a of [0.12, 0.36, 0.62, 0.86]) ln(-2.5, a, 4.4, a, 0.007, 0.6);
    rect(-1.3, 0.40, 0.9, 0.58); rect(1.0, 0.40, 2.2, 0.58); rect(-1.9, 0.14, -0.9, 0.30); rect(-0.5, 0.14, 0.2, 0.30); rect(0.6, 0.14, 1.2, 0.30); rect(1.5, 0.12, 3.1, 0.34); rect(1.5, 0.64, 3.1, 0.86); rect(2.5, 0.40, 4.1, 0.58);
    // dirt runs along them
    for (let i = 0; i < 90; i++) { const z = -2.2 + 6 * rnd(), l = 0.4 + 1.4 * rnd(), a = rnd(), k = (0.12 + 0.3 * rnd()) * (z > 2 ? 1.5 : 1), q = g.createLinearGradient(z, 0, z + l, 0); q.addColorStop(0, `rgba(0,255,0,${k})`); q.addColorStop(1, 'rgba(0,255,0,0)'); g.fillStyle = q; g.fillRect(z, a, l, 0.004 + 0.012 * rnd()); } }

  // ── the fins: up them = across, along the jet = down
  { const ux = 0.33 / 2.05 * S, zy = 0.235 / 3.4 * S; g.setTransform(ux, 0, 0, zy, (0.150 + 0.25 / 2.05 * 0.33) * S, (0.015 - 1.55 / 3.4 * 0.235) * S);
    const F = (u) => FIN.root[0] + (FIN.tip[0] - FIN.root[0]) * u / FIN.h, B = (u) => FIN.root[1] + (FIN.tip[1] - FIN.root[1]) * u / FIN.h;
    seam([[0.30, F(0.30) + 0.30], [1.52, F(1.52) + 0.20]], 0.012, 0.7); seam([[0.30, B(0.30) - 0.55], [1.50, B(1.5) - 0.30]], 0.012, 0.6); groove([[1.36, F(1.36)], [1.36, B(1.36)]], 0.018, 0.9); seam([[0.74, F(0.74) + 0.2], [0.74, B(0.74)]], 0.011, 0.55);
    groove([[0.165, 1.6], [0.165, 5.0]], 0.022, 1); g.beginPath(); g.ellipse(0.02, 3.62, 0.13, 0.13, 0, 0, 7); g.lineWidth = 0.016; g.strokeStyle = 'rgba(255,0,0,.9)'; g.stroke();
    hatch([[0.36, 4.0], [0.62, 4.0], [0.62, 4.5], [0.36, 4.5]]); hatch([[0.86, 3.95], [1.24, 4.1], [1.24, 4.42], [0.86, 4.42]]); streaks(0.1, 1.6, 3.9, 1.0, 26, 0.34); }
  return cv;
}

/** What enemies/bomber.js needs to be made of the same stuff: the light (NOW), the shaders, ink → slopes. Empty with nature off. */
const SKIN = {};

/** The sheet of paint for one side. */
function drawPaint(side, S) {
  const P = PAINT[side], cv = document.createElement('canvas'), g = cv.getContext('2d'), rnd = natRng(side === 'player' ? 0x50 : 0x4F);
  cv.width = cv.height = S;
  const sx = S / PLAN.W, sz = S / PLAN.L, plan = () => g.setTransform(sx, 0, 0, sz, -PLAN.X0 * sx, -PLAN.Z0 * sz);
  const poly = (Q, fill, a = 1) => { g.beginPath(); Q.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z))); g.closePath(); g.globalAlpha = a; g.fillStyle = fill; g.fill(); g.globalAlpha = 1; };
  plan(); g.fillStyle = P.tones[0]; g.fillRect(PLAN.X0, PLAN.Z0, PLAN.W, PLAN.L);
  // splinter: the plan is cut by long straight lines, again and again, and every piece gets a tone. Neighbours of one tone
  // run together, so no two shapes are alike. Darker along the middle, lighter toward the edges, as they are painted.
  const area = (Q) => { let a = 0; Q.forEach(([x, z], i) => { const [u, v] = Q[(i + 1) % Q.length]; a += x * v - u * z; }); return Math.abs(a) / 2; };
  const ANG = [0.50, -0.50, 1.05, -1.05, 0.12, -0.85, 0.80];
  const cut = (Q, deep) => {
    const A = area(Q);
    if (A < 0.9 + 1.6 * rnd() || deep > 9) {
      const c = Q.reduce((s, p) => [s[0] + p[0] / Q.length, s[1] + p[1] / Q.length], [0, 0]), mid = clamp(1 - Math.abs(c[0]) / 2.6, 0, 1), r = rnd() - 0.22 * mid + 0.10;
      const t = r < P.share[1] ? 1 : r < P.share[1] + P.share[0] ? 0 : 2; poly(Q, P.tones[t]);
      // (a hair of its own colour closes the seam between two pieces)
      g.lineWidth = 0.012; g.strokeStyle = P.tones[t]; g.stroke(); return;
    }
    const c = Q.reduce((s, p) => [s[0] + p[0] / Q.length, s[1] + p[1] / Q.length], [0, 0]), a = ANG[Math.floor(rnd() * ANG.length)] + (rnd() - 0.5) * 0.2, r = Math.sqrt(A) * 0.22, x = c[0] + (rnd() - 0.5) * r, z = c[1] + (rnd() - 0.5) * r, nx = Math.cos(a), nz = Math.sin(a), lo = [], hi = [];
    Q.forEach((p, i) => { const q = Q[(i + 1) % Q.length], f = (p[0] - x) * nx + (p[1] - z) * nz, h = (q[0] - x) * nx + (q[1] - z) * nz; (f < 0 ? lo : hi).push(p); if (f < 0 !== h < 0) { const t = f / (f - h), m = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; lo.push(m); hi.push(m); } });
    if (lo.length > 2) cut(lo, deep + 1); if (hi.length > 2) cut(hi, deep + 1);
  };
  cut([[PLAN.X0, PLAN.Z0], [PLAN.X0 + PLAN.W, PLAN.Z0], [PLAN.X0 + PLAN.W, PLAN.Z0 + PLAN.L], [PLAN.X0, PLAN.Z0 + PLAN.L]], 0);
  // plain edges: the parts that let radar waves through are not camouflaged
  for (const s of [-1, 1]) {
    poly([[2.14, -2.22], [2.22, -2.08], [4.90, 0.80], [4.96, 1.05], [4.80, 1.05], [4.74, 0.90], [2.20, -1.86]].map(([x, z]) => [s * x, z]), P.edge);
    poly([[0.94, -3.54], [2.20, -2.20], [2.06, -2.16], [1.00, -3.28]].map(([x, z]) => [s * x, z]), P.edge);
    poly([[2.14, 3.06], [3.86, 4.98], [3.82, 5.14], [2.14, 3.24]].map(([x, z]) => [s * x, z]), P.edge);
    poly([[4.66, 0.6], [5.0, 0.9], [5.0, 2.1], [4.66, 2.1]].map(([x, z]) => [s * x, z]), P.trim || P.edge);
  }
  poly([[-0.8, -7.42], [0.8, -7.42], [0.8, -5.86], [0.20, -6.14], [0, -6.22], [-0.20, -6.14], [-0.8, -5.86]], P.nose);
  if (P.trim) for (const s of [-1, 1]) poly([[2.62, -1.60], [2.90, -1.29], [2.90, 2.6], [2.62, 2.7]].map(([x, z]) => [s * x, z]), P.trim, 0.0);
  // walkways, warnings, the ring round the tanker's plug
  g.lineWidth = 0.018; g.strokeStyle = P.trim ? 'rgba(20,22,24,.6)' : 'rgba(40,46,52,.55)';
  for (const s of [-1, 1]) { g.beginPath(); g.moveTo(s * 2.28, -1.5); g.lineTo(s * 2.28, 2.2); g.moveTo(s * 0.72, -2.1); g.lineTo(s * 0.80, 2.0); g.stroke(); }
  /** A five-pointed star with a rim, r = to its points. */
  const star = (x, y, r, kx = 1, ky = 1) => {
    for (const [k, c] of [[1.22, P.rim], [1, P.mark]]) { g.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, q = r * k * (i % 2 ? 0.40 : 1); g.lineTo(x + Math.cos(a) * q * kx, y + Math.sin(a) * q * ky); } g.closePath(); g.fillStyle = c; g.fill(); }
  };
  star(-3.36, 1.02, 0.36); star(3.36, 1.02, 0.36);
  // numbers on both sides of the nose: up is toward the middle, and the nose is where it is
  if (P.no) for (const s of [-1, 1]) { g.save(); g.translate(s * 0.475, -4.78); g.rotate(-s * Math.PI / 2); g.scale(1, 0.72); g.font = '700 0.36px "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 0.035; g.strokeStyle = P.rim; g.strokeText(P.no, 0, 0); g.fillStyle = P.mark; g.fillText(P.no, 0, 0); g.restore(); }
  // ── the fins, seen from the right and from the left
  for (const right of [false, true]) {
    const [u0, v0] = finCam(1.55, 0, right), [u1] = finCam(4.95, 0, right), [, v1] = finCam(1.55, 1, right), kz = (u1 - u0) / 3.4 * S, ku = (v1 - v0) / FIN.h * S;
    g.setTransform(kz, 0, 0, -ku, (u0 - 1.55 / 3.4 * (u1 - u0)) * S, (1 - v0) * S);           // (z along the jet, up the fin)
    const F = (u) => FIN.root[0] + (FIN.tip[0] - FIN.root[0]) * u / FIN.h;
    poly([[F(0) - 0.06, 0], [F(1.62) - 0.06, 1.62], [F(1.62) + 0.17, 1.62], [F(0.1) + 0.20, 0.1]], P.edge);
    poly([[3.4, 1.36], [5.2, 1.36], [5.2, 1.9], [3.4, 1.9]], P.trim || P.edge);
    star(4.06, 0.86, 0.27, 1, -1);
    if (P.no) { g.save(); g.translate(4.36, 0.36); g.scale(right ? -1 : 1, -1); g.font = '700 0.26px "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = P.rim; g.fillText(P.no, 0, 0); g.restore(); }
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return t;
}

if (NATURE) natQuiet(() => {
  const f = (v, n = 3) => Number(v).toFixed(n), lin = (c) => new THREE.Color(c);
  const hi = buildAirframe(true), low = buildAirframe(false);

  // ── ink → slopes: red, green = how the surface leans (its square root, or a shallow dent would be lost in 8 bits),
  //    blue = the dark of a groove, alpha = lighter or darker than the paint
  const reliefOf = (cv) => {
    const relief = new THREE.WebGLRenderTarget(RS, RS, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
    const ink = new THREE.CanvasTexture(cv); ink.generateMipmaps = false; ink.minFilter = THREE.LinearFilter;
    const m = new THREE.ShaderMaterial({ uniforms: { uInk: { value: ink } }, depthTest: false, depthWrite: false, vertexShader: 'varying vec2 u; void main() { u = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: `uniform sampler2D uInk; varying vec2 u;
${TILE_GLSL}
/* sheets of metal are never quite flat: shallow dents between the frames */
float dents( vec2 p ) { return 0.050 * gn( p * vec2( 21.0, 27.0 ), 4096, 3u ) + 0.030 * gn( p * vec2( 47.0, 58.0 ), 4096, 4u ); }
float high( vec2 p ) { return -texture2D( uInk, p ).r; }
void main() {
  vec2 e = vec2( 1.0 / ${f(RS, 1)}, 0.0 );
  vec2 g = 0.5 * vec2( high( u + e.xy ) - high( u - e.xy ), high( u + e.yx ) - high( u - e.yx ) );
  g += vec2( dents( u + e.xy ) - dents( u - e.xy ), dents( u + e.yx ) - dents( u - e.yx ) ) * 1.6;
  g = clamp( g, -0.5, 0.5 );
  vec4 k = texture2D( uInk, u ); float line = 0.4 * k.r + 0.15 * ( texture2D( uInk, u + e.xy ).r + texture2D( uInk, u - e.xy ).r + texture2D( uInk, u + e.yx ).r + texture2D( uInk, u - e.yx ).r );
  // weather: broad fading, then smears that follow the air
  float wide = 0.55 * gn( u * vec2( 13.0, 15.0 ), 4096, 7u ) + 0.45 * gn( u * vec2( 37.0, 29.0 ), 4096, 8u ), run = 0.6 * gn( u * vec2( 160.0, 15.0 ), 4096, 9u ) + 0.4 * gn( u * vec2( 330.0, 40.0 ), 4096, 10u );
  float tone = 0.16 * wide + 0.13 * run * smoothstep( -0.5, 0.6, wide ) + 0.05 * gn( u * 900.0, 4096, 11u ) + ( k.b > 0.02 ? 0.15 * ( k.b - 0.5 ) : 0.0 ) - 0.75 * k.g * ( 0.75 + 0.5 * run );
  gl_FragColor = vec4( 0.5 + 0.5 * sign( g ) * sqrt( abs( g ) * 2.0 ), line, 0.5 + 0.5 * clamp( tone, -1.0, 1.0 ) );
}` });
    const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const q = new THREE.Mesh(tri, m), sc = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); q.frustumCulled = false; sc.add(q);
    natCompile(relief, sc, cam); natBake(relief, () => renderer.render(sc, cam));
    return relief;
  };
  const relief = reliefOf(drawLines());

  // ── the shadow the player's jet throws on itself
  const SH = 1024, BOX = 8.3;                     // a square of the sun's view, half as wide as this
  const depth = new THREE.DepthTexture(SH, SH, THREE.UnsignedIntType); depth.compareFunction = THREE.LessEqualCompare; depth.magFilter = depth.minFilter = THREE.LinearFilter;
  const shade = new THREE.WebGLRenderTarget(SH, SH, { format: THREE.RedFormat, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: depth });
  natBake(shade, () => renderer.clear());

  const NOW = { ...HAZE_U, ...SUN_U, uSunC: { value: new THREE.Color() }, uSkyC: { value: new THREE.Color() }, uGndC: { value: new THREE.Color() }, uFogR: { value: new THREE.Vector2(500, 3400) },
    uFlash: { value: new THREE.Vector4(0, 0, 0, 0) }, uFlashC: { value: new THREE.Color() }, uRelief: { value: relief.texture }, uOwnT: { value: depth }, uOwnM: { value: new THREE.Matrix4() } };
  /* the moving surfaces: a point each turns about, and the axis (right side; the left one is its mirror image). A
     positive angle puts the trailing edge down (a fin's: outward), and the front of a LEVCON up. */
  const MOVE = `
uniform float uMove[ 12 ];
attribute vec4 aAtt;
const vec3 MO[ 5 ] = vec3[ 5 ]( vec3( 2.10, -0.035, 4.45 ), vec3( 1.88, 0.55, 3.72 ), vec3( 1.60, -0.03, -2.19 ), vec3( 2.96, -0.04, 2.046 ), vec3( 4.17, -0.10, 1.588 ) );
const vec3 MX[ 5 ] = vec3[ 5 ]( vec3( 1.0, 0.0, 0.0 ), vec3( ${f(Math.sin(FIN.lean), 4)}, ${f(Math.cos(FIN.lean), 4)}, 0.0 ), vec3( 0.9653, 0.0, 0.2610 ), vec3( 0.9366, -0.0312, -0.3490 ), vec3( 0.9363, -0.0490, -0.3478 ) );
void jetMove( inout vec3 p, inout vec3 n ) {
  if ( aAtt.z < 0.5 ) return;
  if ( aAtt.z > ${H.WHEEL - 0.5} ) {
    // the wheels fold forward round their tops; folded, there is nothing left of them
    float q = uMove[ 11 ], b = ( 1.0 - q ) * 1.5; vec3 o = aAtt.z > ${H.NOSE - 0.5} ? vec3( 0.0, -0.40, -3.92 ) : vec3( aAtt.z > ${H.WHEEL + 0.5} ? 1.62 : -1.62, -0.72, 0.80 );
    p -= o; p.yz = p.yz * cos( b ) + vec2( -p.z, p.y ) * sin( b ); n.yz = n.yz * cos( b ) + vec2( -n.z, n.y ) * sin( b ); p = p * step( 0.03, q ) + o; return;
  }
  float a = uMove[ int( aAtt.z + 0.5 ) ], side = mod( aAtt.z + 0.5, 2.0 ) < 1.0 ? 1.0 : -1.0; if ( a == 0.0 ) return;
  int k = int( ( aAtt.z - 0.5 ) * 0.5 ); vec3 o = MO[ k ], x = MX[ k ]; o.x *= side; x.yz *= side; p -= o;
  float c = cos( a ), s = sin( a );
  p = p * c + cross( x, p ) * s + x * dot( x, p ) * ( 1.0 - c ) + o; n = n * c + cross( x, n ) * s + x * dot( x, n ) * ( 1.0 - c );
}`;
  const LIGHT = `
uniform vec3 uSunC, uSkyC, uGndC;
uniform vec2 uFogR;
${SKY_GLSL}
vec3 toScreen( vec3 c ) {
#ifdef TONE_MAPPING
  c = toneMapping( c );
#endif
  return linearToOutputTexel( vec4( c, 1.0 ) ).rgb;
}
vec3 dec( vec3 c ) { return pow( max( c, 0.0 ), vec3( 2.2 ) ); }
/* what lies in that direction, as it is on screen; the rougher the surface, the softer the horizon */
vec3 around( vec3 R, float r ) {
  vec3 up = skyAt( normalize( vec3( R.x, abs( R.y ) + 0.01 + 0.22 * r, R.z ) ) ), sea = mix( hzHor * vec3( 0.52, 0.60, 0.66 ), vec3( 0.045, 0.115, 0.160 ) + 0.12 * hzHor, smoothstep( 0.0, 0.55, -R.y ) );
  return mix( sea, up, smoothstep( -0.03 - 0.55 * r, 0.03 + 0.40 * r, R.y ) );
}
/* the haze before a hull: none within the reach of a fight. Even a thin veil lifts what is dark on it to the brightness of the sea behind */
float hullHaze( float z ) { return hazeOf( max( z - 600.0, 0.0 ), uFogR - 600.0 ); }`;
  // (`move` = GLSL with a `void jetMove( inout vec3 p, inout vec3 n )`; `burnt` = how charred all of it is)
  const vert = (move, burnt = '0.0') => `
attribute vec2 aCam;
varying vec3 vN, vW, vO;
varying vec4 vU;
varying vec2 vA;
flat varying float vM;
varying float vCl, vFar;
${move}${CLOUD_GLSL}
void main() {
  vec3 p = position, n = normal; vO = p; jetMove( p, n );
  vec4 w = modelMatrix * vec4( p, 1.0 ), v = viewMatrix * w;
  vW = w.xyz; vFar = -v.z; vN = mat3( modelMatrix ) * n; vU = vec4( uv, aCam ); vA = vec2( aAtt.x / 255.0, max( aAtt.w / 255.0, ${burnt} ) ); vM = aAtt.y;
  vCl = cloudLight( w.xyz, 0.5 );
  gl_Position = projectionMatrix * v;
}`;
  // (`paint` = what the paint is like at a pixel: sets alb, rough, metal; `noz` = where the nozzles' flaps begin and how long they
  // are; `off` = how far from the skin its own shadow is asked for; `lean` = how steep the sheet's slopes are out there)
  const frag = ({ paint, noz, off, lean }) => `
uniform sampler2D uRelief, uPaint;
uniform highp sampler2DShadow uOwnT;
uniform mat4 uOwnM;
uniform float uOwn;
uniform vec3 uUnder, uFlashC;
uniform vec4 uFlash;
varying vec3 vN, vW, vO;
varying vec4 vU;
varying vec2 vA;
flat varying float vM;
varying float vCl, vFar;
${LIGHT}
float own( vec3 w ) {
  vec3 p = ( uOwnM * vec4( w, 1.0 ) ).xyz; float t = 1.1 / float( textureSize( uOwnT, 0 ).x );
  return 0.25 * ( texture( uOwnT, p + vec3( -0.4 * t, -t, 0.0 ) ) + texture( uOwnT, p + vec3( t, -0.4 * t, 0.0 ) ) + texture( uOwnT, p + vec3( 0.4 * t, t, 0.0 ) ) + texture( uOwnT, p + vec3( -t, 0.4 * t, 0.0 ) ) );
}
void main() {
  vec3 N = normalize( vN ), V = normalize( cameraPosition - vW ), alb, dx = dFdx( vW ), dy = dFdy( vW );
  vec4 r = texture2D( uRelief, vU.xy ); vec3 p = texture2D( uPaint, vU.zw ).rgb;
  float ao = vA.x, rough = 0.5, metal = 0.0, sheen = 1.0;
  if ( vM < 0.5 ) {
${paint}
    ao *= 1.0 - 0.5 * r.b;
    // grooves and dents lean the surface
    vec2 e = r.rg * 2.0 - 1.0; e *= abs( e ) * 0.5 * ${f(lean, 2)};
    vec3 a = cross( dy, N ), b = cross( N, dx ); float d = dot( dx, a );
    N = normalize( abs( d ) * N - sign( d ) * ( dot( e, dFdx( vU.xy ) ) * a + dot( e, dFdy( vU.xy ) ) * b ) );
  } else if ( vM < 1.5 ) {
    // ── the nozzle's flaps: steel, straw and blue where it gets hot, soot at the tips
    float k = clamp( ( vO.z - ${f(noz[0], 2)} ) / ${f(noz[1], 2)}, 0.0, 1.0 ), rib = abs( fract( vU.x * 11.11 * 3.0 - 0.33 ) - 0.5 );
    alb = mix( vec3( 0.330, 0.320, 0.310 ), vec3( 0.290, 0.205, 0.120 ), smoothstep( 0.02, 0.35, k ) );
    alb = mix( alb, vec3( 0.130, 0.125, 0.165 ), smoothstep( 0.35, 0.70, k ) ); alb = mix( alb, vec3( 0.045, 0.042, 0.042 ), smoothstep( 0.70, 1.0, k ) );
    alb *= 0.72 + 0.28 * smoothstep( 0.02, 0.10, rib ); metal = 0.85; rough = 0.42;
  }
  else if ( vM < 2.5 ) { alb = vec3( 0.006 ); sheen = 0.0; }
  else if ( vM < 3.5 ) { alb = vec3( 0.022, 0.024, 0.027 ); rough = 0.55; }
  else if ( vM < 4.5 ) { alb = vec3( 0.050, 0.052, 0.045 ); rough = 0.85; sheen = 0.4; }
  else if ( vM < 5.5 ) { alb = vec3( 0.34, 0.35, 0.35 ); rough = 0.40; }
  else if ( vM < 6.5 ) { alb = vec3( 0.010, 0.009, 0.012 ); rough = 0.10; sheen = 1.6; }
  else if ( vM < 7.5 ) { alb = vec3( 0.075, 0.090, 0.060 ); rough = 0.9; sheen = 0.3; }
  // (the inside of an intake wears the belly's paint near its lip)
  else if ( vM < 8.5 ) { alb = mix( vec3( 0.20 ), uUnder, smoothstep( 0.3, 0.9, vA.x ) ) * 0.9; rough = 0.5; }
  else { alb = vec3( 0.34, 0.35, 0.35 ); rough = 0.42; }
  // ── burnt (a wreck): soot over everything, bare edges where it broke
  if ( vA.y > 0.0 ) { alb = mix( alb, vec3( 0.014, 0.013, 0.012 ) * ( 0.6 + 0.9 * r.a ), vA.y ); rough = mix( rough, 0.95, vA.y ); metal *= 1.0 - vA.y; sheen *= 1.0 - 0.85 * vA.y; }

  // ── light
  float nl = max( dot( N, hzSun ), 0.0 ), nv = clamp( dot( N, V ), 0.03, 1.0 ), sun = vCl;
  if ( uOwn > 0.0 && nl > 0.0 ) sun *= mix( 1.0, own( vW + normalize( vN ) * ${f(off)} ), uOwn );
  float low = smoothstep( 0.02, 0.20, hzSun.y );
  vec3 dif = alb * ( 1.0 - metal ), f0 = mix( vec3( 0.045 ), alb, metal );
  // (the side toward the sun also gets the bright haze round it; what faces down, the light the sea throws up)
  vec3 sky = mix( uGndC * 1.35, uSkyC, 0.5 + 0.5 * N.y ) + uSunC * vCl * ( 0.10 * max( 0.35 + 0.65 * dot( N, hzSun ), 0.0 ) + 0.085 * ( 0.5 - 0.5 * N.y ) * low );
  vec3 c = dif * 0.31831 * ( uSunC * nl * sun + sky * ao );
  vec3 H = normalize( hzSun + V ); float a2 = max( rough * rough, 0.02 ); a2 *= a2; float nh = max( dot( N, H ), 0.0 ), d = nh * nh * ( a2 - 1.0 ) + 1.0, k = ( rough + 1.0 ) * ( rough + 1.0 ) * 0.125;
  c += uSunC * nl * sun * ( f0 + ( 1.0 - f0 ) * pow( 1.0 - max( dot( H, V ), 0.0 ), 5.0 ) ) * min( a2 / ( 3.14159 * d * d ) * 0.25 / ( ( nl * ( 1.0 - k ) + k ) * ( nv * ( 1.0 - k ) + k ) ), 14.0 ) * min( sheen, 1.0 );
  // (an explosion close by lights it for a moment)
  if ( uFlash.w > 0.0 ) { vec3 l = uFlash.xyz - vW; float q = length( l ); c += ( dif * 0.31831 + 0.02 ) * uFlashC * max( dot( N, l / q ) * 0.8 + 0.2, 0.0 ) * uFlash.w / ( 1.0 + q * q ); }
  // ── what it mirrors is added to what is on screen already
  vec3 F = ( f0 + ( max( vec3( 1.0 - rough ), f0 ) - f0 ) * pow( 1.0 - nv, 5.0 ) ) * sheen * ao * mix( 1.0, 0.72, rough );
  c = pow( dec( toScreen( c ) ) + F * dec( around( reflect( -V, N ), rough ) ), vec3( 1.0 / 2.2 ) );
  gl_FragColor = vec4( hazed( c, -V, hullHaze( vFar ) ), 1.0 );
}`;
  const VERT = vert(MOVE), FRAG = frag({ noz: [5.14, 0.80], off: 0.045, lean: 0.0042 * RS, paint: `    // ── paint. The belly is plain; only what is red goes round to it
    float under = step( 0.5, vU.x ), tone = r.a * 2.0 - 1.0, red = smoothstep( 0.04, 0.12, p.r - p.g ) * step( -3.0, vO.z );
    alb = mix( p, mix( uUnder * ( 0.90 + 0.6 * dot( p, vec3( 0.333 ) ) ), p, red ), under );
    rough = 0.54 - 0.14 * tone + 0.20 * r.b;
    // round the engines it is bare: titanium, browned by the heat toward the nozzle
    float bare = step( 4.42, vO.z ) * step( abs( abs( vO.x ) - 1.52 ), 0.60 ) * ( 1.0 - step( 0.7, vU.y ) * ( 1.0 - under ) );
    if ( bare > 0.5 ) { alb = mix( vec3( 0.300, 0.290, 0.280 ), vec3( 0.200, 0.160, 0.125 ), smoothstep( 4.5, 5.15, vO.z ) ); metal = 0.75; rough = 0.40 - 0.10 * tone; }
    alb *= ( 1.0 + 0.55 * tone ) * ( 1.0 - 0.52 * r.b );` });
  const still = new Array(12).fill(0), move = new Array(12).fill(0), down = new Array(12).fill(0); down[11] = 1;
  const skinOf = (side, own, m) => new THREE.ShaderMaterial({ ...(side === 'enemy' ? HULL : null), uniforms: { ...NOW, uPaint: { value: null }, uUnder: { value: lin(PAINT[side].under) }, uMove: { value: m }, uOwn: own }, vertexShader: VERT, fragmentShader: FRAG });
  const uOwn = { value: 0 }, skins = { player: skinOf('player', uOwn, move), enemy: skinOf('enemy', { value: 0 }, still), parked: skinOf('player', { value: 0 }, down) };
  skins.player.uniforms.uPaint.value = skins.parked.uniforms.uPaint.value = drawPaint('player', 2048);
  skins.enemy.uniforms.uPaint.value = drawPaint('enemy', 1024);
  renderer.initTexture(skins.player.uniforms.uPaint.value); renderer.initTexture(skins.enemy.uniforms.uPaint.value);

  // ── the canopy: a pane with a breath of gold on it, that mirrors the sky and lets the pilot show through
  const glass = new THREE.ShaderMaterial({ uniforms: NOW, transparent: true, premultipliedAlpha: true, depthWrite: false,
    vertexShader: `varying vec3 vN, vW; varying float vCl, vFar;
${CLOUD_GLSL}
void main() { vec4 w = modelMatrix * vec4( position, 1.0 ), v = viewMatrix * w; vW = w.xyz; vFar = -v.z; vN = mat3( modelMatrix ) * normal; vCl = cloudLight( w.xyz, 0.5 ); gl_Position = projectionMatrix * v; }`,
    fragmentShader: `varying vec3 vN, vW; varying float vCl, vFar;
${LIGHT}
void main() {
  vec3 N = normalize( vN ), V = normalize( cameraPosition - vW ), R = reflect( -V, N );
  float F = pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 5.0 ), s = max( dot( R, hzSun ), 0.0 );
  vec3 f = mix( vec3( 0.150, 0.118, 0.075 ), vec3( 1.0 ), F ), c = f * dec( around( R, 0.02 ) ) + f * uSunC * vCl * ( 0.9 * pow( s, 900.0 ) + 0.05 * pow( s, 60.0 ) );
  float a = mix( 0.34, 1.0, F ), h = hullHaze( vFar );
  gl_FragColor = vec4( mix( pow( c, vec3( 1.0 / 2.2 ) ), skyAt( -V ) * a, h ), a );
}` });

  const clip = new THREE.Matrix4().set(2, 0, 0, -1, 0, 2, 0, -1, 0, 0, 2, -1, 0, 0, 0, 1);      // a picture's 0..1 as clip space
  // ── hanging it on a jet that createSu57() has just made
  const none = new THREE.MeshBasicMaterial({ visible: false });
  DRESS.jet = (root, livery, detail) => {
    const A = detail === 'low' ? low : hi, [skin, pane, ...rest] = root.children;
    skin.geometry = A.skin; skin.material = skins[livery];
    pane.geometry = A.glass; pane.material = glass; pane.userData.fine = true;      // (too small to see from afar: enemies.js)
    for (const m of rest) m.material = none;
    return root;
  };
  const body = G.player.model.children[0]; let deckY = 0, wheels = 0;
  DRESS.jet(body, 'player', 'high'); natSoon(body);
  JET.low = low; JET.skin = skins; JET.glass = glass;
  Object.assign(SKIN, { NOW, LIGHT, vert, frag, reliefOf, clip });

  // ── each frame, once the camera stands where it will: the light, the shadow on itself, the moving surfaces
  const hemi = scene.children.find((o) => o.isHemisphereLight), hero = body.children[0];
  const cast = new THREE.ShaderMaterial({ colorWrite: false, side: THREE.DoubleSide, uniforms: { uMove: { value: move }, uM: { value: new THREE.Matrix4() } },
    vertexShader: `uniform mat4 uM;${MOVE}\nvoid main() { vec3 p = position, n = normal; jetMove( p, n ); gl_Position = uM * modelMatrix * vec4( p, 1.0 ); }`, fragmentShader: 'void main() { gl_FragColor = vec4( 1.0 ); }' });
  const twin = new THREE.Mesh(hi.skin, cast), sc = new THREE.Scene(), cam = new THREE.Camera(), X = new THREE.Vector3(), Y = new THREE.Vector3(), O = new THREE.Vector3();
  twin.frustumCulled = false; twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = false; sc.matrixWorldAutoUpdate = false; sc.add(twin); natCompile(shade, sc, cam);
  function step(dt) {
    const u = NOW, p = G.player;
    u.uSunC.value.copy(sunLight.color).multiplyScalar(sunLight.intensity);
    u.uSkyC.value.copy(hemi.color).multiplyScalar(hemi.intensity); u.uGndC.value.copy(hemi.groundColor).multiplyScalar(hemi.intensity);
    u.uFogR.value.set(scene.fog.near, scene.fog.far);
    const L = late.fxLight; if (L) { u.uFlash.value.set(L.position.x, L.position.y, L.position.z, L.intensity); u.uFlashC.value.copy(L.color); }
    // the stick moves them: pitch the tailplanes together, roll them and the ailerons apart
    const up = clamp(p.pitchInput || 0, -1, 1), rl = clamp(p.rollInput || 0, -1, 1), to = (i, a) => { move[i] = damp(move[i], a, 9, dt); };
    to(1, -0.20 * up + 0.13 * rl); to(2, -0.20 * up - 0.13 * rl); to(3, 0.06 * rl); to(4, -0.06 * rl); to(5, -0.07 - 0.16 * Math.max(up, 0)); to(6, -0.07 - 0.16 * Math.max(up, 0));
    to(7, 0.05 + 0.16 * rl); to(8, 0.05 - 0.16 * rl); to(9, 0.30 * rl); to(10, -0.30 * rl);
    // on the deck it stands on its wheels; once it is off, they fold
    const on = late._catPhase > 0; if (late._catPhase === 1) deckY = p.root.position.y;
    if (on && p.root.position.y < deckY + 1.5) wheels = 1; else wheels = Math.max(0, wheels - dt / 2.2);
    move[11] = smoothstep(0, 1, wheels); body.position.y = LIFT * move[11];
    // its own shadow
    uOwn.value = FX_LOW || !p.model.visible ? 0 : smoothstep(0.015, 0.07, SUN_DIR.y);
    if (uOwn.value <= 0) return;
    hero.updateWorldMatrix(true, false); twin.matrixWorld.copy(hero.matrixWorld);
    O.set(0, 0, -0.8).applyMatrix4(hero.matrixWorld); X.set(SUN_DIR.z, 0, -SUN_DIR.x).normalize(); Y.crossVectors(SUN_DIR, X);
    const s = 0.5 / BOX;
    u.uOwnM.value.set(X.x * s, X.y * s, X.z * s, 0.5 - O.dot(X) * s, Y.x * s, Y.y * s, Y.z * s, 0.5 - O.dot(Y) * s, -SUN_DIR.x * s, -SUN_DIR.y * s, -SUN_DIR.z * s, 0.5 + O.dot(SUN_DIR) * s, 0, 0, 0, 1);
    cast.uniforms.uM.value.multiplyMatrices(clip, u.uOwnM.value);
    const keep = renderer.getRenderTarget(), auto = renderer.autoClear;
    renderer.setRenderTarget(shade); renderer.autoClear = false; renderer.clear(true, true, false); renderer.render(sc, cam);
    renderer.setRenderTarget(keep); renderer.autoClear = auto;
  }
  natLater(() => step(0));
  registerSystem('jetskin', 91.15, step, { always: true });
  if (G.dev) window.__JET = { NOW, skins, glass, hi, low, relief, shade, move, step };
}, 0x534B494E);

export {
  JET,
  PAINT,
  SKIN,
  pen,
};
