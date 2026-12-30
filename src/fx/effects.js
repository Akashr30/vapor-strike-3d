// VAPOR STRIKE — src/fx/effects.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, SYSTEMS, registerSystem } from '../core/boot.js';
import { clamp01, damp, rand, smoothstep } from '../core/math.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { sunLight } from '../render/sky.js';
import { MAX_BANK, TURN_RATE } from '../player/flight.js';
import { _ckOn } from '../camera/camera.js';
import { hemiLight } from '../world/world.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3();
// names an earlier module needs at run time (see core/late.js)
provide({
  get FX() { return FX; },
  get emit() { return emit; },
  get fxFire() { return fxFire; },
  get fxSmoke() { return fxSmoke; },
  get fxLight() { return fxLight; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: EFFECTS/FX  (order 80)
// Two pooled point clouds — one additive (fire, sparks, flash, rocket flame) and
// one alpha-blended (smoke) — so EVERY particle in the game costs 2 draw calls.
// Points need per-particle size AND alpha, which core PointsMaterial cannot do, so
// the material is a hand-written ShaderMaterial — allowed, since the ban is on
// add-on modules, not on GLSL. Like skyMat it writes gl_FragColor raw: a custom
// shader gets no tone-mapping and no sRGB encode chunk, so every colour below is a
// DISPLAY-space 0..1 triple, not a linearised one.
// State lives in flat parallel Float32Arrays and dead particles are swap-killed
// with the tail, which keeps the draw range dense and the per-frame path
// allocation-free. Steps 9 (popups, flash) and 14 (vapor) extend this section.
// ══════════════════════════════════════════════════════════════
// headroom measured against the worst case: 6 simultaneous blasts plus a full
// missile salvo trailing smoke came to ~250 fire / ~270 smoke
const FX_FIRE_MAX = 320, FX_SMOKE_MAX = 480;
const SHAKE_AMP = 0.055;          // radians of lens rotation at shake = 1

// alpha-only sprites (the colour comes from the vertex attribute)
function fxTex(size, blobs, core) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const put = (cx, cy, r, a) => {
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
    gr.addColorStop(0, 'rgba(255,255,255,' + a + ')');
    gr.addColorStop(core, 'rgba(255,255,255,' + a * 0.42 + ')');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
  };
  const c = size * 0.5;
  put(c, c, c * 0.98, 1);
  // a few off-centre lobes break the perfect gaussian, so a plume of them reads as
  // billowing smoke instead of a row of airbrushed dots
  for (let i = 0; i < blobs; i++) {
    const a = i * 2.399, r = c * 0.30;
    put(c + Math.cos(a) * r, c + Math.sin(a) * r, c * 0.46, 0.55);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;         // alpha mask, not colour
  return t;
}
const TEX_GLOW = fxTex(64, 0, 0.30);         // tight hot core — fire and sparks
const TEX_PUFF = fxTex(96, 5, 0.55);         // soft lumpy puff — smoke

const FX_VERT = `
  attribute vec4 aCol;
  attribute float aSize;
  uniform float uProj;
  varying vec4 vCol;
  void main(){
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    // CLAMPED, and faded through the lens. MEASURED: a 4.2-scale explosion 14 units
    // from the lens requested point sizes up to 2603 px — 25× full-screen overdraw of
    // blended fragments in ONE frame, with nine particles individually larger than the
    // GL max point size. 256 px still reads as a huge fireball. The near fade is the
    // same trick the clouds (cldDist) and the vapour ribbon (VAP_NEAR*) already use:
    // a particle passing through the lens dissolves instead of filling the screen.
    gl_PointSize = clamp(aSize * uProj / max(-mv.z, 0.6), 1.0, 256.0);
    vCol = aCol;
    vCol.a *= clamp((-mv.z - 2.0) / 8.0, 0.0, 1.0);
    gl_Position = projectionMatrix * mv;
  }`;
// premultiplied output: with premultipliedAlpha the additive pool blends ONE/ONE
// and the smoke pool ONE/1-SRC_ALPHA, which is correct for both from one shader
const FX_FRAG = `
  uniform sampler2D uMap;
  varying vec4 vCol;
  void main(){
    float a = texture2D(uMap, gl_PointCoord).a * vCol.a;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vCol.rgb * a, a);
  }`;

function fxPool(map, blending, max, order) {
  const pos = new Float32Array(max * 3);
  const col = new Float32Array(max * 4);
  const siz = new Float32Array(max);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aCol', new THREE.BufferAttribute(col, 4));
  geo.setAttribute('aSize', new THREE.BufferAttribute(siz, 1));
  geo.setDrawRange(0, 0);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: map }, uProj: { value: 570 } },
    vertexShader: FX_VERT, fragmentShader: FX_FRAG,
    transparent: true, premultipliedAlpha: true, blending,
    depthTest: true, depthWrite: false, fog: false,
  });
  const obj = new THREE.Points(geo, mat);
  obj.frustumCulled = false;
  obj.renderOrder = order;
  obj.visible = false;
  scene.add(obj);
  return {
    obj, geo, mat, max, n: 0, pos, col, siz,
    vel: new Float32Array(max * 3),
    tim: new Float32Array(max * 2),           // [elapsed, ttl]
    ramp: new Float32Array(max * 8),          // [r0,g0,b0,a0, r1,g1,b1,a1]
    sz: new Float32Array(max * 2),            // [size0, size1]
    dyn: new Float32Array(max * 2),           // [drag, gravity]
  };
}
// smoke first, fire after: both write no depth, so the render ORDER is what decides
// which one you see — fire behind sooty smoke made every explosion read as a grey
// cloud. Fire also sits over the health bars (3), which is correct for a blast.
const fxSmoke = fxPool(TEX_PUFF, THREE.NormalBlending, FX_SMOKE_MAX, 2);
const fxFire = fxPool(TEX_GLOW, THREE.AdditiveBlending, FX_FIRE_MAX, 4);

