// VAPOR STRIKE — src/mp/zone.js

import * as THREE from 'three';
import { provide } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { clamp01 } from '../core/math.js';
import { scene } from '../render/renderer.js';
import { damagePlayer } from '../game/flow.js';
import { serverNow } from './net.js';
import { warn } from './lobby.js';
import { MP } from './match.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: MULTIPLAYER — the shrinking zone
// A circle that closes in stages, so every match ends and the survivors are pushed
// into one another. The server (mp.py, zone_plan) fixes the WHOLE plan at match start
// from the match seed and sends it once in 'start'; from then on every game evaluates
// the same keyframes at the same server instant (serverNow), so no two screens ever
// disagree about where the edge is and nothing about it crosses the wire again.
//
// Damage authority is the victim's, as for missiles: each game measures its own jet
// against the circle and burns its own hull (damagePlayer(…, 'zone')), in pulses every
// ZONE_TICK so the red flash reads as a heartbeat, not a solid screen. The pulses are
// timed on the SERVER clock, not on frame time (which the loop clamps per frame): a
// machine that drops frames must not burn slower than one that does not. A zone death is
// an ordinary death report; the last pilot to hit you still gets it within HIT_MEMORY.
//
// What it shows: the wall (a tall translucent cylinder with animated energy stripes,
// fading upward, pulsing while it shrinks; up close they thin out and a fine lattice
// marks the near face instead, so it never washes the screen), a ghost wall where the NEXT circle will be,
// a compact panel under the pilots list, the #mpWarn line + a red screen-edge vignette
// while you are outside, and the edge drawn on the radar (radar.js's one gated hook).
//
// Single-player never sees any of it: the meshes are built on the first match frame
// and hidden after, the system returns on its first line unless G.mode === 'mp', and
// the radar hook reads as undefined outside a match.
// ══════════════════════════════════════════════════════════════
const ZONE_TICK = 0.5;          // s between burn pulses (each = dps × ZONE_TICK hull)
const WALL_H = 1400;            // well above the 640 ceiling: no flying over the zone
const WALL_Y0 = -30;            // starts under the swell so the sea line never shows a gap
const WALL_SEG = 160;           // radial segments: a 2600 circle stays round at 100 m chords
const GHOST_H = 230;            // the next circle: a low fence, not a second wall
const GHOST_MIN_R = 28;         // the final close (r = 0) still marks its point: a beacon
const STRIPE_P = 95;            // world units between energy stripes along the wall
const GRID_P = 42;              // …and between the near-face lattice lines
const RAD_PTS = 72;             // polyline samples per circle on the radar
const RAD_RANGE = 1500, RAD_NEAR = 45;            // = radar.js's log scale
const RAD_LOG = Math.log1p(RAD_RANGE / RAD_NEAR);

// ── the plan, and the maths every client must agree on ───────────────────────
// _plan mirrors the 'start' message: an opening circle + stages that each shrink
// linearly over [at, end] ms after startAt. A server too old to send a plan gets the
// old fixed arena ring as a plan with no stages — and the old ring's rules: a
// RETURN TO THE ARENA countdown of OLD_GRACE s before its 10/s burn starts.
// The plan is re-read for every MATCH (keyed on startAt as well as on the object), so
// the fallback really is read on the first match, from that match's arena.
const OLD_GRACE = 5, OLD_DPS = 10;
let _src = null, _srcAt = NaN;                    // the MP.zone + MP.startAt _plan was read for
const _plan = { x: 0, z: 0, r: 2600, dps: OLD_DPS, grace: 0, stages: [] };

function readPlan(src) {
  _src = src; _srcAt = MP.startAt;
  const A = MP.arena;
  const P = src && typeof src === 'object' ? src : { x: A.x, z: A.z, r: A.r, dps: OLD_DPS, stages: [] };
  _plan.x = +P.x || 0; _plan.z = +P.z || 0; _plan.r = +P.r || 0; _plan.dps = +P.dps || 0;
  _plan.grace = src && typeof src === 'object' ? 0 : OLD_GRACE;
  _plan.stages = [];
  for (const s of P.stages || [])
    _plan.stages.push({ at: +s.at || 0, end: +s.end || 0, x: +s.x || 0, z: +s.z || 0, r: Math.max(0, +s.r || 0), dps: +s.dps || 0 });
}

