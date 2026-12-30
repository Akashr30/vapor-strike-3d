// VAPOR STRIKE — src/enemies/enemies.js

import * as THREE from 'three';
import { late } from '../core/late.js';
import { G, QS, addTarget, nextId } from '../core/boot.js';
import { clamp, clamp01, damp, rand } from '../core/math.js';
import { scene } from '../render/renderer.js';
import { su57Materials } from '../entities/su57/materials.js';
import { createSu57 } from '../entities/su57/factory.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();

// ══════════════════════════════════════════════════════════════
// SECTION: ENEMIES — hostile Su-57s in escalating waves
// Every enemy is a pooled Targetable (§5): it pushes into BOTH G.enemies and
// G.targets and splices out of both the instant it dies, so lock-on, radar and
// missile homing never need to know what an enemy is.
// AI is a four-state loop (ingress → attack → break → reform) steered with
// Quaternion.rotateTowards toward a moving aim point, so every path is a real 3D
// arc — climbing, diving, cutting across — and never a straight line.
// Health bars are ONE pooled vertex-coloured mesh rebuilt in camera space every
// frame: perfectly billboarded for a single draw call, and hidden at full health
// or extreme range so the sky stays clean.
// ══════════════════════════════════════════════════════════════
const E_MAX_ALIVE = 8;      // a low-detail jet is ~8 meshes; §7 caps us near 120
const E_BAR_MAX   = 12;
const E_RADIUS    = 9.0;    // ~1.6× the ~5.6-unit visual hull — §7 "generous"
const E_RAM_R     = 5.4;    // tight sphere, used ONLY for ramming the player
const E_BANK_MAX  = 1.15;
const E_SPAWN_GAP = 0.5;    // seconds between arrivals — a wave trickles in
const E_BAR_FAR   = 900;
// HOW EASY A ROUND IS: 1 = they keep a proper distance and come in one after the other, 0 = all out.
// Only guns, missiles, speed and numbers used to grow. The FLYING was all out from the first second:
// round 1's bandits came straight at you, were on top of you after 2 seconds, circled 34 to 110 units
// off and swept past inside 100 about nine times a minute. MEASURED now, round by round: 2, 3, 6, 11,
// (the bomber), 19, 26, and from round 8 on 33, as it always was. They are no further away for it:
// the nearest is about 165 to 190 units off in rounds 1 and 2 (it was 140 to 160). Every rule below is
// `+ something * easy`, so at 0 it is exactly the old one, to the last random draw.
const EASY = [1, 1, 0.9, 0.75, 0.6, 0.42, 0.2];      // rounds 1, 2, 3 …
const easyOf = (n) => EASY[Math.max(1, n) - 1] || 0;
const E_ROOM  = 170;        // one that comes at you passes no closer than this, if it can help it
const E_REST  = 6;          // seconds from the start of one run at you to the start of the next
const E_ORBIT = 120;        // how much further out they circle while they wait their turn
const E_BREAK = 110;        // how much earlier a run ends
const E_SIDE  = 260, E_AHEAD = 110;   // they arrive past your side, and from a little further off
// 4.6, not 7.4: the wingspan is ~10 units, and the range scaler took a 7.4-unit bar to
// 23.7 — 2.4× the width of the aircraft it labels, which made five flat rectangles the
// most eye-catching thing in a dogfight.
const BAR_W = 4.6, BAR_H = 0.50, BAR_Y = 5.4;
const BAR_SC_MAX = 1.9;      // was 3.2
const BAR_NEAR = 620;        // past this the radar carries the contact; a bar under
                             // ~22 screen px is noise, not information
// Vertex colours are LINEAR and the bar material is toneMapped:false, so these
// are the sRGB swatches converted once — otherwise ACES turns the green pastel
// and lifts the near-black plate into a bright green slab behind the fill.
// Re-keyed to the HUD's own palette (#7ef0ac / #ffd9a0 family) so the bars read as part
// of the interface instead of as unstyled debug divs.
const BAR_C_OK  = [0.209, 0.871, 0.413];   // full health  ≈ #7ef0ac
const BAR_C_MID = [0.578, 0.352, 0.023];   // half         ≈ #c8a02a
const BAR_C_LOW = [1.000, 0.102, 0.045];   // nearly dead  ≈ #ff5a3c
// opaque, and light enough to still read against dark water — the plate is what
// tells you how much health is LEFT, so it cannot vanish into the background
const BAR_C_BG  = [0.026, 0.036, 0.030];   // plate        ≈ #2c352f

