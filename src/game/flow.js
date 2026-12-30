// VAPOR STRIKE — src/game/flow.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, registerSystem, removeTarget } from '../core/boot.js';
import { clamp01, lerp, smoothstep } from '../core/math.js';
import { PR_MAX, PR_MIN, _prScale, renderer } from '../render/renderer.js';
import { todReset } from '../world/world.js';
import { catapultStart, cvResetRun } from '../world/carrier.js';
import { releaseEnemy, wrecks } from '../enemies/enemies.js';
import { isBossWave, nextWave } from '../enemies/waves.js';
import { despawnBoss } from '../enemies/boss.js';
import { dropLock } from '../combat/lockon.js';
import { gunClear } from '../combat/guns.js';
import { WARN_MSL, ebClear, ewResetRun } from '../combat/enemyWeapons.js';
import { FX, _pops } from '../fx/effects.js';
import { SFX } from '../audio/sfx.js';
import { HUD, _warns, hudPad } from '../ui/hud.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
// names an earlier module needs at run time (see core/late.js)
provide({
  get addScore() { return addScore; },
  get damagePlayer() { return damagePlayer; },
  get killTarget() { return killTarget; },
  get launchComplete() { return launchComplete; },
  get startGame() { return startGame; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: GAME FLOW  (order 98)
// The state machine (menu → playing ⇄ paused → gameover → playing) plus the two
// pieces of juice that hang off it: the slow-motion beat on a cleared wave, and
// the score / damage feedback other systems call into.
//
// Three rules this section holds:
//  1. TIME. Pause is G.timeScale = 0 — every system already treats dt = 0 as a
//     true freeze, which is why nothing here has to know they exist. The slow-mo
//     ramp is timed on rdt (WALL clock): timing it on the scaled dt would slow the
//     ramp down as the ramp slowed time down, and it would never come back.
//  2. RESTART. resetRun() returns every entity to its pool and clears every
//     registry in place — no array is ever reassigned, no mesh is ever leaked.
//  3. SESSION BEST is G.bestScore, a plain variable. Nothing is ever persisted.
// ══════════════════════════════════════════════════════════════
const screensEl = document.getElementById('screens');
const fpsEl = document.getElementById('fps');
const _killPos = new THREE.Vector3();

// Wave pacing lives here: a cleared wave buys a slow-motion beat and a banner. The
// ENEMIES system raises 'clearing' and this section is the only thing that clears it.
G.kills = 0;
G.deathBy = '';

// §7 — ~0.25× for 0.5 s of REAL time, with a fast ramp in and a slower ease out.
const SLOMO_SCALE = 0.25, SLOMO_HOLD = 0.50, SLOMO_IN = 0.09, SLOMO_OUT = 0.36;
const WAVE_GAP = 1.9;         // real seconds from "wave clear" to the next spawn
const WAVE_BONUS = 100;       // × wave number, for clearing it
// The click that killed you arrives on the same frame as the death screen. Without
// a lockout it would dismiss the report you never got to read.
const OVER_LOCKOUT = 0.9;
// ?wave=N must survive a restart; a normal run restarts at 0 so the enemies
// system opens with wave 1.
const FLOW_WAVE0 = G.wave;

let _slomoT = -1, _slomoHold = SLOMO_HOLD;   // _slomoT < 0 = idle
let _waveGap = 0, _clearSeen = -1;
let _overT = 0, _newBest = false, _ranOnce = false, _wantPause = false;

/**
 * §6 — the single death path for everything Targetable (enemy jets today, boss
 * hardpoints in step 11). FX / SFX / addScore are owned by later steps, so they
 * are called only if they exist; the fallbacks keep score and health honest now.
 */
function killTarget(t, byPlayer = true) {
  if (!t || !t.alive) return;
  t.alive = false;
  t.worldPos(_killPos);
  FX.explosion(_killPos, t.kind === 'hardpoint' ? 0.8 : 1.3);
  FX.shake(0.18);
  if (typeof SFX !== 'undefined' && SFX.play) SFX.at('explosion', _killPos, 1.1);
  if (byPlayer) {
    G.kills++;
    addScore(t.scoreValue || 0, _killPos);
  }
  removeTarget(t);
  if (G.lock === t) { G.lock = null; G.lockTime = 0; G.lockHard = false; }
  if (t.onDeath) t.onDeath(byPlayer);     // entity teardown: wreck, debris, boss stage
}

/** §6 — score, and the floating popup that makes it land where it was earned. */
function addScore(points, worldPos = null) {
  const n = Math.round(points);
  if (!n) return;
  G.score += n;
  if (worldPos) FX.popup((n > 0 ? '+' : '') + n, worldPos, n > 0 ? '#9f8' : '#ff8163');
}

/**
 * §6 — the ONE place the player loses health. Flash and shake both scale with the
 * hit (a 3-damage cannon round must not read like a missile), and the flash peaks
 * rather than accumulating so a sustained burst pulses instead of whiting out.
 */
function damagePlayer(amount, cause = '') {
  if (!(amount > 0)) return;
  if (G.state !== 'playing' && G.state !== 'launch') return;   // no damage after the fact
  G.health = Math.max(0, G.health - amount);
  const f = clamp01(amount / 18);
  FX.flash('#ff3a1e', 0.14 + 0.42 * f);
  FX.shake(0.06 + 0.26 * f);
  if (typeof SFX !== 'undefined' && SFX.play) SFX.play('struck', { gain: 0.45 + 0.55 * f });
  if (G.health <= 0) gameOver(cause);
}

/** End the run: freeze-frame the jet, bank the session best, show the report. */
function gameOver(cause) {
  if (G.state === 'gameover') return;
  // a multiplayer match keeps running after you go down: elimination, then spectating
  if (G.mode === 'mp' && late.mpOnDeath) { late.mpOnDeath(cause); return; }
  G.state = 'gameover';
  G.health = 0;
  G.deathBy = cause || '';
  G.timeScale = 1; _slomoT = -1; _overT = 0;
  _newBest = G.score > G.bestScore;
  if (_newBest) G.bestScore = G.score;        // session variable — never persisted
  dropLock();
  // FLIGHT holds the last attitude on 'gameover', so the freeze-frame needs the
  // blast to explain itself. The jet stays in frame: it is the wreck.
  // scale 1.8, not more: the blast goes off ~14 units from the lens, and a bigger
  // fireball engulfs the camera instead of framing the jet inside it
  FX.explosion(G.player.root.position, 1.8);
  FX.shake(1.0);
  FX.flash('#ffb070', 0.70);
  if (typeof SFX !== 'undefined' && SFX.play) SFX.play('explosion');
  HUD.setWarning(WARN_MSL, false);
  paintScreens();
}

/**
 * Everything a fresh sortie must forget. Entities go back to their pools (nothing
 * is disposed and re-created — the pools ARE the no-leak guarantee) and every
 * registry is emptied in place.
 */
function resetRun() {
  G.score = 0; G.kills = 0; G.deathBy = '';
  G.health = G.maxHealth;
  G.flares = G.maxFlares;
  G.wave = FLOW_WAVE0; G.waveState = 'idle';
  G.waveCount = 0; G.waveSpawned = 0;
  G.missileCooldown = 0;
  G.timeScale = 1; _slomoT = -1; _waveGap = 0; _clearSeen = -1;

  // jets and wreckage back to the airframe pool (releaseEnemy does scene.remove)
  for (let i = G.enemies.length - 1; i >= 0; i--) {
    G.enemies[i].alive = false; releaseEnemy(G.enemies[i]);
  }
  G.enemies.length = 0;
  for (let i = wrecks.length - 1; i >= 0; i--) releaseEnemy(wrecks[i]);
  wrecks.length = 0;
  // UNCONDITIONALLY, not `if (G.boss)`: after finishBossDeath() G.boss is already null
  // but the break-up chunks are still flying — and those chunks ARE the rig's own
  // meshes, so leaving them alive let a re-assembled wave-10 bomber have its hull
  // parts torn back out of the scene graph. despawnBoss() null-guards G.boss itself.
  despawnBoss();
  G.targets.length = 0;                       // hardpoints left with the boss
  dropLock();

  // projectiles are pooled: retiring them IS the cleanup
  for (let i = 0; i < G.missiles.length; i++) {
    const m = G.missiles[i]; m.alive = false; m.mesh.visible = false;
  }
  for (let i = 0; i < G.enemyMissiles.length; i++) {
    const m = G.enemyMissiles[i];
    m.alive = false; m.zombie = false; m.mesh.visible = false;   // BOTH: a zombie still flies
  }
  for (let i = 0; i < G.decoys.length; i++) G.decoys[i].alive = false;
  G.incoming.length = 0;
  // Retire the rounds BEFORE clearing the ribbons: both gunClear() and ebClear()
  // early-return when their mesh is already hidden, so on a restart from a state
  // that had hidden them (death does) they would leave live rounds in the pool.
  for (let i = 0; i < G.bullets.length; i++) G.bullets[i].alive = false;
  for (let i = 0; i < G.enemyBullets.length; i++) G.enemyBullets[i].alive = false;
  gunClear(); ebClear();

  // lower every latched warning by name, so step 12's PULL UP clears too
  while (_warns.length) HUD.setWarning(_warns[0], false);
  FX.clear();
  todReset();                   // a fresh sortie starts in daylight, not at dusk
  // …and every other section that owns statics resets its own, same `typeof` guard as
  // despawnBoss: the flyby bonus window and the enemy missile gap were both inherited.
  if (typeof cvResetRun === 'function') cvResetRun();
  if (typeof ewResetRun === 'function') ewResetRun();
  // The jet keeps flying from wherever it is: re-seating it would whip the chase
  // camera across the map on every restart. Only the throttle resets.
  G.player.speed = G.player.baseSpeed;
  G.player.boost01 = 0; G.player.boosting = false;
}

/**
 * The single entry into a sortie — the start-screen click and ?autostart=1 both
 * land here, which is also why SFX.init() is wired to the click and not to this.
 */
function startGame() {
  if (G.state === 'playing' || G.state === 'launch') return;
  // A fresh page load is ALREADY reset, and resetting it would wipe the ?spawn /
  // ?fire / ?threat dev seeds that ran at module scope. Only a REstart cleans up.
  if (_ranOnce) resetRun();
  _ranOnce = true;
  // step 13 owns the opening: catapultStart() parks the jet on the deck and returns
  // true, in which case the sortie begins in 'launch' and the CARRIER system at order
  // 25 flies it until the shot is over. It declines (?autostart, ?ter=) by returning
  // false, and then the sortie simply opens in the air as it always did.
  G.state = catapultStart() ? 'launch' : 'playing';
  G.timeScale = 1;
  paintScreens();
}

/** Step 13's hand-back: the catapult sequence is done, the player has the jet. */
function launchComplete() {
  if (G.state !== 'launch') return;
  G.state = 'playing';
  G.timeScale = 1;
  paintScreens();
}

/** Esc, and the pause overlay's own click. */
function togglePause() {
  if (G.mode === 'mp') return;          // one player cannot stop a shared world
  if (G.state === 'playing') { G.state = 'paused'; G.timeScale = 0; }
  else if (G.state === 'paused') { G.state = 'playing'; G.timeScale = 1; }
  else return;
  if (typeof SFX !== 'undefined' && SFX.play) SFX.play('uiClick');
  paintScreens();
}

// Deliberately on 'click', NOT mousedown: the press that dismisses a screen happens
// while the state is still 'menu'/'gameover', which is exactly how step 6's cannon
// avoids firing on the click that starts the game.
function screenClick() {
  if (typeof SFX !== 'undefined' && SFX.init) SFX.init();   // the required gesture
  if (G.state === 'paused') { togglePause(); return; }
  if (G.state === 'gameover' && _overT < OVER_LOCKOUT) return;
  if (typeof SFX !== 'undefined' && SFX.play) SFX.play('uiClick');
  startGame();
}
screensEl.addEventListener('click', screenClick);

// Esc pauses and resumes. Edge-triggered with e.repeat filtered; the flag is consumed at
// order 98. Only a press made IN the fight (or on the pause card) counts: the take-off does not
// pause, and an Esc from it must not pause the fight that follows. In a multiplayer match
// Esc is mp/match.js's (twice = leave) and togglePause() does nothing.
addEventListener('keydown', (e) => {
  if (e.code !== 'Escape' || (G.state !== 'playing' && G.state !== 'paused')) return;
  e.preventDefault();                   // …and a full-screen window stays full screen
  if (!e.repeat) _wantPause = true;
});

/** Begin a slow-motion beat, `hold` real seconds long at SLOMO_SCALE. */
function slowMo(hold) { _slomoT = 0; _slomoHold = hold; }

// ── the overlay: ONE className write per transition, and the report is filled in
//    only on the frame it appears ──
const OV = {
  score: document.getElementById('soScore'), best: document.getElementById('soBest'),
  wave: document.getElementById('soWave'), kills: document.getElementById('soKills'),
  badge: document.getElementById('soBadge'),
};
let _scrC = null;
function paintScreens() {
  const s = G.state === 'menu' ? 'start' : G.state === 'gameover' ? 'over'
    : G.state === 'paused' ? 'pause' : '';
  if (s === _scrC) return;
  screensEl.className = s ? 'on ' + s : '';
  _scrC = s;
  if (s !== 'over') return;
  OV.score.textContent = hudPad(Math.round(G.score), 6);
  OV.best.textContent = hudPad(Math.round(G.bestScore), 6);
  OV.wave.textContent = hudPad(Math.max(1, G.wave), 2);
  OV.kills.textContent = hudPad(G.kills, 2);
  OV.badge.classList.toggle('on', _newBest && G.score > 0);
}

registerSystem('flow', 98, (dt, t, rdt) => {
  if (_wantPause) { _wantPause = false; togglePause(); }
  paintScreens();
  if (G.state === 'gameover') {
    // Time dies with the player: the blast gets its first third of a second at full
    // speed, then the world eases to a dead stop behind the report. A still frame
    // reads as a wreck; a world still cruising past reads as nothing happened.
    _overT += rdt;
    G.timeScale = 1 - smoothstep(0.35, 1.6, _overT);
    return;
  }
  if (G.state !== 'playing' && G.state !== 'launch') return;   // menu / paused: nothing to pace
  if (G.health <= 0) { gameOver('hull'); return; }             // belt and braces

  // ── wave pacing: the last kill of a wave buys the slow-motion beat ──
  if (G.waveState === 'clearing') {
    if (_clearSeen !== G.wave) {
      _clearSeen = G.wave;
      _waveGap = WAVE_GAP;
      slowMo(SLOMO_HOLD);
      const bonus = WAVE_BONUS * Math.max(1, G.wave);
      addScore(bonus);
      // Hull is otherwise NEVER restored — flares are restocked every wave but health
      // was not, so run length was decided purely by cumulative attrition and wave
      // 8–10 became a wall no skill could clear. The clear beat now gives something back.
      const heal = isBossWave(G.wave) ? 40 : 20;
      if (G.health < G.maxHealth) {
        G.health = Math.min(G.maxHealth, G.health + heal);
        HUD.toast('WAVE CLEAR  +' + bonus + '   HULL +' + heal);
      } else HUD.toast('WAVE CLEAR  +' + bonus);
    }
    _waveGap -= rdt;
    if (_waveGap <= 0) nextWave();
  }

  // ── slow motion, on the wall clock ──
  if (_slomoT >= 0) {
    _slomoT += rdt;
    const a = _slomoT;
    if (a < SLOMO_IN) G.timeScale = lerp(1, SLOMO_SCALE, a / SLOMO_IN);
    else if (a < SLOMO_IN + _slomoHold) G.timeScale = SLOMO_SCALE;
    else {
      const u = (a - SLOMO_IN - _slomoHold) / SLOMO_OUT;
      if (u >= 1) { G.timeScale = 1; _slomoT = -1; }
      else G.timeScale = lerp(SLOMO_SCALE, 1, smoothstep(0, 1, u));
    }
  } else G.timeScale = 1;
}, { always: true });

if (G.autostart) startGame();

// dev: the states a headless frame can never reach on its own. ?over=1 shows the
// report, ?over=2 the report with a new session best, ?over=3 the death frame
// itself. 1 and 2 wipe the FX afterwards: the death blast goes off ~14 units from
// the lens, and at t≈0 (all a headless shot ever sees) it fills the whole frame.
{
  const DEV_OVER = QS.get('over') || '';
  if (DEV_OVER) {
    G.score = 18450; G.kills = 27; G.wave = 6;
    G.bestScore = DEV_OVER === '2' ? 0 : 24850;
    gameOver('dev');
    if (DEV_OVER !== '3') FX.clear();
  }
  if (QS.get('pause') === '1') togglePause();
  // ?pop=1 seeds score popups in front of the lens (they live ~1 s, so nothing
  // else would survive to the shutter)
  if (QS.get('pop') === '1') {
    const p = G.player;
    p.forward(_v1);
    _v2.set(-_v1.z, 0, _v1.x).normalize();
    for (let i = 0; i < 3; i++) {
      _v3.copy(p.root.position).addScaledVector(_v1, 60 + i * 26)
        .addScaledVector(_v2, (i - 1) * 22);
      _v3.y += 4 + i * 5;
      FX.popup('+' + (100 + i * 100), _v3);
      _pops[i].t = 0.10 + i * 0.22;              // staggered ages, mid-rise
    }
  }
}

// dev FPS readout (unscaled time, so slow-mo does not lie about the frame rate) — and
// the ADAPTIVE RESOLUTION that G.fps exists for. Two consecutive short samples step the
// pixel ratio down; four seconds of headroom steps it back up. Hysteretic on purpose: a
// single-sample trigger oscillates, and a resize every half second is worse than a soft
// frame. At the floor the lens flare goes too — its two biggest quads span 0.8 and 0.46
// of screen height additively, which on a fill-bound frame is not free.
let _fpsAcc = 0, _fpsFrames = 0, _fpsLow = 0, _fpsHigh = 0;
registerSystem('devhud', 99, (dt, t, rdt) => {
  _fpsAcc += rdt; _fpsFrames++;
  if (_fpsAcc >= 0.5) {
    G.fps = Math.round(_fpsFrames / _fpsAcc);
    // draw calls are on the dev readout because §7 caps them at 120 typical
    if (G.dev) fpsEl.textContent = G.fps + ' FPS · ' + renderer.info.render.calls + ' calls · '
      + (renderer.info.render.triangles / 1000).toFixed(1) + 'k tris'
      + (_prScale < 1 ? ' · pr' + (PR_MAX * _prScale).toFixed(2) : '');
    _fpsAcc = 0; _fpsFrames = 0;

    if (G.fps > 0 && G.fps < 55) { _fpsLow++; _fpsHigh = 0; }
    else if (G.fps > 58) { _fpsHigh++; _fpsLow = 0; }
    else { _fpsLow = 0; _fpsHigh = 0; }
    if (_fpsLow >= 2 && _prScale > PR_MIN / PR_MAX + 1e-3) {
      _fpsLow = 0;
      late._prScale = Math.max(PR_MIN / PR_MAX, _prScale * 0.85);
      setRenderScale();
    } else if (_fpsHigh >= 8 && _prScale < 1) {
      _fpsHigh = 0;
      late._prScale = Math.min(1, _prScale / 0.85);
      setRenderScale();
    }
  }
}, { always: true });

function setRenderScale() {
  renderer.setPixelRatio(PR_MAX * _prScale);
  renderer.setSize(innerWidth, innerHeight);
  late.FX_LOW = _prScale <= PR_MIN / PR_MAX + 1e-3;   // bottom step: the flare goes too
}

export {
  OVER_LOCKOUT,
  SLOMO_HOLD,
  SLOMO_IN,
  SLOMO_OUT,
  SLOMO_SCALE,
  WAVE_BONUS,
  WAVE_GAP,
  addScore,
  damagePlayer,
  gameOver,
  killTarget,
  launchComplete,
  paintScreens,
  resetRun,
  screenClick,
  slowMo,
  startGame,
  togglePause,
};
