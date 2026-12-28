// VAPOR STRIKE — src/combat/guns.js

import * as THREE from 'three';
import { late } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp, clamp01, lerp, rand, smoothstep } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { seaHeight } from '../world/ocean.js';
import { INPUT } from '../player/input.js';
import { boresightNDC } from '../cockpit/pass.js';
import { mkLockTex, screenScore } from './lockon.js';

// ══════════════════════════════════════════════════════════════
// SECTION: PLAYER WEAPONS — cannon & tracers  (order 57)
// Hold X or LEFT MOUSE. Two forward wing-root ports fire alternately down the flight
// path at ~12 rounds/s, and the rate SPINS UP over the first half second so a burst
// has an attack. Rounds are the highest-frequency object in the game, so
// nothing in here allocates and the whole stream costs ONE draw call: a single
// indexed mesh of camera-facing ribbons, rewritten in place from the live rounds.
//
// Aim assist is deliberately TWO CAPPED NUDGES rather than homing. The muzzle may
// be pulled at most GUN_LAUNCH_BEND toward a lead point on whatever Targetable (§5)
// is nearest screen centre, and a round already in flight may curve at most
// GUN_BEND_MAX more, at a limited rate, and only while the target is still ahead of
// it. ~12° of total authority makes a spray land without a tracer ever visibly
// chasing anyone — and because it works off the Targetable interface, boss
// hardpoints get the same assist for free.
// Hit tests are NOT written here — the pool goes to registerProjectiles().
// ══════════════════════════════════════════════════════════════
const GUN_MAX     = 64;      // pooled rounds; ~20 are ever alive at the sustained rate
const GUN_RPS_0   = 9;       // rounds/sec the instant the trigger goes down…
const GUN_RPS_1   = 13;      // …and once the barrels are up to speed (§7 "~12/sec")
const GUN_WARM    = 0.5;     // seconds of held fire to reach the full rate
const GUN_SPEED   = 350;     // muzzle velocity, ADDED to the jet's own speed
const GUN_LIFE    = 1.5;     // ~660 units of reach
const GUN_DMG     = 7;       // 5 hits kills a wave-1 bandit, 13 a late-wave one
const GUN_R       = 2.0;     // sweep radius on top of the target's own — §7 generous
const GUN_SPREAD  = 0.0085;  // radians of cone: a stream, not a laser
// A round flies almost straight down the chase cam's optical axis, so its ribbon
// projects onto the vanishing point and foreshortens brutally: at 14 units long it
// measured 13 px on screen. 30 units is just under the ~34-unit gap the fire rate
// leaves between rounds, so the stream reads as a near-continuous streak instead of
// scattered specks — and the ports below buy the horizontal separation to sell it.
const GUN_STREAK  = 30;      // world length of the drawn tracer
const GUN_W       = 0.45;    // world half-width…
const GUN_W_PX    = 2.9;     // …with a pixel floor so distant rounds stay bright dots
const GUN_CONE    = 0.30;    // NDC bound for "near the BORESIGHT" (not screen centre)
const GUN_ASSIST_R = 760;    // assist range — beyond it you are on your own
const GUN_LAUNCH_BEND = 0.055;  // rad the muzzle may be nudged at launch (~3°)
const GUN_BEND_MAX = 0.16;   // rad of extra curve a round may earn in flight (~9°)
const GUN_BEND_RATE = 0.55;  // rad/s — slow enough that the curve reads as drift
const GUN_LEAD    = 0.9;     // seconds of lead the assist will pull, at most
// The ports sit on the LERX shoulder ahead of the wing — PLAN_HALF passes through
// (2.60, -1.85), so they are exactly on the airframe edge, which is also where a
// Felon's cannon actually lives. Not cosmetic: fired from the centreline the stream
// projects straight onto the optical axis and collapses to a smudge, while ±2.60
// gives the two alternating streams a ~184 px opening that closes onto whatever you
// are aiming at. Y is just above the wing plate so the ribbon clears the silhouette
// instead of being depth-tested away behind the jet's own wing.
const GUN_PORT_X = 2.60, GUN_PORT_Y = 0.18, GUN_PORT_Z = -1.85;

