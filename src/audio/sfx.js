// VAPOR STRIKE — src/audio/sfx.js

import { provide } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp01, lerp, rand } from '../core/math.js';
import { MIX, mixFrame, mixPlay, mixStart, tone } from './mix.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get SFX() { return SFX; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: AUDIO/SFX  (order 85)
// Every sound is SYNTHESISED — no files, no fetches, nothing to fail from file://.
// This is the switchboard: the one SFX object the rest of the game talks to. What is HEARD
// comes from mix.js (real sounds, each from its own place); the beeps and hums below are the
// old set, for `?sound=old` and the classic look.
// Three rules hold this section together:
//
// 1. NOTHING may ever throw. Headless verification has no audio device and a throw
//    in a gun callback fired 13×/s would take the whole game down, so every public
//    method wraps its body in try/catch and every one of them no-ops until the
//    context exists. `var SFX`, not const, for the same reason HUD is a var: the
//    ?lock / ?guns / ?fire dev seeds run `typeof SFX !== 'undefined'` at MODULE
//    scope, in earlier sections, and `typeof` on a const in its TDZ throws.
// 2. Nothing sounds before a GESTURE (autoplay policy): SFX.ready stays false until the
//    first click or keypress. In headless that is never, which is exactly why the game
//    still runs there. The old set makes its AudioContext in that gesture. The real one
//    has it made BEFORE (early()), asleep: a browser may take a second over it, the page
//    stands still meanwhile, and that second was the first one of the take-off.
// 3. Per-shot cost is two nodes. The cannon fires 13×/s and each enemy adds its
//    own, so the filters live on persistent BUSES and a round is just a
//    BufferSource + Gain off one shared noise buffer. Continuous sounds (engine,
//    beeps) are ONE graph, driven by parameter ramps at order 85 — never rebuilt.
// ══════════════════════════════════════════════════════════════
const AX_MASTER = 0.85;
// per-name minimum spacing: the cannon would otherwise stack 13 voices/s into a
// crackle, and a stream landing on a jet fires 'hit' just as often
const AX_MIN = { gun: 0.055, egun: 0.062, hit: 0.05, explosion: 0.035, lock: 0.05, crash: 0.09 };

let _axCtx = null, _axMaster = null, _axSfx = null, _axGunBus = null, _axHitBus = null;
let _axNoise = null, _axEngA = null, _axEngB = null, _axEngLP = null, _axEngG = null;
let _axEngN = null, _axEngBP = null, _axEngNG = null;
let _axEngOn = 1, _axBeep = 0, _axBeepAcc = 1e3, _axWarnAcc = 1e3, _axWarnAlt = 0;
const _axNext = Object.create(null);       // name -> ctx time the voice may fire again
// events that only the real set tells apart, and what the old set plays for them
const AX_OLD = { struck: ['hit'], diveSea: ['explosion'], diveLand: ['explosion'], splash: ['explosion'], swing: ['missile'], pullup: ['warning'], cat: ['missile', 'hit'], rgun: [] };
const _axErrs = [];                        // diagnostics only; ?sound=1 also logs

// ?sound=1 forces the context up at load (the ONLY way headless exercises this
// section, since it never produces a gesture) and surfaces swallowed errors.
const AX_DEBUG = QS.get('sound') === '1';

function axErr(e) {
  const m = 'SFX: ' + ((e && e.message) || e);
  if (_axErrs.length < 24) _axErrs.push(m);
  if (AX_DEBUG) { try { console.warn(m); } catch (_) { /* nothing left to try */ } }
}

// one second of slightly-correlated noise, reused by every burst, sweep and the
// engine roar — generating it once is what keeps a gunshot down to two nodes
function axNoiseBuffer(c) {
  const n = Math.floor(c.sampleRate * 1.1);
  const buf = c.createBuffer(1, n, c.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    last = last * 0.34 + w * 0.66;         // mild lowpass: white noise alone is hissy
    d[i] = last;
  }
  return buf;
}

// A note on the envelopes below: setValueAtTime(0) → linearRamp up → exponentialRamp
// down. The exponential leg is legal only because the linear leg has already lifted
// the value off zero, and it never targets 0 — both are Web Audio hard rules.
// §6's SFX.play(name, opts) scales a whole voice through here rather than threading a
// gain argument down three helpers. Set for the duration of one switch, then reset.
let _axVG = 1;
function axBurst(dur, gain, dest, rate) {
  gain *= _axVG;
  const c = _axCtx, t0 = c.currentTime;
  const s = c.createBufferSource();
  s.buffer = _axNoise; s.playbackRate.value = rate || 1;
  const g = c.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.008, dur * 0.25));
  g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  s.connect(g); g.connect(dest || _axSfx);
  s.start(t0, Math.random() * 0.4); s.stop(t0 + dur + 0.03);
}

