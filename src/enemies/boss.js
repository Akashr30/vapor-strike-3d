// VAPOR STRIKE — src/enemies/boss.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, addTarget, nextId, registerSystem, removeTarget } from '../core/boot.js';
import { clamp, clamp01, damp, lerp, rand } from '../core/math.js';
import { bossIndex, bossUV } from '../core/geometry.js';
import { scene } from '../render/renderer.js';
import { seaHeight } from '../world/ocean.js';
import { _h } from '../entities/su57/shared.js';
import { bakeAO, finGeom, loft, mergeGeos, nozzleGeom, plateGeom, stations } from '../entities/su57/geometry.js';
import { faceQuat } from './enemies.js';
import { isBossWave } from './waves.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get BOSS_BAR_Y() { return BOSS_BAR_Y; },
  get spawnBoss() { return spawnBoss; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: BOSS — the wave-5 bomber  (order 45)
// Every fifth wave startWave() calls spawnBoss(). A blended-wing heavy, ~114 units
// nose-to-tail on a 148-unit span — 10× the player jet, so it reads as a wall of
// aluminium rather than as "a big plane".
//
// Each turret is a Targetable (§5) in G.targets exactly like a bandit, so SPACE
// cycling, missile homing, radar, collisions and scoring all work with ZERO
// special-casing elsewhere. Two structural decisions worth knowing before editing:
//  1. THE HULL IS SPLIT INTO PARTS, each its own mesh with a remembered home
//     transform — that is what makes the break-up real (a chunk IS the part,
//     re-parented and flown as a free body; nothing is cloned per frame).
//  2. THE AIRFRAME IS POOLED, so wave 10's bomber is wave 5's re-assembled.
// ══════════════════════════════════════════════════════════════
// Close, on purpose: a boss you first meet as a dot in the haze is not an entrance, so
// it arrives inside knife range and then opens out to STANDOFF.
const BOSS_SPAWN_DIST = 260;
// Above you, but only just — the chase cam's axis sits ~13.5° BELOW the flight path, so
// every unit of altitude offset costs frame. At 26 the hull centre lands NDC y≈0.51 at
// standoff; at the old 78 it was off the top of the window inside 200 units.
const BOSS_ALT_OFF  = 26;
const BOSS_STANDOFF = 300;     // radius of the slow arc it flies around the player
const BOSS_TURN     = 0.17;    // rad/s — a bomber commits; you can always out-turn it
const BOSS_SPEED_0  = 44, BOSS_SPEED_1 = 60;   // cruise INSIDE standoff; see bossFly()
const BOSS_LEASH    = 1200;    // past this it is recycled ahead of the nose — never escapes
const BOSS_CORE_R   = 13;      // hull contact sphere: matches the visible fuselage, not the span
const BOSS_HULL_DMG = 12, BOSS_HULL_GAP = 2.0;
const WARN_BOSS_HULL = 'HULL   CONTACT';
const BOSS_BAR_Y    = 11.0;    // hardpoint bars clear the turret housing
const BOSS_DIE_T    = 2.15;    // §7: the break-up is staggered over ~2 s
const BOSS_BONUS    = 2500;    // + 300 per wave — the big payoff for the whole fight

// Design units → world units, applied ONCE when the geometry is built, so every
// number OUTSIDE the tables below (hitboxes, hull radius, bar height, ranges) is
// honest world units with no hidden multiplier. MEASURED: this puts a 148-unit span
// at 312 px across a 1280 frame from 275 units out — wider on screen than the
// player's own jet, which is the whole point of "huge".
const BOSS_K = 1.55;

const HP_R     = 10.0;         // generous, like every other hitbox in the game
// Per hardpoint, wave 5 → wave 20. MEASURED against the player's own numbers: at 120
// that is 2 missiles (MSL_DMG 60) or ~17 cannon hits each, so stripping all six is a
// 30–45 s engagement instead of the 10 s six one-shot kills gave. A boss has to
// outlast a salvo.
const HP_HP_0  = 120, HP_HP_1 = 200;
const HP_SCORE = 400;

// Turret fire control gets its OWN governor. Step 8's EG_FIRING_MAX caps how many
// BANDITS may shoot at once, and six turrets borrowing that budget would have
// silenced the escorts on wave 10+ instead of adding to them.
// MEASURED, and this is the fairness number of the section: with RPS 7 and a 4.4 s
// cooldown the bomber alone put ~8 rounds/s in the air (two turrets always mid-burst
// under the cap) for ~1.9 hull/s — a full bandit wave's worth of volume from the only
// enemy on the map, which drained a hull inside one fight. At 5 rps / 5.8 s it is
// ~1.1 hull/s, MEASURED against a weaving player: a 40 s fight costs about 45 of the
// 100 hull, and stripping all six turrets on missiles alone takes ~50 s — so the boss
// can kill you if you fly it badly, and cannot if you use the cannon too.
const BT_SPOOL = 0.80, BT_BURST = 0.78, BT_RPS = 5;
const BT_COOL_0 = 5.8, BT_COOL_1 = 4.0;
const BT_RANGE = 540, BT_MIN = 34;
const BT_FIRING_MAX = 2;
const BT_YAW_RATE = 2.2;       // rad/s the housing slews — visible tracking, not a snap

const CHUNK_G = 21;            // gravity on a detached chunk
const CHUNK_LIFE = 8.0;

// Break-up schedule: [t, localX, localY, localZ, scale] — anchors in DESIGN units
// (× BOSS_K at use). Walked in order, so the blasts march down the hull instead of
// all going off amidships.
// Scales are large because the airframe is: a 1.5 fireball on a 148-unit wing reads
// as a spark, not as an engine letting go.
const BOSS_BLASTS = [
  [0.00,   0.0,  2.4, -14.0, 2.2],
  [0.20, -18.0,  1.0,   4.0, 2.5],
  [0.40,  20.0,  1.0,   6.0, 2.4],
  [0.60,   0.0,  1.6,  18.0, 2.8],
  [0.84, -32.0,  0.2,  14.0, 2.1],
  [1.08,  33.0,  0.2,  15.0, 2.1],
  [1.34,   0.0,  3.0, -30.0, 2.4],
  [1.62, -10.0, -2.0,  22.0, 2.9],
  [1.90,  11.0, -2.0,  -4.0, 3.2],
];

// Turret mounts, in hull-local DESIGN units (× BOSS_K at build). Spread over the
// whole span on purpose: you
// have to fly the length of the bomber to strip it, which turns the boss into a
// circuit instead of one firing solution.
const BOSS_TURRETS = [
  [  0.0, 3.4, -16.0],
  [-17.0, 2.5,   2.0],
  [ 17.0, 2.5,   2.0],
  [-33.0, 0.9,  15.0],
  [ 33.0, 0.9,  15.0],
  [  0.0, 3.6,  17.0],
];

// dev: ?boss=N parks the bomber N units dead ahead before frame 1 (headless Chrome
// renders ~frame 1, so this is the only way to photograph it at a chosen range) and
// ?bossdmg=1 strips three turrets and chews the rest, so the bars and the bare
// mounts are in the shot. Screenshot only.
const DEV_BOSS = Math.max(0, parseFloat(QS.get('boss') || '0') || 0);
const DEV_BOSSDMG = QS.get('bossdmg') === '1';

// dedicated scratch: orders 20/32/40 hold _v1.._v6 and step 8 holds _ewA.._ewF
// mid-frame, so this section never borrows either set
const _bsA = new THREE.Vector3(), _bsB = new THREE.Vector3(), _bsC = new THREE.Vector3();
const _bsD = new THREE.Vector3(), _bsE = new THREE.Vector3();
const _bsQ = new THREE.Quaternion();
const _bsBoom = { water: true };          // FX.explosion opts for a chunk hitting the sea
// A proxy "shooter", so a turret can go through step 8's fireEnemyRound() verbatim:
// the lead, the wave-scaled world-space scatter, the per-burst bias, the muzzle spit,
// the pooled ribbon and the already-registered projectile spec all come for free.
const _bpRoot = new THREE.Object3D();
const _bpE = { root: _bpRoot, biasX: 0, biasY: 0, biasZ: 0 };

// `var`, not let/const: startWave() can reach spawnBoss() from MODULE scope (the
// ?spawn=N seeder in the ENEMIES section runs before this section is evaluated) and
// a function declaration hoists while a const does not. An undefined var is falsy,
// so an early call parks itself in _bossPending and is replayed at the end here.
// …and DELIBERATELY WITHOUT INITIALISERS. `var _bossPending = 0` here would run when
// this section is evaluated — i.e. AFTER the early call already stashed a wave in it —
// and silently throw the pending boss away. A bare var is hoisted as undefined and
// then only ever written by the code below. (Cost me one screenshot: ?spawn=4&wave=5
// produced four bandits and no bomber.)
var _bossInit, _bossPending, _bossRig;

const bossChunks = [];         // detached parts still falling
const _chunkPool = [];         // pooled chunk records — the meshes are the hull's own

// ── procedural hull plating: one tiling atlas, mapped in model units so the panel
//    grid is the same size on the wing as on the nose. ──
function makeBossHullTexture() {
  const S = 512;
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d');
  // Darkened ~35% from the original sheet. A hostile heavy bomber cannot be the
  // LIGHTEST object on screen — a near-white hull over a pale plate grid read as
  // hospital linoleum and inverted the whole value structure of the frame.
  g.fillStyle = '#4d5459'; g.fillRect(0, 0, S, S);

  // big plates in a few close tones — a bomber is panels, not camo
  const N = 8, cs = S / N;
  const TONES = ['#454b50', '#5b6167', '#4e5459', '#636a70', '#3f4449', '#545a60'];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    g.fillStyle = TONES[(_h(i, j, 61) * TONES.length) | 0];
    g.fillRect(i * cs, j * cs, cs + 1, cs + 1);
  }
  // sub-panels, so the grid does not read as a chessboard
  for (let k = 0; k < 90; k++) {
    const i = (_h(k, 1, 62) * N) | 0, j = (_h(k, 2, 63) * N) | 0;
    const w = cs * (0.3 + _h(k, 3, 64) * 0.6), hh = cs * (0.28 + _h(k, 4, 65) * 0.5);
    g.fillStyle = TONES[(_h(k, 5, 66) * TONES.length) | 0];
    g.globalAlpha = 0.55 + _h(k, 6, 67) * 0.45;
    g.fillRect(i * cs + _h(k, 7, 68) * (cs - w), j * cs + _h(k, 8, 69) * (cs - hh), w, hh);
  }
  g.globalAlpha = 1;
  // panel lines on the plate grid. Drawn on the tile boundary too, so the atlas wraps.
  g.strokeStyle = 'rgba(22,27,32,0.62)'; g.lineWidth = Math.max(1, S * 0.0035);
  for (let i = 0; i <= N; i++) {
    g.beginPath(); g.moveTo(i * cs, 0); g.lineTo(i * cs, S); g.stroke();
    g.beginPath(); g.moveTo(0, i * cs); g.lineTo(S, i * cs); g.stroke();
  }
  // rivet runs down every seam — the detail that sells scale from 300 units out
  g.fillStyle = 'rgba(30,36,42,0.44)';
  const rs = cs / 9;
  for (let i = 0; i <= N; i++) for (let k = 0; k < N * 9; k++) {
    g.fillRect(i * cs - 1, k * rs, 2, 2);
    g.fillRect(k * rs, i * cs - 1, 2, 2);
  }
  // hazard chevrons on ONE plate, in a dark stencil red. Five bright plates on a
  // tiling atlas put wide red stripes across the WING, which is not where a bay-door
  // hazard marking belongs; at this density it reads as a stencil near the bays instead.
  for (const m of [[2, 5]]) {
    g.save();
    g.beginPath(); g.rect(m[0] * cs, m[1] * cs, cs, cs); g.clip();
    g.fillStyle = '#5e1c18';
    for (let k = -2; k < 10; k++) {
      const x0 = m[0] * cs + k * cs * 0.2, y0 = m[1] * cs;
      g.beginPath();
      g.moveTo(x0, y0); g.lineTo(x0 + cs * 0.1, y0);
      g.lineTo(x0 + cs * 0.3, y0 + cs); g.lineTo(x0 + cs * 0.2, y0 + cs);
      g.closePath(); g.fill();
    }
    g.restore();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

const bossMats = {
  // 0x9aa4a8 over a plate sheet that is itself ~35% darker than it was: in the game's
  // blue-grey palette, and darker than the sky so the silhouette reads as a mass rather
  // than as bright tile — while still showing its plating instead of going to silhouette.
  hull: new THREE.MeshStandardMaterial({
    map: makeBossHullTexture(), color: 0x9aa4a8, vertexColors: true,
    roughness: 0.78, metalness: 0.20, flatShading: true,
  }),
  // turrets are DARKER than the hull — near-black gunmetal, with the red confined to a
  // thin trim band at the barrel mount (see the vertex-colour pass in buildBossRig).
  // The old dusty maroon was a fifth unrelated colour on one object.
  turret: new THREE.MeshStandardMaterial({
    color: 0x2d3338, vertexColors: true, roughness: 0.62, metalness: 0.34, flatShading: true,
  }),
  glass: new THREE.MeshStandardMaterial({
    color: 0x2a1418, roughness: 0.10, metalness: 0.5, transparent: true, opacity: 0.76,
    emissive: 0x2a1418, emissiveIntensity: 0.5,
  }),
  glow: new THREE.MeshBasicMaterial({ color: 0xff6a22 }),
};

const BOSS_UVK = 1 / 17;       // one 512px plate atlas every 17 model units

// planform half-outlines, (x, z) with the nose at −Z — the same authoring
// convention as PLAN_HALF, split at x≈12.4 so the wings can come off
const BOSS_CORE_PLAN = [
  [0.0, -38.0], [3.2, -35.4], [6.4, -30.4], [8.8, -23.6], [10.6, -15.6],
  [12.2, -7.0], [13.4, 2.0], [14.2, 11.0], [13.4, 20.0], [11.2, 27.0],
  [7.0, 32.4], [0.0, 35.4],
];
const BOSS_WING_PLAN = [
  [12.4, -4.0], [17.0, 0.0], [30.0, 11.0], [40.0, 19.0], [47.6, 25.4],
  [48.0, 30.0], [40.0, 29.6], [28.0, 27.0], [17.0, 24.0], [12.4, 20.0],
];
// nacelle stations [z, yCentre, halfWidth, up, down] — four engines in a row
const BOSS_NAC_ST = [
  [4.0, -2.0, 2.1, 1.5, 1.7], [10.0, -2.5, 2.9, 2.1, 2.4],
  [19.0, -2.5, 2.8, 2.0, 2.3], [26.0, -2.4, 2.4, 1.7, 2.0],
];
const BOSS_NAC_X = [-13.6, -6.2, 6.2, 13.6];
// dorsal spine, blending the canopy shoulder back into the tail
const BOSS_SPINE_ST = [
  [-32.0, 1.2, 1.6, 1.0, 1.2], [-26.0, 1.8, 2.8, 1.9, 2.0], [-16.0, 2.0, 3.4, 2.0, 2.2],
  [-4.0, 1.9, 3.6, 1.9, 2.2], [10.0, 1.7, 3.2, 1.6, 2.0], [24.0, 1.4, 2.2, 1.1, 1.6],
];
const BOSS_CANOPY_ST = [
  [-33.0, 3.0, 1.2, 0.7, 0.8], [-30.0, 3.2, 2.2, 1.5, 1.0],
  [-25.0, 3.4, 2.6, 1.7, 1.1], [-20.0, 3.2, 2.2, 1.2, 1.0],
];

/** One wing's planform as a Shape; mirror=true reflects it in X. */
function bossPlanShape(pts, mirror) {
  const s = new THREE.Shape(), n = pts.length;
  for (let i = 0; i < n; i++) {
    const k = mirror ? n - 1 - i : i;             // reversed, so the winding survives
    const x = mirror ? -pts[k][0] : pts[k][0];
    i ? s.lineTo(x, -pts[k][1]) : s.moveTo(x, -pts[k][1]);
  }
  s.closePath();
  return s;
}

/** Full-span core planform: the half outline plus its mirror, as one loop. */
function bossCoreShape() {
  const s = new THREE.Shape(), P = BOSS_CORE_PLAN;
  s.moveTo(P[0][0], -P[0][1]);
  for (let i = 1; i < P.length; i++) s.lineTo(P[i][0], -P[i][1]);
  for (let i = P.length - 2; i >= 1; i--) s.lineTo(-P[i][0], -P[i][1]);
  s.closePath();
  return s;
}

/** Build every mesh of the bomber. Called once ever; the rig is then recycled. */
function buildBossRig() {
  const M = bossMats;
  const parts = [];
  // merge a bucket and take it from design units to world units in one place. The
  // UVs are authored BEFORE the scale, so the plate grid grows with the airframe —
  // which is what makes a 26-unit panel read as a bomber panel and not as noise.
  const mk = (list) => {
    const g = mergeGeos(list);
    g.scale(BOSS_K, BOSS_K, BOSS_K);
    return g;
  };
  const add = (mesh, x, y, z) => {
    mesh.position.set(x || 0, y || 0, z || 0);
    mesh.frustumCulled = false;                    // one huge object: culling it is a coin flip
    parts.push(mesh);
    return mesh;
  };

  // ── core: the thick centre body, its dorsal spine, four engine nacelles with
  //    serrated petals, and the belly bays — all merged into ONE draw call ──
  const coreGeos = [];
  {
    const g = bossIndex(plateGeom(bossCoreShape(), 3.4, 0.8, 1));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i); let y = p.getY(i);
      const e = clamp01((Math.abs(x) - 3.5) / 11);   // outer core thins into the wing
      y *= 1 - 0.52 * e;
      const nose = clamp01((-z - 12.0) / 24);        // razored forebody: a chine at y≈0
      y *= 1 - 0.46 * nose;
      const aft = clamp01((z - 24.0) / 13);          // tapered tail sting
      y *= 1 - 0.40 * aft;
      p.setY(i, y);
    }
    g.computeVertexNormals();
    coreGeos.push(bossUV(g, 0, 2, BOSS_UVK));
  }
  coreGeos.push(bossUV(loft(stations('round', BOSS_SPINE_ST, 0, 1), true, true), 0, 2, BOSS_UVK));
  for (let i = 0; i < BOSS_NAC_X.length; i++) {
    coreGeos.push(bossUV(loft(stations('round', BOSS_NAC_ST, BOSS_NAC_X[i], 1), true, true), 0, 2, BOSS_UVK));
    // the same sawtooth petal line as the jet's nozzles — a deliberate family cue
    const nz = nozzleGeom([[2.5, 26.0], [2.7, 27.4], [2.3, 29.0, 0.7]], 8);
    nz.translate(BOSS_NAC_X[i], -2.4, 0);
    coreGeos.push(bossUV(nz, 0, 1, BOSS_UVK));
  }
  for (const sx of [-1, 1]) {                        // belly weapon-bay bulges
    const bg = new THREE.BoxGeometry(6.0, 2.6, 20.0);
    bg.translate(sx * 4.6, -2.4, -2.0);
    coreGeos.push(bossUV(bg, 0, 2, BOSS_UVK));
  }
  const core = add(new THREE.Mesh(bakeAO(mk(coreGeos)), M.hull));

  // ── wings: separate meshes so they can be torn off, overlapping the core at
  //    x≈13 so the seam ends up inside the hull ──
  const wings = [];
  for (const mirror of [false, true]) {
    const g = bossIndex(plateGeom(bossPlanShape(BOSS_WING_PLAN, mirror), 2.0, 0.6, 1));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = Math.abs(p.getX(i)); let y = p.getY(i);
      const u = clamp01((x - 14) / 34);
      p.setY(i, y * (1 - 0.58 * u) - 2.8 * u * u);   // thins AND droops: real anhedral
    }
    g.computeVertexNormals();
    const geos = [bossUV(g, 0, 2, BOSS_UVK)];
    // wingtip winglet, canted up and out — the tip has to end in something
    const wl = bossIndex(finGeom([[24.0, 0], [30.0, 0], [29.0, 6.2], [25.4, 6.6]], 0.7));
    wl.rotateZ(mirror ? 0.34 : -0.34);
    wl.translate(mirror ? -47.4 : 47.4, -2.6, 0);
    geos.push(bossUV(wl, 2, 1, BOSS_UVK));
    wings.push(add(new THREE.Mesh(bakeAO(mk(geos)), M.hull)));
  }

  // ── tail: twin all-moving fins canted outward plus twin ventrals, one mesh ──
  const tailGeos = [];
  for (const s of [-1, 1]) {
    const f = bossIndex(finGeom([[19.0, 0], [34.0, 0], [33.0, 12.6], [25.0, 13.2]], 1.0));
    f.rotateZ(-s * 0.42);                            // ~24° of outward cant
    f.translate(s * 9.0, 1.0, 0);
    tailGeos.push(bossUV(f, 2, 1, BOSS_UVK));
  }
  for (const s of [-1, 1]) {
    const f = bossIndex(finGeom([[22.0, 0], [32.0, 0], [31.0, -5.4], [25.0, -5.8]], 0.8));
    f.rotateZ(s * 0.30);
    f.translate(s * 11.0, -2.2, 0);
    tailGeos.push(bossUV(f, 2, 1, BOSS_UVK));
  }
  const tail = add(new THREE.Mesh(bakeAO(mk(tailGeos)), M.hull));

  // ── canopy + exhaust glow: tiny, but they are what makes the silhouette read as
  //    a crewed aircraft with its engines running ──
  const glass = add(new THREE.Mesh(
    mk([bossUV(loft(stations('round', BOSS_CANOPY_ST, 0, 1), true, true), 0, 2, BOSS_UVK)]), M.glass));

  const glowGeos = [];
  for (let i = 0; i < BOSS_NAC_X.length; i++) {
    const dc = new THREE.CircleGeometry(1.9, 8);
    dc.translate(BOSS_NAC_X[i], -2.4, 29.1);         // faces +Z: it glows from behind
    glowGeos.push(bossUV(dc, 0, 1, BOSS_UVK));
  }
  const glow = add(new THREE.Mesh(mk(glowGeos), M.glow));

  // ── turrets: ONE geometry, six meshes. Barrels point local −Z like every other
  //    weapon in the game, and the whole housing yaws to track. ──
  const tg = [];
  let trimLo = 0, trimHi = 0;         // vertex range of the ring, for the red trim below
  {
    const base = new THREE.CylinderGeometry(3.4, 4.0, 1.5, 8);
    base.translate(0, 0.6, 0); tg.push(bossUV(base, 0, 2, BOSS_UVK * 2));
    trimLo = base.attributes.position.count;
    const ring = new THREE.CylinderGeometry(2.5, 2.9, 1.4, 8);
    ring.translate(0, 1.9, 0); tg.push(bossUV(ring, 0, 2, BOSS_UVK * 2));
    trimHi = trimLo + ring.attributes.position.count;
    const house = new THREE.BoxGeometry(3.8, 2.4, 4.4);
    house.translate(0, 3.1, -0.4); tg.push(bossUV(house, 0, 1, BOSS_UVK * 2));
    for (const s of [-1, 1]) {
      const bl = new THREE.CylinderGeometry(0.44, 0.40, 6.4, 6);
      bl.rotateX(Math.PI / 2); bl.translate(s * 1.05, 3.2, -4.4);
      tg.push(bossUV(bl, 0, 1, BOSS_UVK * 2));
    }
  }
  const turretGeo = bakeAO(mk(tg));
  // The ONE warm note on the turret: the trim ring at the barrel mount, painted into the
  // vertex colours (the material multiplies them) so it costs no extra draw call and
  // rides the housing when it yaws or is torn off. Addressed by the ring's own VERTEX
  // RANGE — a height band cannot be used, because the ring and the housing box overlap
  // in y and a y test painted half the housing maroon, which is the colour clash this
  // was meant to remove.
  {
    const c = turretGeo.attributes.color.array;
    for (let i = trimLo; i < trimHi; i++) {
      const s = c[i * 3];
      c[i * 3] = s * 3.6; c[i * 3 + 1] = s * 0.52; c[i * 3 + 2] = s * 0.42;   // ≈ #b0241e
    }
  }
  const turrets = [];
  for (let i = 0; i < BOSS_TURRETS.length; i++) {
    const T = BOSS_TURRETS[i];
    turrets.push(add(new THREE.Mesh(turretGeo, M.turret), T[0] * BOSS_K, T[1] * BOSS_K, T[2] * BOSS_K));
  }

  // remember every home transform: re-assembly after a break-up is just a restore
  const home = parts.map((m) => ({ mesh: m, x: m.position.x, y: m.position.y, z: m.position.z }));
  return { parts, home, core, wings, tail, glass, glow, turrets, entity: null };
}

