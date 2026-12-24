// VAPOR STRIKE — src/player/input.js

import { G, QS, registerSystem } from '../core/boot.js';
import { clamp01, damp } from '../core/math.js';

// ══════════════════════════════════════════════════════════════
// SECTION: INPUT
// Pointer-lock-free: the mouse's offset from screen centre IS the stick — dead
// zone in the middle, full deflection well before the screen edge, mild expo so
// small movements are precise. Arrows/WASD are an equal alternative and take
// over while held. SHIFT is the afterburner. Registered at order 10 with
// {always:true} so opening a menu neutralises the stick instead of freezing it.
// ══════════════════════════════════════════════════════════════
const MOUSE_SPAN = 0.42;   // fraction of the half-viewport that means full deflection
const MOUSE_DEAD = 0.09;   // centre dead zone, same units
const MOUSE_REBASE = 0.45;  // s to blend a re-based stick origin out, once the pilot moves
const KEY_RAMP = 4.8;      // on/off keys need a ramp; the mouse is already analogue

const INPUT = {
  pitch: 0, roll: 0,       // smoothed −1..1 — what FLIGHT reads
  boost: false,
  mouse: false,            // true once the mouse has moved (headless stays neutral)
  mx: 0, my: 0,
  // Stick ORIGIN — the screen point that means "neutral". Normally the centre of the
  // viewport, but the J-turn re-bases it to wherever the cursor happens to be, then
  // lets it slide back. Without that, a scripted heading change is instantly undone:
  // the cursor is an ABSOLUTE stick, so a cursor still parked right of centre resumes
  // the old right bank the moment the maneuver releases control, and the jet turns
  // straight back the way it came.
  ox: 0, oy: 0,            // live origin offset from viewport centre, in pixels
  ox0: 0, oy0: 0,          // the offset as captured, so the blend cannot compound
  mxRef: 0, myRef: 0,      // cursor position when the origin was captured
  reOrigin: 0,             // 1 → 0 blend factor; the offset is ox0 * reOrigin
  keys: Object.create(null),
};

// dev harness: the headless renderer only reaches ~frame 1, so ?boost=1 and
// ?stick=<roll>,<pitch> are the only way to SEE the afterburner and the bank in
// a screenshot. Absent from normal play.
const DEV_BOOST = QS.get('boost') === '1';
const DEV_STICK = (QS.get('stick') || '').split(',').map(Number);
const DEV_PINNED = DEV_STICK.length === 2 && !DEV_STICK.some(isNaN);

addEventListener('mousemove', (e) => {
  INPUT.mx = e.clientX; INPUT.my = e.clientY; INPUT.mouse = true;
});
document.addEventListener('mouseleave', () => { INPUT.mouse = false; });  // recentre off-window
addEventListener('blur', () => { for (const k in INPUT.keys) INPUT.keys[k] = false; });
addEventListener('keydown', (e) => {
  INPUT.keys[e.code] = true;
  if (e.code === 'Space' || e.code.indexOf('Arrow') === 0) e.preventDefault();  // no page scroll
});
addEventListener('keyup', (e) => { INPUT.keys[e.code] = false; });

// ── the control reference, in one place ──────────────────────────────────────
// Rendered into BOTH the start-screen strip and the pause card. It used to be hand
// written into the start screen only, which meant (a) adding the J-turn silently left
// the pause screen wrong, and (b) once you clicked to fly there was nowhere to look a
// binding up again. `sd` is the short label for the thin bottom strip; `strip:false`
// keeps an alias out of it without hiding it from the pause card.
const CONTROLS = [
  { g: 'FLIGHT', items: [
    { k: 'MOUSE',         d: 'STEER' },
    { k: 'WASD / ARROWS', d: 'STEER' },
    { k: 'SHIFT',         d: 'AFTERBURNER' },
    { k: 'Q',             d: 'J-TURN — INSTANT 180°', sd: 'J-TURN' },
    { k: 'S S',           d: 'J-TURN (DOUBLE-TAP)', strip: false },
  ] },
  { g: 'WEAPONS', items: [
    { k: 'SPACE',   d: 'LOCK / NEXT TARGET', sd: 'LOCK' },
    { k: 'F',       d: 'MISSILE' },
    { k: 'X / LMB', d: 'GUNS' },
  ] },
  { g: 'DEFENCE', items: [
    { k: 'C', d: 'FLARES — SPOOF A MISSILE', sd: 'FLARES' },
  ] },
  { g: 'SYSTEM', items: [
    { k: 'V',   d: 'VIEW: CHASE / COCKPIT / HUD', strip: false },   // pause card only: V
                                                                 // does nothing on the menu
    { k: 'P',   d: 'PAUSE' },
    { k: 'SND', d: 'MUTE (CLICK IT)', strip: false },
  ] },
];