function axSweep(dur, gain, type, f0, f1, q) {
  gain *= _axVG;
  const c = _axCtx, t0 = c.currentTime;
  const s = c.createBufferSource();
  s.buffer = _axNoise; s.loop = true;
  const bq = c.createBiquadFilter();
  bq.type = type; bq.Q.value = q;
  bq.frequency.setValueAtTime(f0, t0);
  bq.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.03, dur * 0.22));
  g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  s.connect(bq); bq.connect(g); g.connect(_axSfx);
  s.start(t0, Math.random() * 0.4); s.stop(t0 + dur + 0.04);
}

function axTone(type, f0, f1, dur, gain) {
  gain *= _axVG;
  const c = _axCtx, t0 = c.currentTime;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t0);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.010, dur * 0.25));
  g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  o.connect(g); g.connect(_axSfx);
  o.start(t0); o.stop(t0 + dur + 0.03);
}

var SFX = {
  ctx: null,
  muted: false,
  ready: false,

  /** The context and the way out of it. Null where there is no Web Audio at all. */
  open() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const c = new AC();
    _axCtx = c; SFX.ctx = c;
    _axMaster = c.createGain();
    _axMaster.gain.value = SFX.muted ? 0 : AX_MASTER;
    _axMaster.connect(c.destination);
    if (MIX.on) mixStart(c, _axMaster);
    return c;
  },

  /** Everything init() needs, made ahead of it and put to sleep. */
  early() {
    try { if (!_axCtx) { const c = SFX.open(); if (c && c.suspend) c.suspend(); } } catch (e) { _axCtx = null; axErr(e); }
  },

  /** §6 — MUST be called from a user gesture. Idempotent, and never throws. */
  init() {
    try {
      if (SFX.ready) {                     // (a browser that lets the press pass and only counts the whole click)
        if (MIX.on && _axCtx.state === 'suspended' && _axCtx.resume) _axCtx.resume();
        return;
      }
      const c = _axCtx || SFX.open();
      if (!c) return;                      // no Web Audio at all: stay silent forever
      if (MIX.on) {
        SFX.ready = true;
        if (c.state !== 'running' && c.resume) c.resume();
        axMuteLabel();
        return;
      }
      _axSfx = c.createGain(); _axSfx.gain.value = 1; _axSfx.connect(_axMaster);

      // persistent filter buses, so the two highest-rate voices allocate no filter
      _axGunBus = c.createBiquadFilter();
      _axGunBus.type = 'bandpass'; _axGunBus.frequency.value = 1750; _axGunBus.Q.value = 1.1;
      _axGunBus.connect(_axSfx);
      _axHitBus = c.createBiquadFilter();
      _axHitBus.type = 'highpass'; _axHitBus.frequency.value = 2300;
      _axHitBus.connect(_axSfx);
      _axNoise = axNoiseBuffer(c);

      // ── engine: two detuned saws through a lowpass (the hum, pitch = speed) plus
      //    a looping noise band (the roar, level = afterburner). One graph, forever;
      //    order 85 only ever ramps its parameters. ──
      _axEngG = c.createGain(); _axEngG.gain.value = 0; _axEngG.connect(_axMaster);
      _axEngLP = c.createBiquadFilter();
      _axEngLP.type = 'lowpass'; _axEngLP.frequency.value = 320; _axEngLP.Q.value = 0.9;
      _axEngLP.connect(_axEngG);
      _axEngA = c.createOscillator();
      _axEngA.type = 'sawtooth'; _axEngA.frequency.value = 47; _axEngA.connect(_axEngLP);
      _axEngB = c.createOscillator();
      // 1.5× and a few cents off: the beating between them is what stops a synth
      // drone from sounding like a test tone
      _axEngB.type = 'sawtooth'; _axEngB.frequency.value = 70.5;
      _axEngB.detune.value = 9; _axEngB.connect(_axEngLP);
      _axEngA.start(); _axEngB.start();
      _axEngNG = c.createGain(); _axEngNG.gain.value = 0; _axEngNG.connect(_axMaster);
      _axEngBP = c.createBiquadFilter();
      _axEngBP.type = 'bandpass'; _axEngBP.frequency.value = 480; _axEngBP.Q.value = 0.7;
      _axEngBP.connect(_axEngNG);
      _axEngN = c.createBufferSource();
      _axEngN.buffer = _axNoise; _axEngN.loop = true;
      _axEngN.connect(_axEngBP); _axEngN.start();

      SFX.ready = true;
      if (c.state === 'suspended' && c.resume) c.resume();
      axMuteLabel();
    } catch (e) { SFX.ready = false; axErr(e); }
  },

  /** §6 — hard mute at the master gain, so voices already scheduled go quiet too. */
  setMuted(m) {
    try {
      SFX.muted = !!m;
      if (_axMaster && _axCtx)
        _axMaster.gain.setTargetAtTime(SFX.muted ? 0 : AX_MASTER, _axCtx.currentTime, 0.02);
      axMuteLabel();
    } catch (e) { axErr(e); }
  },

  /**
   * §6 — one-shot voices. Unknown names are a silent no-op, never an error.
   * opts: { gain } scales this voice against its own tuned level (1 = as tuned).
   */
  play(name, opts = {}) {
    try {
      if (!SFX.ready || SFX.muted) return;
      if (MIX.on) { mixPlay(name, opts.gain > 0 ? opts.gain : 1); return; }
      if (AX_OLD[name]) { for (const n of AX_OLD[name]) SFX.play(n); return; }
      const min = AX_MIN[name];
      if (min) {
        const now = _axCtx.currentTime;
        if ((_axNext[name] || 0) > now) return;
        _axNext[name] = now + min;
      }
      _axVG = opts.gain > 0 ? opts.gain : 1;
      switch (name) {
        case 'gun':                        // dry, bright, and very short
          axBurst(0.05, 0.13, _axGunBus, rand(0.92, 1.24)); break;
        case 'egun':                       // the same cannon, pitched down: incoming
          axBurst(0.055, 0.10, _axGunBus, rand(0.62, 0.86)); break;
        case 'hit':
          axBurst(0.04, 0.10, _axHitBus, rand(0.8, 1.3)); break;
        case 'explosion':
          axSweep(0.75, 0.50, 'lowpass', 1200, 90, 1.0);
          axTone('sine', 112, 30, 0.50, 0.34); break;
        case 'crash':                      // a jet going in, somewhere below: all thud, no crack
          axSweep(1.50, 0.55, 'lowpass', 520, 45, 0.8);
          axTone('sine', 74, 24, 1.05, 0.36); break;
        case 'missile':                    // the whoosh, over the motor lighting
          axSweep(0.55, 0.26, 'bandpass', 380, 2600, 0.8);
          axTone('sawtooth', 185, 88, 0.45, 0.075); break;
        case 'lock':
          axTone('square', 880, 880, 0.055, 0.070); break;
        case 'lockHard':                   // two tones = "it took"
          axTone('square', 1245, 1245, 0.13, 0.085);
          axTone('square', 1660, 1660, 0.17, 0.055); break;
        case 'warning':
          axTone('square', 720, 720, 0.14, 0.075);
          axTone('square', 545, 545, 0.16, 0.050); break;
        case 'flare':
          axSweep(0.42, 0.24, 'bandpass', 2400, 520, 0.7);
          axTone('triangle', 640, 180, 0.30, 0.090); break;
        case 'uiClick':
          axTone('square', 520, 520, 0.04, 0.060); break;
        case 'bossDeath':
          axSweep(1.70, 0.60, 'lowpass', 1600, 60, 1.1);
          axTone('sine', 150, 24, 1.40, 0.40); break;
        default: break;
      }
      _axVG = 1;
    } catch (e) { _axVG = 1; axErr(e); }
  },

  /** The same, for something that happens at a place in the world: it is heard from there. */
  at(name, pos, gain = 1, old = 1) {     // (`old` = how loud the old set plays it: it knows nothing of places)
    try {
      if (!SFX.ready || SFX.muted) return;
      if (MIX.on) mixPlay(name, gain, pos); else SFX.play(name === 'crashSea' ? 'crash' : name, { gain: old });
    } catch (e) { axErr(e); }
  },

  /** §6 — continuous hum. Pitch and filter both ride the speed; ramps, never rebuilds. */
  engine(speed01, boosting) {
    try {
      if (!SFX.ready || MIX.on) return;
      const s = clamp01(speed01), c = _axCtx, t0 = c.currentTime;
      const f = 47 + 44 * s;
      _axEngA.frequency.setTargetAtTime(f, t0, 0.08);
      _axEngB.frequency.setTargetAtTime(f * 1.5, t0, 0.08);
      _axEngLP.frequency.setTargetAtTime(320 + 1500 * s, t0, 0.10);
      _axEngG.gain.setTargetAtTime(_axEngOn * (0.055 + 0.075 * s), t0, 0.12);
      // the roar is where the afterburner actually lives — it more than doubles
      _axEngBP.frequency.setTargetAtTime(480 + 1450 * s, t0, 0.15);
      _axEngNG.gain.setTargetAtTime(
        _axEngOn * (0.016 + 0.048 * s + (boosting ? 0.038 : 0)), t0, 0.15);
    } catch (e) { axErr(e); }
  },

  /** §6 — 0..1; the order-85 system turns this into the beep interval. */
  lockBeepRate(rate01) {
    try { _axBeep = clamp01(rate01); } catch (e) { axErr(e); }
  },
};

