// VAPOR STRIKE — src/camera/camera.js

import * as THREE from 'three';
import { late } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp, damp, rand, smoothstep } from '../core/math.js';
import { BASE_FOV, camera, scene } from '../render/renderer.js';
import { SUN_DIR, skyDome, sunGroup } from '../render/sky.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: CAMERA
// Chase cam: behind and above, exponential (frame-rate independent) damping,
// aimed at a point ahead and below the jet so the horizon sits in the upper third.
// ══════════════════════════════════════════════════════════════
// CAM_DROP is 3.0, not 5.4. The aim point is jet + forward·26 with y −= CAM_DROP from
// a seat 13.8 back / 4.2 up, so the optical axis sits atan((CAM_UP+CAM_DROP)/(CAM_AHEAD+
// CAM_BACK)) BELOW the flight path — and the guns fire along the flight path. At 5.4
// that was 13.6° of disagreement (NDC +0.344, 17% of frame height above centre); 3.0
// halves it to 9.6° while still keeping the horizon in the upper third.
const CAM_UP = 4.2, CAM_BACK = 13.8, CAM_AHEAD = 26, CAM_DROP = 3.0;
const CAM_POS_K = 6.0, CAM_AIM_K = 9.0;
const CAM_ROLL = 0.42;      // fraction of the jet's bank the camera copies
const FOV_BOOST = 10;       // degrees the afterburner adds
const _camAim = new THREE.Vector3();
let _camRoll = 0;

// ── optional cockpit view (V) ────────────────────────────────────────────────
// Stage 1: a seat-position camera with NO interior geometry. Chase stays the default;
// this only ever runs when the pilot asks for it, and it returns before the chase code
// does anything, so the chase camera is the same code path it always was.
//
// The airframe is hidden from the seat on purpose. Roll is PARTIAL (CAM_ROLL, like the
// chase cam), but the airframe banks 100% — so a visible nose would swing around in
// front of the pilot by the difference, which reads as a glitch. Hiding it also removes
// the J-turn's 66° cosmetic nose-up, which the camera (following the flight path, not
// the model) would otherwise contradict. Nothing else in the file touches player
// visibility, and it is only flipped on the edges below.
const CK_EYE_Y = 0.62;       // pilot's eye, model space: under the canopy crown (~0.80)
const CK_EYE_Z = -3.0;       // …at its widest station, well forward of the CG
const CK_FOV_ADD = 6;        // degrees: the airframe is no longer in frame to give scale
const CK_LOOK = 100;         // look straight down the flight path — guns go exactly here
// Three views, cycled by V: 'chase' (the default), 'cockpit' (seat + 3D interior, stage
// 2) and 'hud' (seat with no interior — stage 1, kept for anyone who wants the clear
// view). Session-only preference; never persisted.
const VIEWS = ['chase', 'cockpit', 'hud'];
G.view = VIEWS.includes(QS.get('view')) ? QS.get('view') : 'chase';
let _ckOn = false;           // seated (cockpit OR hud) and actually flying
let _ckFrameOn = false;      // the stage-1 CSS canopy frame, HUD view only
const ckFrameEl = document.getElementById('ckFrame');

addEventListener('keydown', (e) => {
  if (e.code !== 'KeyV' || e.repeat) return;
  // Playing or paused only. Menu and death screen are framed chase shots. And NOT the
  // catapult: the CARRIER section skips the launch on ANY key, so V there already means
  // "skip" — taking it here too would make one press do two things. No toast either: the
  // view change is its own feedback, and the HUD has one toast slot that would otherwise
  // clobber gameplay messages like HEAVY BOMBER INBOUND.
  if (G.state !== 'playing' && G.state !== 'paused') return;
  G.view = VIEWS[(VIEWS.indexOf(G.view) + 1) % VIEWS.length];
});

/** Drive the camera from the seat. Returns false (having touched nothing but its own
 *  edge state) whenever the chase camera should run instead. */