// dev: headless Chrome only reaches ~frame 1, so ?spawn=N drops N enemies in
// close formation with chewed-up health BEFORE the first frame. Screenshot only.
const DEV_SPAWN = Math.max(0, parseInt(QS.get('spawn') || '0', 10) || 0);

// wave bookkeeping bolted onto G (step 1's literal stays untouched)
G.waveCount = 0;            // enemies this wave will produce (0 on boss waves)
G.waveSpawned = 0;

const _ePool = [];          // dead airframes, ready to fly again
const wrecks = [];          // killed jets still falling out of the sky
const _barR = new THREE.Vector3(), _barU = new THREE.Vector3(), _barF = new THREE.Vector3();
const _aimM = new THREE.Matrix4(), _aimQ = new THREE.Quaternion();
const _UP = new THREE.Vector3(0, 1, 0);
let _runAt = -1e9;          // when the last run at the player began

// Object3D.lookAt() aims an object's +Z at the target — our nose is local −Z, so
// using it would fly every enemy backwards. Matrix4.lookAt(eye, target) puts +Z
// on (eye − target), which leaves −Z pointing exactly where we want the nose.
function faceQuat(from, to) {
  _aimM.lookAt(from, to, _UP);
  return _aimQ.setFromRotationMatrix(_aimM);
}

// ── billboarded health bars: one mesh, two quads per enemy (plate + fill) ──
const barPos = new Float32Array(E_BAR_MAX * 8 * 3);
// RGBA, not RGB: itemSize 4 on `color` is what turns on three's vertexAlphas (the vapour
// ribbon uses the same trick), and alpha is how an UNTOUCHED bandit gets a bar at all.
// §7 asks every enemy to carry one; hiding it until first blood read as the feature
// missing on first contact, but five full-brightness plates in a dogfight is clutter.
const barCol = new Float32Array(E_BAR_MAX * 8 * 4);
const BAR_A_FULL = 0.34;      // untouched: present, not shouting
const BAR_A_HURT = 1.0;
const barGeo = new THREE.BufferGeometry();
{
  const idx = new Uint16Array(E_BAR_MAX * 12);
  for (let b = 0; b < E_BAR_MAX; b++) for (let q = 0; q < 2; q++) {
    const v = b * 8 + q * 4, o = (b * 2 + q) * 6;
    idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2;
    idx[o + 3] = v; idx[o + 4] = v + 2; idx[o + 5] = v + 3;
  }
  barGeo.setAttribute('position', new THREE.BufferAttribute(barPos, 3));
  barGeo.setAttribute('color', new THREE.BufferAttribute(barCol, 4));
  barGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  barGeo.setDrawRange(0, 0);                       // compacted: only used slots draw
  barGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
}
const healthBars = new THREE.Mesh(barGeo, new THREE.MeshBasicMaterial({
  vertexColors: true, transparent: true, opacity: 1, toneMapped: false,
  depthWrite: false, side: THREE.DoubleSide, fog: false,
  forceSinglePass: true,          // see vapTrail: DoubleSide+transparent draws twice
}));
healthBars.frustumCulled = false;
healthBars.renderOrder = 3;
scene.add(healthBars);

// corners TL, BL, BR, TR from a centre plus the camera's right/up basis
function writeBarQuad(vo, cx, cy, cz, hw, hh, r, gg, bb, al) {
  const rx = _barR.x * hw, ry = _barR.y * hw, rz = _barR.z * hw;
  const ux = _barU.x * hh, uy = _barU.y * hh, uz = _barU.z * hh;
  const k = vo * 3;
  barPos[k] = cx - rx + ux; barPos[k + 1] = cy - ry + uy; barPos[k + 2] = cz - rz + uz;
  barPos[k + 3] = cx - rx - ux; barPos[k + 4] = cy - ry - uy; barPos[k + 5] = cz - rz - uz;
  barPos[k + 6] = cx + rx - ux; barPos[k + 7] = cy + ry - uy; barPos[k + 8] = cz + rz - uz;
  barPos[k + 9] = cx + rx + ux; barPos[k + 10] = cy + ry + uy; barPos[k + 11] = cz + rz + uz;
  const c0 = vo * 4;
  for (let q = 0; q < 4; q++) {
    const c = c0 + q * 4;
    barCol[c] = r; barCol[c + 1] = gg; barCol[c + 2] = bb; barCol[c + 3] = al;
  }
}