// dev: headless Chrome renders ~frame 1 and then a few more with fat deltas, so
// ?guns=1 both seeds a burst before that frame AND holds the trigger down — seeding
// alone let the stream fly out of the near field before the shutter. Screenshot only;
// pairs with ?spawn=N to show rounds landing on a bandit.
const DEV_GUN = QS.get('guns') === '1';

// Vertex colours are LINEAR (the BAR_C_* rule), so these are built from sRGB
// swatches and THREE.Color does the conversion; toneMapped:false keeps the hot
// head from washing out under ACES. Head and tail differ per quad, which is free.
const TR_HEAD = new THREE.Color('#fff4cd');
const TR_TAIL = new THREE.Color('#ff8a1a');

// The streak art: alpha only, u along the length (0 tail → 1 head), v across the
// width. A hot thin core inside a soft body, tapering to a point at the head, is
// what makes a flat quad read as a round in flight instead of a stick.
const trTex = mkLockTex(64, 16, (x, w, h) => {
  const img = x.createImageData(w, h), d = img.data;
  for (let yy = 0; yy < h; yy++) {
    const v = ((yy + 0.5) / h) * 2 - 1;
    for (let xx = 0; xx < w; xx++) {
      const u = (xx + 0.5) / w;
      const nip = 1 + 7 * smoothstep(0.86, 1, u);          // rounds off the nose
      const a = clamp01((Math.exp(-v * v * 3.4 * nip) * 0.52
                       + Math.exp(-v * v * 30 * nip) * 0.85)
                       * (0.18 + 0.82 * Math.pow(u, 1.5)));  // …fading into the tail
      const o = (yy * w + xx) * 4;
      d[o] = d[o + 1] = d[o + 2] = 255;
      d[o + 3] = Math.round(a * 255);
    }
  }
  x.putImageData(img, 0, 0);
});

const trPos = new Float32Array(GUN_MAX * 4 * 3);
const trCol = new Float32Array(GUN_MAX * 4 * 3);
const trGeo = new THREE.BufferGeometry();
{
  const idx = new Uint16Array(GUN_MAX * 6), uv = new Float32Array(GUN_MAX * 4 * 2);
  for (let k = 0; k < GUN_MAX; k++) {
    const v = k * 4, o = k * 6, u = k * 8;
    idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2;
    idx[o + 3] = v; idx[o + 4] = v + 2; idx[o + 5] = v + 3;
    // corner order is tail−side, tail+side, head+side, head−side
    uv[u] = 0; uv[u + 1] = 0; uv[u + 2] = 0; uv[u + 3] = 1;
    uv[u + 4] = 1; uv[u + 5] = 1; uv[u + 6] = 1; uv[u + 7] = 0;
  }
  trGeo.setAttribute('position', new THREE.BufferAttribute(trPos, 3));
  trGeo.setAttribute('color', new THREE.BufferAttribute(trCol, 3));
  trGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  trGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  trGeo.setDrawRange(0, 0);                    // compacted: only live slots draw
  trGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
}
const tracers = new THREE.Mesh(trGeo, new THREE.MeshBasicMaterial({
  map: trTex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending,
  depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false,
  forceSinglePass: true,          // see vapTrail: DoubleSide+transparent draws twice
}));
tracers.frustumCulled = false;
tracers.renderOrder = 4;      // with the fireball: over the smoke (2) and bars (3)
tracers.visible = false;
scene.add(tracers);

// dedicated scratch — the missiles and COLLISIONS both hold _v1.._v6 mid-frame
const _gnA = new THREE.Vector3(), _gnB = new THREE.Vector3(), _gnC = new THREE.Vector3();
const _gnD = new THREE.Vector3(), _gnE = new THREE.Vector3(), _gnF = new THREE.Vector3();
const _gnTP = new THREE.Vector3(), _gnTPrev = new THREE.Vector3(), _gnTV = new THREE.Vector3();
let _gunSide = 1, _gunSpin = 0, _gunAcc = 1, _gunShot = 0;
let _gunTgt = null, _gunTgtHas = false, _gunMouse = false;