// ONE reusable point light for every blast: adding/removing lights recompiles
// every shader in the scene, so it is created now, kept visible forever and driven
// by intensity alone.
const fxLight = new THREE.PointLight(0xffa050, 0, 300, 2);
let _fxLightI = 0;
scene.add(fxLight);

let _fxDt = 1 / 60, _shake = 0;
// NATURE: soot.js draws the fire and the smoke. The classic puffs are still counted out (every
// one of them takes numbers from the game's random stream), they are just not born.
let _mute = false;

/** 20 plain numbers, on purpose: a spawn must not allocate an options object. */
function emit(P, x, y, z, vx, vy, vz, ttl, s0, s1, r0, g0, b0, a0, r1, g1, b1, a1, drag, grav) {
  if (P.n >= P.max || _mute) return;         // full: drop it, never grow the buffer
  const i = P.n++, k3 = i * 3, k4 = i * 4, k8 = i * 8, k2 = i * 2;
  P.pos[k3] = x; P.pos[k3 + 1] = y; P.pos[k3 + 2] = z;
  P.vel[k3] = vx; P.vel[k3 + 1] = vy; P.vel[k3 + 2] = vz;
  P.tim[k2] = 0; P.tim[k2 + 1] = ttl;
  P.sz[k2] = s0; P.sz[k2 + 1] = s1;
  P.dyn[k2] = drag; P.dyn[k2 + 1] = grav;
  P.ramp[k8] = r0; P.ramp[k8 + 1] = g0; P.ramp[k8 + 2] = b0; P.ramp[k8 + 3] = a0;
  P.ramp[k8 + 4] = r1; P.ramp[k8 + 5] = g1; P.ramp[k8 + 6] = b1; P.ramp[k8 + 7] = a1;
  P.col[k4] = r0; P.col[k4 + 1] = g0; P.col[k4 + 2] = b0; P.col[k4 + 3] = a0;
  P.siz[i] = s0;
}

// move the tail into the dead slot: O(1), and the draw range stays [0, n)
function fxKill(P, i) {
  const j = --P.n;
  if (i === j) return;
  const a3 = i * 3, b3 = j * 3, a4 = i * 4, b4 = j * 4, a2 = i * 2, b2 = j * 2, a8 = i * 8, b8 = j * 8;
  for (let k = 0; k < 3; k++) { P.pos[a3 + k] = P.pos[b3 + k]; P.vel[a3 + k] = P.vel[b3 + k]; }
  for (let k = 0; k < 4; k++) P.col[a4 + k] = P.col[b4 + k];
  for (let k = 0; k < 8; k++) P.ramp[a8 + k] = P.ramp[b8 + k];
  for (let k = 0; k < 2; k++) { P.tim[a2 + k] = P.tim[b2 + k]; P.sz[a2 + k] = P.sz[b2 + k]; P.dyn[a2 + k] = P.dyn[b2 + k]; }
  P.siz[i] = P.siz[j];
}

function fxPoolStep(P, dt) {
  for (let i = P.n - 1; i >= 0; i--) {
    const k2 = i * 2;
    const e = (P.tim[k2] += dt), ttl = P.tim[k2 + 1];
    if (e >= ttl) { fxKill(P, i); continue; }
    const u = e / ttl, k3 = i * 3, k4 = i * 4, k8 = i * 8;
    const f = Math.exp(-P.dyn[k2] * dt);
    P.vel[k3] *= f;
    P.vel[k3 + 1] = P.vel[k3 + 1] * f - P.dyn[k2 + 1] * dt;
    P.vel[k3 + 2] *= f;
    P.pos[k3] += P.vel[k3] * dt;
    P.pos[k3 + 1] += P.vel[k3 + 1] * dt;
    P.pos[k3 + 2] += P.vel[k3 + 2] * dt;
    P.col[k4] = P.ramp[k8] + (P.ramp[k8 + 4] - P.ramp[k8]) * u;
    P.col[k4 + 1] = P.ramp[k8 + 1] + (P.ramp[k8 + 5] - P.ramp[k8 + 1]) * u;
    P.col[k4 + 2] = P.ramp[k8 + 2] + (P.ramp[k8 + 6] - P.ramp[k8 + 2]) * u;
    P.col[k4 + 3] = P.ramp[k8 + 3] + (P.ramp[k8 + 7] - P.ramp[k8 + 3]) * u;
    P.siz[i] = P.sz[k2] + (P.sz[k2 + 1] - P.sz[k2]) * u;
  }
  P.obj.visible = P.n > 0;
  P.geo.setDrawRange(0, P.n);
  if (P.n) {
    // updateRange as well as drawRange: the pools are swap-killed, so live particles
    // occupy [0, n) and there is no reason to re-upload the whole capacity. Without it
    // fire (320) + smoke (480) pushed ~25.6 kB every frame in which ONE particle was
    // alive, and gun tracers mean that is essentially every frame of combat.
    const a = P.geo.attributes;
    a.position.updateRange.offset = 0; a.position.updateRange.count = P.n * 3;
    a.aCol.updateRange.offset = 0; a.aCol.updateRange.count = P.n * 4;
    a.aSize.updateRange.offset = 0; a.aSize.updateRange.count = P.n;
    a.position.needsUpdate = true;
    a.aCol.needsUpdate = true;
    a.aSize.needsUpdate = true;
  }
}

