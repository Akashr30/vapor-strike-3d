// VAPOR STRIKE — src/world/air.js

import * as THREE from 'three';
import { clamp, clamp01, lerp } from '../core/math.js';
import { renderer } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';

// ══════════════════════════════════════════════════════════════
// SECTION: AIR — what colour the sky is, worked out from what air does to sunlight (NATURE only)
//
// The sky is not painted. Air throws blue light about more than red, dust and salt throw all of
// it forward, ozone takes the yellow out of what comes in low. Add up, along every line of sight,
// what is thrown toward the eye and what is lost on the way, and the rest follows by itself: deep
// blue overhead, pale at the horizon, white glare round the sun, gold and then red as it sinks,
// and a sunlight whose colour always belongs to the sky it comes out of.
//
// That sum is done once, at boot (a few ms), for ten heights of the sun. It ends in one small
// block of colours (by angle from the sun's bearing, height over the horizon, hour), which
// haze.js reads for everything: the dome, the haze, what the sea and the jets mirror. The lights
// of the hour come out of the same sum (AIR.at), so nothing can drift apart.
//
// Light is counted in units of the sun outside the air. What is stored is what lands on the
// screen: exposed, through the same film curve as the rest of the picture (three's ACES), encoded.
// ══════════════════════════════════════════════════════════════
const NA = 48, NE = 48, NT = 10;                  // bearings, heights, hours
const AIR = { on: NATURE, tex: null, uT: { value: 0 }, NA, NE, NT, at: null, now: null };   // (now: what at() said last)

/** How high the sun stands at hour v (0 = day, 1 = deep dusk): 24° down to 2°. */
const sunHeight = (v) => 0.036 + 0.384 * (1 - Math.pow(clamp01(v), 1.5));