/** The Targetable (§5) for one turret. Identical shape to an enemy jet's. */
function makeHardpoint(mesh, ix) {
  return {
    // ---- Targetable interface, exactly as specified ----
    id: 0, kind: 'hardpoint', object3D: mesh, alive: false,
    hp: 1, maxHp: 1, radius: HP_R, scoreValue: HP_SCORE,
    // a hardpoint is a CHILD of the bomber, so its position only exists in the
    // world matrix — this is exactly why §5 insists worldPos() writes into `out`
    worldPos(out) { return out.setFromMatrixPosition(this.object3D.matrixWorld); },
    onHit(damage, hitPos, source) {
      if (!this.alive) return false;
      this.hp -= damage;
      this.hitT = 0.16;                              // strobes its bar white, like a bandit's
      if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at('hit', hitPos || null);
      if (this.hp <= 0) { late.killTarget(this, source !== 'enemy'); return true; }
      return false;
    },
    onDeath() { bossHardpointDown(this); },
    // ---- internals: its own gun, its own timers ----
    mesh, ix, hitT: 0,
    spool: 0, burstT: 0, gunAcc: 0, gunT: 0, biasX: 0, biasY: 0, biasZ: 0,
  };
}

/**
 * Ingress placement: dead ahead of the nose, slightly high, already turned onto the
 * player. Used both for the entrance and as bossFly()'s leash backstop — the same
 * recycle-ahead trick cvPlaceAhead()/islRecycle() use, so the bomber can never leave
 * lock range no matter how long the player runs.
 */
