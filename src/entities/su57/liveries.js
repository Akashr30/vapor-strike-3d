// VAPOR STRIKE — src/entities/su57/liveries.js

import * as THREE from 'three';
import { UVL, UVW, UVZ0, _h } from './shared.js';

// ══════════════════════════════════════════════════════════════
// SECTION: Su-57 — LIVERIES & PROCEDURAL TEXTURES
// ══════════════════════════════════════════════════════════════
const LIVERY = {
  // High tonal spread is deliberate: the splinter blocks must still separate
  // after ACES tone mapping and 10 units of atmosphere.
  // Blue-grey biased, no near-white tone: the real jet's splinter is mid grey
  // over dark slate, and near-white blocks read as arctic camo after ACES.
  player: {
    base: '#6b7681',
    tones: ['#3f4a57', '#7f8b97', '#343e4a', '#8f9ba7', '#525e6b', '#65707c'],
    line: 'rgba(24,30,38,0.66)', rivet: 'rgba(36,44,54,0.34)',
    star: '#c22b31', radome: '#454d56', le: '#9aa4ad', accent: null,
    tint: 0xffffff, metal: 0x83888c, dark: 0x1c2024, glass: 0x2c4c68, glow: 0x8e5a1c,
    trim: 0x3c4a5c,
  },
  // LIFTED off the old '#41464c'/'#1a1f25' set: against a bright sky the whole jet
  // crushed to an undifferentiated dark blob at every range, so the escalating waves
  // had no visual identity at all. Still clearly darker and cooler than the player.
  enemy: {
    base: '#565c63',
    tones: ['#31373e', '#6a7178', '#3c434a', '#7b828a', '#262b31', '#585f66'],
    line: 'rgba(10,14,20,0.66)', rivet: 'rgba(22,26,32,0.36)',
    star: '#d8353c', radome: '#2e3338', le: '#6b7176', accent: '#9e2028',
    tint: 0xd9d6d6, metal: 0x6a6e72, dark: 0x14171a, glass: 0x2a1418, glow: 0x8e2a16,
    trim: 0x9c1f26,
  },
};

const _texCache = new Map();