if (NATURE) natQuiet(() => {
  const RG = 6360, RT = 6460, HH = Math.sqrt(RT * RT - RG * RG), PI = Math.PI;          // km
  // per km at sea level: thrown about by air, by dust and salt, swallowed by dust, by ozone
  const bR = [5.802e-3, 13.558e-3, 33.1e-3], bM = 0.034 / 1.2, aM = 0.06 * bM, bO = [0.650e-3, 1.881e-3, 0.085e-3], G = 0.76, SOIL = 0.10;
  const q = [0, 0, 0], q2 = [0, 0, 0], ts = [0, 0, 0], tv = [0, 0, 0], ps = [0, 0, 0];
  const rho = (h, o) => { o[0] = Math.exp(-h / 8); o[1] = Math.exp(-h / 1.2); o[2] = Math.max(0, 1 - Math.abs(h - 25) / 15); };
  const toTop = (r, mu) => -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + RT * RT));
  const toGround = (r, mu) => (mu < 0 && r * r * (mu * mu - 1) + RG * RG >= 0 ? -r * mu - Math.sqrt(r * r * (mu * mu - 1) + RG * RG) : 0);

  // ── how much of each lies between a height and space, by direction
  const NR = 20, NU = 40, OD = new Float64Array(NR * NU * 3);
  for (let j = 0; j < NR; j++) for (let i = 0; i < NU; i++) {
    const ro = HH * j / (NR - 1), r = Math.sqrt(ro * ro + RG * RG), d = RT - r + (ro + HH - RT + r) * i / (NU - 1), o = (j * NU + i) * 3;
    const mu = d < 1e-9 ? 1 : clamp((HH * HH - ro * ro - d * d) / (2 * r * d), -1, 1), n = 26;
    let p = 0;
    for (let k = 1; k <= n; k++) { const t = d * (k / n) * (k / n), m = (t + p) / 2, w = t - p; p = t; rho(Math.sqrt(r * r + m * m + 2 * r * mu * m) - RG, q); OD[o] += q[0] * w; OD[o + 1] += q[1] * w; OD[o + 2] += q[2] * w; }
  }
  /** What is left of sunlight at r (from the middle of the earth), the sun mu over the horizon. */
  const left = (r, mu, out) => {
    if (toGround(r, mu)) { out[0] = out[1] = out[2] = 0; return out; }
    const ro = Math.sqrt(Math.max(0, r * r - RG * RG)), a = RT - r, x = (toTop(r, mu) - a) / (ro + HH - a) * (NU - 1), y = ro / HH * (NR - 1);
    const i = clamp(x | 0, 0, NU - 2), j = clamp(y | 0, 0, NR - 2), u = clamp01(x - i), v = clamp01(y - j), p = (j * NU + i) * 3, N = NU * 3;
    for (let k = 0; k < 3; k++) q2[k] = lerp(lerp(OD[p + k], OD[p + 3 + k], u), lerp(OD[p + N + k], OD[p + N + 3 + k], u), v);
    for (let k = 0; k < 3; k++) out[k] = Math.exp(-(bR[k] * q2[0] + (bM + aM) * q2[1] + bO[k] * q2[2]));
    return out;
  };

  // ── light that has been thrown about more than once, by height and sun
  const MH = 6, MS = 16, M0 = -0.20, M1 = 0.60, PSI = new Float64Array(MH * MS * 3), DIRS = 28;
  for (let j = 0; j < MH; j++) for (let i = 0; i < MS; i++) {
    const r0 = RG + 0.02 + 60 * (j / (MH - 1)) ** 2, ms0 = lerp(M0, M1, i / (MS - 1)), sx = Math.sqrt(1 - ms0 * ms0), L = [0, 0, 0], F = [0, 0, 0];
    for (let g = 0; g < DIRS; g++) {
      const z = 1 - (2 * g + 1) / DIRS, c = Math.sqrt(1 - z * z), dx = Math.cos(g * 2.399963) * c, dz = Math.sin(g * 2.399963) * c, down = toGround(r0, z), far = down || toTop(r0, z), n = 9;
      let p = 0; tv[0] = tv[1] = tv[2] = 1;
      for (let k = 1; k <= n; k++) {
        const t = far * (k / n) ** 2, m = (t + p) / 2, w = t - p; p = t;
        const px = dx * m, py = r0 + z * m, r = Math.hypot(px, py, dz * m); rho(r - RG, q); left(r, (px * sx + py * ms0) / r, ts);
        for (let e = 0; e < 3; e++) { const s = bR[e] * q[0] + bM * q[1], x = s + aM * q[1] + bO[e] * q[2], a = Math.exp(-x * w), I = tv[e] * (1 - a) / Math.max(x, 1e-12); L[e] += s * ts[e] * I / (4 * PI); F[e] += s * I; tv[e] *= a; }
      }
      if (down) { const px = dx * down, py = r0 + z * down, r = Math.hypot(px, py, dz * down), m = (px * sx + py * ms0) / r; if (m > 0) { left(RG + 0.001, m, ts); for (let e = 0; e < 3; e++) L[e] += tv[e] * ts[e] * m * SOIL / PI; } }
    }
    for (let e = 0; e < 3; e++) PSI[(j * MS + i) * 3 + e] = L[e] / DIRS / (1 - F[e] / DIRS);
  }
  const more = (r, m, o) => {
    const y = Math.sqrt(Math.max(0, r - RG - 0.02) / 60) * (MH - 1), x = (m - M0) / (M1 - M0) * (MS - 1), i = clamp(Math.floor(x), 0, MS - 2), j = clamp(y | 0, 0, MH - 2), u = clamp01(x - i), v = clamp01(y - j), p = (j * MS + i) * 3, N = MS * 3;
    for (let k = 0; k < 3; k++) o[k] = lerp(lerp(PSI[p + k], PSI[p + 3 + k], u), lerp(PSI[p + N + k], PSI[p + N + 3 + k], u), v);
  };

  // ── the film: three's ACES, then sRGB
  const enc = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055), fit = (x) => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.4329510) + 0.238081);
  const film = (r, g, b, out) => {
    const k = renderer.toneMappingExposure / 0.6; r *= k; g *= k; b *= k;
    const x = fit(0.59719 * r + 0.35458 * g + 0.04823 * b), y = fit(0.07600 * r + 0.90834 * g + 0.01566 * b), z = fit(0.02840 * r + 0.13383 * g + 0.83777 * b);
    out[0] = enc(clamp01(1.60475 * x - 0.53108 * y - 0.07367 * z)); out[1] = enc(clamp01(-0.10208 * x + 1.10813 * y - 0.00605 * z)); out[2] = enc(clamp01(-0.00327 * x - 0.07276 * y + 1.07602 * z));
    return out;
  };

  // ── the block. Along a line of sight the three sums (air, dust, thrown twice) hardly change with
  //    the bearing, so they are done for five bearings and only their pattern round the sun for all 48
  const SUNLIT = 4.4, SKYLIT = 2.0;               // what a sunlit thing gets · and how much brighter the film sees the sky
  const data = new Uint16Array(NA * NE * NT * 4), HOUR = [], NB = 5, A = new Float64Array(NE * NB * 9), D = new Float64Array(NA * NE * 3), out = [0, 0, 0];
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  let sky0 = 0;
  for (let s = 0; s < NT; s++) {
    const e = sunHeight(s / (NT - 1)), cx = Math.cos(e), cy = Math.sin(e), r0 = RG + 0.3, sky = [0, 0, 0];
    A.fill(0);
    for (let j = 0; j < NE; j++) for (let b = 0; b < NB; b++) {
      const y = (j / (NE - 1)) ** 2, c = Math.sqrt(1 - y * y), az = PI * b / (NB - 1), dx = c * Math.cos(az), dz = c * Math.sin(az), far = toTop(r0, y), n = 15, o = (j * NB + b) * 9;
      let p = 0; tv[0] = tv[1] = tv[2] = 1;
      for (let k = 1; k <= n; k++) {
        const t = far * (k / n) ** 2, m = (t + p) / 2, w = t - p; p = t;
        const px = dx * m, py = r0 + y * m, r = Math.hypot(px, py, dz * m), u = (px * cx + py * cy) / r; rho(r - RG, q); left(r, u, ts); more(r, u, ps);
        for (let g = 0; g < 3; g++) { const sR = bR[g] * q[0], sM = bM * q[1], x = sR + sM + aM * q[1] + bO[g] * q[2], a = Math.exp(-x * w), I = tv[g] * (1 - a) / Math.max(x, 1e-12); A[o + g] += sR * ts[g] * I; A[o + 3 + g] += sM * ts[g] * I; A[o + 6 + g] += (sR + sM) * ps[g] * I; tv[g] *= a; }
      }
    }
    let all = 0;
    for (let j = 0; j < NE; j++) for (let i = 0; i < NA; i++) {
      const y = (j / (NE - 1)) ** 2, az = 2 * Math.asin(i / (NA - 1)), co = Math.sqrt(1 - y * y) * Math.cos(az) * cx + y * cy, f = az / PI * (NB - 1), b = Math.min(NB - 2, f | 0), u = f - b, o = (j * NB + b) * 9, d = (j * NA + i) * 3;
      const pR = 3 / (16 * PI) * (1 + co * co), pM = 3 / (8 * PI) * (1 - G * G) * (1 + co * co) / ((2 + G * G) * Math.pow(1 + G * G - 2 * G * co, 1.5));
      // (its share of the light on level ground: the rows and columns are not evenly spread)
      const w = y * 2 * (j / (NE - 1)) * (az > 3.1 ? 0.12 : 2 / Math.sqrt(Math.max(1e-3, 1 - (i / (NA - 1)) ** 2))); all += w;
      for (let g = 0; g < 3; g++) { D[d + g] = lerp(A[o + g], A[o + 9 + g], u) * pR + lerp(A[o + 3 + g], A[o + 12 + g], u) * pM + lerp(A[o + 6 + g], A[o + 15 + g], u); sky[g] += D[d + g] * w; }
    }
    for (let g = 0; g < 3; g++) sky[g] *= PI / all;
    // the eye opens as the light goes: dusk is dim, not dark
    if (!s) sky0 = lum(sky);
    const open = Math.pow(sky0 / lum(sky), 0.62), k = SUNLIT * SKYLIT * open;
    for (let j = 0; j < NE; j++) for (let i = 0; i < NA; i++) {
      const d = (j * NA + i) * 3, o = ((s * NE + j) * NA + i) * 4;
      film(D[d] * k, (D[d + 1] + 0.05 * D[d + 2]) * k, D[d + 2] * k, out);
      for (let g = 0; g < 3; g++) data[o + g] = THREE.DataUtils.toHalfFloat(out[g]);
      data[o + 3] = 15360;
    }
    const at = (y, i0, i1) => { const v = [0, 0, 0], j = Math.round(Math.sqrt(y) * (NE - 1)); for (let i = i0; i <= i1; i++) { const d = (j * NA + i) * 3; film(D[d] * k, (D[d + 1] + 0.05 * D[d + 2]) * k, D[d + 2] * k, out); for (let g = 0; g < 3; g++) v[g] += out[g] / (i1 - i0 + 1); } return v; };
    HOUR.push({ sun: left(r0, cy, [0, 0, 0]).map((x) => x * SUNLIT * open), sky: sky.map((x) => x * k), zen: at(1, 0, NA - 1), mid: at(0.36, 20, NA - 1), hor: at(0.004, 20, NA - 1), glow: at(0.02, 0, 8) });
  }
  const t = new THREE.Data3DTexture(data, NA, NE, NT);
  t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.unpackAlignment = 1; t.needsUpdate = true;
  AIR.tex = t;

  /** The light of hour v: { sun, sky } = what falls on a surface facing the sun / the sky; { zen, mid, hor, glow } = colours on screen. */
  const now = { e: 0, sun: [0, 0, 0], sky: [0, 0, 0], zen: [0, 0, 0], mid: [0, 0, 0], hor: [0, 0, 0], glow: [0, 0, 0] };
  AIR.at = (v) => {
    const f = clamp01(v) * (NT - 1), i = Math.min(NT - 2, f | 0), u = f - i, a = HOUR[i], b = HOUR[i + 1];
    for (const k in a) for (let g = 0; g < 3; g++) now[k][g] = lerp(a[k][g], b[k][g], u);
    now.e = sunHeight(v);
    AIR.uT.value = (0.5 + f) / NT;
    return now;
  };
  AIR.now = now;
}, 0x41495220);

export { AIR };