// LEFT MOUSE is a second trigger. Step 2 steers off mousemove only, so the one real
// hazard is the press that dismisses a screen bleeding into a burst — arming on
// mousedown ONLY while the game is already live rules that out without swallowing
// any genuine trigger pull. The sound button is the one exception: it is the only
// clickable chrome that survives into live flight, and toggling audio should not
// spend a round. Matched by id so this stays independent of the AUDIO section.
addEventListener('mousedown', (e) => {
  if (e.target && e.target.id === 'hMute') return;
  if (e.button === 0 && (G.state === 'playing' || G.state === 'launch')) _gunMouse = true;
});
addEventListener('mouseup', (e) => { if (e.button === 0) _gunMouse = false; });
addEventListener('blur', () => { _gunMouse = false; });
document.addEventListener('mouseleave', () => { _gunMouse = false; });  // no mouseup off-window

/**
 * Rotate `dir` toward `want` by AT MOST maxRad; returns roughly how much was applied
 * (the caller only needs it to bookkeep the cap). nlerp rather than slerp: at these
 * angles the direction error is a rounding error and it costs one sqrt, not two trig.
 */
function bendToward(dir, want, maxRad) {
  if (maxRad <= 0) return 0;
  const ang = Math.acos(clamp(dir.dot(want), -1, 1));
  if (ang < 1e-4) return 0;
  const f = Math.min(maxRad / ang, 1);
  dir.lerp(want, f).normalize();
  return f * ang;
}

/**
 * Pick the assist target — the alive Targetable nearest SCREEN CENTRE, using the
 * same screenScore() the lock-on owns — and keep a one-frame velocity estimate for
 * it, because no Targetable exposes a velocity of its own.
 */
function gunAssist(dt) {
  camera.updateMatrixWorld();        // may run before the first render (dev seeding)
  const bore = boresightNDC();       // the cone is centred on the GUN LINE, not the lens
  let best = null, bs = 1e9;
  const T = G.targets;
  for (let i = 0; i < T.length; i++) {
    const tg = T[i];
    if (!tg.alive) continue;
    const s = screenScore(tg, GUN_CONE, bore.x, bore.y);
    if (s < 0 || s >= bs) continue;
    tg.worldPos(_gnC);
    if (_gnC.distanceToSquared(camera.position) > GUN_ASSIST_R * GUN_ASSIST_R) continue;
    best = tg; bs = s;
  }
  if (best !== _gunTgt) { _gunTgt = best; _gunTgtHas = false; }
  if (!best) return;
  best.worldPos(_gnTP);
  if (_gunTgtHas && dt > 1e-5) _gnTV.copy(_gnTP).sub(_gnTPrev).multiplyScalar(1 / dt);
  else _gnTV.set(0, 0, 0);
  _gnTPrev.copy(_gnTP); _gunTgtHas = true;
}

// impact sparks: 6 particles a hit, so a whole stream landing on a jet still fits
// inside the fire pool alongside the explosions it is about to cause.
function gunSparks(x, y, z, water) {
  late.emit(late.fxFire, x, y, z, 0, 0, 0, 0.10, water ? 1.6 : 2.4, water ? 5.0 : 4.6,
    water ? 0.80 : 1, water ? 0.92 : 0.96, water ? 1 : 0.74, 0.85,
    water ? 0.40 : 1, water ? 0.55 : 0.50, water ? 0.70 : 0.10, 0, 3, water ? 6 : 0);
  for (let i = 0; i < 5; i++) {
    const a = Math.random() * Math.PI * 2, e = Math.acos(rand(-1, 1)), v = rand(14, 40);
    const se = Math.sin(e);
    late.emit(late.fxFire, x, y, z,
      Math.cos(a) * se * v, Math.abs(Math.cos(e)) * v * 0.8 + (water ? 12 : 0), Math.sin(a) * se * v,
      rand(0.14, 0.38), rand(0.5, 1.0), 0.2,
      1, water ? 0.98 : 0.88, water ? 1 : 0.48, 1,
      1, water ? 0.90 : 0.34, water ? 1 : 0.06, 0, 1.2, 26);
  }
}

