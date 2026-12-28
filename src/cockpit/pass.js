// VAPOR STRIKE — src/cockpit/pass.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { clamp01 } from '../core/math.js';
import { BASE_FOV, camera, renderer, scene } from '../render/renderer.js';
import { sunLight } from '../render/sky.js';
import { JT_CD, JT_DUR } from '../player/jturn.js';
import { _ckOn } from '../camera/camera.js';
import { createCockpit } from './factory.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get _ckHead() { return _ckHead; },
  get _ckPos() { return _ckPos; },
  get _ckQuat() { return _ckQuat; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: COCKPIT INTERIOR (stage 2) — view 'cockpit'
//
// Drawn as a SECOND render pass after the world, depth cleared, from its own camera.
// Every reason is about not disturbing what already works:
//   • a real panel sits ~0.6 m from the eye, inside the world camera's 0.5-unit near
//     plane; lowering that plane globally would buy depth flicker on far terrain
//   • clouds, smoke and fireballs can never poke through the panel
//   • its lights live in their own scene, so nothing that searches the world scene
//     (hemiLight is found with scene.children.find) can ever pick one up
// The pass is added by wrapping renderer.render — animate() is untouched — and only
// runs in this view. Chase and HUD view still render exactly once per frame.
//
// The interior is fixed to the VIEW, not the airframe. Roll is partial (CAM_ROLL), so a
// cockpit bolted to an airframe that banks 100% would swing around the pilot by the
// difference. It is posed BEFORE camshake, so a hit jolts cockpit and world together.
// Units in this scene are METRES with the eye at the origin; it never shares depth
// with the world, so its scale has no relation to the world's.
// ══════════════════════════════════════════════════════════════

// <<< COCKPIT FACTORY END

// ── the pass ────────────────────────────────────────────────────────────────
const ckScene = new THREE.Scene();
const ckCam = new THREE.PerspectiveCamera(BASE_FOV, innerWidth / innerHeight, 0.02, 30);
const ckSun = new THREE.DirectionalLight(0xffffff, 1);
const ckHemi = new THREE.HemisphereLight(0xffffff, 0x202020, 1);
ckScene.add(ckSun, ckSun.target, ckHemi);
const _ckPos = new THREE.Vector3(), _ckQuat = new THREE.Quaternion();
const _ckHead = new THREE.Vector3(), _ckOff = new THREE.Vector3(), _ckTP = new THREE.Vector3();
const CK_MFD_HZ = 12;        // instrument refresh: smooth enough, and two canvas uploads
let COCKPIT = null;          // built lazily on first use — zero cost if never opened
let _ckMfdT = -1;
const _ckData = {
  bank: 0, pitch: 0, heading: 0, spd: 0, mach: 0, alt: 0, boost: 0, hull: 1, msl: 1, jt: 1,
  flares: 0, maxFlares: 3, wave: 0, incoming: 0, lockId: -1, lockHard: false,
  range: 1600, nTargets: 0,
  targets: Array.from({ length: 32 }, () => ({ x: 0, z: 0, y: 0, id: 0, kind: 'enemy' })),
};

/** Snapshot the game state the instruments show. Read-only; allocation-free. */
function ckGather() {
  const p = G.player, d = _ckData;
  p.forward(_ckTP);
  const fl = Math.hypot(_ckTP.x, _ckTP.z) || 1, fx = _ckTP.x / fl, fz = _ckTP.z / fl;
  let hdg = Math.atan2(fx, -fz); if (hdg < 0) hdg += Math.PI * 2;
  d.heading = hdg; d.bank = p.bank; d.pitch = p.climb;
  d.spd = late.hudKmh(p); d.mach = d.spd / late.HUD_MACH;
  d.alt = Math.round(Math.max(0, p.root.position.y) * late.HUD_ALT_K);
  d.boost = p.boost01; d.hull = clamp01(G.health / G.maxHealth);
  d.flares = G.flares; d.maxFlares = G.maxFlares;
  d.msl = 1 - clamp01(G.missileCooldown / late.MSL_COOLDOWN);
  d.jt = p.jturn > 0 ? 0 : (p.jturnCd > 0 ? 1 - p.jturnCd / (JT_DUR + JT_CD) : 1);
  d.wave = G.wave; d.incoming = G.incoming.length;
  d.lockId = G.lock ? G.lock.id : -1; d.lockHard = !!G.lockHard;
  const P = p.root.position;
  let n = 0;
  for (let i = 0; i < G.targets.length && n < d.targets.length; i++) {
    const t = G.targets[i];
    if (!t || !t.alive) continue;
    t.worldPos(_ckOff);
    const dx = _ckOff.x - P.x, dz = _ckOff.z - P.z, o = d.targets[n++];
    o.x = -dx * fz + dz * fx;          // onto the jet's right  (−fz, fx)
    o.z = dx * fx + dz * fz;           // onto its heading      ( fx, fz)
    o.y = _ckOff.y - P.y; o.id = t.id; o.kind = t.kind;
  }
  d.nTargets = n;
}

function renderCockpit(c) {
  if (!COCKPIT) { COCKPIT = createCockpit(); ckScene.add(COCKPIT.group); }
  const grp = COCKPIT.group;
  // seat the interior on the pre-shake pose, shifted opposite the head's travel
  _ckOff.copy(_ckHead).negate().applyQuaternion(_ckQuat);
  grp.position.copy(_ckPos).add(_ckOff);
  grp.quaternion.copy(_ckQuat);
  ckCam.position.copy(c.position); ckCam.quaternion.copy(c.quaternion);
  if (ckCam.fov !== c.fov || ckCam.aspect !== c.aspect) {
    ckCam.fov = c.fov; ckCam.aspect = c.aspect; ckCam.updateProjectionMatrix();
  }
  // lit like the world: same sun direction, colour and day→dusk grade
  ckSun.color.copy(sunLight.color); ckSun.intensity = sunLight.intensity;
  _ckTP.copy(sunLight.position).sub(sunLight.target.position).normalize();
  ckSun.position.copy(ckCam.position).addScaledVector(_ckTP, 10);
  ckSun.target.position.copy(ckCam.position);
  if (late.hemiLight) {
    ckHemi.color.copy(late.hemiLight.color); ckHemi.groundColor.copy(late.hemiLight.groundColor);
    ckHemi.intensity = late.hemiLight.intensity;
  }
  if (_ckMfdT < 0 || G.realTime - _ckMfdT >= 1 / CK_MFD_HZ) {
    _ckMfdT = G.realTime; ckGather();
    const L = COCKPIT.mfdL, R = COCKPIT.mfdR;
    COCKPIT.drawPFD(L.ctx, L.canvas.width, L.canvas.height, _ckData); L.tex.needsUpdate = true;
    COCKPIT.drawTSD(R.ctx, R.canvas.width, R.canvas.height, _ckData); R.tex.needsUpdate = true;
  }
  // master caution: flashing red with a missile inbound, steady amber with a weak hull
  const cm = COCKPIT.caution.material;
  if (cm.emissive) {
    if (G.incoming.length > 0) {
      cm.emissive.setRGB(1, 0.08, 0.04);
      cm.emissiveIntensity = (G.realTime * 4) % 1 < 0.55 ? 2.6 : 0.2;
    } else if (G.health / G.maxHealth < 0.35) {
      cm.emissive.setRGB(1, 0.55, 0.05); cm.emissiveIntensity = 1.6;
    } else cm.emissiveIntensity = 0;
  }
  renderer.clearDepth();
  _renderWorld(ckScene, ckCam);
}

const _renderWorld = renderer.render.bind(renderer);
renderer.render = function (s, c) {
  _renderWorld(s, c);
  if (s !== scene || !_ckOn || G.view !== 'cockpit') return;   // the common case: done
  const ac = renderer.autoClear, ar = renderer.info.autoReset;
  renderer.autoClear = false;         // draw over the world, not instead of it
  renderer.info.autoReset = false;    // so the dev readout counts both passes
  try { renderCockpit(c); }
  catch (err) {
    // the interior must never take the game down: report once, drop to HUD view
    if (typeof __logErr === 'function') __logErr('cockpit interior: ' + (err && err.message || err));
    G.view = 'hud';
  } finally { renderer.autoClear = ac; renderer.info.autoReset = ar; }
};

// ── boresight ────────────────────────────────────────────────────────────────
// WHERE THE GUNS ACTUALLY GO. Rounds and unguided missiles fly along the jet's
// forward vector, but the chase cam's axis is depressed by CAM_DROP, so the
// convergence point is a fixed distance ABOVE screen centre — and it MOVES when the
// afterburner widens the FOV. Nothing marked it, and #app{cursor:crosshair} actively
// lied (the cursor is the stick, not the gun line). Both the pipper below and the gun
// assist's screen-score origin read this.
const _boreV = new THREE.Vector3();
const BORE = { x: 0, y: 0, ok: false };
function boresightNDC() {
  const p = G.player;
  p.forward(_boreV).multiplyScalar(500).add(p.root.position).project(camera);
  BORE.x = _boreV.x; BORE.y = _boreV.y;
  BORE.ok = _boreV.z < 1;
  return BORE;
}

// The pipper itself: one DOM ring in #hudFx, positioned at order 96 — AFTER the camera
// (90), or it would trail a frame behind every manoeuvre.
const pipEl = document.createElement('div');
pipEl.className = 'bore';
document.getElementById('hudFx').appendChild(pipEl);
registerSystem('boresight', 96.5, () => {
  const live = G.state === 'playing' || G.state === 'launch' || G.state === 'paused';
  if (_ckOn) camera.updateMatrixWorld();          // see the popups system (order 96)
  boresightNDC();
  if (!live || !BORE.ok) { if (pipEl.style.opacity !== '0') pipEl.style.opacity = '0'; return; }
  pipEl.style.opacity = '1';
  pipEl.style.left = ((BORE.x * 0.5 + 0.5) * 100).toFixed(2) + '%';
  pipEl.style.top = ((0.5 - BORE.y * 0.5) * 100).toFixed(2) + '%';
}, { always: true });

export {
  boresightNDC,
};
