// VAPOR STRIKE — src/ui/radar.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS } from '../core/boot.js';
import { clamp } from '../core/math.js';
import { MSL_COOLDOWN } from '../combat/missiles.js';
import { HUD, HUD_TOAST_T } from './hud.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get _radCon() { return _radCon; },
  get drawRadar() { return drawRadar; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: RADAR
// Genuinely 3D-aware: every contact is transformed into PLAYER-LOCAL space with
// the inverse of the jet's root quaternion, so the scope shows true relative
// BEARING (local +X is the right wing, −Z is the nose) and true relative
// ALTITUDE (local +Y). Because roll is deliberately never on the root (step 2),
// the scope does not spin when you bank — it reads like a real radar repeater.
// Above/below is encoded three ways at once (blip size, brightness and a small
// up/down tick) because a 152 px scope has no room for numbers.
//
// Cost: one 2D canvas, redrawn at RAD_HZ with the static graticule pre-rendered
// once and blitted. Zero WebGL draw calls, zero per-frame allocation.
// ══════════════════════════════════════════════════════════════
const RAD_CSS   = 152;      // scope size in CSS pixels
const RAD_RANGE = 1500;     // = LOCK_RANGE: if you can lock it, it is on the scope
// LOGARITHMIC range. A linear scope parked every dogfight contact in the middle
// 10% of the glass (measured: four bandits at 90–200 units were one blob), because
// the fight happens at 1/10th of the radar's reach. log1p spreads the near field
// across half the radius and still fits 1500 units on the rim.
const RAD_NEAR  = 45;
const RAD_LOG   = Math.log1p(RAD_RANGE / RAD_NEAR);
// Elevation is an ANGLE, not a Δaltitude: 30 units above you means something very
// different at 60 units range than at 600, and the angle is what you actually see.
const RAD_ELEV  = 0.5;      // radians (~29°) that saturates the up/down cue
const RAD_HZ    = 30;       // redraw rate — at 152 px this is indistinguishable from 60
const RAD_MAX   = 20;       // blip cap (8 jets, or a boss and its hardpoints)
const RAD_C_HI  = '#dcffec';   // above you
const RAD_C_MID = '#7ef0ac';   // co-altitude
const RAD_C_LO  = '#2f9463';   // below you
const RAD_C_HOT = '#ff5c3a';   // locked / inbound — same red as the hard-lock reticle

const radCv = HUD.refs.radar;
const radDPR = Math.min(devicePixelRatio || 1, 2);
const RAD_S = Math.round(RAD_CSS * radDPR);
radCv.width = RAD_S; radCv.height = RAD_S;
radCv.style.width = radCv.style.height = RAD_CSS + 'px';
const radCtx = radCv.getContext('2d');
const RAD_H = RAD_S * 0.5, RAD_R = RAD_H - 2 * radDPR;

// static graticule: rings, bearing ticks, the nose cone and own-ship. Drawn once.
const radBg = document.createElement('canvas');
radBg.width = radBg.height = RAD_S;
(function drawScope() {
  const c = radBg.getContext('2d'), h = RAD_H, R = RAD_R, K = radDPR;
  const gr = c.createRadialGradient(h, h, 0, h, h, R);
  gr.addColorStop(0, 'rgba(8,28,18,.60)');
  gr.addColorStop(1, 'rgba(3,13,9,.82)');
  c.fillStyle = gr;
  c.beginPath(); c.arc(h, h, R, 0, Math.PI * 2); c.fill();
  c.lineWidth = K;
  c.strokeStyle = 'rgba(126,240,172,.30)';
  c.beginPath(); c.arc(h, h, R, 0, Math.PI * 2); c.stroke();
  c.strokeStyle = 'rgba(126,240,172,.14)';
  c.beginPath(); c.arc(h, h, R * 0.34, 0, Math.PI * 2); c.stroke();
  c.beginPath(); c.arc(h, h, R * 0.67, 0, Math.PI * 2); c.stroke();
  c.beginPath();
  c.moveTo(h - R, h); c.lineTo(h + R, h);
  c.moveTo(h, h - R); c.lineTo(h, h + R);
  c.stroke();
  c.strokeStyle = 'rgba(126,240,172,.32)';
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6, len = (i % 3 === 0 ? 6 : 3) * K;
    c.beginPath();
    c.moveTo(h + Math.sin(a) * (R - len), h - Math.cos(a) * (R - len));
    c.lineTo(h + Math.sin(a) * R, h - Math.cos(a) * R);
    c.stroke();
  }
  // the ±22° cone: "on the nose" — inside it, guns and a fresh lock both work
  c.strokeStyle = 'rgba(126,240,172,.12)';
  for (let s = -1; s <= 1; s += 2) {
    const a = s * 0.38;
    c.beginPath(); c.moveTo(h, h); c.lineTo(h + Math.sin(a) * R, h - Math.cos(a) * R); c.stroke();
  }
  // rim range, so the log scale is stated rather than implied. Offset off the
  // vertical crosshair, which it otherwise sits right on top of.
  c.fillStyle = 'rgba(126,240,172,.48)';
  c.font = '700 ' + (7 * K) + 'px "Courier New",monospace';
  c.textAlign = 'left';
  c.fillText('1.5K', h + 5 * K, h + R - 5 * K);
  // own-ship chevron, nose up
  c.fillStyle = 'rgba(190,255,218,.85)';
  c.beginPath();
  c.moveTo(h, h - 5.5 * K); c.lineTo(h + 4.2 * K, h + 4.2 * K);
  c.lineTo(h, h + 1.6 * K); c.lineTo(h - 4.2 * K, h + 4.2 * K);
  c.closePath(); c.fill();
})();

