// VAPOR STRIKE — src/combat/lockon.js

import * as THREE from 'three';
import { late } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp01, damp, lerp } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { NATURE } from '../world/nature.js';

// ══════════════════════════════════════════════════════════════
// SECTION: LOCK-ON  (order 50)
// SPACE projects every Targetable (§5) to NDC and locks the one nearest SCREEN
// CENTRE — so it works on enemy jets and boss hardpoints with zero special
// casing. SPACE again cycles: the candidate list is re-sorted by screen-centre
// distance ONCE PER PRESS (never per frame), so the cycle order cannot jitter
// while you hold formation. The lock hardens at exactly 0.6 s of wall clock.
//
// The reticle is three billboarded sprites parented to a Group that is moved to
// the target's WORLD position at order 50 — after the enemy AI at 40, so it is
// this frame's position with zero lag, and billboarding happens at draw time so
// the camera update at 90 cannot desync it. depthTest is off: a reticle that
// disappears inside the jet it is locked onto reads as a bug.
// ══════════════════════════════════════════════════════════════
const LOCK_HARD_T = 0.6;     // §7: hardens at EXACTLY 0.6 s
const LOCK_GRACE  = 0.7;     // seconds off-screen before the lock is given up
const LOCK_KEEP   = 1.16;    // NDC bound for KEEPING a lock (acquiring uses 1.0)
const LOCK_NEAR   = 7;       // metres in front of the lens before a target counts
const LOCK_RANGE  = 1500;
const CYCLE_HOLD  = 1.6;     // seconds a SPACE "burst" keeps its captured order
// 74, not 118: at 15% of frame height the bracket-and-ring assembly was four times
// the size of the ~30 px aircraft inside it and carried more graphic weight than
// anything else in the frame — a cartoon sticker pasted on the scene.
const RET_PX      = 74;      // on-screen size of the reticle quad, in CSS pixels
const RET_SOFT = new THREE.Color('#8effc0');
const RET_HARD = new THREE.Color('#ff3a22');

// ── procedural reticle art (§0.3 — canvas only, drawn white so the material
//    colour does the tinting) ──
function mkLockTex(w, h, draw) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// broken ring + cardinal ticks — the thing that sits ON the target
const retTexRing = mkLockTex(128, 128, (x, w) => {
  const c = w * 0.5, R = w * 0.344;
  x.strokeStyle = '#fff'; x.lineCap = 'round';
  x.shadowColor = NATURE ? 'rgba(0,14,8,1)' : 'rgba(0,0,0,.55)'; x.shadowBlur = w * (NATURE ? 0.055 : 0.04);
  x.lineWidth = w * 0.026;                          // halved with RET_PX
  for (let i = 0; i < 4; i++) {                     // four arcs on the diagonals
    const a0 = i * Math.PI / 2 + Math.PI / 4 - 0.49;
    x.beginPath(); x.arc(c, c, R, a0, a0 + 0.98); x.stroke();
  }
  x.lineWidth = w * 0.019;
  for (let i = 0; i < 4; i++) {                     // ticks across the gaps
    const a = i * Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a);
    x.beginPath();
    x.moveTo(c + ca * (R - w * 0.10), c + sa * (R - w * 0.10));
    x.lineTo(c + ca * (R + w * 0.045), c + sa * (R + w * 0.045));
    x.stroke();
  }
});

// four corner brackets — these CONVERGE onto the ring across the 0.6 s, which is
// the lock progress bar (no numbers, no arc redraw, no extra texture)
const retTexBr = mkLockTex(128, 128, (x, w) => {
  const c = w * 0.5, e = w * 0.40, a = w * 0.19;
  x.strokeStyle = '#fff'; x.lineCap = 'round'; x.lineJoin = 'round';
  x.shadowColor = NATURE ? 'rgba(0,14,8,1)' : 'rgba(0,0,0,.55)'; x.shadowBlur = w * (NATURE ? 0.055 : 0.04);
  x.lineWidth = w * 0.044;
  for (let sx = -1; sx <= 1; sx += 2) for (let sy = -1; sy <= 1; sy += 2) {
    const px = c + sx * e, py = c + sy * e;
    x.beginPath(); x.moveTo(px - sx * a, py); x.lineTo(px, py); x.lineTo(px, py - sy * a);
    x.stroke();
  }
});

const retTexTxt = mkLockTex(256, 64, (x, w, h) => {
  x.font = 'bold ' + Math.round(h * 0.60) + 'px "Courier New",monospace';
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillStyle = '#fff';
  x.shadowColor = 'rgba(0,0,0,.9)'; x.shadowBlur = 7;
  const str = 'LOCKED', sp = w * 0.030;             // manual tracking: ctx.letterSpacing is new
  let tw = -sp;
  for (const ch of str) tw += x.measureText(ch).width + sp;
  let px = w * 0.5 - tw * 0.5;
  for (const ch of str) {
    const cw = x.measureText(ch).width;
    x.fillText(ch, px + cw * 0.5, h * 0.56); px += cw + sp;
  }
});