// ── the Targetable itself (§5). Built once per airframe, then recycled. ──
function makeEnemyEntity() {
  const root = new THREE.Group();
  const model = new THREE.Group();          // cosmetic bank only, same split as the player
  model.add(createSu57({ livery: 'enemy', detail: 'low' }));
  root.add(model);
  // Distance LOD: the dielectric bits are sub-pixel past ~220 units and each one
  // is its own draw call, so a full wave of 8 would eat half the §7 budget on
  // canopy glass and intake holes. Matched by material identity (shared+cached),
  // never by child index, so re-ordering the factory cannot break this.
  const EM = su57Materials('enemy', 'low');
  const fine = [];
  root.traverse((o) => {
    if (o.isMesh && (o.material === EM.glass || o.material === EM.hole || o.material === EM.dark || o.userData.fine))
      fine.push(o);
  });
  return {
    fine,
    // ---- Targetable interface, exactly as specified ----
    id: 0, kind: 'enemy', object3D: root, alive: false,
    hp: 1, maxHp: 1, radius: E_RADIUS, scoreValue: 100,
    worldPos(out) { return out.copy(this.root.position); },   // root is a scene child
    onHit(damage, hitPos, source) {
      if (!this.alive) return false;
      this.hp -= damage;
      this.hitT = 0.16;                     // flashes this jet's health bar white
      if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.at('hit', root.position);
      if (this.hp <= 0) { late.killTarget(this, source !== 'enemy'); return true; }
      return false;
    },
    // ---- internals ----
    root, model,
    speed: 80, turn: 0.9, bank: 0, hitT: 0,
    mode: 'ingress', modeT: 0, seed: 0, flank: 0, flankY: 0, breakSide: 1, breakUp: 0,
    passX: 30, passY: 8, near: true,      // near mirrors `fine` visibility — keep in sync
    aim: new THREE.Vector3(),
    wreckT: 0, spin: 0, vy: 0,
    onDeath() {
      const i = G.enemies.indexOf(this);
      if (i >= 0) G.enemies.splice(i, 1);   // out of G.enemies; killTarget did G.targets
      this.wreckT = 0; this.spin = rand(-2.6, 2.6); this.vy = rand(-8, 2);
      wrecks.push(this);                    // keep flying it a beat — the kill needs weight
      if (late.crashJet) late.crashJet(this);   // NATURE: …unseen: fx/crash.js draws its own
    },
  };
}

function releaseEnemy(e) {
  scene.remove(e.root);
  e.model.rotation.set(0, 0, 0); e.model.position.set(0, 0, 0);
  e.root.visible = true;                    // (crash.js hid it)
  _ePool.push(e);
}

// ── spawning: ahead of the nose, spread wide and in height, already pointing at you ──
function spawnEnemy() {
  if (G.enemies.length >= E_MAX_ALIVE) return null;
  const e = _ePool.pop() || makeEnemyEntity();
  const n = Math.max(1, G.wave);
  e.id = nextId(); e.alive = true;
  e.maxHp = Math.min(34 + (n - 1) * 7, 90); e.hp = e.maxHp;
  e.radius = E_RADIUS; e.scoreValue = 100;
  // Floored at the player's CRUISE, not below it. baseSpeed is a floor for the jet
  // (there is no throttle down, only SHIFT), so a bandit at 79 could never close on a
  // straight-flying player and the wave was unwinnable until the player turned round.
  e.speed = Math.max(Math.min(76 + n * 3.4, 130), G.player.baseSpeed * 1.06);
  e.turn = Math.min(0.80 + n * 0.038, 1.28);
  e.seed = Math.random() * 100; e.bank = 0; e.hitT = 0;
  e.mode = 'ingress'; e.modeT = 0;
  // Lateral miss distance for the gun pass. Must comfortably EXCEED the shared weave
  // amplitude below, or the weave cancels the separation and aims the bandit straight
  // through the player — an unavoidable head-on ram.
  e.passX = (Math.random() < 0.5 ? -1 : 1) * rand(40, 68);
  e.passY = rand(-16, 26);

  const p = G.player, easy = easyOf(n);
  p.forward(_v1);
  _v2.set(-_v1.z, 0, _v1.x);                    // right of the flight path, horizontal
  if (_v2.lengthSq() < 1e-6) _v2.set(1, 0, 0);
  _v2.normalize();
  const ahead = rand(300, 520), side = rand(-230, 230);
  e.root.position.copy(p.root.position)
    .addScaledVector(_v1, ahead + E_AHEAD * easy)
    .addScaledVector(_v2, side);
  e.root.position.y = clamp(p.root.position.y + rand(-110, 150), 46, 560);
  e.model.rotation.set(0, 0, 0); e.model.position.set(0, 0, 0);
  _v3.copy(p.root.position).addScaledVector(_v2, (side < 0 ? -1 : 1) * E_SIDE * easy);
  e.root.quaternion.copy(faceQuat(e.root.position, _v3));
  scene.add(e.root);
  G.enemies.push(e);
  addTarget(e);
  return e;
}