function cockpitStep(p, b, dt, rdt) {
  // cockpit only while actually flying: the catapult keeps its scripted deck shot,
  // and dying pulls back out to the chase view so the wreck is visible
  const on = (G.view === 'cockpit' || G.view === 'hud') &&
             (G.state === 'playing' || G.state === 'paused');
  // the CSS frame is HUD view only; cockpit view draws a real interior instead. Tracked
  // apart from `on` because cockpit <-> hud swaps it without leaving the seat
  const frame = on && G.view === 'hud';
  if (frame !== _ckFrameOn) {
    _ckFrameOn = frame;
    if (ckFrameEl) ckFrameEl.classList.toggle('on', frame);
  }
  if (on !== _ckOn) {
    _ckOn = on;
    p.model.visible = !on;
    // Leaving the seat CUTS to where the chase camera would already be, instead of
    // easing out: an ease starts inside the airframe that was just made visible again,
    // and on death inside gameOver()'s fireball, whose 1.8 scale assumes a lens well
    // back from the blast. The pose sits at the chase follow's steady-state lag
    // (v/k behind its targets) with the chase FOV, so the chase code below continues
    // from a settled frame rather than visibly drifting into it.
    if (!on) {
      const k = CAM_POS_K - 1.5 * b - 0.8 * p.turn01;
      camera.position.set(0, CAM_UP + 0.5 * b, CAM_BACK + 2.6 * b)
        .applyQuaternion(p.root.quaternion).add(p.root.position)
        .addScaledVector(p.vel, -1 / k);
      p.forward(_v2);
      _camAim.copy(p.root.position).addScaledVector(_v2, CAM_AHEAD)
        .addScaledVector(p.vel, -1 / CAM_AIM_K);
      _camAim.y -= CAM_DROP;
      camera.fov = BASE_FOV + FOV_BOOST * b;
      camera.updateProjectionMatrix();
    }
  }
  if (!on) return false;

  _v1.set(0, CK_EYE_Y, CK_EYE_Z).applyQuaternion(p.root.quaternion).add(p.root.position);
  camera.position.copy(_v1);                       // rigid: the seat does not lag
  p.forward(_v2);
  _v3.copy(_v1).addScaledVector(_v2, CK_LOOK);
  camera.lookAt(_v3);
  // keep the chase aim primed, so switching back eases out instead of whipping round
  _camAim.copy(p.root.position).addScaledVector(_v2, CAM_AHEAD);
  // the same partial roll as the chase cam — horizon tilts into the turn, not all of it
  _camRoll = damp(_camRoll, -p.bank * CAM_ROLL, 7, rdt);
  camera.rotateZ(_camRoll);
  const wantFov = BASE_FOV + CK_FOV_ADD + FOV_BOOST * b;
  if (Math.abs(camera.fov - wantFov) > 0.02) {
    camera.fov = damp(camera.fov, wantFov, wantFov > camera.fov ? 7.5 : 2.6, rdt);
    camera.updateProjectionMatrix();
  }
  // For the interior pass: the pose BEFORE camshake (91) adds its jolt, and a few cm of
  // head travel — pressed down under G, pushed back by the afterburner — so the panel
  // has genuine parallax instead of reading as a painted overlay.
  late._ckPos.copy(camera.position); late._ckQuat.copy(camera.quaternion);
  const gl = 1 / Math.max(Math.cos(p.bank), 0.30);
  const drop = clamp((gl - 1) * 0.014 + (p.jturn > 0 ? 0.022 : 0), 0, 0.045);
  late._ckHead.y = damp(late._ckHead.y, -drop, 5, rdt);
  late._ckHead.z = damp(late._ckHead.z, 0.032 * b, 4, rdt);
  updateSpeedLines(dt, b);
  return true;
}