function bossPlaceAhead(b) {
  const p = G.player;
  p.forward(_bsA);
  _bsB.set(-_bsA.z, 0, _bsA.x);
  if (_bsB.lengthSq() < 1e-6) _bsB.set(1, 0, 0);
  _bsB.normalize();
  b.root.position.copy(p.root.position)
    .addScaledVector(_bsA, BOSS_SPAWN_DIST)
    .addScaledVector(_bsB, rand(-40, 40));
  b.root.position.y = clamp(p.root.position.y + BOSS_ALT_OFF, 110, 480);
  b.root.quaternion.copy(faceQuat(b.root.position, p.root.position));
  b.pos.copy(b.root.position); b.prev.copy(b.root.position);
}

/**
 * §11 hook — called by startWave() on waves 5, 10, 15… Sets G.boss and registers
 * every turret as a Targetable, which is all the rest of the game needs.
 */
function spawnBoss(wave) {
  // startWave() can reach here from module scope (the ?spawn=N seeder), before this
  // section's consts exist. Park the request; it is replayed at the end of the file.
  if (!_bossInit) { _bossPending = wave || 5; return null; }
  if (G.boss) return G.boss;
  if (!_bossRig) _bossRig = buildBossRig();
  const R = _bossRig;

  let b = R.entity;
  if (!b) {
    const root = new THREE.Group();
    const model = new THREE.Group();               // cosmetic bank only, as on the jet
    root.add(model);
    b = R.entity = {
      root, model, rig: R,
      hardpoints: R.turrets.map(makeHardpoint),
      speed: BOSS_SPEED_0, bank: 0, seed: 0, hullT: 0,
      aim: new THREE.Vector3(),
      dying: false, dieT: 0, blastI: 0, vy: 0, spin: 0, det: 0,
      // FX.smokeTrail reads its emitter config straight off the object
      pos: new THREE.Vector3(), prev: new THREE.Vector3(),
      trailAcc: 0, trailRate: 46, trailSize: 5.0, trailHot: 0.8, burn: true, fresh: true,
    };
  }

  // re-assemble: every part back on the model at its home transform
  for (let i = 0; i < R.home.length; i++) {
    const h = R.home[i], m = h.mesh;
    m.position.set(h.x, h.y, h.z);
    m.rotation.set(0, 0, 0);
    m.scale.set(1, 1, 1);
    m.visible = true;
    b.model.add(m);                                // add() re-parents from the scene
  }
  if (late.dressBoss) late.dressBoss(R);           // nature: its real shape (bomber.js)
  b.model.rotation.set(0, 0, 0);
  b.dying = false; b.dieT = 0; b.blastI = 0; b.vy = 0; b.det = 0; b.bank = 0; b.hullT = 0;
  b.seed = Math.random() * 100;
  b.speed = lerp(BOSS_SPEED_0, BOSS_SPEED_1, clamp01((wave - 5) / 15));

  const hpMax = Math.round(lerp(HP_HP_0, HP_HP_1, clamp01((wave - 5) / 15)));
  for (let i = 0; i < b.hardpoints.length; i++) {
    const h = b.hardpoints[i];
    h.id = nextId(); h.alive = true;
    h.maxHp = hpMax; h.hp = hpMax;
    h.radius = HP_R; h.scoreValue = HP_SCORE;
    h.hitT = 0; h.spool = 0; h.burstT = 0; h.gunAcc = 0;
    h.gunT = rand(1.6, 4.5);
    addTarget(h);
  }

  b.baseSpeed = b.speed;
  bossPlaceAhead(b);
  scene.add(b.root);
  b.root.updateMatrixWorld(true);

  G.boss = b;
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('HEAVY BOMBER INBOUND');
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('warning');
  return b;
}

