// VAPOR STRIKE — src/combat/countermeasures.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { rand } from '../core/math.js';
import { _ewA, _ewB } from './enemyWeapons.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get FLARE_R() { return FLARE_R; },
  get FLARE_SAFE() { return FLARE_SAFE; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: COUNTERMEASURES  (order 62)
// C drops a cluster of FLARE_N decoys, G.flares of them per wave (startWave
// restocks). A decoy is pure logic plus heat: its body is drawn by EMITTING into
// the existing additive fire pool every frame, so a full cluster burning costs
// ZERO extra draw calls and zero extra materials — and it inherits the exact same
// tone-mapped-free look as every other hot thing in the game.
// Falloff is real: the cluster fans out behind the jet, loses its speed to drag
// and then falls, so flares visibly drop away from the flight path.
// The spoof itself lives in stepEMissile/pickDecoy — a seeker that comes within
// FLARE_R of a burning decoy takes it instead, permanently, and fuses out there.
// ══════════════════════════════════════════════════════════════
const FLARE_N    = 4;        // decoys per press: a cluster reads, a single dot does not
const FLARE_MAX  = 16;       // pooled — 4 presses' worth in the air at once
const FLARE_TTL  = 3.6;      // seconds of burn (about 3 s of usable protection)
// Seeker-capture radius, and it has to be LARGE — this is the number the whole
// countermeasure lives or dies on. Decoys trail BEHIND the jet while enemy missiles
// come at you from AHEAD, so a small radius is geometrically useless: the missile
// cannot get within 58 units of something behind you without going through you first.
// MEASURED at 58: every spoof happened after impact. The break-lock distance has to
// beat the closing rate, and 150 units is under a second of flight — so reacting to
// the launch warning works and a panic drop at knife range is honestly too late.
const FLARE_R    = 150;
// A decoy still in the jet's wake must NOT capture a seeker. MEASURED: without this,
// a flare dropped at the last instant spoofed the missile and the missile then flew
// straight THROUGH the player to reach a decoy two units off its tail — spoofed, and
// still a hit. Dropping early is now the skill; dropping late is genuinely too late.
const FLARE_SAFE = 26;
// emit ticks/sec per decoy. Each tick spends up to 3 slots of the 320-particle fire
// pool, so a full cluster burning is ~45 live — deliberate headroom, because the
// pool's measured worst case (6 blasts + a salvo) already reaches ~311 and emit()
// drops silently when it is full: a greedy flare would thin out the explosions.
const FLARE_RATE = 18;
const FLARE_BACK = 7.0;      // how far behind the jet the cluster is ejected
// A SLOW TRICKLE on top of the per-wave restock. From wave 10 the global missile gap is
// down to 3.5 s, so a 45 s wave can put a dozen launches at you against three flares —
// the answer to a sustained late-wave engagement was arithmetically absent.
const FL_TOPUP = 13.0;       // seconds per +1 flare, capped at G.maxFlares
let _flTopUp = FL_TOPUP;

// dev: ?cm=1 drops a cluster and ages it into frame 1. Screenshot only.
const DEV_CM = QS.get('cm') === '1';

let _cmInit = false, _wantFlare = false;

// C is free: SPACE is lock (step 4), F missiles (step 5), X / LMB guns (step 6).
// Edge-triggered in its own listener with e.repeat filtered, so holding C cannot
// dump the whole load in one wave — the flag is consumed at order 62.
addEventListener('keydown', (e) => {
  if (e.code === 'KeyC' && !e.repeat) _wantFlare = true;
});

/** Drop one cluster. Returns false when the dispenser is empty. */
function dropFlares() {
  if (G.flares <= 0) return false;
  G.flares--;
  const p = G.player;
  p.forward(_ewA);
  _ewB.set(-_ewA.z, 0, _ewA.x);                  // right of the flight path
  if (_ewB.lengthSq() < 1e-6) _ewB.set(1, 0, 0);
  _ewB.normalize();
  for (let i = 0; i < FLARE_N; i++) {
    let f = null;
    for (let k = 0; k < G.decoys.length; k++) if (!G.decoys[k].alive) { f = G.decoys[k]; break; }
    if (!f) {
      if (G.decoys.length >= FLARE_MAX) break;
      f = { alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), t: 0, acc: 0 };
      G.decoys.push(f);
    }
    const side = (i % 2 ? 1 : -1) * (1 + (i >> 1) * 0.6);
    f.alive = true; f.t = 0; f.acc = 0;
    f.pos.copy(p.root.position).addScaledVector(_ewA, -FLARE_BACK).addScaledVector(_ewB, side * 1.4);
    f.pos.y -= 0.8;
    // Ejected hard DOWN and OUT, like a real dispenser, keeping only a third of the
    // jet's momentum. The lateral speed is not cosmetic: it is what clears FLARE_SAFE
    // in a quarter of a second, and a slow fan (7–13 u/s) left the whole cluster
    // sitting in the flight path where a seeker would pull a missile through the jet.
    f.vel.copy(p.vel).multiplyScalar(0.35)
      .addScaledVector(_ewB, side * rand(20, 30))
      .addScaledVector(_ewA, rand(-14, -4));
    f.vel.y += rand(-16, -8);
  }
  late.FX.shake(0.05);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('flare');
  return true;
}