/**
 * The zone `t` ms after startAt, written into `o`: the current circle (x, z, r), the
 * burn outside it (dps), how many shrinks have begun (stage), whether one is under way
 * (shrinking), the circle it is heading for or will head for next (nx, nz, nr, hasNext)
 * and the ms until the next change (left: to the next shrink, or to the end of this one).
 * The current circle is the same arithmetic, in the same order, as mp.py's zone_at.
 */
function zoneAt(t, o) {
  let x = _plan.x, z = _plan.z, r = _plan.r, dps = _plan.dps, k = 0, shrinking = false;
  const S = _plan.stages;
  for (let i = 0; i < S.length; i++) {
    const s = S[i];
    if (t < s.at) break;
    k++;
    dps = s.dps;
    const f = t >= s.end ? 1 : (t - s.at) / Math.max(1, s.end - s.at);
    x = x + (s.x - x) * f; z = z + (s.z - z) * f; r = r + (s.r - r) * f;
    if (f < 1) { shrinking = true; break; }
  }
  o.x = x; o.z = z; o.r = r; o.dps = dps; o.stage = k; o.shrinking = shrinking;
  // during a shrink the target is THIS stage's circle; during a hold it is the next one's
  const n = shrinking ? S[k - 1] : k < S.length ? S[k] : null;
  o.hasNext = !!n;
  if (n) { o.nx = n.x; o.nz = n.z; o.nr = n.r; o.left = (shrinking ? n.end : n.at) - t; }
  else { o.nx = x; o.nz = z; o.nr = r; o.left = 0; }
  return o;
}

const Z = {
  live: false,                  // a match is on and the zone is being drawn
  t: 0,                         // ms after startAt this frame's zone was evaluated at
  st: 0,                        // …and the serverNow() that came from (the dev probe)
  x: 0, z: 0, r: 0, dps: 0, stage: 0, shrinking: false,
  hasNext: false, nx: 0, nz: 0, nr: 0, left: 0,
  outside: false, dist: 0,      // our jet (or the pilot we spectate) vs the circle
};
let _burnAt = 0, _vigA = 0, _warnOn = false;   // _burnAt: serverNow() of the next pulse
let _outAt = 0, _graceS = 0;                   // zone-less fallback: when we left, the shown count