// ── step 9's juice: a pooled DOM popup layer and a full-screen damage flash. ──
// Both are DOM on purpose. Floating text and a tinted veil are exactly what the
// browser is already good at: zero draw calls, crisp at any resolution, and the
// CSS grade is stacked in the same place anyway. The popups are still ANCHORED IN
// 3D — the world position is projected every frame (at order 96, after the lens
// moves), so a "+100" sits on the wreck it came from instead of floating free.
const POP_MAX = 8;            // eight kills inside one popup life is already a lot
const POP_LIFE = 1.05;
const POP_RISE = 7.0;         // world units the anchor climbs over that life
const popRoot = document.getElementById('hudFx');
const _pops = [];
for (let i = 0; i < POP_MAX; i++) {
  const el = document.createElement('div');
  el.className = 'pop';
  popRoot.appendChild(el);
  // x/y/a cache the last values WRITTEN — same dirty-check discipline as the HUD
  _pops.push({ el, alive: false, t: 0, pos: new THREE.Vector3(), x: -1e4, y: -1e4, a: -1, col: '' });
}
let _popI = 0;                // round-robin victim when every slot is busy

function popHide(q) {
  q.alive = false;
  if (q.a !== 0) { q.el.style.opacity = '0'; q.a = 0; }
}

const flashEl = document.getElementById('flash');
let _flashA = 0, _flashW = -1, _flashCol = '';

// ── step 14: wingtip vapour — the thing the game is named after ──────────────
// TWO ribbons, ONE mesh: 1 draw call, ≤88 tris. Each ribbon is a ring buffer of
// wingtip samples that is RE-BILLBOARDED every frame, so the sheet faces the lens
// however the jet is rolled — a fixed sheet in the wing plane disappears edge-on
// exactly when the bank that made it is most dramatic. Samples widen and fade as
// they age (a vortex core bleeding out) and the whole thing is gone half a second
// after the stick comes back, which is what keeps it an event rather than a fixture.
const VAP_SEG = 22;              // segments per ribbon
const VAP_NS = VAP_SEG + 1;      // samples per ribbon
const VAP_LIFE = 0.48;           // s a sample survives — §14 wants a FAST fade
const VAP_GAP = 0.022;           // s between samples (2.0→3.6 units, cruise→boost)
const VAP_W0 = 0.10, VAP_W1 = 1.30;   // half-width at the tip → fully bled out
const VAP_ALPHA = 0.46;
// Per-sample width wobble, LOW-PASSED at birth (0.55 of the last value). A vortex core
// is turbulent, and a ribbon of exactly constant width reads as a strap of plastic; an
// un-smoothed random at 2–3 units of spacing reads as a sawtooth, which is worse.
const VAP_JIT = 0.30;
// Vapour CONDENSES a little behind the tip; born at full alpha, a sub-pixel-wide
// sheet reads as a hard white wire strung off the wing. This is the fraction of the
// life spent fading in, so the ribbon peaks a few units aft and tapers into the tip.
const VAP_BIRTH = 0.15;
// The trail is laid in WORLD space and the chase cam sits only 13.8 units behind, so
// in a hard turn the oldest end sweeps straight past the lens — where a 2.6-unit-wide
// billboard fills half the frame as a flat pale slab. Fading by distance from the
// camera is the same trick the cloud layer uses for flying through a puff.
const VAP_NEAR0 = 7, VAP_NEAR1 = 19;
const VAP_TIP = [4.80, 0.10, 1.80];   // wingtip trailing corner in jetModel space
const VAP_COL = [0.88, 0.94, 1.00];   // LINEAR (a `color` attribute is never converted)
// Vapour is condensed water lit by the same key + sky as everything else, and at dusk a
// pure white ribbon was the only thing left in the frame ignoring the grade. How far the
// tint is pushed toward the light's HUE — the value is renormalised away, so the wisp
// stays bright and merely goes warm.
const VAP_TINT = 0.55;
const _vapTint = [0.88, 0.94, 1.00];
const DEV_VAPOR = QS.get('vapor') === '1';

const vapX = new Float32Array(VAP_NS * 2), vapY = new Float32Array(VAP_NS * 2);
const vapZ = new Float32Array(VAP_NS * 2), vapT = new Float32Array(VAP_NS * 2);
const vapS = new Float32Array(VAP_NS * 2);            // emission strength at birth
const vapJ = new Float32Array(VAP_NS * 2);            // width wobble, smoothed at birth
const vapHead = [0, 0], vapCount = [0, 0];
const _vapJ = [1, 1];                                 // the low-pass state, per side
const _vp1 = new THREE.Vector3();
let _vapTgt = 0, _vapWant = 0, _vapAcc = 0, _vapBank = 0, _vapClimb = 0, _vapInit = false;

/**
 * Alpha profile ACROSS the ribbon: a vortex is a tube, so a sheet that ends on a hard
 * line reads as plastic. One 4×32 gradient in an alphaMap buys soft edges for nothing
 * — three's alphamap chunk samples the GREEN channel, hence the grey fill.
 */