/** One decoy, one frame: drag, sink, and burn. Returns false when it is spent. */
function stepDecoy(f, dt) {
  f.t += dt;
  if (f.t >= FLARE_TTL) { f.alive = false; return false; }
  const drag = Math.exp(-1.35 * dt);
  f.vel.multiplyScalar(drag);
  f.vel.y -= 15 * dt;                            // falls away once the speed is gone
  f.pos.addScaledVector(f.vel, dt);
  // The burn, dimming over the life so a spent flare visibly stops being a decoy.
  // Three ingredients, and the proportions matter: a first pass with a fat grey
  // smoke puff per tick buried the light inside a pale halo and the whole cluster
  // read as fog. Additive glow + a hot core + falling sparks is what says "flare",
  // and the smoke is a thin trace behind it, not a cloud around it.
  const u = 1 - f.t / FLARE_TTL, br = 0.30 + 0.70 * u;
  f.acc += dt * FLARE_RATE;
  let n = Math.floor(f.acc);
  if (n > 3) n = 3;
  f.acc -= n;
  for (let i = 0; i < n; i++) {
    // the core: blinding white-gold, barely moves — this is the "light" of the flare
    late.emit(late.fxFire, f.pos.x + rand(-0.3, 0.3), f.pos.y + rand(-0.3, 0.3), f.pos.z + rand(-0.3, 0.3),
      rand(-2, 2), rand(-1, 3), rand(-2, 2), rand(0.16, 0.30),
      rand(4.5, 6.5) * br, 1.0, 1, 0.98, 0.86, 1, 1, 0.46, 0.08, 0, 3.0, 2);
    // a wide, faint halo — additive, so it glows instead of greying the sky out.
    // TEX_GLOW's core stop is at 0.30, so only the middle third of a particle reads
    // as bright: sizes here have to be generous or a burning flare looks like a spark.
    if (i === 0) late.emit(late.fxFire, f.pos.x, f.pos.y, f.pos.z, 0, 0, 0, 0.18,
      22 * br, 14 * br, 1, 0.66, 0.30, 0.26 * br, 1, 0.34, 0.06, 0, 0, 0);
    // sparks that fall away: the shower is the read at any distance
    late.emit(late.fxFire, f.pos.x, f.pos.y, f.pos.z,
      rand(-11, 11), rand(-7, 5), rand(-11, 11), rand(0.30, 0.60),
      rand(1.2, 2.0), 0.2, 1, 0.90, 0.58, 1, 1, 0.28, 0.04, 0, 1.1, 26);
  }
  // sooty trace, well under the emit rate: enough to mark the path, never a cloud
  if (Math.random() < dt * 7) late.emit(late.fxSmoke, f.pos.x, f.pos.y, f.pos.z,
    rand(-1.5, 1.5), rand(1, 4), rand(-1.5, 1.5), rand(0.6, 1.0),
    0.5, rand(2.0, 3.0), 0.46, 0.44, 0.42, 0.26 * br, 0.30, 0.29, 0.28, 0, 1.6, -0.7);
  return true;
}

function initCountermeasures(t) {
  _cmInit = true;
  if (DEV_CM) {
    const SUB = 0.02, p = G.player;
    dropFlares();
    // Framing only. A real cluster falls away BEHIND the jet — which is behind the
    // chase cam, so it is off screen within a fifth of a second and a headless frame
    // would show nothing. Walk the seeded decoys out in front of the lens instead, so
    // the shot can show what one looks like burning. Their velocities are untouched.
    p.forward(_ewA);
    _ewB.set(-_ewA.z, 0, _ewA.x).normalize();
    let k = 0;
    for (let i = 0; i < G.decoys.length; i++) {
      const f = G.decoys[i];
      if (!f.alive) continue;
      f.pos.copy(p.root.position).addScaledVector(_ewA, 44 + (k % 2) * 15)
        .addScaledVector(_ewB, (k - 1.5) * 10);
      f.pos.y -= 3 + k * 1.5;
      k++;
    }
    for (let s = 0; s < 24; s++) {
      late.FX.step(SUB, SUB);
      for (let i = 0; i < G.decoys.length; i++) if (G.decoys[i].alive) stepDecoy(G.decoys[i], SUB);
    }
  }
}

registerSystem('countermeasures', 62, (dt, t) => {
  if (!_cmInit) initCountermeasures(t);
  const live = G.state === 'playing' || G.state === 'launch';
  if (_wantFlare) { _wantFlare = false; if (G.state === 'playing') dropFlares(); }   // none on the catapult
  if (!live) {
    if (G.state !== 'paused') for (let i = 0; i < G.decoys.length; i++) G.decoys[i].alive = false;
    return;
  }
  // the trickle. Reset (not decremented) at a full load, so startWave's own restock
  // hands the timer back without either section having to know about the other.
  if (G.flares >= G.maxFlares) _flTopUp = FL_TOPUP;
  else {
    _flTopUp -= dt;
    if (_flTopUp <= 0) {
      _flTopUp = FL_TOPUP; G.flares++;
      if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('FLARE RELOAD');
    }
  }
  for (let i = 0; i < G.decoys.length; i++) {
    const f = G.decoys[i];
    if (f.alive) stepDecoy(f, dt);
  }
}, { always: true });

export {
  FLARE_N,
  FLARE_R,
  FLARE_TTL,
  FL_TOPUP,
  dropFlares,
  stepDecoy,
};