// ── main airframe atlas: splinter camo + real panel lines + insignia ──
function makeCamoTexture(livery = 'player', detail = 'high') {
  const key = 'camo:' + livery + ':' + detail;
  if (_texCache.has(key)) return _texCache.get(key);
  const P = LIVERY[livery] || LIVERY.player;
  const hi = detail !== 'low';
  const S = hi ? 1024 : 320;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');

  // model space -> canvas px (mirror of planarUV, so paint lands on geometry)
  const X = (x) => (x / UVW + 0.5) * S;
  const Z = (z) => ((z - UVZ0) / UVL) * S;
  const path = (pts) => {
    g.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const a = X(pts[i][0]), b = Z(pts[i][1]);
      i ? g.lineTo(a, b) : g.moveTo(a, b);
    }
  };
  const fill = (pts, col, alpha) => {
    g.globalAlpha = alpha === undefined ? 1 : alpha;
    path(pts); g.closePath(); g.fillStyle = col; g.fill(); g.globalAlpha = 1;
  };
  const line = (pts, w) => {
    path(pts); g.strokeStyle = P.line;
    g.lineWidth = Math.max(1, S * (w || 0.0016)); g.stroke();
  };
  const rect = (x0, z0, x1, z1) => line([[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]]);

  g.fillStyle = P.base; g.fillRect(0, 0, S, S);

  // pass A — jittered lattice of angular splinter facets, shaded by value noise.
  // This is what makes it read as large Su-57 splinter panels, not fine noise.
  // ~0.7 model units per facet: the real jet's splinter blocks are about 1 m
  const N = hi ? 18 : 9, cs = S / N;
  const jx = (i, j) => i * cs + (_h(i, j, 7) - 0.5) * cs * 0.95;
  const jy = (i, j) => j * cs + (_h(i, j, 8) - 0.5) * cs * 0.95;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const vn = _h(i >> 1, j >> 1, 11) * 0.5 + _h(i, j, 12) * 0.5;
    g.fillStyle = P.tones[(vn * P.tones.length) | 0];
    g.beginPath();
    g.moveTo(jx(i, j), jy(i, j));
    g.lineTo(jx(i + 1, j), jy(i + 1, j));
    g.lineTo(jx(i + 1, j + 1), jy(i + 1, j + 1));
    g.lineTo(jx(i, j + 1), jy(i, j + 1));
    g.closePath(); g.fill();
  }

  // pass B — long shards sharing a few angles: the classic "splinter" cut.
  // Drawn OPAQUE and only in the extreme tones, so they cut hard edges across
  // the lattice instead of muddying it into cloud blobs.
  const ANG = [0.36, -0.54, 1.14, -1.20, 0.88];
  const CUT = [P.tones[0], P.tones[3], P.tones[1], P.tones[4]];
  for (let k = 0, n = hi ? 30 : 10; k < n; k++) {
    const a = ANG[k % ANG.length] + (_h(k, 3, 21) - 0.5) * 0.18;
    const cx = _h(k, 5, 22) * S, cy = _h(k, 6, 23) * S;
    const len = S * (0.08 + _h(k, 7, 24) * 0.24), wid = S * (0.020 + _h(k, 8, 25) * 0.055);
    g.save(); g.translate(cx, cy); g.rotate(a);
    g.fillStyle = CUT[(_h(k, 9, 26) * CUT.length) | 0];
    g.beginPath();                                  // wedge, not a rectangle
    g.moveTo(-len, -wid); g.lineTo(len, -wid * 0.45);
    g.lineTo(len, wid * 0.75); g.lineTo(-len * 0.8, wid);
    g.closePath(); g.fill(); g.restore();
  }

  // pass C — coarse pixel dither: the "digital" half of the camo. Opaque blocks
  // of the neighbouring tone, so it dissolves the facet edges pixel-wise.
  const DQ = hi ? 52 : 26, q = S / DQ;
  for (let k = 0, n = hi ? 620 : 150; k < n; k++) {
    const i = (_h(k, 1, 31) * DQ) | 0, j = (_h(k, 2, 32) * DQ) | 0;
    g.fillStyle = P.tones[(_h(i, j, 33) * P.tones.length) | 0];
    g.globalAlpha = 0.55 + _h(i, j, 34) * 0.45;
    g.fillRect(i * q, j * q, q, q);
  }
  g.globalAlpha = 1;

  // darker dielectric radome on the chined nose
  fill([[0, -6.15], [0.74, -4.15], [0, -3.55], [-0.74, -4.15]], P.radome);

  // lighter dielectric strip just aft of the wing/LERX leading edge
  for (const s of [1, -1]) {
    fill([[s * 2.24, -2.22], [s * 4.86, 1.32], [s * 4.58, 1.62], [s * 1.96, -1.90]], P.le, 0.55);
    // darker outer wing panel so the span is not flat paint
    fill([[s * 3.50, -0.72], [s * 4.86, 1.38], [s * 4.78, 1.97], [s * 3.32, 2.49]], P.tones[0], 0.42);
    // LERX / intake shoulder shading
    fill([[s * 1.15, -3.30], [s * 2.24, -2.20], [s * 2.05, -1.45], [s * 1.02, -2.55]], P.tones[4], 0.55);
    // chine highlight along the flat-sided forebody
    fill([[0, -6.02], [s * 1.15, -3.32], [s * 1.02, -3.10], [0, -5.80]], P.tones[3], 0.4);
    // LEVCON: painted as its own lighter panel with a dark hinge shadow. The
    // geometry droops, but from above it is the PAINT that separates it.
    fill([[s * 1.02, -2.44], [s * 1.22, -3.40], [s * 1.72, -3.00], [s * 2.14, -2.60],
          [s * 2.42, -2.28], [s * 2.06, -1.70]], P.le, 0.42);
    fill([[s * 1.04, -2.38], [s * 2.08, -1.74], [s * 2.02, -1.56], [s * 1.06, -2.18]],
      'rgba(20,25,32,0.45)');
  }

  // enemy accents — red nose flash, wing bands, tip stripes. WIDE on purpose: a
  // thin painted line does not survive 300 units of atmosphere, and the accent is
  // the only thing telling the player which jets are shooting at them.
  if (P.accent) {
    for (const s of [1, -1]) {
      fill([[0, -5.35], [s * 0.86, -3.10], [s * 0.40, -2.95], [0, -4.55]], P.accent);
      path([[s * 3.10, 0.05], [s * 4.55, 2.02]]);
      g.strokeStyle = P.accent; g.lineWidth = S * 0.055; g.stroke();
      fill([[s * 4.90, 1.30], [s * 4.78, 2.06], [s * 4.16, 2.18], [s * 4.34, 1.10]], P.accent);
    }
  }

  // ── panel lines: frames, seams, control surfaces. Segment lengths follow the
  // planform so the result reads as structure, not graph paper. ──
  const SEAMS = [   // [x, z0, z1] — longitudinal, fuselage/nacelle only
    [0.72, -3.10, 5.50], [1.06, -3.70, 5.44], [1.52, -2.30, 2.90],
    [2.04, -2.05, 2.95],
  ];
  const FRAMES = [  // [z, x0, x1] — forebody bulkhead frames, never over the wing
    [-5.10, 0, 0.42], [-4.10, 0, 0.78], [-3.10, 0, 1.30], [-2.10, 0, 1.55],
    [-0.55, 0, 1.75], [1.10, 0, 1.80], [2.15, 0, 1.90],
  ];
  // Wing structure: ribs run LE->TE, spars run root->tip. Interpolating between
  // the real LE/TE corner points keeps every line inside the planform.
  const A0 = [2.24, -2.20], A1 = [4.86, 1.42];   // leading edge
  const B0 = [2.32, 2.86], B1 = [4.78, 1.95];    // trailing edge
  const lp = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  for (const s of [1, -1]) {
    for (const q2 of SEAMS) line([[s * q2[0], q2[1]], [s * q2[0], q2[2]]]);
    for (const q2 of FRAMES) line([[s * q2[1], q2[0]], [s * q2[2], q2[0]]]);
    const sx = (p) => [s * p[0], p[1]];
    for (const u of [0.26, 0.52, 0.78])            // chordwise ribs
      line([sx(lp(A0, A1, u)), sx(lp(B0, B1, u))]);
    for (const v of [0.22, 0.55])                  // spanwise spars
      line([sx(lp(A0, B0, v)), sx(lp(A1, B1, v))]);
  }
  line([[0, -3.0], [0, 5.7]], 0.0022);              // spine centreline

  for (const s of [1, -1]) {
    // wing trailing-edge control surfaces (flaperon inboard, aileron outboard)
    line([[s * 2.42, 2.34], [s * 4.70, 1.49]], 0.0026);
    line([[s * 3.52, 1.93], [s * 3.62, 2.35]], 0.0022);
    // LEVCON hinge + outline
    line([[s * 1.03, -2.42], [s * 2.06, -1.72]], 0.0030);
    line([[s * 1.22, -3.38], [s * 2.40, -2.30]], 0.0022);
    // centreline weapons bays and intake-side bay
    rect(s * 0.16, -1.10, s * 0.74, 2.55);
    rect(s * 1.12, -2.65, s * 1.94, -0.55);
    // nacelle shelf + stabilator hinge
    line([[s * 1.86, 2.98], [s * 3.76, 4.90]], 0.0026);
    rect(s * 1.82, 3.60, s * 2.00, 5.30);
  }

  if (hi) {   // rivet runs along the main longitudinal seams
    g.fillStyle = P.rivet;
    for (const x of [1.06, 2.04, 3.50]) for (const s of [1, -1])
      for (let z = -5.6; z < 5.4; z += 0.30) g.fillRect(X(s * x) - 1, Z(z) - 1, 2, 2);
  }

  // red star insignia on both wings
  const star = (mx, mz, r, col) => {
    g.save(); g.translate(X(mx), Z(mz)); g.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 ? r * 0.42 : r, a = -Math.PI / 2 + i * Math.PI / 5;
      const px2 = Math.cos(a) * rr, py2 = Math.sin(a) * rr;
      i ? g.lineTo(px2, py2) : g.moveTo(px2, py2);
    }
    g.closePath(); g.fillStyle = col; g.fill();
    g.lineWidth = Math.max(1, S * 0.0022); g.strokeStyle = 'rgba(255,255,255,0.45)'; g.stroke();
    g.restore();
  };
  star(3.05, 1.05, S * 0.036, P.star);
  star(-3.05, 1.05, S * 0.036, P.star);

  // exhaust soot behind the nozzles + soft grunge so nothing looks like flat paint
  g.globalAlpha = 0.32;
  for (const s of [1, -1]) {
    const cx = X(s * 1.52), cy = Z(4.70);
    const gr = g.createRadialGradient(cx, cy, 2, cx, cy, S * 0.11);
    gr.addColorStop(0, 'rgba(16,16,18,0.9)'); gr.addColorStop(1, 'rgba(16,16,18,0)');
    g.fillStyle = gr; g.fillRect(0, 0, S, S);
  }
  for (let k = 0, n = hi ? 12 : 4; k < n; k++) {
    const cx = _h(k, 4, 41) * S, cy = _h(k, 5, 42) * S, r = S * (0.06 + _h(k, 6, 43) * 0.16);
    const gr = g.createRadialGradient(cx, cy, 1, cx, cy, r);
    const d = _h(k, 7, 44) > 0.5 ? '255,255,255' : '0,0,0';
    gr.addColorStop(0, 'rgba(' + d + ',0.13)'); gr.addColorStop(1, 'rgba(' + d + ',0)');
    g.fillStyle = gr; g.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  g.globalAlpha = 1;

  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  _texCache.set(key, t);
  return t;
}

