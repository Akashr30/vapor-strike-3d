import * as THREE from 'three';
// VAPOR STRIKE — src/player/flight.js

import { G, registerSystem } from '../core/boot.js';
import { clamp, clamp01, damp, lerp, smoothstep } from '../core/math.js';
import { jet } from './player.js';
import { DEV_BOOST, DEV_PINNED, DEV_STICK, INPUT } from './input.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: FLIGHT
// Arcade model: the jet always flies forward, the player only steers.
//   roll input  -> a target BANK angle; bank bends the heading (right = right)
//   pitch input -> a target CLIMB angle, clamped well short of vertical
// Both are damped target angles, so letting go returns to level flight and no
// input sequence can tumble the jet. Heading + climb go on p.root (order 'YXZ',
// so y is world heading and x is climb); bank and bob are cosmetic, on p.model.
// ══════════════════════════════════════════════════════════════
const MAX_BANK = 1.05;      // ~60° — dramatic, still readable
const MAX_PITCH = 0.70;     // ~40° — the anti-tumble clamp
const ROLL_K = 5.4, PITCH_K = 3.5;
const TURN_RATE = 1.42;     // rad/s of heading change at full bank (~5 s per 360°)

jet.rotation.order = 'YXZ';   // roll deliberately stays OFF the root

// §2: the AUTHORITATIVE attitude is G.player.bank / G.player.climb, not a module-private
// pair mirrored onto them. CARRIER's catapult (order 25) and the vapour dev seeder both
// have to seed it, and reaching into another section's `let` for that was invisible from
// either side. Only the cosmetic bob stays private — nothing outside here touches it.
let _bob = 0;
if (DEV_PINNED) {
  G.player.bank = DEV_STICK[0] * MAX_BANK;
  G.player.climb = DEV_STICK[1] * MAX_PITCH;
}
if (DEV_BOOST) { G.player.speed = G.player.boostSpeed; G.player.boost01 = 1; }

registerSystem('flight', 20, (dt, t) => {
  const p = G.player;
  let wantBank, wantClimb, boost;
  if (G.state === 'playing' || G.state === 'launch') {
    wantBank = INPUT.roll * MAX_BANK;
    wantClimb = INPUT.pitch * MAX_PITCH;
    boost = INPUT.boost;
  } else if (G.state === 'menu') {
    wantBank = Math.sin(t * 0.19) * 0.34;      // start-screen autopilot: a lazy banked weave
    wantClimb = Math.sin(t * 0.11) * 0.04;
    boost = false;
  } else {
    // paused / gameover: hold the last attitude. This system is {always:true}, so
    // inventing motion here would fly the jet during a pause — step 9 stops the
    // world with G.timeScale, and holding makes dt=0 a true freeze.
    wantBank = p.bank; wantClimb = p.climb; boost = false;
  }
  // Forgiving envelope: bias the climb target near the deck and near the ceiling.
  // Quadratic on purpose — barely there at 45 units so step 12 still gets a real
  // low-and-dangerous band to score, decisive below ~20 so the sea is unreachable.
  const alt = p.root.position.y;
  const low = 1 - smoothstep(p.altFloor, p.altFloor + 34, alt);
  if (low > 0) wantClimb = lerp(wantClimb, MAX_PITCH * 0.85, low * low * 0.95);
  const high = smoothstep(p.altCeil, p.altCeil + 200, alt);
  if (high > 0) wantClimb = lerp(wantClimb, -MAX_PITCH * 0.5, high * 0.95);
  wantClimb = clamp(wantClimb, -MAX_PITCH, MAX_PITCH);

  // The J-turn (order 19, next section) owns attitude and speed while it runs — it has
  // already written p.bank / p.climb / p.jtYaw / p.speed for this frame. Stick input is
  // ignored for its ~1.1 s so the reversal always completes cleanly.
  const jt = p.jturn > 0;
  if (!jt) {
    p.bank = damp(p.bank, wantBank, ROLL_K, dt);
    p.climb = damp(p.climb, wantClimb, PITCH_K, dt);
  }

  // bank is the ONLY way to turn, so every turn is a visibly banked turn
  // jtYaw, not jt, gates this: the maneuver delivers its final slice on the very frame
  // p.jturn reaches 0, and testing jt there would silently drop it (and the correction
  // that makes the reversal land on exactly 180°). The jturn system clears jtYaw on the
  // next frame, so there is no double-apply.
  let yaw = p.root.rotation.y -
    (p.jtYaw !== 0 ? -p.jtYaw : Math.sin(p.bank) * TURN_RATE * dt);
  if (yaw > Math.PI) yaw -= Math.PI * 2; else if (yaw < -Math.PI) yaw += Math.PI * 2;
  p.root.rotation.y = yaw;
  p.root.rotation.x = p.climb;

  if (!jt) p.speed = damp(p.speed, boost ? p.boostSpeed : p.baseSpeed, boost ? 2.9 : 1.7, dt);
  p.boost01 = clamp01((p.speed - p.baseSpeed) / (p.boostSpeed - p.baseSpeed));
  p.boosting = boost;
  p.turn01 = clamp01(Math.abs(p.bank) / MAX_BANK);

  p.forward(_v1);
  p.vel.copy(_v1).multiplyScalar(p.speed);
  p.root.position.addScaledVector(p.vel, dt);

  // cosmetic: bank, a nose that leads the pitch command, and an idle bob that
  // flattens out under boost (the airframe stiffens as the speed comes up)
  p.model.rotation.z = -p.bank;                         // +rotation.z banks LEFT
  // during a J-turn the airframe's own high-alpha attitude is the whole point, so the
  // maneuver keeps the nose it already set rather than having it damped away here
  if (!jt) p.model.rotation.x = (wantClimb - p.climb) * 0.16 + Math.sin(t * 0.43) * 0.012;
  _bob = damp(_bob, Math.sin(t * 0.61) * 0.16 * (1 - p.boost01 * 0.7), 3, dt);
  p.model.position.y = _bob;
  p.root.updateMatrixWorld(true);
}, { always: true });

export {
  MAX_BANK,
  TURN_RATE,
};