if (G.nosound) SFX.muted = true;           // §9 — ?nosound=1 starts muted, not broken

// ── the visible mute button. Lives OUTSIDE #hud (see the CSS) so it is reachable
//    over the start screen, and its own click is the gesture that boots the audio. ──
const muteEl = document.getElementById('hMute');
function axMuteLabel() {
  if (!muteEl) return;
  const txt = SFX.muted ? 'SND OFF' : 'SND ON';
  if (muteEl.textContent !== txt) muteEl.textContent = txt;   // dirty-checked, like the HUD
  muteEl.classList.toggle('muted', SFX.muted);
}
if (muteEl) muteEl.addEventListener('click', (e) => {
  e.stopPropagation();                     // must not fall through to #screens → startGame
  SFX.init();
  SFX.setMuted(!SFX.muted);
  SFX.play('uiClick');
});
axMuteLabel();

// Autoplay policy: the context may only be created from a gesture, and a tab that
// was backgrounded can come back suspended — so every gesture also nudges it.
function axKick() {
  try {
    if (!SFX.ready) SFX.init();
    else if (_axCtx && _axCtx.state === 'suspended' && _axCtx.resume) _axCtx.resume();
  } catch (e) { axErr(e); }
}
addEventListener('pointerdown', axKick);
addEventListener('keydown', axKick);
// another tab in front: the game stands still, so its engines must not roar on behind it
if (MIX.on) document.addEventListener('visibilitychange', () => {
  try { if (SFX.ready) { if (document.hidden) _axCtx.suspend(); else _axCtx.resume(); } } catch (e) { axErr(e); }
});
if (AX_DEBUG) SFX.init();                  // headless makes no gesture; ?sound=1 stands in