// ── vertical tails / ventral fins: own sheet (star, bort number, LE band) ──
function makeFinTexture(livery = 'player', detail = 'high') {
  const key = 'fin:' + livery + ':' + detail;
  if (_texCache.has(key)) return _texCache.get(key);
  const P = LIVERY[livery] || LIVERY.player;
  const S = detail === 'low' ? 128 : 384;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = P.base; g.fillRect(0, 0, S, S);
  const N = detail === 'low' ? 6 : 11, cs = S / N;
  const jx = (i, j) => i * cs + (_h(i, j, 7) - 0.5) * cs * 0.9;
  const jy = (i, j) => j * cs + (_h(i, j, 8) - 0.5) * cs * 0.9;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    g.fillStyle = P.tones[(_h(i, j, 55) * P.tones.length) | 0];
    g.beginPath();
    g.moveTo(jx(i, j), jy(i, j)); g.lineTo(jx(i + 1, j), jy(i + 1, j));
    g.lineTo(jx(i + 1, j + 1), jy(i + 1, j + 1)); g.lineTo(jx(i, j + 1), jy(i, j + 1));
    g.closePath(); g.fill();
  }
  g.fillStyle = 'rgba(38,44,52,0.34)'; g.fillRect(0, 0, S * 0.14, S);  // u=0 is the LE
  g.strokeStyle = P.line; g.lineWidth = Math.max(1, S * 0.005);
  g.beginPath(); g.moveTo(S * 0.72, 0); g.lineTo(S * 0.72, S); g.stroke();
  g.beginPath(); g.moveTo(0, S * 0.30); g.lineTo(S, S * 0.30); g.stroke();
  // star on the upper half (v is fin height after boxUV)
  g.save(); g.translate(S * 0.46, S * 0.40); g.beginPath();
  for (let i = 0; i < 10; i++) {
    const rr = (i % 2 ? 0.42 : 1) * S * 0.15, a = -Math.PI / 2 + i * Math.PI / 5;
    const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath(); g.fillStyle = P.star; g.fill(); g.restore();
  // the whole upper 40% of the fin, not a 14% hairline: two canted tails are the
  // largest flat area on the airframe and the cheapest place to buy a faction read
  if (P.accent) { g.fillStyle = P.accent; g.fillRect(0, 0, S, S * 0.40); }
  // no lettering: both faces of an extruded fin share UVs, so text mirrors
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  _texCache.set(key, t);
  return t;
}

// ── scorched-metal sheet for the nozzle petals ──
function makeNozzleTexture() {
  if (_texCache.has('noz')) return _texCache.get('noz');
  const S = 128;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, S);
  gr.addColorStop(0, '#8e8a82'); gr.addColorStop(0.42, '#6a6660');
  gr.addColorStop(0.80, '#403d3a'); gr.addColorStop(1, '#231f1e');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 220; i++) {              // vertical heat streaks
    const x = _h(i, 1, 61) * S, y = _h(i, 2, 62) * S;
    g.fillStyle = 'rgba(' + (_h(i, 3, 63) > 0.5 ? '214,194,164' : '20,18,16') + ',0.18)';
    g.fillRect(x, y, 1.4, S * 0.12 * _h(i, 4, 64));
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  _texCache.set('noz', t);
  return t;
}

export {
  LIVERY,
  makeCamoTexture,
  makeFinTexture,
  makeNozzleTexture,
};