// ── afterburner speed lines ──────────────────────────────────────────────────
// ONE pooled QUAD STRIP held in camera space: streaks start small near the view axis
// and rush past the lens, so perspective alone makes them splay outward. Brightness
// lives in the vertex colours, so fade-in, tail taper and density all come free inside
// a single additive draw call. Depth testing is on, which lets the jet occlude the
// streaks passing behind it.
//
// QUADS, not LineSegments: LineBasicMaterial ignores linewidth on every desktop GL
// backend, so a streak 3 units from the lens was the same 1px hairline as one 50 units
// out — no taper, no near/far weight, and half a dozen of them photographed as film
// scratches on the sky, the mountain and the water. A quad has real area: it is wide
// and hot at the head and tapers to nothing at the tail, and its width is scaled by
// depth so it keeps a consistent screen weight and then thickens through the near field.
const SL_N = 64, SL_FAR = 52, SL_NEAR = 2.5, SL_R0 = 9.0, SL_R1 = 26;
const SL_WK = 0.0052;        // world half-width per unit of depth (≈ constant on screen)
const SL_TAIL = 0.42;        // tail half-width as a fraction of the head's
const slPos = new Float32Array(SL_N * 12), slCol = new Float32Array(SL_N * 12);
const slX = new Float32Array(SL_N), slY = new Float32Array(SL_N);
const slZ = new Float32Array(SL_N), slL = new Float32Array(SL_N);
const slGeo = new THREE.BufferGeometry();
{
  const idx = new Uint16Array(SL_N * 6);
  for (let i = 0; i < SL_N; i++) {
    const o = i * 4, q = i * 6;
    idx[q] = o; idx[q + 1] = o + 1; idx[q + 2] = o + 2;
    idx[q + 3] = o; idx[q + 4] = o + 2; idx[q + 5] = o + 3;
  }
  slGeo.setAttribute('position', new THREE.BufferAttribute(slPos, 3));
  slGeo.setAttribute('color', new THREE.BufferAttribute(slCol, 3));
  slGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  slGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -SL_FAR / 2), SL_FAR * 2);
}
const speedLines = new THREE.Mesh(slGeo, new THREE.MeshBasicMaterial({
  vertexColors: true, blending: THREE.AdditiveBlending, transparent: true,
  depthWrite: false, fog: false, toneMapped: false,
  side: THREE.DoubleSide, forceSinglePass: true,   // see vapTrail: else three draws twice
}));
speedLines.frustumCulled = false;
scene.add(speedLines);

function slRespawn(i, z) {
  const a = Math.random() * Math.PI * 2;
  const r = Math.sqrt(rand(SL_R0 * SL_R0, SL_R1 * SL_R1));   // area-uniform annulus
  slX[i] = Math.cos(a) * r; slY[i] = Math.sin(a) * r * 0.72; // squashed for widescreen
  slZ[i] = z; slL[i] = rand(0.6, 1.2);
}
for (let i = 0; i < SL_N; i++) slRespawn(i, -rand(SL_NEAR, SL_FAR));

function updateSpeedLines(dt, b) {
  const p = G.player;
  // Density is FLOORED, not smoothstepped up from zero: the old ramp passed straight
  // through "a handful of isolated streaks", which is the failure mode. Below the
  // threshold there are none at all; above it there are two dozen immediately.
  // Below the threshold every vertex colour is zero, so the mesh is invisible — but it
  // was still rebuilt, uploaded (1.5 kB) and rasterised every frame at cruise, on the
  // menu and while paused. Gate the whole system, not just the colour.
  if (b < 0.28) {
    if (speedLines.visible) {
      speedLines.visible = false;
      // re-seed on the way out, not on the way in: a frozen field resumed from its
      // old depths would pop a near streak to full brightness on the next boost
      for (let i = 0; i < SL_N; i++) slRespawn(i, -rand(SL_NEAR, SL_FAR));
    }
    return;
  }
  speedLines.visible = true;
  const lit = Math.round(SL_N * (0.36 + 0.34 * b));
  // vertex colours are LINEAR and additive, so this stays low on purpose — and lower
  // than before, because each streak now has real area instead of being one pixel
  const gain = 0.04 + 0.09 * b;
  const adv = p.speed * (0.90 + 0.80 * b) * dt;
  const len = 3 + 10 * b;
  for (let i = 0; i < SL_N; i++) {
    let z = slZ[i] + adv;
    if (z > -SL_NEAR) { slRespawn(i, -SL_FAR - rand(0, 22)); z = slZ[i]; }
    else slZ[i] = z;
    const x = slX[i], y = slY[i], l = len * slL[i];
    // width runs across the streak in SCREEN space: a z-axis line at (x, y) projects
    // radially from the vanishing point, so the perpendicular is (−y, x) normalised
    const rl = Math.sqrt(x * x + y * y) || 1;
    const ux = -y / rl, uy = x / rl;
    // …scaled by depth for constant screen weight, then thickened through the near field
    const hw = -z * SL_WK * (1 + 1.7 * smoothstep(-26, -4, z));
    const hx = ux * hw, hy = uy * hw;
    const tx = hx * SL_TAIL, ty = hy * SL_TAIL;
    const zt = z - l, k = i * 12;
    slPos[k] = x - hx; slPos[k + 1] = y - hy; slPos[k + 2] = z;      // head, left
    slPos[k + 3] = x + hx; slPos[k + 4] = y + hy; slPos[k + 5] = z;  // head, right
    slPos[k + 6] = x + tx; slPos[k + 7] = y + ty; slPos[k + 8] = zt; // tail, right
    slPos[k + 9] = x - tx; slPos[k + 10] = y - ty; slPos[k + 11] = zt;
    // dark until the streak is close enough to be well off the view axis, then
    // fade out again just before it passes the lens (no pop on respawn)
    // WIDE visibility window. With the old -40..-24 fade-in and a -16..-2.5 fade-out,
    // only ~16% of the field was lit at any instant, so 45 "lit" streaks photographed as
    // seven isolated hairlines — which is the film-scratch look, not speed.
    const f = i < lit
      ? smoothstep(-50, -33, z) * (1 - smoothstep(-11, -SL_NEAR, z) * 0.92)
      : 0;
    const iv = gain * f;
    const cr = iv * 0.62, cg = iv * 0.80, cb = iv;                   // cool air-blue head
    slCol[k] = cr; slCol[k + 1] = cg; slCol[k + 2] = cb;
    slCol[k + 3] = cr; slCol[k + 4] = cg; slCol[k + 5] = cb;
    slCol[k + 6] = 0; slCol[k + 7] = 0; slCol[k + 8] = 0;            // tail vanishes
    slCol[k + 9] = 0; slCol[k + 10] = 0; slCol[k + 11] = 0;
  }
  slGeo.attributes.position.needsUpdate = true;
  slGeo.attributes.color.needsUpdate = true;
  speedLines.position.copy(camera.position);
  speedLines.quaternion.copy(camera.quaternion);
}