/** One round out of the alternating ports. Returns it, or null if the pool is full. */
function fireRound(t) {
  let b = null;
  for (let i = 0; i < G.bullets.length; i++) if (!G.bullets[i].alive) { b = G.bullets[i]; break; }
  if (!b) {
    if (G.bullets.length >= GUN_MAX) return null;
    b = {
      // ---- the projectile contract COLLISIONS reads ----
      alive: false, pos: new THREE.Vector3(), prev: new THREE.Vector3(),
      radius: GUN_R, damage: GUN_DMG,
      // ---- internals ----
      dir: new THREE.Vector3(), speed: 0, t: 0, travel: 0, bend: 0, tgt: null,
    };
    G.bullets.push(b);
  }
  const p = G.player;
  _gunSide = -_gunSide;
  p.model.localToWorld(_gnA.set(GUN_PORT_X * _gunSide, GUN_PORT_Y, GUN_PORT_Z));
  p.forward(_gnB);
  b.tgt = null; b.bend = 0;
  b.speed = GUN_SPEED + p.speed;

  const tg = _gunTgt;
  if (tg && tg.alive) {
    _gnC.copy(_gnTP);                                  // read this frame by gunAssist
    _gnC.addScaledVector(_gnTV, Math.min(_gnC.distanceTo(_gnA) / b.speed, GUN_LEAD));
    _gnD.copy(_gnC).sub(_gnA);
    if (_gnD.lengthSq() > 1) {
      _gnD.normalize();
      // a target off to the side is not what you are shooting at
      if (_gnD.dot(_gnB) > 0.55) { bendToward(_gnB, _gnD, GUN_LAUNCH_BEND); b.tgt = tg; }
    }
  }
  _gnB.x += rand(-GUN_SPREAD, GUN_SPREAD);
  _gnB.y += rand(-GUN_SPREAD, GUN_SPREAD);
  _gnB.z += rand(-GUN_SPREAD, GUN_SPREAD);
  _gnB.normalize();

  b.alive = true; b.t = 0; b.travel = 0;
  b.pos.copy(_gnA); b.prev.copy(_gnA);
  b.dir.copy(_gnB);
  // §7 asks for the flash through FX.muzzleFlash, but its 5-unit core plus a 0.75 s
  // smoke puff at 13 rounds/s would park a grey cloud on the nose — so every round
  // gets a one-particle spit and the full flash fires every third.
  late.emit(late.fxFire, _gnA.x, _gnA.y, _gnA.z, _gnB.x * 34, _gnB.y * 34, _gnB.z * 34,
    0.055, 1.15, 2.1, 1, 0.95, 0.72, 0.95, 1, 0.58, 0.16, 0, 5, 0);
  if ((++_gunShot % 3) === 0) late.FX.muzzleFlash(_gnA, _gnB);
  late.FX.shake(0.010);                                     // the rattle of the cannon
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('gun');
  return b;
}