(function renderControls() {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const strip = document.getElementById('keyStrip');
  if (strip) {
    strip.innerHTML = CONTROLS.flatMap((sec) => sec.items)
      .filter((i) => i.strip !== false)
      .map((i) => '<span><b>' + esc(i.k) + '</b>' + esc(i.sd || i.d) + '</span>').join('');
  }
  const grid = document.getElementById('ctrlGrid');
  if (grid) {
    grid.innerHTML = CONTROLS.map((sec) =>
      '<div class="grp"><div class="gh">' + esc(sec.g) + '</div>' +
      sec.items.map((i) => '<div class="cr"><b>' + esc(i.k) + '</b><span>' +
        esc(i.d) + '</span></div>').join('') + '</div>').join('');
  }
})();

// dead zone removed, then blended toward quadratic: precise near centre, full
// authority at the edge of the span.
function stickAxis(v) {
  const a = Math.abs(v);
  if (a <= MOUSE_DEAD) return 0;
  const s = clamp01((a - MOUSE_DEAD) / (MOUSE_SPAN - MOUSE_DEAD));
  return (v < 0 ? -1 : 1) * (s * s * 0.55 + s * 0.45);
}

registerSystem('input', 10, (dt, t, rdt) => {
  const K = INPUT.keys;
  const kPitch = (K.ArrowUp || K.KeyW ? 1 : 0) - (K.ArrowDown || K.KeyS ? 1 : 0);
  const kRoll = (K.ArrowRight || K.KeyD ? 1 : 0) - (K.ArrowLeft || K.KeyA ? 1 : 0);
  let tPitch = 0, tRoll = 0;
  if (G.state === 'playing' || G.state === 'launch') {
    if (DEV_PINNED) { tRoll = DEV_STICK[0]; tPitch = DEV_STICK[1]; }
    else if (kPitch || kRoll) { tPitch = kPitch; tRoll = kRoll; }
    else if (INPUT.mouse) {
      // ONE span for both axes: normalising roll to the half-WIDTH and pitch to the
      // half-HEIGHT made pitch 1.6× more sensitive than roll on 16:10 and 1.78× on
      // 16:9, so the same gesture gave a different bank-to-climb ratio on every window.
      const span = innerHeight * 0.5;
      // ox/oy shift what counts as neutral — see the INPUT declaration. It decays back
      // to a true centred stick over MOUSE_REBASE seconds so the scheme cannot drift.
      if (INPUT.reOrigin > 0) {
        // Held until the pilot MOVES the cursor, not on a timer. A timer drags the stale
        // bank back in while they are still reading the new heading; waiting for real
        // input means the reversal holds until they actually ask for something else.
        // Blend (not snap) once they do, or regaining control would jerk the airframe.
        const moved = Math.abs(INPUT.mx - INPUT.mxRef) + Math.abs(INPUT.my - INPUT.myRef) > 6;
        if (moved) INPUT.reOrigin = Math.max(0, INPUT.reOrigin - rdt / MOUSE_REBASE);
        // ox0 * factor, never ox *= factor — the latter compounds every frame and
        // collapsed the offset to nothing within a few frames.
        INPUT.ox = INPUT.ox0 * INPUT.reOrigin;
        INPUT.oy = INPUT.oy0 * INPUT.reOrigin;
      } else { INPUT.ox = 0; INPUT.oy = 0; }
      tRoll = stickAxis((INPUT.mx - innerWidth * 0.5 - INPUT.ox) / span);
      tPitch = stickAxis((innerHeight * 0.5 + INPUT.oy - INPUT.my) / span);   // up = nose up
    }
    INPUT.boost = DEV_BOOST || !!(K.ShiftLeft || K.ShiftRight);
  } else INPUT.boost = false;                        // menus/pause: stick recentres
  // unscaled rdt: slow-motion must not make the controls feel sluggish
  const k = (kPitch || kRoll) ? KEY_RAMP : 13;
  INPUT.pitch = damp(INPUT.pitch, tPitch, k, rdt);
  INPUT.roll = damp(INPUT.roll, tRoll, k, rdt);
  G.player.pitchInput = INPUT.pitch; G.player.rollInput = INPUT.roll;
}, { always: true });

export {
  DEV_BOOST,
  DEV_PINNED,
  DEV_STICK,
  INPUT,
};