/** Teardown, also called by step 9's resetRun(). Leaves the airframe pooled. */
function despawnBoss() {
  const b = G.boss;
  if (b) {
    for (let i = 0; i < b.hardpoints.length; i++) {
      const h = b.hardpoints[i];
      h.alive = false; removeTarget(h);             // never leak a Targetable
    }
    if (b.root.parent) b.root.parent.remove(b.root);
  }
  for (let i = 0; i < bossChunks.length; i++) killChunk(bossChunks[i]);
  bossChunks.length = 0;
  G.boss = null;
}

// ── chunks: a detached part flown as a free body. The mesh IS the part, and the
//    records are pooled, so a break-up allocates nothing. ──
function detachChunk(mesh, vx, vy, vz, spin, smoke) {
  mesh.updateMatrixWorld(true);
  mesh.matrix.copy(mesh.matrixWorld);              // freeze the world pose, then re-root
  mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
  scene.add(mesh);                                 // add() removes it from the model group
  if (late.burnPart) late.burnPart(mesh);
  const c = _chunkPool.pop() || { prev: new THREE.Vector3() };
  c.mesh = mesh; c.pos = mesh.position; c.prev.copy(mesh.position);
  c.vx = vx; c.vy = vy; c.vz = vz; c.t = 0;
  c.sx = rand(-spin, spin); c.sy = rand(-spin, spin); c.sz = rand(-spin, spin);
  // step 5's smokeTrail contract, straight off the object
  c.trailAcc = 0; c.trailRate = smoke ? 30 : 0; c.trailSize = smoke || 1; c.trailHot = 0.35;
  c.burn = c.fresh = true; c.down = false;         // (read by fx/crash.js)
  bossChunks.push(c);
}