// sweep: a Path2D wedge plus a gradient, both built ONCE — CanvasGradient and
// Path2D are transformed at paint time, so rotating the context is enough
const radSweepGrad = radCtx.createLinearGradient(0, 0, 0, -RAD_R);
radSweepGrad.addColorStop(0, 'rgba(126,240,172,0)');
radSweepGrad.addColorStop(0.72, 'rgba(126,240,172,.05)');
radSweepGrad.addColorStop(1, 'rgba(160,255,205,.14)');
const radSweepPath = new Path2D();
radSweepPath.moveTo(0, 0);
radSweepPath.arc(0, 0, RAD_R, -Math.PI / 2 - 0.62, -Math.PI / 2);
radSweepPath.closePath();

const _radQ = new THREE.Quaternion(), _radV = new THREE.Vector3();
let _radSweep = 0, _radAcc = 1, _radCon = 0;

function drawRadar(rdt) {
  _radSweep += rdt * 1.35;
  if (_radSweep > Math.PI * 2) _radSweep -= Math.PI * 2;
  _radAcc += rdt;
  if (_radAcc < 1 / RAD_HZ) return;
  _radAcc = 0;

  const c = radCtx, h = RAD_H, R = RAD_R, K = radDPR, p = G.player;
  c.clearRect(0, 0, RAD_S, RAD_S);
  c.drawImage(radBg, 0, 0);

  c.save();
  c.translate(h, h); c.rotate(_radSweep);
  c.fillStyle = radSweepGrad; c.fill(radSweepPath);
  c.strokeStyle = 'rgba(160,255,205,.32)'; c.lineWidth = K;
  c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -R); c.stroke();
  c.restore();

  // every Targetable (§5) plots itself — enemy jets today, boss hardpoints later
  _radQ.copy(p.root.quaternion).invert();
  let n = 0;
  for (let i = 0; i < G.targets.length && n < RAD_MAX; i++) {
    const tg = G.targets[i];
    if (!tg.alive) continue;
    tg.worldPos(_radV).sub(p.root.position).applyQuaternion(_radQ);
    const dist = _radV.length();
    if (dist < 1e-3) continue;
    const ang = Math.atan2(_radV.x, -_radV.z);           // 0 = dead ahead
    const far = dist > RAD_RANGE;
    const rr = far ? 1 : Math.log1p(dist / RAD_NEAR) / RAD_LOG;
    const px = h + Math.sin(ang) * rr * R, py = h - Math.cos(ang) * rr * R;
    const e = clamp(Math.asin(clamp(_radV.y / dist, -1, 1)) / RAD_ELEV, -1, 1);
    const hi = e > 0.2, lo = e < -0.2;
    const col = hi ? RAD_C_HI : lo ? RAD_C_LO : RAD_C_MID;
    const sz = (hi ? 3.5 : lo ? 2.2 : 2.8) * K * (tg.kind === 'hardpoint' ? 0.78 : 1);
    c.beginPath(); c.arc(px, py, sz, 0, Math.PI * 2);
    if (far) {                                            // out of range: hollow, on the rim
      c.strokeStyle = 'rgba(126,240,172,.5)'; c.lineWidth = K; c.stroke();
    } else {
      c.fillStyle = col; c.fill();
    }
    if (hi || lo) {                                       // altitude tick: up = above you
      c.strokeStyle = col; c.lineWidth = 1.6 * K;
      c.beginPath(); c.moveTo(px, py);
      c.lineTo(px, py + (hi ? -1 : 1) * (4 + 3.4 * Math.abs(e)) * K);
      c.stroke();
    }
    if (tg === G.lock) {
      c.strokeStyle = RAD_C_HOT; c.lineWidth = 1.4 * K;
      c.beginPath(); c.arc(px, py, sz + 3 * K, 0, Math.PI * 2); c.stroke();
    }
    n++;
  }
  _radCon = n;

  // inbound missiles (step 8 fills G.incoming) — a cross, so it cannot be read
  // as a bandit. Guarded on shape so it works the moment that step lands.
  for (let i = 0; i < G.incoming.length; i++) {
    const m = G.incoming[i];
    if (!m || m.alive === false || !m.pos) continue;
    _radV.copy(m.pos).sub(p.root.position).applyQuaternion(_radQ);
    const d = _radV.length();
    if (d < 1e-3) continue;
    const ang = Math.atan2(_radV.x, -_radV.z);
    const rr = Math.min(1, Math.log1p(d / RAD_NEAR) / RAD_LOG);
    const px = h + Math.sin(ang) * rr * R, py = h - Math.cos(ang) * rr * R;
    c.strokeStyle = RAD_C_HOT; c.lineWidth = 1.3 * K;
    c.beginPath();
    c.moveTo(px - 3.4 * K, py); c.lineTo(px + 3.4 * K, py);
    c.moveTo(px, py - 3.4 * K); c.lineTo(px, py + 3.4 * K);
    c.stroke();
  }

  // multiplayer: the zone edge (src/mp/zone.js). Undefined outside a match.
  if (late.mpRadarOverlay) late.mpRadarOverlay(c, h, R, K, p);
}

// dev: headless Chrome only reaches ~frame 1, so ?hud=1 seeds a BUSY hud (damage,
// score, spent flares, a missile mid-cooldown, a banner and a warning) before it.
if (QS.get('hud') === '1') {
  G.score = 24850; G.bestScore = 31200;
  G.health = 58; G.flares = 2;
  G.missileCooldown = MSL_COOLDOWN * 0.58;
  if (G.wave <= 0) G.wave = 3;
  HUD.toast('WAVE ' + G.wave);
  late._toastT = HUD_TOAST_T - 0.5;          // mid-life, so the shutter catches it lit
  HUD.setWarning('MISSILE   MISSILE', true);
}

export {
  RAD_ELEV,
  RAD_RANGE,
  drawRadar,
};