// ── the wall ──────────────────────────────────────────────────────────────────
// One unit cylinder (base at y = 0, open ended) scaled to the circle each frame, so a
// shrink is a matrix write. The stripes are counted in WHOLE stripes around the
// circumference — anything else leaves a seam where uv.x wraps — and a fractional
// count is crossfaded between the two neighbouring whole counts, so as the radius
// shrinks the pattern slides smoothly instead of popping a stripe at a time.
// fog: false — scene fog would erase a 2600 m wall entirely; the shader hazes it only
// part-way, so the edge stays readable from anywhere in the arena.
// Seen from up close the wall must still read as a boundary without washing the
// screen: at 100–400 m the 95 m stripe pitch projects to bands a third of the frame
// wide. So everything that makes it bold — the stripe weight, their width, the hot
// near-white — is scaled by `far`, the fragment's distance from the lens: the near
// face of the wall thins to fine orange filaments over a light veil, while the same
// wall a kilometre off (and the far side of the circle, seen from inside) keeps its
// full energy. `vIn` (is the LENS inside this circle?) dims the near face a little
// more from inside, where you are looking out through it, than from outside, where
// it is the thing you are flying back to.
const WALL_VS = `
varying vec2 vUv;
varying vec3 vW;
varying float vIn, vR;
varying vec2 vC;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vec2 c = vec2(modelMatrix[3].x, modelMatrix[3].z);
  float r = length(modelMatrix[0].xyz);
  vC = c; vR = r;
  vIn = smoothstep(-30.0, 30.0, r - distance(cameraPosition.xz, c));
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const WALL_FS = `
uniform float uTime, uH, uN, uFrac, uShrink, uSlant, uAlpha, uScan, uGrid;
uniform vec3 uCol, uHot, uFog;
varying vec2 vUv;
varying vec3 vW;
varying float vIn, vR;
varying vec2 vC;
float lattice(float u, float v, out float fq) {
  vec2 q = vec2(u + v, u - v);
  vec2 f = max(fwidth(q), vec2(1e-4));
  fq = max(f.x, f.y);
  vec2 l = 1.0 - abs(fract(q) - 0.5) * 2.0;                     // 0 on a line
  vec2 g = 1.0 - smoothstep(vec2(0.0), f * 3.0, l);
  return max(g.x, g.y);
}
float band(float s, float y, float spd, float w0) {
  float a = fract(s + y * uSlant - uTime * spd);
  return smoothstep(w0, 1.0, abs(a - 0.5) * 2.0);
}
void main() {
  float h = vUv.y, y = h * uH;
  float d = distance(cameraPosition, vW);
  float far = smoothstep(90.0, 1300.0, d);                     // 0 at the lens … 1 a long way off
  float spd = 0.20 + 0.55 * uShrink;
  float s0 = vUv.x * uN, s1 = vUv.x * (uN + 1.0);
  float w0 = mix(0.93, 0.66, far);                             // near stripes are filaments
  float st = mix(band(s0, y, spd, w0), band(s1, y, spd, w0), uFrac);
  // grazing views pack the stripes tighter than a pixel: fade them to their average
  st = mix(st, 0.18, smoothstep(0.18, 0.5, fwidth(s0)));
  float scan = uScan * smoothstep(0.90, 1.0, fract(y / 170.0 - uTime * (0.16 + 0.3 * uShrink)));
  float base = exp(-max(y - ${(-WALL_Y0).toFixed(1)}, 0.0) / 18.0);   // the hot line along the sea
  float fade = pow(1.0 - h, 1.6);
  float pulse = uShrink * (0.5 + 0.5 * sin(uTime * 5.5));
  float haze = smoothstep(450.0, 4200.0, d);
  float near = mix(0.45, 1.0, smoothstep(6.0, 140.0, d));      // flying through it: a tint, not a wall
  float sk = mix(mix(0.42, 0.26, vIn), 1.0, far);              // stripe weight: near face from outside / inside
  // the near face's own surface: a fine diamond lattice, ~1.5 px lines whatever the
  // range, so up close the wall reads as a skin you are about to touch, at a fraction
  // of the coverage the stripes had. It hands over to the stripes before it can alias.
  // It is laid in true metres from the bearing the lens looks out along, so the lines
  // in front of you hold still while the circle shrinks (no popping, no doubled
  // crossfade), and its one seam sits on the far side of the circle — a short gap,
  // beyond the range at which the lattice is drawn at all until the last stages.
  vec2 rp = vW.xz - vC, rc = cameraPosition.xz - vC;
  float dth = mod(atan(rp.x, rp.y) - atan(rc.x, rc.y) + 3.14159265, 6.28318531) - 3.14159265;
  float fq = 0.0, sw = ${GRID_P.toFixed(1)} / max(vR, 1.0);
  float grid = lattice(dth * vR / ${GRID_P.toFixed(1)}, y / ${GRID_P.toFixed(1)}, fq);
  grid *= uGrid * (1.0 - smoothstep(260.0, 700.0, d)) * (1.0 - smoothstep(0.10, 0.30, fq))
        * (1.0 - smoothstep(3.14159265 - 0.9 * sw, 3.14159265 - 0.2 * sw, abs(dth)));
  float a = (0.06 + 0.04 * far + 0.30 * st * sk + 0.16 * scan * mix(0.5, 1.0, far)) * fade
          + mix(0.24, 0.16, vIn) * grid * (0.45 + 0.55 * fade) * (1.0 + 0.35 * pulse) + 0.50 * base * (1.0 - h);
  a *= (1.0 + 0.55 * pulse * mix(0.5, 1.0, far)) * uAlpha * near * (1.0 - 0.40 * haze);
  vec3 col = mix(uCol, uHot, clamp(st * 0.85 * far + 0.45 * grid + base + 0.35 * pulse * far, 0.0, 1.0));
  col = mix(col, uFog, 0.45 * haze);
  gl_FragColor = vec4(col, clamp(a, 0.0, 0.8));
}`;

function wallMat(col, hot, alpha, slant, scan, grid) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uH: { value: 1 }, uN: { value: 1 }, uFrac: { value: 0 },
      uShrink: { value: 0 }, uSlant: { value: slant }, uAlpha: { value: alpha }, uScan: { value: scan },
      uGrid: { value: grid },
      uCol: { value: new THREE.Color(col) }, uHot: { value: new THREE.Color(hot) },
      uFog: { value: new THREE.Color() },
    },
    vertexShader: WALL_VS, fragmentShader: WALL_FS,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
  });
}

let _wall = null, _ghost = null;
function buildMeshes() {
  const geo = new THREE.CylinderGeometry(1, 1, 1, WALL_SEG, 1, true);
  geo.translate(0, 0.5, 0);
  _wall = new THREE.Mesh(geo, wallMat('#ff5a2c', '#ffe0b0', 1.0, 0.0062, 1, 1));
  _ghost = new THREE.Mesh(geo, wallMat('#bfeaff', '#ffffff', 0.55, 0, 0, 0.7));
  for (const m of [_wall, _ghost]) {
    m.frustumCulled = false;          // the camera is INSIDE its bounds most of the match
    m.matrixAutoUpdate = false;
    // after the opaque world, before the cloud billboards (1): a cloud in front of the
    // wall still veils it, and the wall never paints over the jet or the effects
    m.renderOrder = 0.5;
    m.visible = false;
    scene.add(m);
  }
}

function placeWall(m, x, z, r, H) {
  if (r < 1) { m.visible = false; return; }
  m.visible = true;
  m.position.set(x, WALL_Y0, z);
  m.scale.set(r, H, r);
  m.updateMatrix();
  const U = m.material.uniforms, n = Math.max(8, (2 * Math.PI * r) / STRIPE_P);
  U.uN.value = Math.floor(n); U.uFrac.value = n - Math.floor(n); U.uH.value = H;
}

// ── the panel + vignette (DOM) ────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const ZUI = { panel: $('mpZone'), stage: $('mpZoneStg'), time: $('mpZoneT'), dist: $('mpZoneD'),
  arw: $('mpZoneArw'), dtx: $('mpZoneDT'), vig: $('mpVig') };
const _zc = { stage: -1, shrink: -1, secs: -1, dist: -1, out: -1, arw: 1e9, vig: -1, closed: -1, nod: -1 };

function clock(s) { return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

function paintPanel(rdt) {
  if (!ZUI.panel) return;
  const N = _plan.stages.length;
  const closed = Z.stage >= N && !Z.shrinking && N > 0 ? 1 : 0;
  const stg = Z.stage * 2 + (Z.shrinking ? 1 : 0);
  if (stg !== _zc.stage) {
    _zc.stage = stg;
    ZUI.stage.textContent = N ? 'STAGE ' + Math.min(N, Z.stage + (Z.shrinking ? 0 : 1)) + '/' + N : 'FIXED';
  }
  const secs = Math.max(0, Math.ceil(Z.left / 1000));
  const sh = Z.shrinking ? 1 : 0;
  if (secs !== _zc.secs || sh !== _zc.shrink || closed !== _zc.closed) {
    _zc.secs = secs; _zc.shrink = sh; _zc.closed = closed;
    ZUI.time.textContent = closed ? 'ZONE CLOSED' : !Z.hasNext ? 'HOLDING'
      : (sh ? 'SHRINKING ' : 'SHRINKS IN ') + clock(secs);
    ZUI.panel.classList.toggle('shr', !!(sh || closed));
  }
  // distance: to the edge while inside, to safety (with an arrow) while outside — for
  // our own jet only; a wreck or a spectated pilot's distance would only mislead
  const nod = G.state === 'playing' || G.state === 'mpwait' ? 0 : 1;
  if (nod !== _zc.nod) { _zc.nod = nod; ZUI.panel.classList.toggle('nod', !!nod); }
  const out = Z.outside && !nod ? 1 : 0;
  const dm = Math.round(Math.abs(Z.dist) / 10) * 10;
  if (out !== _zc.out) { _zc.out = out; _zc.dist = -1; ZUI.panel.classList.toggle('out', !!out); }
  if (dm !== _zc.dist) {
    _zc.dist = dm;
    ZUI.dtx.textContent = (out ? 'SAFETY ' : 'EDGE ') + dm + ' M';
  }
  if (out) {
    // bearing to the centre in the jet's own frame, nose up — the radar's convention
    const p = G.player, pos = p.root.position;
    _v1.set(0, 0, -1).applyQuaternion(p.root.quaternion);
    const fx = _v1.x, fz = _v1.z, fl = Math.hypot(fx, fz) || 1;
    const dx = Z.x - pos.x, dz = Z.z - pos.z;
    const lx = (dx * -fz + dz * fx) / fl, lf = (dx * fx + dz * fz) / fl;
    const deg = Math.round(Math.atan2(lx, lf) * 180 / Math.PI / 3) * 3;
    if (deg !== _zc.arw) { _zc.arw = deg; ZUI.arw.style.transform = 'rotate(' + deg + 'deg)'; }
  }
  // the vignette breathes while you burn; it fades in and out rather than snapping
  _vigA += ((out && G.state === 'playing' ? 1 : 0) - _vigA) * clamp01(rdt * 4);
  const v = Math.round(_vigA * (0.62 + 0.20 * Math.sin(G.realTime * 4.4)) * 50) / 50;
  if (v !== _zc.vig) { _zc.vig = v; ZUI.vig.style.opacity = v; }
}

function hideAll() {
  Z.live = false;
  if (_wall) { _wall.visible = false; _ghost.visible = false; }
  if (ZUI.vig && _zc.vig !== 0) { _zc.vig = 0; ZUI.vig.style.opacity = 0; }
  _vigA = 0; _burnAt = 0; _warnOn = false; _outAt = 0; _graceS = 0; Z.outside = false;
}

// ── 13 — the zone: after mpclock (12) has flipped the countdown to 'playing', before
// flight (20). Always-on so a spectator and the result screen still see the wall.
registerSystem('mpzone', 13, (dt, t, rdt) => {
  if (G.mode !== 'mp') { if (Z.live) hideAll(); return; }
  if (MP.zone !== _src || MP.startAt !== _srcAt) readPlan(MP.zone);
  if (!_wall) buildMeshes();
  Z.live = true;
  Z.st = serverNow();
  Z.t = Z.st - MP.startAt;
  zoneAt(Z.t, Z);

  const pos = G.player.root.position;
  const d = Math.hypot(pos.x - Z.x, pos.z - Z.z);
  Z.dist = d - Z.r;
  Z.outside = d > Z.r || Z.r <= 0;

  // ── the burn: our own jet only, and only while it is ours to fly ──
  if (G.state === 'playing' && Z.outside) {
    if (!_outAt) _outAt = Z.st;
    const gl = _plan.grace - (Z.st - _outAt) / 1000;   // > 0 only on a zone-less server
    if (gl > 0) {
      const s = Math.ceil(gl);
      if (s !== _graceS) { _graceS = s; warn('RETURN TO THE ARENA  ' + s); }
      _warnOn = true; _burnAt = 0;
    } else {
      if (!_warnOn || _graceS) { _warnOn = true; _graceS = 0; warn('OUTSIDE THE ZONE — TAKING DAMAGE'); }
      if (!_burnAt) _burnAt = Z.st + ZONE_TICK * 1000;
      // a long stall owes at most two pulses: a hitch must not land as one huge hit
      for (let n = 0; Z.st >= _burnAt && n < 2 && G.state === 'playing'; n++) {
        _burnAt += ZONE_TICK * 1000;
        damagePlayer(Z.dps * ZONE_TICK, 'zone');
      }
      if (Z.st >= _burnAt) _burnAt = Z.st + ZONE_TICK * 1000;
    }
  } else {
    // only OUR line is cleared: a death or the result banner has already cleared it
    if (_warnOn) { _warnOn = false; if (G.state === 'playing') warn(''); }
    _burnAt = 0; _outAt = 0; _graceS = 0;
  }

  // ── the walls ──
  const time = G.realTime;
  const shr = Z.shrinking ? 1 : 0;
  const fog = scene.fog ? scene.fog.color : null;
  placeWall(_wall, Z.x, Z.z, Z.r, WALL_H);
  const U = _wall.material.uniforms;
  U.uTime.value = time;
  U.uShrink.value += (shr - U.uShrink.value) * clamp01(rdt * 3);
  if (fog) U.uFog.value.copy(fog);
  if (Z.hasNext && Z.nr < Z.r - 1) {
    placeWall(_ghost, Z.nx, Z.nz, Math.max(Z.nr, Math.min(GHOST_MIN_R, Z.r * 0.5)), GHOST_H);
    const V = _ghost.material.uniforms;
    V.uTime.value = time;
    V.uAlpha.value = shr ? 0.38 : 0.55;           // while it shrinks, the live wall leads
    if (fog) V.uFog.value.copy(fog);
  } else _ghost.visible = false;

  paintPanel(rdt);
}, { always: true });

// ── the radar overlay (radar.js calls it last in drawRadar, inside a match only) ──
// The scope is player-relative, rotated with the nose and LOG-scaled, so a circle is
// not a circle there: the edge is sampled as a polyline in the scope's own transform,
// densest nearest the jet where the log scale stretches it most. The jet's heading is
// taken flat on the sea, not from the full attitude — the zone is a vertical wall, and
// pitching up must not squash it. Everything outside the zone is tinted, so whether
// you are in or out the safe side is the clear one.
let _dash = null;
const _noDash = [];
function radPath(c, h, R, cx, cz, r, pos, fx, fz) {
  const dx0 = pos.x - cx, dz0 = pos.z - cz;
  const a0 = Math.atan2(dz0, dx0);
  for (let i = 0; i <= RAD_PTS; i++) {
    const u = -1 + (2 * i) / RAD_PTS;
    const a = a0 + Math.PI * u * Math.abs(u);
    const dx = cx + Math.cos(a) * r - pos.x, dz = cz + Math.sin(a) * r - pos.z;
    const dist = Math.hypot(dx, dz);
    let px = h, py = h;
    if (dist > 1e-3) {
      const lx = dx * -fz + dz * fx, lf = dx * fx + dz * fz;
      const rr = (Math.log1p(dist / RAD_NEAR) / RAD_LOG) * R / dist;
      px = h + lx * rr; py = h - lf * rr;
    }
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
  }
  c.closePath();
}

function radarOverlay(c, h, R, K, p) {
  const pos = p.root.position;
  _v1.set(0, 0, -1).applyQuaternion(p.root.quaternion);
  let fx = _v1.x, fz = _v1.z;
  const fl = Math.hypot(fx, fz);
  if (fl < 1e-4) { fx = 0; fz = -1; } else { fx /= fl; fz /= fl; }
  c.save();
  c.beginPath(); c.arc(h, h, R, 0, Math.PI * 2); c.clip();
  if (Z.r > 0.5) {
    // the danger side: the scope minus the zone (evenodd, so it works from either side)
    c.beginPath();
    c.arc(h, h, R, 0, Math.PI * 2);
    radPath(c, h, R, Z.x, Z.z, Z.r, pos, fx, fz);
    c.fillStyle = Z.outside ? 'rgba(255,70,40,.20)' : 'rgba(255,70,40,.13)';
    c.fill('evenodd');
    c.beginPath(); radPath(c, h, R, Z.x, Z.z, Z.r, pos, fx, fz);
    c.strokeStyle = 'rgba(255,120,80,.92)'; c.lineWidth = 1.5 * K; c.stroke();
  } else {
    c.fillStyle = 'rgba(255,70,40,.20)';
    c.beginPath(); c.arc(h, h, R, 0, Math.PI * 2); c.fill();
  }
  if (Z.hasNext && Z.nr > 0.5 && Z.nr < Z.r - 1) {
    if (!_dash) _dash = [3 * K, 3 * K];
    c.setLineDash(_dash);
    c.beginPath(); radPath(c, h, R, Z.nx, Z.nz, Z.nr, pos, fx, fz);
    c.strokeStyle = 'rgba(220,245,255,.70)'; c.lineWidth = K; c.stroke();
    c.setLineDash(_noDash);
  }
  c.restore();
  // outside, and the centre may be off the scope: a chevron on the rim points home
  if (Z.outside) {
    const dx = Z.x - pos.x, dz = Z.z - pos.z;
    const ang = Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz);
    const s = Math.sin(ang), co = Math.cos(ang), rr = R - 5 * K;
    const tx = h + s * rr, ty = h - co * rr;
    c.fillStyle = 'rgba(255,140,100,.95)';
    c.beginPath();
    c.moveTo(h + s * (R - 1 * K), h - co * (R - 1 * K));
    c.lineTo(tx + co * 4 * K - s * 3 * K, ty + s * 4 * K + co * 3 * K);
    c.lineTo(tx - co * 4 * K - s * 3 * K, ty - s * 4 * K + co * 3 * K);
    c.closePath(); c.fill();
  }
}

// ── dev probe fields: the circle this client drew, and the instant it was for, so the
// server can check it against its own plan (mp.py stores its answer beside it) ──
function zoneProbe() {
  if (!Z.live) return null;
  const r2 = (v) => Math.round(v * 100) / 100;
  return { st: Z.st, t: Math.round(Z.t), x: r2(Z.x), z: r2(Z.z), r: r2(Z.r), dps: Z.dps, stage: Z.stage,
    shrinking: Z.shrinking, nx: r2(Z.nx), nz: r2(Z.nz), nr: r2(Z.nr), left: Math.round(Z.left),
    outside: Z.outside, dist: Math.round(Z.dist), wall: !!(_wall && _wall.visible), ghost: !!(_ghost && _ghost.visible) };
}

// late names: radar.js and match.js load first. Outside a match the overlay is
// undefined, so a single-player radar frame is exactly what it was.
provide({
  get mpRadarOverlay() { return G.mode === 'mp' && Z.live ? radarOverlay : undefined; },
  get mpZoneProbe() { return zoneProbe; },
});

export {
  Z,
  ZONE_TICK,
  zoneAt,
};
