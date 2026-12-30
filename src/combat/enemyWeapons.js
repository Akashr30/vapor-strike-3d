// VAPOR STRIKE — src/combat/enemyWeapons.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp01, lerp, rand, smoothstep } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { seaHeight } from '../world/ocean.js';
import { faceQuat, spawnEnemy } from '../enemies/enemies.js';
import { _mslBoom, mslGeo } from './missiles.js';
import { gunSparks, trTex } from './guns.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get EG_BIAS() { return EG_BIAS; },
  get EM_LIFE() { return EM_LIFE; },
  get fireEnemyRound() { return fireEnemyRound; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: ENEMY WEAPONS & THREATS  (order 60)
// Bandits shoot back and occasionally put a missile on you. Both threats are
// TELEGRAPHED and both are capped, because all of the fun is in the dodge:
//   guns    — EG_SPOOL seconds of a visible red muzzle glow before the burst
//             starts, then a short burst of deliberately slow rounds with
//             wave-scaled scatter. Only from inside EG_COS of the bandit's nose.
//   missile — EM_SPOOL seconds of a pulsing seeker glow on the launching jet plus
//             a warning tone, then ONE missile whose turn rate (EM_TURN) is half
//             the player's own missile and well under the jet's, so a hard turn
//             plus a flare always beats it. At most EM_AIR_* in the air at once,
//             with a global gap between launches on top of a per-jet cooldown.
// Anything still tracking the player goes into G.incoming, which drives the
// MISSILE warning and the red crosses on step 7's radar for free.
// Hit tests are NOT written here — both pools go to registerProjectiles() with
// { vsPlayer:true, vsTargets:false, source:'enemy' }.
// ══════════════════════════════════════════════════════════════
const EB_MAX    = 48;        // pooled enemy rounds, ONE draw call for the stream
const EB_SPEED  = 285;       // slower than the player's 350: a burst you see coming
const EB_LIFE   = 2.0;
const EB_DMG    = 3;         // a whole burst on target is ~18 hull, not a death
const EB_R      = 0.9;       // + PLAYER_R 4.2 = a fair 5.1-unit sweep
// A round aimed AT the camera is the step-6 foreshortening problem in reverse: its
// ribbon projects onto a few pixels no matter how long it is. So the pixel FLOOR on
// the width does the work instead — head-on fire reads as a bright dot swelling at
// you, and the rounds that miss (most of them) streak past off-axis at full length.
const EB_STREAK = 26;
const EB_W = 0.40, EB_W_PX = 4.2;
const EG_RANGE  = 440, EG_MIN = 90;   // no point-blank shots — they break off at 90 anyway
const EG_COS    = 0.94;      // ~20° off the bandit's nose before it will open up
const EG_SPOOL  = 0.55;      // the telegraph you get to react to
const EG_BURST  = 0.80;      // seconds of trigger, then a long cooldown
const EG_RPS    = 8;
const EG_COOL_0 = 4.6, EG_COOL_1 = 2.4;    // between bursts: wave 1 → late wave
// Scatter is a WORLD-SPACE offset on the aim POINT, in units — deliberately not an
// angle. MEASURED twice: an angular cone that is forgiving at 300 units is lethal at
// 100, because 0.022 rad is ±2 units against a 5.1-unit hitbox, and the AI closes to
// ~90 on every pass. Six bandits flying real passes drained a full hull in 60 s even
// with the concurrency governor on. A world offset holds the hit rate near 8% at ANY
// range, which is the only version that is both fair and readable.
const EG_MISS_0 = 16, EG_MISS_1 = 9;       // per round:  wave 1 → late wave
// …plus one aim bias per BURST on top. This is what makes a miss legible: the burst
// walks past you as a group instead of averaging onto you.
const EG_BIAS   = 8;
const EG_LEAD   = 0.55;      // seconds of lead the gunner pulls, at most
// How many bandits may be shooting AT ALL at any instant, wave 1-7 / 8+. This is the
// single most important fairness number in the section: at a 5% hit rate per round the
// individual gunner is already forgiving, but MEASURED with six of them firing freely
// the volume alone took 93 hull in a 60 s engagement. Capping concurrent shooters caps
// sustained incoming damage no matter how big the wave gets — and it reads better too,
// because you can tell who is shooting at you.
const EG_FIRING_MAX_0 = 2, EG_FIRING_MAX_1 = 3;
const EG_PORT_X = 2.4, EG_PORT_Y = 0.15, EG_PORT_Z = -1.9;
// Threat red, both ends — the player's stream is white-hot into orange, so the two
// are never confused in a merge. Vertex colours are LINEAR (the BAR_C_* rule).
const EB_HEAD = new THREE.Color('#ff9a72');
const EB_TAIL = new THREE.Color('#ff1400');

const EM_MAX      = 4;       // pooled airframes
const EM_VMAX     = 205;     // vs the player's 330 — this one can be out-flown
const EM_ACC      = 120;
// MEASURED: at 1.00 rad/s with 0.85 s of lead, a sustained full-bank turn still ate
// the missile every time — a head-on shot barely has to steer, so the lead was doing
// the work. 0.78 rad/s (a 260-unit turn radius against the jet's 63) plus half the
// lead makes it under-lead a manoeuvring target, which is the whole point of a dodge.
const EM_TURN     = 0.78;
const EM_LIFE     = 9.0;
const EM_R        = 1.6;
const EM_DMG      = 14;      // 7 hits to kill: a missile hurts, it does not decide the run
const EM_LEAD     = 0.55;
const EM_SPOOL    = 1.15;    // seeker glow + warning tone before it comes off the rail
const EM_COOL     = 8.0;     // per-jet, so one bandit cannot chain launches
// Global gap between launches. MEASURED at 4.5 s late-game: a missile crosses 300
// units in ~3 s, so nothing ever overlapped and the cap below never engaged. At 3.5
// the last waves can put two in the air, which is where the flare choice gets sharp.
const EM_GAP_0    = 11.0, EM_GAP_1 = 3.5;
// 320, not 170. At EM_VMAX + player cruise ≈ 295 u/s a 170-unit launch impacts in
// 0.58 s, and a flare cluster needs ~0.23 s just to clear FLARE_SAFE before pickDecoy()
// will take it — so the shot was mathematically undodgeable. 320 buys ~1.08 s.
const EM_RANGE_MIN = 320, EM_RANGE_MAX = 780;
// proximity fuse on a spoofed missile: comfortably wider than the ~10 units it
// covers on a worst-case 0.05 s frame, or a slow frame would let it fly through
const EM_FUSE     = 12;
// one canonical warning string — HUD.setWarning dedupes by exact text, so the
// ?hud=1 seed and this system latch the SAME line instead of stacking two
const WARN_MSL = 'MISSILE   MISSILE';

// dev: headless Chrome renders ~frame 1, so ?threat=1 ages a live enemy missile and a
// gun burst into that frame (pairs with ?spawn=N). Adding ?cm=1 photographs a SPOOF —
// the seeded decoys sit in front of the lens, so they take the seeded missile's seeker
// and it fuses out harmlessly, which is why the MISSILE warning is down in that shot.
// Screenshot only.
const DEV_THREAT = QS.get('threat') === '1';

// dedicated scratch: enemy AI (40), missiles (55), guns (57) and COLLISIONS (70) all
// hold _v1.._v6 / _gn* mid-frame, so this section never borrows theirs
const _ewA = new THREE.Vector3(), _ewB = new THREE.Vector3(), _ewC = new THREE.Vector3();
const _ewD = new THREE.Vector3(), _ewE = new THREE.Vector3(), _ewF = new THREE.Vector3();
let _ewInit = false, _emGap = 4.0, _ebSide = 1, _emWarnT = 0;
let _egFiring = 0, _egCap = EG_FIRING_MAX_0;   // recounted once per tick by the system

// ── enemy tracer ribbon: the step-6 recipe again, on its OWN buffers. The player's
//    `tracers` mesh is one pool with one drawRange, so writing into it from here
//    would fight the cannon for slots. The alpha mask (trTex) is shared. ──
const ebPos = new Float32Array(EB_MAX * 4 * 3);
const ebCol = new Float32Array(EB_MAX * 4 * 3);
const ebGeo = new THREE.BufferGeometry();
{
  const idx = new Uint16Array(EB_MAX * 6), uv = new Float32Array(EB_MAX * 4 * 2);
  for (let k = 0; k < EB_MAX; k++) {
    const v = k * 4, o = k * 6, u = k * 8;
    idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2;
    idx[o + 3] = v; idx[o + 4] = v + 2; idx[o + 5] = v + 3;
    uv[u] = 0; uv[u + 1] = 0; uv[u + 2] = 0; uv[u + 3] = 1;      // tail−, tail+, …
    uv[u + 4] = 1; uv[u + 5] = 1; uv[u + 6] = 1; uv[u + 7] = 0;  // … head+, head−
  }
  ebGeo.setAttribute('position', new THREE.BufferAttribute(ebPos, 3));
  ebGeo.setAttribute('color', new THREE.BufferAttribute(ebCol, 3));
  ebGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  ebGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  ebGeo.setDrawRange(0, 0);
  ebGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
}
const enemyTracers = new THREE.Mesh(ebGeo, new THREE.MeshBasicMaterial({
  map: trTex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending,
  depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false,
  forceSinglePass: true,          // see vapTrail: DoubleSide+transparent draws twice
}));
enemyTracers.frustumCulled = false;
enemyTracers.renderOrder = 4;      // with the player's stream and the fireballs
enemyTracers.visible = false;
scene.add(enemyTracers);

/** One enemy round out of `e`'s alternating ports, aimed at the player with lead. */
function fireEnemyRound(e, t) {
  let b = null;
  for (let i = 0; i < G.enemyBullets.length; i++) if (!G.enemyBullets[i].alive) { b = G.enemyBullets[i]; break; }
  if (!b) {
    if (G.enemyBullets.length >= EB_MAX) return null;
    b = {
      // ---- the projectile contract COLLISIONS reads ----
      alive: false, pos: new THREE.Vector3(), prev: new THREE.Vector3(),
      radius: EB_R, damage: EB_DMG,
      // ---- internals ----
      dir: new THREE.Vector3(), speed: 0, t: 0, travel: 0,
    };
    G.enemyBullets.push(b);
  }
  const p = G.player, wv = Math.max(1, G.wave);
  _ebSide = -_ebSide;
  // built from the root quaternion, NOT model.localToWorld: enemyStep moved the jet
  // at order 40 and nothing has updated its matrixWorld since, so localToWorld would
  // fire from where the bandit was one frame ago
  _ewA.set(EG_PORT_X * _ebSide, EG_PORT_Y, EG_PORT_Z)
    .applyQuaternion(e.root.quaternion).add(e.root.position);
  b.speed = EB_SPEED;
  // Lead the player, then miss by a world-space offset. Accuracy is the only thing
  // that escalates with the wave, so late waves bite without the rounds becoming
  // un-dodgeable. `|| 0` on the bias: the ?threat=1 seeder fires rounds directly,
  // without ever going through a burst start.
  _ewB.copy(p.root.position).addScaledVector(p.vel,
    Math.min(_ewA.distanceTo(p.root.position) / b.speed, EG_LEAD));
  const miss = lerp(EG_MISS_0, EG_MISS_1, clamp01((wv - 1) / 9));
  _ewB.x += (e.biasX || 0) + rand(-miss, miss);
  _ewB.y += (e.biasY || 0) + rand(-miss, miss);
  _ewB.z += (e.biasZ || 0) + rand(-miss, miss);
  _ewB.sub(_ewA);
  if (_ewB.lengthSq() < 1) return null;
  _ewB.normalize();

  b.alive = true; b.t = 0; b.travel = 0;
  b.pos.copy(_ewA); b.prev.copy(_ewA);
  b.dir.copy(_ewB);
  // one hot spit per round: the flash is what makes a distant bandit read as firing
  late.emit(late.fxFire, _ewA.x, _ewA.y, _ewA.z, _ewB.x * 30, _ewB.y * 30, _ewB.z * 30,
    0.06, 1.3, 2.3, 1, 0.72, 0.44, 0.95, 1, 0.30, 0.10, 0, 5, 0);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at('egun', _ewA);
  return b;
}

function stepEBullet(b, dt, t) {
  b.t += dt;
  if (b.t > EB_LIFE) { b.alive = false; return; }
  b.prev.copy(b.pos);
  const adv = b.speed * dt;
  b.pos.addScaledVector(b.dir, adv);
  b.travel += adv;
  const sh = seaHeight(b.pos.x, b.pos.z, t);
  if (b.pos.y < sh) { gunSparks(b.pos.x, sh, b.pos.z, true); b.alive = false; }
}

// same camera-facing ribbon as the cannon, with the same pixel floor on the width
function ebDraw() {
  let n = 0;
  const cp = camera.position;
  const wppK = 2 * Math.tan(camera.fov * 0.5 * Math.PI / 180) / innerHeight;
  for (let i = 0; i < G.enemyBullets.length && n < EB_MAX; i++) {
    const b = G.enemyBullets[i];
    if (!b.alive) continue;
    const len = Math.min(EB_STREAK, b.travel);
    if (len < 0.25) continue;
    const hl = len * 0.5;
    _ewE.set(cp.x - (b.pos.x - b.dir.x * hl), cp.y - (b.pos.y - b.dir.y * hl),
             cp.z - (b.pos.z - b.dir.z * hl));
    const dist = _ewE.length() || 1;
    _ewF.crossVectors(b.dir, _ewE);
    const sl = _ewF.length();
    if (sl < 1e-5) continue;                     // dead-on the lens: no ribbon to build
    _ewF.multiplyScalar(Math.max(EB_W, EB_W_PX * wppK * dist) / sl);
    const f = 1 - smoothstep(EB_LIFE * 0.75, EB_LIFE, b.t);
    const o = n++ * 12;
    const hx = b.pos.x, hy = b.pos.y, hz = b.pos.z;
    const tx = hx - b.dir.x * len, ty = hy - b.dir.y * len, tz = hz - b.dir.z * len;
    const sx = _ewF.x, sy = _ewF.y, sz = _ewF.z;
    ebPos[o] = tx - sx; ebPos[o + 1] = ty - sy; ebPos[o + 2] = tz - sz;
    ebPos[o + 3] = tx + sx; ebPos[o + 4] = ty + sy; ebPos[o + 5] = tz + sz;
    ebPos[o + 6] = hx + sx; ebPos[o + 7] = hy + sy; ebPos[o + 8] = hz + sz;
    ebPos[o + 9] = hx - sx; ebPos[o + 10] = hy - sy; ebPos[o + 11] = hz - sz;
    for (let q = 0; q < 2; q++) {
      const c = o + q * 3;
      ebCol[c] = EB_TAIL.r * f; ebCol[c + 1] = EB_TAIL.g * f; ebCol[c + 2] = EB_TAIL.b * f;
    }
    for (let q = 2; q < 4; q++) {
      const c = o + q * 3;
      ebCol[c] = EB_HEAD.r * f; ebCol[c + 1] = EB_HEAD.g * f; ebCol[c + 2] = EB_HEAD.b * f;
    }
  }
  ebGeo.setDrawRange(0, n * 6);
  enemyTracers.visible = n > 0;
  if (n) { ebGeo.attributes.position.needsUpdate = true; ebGeo.attributes.color.needsUpdate = true; }
}

function ebClear() {
  if (!enemyTracers.visible) return;             // idle menu frames do no work
  for (let i = 0; i < G.enemyBullets.length; i++) G.enemyBullets[i].alive = false;
  ebGeo.setDrawRange(0, 0);
  enemyTracers.visible = false;
}

// ── enemy missiles: the same airframe, painted hostile. mslGeo already carries the
//    two-tone paint in its vertex colours, so one extra material covers the pool. ──
const emslMat = new THREE.MeshStandardMaterial({
  color: 0x8b8880, vertexColors: true, roughness: 0.62, metalness: 0.3, flatShading: true,
});

function makeEMissile() {
  const mesh = new THREE.Mesh(mslGeo, emslMat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return {
    // ---- the projectile contract COLLISIONS reads ----
    alive: false, pos: new THREE.Vector3(), prev: new THREE.Vector3(),
    radius: EM_R, damage: EM_DMG,
    // ---- internals ----
    // `zombie` is how a spoofed missile becomes PROVABLY harmless: COLLISIONS skips
    // anything with alive === false, so flipping alive→false + zombie→true takes it
    // out of every hit test while this section keeps flying and drawing it. Geometry
    // alone could not guarantee it: a decoy trails BEHIND the jet, so a seeker that
    // turns to chase one is by definition turning back through the player, and
    // measured runs had spoofed missiles still landing for full damage.
    mesh, t: 0, speed: 0, target: null, decoy: null, zombie: false,
    // FX.smokeTrail reads its emitter config off the object itself
    trailAcc: 0, trailRate: 44, trailSize: 1.05, trailHot: 1,
  };
}

/** Put one missile in the air from `e`, tracking the player. Null if capped. */
function launchEMissile(e) {
  let m = null;
  // a zombie is still flying: it is NOT a free pool slot
  for (let i = 0; i < G.enemyMissiles.length; i++) {
    const c = G.enemyMissiles[i];
    if (!c.alive && !c.zombie) { m = c; break; }
  }
  if (!m) {
    if (G.enemyMissiles.length >= EM_MAX) return null;
    m = makeEMissile(); G.enemyMissiles.push(m);
  }
  const p = G.player;
  // off the belly, so it visibly drops away from the airframe before the motor lights
  _ewA.set(rand(-1.6, 1.6), -0.9, 0.4).applyQuaternion(e.root.quaternion).add(e.root.position);
  m.alive = true; m.zombie = false; m.t = 0;
  m.pos.copy(_ewA); m.prev.copy(_ewA);
  m.mesh.position.copy(_ewA);
  m.mesh.quaternion.copy(faceQuat(_ewA, p.root.position));
  m.mesh.visible = true;
  m.speed = e.speed + 30;
  m.target = p;                  // "the player" — not a Targetable, so it stays simple
  m.decoy = null; m.trailAcc = 0;
  _ewB.set(0, 0, -1).applyQuaternion(m.mesh.quaternion);
  late.FX.muzzleFlash(_ewA, _ewB);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at('missile', _ewA);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('warning');
  return m;
}

function detonateEMissile(m, at3) {
  if (!m.alive && !m.zombie) return;
  m.alive = false; m.zombie = false;
  m.mesh.visible = false;
  const pos = at3 || m.pos;
  _mslBoom.water = pos.y < 10;
  late.FX.explosion(pos, 1.0, _mslBoom);
  // the shake scales with how close it went off: a spoofed missile 300 units away
  // must not punch the lens the way one on your wing does
  const d = pos.distanceTo(G.player.root.position);
  late.FX.shake(clamp01(1 - d / 130) * 0.30);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at(_mslBoom.water ? 'splash' : 'explosion', pos);
}

/** Nearest live decoy within FLARE_R, ahead of the seeker, and clear of the jet. */
function pickDecoy(m) {
  let best = null, bd = late.FLARE_R * late.FLARE_R;
  const safe = late.FLARE_SAFE * late.FLARE_SAFE, pp = G.player.root.position;
  _ewD.set(0, 0, -1).applyQuaternion(m.mesh.quaternion);
  for (let i = 0; i < G.decoys.length; i++) {
    const f = G.decoys[i];
    if (!f.alive) continue;
    if (f.pos.distanceToSquared(pp) < safe) continue;   // still in the wake: not a decoy yet
    _ewC.copy(f.pos).sub(m.pos);
    const d2 = _ewC.lengthSq();
    if (d2 > bd) continue;
    if (_ewC.dot(_ewD) < 0) continue;            // behind the seeker: it never saw it
    best = f; bd = d2;
  }
  return best;
}

function stepEMissile(m, dt, t) {
  m.t += dt;
  if (m.t > EM_LIFE) { detonateEMissile(m, null); return; }
  m.speed = Math.min(EM_VMAX, m.speed + EM_ACC * dt);

  // ── the flare check comes FIRST: a decoy that pops between the missile and the
  //    jet has to win the seeker on the very frame it lit, or dropping late never
  //    works and the countermeasure feels broken ──
  if (m.target) {
    const f = pickDecoy(m);
    if (f) {
      m.target = null; m.decoy = f;              // spoofed for good: that is the reward
      // out of every hit test from this instant — see makeEMissile. This is the line
      // that makes "detonates harmlessly" a guarantee instead of a hope.
      m.alive = false; m.zombie = true;
      // shorten the fuse: it now has 1.6 s to chase the flare and then goes off
      // wherever it is, so the spoof READS as a kill instead of a missile wandering
      // off into the haze for another seven seconds
      m.t = Math.max(m.t, EM_LIFE - 1.6);
      if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('lock');
    }
  }
  const tgt = m.target ? m.target.root.position : (m.decoy && m.decoy.alive ? m.decoy.pos : null);
  if (tgt) {
    _ewA.copy(tgt);
    if (m.target) {
      // lead the jet, capped, so the missile arcs onto a moving target instead of
      // trailing it — and the arc is exactly what makes it dodgeable
      const dist = _ewA.distanceTo(m.pos);
      _ewA.addScaledVector(G.player.vel, Math.min(dist / Math.max(m.speed, 1), EM_LEAD));
    }
    m.mesh.quaternion.rotateTowards(faceQuat(m.pos, _ewA), EM_TURN * dt);
  }

  m.prev.copy(m.pos);
  _ewB.set(0, 0, -1).applyQuaternion(m.mesh.quaternion);
  m.pos.addScaledVector(_ewB, m.speed * dt);
  m.mesh.position.copy(m.pos);
  late.FX.smokeTrail(m);
  // proximity fuse on the decoy: the whole point is that it goes off HARMLESSLY,
  // out there, and the player sees the fireball that was meant for them
  if (m.decoy && m.decoy.alive && m.pos.distanceToSquared(m.decoy.pos) < EM_FUSE * EM_FUSE) {
    detonateEMissile(m, null); return;
  }
  if (m.pos.y < seaHeight(m.pos.x, m.pos.z, t) + 0.8) {
    m.pos.y = seaHeight(m.pos.x, m.pos.z, t);
    detonateEMissile(m, null);
  }
}

/** Per-jet fire control. Lazily armed, and re-armed whenever the airframe respawns. */
function enemyFireStep(e, dt, t) {
  const p = G.player, wv = Math.max(1, G.wave);
  if (e.wpnId !== e.id) {                        // pooled airframe: fresh id = fresh gun
    e.wpnId = e.id;
    e.gunT = rand(1.2, 3.0); e.spool = 0; e.burstT = 0;
    e.mslT = rand(4.0, 9.0); e.mslSpool = 0;
  }
  _ewA.copy(p.root.position).sub(e.root.position);
  const dist = _ewA.length();
  if (dist < 1e-3) return;
  _ewA.multiplyScalar(1 / dist);
  _ewB.set(0, 0, -1).applyQuaternion(e.root.quaternion);
  const aim = _ewA.dot(_ewB);                    // 1 = player dead on the bandit's nose

  // ── guns: cooldown → spool (telegraph) → burst ──
  if (e.burstT > 0) {
    e.burstT -= dt;
    e.gunAcc = (e.gunAcc || 0) + dt * EG_RPS;
    let k = 0;
    while (e.gunAcc >= 1 && k++ < 3) { e.gunAcc -= 1; fireEnemyRound(e, t); }
    if (e.burstT <= 0) { e.gunT = lerp(EG_COOL_0, EG_COOL_1, clamp01((wv - 1) / 9)) * rand(0.8, 1.25); }
  } else if (e.spool > 0) {
    e.spool -= dt;
    // the telegraph itself: a red glow pulsing at the gun ports, bright enough to
    // read at 400 units, for over half a second before the first round leaves
    if (Math.random() < 0.55) {
      _ewC.set(EG_PORT_X * (Math.random() < 0.5 ? -1 : 1), EG_PORT_Y, EG_PORT_Z)
        .applyQuaternion(e.root.quaternion).add(e.root.position);
      late.emit(late.fxFire, _ewC.x, _ewC.y, _ewC.z, 0, 0, 0, 0.14,
        rand(0.7, 1.5), 0.2, 1, 0.34, 0.18, 0.85, 1, 0.12, 0.05, 0, 0, 0);
    }
    if (e.spool <= 0) {
      e.burstT = EG_BURST; e.gunAcc = 1;                       // primed: fires at once
      e.biasX = rand(-EG_BIAS, EG_BIAS);                       // this burst's aim error
      e.biasY = rand(-EG_BIAS, EG_BIAS);
      e.biasZ = rand(-EG_BIAS, EG_BIAS);
    }
  } else {
    e.gunT -= dt;
    if (e.gunT <= 0 && dist < EG_RANGE && dist > EG_MIN && aim > EG_COS) {
      // the governor: too many guns already up, so wait your turn
      if (_egFiring < _egCap) { e.spool = EG_SPOOL; _egFiring++; }
      else e.gunT = 0.5;
    }
  }

  // ── missiles: a per-jet cooldown, a global gap, and a hard cap on the air ──
  if (e.mslSpool > 0) {
    e.mslSpool -= dt;
    // seeker glow under the belly — the "something is about to happen" tell
    const q = 0.5 + 0.5 * Math.sin(t * 26);
    _ewC.set(0, -0.9, 0.4).applyQuaternion(e.root.quaternion).add(e.root.position);
    late.emit(late.fxFire, _ewC.x, _ewC.y, _ewC.z, 0, 0, 0, 0.12,
      1.0 + 1.4 * q, 0.3, 1, 0.86, 0.30, 0.55 + 0.40 * q, 1, 0.40, 0.10, 0, 0, 0);
    if (e.mslSpool <= 0) {
      if (launchEMissile(e)) { e.mslT = EM_COOL; _emGap = lerp(EM_GAP_0, EM_GAP_1, clamp01((wv - 1) / 9)); }
      else e.mslT = 2.0;                         // capped out: try again shortly
    }
  } else {
    e.mslT -= dt;
    if (e.mslT <= 0 && _emGap <= 0 && dist > EM_RANGE_MIN && dist < EM_RANGE_MAX && aim > 0.80) {
      const cap = G.wave >= 8 ? 3 : G.wave >= 4 ? 2 : 1;
      let air = 0;
      for (let i = 0; i < G.enemyMissiles.length; i++) if (G.enemyMissiles[i].alive) air++;
      if (air < cap) { e.mslSpool = EM_SPOOL; _emGap = EM_SPOOL + 0.5; }
      else e.mslT = 1.5;
    }
  }
}

// First tick, not module scope: PROJECTILES and FX are consts declared in LATER
// sections, so touching either here while this section evaluates would hit their TDZ
// (`typeof` does not save you — it throws on a const in TDZ too).
function initEnemyWeapons(t) {
  _ewInit = true;
  late.registerProjectiles('ebullet', G.enemyBullets, {
    vsTargets: false, vsPlayer: true, source: 'enemy',
    onImpact: (pr, hit, hitPos) => {
      pr.alive = false;
      gunSparks(hitPos.x, hitPos.y, hitPos.z, false);     // shared scratch: use it now
    },
  });
  late.registerProjectiles('emissile', G.enemyMissiles, {
    vsTargets: false, vsPlayer: true, source: 'enemy',
    onImpact: (pr, hit, hitPos) => detonateEMissile(pr, hitPos),
  });
  if (DEV_THREAT) devSeedThreats(t);
}

registerSystem('enemyweapons', 60, (dt, t) => {
  if (!_ewInit) initEnemyWeapons(t);
  if (G.state !== 'playing' && G.state !== 'launch') {
    // a PAUSE freezes the stream exactly where it is, like every other system here;
    // menu / death wipe it and lower the warning
    if (G.state !== 'paused') {
      ebClear();
      for (let i = 0; i < G.enemyMissiles.length; i++) {
        const m = G.enemyMissiles[i];
        if (m.alive || m.zombie) { m.alive = false; m.zombie = false; m.mesh.visible = false; }
      }
      G.incoming.length = 0;
      if (typeof late.HUD !== 'undefined' && late.HUD.setWarning) late.HUD.setWarning(WARN_MSL, false);
    }
    return;
  }
  if (_emGap > 0) _emGap -= dt;
  // recount the guns that are already up, then let enemyFireStep grant new ones
  _egCap = G.wave >= 8 ? EG_FIRING_MAX_1 : EG_FIRING_MAX_0;
  _egFiring = 0;
  for (let i = 0; i < G.enemies.length; i++) {
    const e = G.enemies[i];
    if (e.alive && (e.spool > 0 || e.burstT > 0)) _egFiring++;
  }
  for (let i = 0; i < G.enemies.length; i++) {
    const e = G.enemies[i];
    if (e.alive) enemyFireStep(e, dt, t);
  }
  for (let i = 0; i < G.enemyBullets.length; i++) {
    const b = G.enemyBullets[i];
    if (b.alive) stepEBullet(b, dt, t);
  }
  // G.incoming is rebuilt, never reassigned: only missiles STILL tracking the jet
  // count as a threat, so spoofing one silences the warning immediately
  G.incoming.length = 0;
  for (let i = 0; i < G.enemyMissiles.length; i++) {
    const m = G.enemyMissiles[i];
    if (!m.alive && !m.zombie) continue;         // zombies still fly, they just cannot hurt you
    stepEMissile(m, dt, t);
    if (m.alive && m.target) G.incoming.push(m);
  }
  // Surface the SPOOL, not just the launch. EM_SPOOL is 1.15 s of telegraph whose only
  // cue was a seeker glow on a bandit 320–780 units away and often off-screen, so the
  // warning it was built for never reached the player. Paired onto WARN_MSL rather than
  // adding a third line (HUD_WARN_MAX is 2).
  let spooling = 0;
  for (let i = 0; i < G.enemies.length; i++) {
    const e = G.enemies[i];
    if (e.alive && e.mslSpool > 0) spooling++;
  }
  const threat = G.incoming.length > 0 || spooling > 0;
  if (typeof late.HUD !== 'undefined' && late.HUD.setWarning) late.HUD.setWarning(WARN_MSL, threat);
  if (threat) {
    _emWarnT -= dt;
    if (_emWarnT <= 0) { _emWarnT = 0.4; if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('warning'); }
  } else _emWarnT = 0;
  ebDraw();
}, { always: true });

/** §9 hook — resetRun() calls this so the fire-control gap is not inherited by a
 *  fresh sortie at whatever value wave 13 had wound it down to. */
function ewResetRun() { _emGap = EM_GAP_0; _emWarnT = 0; }

// Screenshot-only: age a live missile and a gun burst into frame 1, the same way the
// missile/gun seeders do — step the FX pools alongside so the trails match play.
function devSeedThreats(t) {
  const SUB = 0.02, p = G.player;
  // The shooter is parked FAR (330 units) on purpose: fired from the ?spawn=N
  // formation at 88 units, 0.5 s of simulated flight put every round and the
  // missile behind the camera and the first screenshot looked empty.
  p.forward(_ewA);
  _ewB.set(-_ewA.z, 0, _ewA.x).normalize();
  let e = spawnEnemy();
  if (!e) for (let i = 0; i < G.enemies.length; i++) if (G.enemies[i].alive) { e = G.enemies[i]; break; }
  if (!e) return;
  e.root.position.copy(p.root.position).addScaledVector(_ewA, 330).addScaledVector(_ewB, 26);
  e.root.position.y = p.root.position.y + 30;
  e.root.quaternion.copy(faceQuat(e.root.position, p.root.position));
  // fly the missile in until it is CLOSE (a fixed number of steps left it 200 units
  // out, where a 2.7-unit airframe and a thin trail are a few grey pixels)
  const m = launchEMissile(e);
  if (m) for (let k = 0; k < 260; k++) {
    late.FX.step(SUB, SUB); stepEMissile(m, SUB, t);
    if (!m.alive || m.pos.distanceToSquared(p.root.position) < 55 * 55) break;
  }
  for (let s = 0; s < 30; s++) {
    if (s % 3 === 0) fireEnemyRound(e, t);
    late.FX.step(SUB, SUB);
    for (let i = 0; i < G.enemyBullets.length; i++) if (G.enemyBullets[i].alive) stepEBullet(G.enemyBullets[i], SUB, t);
  }
  G.incoming.length = 0;
  if (m && m.alive && m.target) G.incoming.push(m);
  if (typeof late.HUD !== 'undefined' && late.HUD.setWarning) late.HUD.setWarning(WARN_MSL, G.incoming.length > 0);
  ebDraw();
}

export {
  EB_DMG,
  EB_MAX,
  EG_BURST,
  EG_SPOOL,
  EM_DMG,
  EM_LIFE,
  EM_SPOOL,
  EM_TURN,
  WARN_MSL,
  _ewA,
  _ewB,
  detonateEMissile,
  ebClear,
  ebDraw,
  enemyFireStep,
  enemyTracers,
  ewResetRun,
  fireEnemyRound,
  launchEMissile,
  pickDecoy,
  stepEBullet,
  stepEMissile,
};