function retSprite(map, color, order) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map, color, transparent: true, opacity: 0,
    depthTest: false, depthWrite: false, fog: false, toneMapped: false,
  }));
  s.renderOrder = order;                            // over the health bars (3)
  return s;
}
const reticle = new THREE.Group();
const retRing = retSprite(retTexRing, RET_SOFT, 6);
const retBr = retSprite(retTexBr, RET_SOFT, 6);
const retTxt = retSprite(retTexTxt, RET_HARD, 7);
// Sprite.center offsets in the sprite's own screen-space units, so this hangs the
// word under the ring without any camera-up maths: (3.83−0.5)·textH ≈ 0.60·ring
retTxt.center.set(0.5, 3.83);
reticle.add(retBr, retRing, retTxt);
reticle.visible = false;
scene.add(reticle);

const _lkA = new THREE.Vector3(), _lkB = new THREE.Vector3(), _lkN = new THREE.Vector3();
const _retPos = new THREE.Vector3();
const _cand = [], _candS = [];        // reused: a keypress must not allocate either
const _cycle = [];                    // order captured at the start of a press burst
let _cycleI = -1, _cycleT = -1e9;
let _lockOff = 0;                     // seconds the locked target has been off-screen
let _retFade = 0, _hardPunch = 0;     // fade-in, and the snap at the moment of hard lock
let _wantCycle = false;

/**
 * Squared distance from an NDC origin in half-HEIGHT units (so it is a true pixel
 * distance whatever the aspect). Returns −1 for anything behind the lens, beyond
 * LOCK_RANGE, or outside `margin` of that origin in NDC.
 * `cx`/`cy` default to screen centre — lock-on wants centre. The gun assist passes
 * the BORESIGHT instead, because a cone centred on (0,0) was aimed 13.6° below where
 * the rounds actually go and systematically preferred targets the guns could not reach.
 */
function screenScore(tg, margin, cx = 0, cy = 0) {
  tg.worldPos(_lkA);
  _lkB.copy(_lkA).sub(camera.position);
  _lkN.set(0, 0, -1).applyQuaternion(camera.quaternion);
  if (_lkB.dot(_lkN) < LOCK_NEAR || _lkB.lengthSq() > LOCK_RANGE * LOCK_RANGE) return -1;
  _lkB.copy(_lkA).project(camera);
  const dx = _lkB.x - cx, dy = _lkB.y - cy;
  if (Math.abs(dx) > margin || Math.abs(dy) > margin) return -1;
  const ar = camera.aspect;
  return dx * dx * ar * ar + dy * dy;
}

function dropLock() {
  G.lock = null; G.lockTime = 0; G.lockHard = false; _lockOff = 0;
}

function setLock(tg) {
  if (!tg || tg === G.lock) return;
  G.lock = tg; G.lockTime = 0; G.lockHard = false; _lockOff = 0;
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('lock');
}

// Rebuild _cand: every alive on-screen Targetable, sorted by screen-centre distance.
function gatherTargets() {
  camera.updateMatrixWorld();          // may be called before the first render
  _cand.length = 0; _candS.length = 0;
  for (let i = 0; i < G.targets.length; i++) {
    const tg = G.targets[i];
    if (!tg.alive) continue;
    const s = screenScore(tg, 1.0);
    if (s < 0) continue;
    // insertion sort, id as the tie-break: a deterministic order is what stops
    // the cycle from bouncing between two equidistant bandits
    let k = _cand.length;
    while (k > 0 && (_candS[k - 1] > s || (_candS[k - 1] === s && _cand[k - 1].id > tg.id))) {
      _cand[k] = _cand[k - 1]; _candS[k] = _candS[k - 1]; k--;
    }
    _cand[k] = tg; _candS[k] = s;
  }
  return _cand.length;
}

/**
 * SPACE — lock the on-screen target nearest screen centre, or cycle to the next.
 * The sorted order is CAPTURED on the first press of a burst and reused while you
 * keep tapping: re-sorting on every press let a dogfight re-order the list between
 * taps, so pressing SPACE three times could bounce between two bandits instead of
 * reaching the third. A pause longer than CYCLE_HOLD starts a fresh burst, which is
 * also how targets that have since flown into frame get picked up.
 */
function cycleLock() {
  if (!gatherTargets()) { dropLock(); return null; }
  const fresh = !G.lock || _cycleI < 0 || G.realTime - _cycleT > CYCLE_HOLD;
  _cycleT = G.realTime;
  if (fresh) {
    _cycle.length = 0;
    for (let i = 0; i < _cand.length; i++) _cycle.push(_cand[i]);
    _cycleI = G.lock ? _cycle.indexOf(G.lock) : -1;
    if (_cycleI < 0) { _cycleI = 0; setLock(_cycle[0]); return G.lock; }
  } else {
    // bandits that flew into frame mid-burst join at the TAIL: still reachable,
    // without shuffling the order you are already walking
    for (let i = 0; i < _cand.length; i++)
      if (_cycle.indexOf(_cand[i]) < 0) _cycle.push(_cand[i]);
  }
  // walk the captured order, skipping anything dead or since flown out of frame
  for (let n = 1; n <= _cycle.length; n++) {
    const j = (_cycleI + n) % _cycle.length, tg = _cycle[j];
    if (!tg.alive || _cand.indexOf(tg) < 0) continue;
    _cycleI = j; setLock(tg); return G.lock;
  }
  // the whole burst list is gone (or it was the only target): restart from nearest
  _cycle.length = 0;
  for (let i = 0; i < _cand.length; i++) _cycle.push(_cand[i]);
  _cycleI = 0; setLock(_cycle[0]);
  return G.lock;
}