function killChunk(c) {
  c.mesh.visible = false;
  if (c.mesh.parent) c.mesh.parent.remove(c.mesh);
  c.mesh = null;
  _chunkPool.push(c);
}

function stepBossChunks(dt, t) {
  for (let i = bossChunks.length - 1; i >= 0; i--) {
    const c = bossChunks[i];
    c.t += dt;
    c.prev.copy(c.pos);
    c.vy -= CHUNK_G * dt;
    const k = 1 - 0.30 * dt;                       // air drag, so a chunk slows visibly
    c.vx *= k; c.vz *= k;
    c.pos.x += c.vx * dt; c.pos.y += c.vy * dt; c.pos.z += c.vz * dt;
    c.mesh.rotation.x += c.sx * dt;
    c.mesh.rotation.y += c.sy * dt;
    c.mesh.rotation.z += c.sz * dt;
    if (c.trailRate) late.FX.smokeTrail(c);
    const sh = seaHeight(c.pos.x, c.pos.z, t);
    if (c.pos.y <= sh + 1) {                       // it goes in with a column of spray
      _bsE.set(c.pos.x, sh, c.pos.z);
      late.FX.explosion(_bsE, 1.6, _bsBoom);
      killChunk(c); bossChunks.splice(i, 1);
    } else if (c.t > CHUNK_LIFE) { killChunk(c); bossChunks.splice(i, 1); }
  }
}