/** May one more of them come in now? In the easy rounds they take turns, with a rest between. */
function runFree(easy, t) {
  if (!easy) return true;
  if (t - _runAt < E_REST * easy * easy) return false;
  let n = 0;
  for (let i = 0; i < G.enemies.length; i++) if (G.enemies[i].mode === 'attack') n++;
  return n < 1 + Math.floor((1 - easy) * 6);
}

// ── AI: pick an aim point per mode, then bend toward it at a limited turn rate ──
function enemyStep(e, dt, t) {
  const p = G.player, pp = p.root.position, s = e.seed, easy = easyOf(G.wave);
  e.modeT += dt;
  if (e.hitT > 0) e.hitT -= dt;
  const dist = _v1.copy(pp).sub(e.root.position).length();
  _v3.set(0, 0, -1).applyQuaternion(e.root.quaternion);      // enemy forward

  if (e.mode === 'ingress') {
    // aim at a point that ORBITS the player: the approach becomes a sweeping
    // bend, and two jets on different phases arrive from different sides
    const a = t * 0.34 + s;
    _v2.set(Math.cos(a), 0, Math.sin(a));
    e.aim.copy(pp).addScaledVector(_v2, 72 + 38 * Math.sin(s * 3) + E_ORBIT * easy);
    e.aim.y = pp.y + 30 * Math.sin(t * 0.7 + s);
    // the timeout matters: a boosting player can out-run the whole wave, and
    // without it those jets would orbit forever instead of committing to a pass
    if ((dist < 175 + E_ORBIT * easy || e.modeT > 7) && runFree(easy, t)) {
      e.mode = 'attack'; e.modeT = 0; _runAt = t;
    }
  } else if (e.mode === 'attack') {
    // lead the player, but aim DOWN ONE SIDE by passX/passY: a gun pass that
    // whips by, not a kamikaze run into the player's hitbox
    e.aim.copy(pp).addScaledVector(p.vel, 0.30 * clamp01(dist / 220));
    _v2.set(-_v1.z, 0, _v1.x);
    if (_v2.lengthSq() > 1e-6) e.aim.addScaledVector(_v2.normalize(), e.passX);
    e.aim.y += e.passY;
    if (dist < 90 + E_BREAK * easy || e.modeT > 3.4) {
      e.mode = 'break'; e.modeT = 0;
      const r = Math.random(), own = e.passX < 0 ? -1 : 1;
      e.breakSide = r < 0.5 ? -1 : 1;
      if ((r % 0.5) * 2 < easy) e.breakSide = own;      // off to its own side, not across your nose
      e.breakUp = rand(-0.9, 1.0);
    }
  } else if (e.mode === 'break') {
    // hard climbing or diving turn off the target — the half of a pass you see
    _v2.set(-_v3.z, 0, _v3.x);
    if (_v2.lengthSq() < 1e-6) _v2.set(1, 0, 0);
    _v2.normalize();
    e.aim.copy(e.root.position).addScaledVector(_v3, 190)
      .addScaledVector(_v2, 280 * e.breakSide);
    e.aim.y += 170 * e.breakUp;
    if (e.modeT > 2.5) {
      e.mode = 'reform'; e.modeT = 0;
      e.flank = rand(0, Math.PI * 2); e.flankY = rand(-120, 170);
    }
  } else {   // reform — swing out to a flank, gain or lose height, come back
    _v2.set(Math.cos(e.flank), 0, Math.sin(e.flank));
    e.aim.copy(pp).addScaledVector(_v2, 300);
    e.aim.y = pp.y + e.flankY;
    if (e.modeT > 4.2 || e.aim.distanceToSquared(e.root.position) < 8100) {
      e.mode = 'ingress'; e.modeT = 0;
    }
  }

  // constant low-amplitude weave so nothing ever tracks dead straight — but CUT DOWN
  // on the attack run, where ±26 on both world axes projects to ±36.8 across the
  // line of sight and could wipe out passX's intended miss distance entirely
  const wv = e.mode === 'attack' ? 10 : 26;
  e.aim.x += Math.sin(t * 0.9 + s) * wv;
  e.aim.y += Math.sin(t * 0.71 + s * 2.3) * 15;
  e.aim.z += Math.cos(t * 0.83 + s * 1.7) * wv;
  // ROOM: where will it be when it is nearest to you? Too near, and it bends away in good time. Only
  // while it is coming at you: the one you are chasing flies on as ever, or you would never catch it.
  if (easy && _v1.dot(_v3) > 0) {
    _v4.copy(_v3).multiplyScalar(e.speed).sub(p.vel);                 // how it moves, seen from your seat
    const tc = clamp(_v1.dot(_v4) / Math.max(_v4.lengthSq(), 1), 0, e.mode === 'attack' ? 1.6 : 3);
    _v4.multiplyScalar(-tc).add(_v1);                                 // you, seen from it, at that moment
    _v2.set(-_v1.z, 0, _v1.x);
    if (_v2.lengthSq() > 1e-6) _v4.addScaledVector(_v2.normalize(), -0.2 * e.passX);   // dead on: its own side
    const miss = _v4.length(), room = E_ROOM * easy;
    if (miss < room && miss > 1e-3) e.aim.addScaledVector(_v4, -3 * (room - miss) / miss);
  }
  // stay out of the water and out of the stratosphere
  const y = e.root.position.y;
  e.aim.y = clamp(e.aim.y, y < 55 ? y + 60 : 55, 680);

  e.root.quaternion.rotateTowards(faceQuat(e.root.position, e.aim), e.turn * dt);

  // bank into the turn: local +X is the right wing, and +rotation.z banks LEFT
  _q1.copy(e.root.quaternion).invert();
  _v4.copy(e.aim).sub(e.root.position).normalize().applyQuaternion(_q1);
  e.bank = damp(e.bank, clamp(_v4.x * 2.6, -1, 1) * E_BANK_MAX, 4.0, dt);
  e.model.rotation.z = -e.bank;

  _v3.set(0, 0, -1).applyQuaternion(e.root.quaternion);       // re-read: we just turned
  // range-scaled catch-up: a bandit that has been left behind (or is boosting to
  // rejoin after a break) closes, and reverts to its tuned pass speed inside knife
  // range where the speed is what makes the pass readable
  const chase = 1 + 0.35 * clamp01((dist - 300) / 500);
  e.root.position.addScaledVector(_v3, e.speed * chase * dt);
  // last-resort envelope so a pathological turn can never park a jet in the sea
  e.root.position.y = clamp(e.root.position.y, 16, 720);

  const near = dist < 220;
  if (near !== e.near) { e.near = near; for (let i = 0; i < e.fine.length; i++) e.fine[i].visible = near; }
}