// seat the camera before frame 1 so nothing snaps in from the origin
(function seatCamera() {
  const p = G.player;
  p.root.updateMatrixWorld(true);
  camera.position.set(0, CAM_UP, CAM_BACK).applyQuaternion(p.root.quaternion).add(p.root.position);
  p.forward(_v2);
  _camAim.copy(p.root.position).addScaledVector(_v2, CAM_AHEAD);
  _camAim.y -= CAM_DROP;
  camera.lookAt(_camAim);
  _camRoll = -p.bank * CAM_ROLL;
  camera.rotateZ(_camRoll);
  camera.fov = BASE_FOV + FOV_BOOST * p.boost01;
  camera.updateProjectionMatrix();
  skyDome.position.copy(camera.position);
  sunGroup.position.copy(camera.position).addScaledVector(SUN_DIR, 3000);
})();

registerSystem('camera', 90, (dt, t, rdt) => {
  const p = G.player;
  const b = p.boost01;
  // optional cockpit view — returns before any chase line below runs
  if (cockpitStep(p, b, dt, rdt)) return;
  // boost pulls the camera back and loosens the follow; hard turns loosen it
  // further, so the jet leads the frame and the camera visibly chases it
  _v1.set(0, CAM_UP + 0.5 * b, CAM_BACK + 2.6 * b)
    .applyQuaternion(p.root.quaternion).add(p.root.position);
  camera.position.lerp(_v1, 1 - Math.exp(-(CAM_POS_K - 1.5 * b - 0.8 * p.turn01) * rdt));
  p.forward(_v2);
  _v3.copy(p.root.position).addScaledVector(_v2, CAM_AHEAD);
  _v3.y -= CAM_DROP;
  _camAim.lerp(_v3, 1 - Math.exp(-CAM_AIM_K * rdt));
  camera.lookAt(_camAim);
  // copy part of the bank so the horizon tilts into the turn without the
  // disorientation of a fully rolling world (and the jet still reads banked)
  _camRoll = damp(_camRoll, -p.bank * CAM_ROLL, 7, rdt);
  camera.rotateZ(_camRoll);
  // afterburner widens the FOV fast and coasts back slowly
  const wantFov = BASE_FOV + FOV_BOOST * b;
  if (Math.abs(camera.fov - wantFov) > 0.02) {
    camera.fov = damp(camera.fov, wantFov, wantFov > camera.fov ? 7.5 : 2.6, rdt);
    camera.updateProjectionMatrix();
  }
  updateSpeedLines(dt, b);
}, { always: true });

export {
  _camAim,
  _camRoll,
  _ckOn,
};