/** One turret gone: it detaches, and the last one takes the bomber with it. */
function bossHardpointDown(h) {
  const b = G.boss;
  h.worldPos(_bsD);
  late.FX.explosion(_bsD, 1.2);
  late.FX.shake(0.22);
  detachChunk(h.mesh, rand(-16, 16), rand(8, 22), rand(-16, 16), 3.6, 1.4);
  if (!b) return;
  let left = 0;
  for (let i = 0; i < b.hardpoints.length; i++) if (b.hardpoints[i].alive) left++;
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) {
    late.HUD.toast(left ? left + (left > 1 ? ' TURRETS LEFT' : ' TURRET LEFT') : 'BOMBER CRIPPLED');
  }
  if (!left) bossBreakup(b);
}

/** All hardpoints down: §7's chained multi-explosion break-up. */
function bossBreakup(b) {
  if (b.dying) return;
  b.dying = true; b.dieT = 0; b.blastI = 0; b.det = 0;
  b.vy = -4; b.spin = rand(-0.55, 0.55);
  late.FX.shake(0.75);
  late.FX.flash('#ffb070', 0.20);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at('bossDeath', b.root.position);
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('BOMBER GOING DOWN');
}

function stepBossDeath(b, dt, t) {
  b.dieT += dt;
  b.root.updateMatrixWorld(true);                  // the blast anchors are hull-LOCAL

  // the chain: blasts march down the hull on the schedule above
  while (b.blastI < BOSS_BLASTS.length && b.dieT >= BOSS_BLASTS[b.blastI][0]) {
    const s = BOSS_BLASTS[b.blastI++];
    b.model.localToWorld(_bsD.set(s[1] * BOSS_K, s[2] * BOSS_K, s[3] * BOSS_K));
    late.FX.explosion(_bsD, s[4]);
    late.FX.shake(0.20);
    if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at('explosion', _bsD, 1.1);
  }
  // …and the airframe comes apart around them, one panel at a time. The wings go
  // OUTWARD along the hull's own X, which is what reads as "torn off".
  _bsC.set(1, 0, 0).applyQuaternion(b.root.quaternion);
  if (b.det < 1 && b.dieT > 0.44) {
    b.det = 1;
    detachChunk(b.rig.wings[0], _bsC.x * 22, rand(2, 10), _bsC.z * 22, 1.9, 3.0);
  }
  if (b.det < 2 && b.dieT > 0.92) {
    b.det = 2;
    detachChunk(b.rig.wings[1], -_bsC.x * 22, rand(2, 10), -_bsC.z * 22, 1.9, 3.0);
  }
  if (b.det < 3 && b.dieT > 1.46) {
    b.det = 3;
    detachChunk(b.rig.tail, rand(-8, 8), rand(4, 14), rand(-8, 8), 2.4, 2.4);
  }

  // the fall: nose over, roll off, and lose the airspeed that was holding it up
  b.speed = damp(b.speed, 16, 0.7, dt);
  b.root.rotateX(0.34 * dt);
  b.root.rotateZ(b.spin * dt);
  b.vy -= 16 * dt;
  _bsC.set(0, 0, -1).applyQuaternion(b.root.quaternion);
  b.root.position.addScaledVector(_bsC, b.speed * dt);
  b.root.position.y += b.vy * dt;
  b.prev.copy(b.pos); b.pos.copy(b.root.position);
  late.FX.smokeTrail(b);

  if (b.dieT >= BOSS_DIE_T || b.root.position.y < seaHeight(b.pos.x, b.pos.z, t) + 8) {
    finishBossDeath(b);
  }
}