function vapEdgeTex() {
  const S = 32, cv = document.createElement('canvas');
  cv.width = 4; cv.height = S;
  const g = cv.getContext('2d');
  for (let i = 0; i < S; i++) {
    const v = Math.pow(Math.sin(Math.PI * (i + 0.5) / S), 1.6);
    const b = Math.round(v * 255);
    g.fillStyle = 'rgb(' + b + ',' + b + ',' + b + ')';
    g.fillRect(0, i, 4, 1);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

const vapGeo = new THREE.BufferGeometry();
const vapPosA = new Float32Array(VAP_SEG * 2 * 12);
const vapColA = new Float32Array(VAP_SEG * 2 * 16);
{
  const idxA = new Uint16Array(VAP_SEG * 2 * 6);
  const uvA = new Float32Array(VAP_SEG * 2 * 8);
  for (let q = 0; q < VAP_SEG * 2; q++) {
    const o = q * 4, k = q * 6, u = q * 8;
    idxA[k] = o; idxA[k + 1] = o + 1; idxA[k + 2] = o + 2;
    idxA[k + 3] = o; idxA[k + 4] = o + 2; idxA[k + 5] = o + 3;
    // v runs ACROSS the ribbon and never changes; the quad order below is
    // (prevA, prevB, curB, curA), i.e. edge, other edge, other edge, edge
    uvA[u] = 0.5; uvA[u + 1] = 0.0; uvA[u + 2] = 0.5; uvA[u + 3] = 1.0;
    uvA[u + 4] = 0.5; uvA[u + 5] = 1.0; uvA[u + 6] = 0.5; uvA[u + 7] = 0.0;
  }
  vapGeo.setAttribute('position', new THREE.BufferAttribute(vapPosA, 3));
  vapGeo.setAttribute('uv', new THREE.BufferAttribute(uvA, 2));
  // itemSize 4 on `color` is what turns on three's vertexAlphas — per-vertex alpha
  // without a custom shader, so the ribbon stays a plain MeshBasicMaterial
  vapGeo.setAttribute('color', new THREE.BufferAttribute(vapColA, 4));
  vapGeo.setIndex(new THREE.BufferAttribute(idxA, 1));
  vapGeo.setDrawRange(0, 0);
  vapGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
}
const vapTrail = new THREE.Mesh(vapGeo, new THREE.MeshBasicMaterial({
  vertexColors: true, transparent: true, depthWrite: false,
  alphaMap: vapEdgeTex(), side: THREE.DoubleSide, fog: false, toneMapped: false,
  // DoubleSide + transparent makes three draw the mesh TWICE (back pass then front) for
  // sort correctness — measured 2 calls / 168 tris for 42 quads. The ribbon writes no
  // depth and is a single flat sheet, so the second pass buys nothing.
  forceSinglePass: true,
}));
vapTrail.frustumCulled = false;
vapTrail.renderOrder = 2;        // with the smoke: under bars(3)/fire(4)/reticle(6)
vapTrail.visible = false;
scene.add(vapTrail);

function vapPush(side, x, y, z, str) {
  const h = vapHead[side] = (vapHead[side] + 1) % VAP_NS;
  const i = side * VAP_NS + h;
  vapX[i] = x; vapY[i] = y; vapZ[i] = z; vapT[i] = 0; vapS[i] = str;
  _vapJ[side] = _vapJ[side] * 0.55 + (1 + (Math.random() * 2 - 1) * VAP_JIT) * 0.45;
  vapJ[i] = _vapJ[side];
  if (vapCount[side] < VAP_NS) vapCount[side]++;
}

function vapClear() {
  vapCount[0] = vapCount[1] = 0;
  _vapAcc = 0; _vapTgt = 0; _vapWant = 0;
  vapGeo.setDrawRange(0, 0); vapTrail.visible = false;
}

/** Re-billboard both ribbons and pack the live quads into the front of the buffer. */
function vapDraw() {
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  // key + sky fill, renormalised on the brightest channel so only the HUE survives
  const sc = sunLight.color, hc = hemiLight.color;
  let tr = 0.62 * sc.r + 0.38 * hc.r, tg = 0.62 * sc.g + 0.38 * hc.g,
      tb = 0.62 * sc.b + 0.38 * hc.b;
  const tk = VAP_TINT / Math.max(tr, tg, tb, 1e-4);
  _vapTint[0] = VAP_COL[0] * (1 - VAP_TINT + tr * tk);
  _vapTint[1] = VAP_COL[1] * (1 - VAP_TINT + tg * tk);
  _vapTint[2] = VAP_COL[2] * (1 - VAP_TINT + tb * tk);
  let q = 0;
  for (let s = 0; s < 2; s++) {
    const base = s * VAP_NS, h = vapHead[s], c = vapCount[s];
    if (c < 2) continue;
    let pax = 0, pay = 0, paz = 0, pbx = 0, pby = 0, pbz = 0, pa = 0;
    for (let j = 0; j < c; j++) {
      const i = base + (h - j + VAP_NS) % VAP_NS;
      const x = vapX[i], y = vapY[i], z = vapZ[i];
      // central difference along the ribbon, so neighbouring quads SHARE an edge —
      // a per-segment side vector zig-zags visibly wherever the arc tightens
      const ip = base + (h - (j > 0 ? j - 1 : 0) + VAP_NS) % VAP_NS;
      const iq = base + (h - (j + 1 < c ? j + 1 : c - 1) + VAP_NS) % VAP_NS;
      const tx = vapX[ip] - vapX[iq], ty = vapY[ip] - vapY[iq], tz = vapZ[ip] - vapZ[iq];
      const vx = x - cx, vy = y - cy, vz = z - cz;
      let sx = ty * vz - tz * vy, sy = tz * vx - tx * vz, sz = tx * vy - ty * vx;
      const sl = Math.sqrt(sx * sx + sy * sy + sz * sz);
      if (sl > 1e-5) { const k = 1 / sl; sx *= k; sy *= k; sz *= k; }
      else { sx = 1; sy = 0; sz = 0; }
      const u = clamp01(vapT[i] / VAP_LIFE);
      const w = (VAP_W0 + (VAP_W1 - VAP_W0) * u) * vapJ[i];
      const dc = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const a = vapS[i] * VAP_ALPHA * (1 - u) * (1 - u * 0.45) * clamp01(u / VAP_BIRTH)
              * clamp01((dc - VAP_NEAR0) / (VAP_NEAR1 - VAP_NEAR0));
      const ax = x + sx * w, ay = y + sy * w, az = z + sz * w;
      const bx = x - sx * w, by = y - sy * w, bz = z - sz * w;
      // Skip quads that are invisible at BOTH ends. This is not micro-optimisation: the
      // near-lens fade leaves the widest quads (2.6 units, a few units from the lens)
      // covering a big slice of the frame at alpha 0, and an alpha-0 fragment still costs
      // a full shade + blend.
      if (j > 0 && (pa > 0.004 || a > 0.004)) {
        const o = q * 12, ck = q * 16;
        vapPosA[o] = pax; vapPosA[o + 1] = pay; vapPosA[o + 2] = paz;
        vapPosA[o + 3] = pbx; vapPosA[o + 4] = pby; vapPosA[o + 5] = pbz;
        vapPosA[o + 6] = bx; vapPosA[o + 7] = by; vapPosA[o + 8] = bz;
        vapPosA[o + 9] = ax; vapPosA[o + 10] = ay; vapPosA[o + 11] = az;
        for (let v = 0; v < 4; v++) {
          vapColA[ck + v * 4] = _vapTint[0]; vapColA[ck + v * 4 + 1] = _vapTint[1];
          vapColA[ck + v * 4 + 2] = _vapTint[2];
          vapColA[ck + v * 4 + 3] = v < 2 ? pa : a;
        }
        q++;
      }
      pax = ax; pay = ay; paz = az; pbx = bx; pby = by; pbz = bz; pa = a;
    }
  }
  vapTrail.visible = q > 0;
  vapGeo.setDrawRange(0, q * 6);
  if (q) {
    vapGeo.attributes.position.needsUpdate = true;
    vapGeo.attributes.color.needsUpdate = true;
  }
}

/** Age, trim, sample, redraw. Ages run on SCALED dt, so slow-mo stretches the wisp. */
function vapStep(dt) {
  for (let s = 0; s < 2; s++) {
    const base = s * VAP_NS, h = vapHead[s];
    let c = vapCount[s];
    for (let j = 0; j < c; j++) vapT[base + (h - j + VAP_NS) % VAP_NS] += dt;
    // ages increase monotonically toward the tail, so trimming from the end is exact
    while (c > 0 && vapT[base + (h - (c - 1) + VAP_NS) % VAP_NS] >= VAP_LIFE) c--;
    vapCount[s] = c;
  }
  _vapWant = damp(_vapWant, _vapTgt, _vapTgt > _vapWant ? 13 : 7, dt);
  if (_vapWant > 0.03) {
    _vapAcc += dt;
    if (_vapAcc >= VAP_GAP) {
      // ONE sample per tick, never a catch-up loop: the jet does not move between two
      // pushes in the same frame, so a second sample lands on top of the first and
      // gives that segment a zero-length tangent (and a garbage side vector)
      _vapAcc = _vapAcc > VAP_GAP * 2 ? 0 : _vapAcc - VAP_GAP;
      for (let s = 0; s < 2; s++) {
        _vp1.set(s ? -VAP_TIP[0] : VAP_TIP[0], VAP_TIP[1], VAP_TIP[2]);
        G.player.model.localToWorld(_vp1);      // FLIGHT already updated the matrices
        vapPush(s, _vp1.x, _vp1.y, _vp1.z, _vapWant);
      }
    }
  } else _vapAcc = 0;
  vapDraw();
}

const FX = {
  /** §6 — particle burst + flash + light. opts.water swaps fire for spray. */
  explosion(pos, scale = 1, opts = {}) {
    const s = scale, x = pos.x, y = pos.y, z = pos.z;
    const water = !!opts.water;
    // the flash: one huge short-lived core, which is what sells the first frame
    emit(fxFire, x, y, z, 0, 0, 0, 0.13, 4.0 * s, 13 * s,
      1, 0.96, 0.86, 0.58, 1, 0.68, 0.30, 0, 3, 0);
    const nBall = Math.round(18 * s), nSpark = Math.round(13 * s), nSmoke = Math.round(13 * s);
    if (late.burst) { late.burst(x, y, z, s, water); _mute = true; }
    for (let i = 0; i < nBall; i++) {
      const a = Math.random() * Math.PI * 2, b = Math.acos(rand(-1, 1)), v = rand(8, 26) * s;
      const sv = Math.sin(b), dx = Math.cos(a) * sv, dy = Math.cos(b), dz = Math.sin(a) * sv;
      // Additive: alpha stays LOW because 18 of these overlap. At 0.95 they stacked
      // into one clipped white disc — the structure of a fireball is the point.
      const o = rand(0.4, 2.0) * s;
      emit(fxFire, x + dx * o, y + dy * o, z + dz * o,
        dx * v, dy * v * 0.85 + 2 * s, dz * v,
        rand(0.30, 0.72), rand(1.6, 3.0) * s, rand(5.5, 9.5) * s,
        water ? 0.72 : 1, water ? 0.88 : 0.80, water ? 1 : 0.42, 0.34,
        water ? 0.34 : 0.75, water ? 0.46 : 0.16, water ? 0.54 : 0.03, 0,
        2.4, -2);
    }
    _mute = false;
    for (let i = 0; i < nSpark; i++) {
      const a = Math.random() * Math.PI * 2, b = Math.acos(rand(-1, 1)), v = rand(22, 52) * s;
      const sv = Math.sin(b);
      emit(fxFire, x, y, z,
        Math.cos(a) * sv * v, Math.cos(b) * v + (water ? 16 * s : 0), Math.sin(a) * sv * v,
        rand(0.34, 0.95), rand(0.7, 1.5) * s, 0.25 * s,
        1, water ? 1 : 0.92, water ? 1 : 0.62, 1, 1, water ? 0.9 : 0.36, water ? 1 : 0.10, 0,
        1.1, 24);
    }
    _mute = !!late.burst;
    for (let i = 0; i < nSmoke; i++) {
      const a = Math.random() * Math.PI * 2, v = rand(4, 14) * s;
      // sooty and DARK: a pale cloud in front of an additive fireball just mutes it.
      // Offsets are WIDE and the end size modest — co-located giant puffs composited
      // into one perfectly round ball instead of a billowing cloud.
      const g0 = rand(0.19, 0.31);
      emit(fxSmoke, x + rand(-2.5, 2.5) * s, y + rand(-2, 2.5) * s, z + rand(-2.5, 2.5) * s,
        Math.cos(a) * v, rand(1, 7) * s, Math.sin(a) * v,
        rand(0.9, 1.9), rand(2.4, 4.2) * s, rand(7, 12) * s,
        water ? 0.80 : g0 + 0.06, water ? 0.86 : g0 + 0.05, water ? 0.90 : g0 + 0.05, water ? 0.62 : 0.78,
        water ? 0.62 : 0.10, water ? 0.68 : 0.10, water ? 0.74 : 0.11, 0,
        1.7, water ? 7 : -1.2);
    }
    _mute = false;
    // …and the light: intensity only, so no shader in the scene recompiles.
    // decay 2 means candela / r², so this is ~2.4 at 25 units for a missile hit.
    _fxLightI = Math.max(_fxLightI, 1500 * s * s);
    fxLight.position.set(x, y, z);
    fxLight.color.setRGB(water ? 0.72 : 1, water ? 0.86 : 0.63, water ? 1 : 0.28);
  },

  /** §6 — the stab of flame off a rail or a gun muzzle. dir is normalized. */
  muzzleFlash(pos, dir) {
    const x = pos.x, y = pos.y, z = pos.z;
    emit(fxFire, x, y, z, dir.x * 26, dir.y * 26, dir.z * 26, 0.10,
      2.6, 5.2, 1, 0.95, 0.76, 0.95, 1, 0.62, 0.22, 0, 4, 0);
    for (let i = 0; i < 5; i++) {
      const v = rand(16, 46);
      emit(fxFire, x, y, z,
        dir.x * v + rand(-7, 7), dir.y * v + rand(-7, 7), dir.z * v + rand(-7, 7),
        rand(0.10, 0.26), rand(0.5, 1.1), 0.2,
        1, 0.90, 0.60, 1, 1, 0.44, 0.12, 0, 2.2, 10);
    }
    emit(fxSmoke, x, y, z, dir.x * 9, dir.y * 9 + 1, dir.z * 9, 0.75,
      1.6, 6.5, 0.52, 0.52, 0.53, 0.50, 0.34, 0.34, 0.36, 0, 2.2, -0.8);
  },

  /** §6 — 0..1, additive, decays on real time. */
  shake(amount) { _shake = clamp01(_shake + amount); },

  /**
   * §6 — full-screen CSS flash on taking damage. Peaks, never accumulates: the
   * cannon lands 13 rounds a second and a flash that added up would white out the
   * screen for the whole burst.
   */
  flash(color = '#f00', alpha = 0.5) {
    if (color !== _flashCol) { flashEl.style.backgroundColor = color; _flashCol = color; }
    if (alpha > _flashA) _flashA = clamp01(alpha);
  },

  /** §6 — floating text anchored to a WORLD point ('+100' off a kill). */
  popup(text, worldPos, color = '#9f8') {
    let q = null;
    for (let i = 0; i < POP_MAX; i++) if (!_pops[i].alive) { q = _pops[i]; break; }
    if (!q) { q = _pops[_popI]; _popI = (_popI + 1) % POP_MAX; }
    q.alive = true; q.t = 0;
    q.pos.copy(worldPos);
    q.el.textContent = text;
    if (color !== q.col) { q.el.style.color = color; q.col = color; }
    q.a = -1; q.x = -1e4;                      // force the first transform write
  },

  /**
   * §6 — wingtip vapour gate. Sets the TARGET; vapStep damps toward it (fast in,
   * faster out) so any caller can hold it on without owning the smoothing. Accepts a
   * boolean or a 0..1 intensity — the 'vapor' system feeds it the g-load.
   */
  vaporTrail(on) { _vapTgt = on === true ? 1 : (on ? clamp01(+on) : 0); },

  /** Wipe every effect. Step 9's restart must not inherit the last run's smoke. */
  clear() {
    if (late.crashClear) late.crashClear();
    vapClear();                                // …or the last run's vapour, which
    fxFire.n = 0; fxSmoke.n = 0;               // would streak across a teleport
    fxFire.geo.setDrawRange(0, 0); fxSmoke.geo.setDrawRange(0, 0);
    fxFire.obj.visible = false; fxSmoke.obj.visible = false;
    _fxLightI = 0; fxLight.intensity = 0; _shake = 0;
    _flashA = 0;
    if (_flashW !== 0) { flashEl.style.opacity = '0'; _flashW = 0; }
    for (let i = 0; i < POP_MAX; i++) popHide(_pops[i]);
  },

  /**
   * §6 — emit a trail for a moving object. Config rides ON the object so one
   * implementation serves missiles now and enemy missiles / debris later:
   *   o.pos (required), o.prev (optional, spaces puffs along the segment),
   *   o.trailAcc, o.trailRate (puffs/sec), o.trailSize, o.trailHot (0..1 flame),
   *   o.burn (NATURE: it is on fire, not a rocket: thick black smoke instead).
   */
  smokeTrail(o) {
    if (o.burn && late.burnTrail) late.burnTrail(o);
    const rate = o.trailRate || 40, sc = o.trailSize || 1;
    o.trailAcc = (o.trailAcc || 0) + _fxDt * rate;
    let n = Math.floor(o.trailAcc);
    if (n <= 0) return;
    o.trailAcc -= n;
    if (n > 6) n = 6;                        // a frame spike must not stall on emits
    _mute = !!(o.burn && late.burnTrail);    // (that was its smoke, just now)
    const p = o.pos, q = o.prev || o.pos;
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      const x = q.x + (p.x - q.x) * f, y = q.y + (p.y - q.y) * f, z = q.z + (p.z - q.z) * f;
      // deliberately tight: a plume wide enough to read at 40 units swallows the
      // missile whole, and a rocket trail at 300 u/s is a thin line anyway
      const g0 = rand(0.30, 0.44);
      emit(fxSmoke, x, y, z, rand(-1.6, 1.6), rand(0.4, 2.6), rand(-1.6, 1.6),
        rand(0.80, 1.15), 0.50 * sc, rand(2.4, 3.8) * sc,
        g0 + 0.30, g0 + 0.29, g0 + 0.28, 0.70,       // bright and dense at the nozzle…
        g0 - 0.14, g0 - 0.14, g0 - 0.13, 0, 1.5, -0.9);   // …thinning to grey behind
      if (o.trailHot) emit(fxFire, x, y, z, 0, 0, 0, 0.13,
        1.5 * sc * o.trailHot, 0.25 * sc, 1, 0.84, 0.46, 0.9, 1, 0.36, 0.08, 0, 0, 0);
    }
    _mute = false;
  },

  /** Advance every pool. Exposed so the dev seeder can age FX before frame 1. */
  step(dt, rdt) {
    _fxDt = dt;
    fxPoolStep(fxFire, dt);
    fxPoolStep(fxSmoke, dt);
    _fxLightI = _fxLightI > 0.5 ? damp(_fxLightI, 0, 7.5, dt) : 0;
    fxLight.intensity = _fxLightI;
    _shake = _shake > 0.001 ? damp(_shake, 0, 4.6, rdt) : 0;
    // the damage flash decays on REAL time, and in 1% steps so a fade is ~40 style
    // writes instead of one per frame forever
    if (_flashA > 0) {
      _flashA = _flashA > 0.005 ? damp(_flashA, 0, 9.0, rdt) : 0;
      const w = Math.round(_flashA * 100);
      if (w !== _flashW) { flashEl.style.opacity = (w * 0.01).toFixed(2); _flashW = w; }
    }
    // world-unit point size -> device pixels, and the FOV moves with the boost
    const uProj = (renderer.domElement.height * 0.5) / Math.tan(camera.fov * 0.5 * Math.PI / 180);
    fxFire.mat.uniforms.uProj.value = uProj;
    fxSmoke.mat.uniforms.uProj.value = uProj;
  },
};

registerSystem('effects', 80, (dt, t, rdt) => FX.step(dt, rdt), { always: true });

// ── wingtip vapour: decide, then draw ────────────────────────────────────────
// G-LOAD, not stick position: level flight is 1 g and a 60° bank is 2, so the load
// alone already means "hard turn". Rates are added because a snatched pull makes
// vapour before the bank has developed at all, and the afterburner scales it because
// the same angle of attack at 165 kt is doing far more work to the air.
registerSystem('vapor', 81, (dt, t, rdt) => {
  if (!_vapInit) { _vapInit = true; if (DEV_VAPOR) devSeedVapor(); }
  if (G.state !== 'playing') {
    // pause holds the sheet exactly where it is, like every other pooled visual;
    // menu/death/launch wipe it so a teleport cannot leave a streak across the map
    if (G.state !== 'paused') vapClear();
    return;
  }
  const p = G.player;
  const gl = 1 / Math.max(Math.cos(p.bank), 0.30);
  const idt = 1 / Math.max(dt, 1e-4);
  const rr = Math.abs(p.bank - _vapBank) * idt; _vapBank = p.bank;
  const pr = Math.abs(p.climb - _vapClimb) * idt; _vapClimb = p.climb;
  let str = clamp01((gl - 1.34) / 0.60)           // ≈46° of bank before anything shows
          + clamp01((pr - 0.85) / 1.90) * 0.80
          + clamp01((rr - 2.20) / 3.60) * 0.55;
  str = clamp01(str) * (0.58 + 0.42 * p.boost01);
  if (DEV_VAPOR) str = 1;                         // ?vapor=1 holds it on, like ?guns=1
  FX.vaporTrail(str);
  vapStep(dt);
}, { always: true });

// Screenshot-only: headless Chrome renders ~frame 1, so the only way a shot shows a
// ribbon is to hand-fly the turn that made it. Walks the jet BACKWARDS along the arc
// it would have flown and replays it forwards, sampling the tips. The two walks are
// exact inverses (rotate-then-translate reversed is translate-then-rotate), so the jet
// lands back on its own start pose; then the chase cam is snapped onto the banked
// attitude with the rdt=10 damping trick step 12 introduced for ?ter=.
function devSeedVapor() {
  const p = G.player, SUB = 0.024, N = 30;
  p.bank = MAX_BANK * 0.96;                       // §2: the public attitude field
  p.turn01 = 1; p.model.rotation.z = -p.bank;
  _vapTgt = 1; _vapWant = 1;
  const dy = Math.sin(p.bank) * TURN_RATE * SUB;
  for (let s = 0; s < N; s++) {
    p.forward(_vp1);
    p.root.position.addScaledVector(_vp1, -p.speed * SUB);
    p.root.rotation.y += dy;
  }
  for (let s = 0; s < N; s++) {
    p.root.rotation.y -= dy;
    p.forward(_vp1);
    p.root.position.addScaledVector(_vp1, p.speed * SUB);
    p.root.updateMatrixWorld(true);
    vapStep(SUB);
  }
  for (const sys of SYSTEMS) if (sys.name === 'camera' || sys.name === 'sky') sys.update(0, G.time, 10);
}

// Popups project at 96 — AFTER the camera (90) and the shake (91) — for exactly
// the reason step 4 documented for a DOM reticle: the lens is rewritten at 90, so
// anything screen-space computed before that is a frame behind the world it is
// pinned to. Lives on real time, so pause freezes the labels with the world.
registerSystem('popups', 96, (dt, t, rdt) => {
  if (G.state === 'paused') return;
  // Cockpit only: Vector3.project reads camera.matrixWorldInverse, which still holds
  // last frame's rotation here (lookAt refreshes the matrix BEFORE writing the new
  // quaternion; the roll and the shake at 91 are never folded in). From the seat the
  // gun line IS screen centre, so a one-frame lag makes the pipper visibly wander off
  // it in turns. Chase has the same lag and is deliberately left exactly as it was.
  if (_ckOn) camera.updateMatrixWorld();
  const W = innerWidth, H = innerHeight;
  for (let i = 0; i < POP_MAX; i++) {
    const q = _pops[i];
    if (!q.alive) continue;
    q.t += rdt;
    if (q.t >= POP_LIFE) { popHide(q); continue; }
    const u = q.t / POP_LIFE;
    _v1.copy(q.pos);
    _v1.y += POP_RISE * u;                     // the ANCHOR rises, not the div: the
    _v1.project(camera);                       // drift stays correct at any range
    if (_v1.z > 1 || _v1.x < -1.25 || _v1.x > 1.25 || _v1.y < -1.25 || _v1.y > 1.25) {
      if (q.a !== 0) { q.el.style.opacity = '0'; q.a = 0; }
      continue;
    }
    const x = Math.round((_v1.x * 0.5 + 0.5) * W), y = Math.round((0.5 - _v1.y * 0.5) * H);
    if (x !== q.x || y !== q.y || u < 0.18) {
      const s = 1 + 0.42 * (1 - smoothstep(0, 0.16, u));      // a punch on the way in
      q.el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) translate(-50%,-50%) scale('
        + s.toFixed(2) + ')';
      q.x = x; q.y = y;
    }
    const a = Math.min(clamp01(u / 0.08), clamp01((1 - u) / 0.34));
    if (Math.abs(a - q.a) > 0.02) { q.el.style.opacity = a.toFixed(2); q.a = a; }
  }
}, { always: true });

// Lens shake, applied AFTER the chase cam so it cannot fight the follow damping —
// and as pure rotation, because lookAt() rewrites the camera's rotation every frame
// while position would integrate the jitter into real drift.
registerSystem('camshake', 91, (dt, t, rdt) => {
  if (_shake <= 0.001) return;
  const a = _shake * _shake * SHAKE_AMP, r = G.realTime;
  camera.rotateX(a * (Math.sin(r * 47.3) * 0.6 + Math.sin(r * 23.1) * 0.4));
  camera.rotateY(a * (Math.sin(r * 41.7 + 1.7) * 0.6 + Math.sin(r * 19.3) * 0.4));
  camera.rotateZ(a * 0.7 * Math.sin(r * 31.9 + 0.5));
}, { always: true });

export {
  FX,
  POP_LIFE,
  POP_MAX,
  VAP_GAP,
  VAP_LIFE,
  VAP_SEG,
  _pops,
  fxFire,
  fxSmoke,
  vapClear,
  vapCount,
  vapDraw,
  vapS,
  vapStep,
  vapT,
  vapTrail,
};