// keydown, not the polled INPUT.keys map: cycling is an EDGE, and key repeat
// would otherwise strobe through the whole wave while SPACE is held.
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat) _wantCycle = true;
});

// Reticle transform. Constant on-screen size (so a distant bandit is still a
// readable box) with a floor at the target's own hitbox, so up close it wraps the
// jet instead of hiding inside it.
function drawReticle(rdt) {
  const l = G.lock;
  if (!l) { _retFade = 0; reticle.visible = false; return; }
  l.worldPos(_retPos);
  reticle.position.copy(_retPos);
  reticle.visible = true;
  _retFade = damp(_retFade, 1, 18, rdt);

  const dist = Math.max(_retPos.distanceTo(camera.position), 1);
  const wpp = 2 * Math.tan(camera.fov * 0.5 * Math.PI / 180) * dist / innerHeight;
  let s = Math.max(RET_PX * wpp, l.radius * 1.9);
  s = Math.min(s, innerHeight * 0.62 * wpp);
  const k = clamp01(G.lockTime / LOCK_HARD_T);
  const hard = G.lockHard;
  const pulse = 0.5 + 0.5 * Math.sin(G.realTime * 11.5);   // unscaled: UI, not world
  _hardPunch = damp(_hardPunch, 0, 9, rdt);                // the 0.6 s moment gets a snap

  const rs = s * (hard ? 1 + 0.055 * pulse + 0.30 * _hardPunch : 1);
  retRing.scale.set(rs, rs, 1);
  retRing.material.color.copy(hard ? RET_HARD : RET_SOFT);
  // the RING is hard-lock only: a soft lock is four thin converging corners and
  // nothing else, which makes the 0.6 s harden read as an event instead of a recolour
  retRing.material.opacity = hard ? _retFade * (0.80 + 0.20 * pulse) : 0;
  retRing.material.rotation = hard ? 0 : (1 - k) * 0.30;

  const bs = s * (lerp(1.90, 1.08, k * (2 - k)) + 0.55 * _hardPunch);
  retBr.scale.set(bs, bs, 1);
  retBr.material.color.copy(hard ? RET_HARD : RET_SOFT);
  retBr.material.opacity = _retFade * (hard ? 0.20 + 0.20 * pulse : 0.42 + 0.48 * k);
  retBr.material.rotation = hard ? 0 : -(1 - k) * 0.26;

  const tw = s * 0.72;
  retTxt.scale.set(tw, tw * 0.25, 1);               // texture is 4:1
  retTxt.visible = hard;
  retTxt.material.opacity = _retFade * (0.70 + 0.30 * pulse);
}

registerSystem('lockon', 50, (dt, t, rdt) => {
  const live = G.state === 'playing' || G.state === 'launch';
  if (_wantCycle) { _wantCycle = false; if (live) cycleLock(); }
  if (!live && G.state !== 'paused') dropLock();    // pause keeps the lock; menu/death do not

  if (G.lock) {
    const l = G.lock;
    if (!l.alive || G.targets.indexOf(l) < 0) dropLock();   // killTarget already clears, belt and braces
    else if (screenScore(l, LOCK_KEEP) >= 0) {
      _lockOff = 0;
      if (live) {
        // wall clock: "0.6 s" must not stretch when step 9 runs slow-motion
        G.lockTime += rdt;
        if (!G.lockHard && G.lockTime >= LOCK_HARD_T) {
          G.lockHard = true; _hardPunch = 1;
          if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('lockHard');
        }
      }
    } else {
      // a bandit skating just off frame in a hard turn must not instantly cost
      // you the lock you spent 0.6 s earning
      _lockOff += rdt;
      if (_lockOff > LOCK_GRACE) dropLock();
    }
  }
  if (typeof late.SFX !== 'undefined' && late.SFX.lockBeepRate)
    late.SFX.lockBeepRate(G.lock ? clamp01(G.lockTime / LOCK_HARD_T) : 0);
  drawReticle(rdt);
}, { always: true });

// dev: headless Chrome only reaches ~frame 1, so ?lock=1 acquires a soft lock and
// ?lock=2 a hard one before that frame. Screenshot only (pairs with ?spawn=N).
{
  const DEV_LOCK = QS.get('lock') || '';
  if (DEV_LOCK && cycleLock() && DEV_LOCK !== '1') {
    G.lockTime = LOCK_HARD_T + 0.2; G.lockHard = true; _retFade = 1;
  }
}

export {
  LOCK_HARD_T,
  RET_PX,
  cycleLock,
  dropLock,
  mkLockTex,
  reticle,
  screenScore,
};