/** The last blast, the bonus, and the hull itself thrown away as wreckage. */
function finishBossDeath(b) {
  b.root.updateMatrixWorld(true);
  _bsD.setFromMatrixPosition(b.root.matrixWorld);
  late.FX.explosion(_bsD, 4.2);
  late.FX.shake(1.0);
  late.FX.flash('#ffb070', 0.34);
  if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at('explosion', _bsD, 1.6);

  // whatever is still bolted on becomes wreckage, so nothing simply blinks out
  const R = b.rig;
  for (let i = 0; i < R.home.length; i++) {
    const m = R.home[i].mesh;
    if (m.parent === b.model && m.visible) {
      detachChunk(m, rand(-22, 22), rand(6, 24), rand(-22, 22), 2.2, m === R.core ? 4.5 : 1.6);
    }
  }
  const bonus = BOSS_BONUS + Math.max(0, G.wave) * 300;
  late.addScore(bonus, _bsD);
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('BOMBER DESTROYED   +' + bonus);
  // G.boss = null is the signal the WAVES system waits on to clear a boss wave
  if (b.root.parent) b.root.parent.remove(b.root);
  G.boss = null;
}

// ── flight: a slow arc around the player. It never rams and it never leaves. ──
function bossFly(b, dt, t) {
  const p = G.player, pp = p.root.position;
  const dist = _bsA.copy(pp).sub(b.root.position).length();

  // STATION KEEPING, not a fixed cruise. The player has no throttle DOWN — baseSpeed
  // is a floor — so a bomber flying its tuned 44–60 would simply be left behind and
  // the wave could never clear. Outside standoff it matches the jet and then some;
  // inside, it decays back to the slow speed you can out-turn.
  const base = b.baseSpeed || BOSS_SPEED_0;
  if (dist > BOSS_STANDOFF * 1.3) b.speed = Math.max(base, p.speed * 1.06);
  else b.speed = damp(b.speed, base, 0.9, dt);
  // hard leash: a backstop so it can never sit outside LOCK_RANGE waiting forever
  if (dist > BOSS_LEASH) { bossPlaceAhead(b); return; }

  // aim at a point orbiting the player, so the bomber sweeps past, comes round and
  // presents a different quarter each time — a different set of turrets bears
  const a = t * 0.13 + b.seed;
  _bsB.set(Math.cos(a), 0, Math.sin(a));
  b.aim.copy(pp).addScaledVector(_bsB, dist > 720 ? 90 : BOSS_STANDOFF);
  b.aim.y = clamp(pp.y + BOSS_ALT_OFF + 12 * Math.sin(t * 0.21 + b.seed), 110, 500);

  b.root.quaternion.rotateTowards(faceQuat(b.root.position, b.aim), BOSS_TURN * dt);
  // bank into it — local +X is the right wing and +rotation.z banks LEFT (step 2)
  _bsQ.copy(b.root.quaternion).invert();
  _bsD.copy(b.aim).sub(b.root.position).normalize().applyQuaternion(_bsQ);
  b.bank = damp(b.bank, clamp(_bsD.x * 2.2, -1, 1) * 0.42, 1.6, dt);
  b.model.rotation.z = -b.bank;

  _bsC.set(0, 0, -1).applyQuaternion(b.root.quaternion);
  b.root.position.addScaledVector(_bsC, b.speed * dt);
  b.root.position.y = clamp(b.root.position.y, 95, 520);
  b.prev.copy(b.pos); b.pos.copy(b.root.position);

  // The hull is solid — but only the fuselage core. BOSS_CORE_R is deliberately small
  // enough to clear every turret mount (the nearest is 25 units off the root), because
  // the objective is to close on those turrets; a sphere that swallowed them made
  // playing the boss correctly lethal. The hit is now survivable and, more
  // importantly, LATCHED ON THE HUD so it reads as a wall instead of random damage.
  const inHull = b.root.position.distanceToSquared(pp) < (BOSS_CORE_R + 8) * (BOSS_CORE_R + 8);
  if (typeof late.HUD !== 'undefined' && late.HUD.setWarning) late.HUD.setWarning(WARN_BOSS_HULL, inHull);
  if (b.hullT > 0) b.hullT -= dt;
  else if (b.root.position.distanceToSquared(pp) < BOSS_CORE_R * BOSS_CORE_R) {
    b.hullT = BOSS_HULL_GAP;
    late.FX.shake(0.7);
    late.damagePlayer(BOSS_HULL_DMG, 'boss');
  }
}

