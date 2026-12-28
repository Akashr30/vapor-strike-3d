import * as THREE from 'three';
// VAPOR STRIKE — src/ui/hud.js

import { late, provide } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { clamp01, lerp } from '../core/math.js';
import { LOCK_HARD_T } from '../combat/lockon.js';
import { MSL_COOLDOWN } from '../combat/missiles.js';
import { muteEl } from '../audio/sfx.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3();
// names an earlier module needs at run time (see core/late.js)
provide({
  get HUD() { return HUD; },
  get HUD_ALT_K() { return HUD_ALT_K; },
  get HUD_MACH() { return HUD_MACH; },
  get hudKmh() { return hudKmh; },
  get _toastT() { return _toastT; }, set _toastT(v) { _toastT = v; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: HUD  (order 95)
// A 2D DOM overlay, not 3D geometry: text is free, crisp at any resolution and
// costs zero draw calls. The whole layer is pointer-events:none and every panel
// is pinned to a corner, so the centre of the frame stays clear for the fight.
//
// The rule that keeps it cheap: DOM refs are cached ONCE and every write is
// dirty-checked against _hudC. A steady-state frame touches the DOM zero times;
// only the values that actually changed are written, so the browser never
// re-lays-out the overlay while the jet is just cruising. Blinks and pulses are
// CSS animations for the same reason — no per-frame style writes.
// ══════════════════════════════════════════════════════════════
const HUD_MACH = 1225;      // km/h at Mach 1, low over the sea
const HUD_ALT_K = 3.3;      // world units    → the "feet" on the tape
const HUD_TOAST_T = 2.0;    // seconds a toast lives (real time)
/**
 * The speed on the dial, km/h. The jet flies as fast as is good to fly (90 units a second, 165
 * with the burner); the dial says what a real one would be doing then: 800 km/h in cruise, Mach
 * 1.5 with the burner lit, and never under 700 in the air, however hard it brakes in a J-turn.
 * On the catapult it counts up from nothing. Only the number: nothing flies by it.
 */
function hudKmh(p) {
  const v = p.speed, u = v / p.baseSpeed;
  if (u >= 1) return Math.round(800 + (v - p.baseSpeed) / (p.boostSpeed - p.baseSpeed) * (1.5 * HUD_MACH - 800));
  return Math.round(G.state === 'launch' ? 800 * u : 700 + 100 * clamp01(u));
}
const HUD_WARN_MAX = 2;     // warning lines latched at once — enforced in setWarning()

// `var`, not `const`, ON PURPOSE: startWave() lives in an EARLIER section and
// guards its banner with `typeof HUD !== 'undefined'` — and the ?spawn=N dev seed
// calls startWave() at module scope, before this line has run. `typeof` on a
// const still inside its TDZ THROWS; a hoisted var is simply 'undefined' until
// here, which is exactly what that guard was written to expect.
var HUD = {
  // §6 — cached DOM refs. Nothing in this file may query the DOM per frame.
  refs: {
    main: document.getElementById('hudMain'),
    score: document.getElementById('hScore'),
    wave: document.getElementById('hWave'),
    waveSt: document.getElementById('hWaveSt'),
    spd: document.getElementById('hSpd'),
    mach: document.getElementById('hMach'),
    alt: document.getElementById('hAlt'),
    ab: document.getElementById('hAB'),
    hull: document.getElementById('hBL'),
    hp: document.getElementById('hHp'),
    hpFill: document.getElementById('hHpFill'),
    flares: document.getElementById('hFlares'),
    jt: document.getElementById('hJt'),
    wpn: document.getElementById('hWpn'),
    mslFill: document.getElementById('hMslFill'),
    mslTxt: document.getElementById('hMslTxt'),
    lock: document.getElementById('hLock'),
    con: document.getElementById('hCon'),
    radar: document.getElementById('hRadarCv'),
    warn: document.getElementById('hWarn'),
    toast: document.getElementById('hToast'),
  },

  /**
   * §6 — latch a warning line on or off. Idempotent, so callers may spam
   * setWarning(text, true) every frame (step 8's MISSILE, step 12's PULL UP);
   * the banner shows every active line and blinks in CSS.
   */
  setWarning(text, on) {
    const i = _warns.indexOf(text);
    // the cap is enforced HERE, so the banner block downstream can read _warns[0] and
    // _warns[1] directly instead of allocating a slice() every frame
    if (on) { if (i < 0 && _warns.length < HUD_WARN_MAX) _warns.push(text); }
    else if (i >= 0) _warns.splice(i, 1);
  },

  /** §6 — brief centre-screen message ('WAVE 3', 'LOW ALTITUDE BONUS'). */
  toast(text) {
    HUD.refs.toast.textContent = text;
    _toastT = HUD_TOAST_T;        // the order-95 system fades it on real time
  },
};

const _warns = [];
let _toastT = 0, _toastA = -1, _toastY = -1;

// flare pips are built from G.maxFlares once, then only ever class-toggled
const _pips = [];
for (let i = 0; i < G.maxFlares; i++) {
  const el = document.createElement('i');
  el.className = 'pip';
  HUD.refs.flares.appendChild(el);
  _pips.push(el);
}

// last value written for every field — the dirty-check that keeps the DOM quiet
const _hudC = {
  cls: null, score: -1, wave: -1, wst: '', spd: -1, mach: -1, alt: -1, ab: -1,
  hp: -1, hpw: -1, hull: '', fl: -1, msl: -1, mslT: -2, rdy: -1,
  lockK: -2, lockCls: '', w0: '\u0000', w1: '\u0000', con: -1,
};
// zero-padded digits keep the panel width constant, so a rising score never
// nudges the layout. `hudPad`, not `pad`: short module-scope names are how two
// steps collide into a SyntaxError.
const hudPad = (v, n) => { let s = String(v); while (s.length < n) s = '0' + s; return s; };

registerSystem('hud', 95, (dt, t, rdt) => {
  const R = HUD.refs, p = G.player;
  // The start screen and the death report both own the whole frame, so the HUD goes
  // fully off for each; 'paused' keeps it lit and frozen (nothing changes). It used to
  // only DIM on gameover, and a ghost score, ghost MSL bar and ghost radar showing
  // through the veil read as bleed-through rather than as design.
  const cls = (G.state === 'menu' || G.state === 'gameover') ? 'off' : '';
  if (cls !== _hudC.cls) {
    R.main.className = cls;
    if (muteEl) muteEl.style.visibility = G.state === 'gameover' ? 'hidden' : '';
    _hudC.cls = cls;
  }
  if (cls === 'off') return;                     // invisible: read nothing, draw nothing

  // ── score / wave ──
  if (G.score !== _hudC.score) { R.score.textContent = hudPad(Math.round(G.score), 6); _hudC.score = G.score; }
  if (G.wave !== _hudC.wave) { R.wave.textContent = hudPad(G.wave, 2); _hudC.wave = G.wave; }
  const wst = G.boss ? 'BOSS' : G.waveState === 'spawning' ? 'INBOUND'
    : G.waveState === 'active' ? 'ENGAGE' : G.waveState === 'clearing' ? 'CLEAR' : 'STANDBY';
  if (wst !== _hudC.wst) { R.waveSt.textContent = wst; _hudC.wst = wst; }

  // ── speed / altitude / afterburner ──
  const spd = hudKmh(p);
  if (spd !== _hudC.spd) {
    R.spd.textContent = hudPad(spd, 3); _hudC.spd = spd;
    const mach = Math.round(spd / HUD_MACH * 100);
    if (mach !== _hudC.mach) { R.mach.textContent = (mach / 100).toFixed(2); R.mach.classList.toggle('on', mach >= 100); _hudC.mach = mach; }
  }
  const alt = Math.round(Math.max(0, p.root.position.y) * HUD_ALT_K);
  if (alt !== _hudC.alt) { R.alt.textContent = hudPad(alt, 4); _hudC.alt = alt; }
  // J-turn readiness: ACTIVE while reversing, else RDY or the whole seconds remaining.
  // Dirty-checked like every other field here — no DOM write unless the text changed.
  const jtTxt = p.jturn > 0 ? 'ACTIVE'
              : p.jturnCd > 0 ? Math.ceil(p.jturnCd) + 's' : 'RDY';
  if (jtTxt !== _hudC.jt) {
    R.jt.textContent = jtTxt;
    R.jt.style.color = jtTxt === 'RDY' ? '' : 'rgba(255,190,120,.92)';
    _hudC.jt = jtTxt;
  }
  const ab = p.boost01 > 0.06 ? 1 : 0;
  if (ab !== _hudC.ab) { R.ab.classList.toggle('on', !!ab); _hudC.ab = ab; }

  // ── hull + flares ──
  const hp = Math.max(0, Math.round(G.health));
  if (hp !== _hudC.hp) { R.hp.textContent = hudPad(hp, 3); _hudC.hp = hp; }
  const hpw = Math.round(clamp01(G.health / G.maxHealth) * 200) * 0.5;   // 0.5% steps
  if (hpw !== _hudC.hpw) { R.hpFill.style.width = hpw + '%'; _hudC.hpw = hpw; }
  const hull = 'pnl' + (hp <= 25 ? ' crit' : hp <= 55 ? ' warn' : '');
  if (hull !== _hudC.hull) { R.hull.className = hull; _hudC.hull = hull; }
  if (G.flares !== _hudC.fl) {
    for (let i = 0; i < _pips.length; i++) _pips[i].classList.toggle('off', i >= G.flares);
    _hudC.fl = G.flares;
  }

  // ── missile cooldown: the bar FILLS as the next shot arms ──
  const k = G.missileCooldown > 0 ? clamp01(1 - G.missileCooldown / MSL_COOLDOWN) : 1;
  const msl = Math.round(k * 100);
  if (msl !== _hudC.msl) { R.mslFill.style.width = msl + '%'; _hudC.msl = msl; }
  // compare on the INTEGER, then format: toFixed built a fresh string every frame of
  // the 1.5 s cooldown just to throw it away on the comparison
  const mslT = G.missileCooldown > 0 ? Math.round(G.missileCooldown * 10) : -1;
  if (mslT !== _hudC.mslT) {
    R.mslTxt.textContent = mslT < 0 ? 'RDY' : (mslT / 10).toFixed(1);
    _hudC.mslT = mslT;
  }
  const rdy = G.missileCooldown > 0 ? 0 : 1;
  if (rdy !== _hudC.rdy) { R.wpn.className = rdy ? 'pnl rdy' : 'pnl'; _hudC.rdy = rdy; }

  // ── lock state: the DOM line carries the telemetry, the 3D reticle the feel ──
  // each branch keys on a NUMBER (bucket / distance step) so the string is built only
  // when the readout actually changes, not once per frame while a lock hardens
  let lockCls, lockK;
  if (!G.lock) { lockCls = 'none'; lockK = -1; }
  else if (!G.lockHard) {
    lockCls = 'soft'; lockK = Math.round(clamp01(G.lockTime / LOCK_HARD_T) * 20) * 5;
  } else {
    lockCls = 'hard';
    lockK = 1000 + Math.round(G.lock.worldPos(_v1).distanceTo(p.root.position) / 10) * 10;
  }
  if (lockK !== _hudC.lockK) {
    R.lock.textContent = lockK < 0 ? 'NO LOCK'
      : lockCls === 'soft' ? 'ACQ ' + lockK + '%'
        : 'LOCKED ' + (lockK - 1000) + ' M';
    _hudC.lockK = lockK;
  }
  if (lockCls !== _hudC.lockCls) { R.lock.className = lockCls; _hudC.lockCls = lockCls; }

  // ── warnings (blink is CSS) ──
  // slice().join() allocated an array AND a string every frame while two warnings were
  // latched — i.e. during MISSILE + PULL UP, the busiest moment in the game. Compare the
  // (capped at 2) entries by identity instead and concatenate only on a change.
  const w0 = _warns.length > 0 ? _warns[0] : '', w1 = _warns.length > 1 ? _warns[1] : '';
  if (w0 !== _hudC.w0 || w1 !== _hudC.w1) {
    const warn = w1 ? w0 + '\n' + w1 : w0;
    R.warn.textContent = warn;
    R.warn.classList.toggle('on', warn !== '');
    _hudC.w0 = w0; _hudC.w1 = w1;
  }

  // ── toast: real time, so slow-mo and pause do not stretch the banner ──
  if (_toastT > 0) {
    _toastT -= rdt;
    const age = HUD_TOAST_T - _toastT;
    const a = Math.min(clamp01(age / 0.14), clamp01(_toastT / 0.45));
    const y = Math.round(lerp(10, -6, clamp01(age / 0.9)));   // drifts up as it fades
    if (Math.abs(a - _toastA) > 0.02) { R.toast.style.opacity = a.toFixed(2); _toastA = a; }
    if (y !== _toastY) { R.toast.style.transform = 'translate(-50%,' + y + 'px)'; _toastY = y; }
    if (_toastT <= 0) { _toastT = 0; R.toast.style.opacity = '0'; _toastA = 0; }
  }

  // ── radar (2D canvas: blips move every frame, so they must not be DOM) ──
  late.drawRadar(rdt);
  if (late._radCon !== _hudC.con) { R.con.textContent = late._radCon + ' CON'; _hudC.con = late._radCon; }
}, { always: true });

export {
  HUD,
  HUD_ALT_K,
  HUD_MACH,
  HUD_TOAST_T,
  _warns,
  hudKmh,
  hudPad,
};
