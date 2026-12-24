// VAPOR STRIKE — src/core/math.js

// ══════════════════════════════════════════════════════════════
// SECTION: MATH UTILS
// ══════════════════════════════════════════════════════════════
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
// frame-rate-independent approach: k is "how fast", dt in seconds
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const smoothstep = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const rand = (a, b) => a + Math.random() * (b - a);

export {
  clamp,
  clamp01,
  damp,
  lerp,
  rand,
  smoothstep,
};