// ── turrets: slew to track, telegraph, then burst. Fairness is step 8's world-space
//    scatter (via fireEnemyRound) plus a hard cap on how many may fire at once. ──
function bossTurretShot(h, t) {
  h.worldPos(_bsD);
  _bpRoot.position.copy(_bsD);
  _bpRoot.quaternion.copy(faceQuat(_bsD, G.player.root.position));
  _bpE.biasX = h.biasX; _bpE.biasY = h.biasY; _bpE.biasZ = h.biasZ;
  late.fireEnemyRound(_bpE, t);
}

function bossTurrets(b, dt, t) {
  const p = G.player, wv = Math.max(5, G.wave);
  let firing = 0;
  for (let i = 0; i < b.hardpoints.length; i++) {
    const h = b.hardpoints[i];
    if (h.alive && (h.spool > 0 || h.burstT > 0)) firing++;
  }
  b.model.getWorldQuaternion(_bsQ).invert();       // world → hull local, for the yaw

  for (let i = 0; i < b.hardpoints.length; i++) {
    const h = b.hardpoints[i];
    if (!h.alive) continue;
    if (h.hitT > 0) h.hitT -= dt;

    h.worldPos(_bsD);
    _bsA.copy(p.root.position).sub(_bsD);
    const dist = _bsA.length();
    // slew the housing toward the player, the short way round
    _bsB.copy(_bsA).applyQuaternion(_bsQ);
    let dA = Math.atan2(_bsB.x, -_bsB.z) - h.mesh.rotation.y;
    while (dA > Math.PI) dA -= Math.PI * 2;
    while (dA < -Math.PI) dA += Math.PI * 2;
    h.mesh.rotation.y += clamp(dA, -BT_YAW_RATE * dt, BT_YAW_RATE * dt);

    if (h.burstT > 0) {
      h.burstT -= dt;
      h.gunAcc += dt * BT_RPS;
      let k = 0;
      while (h.gunAcc >= 1 && k++ < 3) { h.gunAcc -= 1; bossTurretShot(h, t); }
      if (h.burstT <= 0) h.gunT = lerp(BT_COOL_0, BT_COOL_1, clamp01((wv - 5) / 15)) * rand(0.8, 1.3);
    } else if (h.spool > 0) {
      h.spool -= dt;
      // the same red telegraph the bandits use, out at the barrel tips
      if (Math.random() < 0.5) {
        _bsE.copy(_bsD).addScaledVector(_bsA, 4.6 / Math.max(dist, 1));
        late.emit(late.fxFire, _bsE.x, _bsE.y, _bsE.z, 0, 0, 0, 0.15,
          rand(0.9, 1.9), 0.25, 1, 0.32, 0.16, 0.9, 1, 0.12, 0.05, 0, 0, 0);
      }
      if (h.spool <= 0) {
        h.burstT = BT_BURST; h.gunAcc = 1;
        h.biasX = rand(-late.EG_BIAS, late.EG_BIAS);
        h.biasY = rand(-late.EG_BIAS, late.EG_BIAS);
        h.biasZ = rand(-late.EG_BIAS, late.EG_BIAS);
      }
    } else {
      h.gunT -= dt;
      if (h.gunT <= 0) {
        if (firing < BT_FIRING_MAX && dist < BT_RANGE && dist > BT_MIN) { h.spool = BT_SPOOL; firing++; }
        else h.gunT = 0.5;                         // wait your turn
      }
    }
  }
}

// Order 45: after the enemies (40) so the boss shares their frame, and before
// lock-on (50), collisions (70) and the health bars (92) — every one of which reads
// the hardpoint world matrices, hence the explicit update at the end of the tick.
registerSystem('boss', 45, (dt, t) => {
  if (bossChunks.length) stepBossChunks(dt, t);     // wreckage outlives G.boss
  const b = G.boss;
  if (!b || b.dying) {                               // never leave the contact latch up
    if (typeof late.HUD !== 'undefined' && late.HUD.setWarning) late.HUD.setWarning(WARN_BOSS_HULL, false);
  }
  if (!b) return;
  if (b.dying) { stepBossDeath(b, dt, t); return; }
  bossFly(b, dt, t);
  bossTurrets(b, dt, t);
  b.root.updateMatrixWorld(true);
});

// A spawnBoss() that arrived from module scope (see _bossInit) is replayed now that
// this section's materials and geometry exist.
_bossInit = true;
if (_bossPending) { const w = _bossPending; _bossPending = 0; spawnBoss(w); }

// dev seeding: park the bomber for a headless screenshot, optionally half-stripped.
if (DEV_BOSS) (function seedBoss() {
  if (!isBossWave(G.wave)) G.wave = 5;
  const b = spawnBoss(G.wave);
  if (!b) return;
  const p = G.player;
  p.forward(_bsA);
  b.root.position.copy(p.root.position).addScaledVector(_bsA, DEV_BOSS);
  b.root.position.y = p.root.position.y + DEV_BOSS * 0.10;
  b.root.quaternion.copy(faceQuat(b.root.position, p.root.position));
  b.model.rotation.z = -0.16;
  if (DEV_BOSSDMG) {
    for (let i = 0; i < b.hardpoints.length; i++) {
      const h = b.hardpoints[i];
      if (i < 3) { h.alive = false; removeTarget(h); h.mesh.visible = false; }
      else h.hp = h.maxHp * (0.22 + 0.16 * i);
    }
  }
  b.root.updateMatrixWorld(true);
})();

export {
  BOSS_BONUS,
  BOSS_DIE_T,
  BOSS_K,
  BOSS_NAC_X,
  BOSS_SPAWN_DIST,
  BOSS_STANDOFF,
  BOSS_TURN,
  BOSS_TURRETS,
  BT_BURST,
  BT_FIRING_MAX,
  BT_RANGE,
  BT_SPOOL,
  HP_HP_0,
  HP_R,
  HP_SCORE,
  bossBreakup,
  bossChunks,
  bossFly,
  bossMats,
  bossTurretShot,
  bossTurrets,
  buildBossRig,
  despawnBoss,
  detachChunk,
  spawnBoss,
  stepBossChunks,
};