// wreckage: keeps its momentum, loses its lift, spins in. Returns false when done.
function stepWreck(e, dt) {
  e.wreckT += dt;
  _v1.set(0, 0, -1).applyQuaternion(e.root.quaternion);
  e.speed = damp(e.speed, 10, 1.2, dt);
  e.vy -= 26 * dt;
  e.root.position.addScaledVector(_v1, e.speed * dt);
  e.root.position.y += e.vy * dt;
  e.model.rotation.z += e.spin * dt;
  e.model.rotation.x += e.spin * 0.45 * dt;
  if (e.wreckT > 3.4 || e.root.position.y < 2) { releaseEnemy(e); return false; }
  return true;
}

export {
  BAR_A_FULL,
  BAR_A_HURT,
  BAR_C_BG,
  BAR_C_LOW,
  BAR_C_MID,
  BAR_C_OK,
  BAR_H,
  BAR_NEAR,
  BAR_SC_MAX,
  BAR_W,
  BAR_Y,
  DEV_SPAWN,
  E_BAR_FAR,
  E_BAR_MAX,
  E_MAX_ALIVE,
  E_RAM_R,
  E_SPAWN_GAP,
  _barF,
  _barR,
  _barU,
  barGeo,
  enemyStep,
  faceQuat,
  healthBars,
  releaseEnemy,
  spawnEnemy,
  stepWreck,
  wrecks,
  writeBarQuad,
};
