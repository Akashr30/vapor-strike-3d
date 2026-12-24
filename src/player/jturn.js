// VAPOR STRIKE — src/player/jturn.js

import { late } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp01 } from '../core/math.js';
import { INPUT } from './input.js';
import { MAX_BANK } from './flight.js';

// ══════════════════════════════════════════════════════════════
// SECTION: J-TURN — instant reversal
//
// A post-stall reversal: the nose comes up to high alpha, thrust vectoring pivots the
// jet through 180°, and it drops out pointing the other way with the speed washed off.
// This is the Herbst maneuver (a "J-turn") — a real thing a thrust-vectoring Su-57 can
// do, which is why it belongs on THIS airframe and not on a generic jet.
//
// Why it is worth a key: banking is the only way to turn (TURN_RATE 1.42 at MAX_BANK
// 1.05 → sin(1.05)·1.42 ≈ 1.23 rad/s), so a hard 180 costs π/1.23 ≈ 2.6 s of wide,
// committed, predictable turn. The J-turn does it in 1.15 s on the spot. That is the
// difference between losing a bandit that just overshot you and getting behind him.
//
// The cost keeps it honest: it eats your energy (speed drops to ~42% and has to be
// rebuilt), your stick is locked out until it finishes, and it has a 6.5 s cooldown.
// Use it wrong and you are slow, pointed at nothing, with no escape move left.
// ══════════════════════════════════════════════════════════════
const JT_DUR = 1.15;         // s — the whole reversal
const JT_CD = 6.5;           // s cooldown
const JT_SPD_FLOOR = 0.42;   // fraction of baseSpeed at the apex
const JT_ALPHA = 1.15;       // rad of cosmetic nose-up at the apex (~66°)
const JT_CLIMB = 0.20;       // rad of REAL climb — a small energy trade, not a zoom
const JT_TAP = 0.28;         // s window for the double-tap S alias

let _jtTapT = -1, _jtQPrev = false;

// dev harness: headless only reaches ~frame 1, so a keypress can never be captured.
// ?jt=<0..1> pins the reversal at that fraction of its arc so it can be screenshotted,
// exactly like ?boost=1 and ?stick= do for the afterburner and the bank.
const DEV_JT = QS.has('jt') ? clamp01(+QS.get('jt') || 0) : -1;

G.player.jturn = 0;          // seconds remaining
G.player.jturnCd = 0;
G.player.jtYaw = 0;          // heading delta FLIGHT should apply this frame
G.player.jtDir = 1;
G.player.jtBank = 1;         // roll direction; jtDir is the yaw sign (its negative)
G.player.jtSpin = 0;         // yaw already delivered, so the total lands on exactly π

/**
 * Break the lock of every enemy missile currently chasing the player.
 * Reuses the flare spoof contract exactly (see the decoy branch in ENEMY WEAPONS):
 * target cleared, alive=false + zombie=true to leave every hit test, and a shortened
 * fuse so the miss READS as a defeat instead of a missile wandering off into the haze.
 */
function jturnDefeatMissiles() {
  let n = 0;
  const list = G.enemyMissiles || [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m || !m.alive || !m.target) continue;
    m.target = null;
    m.alive = false; m.zombie = true;
    if (typeof late.EM_LIFE === 'number') m.t = Math.max(m.t, late.EM_LIFE - 1.4);
    n++;
  }
  return n;
}

function jturnStart() {
  const p = G.player;
  if (p.jturn > 0 || p.jturnCd > 0) return false;
  if (G.state !== 'playing') return false;          // not on the catapult or a menu
  p.jturn = JT_DUR; p.jturnCd = JT_DUR + JT_CD;
  p.jtSpin = 0;
  // Continue the turn the pilot was ALREADY making, so it reads as their own turn
  // snapping tight rather than the jet picking a side. Level flight reverses right.
  // Note the sign flip: normal flight is `yaw -= sin(bank)·TURN_RATE`, so a positive
  // (right) bank DECREASES yaw — jtDir has to be the negative of the bank sign to keep
  // rotating the same way.
  p.jtBank = p.bank > 0.06 ? 1 : p.bank < -0.06 ? -1 : 1;
  p.jtDir = -p.jtBank;

  const dodged = jturnDefeatMissiles();
  // No FX.vaporTrail() call on purpose: the vapour system (order 81) derives strength
  // from bank G-load and pitch rate every frame, and a J-turn at MAX_BANK is ~2.0 g,
  // which saturates that formula. The trails come for free — forcing them here would
  // just be overwritten two orders later.
  if (typeof late.FX !== 'undefined' && late.FX.shake) late.FX.shake(0.45);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) {
    late.SFX.play('missile');                              // closest thing to an airframe whoosh
    if (dodged) late.SFX.play('flare');
  }
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) {
    late.HUD.toast(dodged ? 'J-TURN — ' + dodged + ' MISSILE' + (dodged > 1 ? 'S' : '') + ' DEFEATED'
                     : 'J-TURN');
  }
  return true;
}

