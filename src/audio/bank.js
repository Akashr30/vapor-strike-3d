// VAPOR STRIKE — src/audio/bank.js
import { QS } from '../core/boot.js';
import { NATURE } from '../world/nature.js';

// THE SOUND BANK: every real sound of the game, worked out as numbers, as if it had been
// recorded. No files. A sound is built the way the real one comes about: a bang is a pressure
// jump, then a body of noise that loses its treble, then what rolls back from the hills.
//
// The pilot's own jet, heard all the time. What went wrong with it, one after the other:
//   * anything in it that hisses, clicks or flickers is taken for rain on the glass or for wind.
//     There IS no wind in this game: only the plane.
//   * anything in it that holds a NOTE, however soft, is heard as one long "goinnnnn" from the
//     first second to the last.
//   * anything in it that SLIDES, down above all, is a siren or a cat: "eeeeewww".
//   * and smooth noise, however deep, is air and not an engine. What makes an engine of it: the
//     colour of a real exhaust, waves that have piled up into fronts (it rips), a little more of it
//     than the ear can take, and hearing it twice, the second time off the jet and the ground about
//     three thousandths of a second late, and always the same three (the last two are done live: mix.js).
// So the player was given 75 sounds to choose from. These are the chosen ones, put together as ONE plane:
//   own     the exhaust, dry: it rips and spits              burner   the same on the afterburners: deeper, torn
//   light   the burners catching: a push in the chest        turbine  a big engine's blades: in the cockpit
//   spool   an old jet's whistle, running up: the catapult, Shift, hard turns
//   swish   the air torn by a quick roll                     jturn    thunder, and the air torn from low to high and back
//   (flying along, climbing and diving it is `roar` that is heard, the other jets' own, with a little of these below it)
// The others, heard for a moment as they go by:
//   roar    jet noise: broad, deepest at 130 Hz, every band swelling on its own
//   burn    a rocket: the same with CRACKLE, thousands of small shock waves that rise at once and
//           fall slowly. That is what "tearing cloth" is made of
//   whine   their compressors                                 shot     one round of the cannon
//   zip     a round that just missed you                      tick     a round of yours that hit
//   bang    a round that hit YOU                              launch   a rocket motor lighting
//   boom    an explosion                                      ground, sea   a jet going in
//   flare   cartridges, then the fizz                         sonic    Mach 1: a double knock, then thunder
//   hills   the echo (for a convolver)
//
// It takes a second or two of sums, so it is done in a worker (or in small helpings on the page's
// own thread where a worker is refused), and that is sent off among the very first things of the
// boot: a pilot who clicks as soon as he can must hear his engines run up. For that the whole of
// make() must stand alone: ITS TEXT is what the worker gets, so it may use nothing from outside.

