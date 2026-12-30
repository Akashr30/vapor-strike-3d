// VAPOR STRIKE — src/combat/missiles.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { scene } from '../render/renderer.js';
import { seaHeight } from '../world/ocean.js';
import { bakeAO, finGeom, mergeGeos } from '../entities/su57/geometry.js';
import { at } from '../entities/su57/factory.js';
import { INPUT } from '../player/input.js';
import { faceQuat } from '../enemies/enemies.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
// names an earlier module needs at run time (see core/late.js)
provide({
  get MSL_COOLDOWN() { return MSL_COOLDOWN; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: PLAYER WEAPONS — heat-seeking missiles  (order 55)
// F fires from alternating wing stations, 1.5 s cooldown, unlimited ammo.
// §7: heat-seeking toward G.lock, no lock -> flies straight. It homes on a SOFT lock
// too, at a degraded seeker rate — refusing guidance during the 0.6 s acquisition
// silently burned a 1.5 s shot with nothing in the world to say why, and F is
// documented with no lock precondition. Earning the hard lock still buys the full
// turn rate, which is what actually decides whether a manoeuvring bandit is hit.
// Guidance is turn-rate limited (MSL_TURN rad/s) so the missile carves a visible
// arc onto the target instead of snapping to the bearing; the lead point comes
// from the target's frame-to-frame displacement, so it works on any Targetable
// (§5) including boss hardpoints that have no velocity of their own.
// Hit tests are NOT written here — the pool is handed to registerProjectiles().
// ══════════════════════════════════════════════════════════════
const MSL_MAX      = 8;      // pooled airframes; 1 draw call each while in flight
const MSL_COOLDOWN = 1.5;    // §7
const MSL_VMAX     = 330;
const MSL_ACC      = 250;    // boost-motor burn: launch speed -> VMAX in ~0.8 s
const MSL_TURN     = 2.05;   // rad/s — a wide, readable curve, not a snap-track
const MSL_TURN_SOFT = 0.95;  // …fired inside the acquisition window: it guides, badly
const MSL_LIFE     = 6.5;    // seconds before the fuse gives up
const MSL_R        = 1.5;    // sweep radius, on top of the target's own
const MSL_DMG      = 60;     // one-shots waves 1–4, two for the tougher jets
const MSL_LEAD     = 1.15;   // seconds of lead the seeker will pull at most

// dev: headless Chrome renders ~frame 1, so ?fire=1 simulates missiles already in
// flight (trail and all) and ?boom=1 ages an explosion into frame. Screenshot only.
const DEV_FIRE = QS.get('fire') === '1';
const DEV_BOOM = QS.get('boom') === '1';

// ── the airframe: fins + body + seeker dome merged to ONE draw call, and the
//    two-tone paint lives in the baked vertex colours so it stays one material ──
function makeMissileGeometry() {
  const parts = [], dark = [];
  let vo = 0;
  // mergeGeos concatenates in list order, so remembering each part's vertex range is
  // how the fins get their own paint later — the merged mesh has no groups
  const add = (g, isDark) => {
    if (!g.index) {                             // ExtrudeGeometry comes out non-indexed
      const n = g.attributes.position.count, a = new Array(n);
      for (let i = 0; i < n; i++) a[i] = i;
      g.setIndex(a);
    }
    const c = g.attributes.position.count;
    if (isDark) dark.push(vo, vo + c);
    vo += c; parts.push(g);
  };
  const body = new THREE.CylinderGeometry(0.155, 0.135, 1.95, 8, 1, false);
  body.rotateX(-Math.PI / 2);                   // cylinder +Y -> nose direction -Z
  body.translate(0, 0, 0.10);
  add(body, false);
  const nose = new THREE.ConeGeometry(0.155, 0.74, 8, 1);
  nose.rotateX(-Math.PI / 2);
  nose.translate(0, 0, -1.245);                 // base meets the tube at z = -0.875
  add(nose, false);
  const motor = new THREE.CylinderGeometry(0.115, 0.115, 0.16, 8, 1, false);
  motor.rotateX(-Math.PI / 2);
  motor.translate(0, 0, 1.13);                  // recessed nozzle shoulder
  add(motor, true);
  // swept trapezoids, not boxes: finGeom already places them out at their radius,
  // so each one only needs spinning about the roll axis
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    const fin = finGeom([[0.58, 0.14], [1.10, 0.14], [1.10, 0.58], [0.88, 0.58]], 0.05);
    fin.applyMatrix4(at(0, 0, 0, 0, 0, a));
    add(fin, true);
    const can = finGeom([[-0.74, 0.13], [-0.44, 0.13], [-0.44, 0.34], [-0.56, 0.34]], 0.045);
    can.applyMatrix4(at(0, 0, 0, 0, 0, a));
    add(can, true);
  }
  const g = bakeAO(mergeGeos(parts));
  const p = g.attributes.position, c = g.attributes.color;
  const tint = (i, r, gg, b) => c.setXYZ(i, c.getX(i) * r, c.getY(i) * gg, c.getZ(i) * b);
  // dark grey control surfaces + a near-black seeker dome: two-tone paint out of the
  // baked vertex colours, so the whole airframe is still ONE material and one draw
  for (let k = 0; k < dark.length; k += 2) for (let i = dark[k]; i < dark[k + 1]; i++) tint(i, 0.44, 0.46, 0.50);
  for (let i = 0; i < p.count; i++) if (p.getZ(i) < -1.30) tint(i, 0.30, 0.31, 0.34);
  return g;
}
const mslGeo = makeMissileGeometry();
const mslMat = new THREE.MeshStandardMaterial({
  color: 0xdedbd2, vertexColors: true, roughness: 0.55, metalness: 0.28, flatShading: true,
});

let _mslSide = 1;            // alternates the launch rail, left / right / left…

function makeMissile() {
  const mesh = new THREE.Mesh(mslGeo, mslMat);
  mesh.visible = false;
  mesh.frustumCulled = false;               // it is small, fast, and always near-ish
  scene.add(mesh);
  return {
    // ---- the projectile contract COLLISIONS reads (§ registerProjectiles) ----
    alive: false, pos: new THREE.Vector3(), prev: new THREE.Vector3(),
    radius: MSL_R, damage: MSL_DMG,
    // ---- internals ----
    mesh, t: 0, speed: 0, target: null, soft: false,
    tPrev: new THREE.Vector3(), tHas: false,
    // FX.smokeTrail reads its emitter config off the object itself
    trailAcc: 0, trailRate: 52, trailSize: 1.0, trailHot: 1,
  };
}

/** Fire at G.lock (soft locks guide at MSL_TURN_SOFT), else straight ahead. */
function fireMissile() {
  if (G.missileCooldown > 0) return null;
  if (G.mode === 'mp' && late.mpFireMissile) return late.mpFireMissile();
  let m = null;
  for (let i = 0; i < G.missiles.length; i++) if (!G.missiles[i].alive) { m = G.missiles[i]; break; }
  if (!m) {
    if (G.missiles.length >= MSL_MAX) return null;      // salvo cap, not a leak
    m = makeMissile(); G.missiles.push(m);
  }
  const p = G.player;
  G.missileCooldown = MSL_COOLDOWN;
  _mslSide = -_mslSide;
  // under the wing, on the model so the launch rail banks with the jet
  p.model.localToWorld(_v1.set(2.35 * _mslSide, -0.42, 0.55));
  m.alive = true; m.t = 0;
  m.pos.copy(_v1); m.prev.copy(_v1);
  m.mesh.position.copy(_v1);
  m.mesh.quaternion.copy(p.root.quaternion);            // root carries no roll: it flies level
  m.mesh.visible = true;
  m.speed = p.speed + 45;
  m.target = G.lock;        // soft lock included; MSL_TURN_SOFT is the penalty
  m.soft = !G.lockHard;     // seeker quality is fixed AT LAUNCH, not re-read in flight
  m.tHas = false; m.trailAcc = 0;
  p.forward(_v2);
  late.FX.muzzleFlash(_v1, _v2);
  late.FX.shake(0.06);                                        // the shove of the rail
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('missile');
  return m;
}

const _mslBoom = { water: false };    // reused: a detonation must not allocate either

/** Retire a missile and set off its warhead. `hit` may be null (fuse / water). */
function detonateMissile(m, hit, at3) {
  if (!m.alive) return;
  m.alive = false;
  m.mesh.visible = false;
  const pos = at3 || m.pos;
  _mslBoom.water = pos.y < 10;        // spray and steam instead of fire and soot
  late.FX.explosion(pos, hit ? 1.05 : 0.7, _mslBoom);
  late.FX.shake(hit ? 0.16 : 0.08);                           // §7: LIGHT shake
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at(_mslBoom.water ? 'splash' : 'explosion', pos, hit ? 1 : 0.8);
}

// One missile, one frame. Split out of the system so the dev seeder can fly a
// missile forward in time before frame 1 and get a real trail out of it.
function stepMissile(m, dt, t) {
  m.t += dt;
  if (m.t > MSL_LIFE) { detonateMissile(m, null, null); return; }
  m.speed = Math.min(MSL_VMAX, m.speed + MSL_ACC * dt);

  const tg = m.target;
  if (tg && (!tg.alive || G.targets.indexOf(tg) < 0)) m.target = null;   // it died: fly on
  if (m.target) {
    m.target.worldPos(_v1);
    // target velocity from its own displacement — no Targetable exposes one
    if (m.tHas && dt > 1e-5) _v2.copy(_v1).sub(m.tPrev).multiplyScalar(1 / dt);
    else _v2.set(0, 0, 0);
    m.tPrev.copy(_v1); m.tHas = true;
    const dist = _v1.distanceTo(m.pos);
    _v1.addScaledVector(_v2, Math.min(dist / Math.max(m.speed, 1), MSL_LEAD));
    // rotateTowards is the turn-rate limit: the whole reason it arcs
    m.mesh.quaternion.rotateTowards(faceQuat(m.pos, _v1), m.soft ? MSL_TURN_SOFT * dt : MSL_TURN * dt);
  }

  m.prev.copy(m.pos);
  _v3.set(0, 0, -1).applyQuaternion(m.mesh.quaternion);
  m.pos.addScaledVector(_v3, m.speed * dt);
  m.mesh.position.copy(m.pos);
  late.FX.smokeTrail(m);
  // water impact: the swell, not y=0, so a missile skimming a trough still splashes
  if (m.pos.y < seaHeight(m.pos.x, m.pos.z, t) + 0.8) {
    m.pos.y = seaHeight(m.pos.x, m.pos.z, t);
    detonateMissile(m, null, null);
  }
}

// First tick, not module scope: PROJECTILES and FX are consts in later sections, so
// touching either while this section is being evaluated would hit their TDZ.
// COLLISIONS runs at order 70, after this at 55, so frame 1 is already covered.
let _mslInit = false;
function initMissiles(t) {
  _mslInit = true;
  late.registerProjectiles('missile', G.missiles, {
    vsTargets: true, source: 'player',
    onImpact: (pr, hit, hitPos) => detonateMissile(pr, hit, hitPos),
  });
  if (DEV_FIRE || DEV_BOOM) devSeedFx(t);
}

registerSystem('missiles', 55, (dt, t) => {
  if (!_mslInit) initMissiles(t);
  if (G.missileCooldown > 0) G.missileCooldown = Math.max(0, G.missileCooldown - dt);
  // held = auto-fire on cooldown; safe on the catapult
  if (INPUT.keys.KeyF && G.state === 'playing') fireMissile();
  for (let i = 0; i < G.missiles.length; i++) {
    const m = G.missiles[i];
    if (m.alive) stepMissile(m, dt, t);
  }
});

// Screenshot-only: fly a few missiles forward in time (stepping the FX pools with
// them, so the smoke ages exactly as it would in play) and age one explosion in.
function devSeedFx(t) {
  const SUB = 0.02;
  if (DEV_FIRE) for (let s = 0; s < 3; s++) {
    G.missileCooldown = 0;
    const m = fireMissile();
    if (!m) break;
    // FX.step first: it sets the FX timebase, so the trail spaces itself for SUB
    const n = Math.round((0.62 - s * 0.28) / SUB);   // …0.62 / 0.34 / 0.06: the last
                                                     // one is still on the rail
    for (let k = 0; k < n; k++) { late.FX.step(SUB, SUB); stepMissile(m, SUB, t); }
  }
  if (DEV_BOOM) {
    const p = G.player;
    p.forward(_v1);
    _v2.copy(p.root.position).addScaledVector(_v1, 62); _v2.y += 4;
    late.FX.explosion(_v2, 1.3);
    for (let k = 0; k < 13; k++) late.FX.step(SUB, SUB);
  }
  G.missileCooldown = 0;
}

export {
  MSL_COOLDOWN,
  MSL_DMG,
  MSL_TURN,
  MSL_TURN_SOFT,
  _mslBoom,
  detonateMissile,
  fireMissile,
  mslGeo,
  stepMissile,
};