// The context is made as soon as the start screen stands. What takes a browser so long is waking its
// own sound service; asked for the list of loudspeakers it does that on the side (no permission is
// needed for it, and the list is not looked at). Where it cannot be asked, a page over plain http,
// the making itself has to wait for it: then once the start screen has been drawn.
if (MIX.on) {
  const md = navigator.mediaDevices, go = () => SFX.early();
  if (md && md.enumerateDevices) setTimeout(() => md.enumerateDevices().then(go, go), 0); else setTimeout(go, 1500);
}

// Parameter updates only — voices are fired from wherever the event happens.
// {always:true} so the hum keeps running on the start screen, and so a pause can
// duck it instead of leaving a drone under a frozen world.
registerSystem('audio', 85, (dt, t, rdt) => {
  if (!SFX.ready) return;
  try {
    const p = G.player;
    _axEngOn = (G.state === 'paused' || G.state === 'gameover') ? 0 : 1;
    if (!MIX.on) SFX.engine(p.boost01, p.boosting);
    // lock beep: interval collapses as the lock hardens, then the hard lock gets a
    // higher, tighter tick — the ear knows it is done before the reticle turns red
    if (_axBeep > 0 && _axEngOn && !SFX.muted) {
      _axBeepAcc += rdt;
      if (_axBeepAcc >= lerp(0.52, 0.075, _axBeep)) {
        _axBeepAcc = 0;
        const hard = G.lockHard;
        if (MIX.on) tone(hard ? 1560 : 1180, hard ? 0.055 : 0.038, hard ? 0.075 : 0.060);
        else axTone('square', hard ? 1560 : 1080, hard ? 1560 : 1080, hard ? 0.05 : 0.035,
          hard ? 0.055 : 0.040);
      }
    } else _axBeepAcc = 1e3;               // primed: a new lock beeps on its first frame
    // and the threat tone, for as long as something is actually tracking you
    if (G.incoming.length > 0 && _axEngOn && !SFX.muted) {
      _axWarnAcc += rdt;
      if (_axWarnAcc >= 0.30) {
        _axWarnAcc = 0; _axWarnAlt ^= 1;
        if (MIX.on) tone(_axWarnAlt ? 1040 : 760, 0.13, 0.11);
        else axTone('square', _axWarnAlt ? 960 : 700, _axWarnAlt ? 960 : 700, 0.11, 0.062);
      }
    } else _axWarnAcc = 1e3;
  } catch (e) { axErr(e); }
}, { always: true });
// the real sounds are heard from the camera, so they come after it (90, 90.5)
if (MIX.on) registerSystem('mix', 91.4, (dt, t, rdt) => {
  if (!SFX.ready) return;
  try { mixFrame(dt, rdt); } catch (e) { axErr(e); }
}, { always: true });

export {
  SFX,
  _axErrs,
  muteEl,
};