/** Yields { name, ch: [Float32Array …] }, one sound at a time; a name may come several times. */
function* make(SR) {
  let s = 20261229;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const sym = () => rnd() * 2 - 1;
  const { sin, cos, exp, pow, tanh, PI, min, max, round, ceil, sqrt, log } = Math;
  const len = (sec) => round(sec * SR), blank = (sec) => new Float32Array(len(sec));
  const noise = (sec) => { const x = blank(sec); for (let i = 0; i < x.length; i++) x[i] = sym(); return x; };
  const copy = (x) => new Float32Array(x);

  /** A filter ('lo' | 'hi' | 'band'), in place; it may slide from f0 to f1 over the whole length. */
  const filt = (x, kind, f0, q = 0.707, f1 = f0) => {
    const n = x.length, k = pow(f1 / f0, 64 / n);
    let f = f0, b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      if ((i & 63) === 0 && (i === 0 || k !== 1)) {
        const w = 2 * PI * min(f, SR * 0.45) / SR, c = cos(w), a = sin(w) / (2 * q), g = 1 / (1 + a);
        if (kind === 'lo') { b1 = (1 - c) * g; b0 = b2 = b1 / 2; } else if (kind === 'hi') { b1 = -(1 + c) * g; b0 = b2 = -b1 / 2; } else { b0 = a * g; b1 = 0; b2 = -b0; }
        a1 = -2 * c * g; a2 = (1 - a) * g; f *= k;
      }
      const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
    }
    return x;
  };
  /** A slow wander between -1 and 1, `hz` turns a second. */
  const drift = (n, hz) => {
    const step = SR / hz, p = new Float32Array(ceil(n / step) + 3); for (let i = 0; i < p.length; i++) p[i] = sym();
    return (i) => { const u = i / step, k = u | 0, f = u - k; return p[k] + (p[k + 1] - p[k]) * f * f * (3 - 2 * f); };
  };
  const shape = (x, f) => { for (let i = 0; i < x.length; i++) x[i] *= f(i / SR); return x; };
  const add = (to, x, at = 0, g = 1) => { const o = len(at), n = min(x.length, to.length - o); for (let i = 0; i < n; i++) to[o + i] += x[i] * g; return to; };
  const drive = (x, k) => { for (let i = 0; i < x.length; i++) x[i] = tanh(x[i] * k); return x; };
  /** A low knock whose pitch falls from f0 to f1. */
  const thump = (to, at, f0, f1, slide, decay, g) => {
    const o = len(at), n = min(to.length - o, len(decay * 8)); let ph = 0;
    for (let i = 0; i < n; i++) { const t = i / SR; ph += 2 * PI * (f1 + (f0 - f1) * exp(-t / slide)) / SR; to[o + i] += g * (1 - exp(-t / 0.0008)) * exp(-t / decay) * sin(ph); }
    return to;
  };
  /** Metal that was struck: [pitch, how long it rings, how loud] … */
  const ring = (to, at, modes, g, loose = 0.05) => {
    const o = len(at);
    for (const [f0, d, a] of modes) {
      const w = 2 * PI * f0 * (1 + loose * sym()) / SR, k = exp(-1 / (d * SR)), n = min(to.length - o, len(d * 7)); let e = g * a * (0.7 + 0.6 * rnd()), ph = 0;
      for (let i = 0; i < n; i++) { to[o + i] += e * sin(ph); ph += w; e *= k; }
    }
    return to;
  };
  /** Small shock waves: up at once, down through zero, back. `rate(i)` = how many a second. */
  const crackle = (to, rate, size, d0 = 0.0007, d1 = 0.0036) => {
    for (let i = 0; i < to.length;) {
      const a = size(i) * pow(-log(1 - rnd() * 0.999), 1.5), d = len(d0 + (d1 - d0) * rnd() * rnd()), n = min(d, to.length - i);
      for (let j = 0; j < n; j++) { const u = j / d; to[i + j] += a * (1 - 2.05 * u) * (1 - u * u * u); }
      i += max(1, round(-log(1 - rnd() * 0.999) * SR / rate(i)));
    }
    return to;
  };
  const level = (ch, rms) => { let e = 0; for (const x of ch) for (let i = 0; i < x.length; i++) e += x[i] * x[i]; const k = rms / sqrt(e / (ch.length * ch[0].length)); for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= k; return ch; };
  const peak = (ch, p = 0.95) => { let m = 0; for (const x of ch) for (let i = 0; i < x.length; i++) m = max(m, x[i], -x[i]); for (const x of ch) for (let i = 0; i < x.length; i++) x[i] *= p / m; return ch; };
  /** No seam: what runs over the end is faded into the beginning. */
  const loop = (x, sec) => { const n = len(sec), f = x.length - n, y = x.slice(0, n); for (let i = 0; i < f; i++) { const a = i / f * PI / 2; y[i] = x[i] * sin(a) + x[n + i] * cos(a); } return y; };
  /** The last bit of a one-shot goes to nothing. */
  const close = (x, sec = 0.05) => { const n = len(sec); for (let i = 0; i < n; i++) x[x.length - 1 - i] *= i / n; return x; };

  const SHOT = [[412, 0.030, 0.5], [873, 0.026, 0.6], [1432, 0.020, 0.6], [2380, 0.014, 0.45], [3610, 0.009, 0.35]];
  const PLATE = [[208, 0.060, 0.8], [271, 0.050, 0.6], [343, 0.052, 0.8], [452, 0.040, 0.6], [517, 0.042, 0.7], [688, 0.034, 0.5], [790, 0.032, 0.6], [1163, 0.026, 0.55], [1720, 0.020, 0.45], [2610, 0.014, 0.35]];
  const CLUNK = [[176, 0.07, 1], [331, 0.05, 0.8], [762, 0.035, 0.5], [1490, 0.02, 0.35]];

  // ── what is needed first: the pilot's own engines ──
  const gauss = () => sqrt(-2 * log(1 - rnd() * 0.999999)) * cos(2 * PI * rnd());
  const { log10, abs } = Math, soft = (a, b, x) => { const t = min(1, max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const unit = (x) => { let e = 0; for (let i = 0; i < x.length; i++) e += x[i] * x[i]; const k = 1 / sqrt(e / x.length); for (let i = 0; i < x.length; i++) x[i] *= k; return x; };
  /** From waves to numbers (Fourier), in place; as many as a power of two. */
  const waves = (re, im) => {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let h = 1; h < n; h <<= 1) {
      const C = new Float64Array(h), S = new Float64Array(h); for (let k = 0; k < h; k++) { C[k] = cos(PI * k / h); S[k] = sin(PI * k / h); }
      for (let i = 0; i < n; i += 2 * h) for (let k = 0; k < h; k++) { const a = i + k, b = a + h, x = re[b] * C[k] - im[b] * S[k], y = re[b] * S[k] + im[b] * C[k]; re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y; }
    }
  };
  // What was measured behind fighters' engines: BIG = the noise of the big eddies, heard from behind; FINE = that of the small ones, from the side (dB, by pitch)
  const BIG = (r) => { const L = log10(r); return r >= 2.5 ? 5.64174 - 27.7472 * L : r >= 1 ? (1.06617 - 45.2994 * L + 21.40972 * L * L) * L : r >= 0.5 ? -38.19338 * L * L - 16.91175 * L * L * L : 2.53895 + 18.4 * L; };
  const FINE = (r) => { const L = log10(r), M = L - 1; return r >= 30 ? 29.77786 - 38.16739 * L : r >= 10 ? -11.8 - (27.2523 + 0.8091863 * M + 14.851964 * M * M) * M : r >= 1 ? -(8.1476823 + 3.6523177 * L) * L * L : r >= 0.15 ? (-1.0550362 + 4.9774046 * L) * L * L : 9.9 + 14.91126 * L; };
  /** Strong waves overtake weak ones on their way and pile up into fronts: that is what makes a burner RIP. `far` = how far they have come. */
  const pile = (x, far) => {
    const n = x.length, steps = 18, b = far * SR / 48000 / steps; let y = new Float64Array(n);
    for (let k = 0; k < steps; k++) {
      let j = 0, pt = -b * x[0], pv = x[0]; while (j < pt) y[j++] = pv;
      for (let i = 1; i < n; i++) { const at = i - b * x[i]; if (at <= pt) continue; const v = x[i], q = (v - pv) / (at - pt); while (j <= at && j < n) { y[j] = pv + q * (j - pt); j++; } pt = at; pv = v; }
      while (j < n) y[j++] = pv;
      let q = y[0]; for (let i = 1; i < n - 1; i++) { const c = y[i]; y[i] = c + 0.07 * (q - 2 * c + y[i + 1]); q = c; }
      const t = x; x = y; y = t;
    }
    return x;
  };
  /** An exhaust, for both ears, 2^bits numbers long and without a seam. low, high = where the big and the small eddies are loudest;
   *  fine = how much there is of the small ones (dB); tear = how far it rips; skew = how much stronger the pushes are than the pulls;
   *  top = where the air swallows it; the pressure below `cut` pushes the small sound about, `push` strong (so the depth is heard on small speakers). */
  const exhaust = (bits, { low, high, fine, tear, skew, top, cut, push }) => {
    const n = 1 << bits, re = new Float64Array(n), im = new Float64Array(n), before = 4096, after = 256;
    for (let k = 1; k < n / 2; k++) {
      const f = k * SR / n, g = sqrt(pow(10, BIG(f / low) / 10) + pow(10, (FINE(f / high) + fine) / 10)); if (!(g > 1e-5)) continue;
      const same = 0.15 + 0.75 / (1 + f * f / 810000), u = sqrt(same) * g, v = sqrt(1 - same) * g, p = u * gauss(), q = u * gauss(), ar = p + v * gauss(), ai = q + v * gauss(), br = p + v * gauss(), bi = q + v * gauss();
      re[k] = ar - bi; im[k] = ai + br; re[n - k] = ar + bi; im[n - k] = br - ai;      // (one sum for both ears: the left one comes out as the real part, the right one as the other)
    }
    waves(re, im);
    return [re, im].map((w) => {
      let x = new Float64Array(before + n + after); x.set(w.subarray(n - before)); x.set(w, before); x.set(w.subarray(0, after), before + n); unit(x);
      for (let i = 0; i < x.length; i++) x[i] += skew * (x[i] * x[i] - 1);
      x = unit(filt(filt(pile(x, tear), 'lo', top, 0.6), 'hi', 30));
      const deep = unit(filt(filt(x.slice(), 'lo', cut), 'lo', cut)), body = filt(filt(x.slice(), 'lo', cut * 1.6), 'lo', cut * 1.6);
      for (let i = 0; i < x.length; i++) x[i] = body[i] + (x[i] - body[i]) * exp(push * deep[i] - push * push / 2);
      return unit(Float32Array.from(x.subarray(before, before + n)));
    });
  };
  /** Two of them, the shorter one going round more often. */
  const both = (a, g, b, h) => a.map((x, c) => { const y = new Float32Array(x.length), z = b[c]; for (let i = 0; i < y.length; i++) y[i] = x[i] * g + z[i % z.length] * h; return y; });
  /** What turns: [how high over f, how loud] …, each half a whistle and half breath (`clean`, `wide` Hz), its level never still (`loose`), and the rasp of the blade tips. */
  const blades = (f, notes, clean, wide, loose, rasp) => {
    const T = 5, X = 0.7, n = len(T + X), y = blank(T + X), d = drift(n, 5), turn = new Float64Array(n), saw = new Float32Array(2048); let p = 0;
    for (let i = 0; i < n; i++) { p += f * (1 + 0.006 * d(i)) / SR; turn[i] = p; }
    for (let k = 5; k < 26; k++) { const a = rasp * (0.35 + rnd()) * exp(-(((k - 13) / 8) ** 2)), w = 2 * PI * rnd(); for (let i = 0; i < 2048; i++) saw[i] += a * 1.2 * sin(2 * PI * k * i / 2048 + w); }
    for (const [k, g] of notes) {
      const I = unit(filt(filt(noise(T + X), 'lo', wide), 'lo', wide)), Q = unit(filt(filt(noise(T + X), 'lo', wide), 'lo', wide)), v = drift(n, 5), w = 2 * PI * rnd();
      for (let i = 0; i < n; i++) { const u = 2 * PI * k * turn[i] + w, a = sin(u); y[i] += g * exp(0.23 * loose * v(i)) * (1.41 * clean * a + (1 - clean) * (I[i] * a + Q[i] * cos(u))); }
    }
    for (let i = 0; i < n; i++) y[i] += saw[(turn[i] / 21 % 1) * 2048 | 0];
    // (the second engine is the first one, half a round later)
    const e = loop(y, T), N = e.length, o = round(N * 0.41), ch = [new Float32Array(N), new Float32Array(N)];
    for (let i = 0; i < N; i++) { const v = e[(i + o) % N]; ch[0][i] = e[i] + 0.5 * v; ch[1][i] = 0.5 * e[i] + v; }
    return ch;
  };
  /** The burners catching: a push that is felt, and a gulp of flame. */
  const gulp = (sec, f0, f1, long, hit, flame, dull) => {
    const w = shape(Float32Array.from({ length: len(sec) }, gauss), (t) => exp(-t / (long * 1.3)) * soft(0, 0.012, t)); filt(filt(w, 'lo', dull), 'band', min(420, dull * 0.4), 0.35);
    let m = 0, ph = 0; for (const v of w) m = max(m, abs(v));
    for (let i = 0; i < w.length; i++) { const t = i / SR; ph += (f1 + (f0 - f1) * exp(-t / (long * 0.6))) / SR; w[i] = w[i] / m * flame + hit * sin(2 * PI * ph) * exp(-t / long) * soft(0, 0.004, t); }
    return w;
  };
  /** Air torn by a quick move: a band of noise that runs from f0 up to f1 (at `peak` of its time) and down to f2. */
  const swish = (sec, f0, f1, f2, peak, q) => {
    const x = noise(sec), n = x.length; let g = 0;
    for (const k of [1 / q, 1.25 / q]) for (let i = 0, a = 0, b = 0, d = 0; i < n; i++) {
      if ((i & 15) === 0) { const u = i / n; g = Math.tan(PI * (u < peak ? f0 * pow(f1 / f0, soft(0, peak, u)) : f1 * pow(f2 / f1, soft(peak, 1, u))) / SR); d = 1 / (1 + g * (g + k)); }
      const v = g * (x[i] - (g + k) * a - b) * d, y = v + a; a = v + y; const w = g * y; b = 2 * w + b; x[i] = y * k;
    }
    unit(x); for (let i = 0; i < n; i++) { const u = i / n; x[i] *= u < peak ? pow(soft(0, peak, u), 1.5) : pow(1 - soft(peak, 1, u), 1.3); }
    return x;
  };
  {
    // `rip` tears, `crackle` spits: together the player's choice. Dry, and on the burner
    const own = both(exhaust(18, { low: 210, high: 700, fine: -6, tear: 18, skew: 0.18, top: 2200, cut: 230, push: 0.3 }), 0.8, exhaust(17, { low: 170, high: 560, fine: -8, tear: 40, skew: 0.25, top: 1800, cut: 200, push: 0.5 }), 0.6);
    yield { name: 'own', ch: level(own, 0.18) };
    const burner = both(exhaust(18, { low: 150, high: 650, fine: -5, tear: 45, skew: 0.24, top: 5200, cut: 190, push: 0.4 }), 0.8, exhaust(17, { low: 120, high: 520, fine: -7, tear: 110, skew: 0.3, top: 3600, cut: 150, push: 0.8 }), 0.6);
    yield { name: 'burner', ch: level(burner, 0.18) };
    yield { name: 'light', ch: peak([close(gulp(0.9, 95, 45, 0.11, 1, 0.7, 2600), 0.2)]) };
    yield { name: 'turbine', ch: level(blades(1626, [[1, 1], [1.798, 0.37], [1.383, 0.96], [1.038, 0.67], [1.21, 0.6], [3.177, 0.25], [1.108, 0.66]], 0.8, 269, 2.1, 0.15), 0.18) };
    yield { name: 'spool', ch: level(blades(2712, [[1, 1], [1.28, 0.76], [1.681, 0.9], [2.939, 0.87]], 0.5, 74, 2.8, 0.15), 0.18) };
    for (let v = 0; v < 3; v++) yield { name: 'swish', ch: peak([swish(0.8, 200, 1300 + 150 * v, 220, 0.45, 0.9)]) };
    // the J-turn: thunder, and the air torn from low to high and back
    const deep = exhaust(17, { low: 62, high: 240, fine: -7, tear: 45, skew: 0.18, top: 1100, cut: 80, push: 0.7 });
    yield { name: 'jturn', ch: peak([0, 1].map((c) => { const y = swish(1.5, 170, 820, 180, 0.45, 0.9), z = blank(2.2); add(z, y); return close(shape(z.map((x, i) => x + deep[c][i] * 0.8 * soft(0, 0.2, i / SR) * (1 - soft(1.1, 2.1, i / SR))), () => 1), 0.2); })) };
  }
  s = 1225595087;                          // (from here on the same row of chances as before the engines were rebuilt: no other sound may change with them)
  // ── the other jets ──
  {
    const T = 7, X = 0.6, n = len(T + X), low = noise(T + X), a = filt(copy(low), 'lo', 72), b = filt(low, 'band', 135, 0.9), da = drift(n, 2.6), db = drift(n, 4.2);
    for (let i = 0; i < n; i++) a[i] = a[i] * 5.2 * (1 + 0.32 * da(i)) + b[i] * 5.6 * (1 + 0.30 * db(i));
    const ch = [];
    for (let c = 0; c < 2; c++) {
      const y = copy(a), w = noise(T + X);
      for (const [kind, f, q, g, hz] of [['band', 290, 0.7, 3.4, 5.5], ['band', 640, 0.6, 1.35, 8], ['band', 1500, 0.5, 0.42, 12], ['hi', 3400, 0.6, 0.055, 17]]) {
        const z = filt(copy(w), kind, f, q), d = drift(n, hz); for (let i = 0; i < n; i++) y[i] += z[i] * g * (1 + 0.30 * d(i));   // (the skirts of these are wide: the last filter below sets the slope)
      }
      ch.push(loop(drive(filt(y, 'lo', 1700, 0.5), 0.7), T));
    }
    yield { name: 'roar', ch: level(ch, 0.18) };
  }
  {
    // (two engines: every tone twice, a hair apart, so they beat against each other)
    const T = 5, X = 0.7, n = len(T + X), y = filt(noise(T + X), 'band', 2970, 16), h = filt(noise(T + X), 'hi', 4200); for (let i = 0; i < n; i++) y[i] = y[i] * 0.95 + h[i] * 0.030;
    for (const [f, g] of [[342, 0.10], [684, 0.20], [1368, 0.11], [2052, 0.07], [2970, 0.16], [3262, 0.07], [5940, 0.035]]) for (let e = 0; e < 2; e++) {
      const d = drift(n, 6 + 3 * rnd()), v = drift(n, 3 + 4 * rnd()), w = 2 * PI * f * (e ? 1.0062 : 1) / SR; let ph = 6.28 * rnd();
      for (let i = 0; i < n; i++) { ph += w * (1 + 0.0022 * d(i)); y[i] += g * (0.72 + 0.28 * v(i)) * sin(ph); }
    }
    yield { name: 'whine', ch: level([loop(y, T)], 0.14) };
  }
  // ── a rocket's fire ──
  {
    const T = 6, X = 0.5, n = len(T + X), g1 = drift(n, 6.5), g2 = drift(n, 21), low = noise(T + X), a = filt(copy(low), 'band', 92, 0.8), b = filt(low, 'band', 205, 0.8);
    const both = crackle(blank(T + X), (i) => 190 + 110 * g1(i), (i) => 0.50 * (1 + 0.6 * g2(i))), ch = [];
    for (let c = 0; c < 2; c++) {
      const y = crackle(copy(both), (i) => 150 + 90 * g2(i), () => 0.42); filt(y, 'lo', 4600, 0.6);
      const w = filt(noise(T + X), 'band', 620, 0.4);
      for (let i = 0; i < n; i++) y[i] = (y[i] * 1.9 + a[i] * 3.0 + b[i] * 1.7 + w[i] * 0.55) * (1 + 0.30 * g1(i) + 0.20 * g2(i));
      ch.push(loop(drive(y, 0.42), T));
    }
    yield { name: 'burn', ch: level(ch, 0.20) };
  }
  // ── the cannon ──
  for (let v = 0; v < 6; v++) {
    const y = blank(0.34), k = 1 + 0.05 * sym();
    add(y, filt(shape(noise(0.03), (t) => exp(-t / 0.0024)), 'hi', 1500), 0, 1.7);
    thump(y, 0, 260 * k, 92 * k, 0.012, 0.022, 1.35); thump(y, 0, 520 * k, 190 * k, 0.008, 0.014, 1.3);
    add(y, shape(filt(noise(0.3), 'lo', 4200, 0.7, 520), (t) => (1 - exp(-t / 0.0006)) * (0.95 * exp(-t / 0.0085) + 0.20 * exp(-t / 0.045))), 0, 3.6);
    ring(y, 0.003, SHOT, 0.12); ring(y, 0.019 + 0.003 * rnd(), SHOT, 0.07);
    yield { name: 'shot', ch: peak([close(drive(y, 1.7))]) };
  }
  for (let v = 0; v < 3; v++) {
    const y = blank(0.24);
    crackle(y, () => 1e-6, () => 0); for (const [at, g] of [[0.004, 1], [0.0085, -0.4], [0.015, 0.22]]) { const o = len(at), d = len(0.0011); for (let j = 0; j < d; j++) y[o + j] += g * (1 - 2 * j / d) * 1.4; }
    add(y, shape(filt(noise(0.2), 'band', 5200 - 900 * v, 1.3, 1300), (t) => (1 - exp(-t / 0.003)) * exp(-t / 0.040)), 0.004, 1.5);
    yield { name: 'zip', ch: peak([close(filt(y, 'lo', 9000))]) };
  }
  for (let v = 0; v < 5; v++) {
    const y = blank(0.34), k = 0.85 + 0.4 * rnd();
    add(y, filt(shape(noise(0.04), (t) => exp(-t / 0.004)), 'hi', 1300), 0, 1.1); thump(y, 0, 230, 120, 0.02, 0.022, 0.32);
    ring(y, 0.001, [[640 * k, 0.020, 0.6], [1240 * k, 0.022, 0.6], [1910 * k, 0.019, 0.6], [2870 * k, 0.015, 0.5], [4240 * k, 0.010, 0.4]], 0.40, 0.12);
    add(y, shape(filt(noise(0.1), 'band', 1500 * k, 0.6, 700), (t) => exp(-t / 0.016)), 0, 1.3);
    yield { name: 'tick', ch: peak([close(drive(y, 1.2))]) };
  }
  for (let v = 0; v < 4; v++) {
    const ch = [];
    for (let c = 0; c < 2; c++) {
      const y = blank(0.8);
      add(y, shape(filt(noise(0.2), 'lo', 5200, 0.7, 500), (t) => exp(-t / 0.020)), 0, 1.7); thump(y, 0, 190, 68, 0.020, 0.070, 1.2); ring(y, 0.001, PLATE, 0.50, 0.12);
      for (let k = 0; k < 6; k++) ring(y, 0.06 + 0.42 * rnd() * rnd(), PLATE.slice(3), 0.10 * (1 - k / 8), 0.3);
      ch.push(close(drive(y, 1.3)));
    }
    yield { name: 'bang', ch: peak(ch) };
  }
  // ── a rocket motor: the hooks let go, it lights, and it is gone ──
  for (let v = 0; v < 2; v++) {
    const T = 3.2, ch = [], cr = crackle(blank(T), (i) => 260 / (1 + 2.5 * i / SR), () => 0.6); filt(cr, 'lo', 5200);
    const lit = 0.045, gone = (t) => { const u = max(0, t - lit); return (1 - exp(-u / 0.004)) / (1 + pow(u / 0.34, 1.5)); };
    for (let c = 0; c < 2; c++) {
      const y = blank(T), w = noise(T), a = filt(copy(w), 'band', 520, 0.5, 260), b = filt(copy(w), 'band', 1900, 0.4, 520), h = filt(filt(copy(w), 'hi', 2600, 0.6), 'lo', 14000, 0.7, 900), l = filt(w, 'band', 105, 0.8, 72), d = drift(y.length, 19);
      for (let i = 0; i < y.length; i++) { const t = i / SR, g = gone(t); y[i] = g * (1 + 0.22 * d(i)) * (a[i] * 2.0 + b[i] * 1.9 + h[i] * 0.75 + cr[i] * 0.8) + l[i] * 3.6 * sqrt(g) * min(1, max(0, t - lit) / 0.02); }
      ring(y, 0, CLUNK, 0.35); thump(y, 0, 120, 60, 0.02, 0.05, 0.7); thump(y, lit, 190, 58, 0.03, 0.12, 1.1);
      ch.push(close(drive(y, 1.05), 0.4));
    }
    yield { name: 'launch', ch: peak(ch) };
  }
  // ── explosions ──
  for (let v = 0; v < 4; v++) {
    const T = 4.4, ch = [], parts = [[0, 1], [0.07 + 0.07 * rnd(), 0.55], [0.19 + 0.12 * rnd(), 0.38]], one = blank(T);
    // the pressure jump and the punch are one for both ears; what rolls after is not
    for (const [at, g] of parts) { thump(one, at, 132, 41, 0.060, 0.21, 1.15 * g); thump(one, at, 300, 96, 0.024, 0.085, 1.15 * g); const o = len(at), d = len(0.0048); for (let j = 0; j < d; j++) one[o + j] += 1.6 * g * (1 - 2 * j / d); }
    for (let c = 0; c < 2; c++) {
      const y = copy(one);
      for (const [at, g] of parts) {
        add(y, filt(shape(noise(0.06), (t) => exp(-t / 0.005)), 'hi', 1100), at, 1.0 * g);
        add(y, shape(filt(noise(2.2), 'lo', 3400, 0.6, 95), (t) => (1 - exp(-t / 0.002)) * (0.8 * exp(-t / 0.13) + 0.55 * exp(-t / 0.5))), at, 3.0 * g);
      }
      const roll = filt(filt(noise(T), 'lo', 340, 0.7, 130), 'hi', 42), d = drift(y.length, 5.5), e = drift(y.length, 2.1);
      for (let i = 0; i < y.length; i++) { const t = i / SR; y[i] += roll[i] * 9.5 * pow(0.5 + 0.32 * d(i) + 0.18 * e(i), 2) * (1 - exp(-t / 0.12)) * exp(-t / 1.15); }
      for (let k = 0; k < 44; k++) { const at = 0.10 - 0.38 * log(1 - rnd() * 0.97); if (at < T - 0.1) add(y, filt(shape(noise(0.03), (t) => exp(-t / (0.002 + 0.004 * rnd()))), 'band', 900 + 3200 * rnd(), 1.2), at, 0.35 * exp(-at / 0.8) * rnd()); }
      ch.push(close(drive(filt(y, 'hi', 34), 1.15), 0.6));
    }
    yield { name: 'boom', ch: peak(ch) };
  }
  for (let v = 0; v < 2; v++) {
    const T = 3.8, ch = [], one = blank(T);
    thump(one, 0, 116, 38, 0.07, 0.26, 1.35); thump(one, 0, 240, 90, 0.03, 0.09, 0.9); thump(one, 0.16, 90, 38, 0.09, 0.30, 0.7);
    for (let c = 0; c < 2; c++) {
      const y = copy(one);
      add(y, shape(filt(noise(1.6), 'lo', 3600, 0.7, 160), (t) => (1 - exp(-t / 0.002)) * exp(-t / 0.24)), 0, 3.6);
      for (let k = 0; k < 34; k++) { const at = 0.62 * pow(rnd(), 1.7); ring(y, at, [[150 + 1500 * rnd() * rnd(), 0.02 + 0.09 * rnd(), 1], [420 + 2400 * rnd(), 0.015 + 0.03 * rnd(), 0.6]], 0.26 * (1 - at), 0.1); }
      const fire = filt(noise(T), 'band', 210, 0.5, 120), roll = filt(noise(T), 'lo', 170, 0.7, 80), d = drift(y.length, 7);
      for (let i = 0; i < y.length; i++) { const t = i / SR; y[i] += fire[i] * 2.6 * (1 - exp(-max(0, t - 0.14) / 0.10)) * exp(-t / 0.62) * (1 + 0.4 * d(i)) + roll[i] * 3.4 * (0.6 + 0.4 * d(i)) * exp(-t / 1.1) * min(1, t / 0.1); }
      ch.push(close(drive(filt(y, 'hi', 34), 1.1), 0.6));
    }
    yield { name: 'ground', ch: peak(ch) };
  }
  for (let v = 0; v < 2; v++) {
    const T = 3.6, ch = [], one = thump(thump(blank(T), 0, 120, 40, 0.06, 0.20, 1.1), 0, 260, 110, 0.03, 0.08, 0.8);
    for (let c = 0; c < 2; c++) {
      const y = copy(one);
      add(y, shape(filt(noise(0.5), 'lo', 3800, 0.6, 400), (t) => (1 - exp(-t / 0.0015)) * exp(-t / 0.055)), 0, 3.0);
      // the column goes up, hangs, and comes down as rain
      const up = filt(noise(T), 'band', 900, 0.35, 1900), rain = filt(noise(T), 'hi', 2300, 0.6), low = filt(noise(T), 'lo', 210, 0.7), d = drift(y.length, 26), e = drift(y.length, 6);
      for (let i = 0; i < y.length; i++) { const t = i / SR, r = min(1, max(0, t - 0.30) / 0.45); y[i] += up[i] * 2.6 * (1 - exp(-t / 0.05)) * exp(-t / 0.42) + rain[i] * 0.42 * r * r * exp(-t / 1.05) * (1 + 0.55 * d(i)) + low[i] * 2.4 * (0.6 + 0.4 * e(i)) * exp(-t / 0.7) * min(1, t / 0.05); }
      ch.push(close(drive(filt(y, 'hi', 34), 1), 0.6));
    }
    yield { name: 'sea', ch: peak(ch) };
  }
  for (let v = 0; v < 2; v++) {
    const T = 1.7, ch = [blank(T), blank(T)];
    [0, 0.075, 0.155, 0.225].forEach((t0, k) => { const at = t0 + 0.012 * rnd(), p = blank(0.2); thump(p, 0, 260, 118, 0.012, 0.024, 1.0); add(p, shape(filt(noise(0.15), 'lo', 3400, 0.7, 600), (t) => exp(-t / 0.024)), 0, 2.6); add(ch[k & 1], p, at, 1); add(ch[1 - (k & 1)], p, at + 0.0006, 0.55); });
    for (const y of ch) { const f = filt(noise(T), 'hi', 2500, 0.6), d = drift(y.length, 60), e = drift(y.length, 11); for (let i = 0; i < y.length; i++) { const t = i / SR; y[i] += f[i] * 0.34 * (1 - exp(-t / 0.05)) * exp(-t / 0.42) * pow(0.55 + 0.3 * d(i) + 0.25 * e(i), 2) * 2; } close(drive(y, 1.1), 0.2); }
    yield { name: 'flare', ch: peak(ch) };
  }
  {
    // Mach 1, two of the player's choice in one: the knock of the nose and that of the tail, a push below them, then thunder that rolls away for three seconds
    s = 20261230; const T = 4.2, n = len(T), one = blank(T), ch = [], front = (t, r) => 0.5 * (1 + tanh(t / r)), hills = [];
    for (let i = 0; i < n; i++) { const t = i / SR; if (t < 0.19) one[i] = 1.1 * (front(t - 0.002, 0.0009) * (1 - 2 * min(1, t / 0.15)) + front(t - 0.15, 0.0009)) * (1 - soft(0.165, 0.19, t)); }
    add(one, gulp(1.6, 66, 28, 0.42, 1.25, 0.5, 1500), 0, 1.3);
    for (const [g, long, low, from, much] of [[0.30, 2.4, 190, 0.06, 12], [0.42, 3, 150, 0.08, 13]]) { const l = []; for (let k = 0; k < much; k++) l.push([from + pow(rnd(), 1.4) * long * 0.8, 0.12 + rnd() * long * 0.25, 0.4 + rnd()]); hills.push([g, low, l]); }
    for (let c = 0; c < 2; c++) {
      const y = copy(one); add(y, filt(shape(noise(0.4), (t) => exp(-t / 0.045) * soft(0, 0.002, t)), 'lo', 4200), 0, 1.0);
      for (const [g, low, l] of hills) { const w = unit(filt(filt(filt(noise(T), 'lo', low), 'lo', low * 1.8), 'hi', 32)); for (const [at, d, h] of l) for (let i = len(at), k = i; i < n; i++) y[i] += g * h * w[i] * soft(0, 0.05, (i - k) / SR) * exp((k - i) / SR / d); }
      ch.push(close(shape(drive(filt(y, 'hi', 28), 0.55), (t) => exp(-t / 5)), 0.6));      // (it hits, and then it goes)
    }
    yield { name: 'sonic', ch: peak(ch) }; s = 247190444;
  }
  // ── the echo: a few hillsides, each duller than the last, and the wide air between them ──
  {
    const T = 2.8, ch = [];
    for (let c = 0; c < 2; c++) {
      const y = shape(filt(noise(T), 'lo', 3800, 0.6, 220), (t) => (t < 0.03 ? 0 : 0.5 * exp(-t / 0.42) + 0.10 * exp(-t / 1.0)));
      for (const [at, g, f] of [[0.092, 1, 3000], [0.171, 0.8, 2300], [0.263, 0.7, 1800], [0.402, 0.55, 1300], [0.61, 0.42, 900], [0.93, 0.28, 600]]) add(y, filt(shape(noise(0.09), (t) => sin(PI * t / 0.09)), 'lo', f), at * (1 + 0.09 * (c ? 1 : -1) * rnd()), g * 0.85);
      ch.push(close(y, 0.6));
    }
    yield { name: 'hills', ch: peak(ch) };
  }
}