registerSystem('jturn', 19, (dt, t, rdt) => {
  const p = G.player;
  // {always:true} is required, but a reversal must never survive leaving the cockpit:
  // FLIGHT is also always-on and keys off p.jturn, so a half-finished maneuver left
  // standing would spin the jet forever on the death screen with a frozen jtYaw.
  if (G.state !== 'playing') {
    if (p.jturn > 0) { p.jturn = 0; p.jtYaw = 0; p.jtSpin = 0; }
    _jtQPrev = false; _jtTapT = -1;
    return;
  }
  if (p.jturnCd > 0) p.jturnCd = Math.max(0, p.jturnCd - rdt);   // real time: a cooldown
                                                                 // must not stall in slow-mo
  // ── trigger: Q, or a double-tap of S ──
  // S is the pitch-down axis, so a HOLD must never fire this. Only two presses inside
  // JT_TAP count, which no amount of ordinary pitching down produces.
  const q = !!INPUT.keys.KeyQ;
  if (q && !_jtQPrev) jturnStart();
  _jtQPrev = q;

  // pinned dev pose: hold the arc at ?jt=<u> so a screenshot can show the attitude
  if (DEV_JT >= 0) {
    p.jturn = JT_DUR * (1 - DEV_JT) || 1e-4;
    p.jtBank = 1; p.jtDir = -1;   // both, or the bank below goes NaN
    p.jtSpin = Math.PI * (DEV_JT * DEV_JT * (3 - 2 * DEV_JT));
  }

  if (p.jturn <= 0) { p.jtYaw = 0; return; }

  // ── run the reversal ──
  p.jturn = Math.max(0, p.jturn - dt);
  const u = 1 - p.jturn / JT_DUR;                 // 0 → 1 across the maneuver
  // smoothstep on the ANGLE, then differentiate, so the pivot eases in and out and the
  // total is exactly π however variable dt lands
  const want = Math.PI * (u * u * (3 - 2 * u));
  p.jtYaw = (want - p.jtSpin) * p.jtDir;
  p.jtSpin = want;

  const arc = Math.sin(Math.PI * u);              // 0 at the ends, 1 at the apex
  p.model.rotation.x = JT_ALPHA * arc;            // nose way up: the high-alpha signature
  p.climb = JT_CLIMB * arc;                       // a modest real climb
  p.bank = p.jtBank * MAX_BANK * (0.35 + 0.65 * arc);   // bank sign, not yaw sign
  p.speed = p.baseSpeed * (1 - (1 - JT_SPD_FLOOR) * arc);
  // p.turn01 / p.boost01 / p.boosting are deliberately NOT set here — FLIGHT recomputes
  // all three at order 20 from the bank and speed above, and gets the right answers.

  if (p.jturn <= 0) {                             // land exactly on the reversed heading
    p.jtYaw += (Math.PI - p.jtSpin) * p.jtDir;
    p.jtSpin = Math.PI;
    // Hand back a NEUTRAL stick. The cursor is an absolute stick, so without this the
    // player's pre-maneuver bank command is still standing and the jet immediately
    // turns back the way it came — which reads as "the J-turn did nothing".
    INPUT.ox0 = INPUT.ox = INPUT.mx - innerWidth * 0.5;
    INPUT.oy0 = INPUT.oy = INPUT.my - innerHeight * 0.5;
    INPUT.mxRef = INPUT.mx; INPUT.myRef = INPUT.my;
    INPUT.reOrigin = 1;
    p.bank = 0;                                   // wings level on the new heading
  }
}, { always: true });

// double-tap S, kept out of the polled path because a tap is an EDGE, and key repeat
// while the pitch axis is held would otherwise fire it continuously
addEventListener('keydown', (e) => {
  if (e.code !== 'KeyS' || e.repeat) return;
  const now = G.realTime;
  if (_jtTapT > 0 && now - _jtTapT <= JT_TAP) { jturnStart(); _jtTapT = -1; }
  else _jtTapT = now;
});

export {
  JT_CD,
  JT_DUR,
};