// One round, one frame. Split out so the dev seeder can fly a burst before frame 1.
function stepTracer(b, dt, t) {
  b.t += dt;
  if (b.t > GUN_LIFE) { b.alive = false; return; }
  const tg = b.tgt;
  if (tg) {
    if (!tg.alive) b.tgt = null;
    else if (b.bend < GUN_BEND_MAX) {
      tg.worldPos(_gnC);
      // only the currently-assisted target has a velocity estimate to lead with
      if (tg === _gunTgt)
        _gnC.addScaledVector(_gnTV, Math.min(_gnC.distanceTo(b.pos) / b.speed, GUN_LEAD));
      _gnD.copy(_gnC).sub(b.pos);
      const dd = _gnD.length();
      if (dd > 1e-3) {
        _gnD.multiplyScalar(1 / dd);
        // stop the moment the round is level with the target: a miss stays a miss
        // instead of the tracer wheeling around, which is what would read as homing
        if (_gnD.dot(b.dir) > 0.35)
          b.bend += bendToward(b.dir, _gnD, Math.min(GUN_BEND_RATE * dt, GUN_BEND_MAX - b.bend));
      }
    }
  }
  b.prev.copy(b.pos);
  const adv = b.speed * dt;
  b.pos.addScaledVector(b.dir, adv);
  b.travel += adv;
  const sh = seaHeight(b.pos.x, b.pos.z, t);
  if (b.pos.y < sh) { gunSparks(b.pos.x, sh, b.pos.z, true); b.alive = false; }
}

// Rebuild the ribbon: one camera-facing quad per live round, compacted into the
// front of the buffer so a single drawRange covers the whole stream.
function gunDraw() {
  let n = 0;
  const cp = camera.position;
  const wppK = 2 * Math.tan(camera.fov * 0.5 * Math.PI / 180) / innerHeight;
  for (let i = 0; i < G.bullets.length && n < GUN_MAX; i++) {
    const b = G.bullets[i];
    if (!b.alive) continue;
    const len = Math.min(GUN_STREAK, b.travel);
    if (len < 0.25) continue;                          // still inside the muzzle
    const hl = len * 0.5;
    _gnE.set(cp.x - (b.pos.x - b.dir.x * hl), cp.y - (b.pos.y - b.dir.y * hl),
             cp.z - (b.pos.z - b.dir.z * hl));
    const dist = _gnE.length() || 1;
    _gnF.crossVectors(b.dir, _gnE);
    const sl = _gnF.length();
    if (sl < 1e-5) continue;                           // dead-on the lens: no ribbon
    // a pixel floor on the width, or a round 400 units out is sub-pixel and gone
    _gnF.multiplyScalar(Math.max(GUN_W, GUN_W_PX * wppK * dist) / sl);
    const f = 1 - smoothstep(GUN_LIFE * 0.72, GUN_LIFE, b.t);
    const o = n++ * 12;
    const hx = b.pos.x, hy = b.pos.y, hz = b.pos.z;
    const tx = hx - b.dir.x * len, ty = hy - b.dir.y * len, tz = hz - b.dir.z * len;
    const sx = _gnF.x, sy = _gnF.y, sz = _gnF.z;
    trPos[o] = tx - sx; trPos[o + 1] = ty - sy; trPos[o + 2] = tz - sz;
    trPos[o + 3] = tx + sx; trPos[o + 4] = ty + sy; trPos[o + 5] = tz + sz;
    trPos[o + 6] = hx + sx; trPos[o + 7] = hy + sy; trPos[o + 8] = hz + sz;
    trPos[o + 9] = hx - sx; trPos[o + 10] = hy - sy; trPos[o + 11] = hz - sz;
    for (let q = 0; q < 2; q++) {                      // tail pair: deep orange
      const c = o + q * 3;
      trCol[c] = TR_TAIL.r * f; trCol[c + 1] = TR_TAIL.g * f; trCol[c + 2] = TR_TAIL.b * f;
    }
    for (let q = 2; q < 4; q++) {                      // head pair: the hot core
      const c = o + q * 3;
      trCol[c] = TR_HEAD.r * f; trCol[c + 1] = TR_HEAD.g * f; trCol[c + 2] = TR_HEAD.b * f;
    }
  }
  trGeo.setDrawRange(0, n * 6);
  tracers.visible = n > 0;
  if (n) { trGeo.attributes.position.needsUpdate = true; trGeo.attributes.color.needsUpdate = true; }
}

function gunClear() {
  if (!tracers.visible) return;
  for (let i = 0; i < G.bullets.length; i++) G.bullets[i].alive = false;
  _gunAcc = 1; _gunSpin = 0;
  trGeo.setDrawRange(0, 0);
  tracers.visible = false;
}