const RATE = 32000;
/** `sounds`: name → its takes, as AudioBuffers, filled in the background; `ready` once every one is
 *  there. `each(name)`, if somebody sets it, is called as they arrive. `on` = the real sounds are wanted. */
const BANK = { on: NATURE && QS.get('sound') !== 'old', ready: false, sounds: Object.create(null), each: null, ms: 0, how: '' };

function fillBank() {
  if (BANK.how || typeof AudioBuffer === 'undefined') return;
  const t0 = performance.now(), each = (name) => { if (BANK.each) BANK.each(name); };
  const take = (o) => {
    if (!o) { BANK.ready = true; BANK.ms = performance.now() - t0; each(''); return; }
    const b = new AudioBuffer({ length: o.ch[0].length, numberOfChannels: o.ch.length, sampleRate: RATE });
    o.ch.forEach((x, c) => b.copyToChannel(x, c));
    (BANK.sounds[o.name] ||= []).push(b); each(o.name);
  };
  const here = () => {                     // no worker: a sound at a time, with air between them
    BANK.how = 'page'; BANK.sounds = Object.create(null);
    const it = make(RATE), step = () => { try { const r = it.next(); take(r.done ? null : r.value); if (!r.done) setTimeout(step, 40); } catch (_) { /* silence, then */ } };
    setTimeout(step, 200);
  };
  try {
    BANK.how = 'worker';
    const url = URL.createObjectURL(new Blob([`for (const o of (${make.toString()})(${RATE})) postMessage(o, o.ch.map((x) => x.buffer)); postMessage(null); close();`], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = (e) => { if (BANK.how === 'worker') take(e.data); if (!e.data) URL.revokeObjectURL(url); };
    w.onerror = (e) => { e.preventDefault(); w.terminate(); if (BANK.how === 'worker' && !BANK.ready) here(); };
  } catch (_) { here(); }
}

// Not before the start screen stands: till then every core is busy with the shaders, and a first visit
// would take longer. (All modules run in one go, the first picture included: the timer comes right
// behind it.) The pilot's own engines are worked out first, so they are there before anybody clicks.
if (BANK.on) setTimeout(fillBank, 0);

export { BANK, RATE, make };