// Same one-shot trick as the missiles: PROJECTILES is a const in a later section, so
// registering at module scope from here would hit its TDZ. COLLISIONS is at order 70.
let _gunInit = false;
function initGuns(t) {
  _gunInit = true;
  late.registerProjectiles('tracer', G.bullets, {
    vsTargets: true, source: 'player',
    onImpact: (pr, hit, hitPos) => {
      pr.alive = false;
      gunSparks(hitPos.x, hitPos.y, hitPos.z, false);   // shared scratch: use it now
      if (hit && late.jetHit) late.jetHit(hit, hitPos);
    },
  });
  if (DEV_GUN) devSeedGuns(t);
}

registerSystem('guns', 57, (dt, t) => {
  if (!_gunInit) initGuns(t);
  if (G.state !== 'playing' && G.state !== 'launch') {
    // menus and death wipe the stream; a PAUSE deliberately leaves the ribbon
    // frozen exactly where it was, like every other system in the file
    if (G.state !== 'paused') gunClear();
    return;
  }
  gunAssist(dt);                                       // before firing: fireRound leads off it
  // safe on the catapult; a trigger still held when the pilot gets the jet fires from there
  if (((INPUT.keys.KeyX || _gunMouse) && G.state === 'playing') || DEV_GUN) {
    _gunSpin = clamp01(_gunSpin + dt / GUN_WARM);
    _gunAcc += dt * lerp(GUN_RPS_0, GUN_RPS_1, _gunSpin);
    let k = 0;
    while (_gunAcc >= 1 && k++ < 4) { _gunAcc -= 1; if (!fireRound(t)) break; }
  } else {
    _gunSpin = clamp01(_gunSpin - dt / (GUN_WARM * 0.5));   // spins down twice as fast
    _gunAcc = 1;                                       // primed: the next pull fires at once
  }
  for (let i = 0; i < G.bullets.length; i++) {
    const b = G.bullets[i];
    if (b.alive) stepTracer(b, dt, t);
  }
  gunDraw();
}, { always: true });

// Screenshot-only: walk a burst forward at a fixed step (stepping FX with it, so the
// flashes age exactly as they would in play), then land the last rounds on whatever
// the assist picked — the only way a single headless frame shows a live stream.
function devSeedGuns(t) {
  const SUB = 0.02, N = 32, p = G.player;
  // rewind the jet, then fly it back: every round has to leave from a DIFFERENT muzzle
  // position or the whole burst stacks on one screen line and lies about the spread
  p.forward(_gnA);
  p.root.position.addScaledVector(_gnA, -p.speed * SUB * N);
  p.root.updateMatrixWorld(true);
  gunAssist(SUB);
  for (let s = 0; s < N; s++) {
    if (s % 4 === 3) fireRound(t);     // …ending on a round still at the muzzle
    p.forward(_gnA);                   // after fireRound: it scratches _gnA too
    p.root.position.addScaledVector(_gnA, p.speed * SUB);
    p.root.updateMatrixWorld(true);
    late.FX.step(SUB, SUB);
    for (let i = 0; i < G.bullets.length; i++) if (G.bullets[i].alive) stepTracer(G.bullets[i], SUB, t);
  }
  if (_gunTgt) {
    _gunTgt.worldPos(_gnC);
    for (let i = 0; i < 3; i++) {
      gunSparks(_gnC.x + rand(-3, 3), _gnC.y + rand(-3, 3), _gnC.z + rand(-3, 3), false);
      late.FX.step(SUB * 2, SUB * 2);
    }
  }
  gunDraw();
}

export {
  GUN_BEND_MAX,
  GUN_DMG,
  GUN_LAUNCH_BEND,
  GUN_MAX,
  GUN_RPS_1,
  bendToward,
  fireRound,
  gunAssist,
  gunClear,
  gunDraw,
  gunSparks,
  stepTracer,
  trTex,
  tracers,
};
