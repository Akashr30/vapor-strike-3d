// VAPOR STRIKE — src/fx/crash.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { clamp, clamp01, smoothstep } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { NATURE, natQuiet, natRng } from '../world/nature.js';
import { seaHeight, seaShore } from '../world/ocean.js';
import { islRenderedY, islands } from '../world/world.js';
import { terRenderedY } from '../world/terrain.js';
import { CLOUD_LIGHT } from '../world/cloudArt.js';
import { _geoCache } from '../entities/su57/factory.js';
import { su57Materials } from '../entities/su57/materials.js';
import { BOSS_K, BOSS_TURRETS, bossChunks, bossMats } from '../enemies/boss.js';
import { FX } from './effects.js';
import { SOOT, puff, shard, sootClear } from './soot.js';

// ══════════════════════════════════════════════════════════════
// SECTION: CRASH — what being hit does to a jet  (order 82, NATURE only)
//
// The classic kill was one small puff, and a clean jet that blinked out in mid-air. Here a
// jet shows what is happening to it, in the order it happens:
//  • HIT     each round throws smoke and scraps off the skin.
//  • HURT    under two thirds of its hull it leaks a thin grey trail, under a third it burns.
//  • KILLED  a ball of burning fuel, and out of it falls a WRECK: the same jet, charred, in
//            one piece or without a wing or a tail, tumbling, on a thick dark trail. What
//            broke off falls beside it.
//  • DOWN    it hits what is drawn there. The sea throws up a column of water and burns for a
//            moment; land gets a fireball that rolls up over the treetops, dirt, and a column
//            of smoke that stands for a while.
// The bomber's parts and the other pilots in multiplayer go through the same steps.
//
// VISUAL ONLY. The game's own wreck (enemies.js stepWreck) still lives out its 3.4 seconds,
// unseen, because its random numbers and its place in the pool belong to the game. Nothing
// here is solid, scored or on radar; it keeps its own random stream, and every THREE object
// is built at boot. What to draw is soot.js's business; this module says where and when.
// ══════════════════════════════════════════════════════════════
/** How high the land as it is DRAWN stands at a world point; far below the sea where there is none. */
function landY(x, z) {
  let g = terRenderedY(x, z);
  // (an island says -1 where it is not: taken for a height, that is land in every trough of the swell,
  //  and a jet that fell in one burned on the water instead of throwing it up)
  for (let n = 0; n < islands.length; n++) { const y = islRenderedY(n, x, z); if (y !== -1 && y > g) g = y; }
  return g;
}
/** How high the sea as it is DRAWN stands there, `g` = landY() of the place: it lies down toward a beach (seaCalm, ocean.js). */
const waterY = (x, z, t, g) => seaHeight(x, z, t) * (1 - 0.94 * smoothstep(-13.6, -7.5, g));
if (NATURE) natQuiet(() => {
  const rnd = natRng(0x43524153), sym = (a) => (rnd() * 2 - 1) * a;
  const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Vector3();

  // ── the wreck's four pieces, cut from the bandit's own airframe and charred ──
  const CORE = 1, TAIL = 2, WING_L = 4, WING_R = 8, WHOLE = 15;
  const CUT_X = 2.05, CUT_Z = 2.5;                // where a wing and the tail come off
  const PIECES = [CORE, TAIL, WING_L, WING_R].map(() => []);
  {
    // a corner = x, y, z, u, v, shade
    const mid = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
    /** Cut a flat shape by f = 0: [where f < 0, where f > 0]; the cut edge goes to `rim`. */
    const cut = (P, f, rim) => {
      const lo = [], hi = [], on = [];
      P.forEach((a, i) => {
        const b = P[(i + 1) % P.length], fa = f(a), fb = f(b);
        (fa < 0 ? lo : hi).push(a);
        if (fa < 0 !== fb < 0) { const m = mid(a, b, fa / (fa - fb)); lo.push(m); hi.push(m); on.push(m); }
      });
      if (on.length === 2) rim.push(on);
      return [lo, hi];
    };
    const keep = (piece, P) => { for (let i = 2; i < P.length; i++) PIECES[piece].push(P[0], P[i - 1], P[i]); };
    const rims = [[], [], []];                    // left wing's, right wing's, tail's
    const SHADE = { fin: 0.62, dark: 0.18, hot: 0.42, hole: 0.10, glass: 0.10, accent: 0.4 };
    for (const [key, geo] of _geoCache.get('low')) {
      if (key === 'glow') continue;               // (its engines are out)
      const p = geo.attributes.position, uv = geo.attributes.uv, c = geo.attributes.color, ix = geo.index.array;
      for (let i = 0; i < ix.length; i += 3) {
        const T = [0, 1, 2].map((k) => { const j = ix[i + k], x = p.getX(j), z = p.getZ(j);
          return [x, p.getY(j), z, key === 'body' ? uv.getX(j) : x / 10.9 + 0.5, key === 'body' ? uv.getY(j) : 1 - (z + 6.6) / 13.2, c ? c.getX(j) : SHADE[key]]; });
        const mx = Math.abs(T[0][0] + T[1][0] + T[2][0]) / 3, mz = (T[0][2] + T[1][2] + T[2][2]) / 3;
        // the tailplanes stand outside the wings' cut, but go with the tail
        if (mx > 1.8 && mz > mx + 0.98) { keep(1, T); continue; }
        const [inL, wl] = cut(T, (a) => -a[0] - CUT_X, rims[0]), [inn, wr] = inL.length ? cut(inL, (a) => a[0] - CUT_X, rims[1]) : [[], []];
        keep(2, wl); keep(3, wr);
        if (inn.length) { const [core, tail] = cut(inn, (a) => a[2] - CUT_Z, rims[2]); keep(0, core); keep(1, tail); }
      }
    }
    // the raw ends are closed with a black patch, seen from both sides
    [[0, 2], [0, 3], [0, 1]].forEach((of, r) => {
      const n = rims[r].length * 2, m = [0, 0, 0, 0, 0, 0];
      for (const s of rims[r]) for (const a of s) for (let i = 0; i < 6; i++) m[i] += a[i] / n;
      m[5] = 0.05;
      for (const [a, b] of rims[r]) { const A = a.slice(), B = b.slice(); A[5] = B[5] = 0.05; for (const o of of) PIECES[o].push(m, A, B, m, B, A); }
    });
  }
  /* What each piece turns about, where it burns, and how the air holds it */
  const HUB = [[0, 0, -1.2], [0, 0, 4.0], [-3.3, -0.05, 1.0], [3.3, -0.05, 1.0]];
  const GEO = PIECES.map((V, k) => {
    const g = new THREE.BufferGeometry(), n = V.length, P = new Float32Array(n * 3), T = new Float32Array(n * 2), C = new Float32Array(n * 3);
    V.forEach((a, i) => {
      P.set(a.slice(0, 3), i * 3); T.set(a.slice(3, 5), i * 2);
      // burnt in patches: worst at the breaks and behind the cockpit
      const h = natRng(Math.round(a[0] * 31) * 7919 + Math.round(a[2] * 31) * 104729 + Math.round(a[1] * 31))();
      const s = a[5] * clamp(0.16 + 0.34 * h + 0.42 * clamp01((-a[2] - 2.4) / 2.6) + (k > 1 ? 0.30 * clamp01((Math.abs(a[0]) - 2.6) / 2) : 0), 0, 0.85);
      C[i * 3] = s; C[i * 3 + 1] = s * 0.95; C[i * 3 + 2] = s * 0.90;
    });
    g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.BufferAttribute(T, 2)); g.setAttribute('color', new THREE.BufferAttribute(C, 3));
    g.computeVertexNormals();
    return g;
  });
  // the same kind of material as the jets' skin, so there is no new shader to compile. It wears
  // the parked jets' paint until the first bandit falls, and that bandit's own from then on
  const skin = new THREE.MeshStandardMaterial({ map: su57Materials('player', 'low').body.map, vertexColors: true, roughness: 0.92, metalness: 0.05, flatShading: true });

  // ── bodies in the air: whatever fell off something, as a mask of the pieces it still has ──
  const BODY_MAX = 18;
  const bodies = Array.from({ length: BODY_MAX }, () => {
    const g = new THREE.Group(), pivot = new THREE.Group();
    GEO.forEach((geo) => pivot.add(new THREE.Mesh(geo, skin)));
    g.add(pivot); g.visible = false; scene.add(g);
    return { g, pivot, on: false, main: false, mask: 0, t: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, drag: 0, vane: 0, pop: 0, fire: [mark(), mark()] };
  });
  /** A point that lays smoke behind it as it moves: where it was, and how far to the next puff. */
  function mark() { return { x: 0, y: 0, z: 0, left: 0, on: false }; }

  /** A free body, or the one that has been falling longest (never a wreck, if a scrap will do). */
  function body() {
    let b = null;
    for (const o of bodies) if (!o.on) return o;
    for (const o of bodies) if (!b || (b.main && !o.main) || (b.main === o.main && o.t > b.t)) b = o;
    return b;
  }
  function launch(mask, main, x, y, z, vx, vy, vz, q) {
    const b = body();
    b.on = true; b.main = main; b.mask = mask; b.t = 0;
    b.x = x; b.y = y; b.z = z; b.vx = vx; b.vy = vy; b.vz = vz; b.wx = b.wy = b.wz = b.vane = b.pop = 0; b.drag = 0.0026;
    b.g.quaternion.copy(q);
    b.fire[0].on = b.fire[1].on = false;
    shape(b); b.g.position.set(x, y, z); b.g.visible = true;
    return b;
  }
  /** Show its pieces, and let it turn about the middle of what is left. */
  function shape(b) {
    const k = heart(b.mask);
    b.pivot.children.forEach((m, i) => { m.visible = !!(b.mask & (1 << i)); });
    b.pivot.position.set(-HUB[k][0], -HUB[k][1], -HUB[k][2]);
  }
  /** The piece a body is made round: what is left of the hull, or else the scrap itself. */
  function heart(mask) { return mask & CORE ? 0 : mask & TAIL ? 1 : mask & WING_L ? 2 : 3; }
  /** Piece `k` comes off b, thrown clear. */
  function shed(b, k) {
    if (!(b.mask & k) || b.mask === k) return;
    const i = Math.log2(k), hub = HUB[i], own = HUB[heart(b.mask)];
    b.mask &= ~k; shape(b);
    _v.set(hub[0] - own[0], hub[1] - own[1], hub[2] - own[2]).applyQuaternion(b.g.quaternion);
    const l = _v.length() || 1, out = 9 + 9 * rnd();
    const o = launch(k, false, b.x + _v.x, b.y + _v.y, b.z + _v.z, b.vx * 0.88 + _v.x / l * out, b.vy * 0.88 + _v.y / l * out + 5 * rnd(), b.vz * 0.88 + _v.z / l * out, b.g.quaternion);
    if (o === b) return;
    // a wing flutters down, the tail drops like a stone
    o.drag = k === TAIL ? 0.0045 : 0.0105;
    o.wx = sym(3.5); o.wy = sym(2.5); o.wz = (k === TAIL ? sym(3) : (k === WING_L ? 1 : -1) * (4 + 4 * rnd()));
  }

  // ── what it falls on: the ground, the deck or the sea as they are DRAWN ──
  let time = 0;
  const LAND = 1, SEA = 2, DECK = 3;
  let under = SEA;                                // what surface() found
  function surface(x, z) {
    const g = landY(x, z), s = waterY(x, z, time, g), d = late._cvSolid ? late.cvHeightAt(x, z) : 0;
    if (d > 1 && d > g && d > s) { under = DECK; return d; }      // (it says 0 beside the ship, and a wave's trough is lower than that)
    if (g > s) { under = LAND; return g; }
    under = SEA; return s;
  }

  /** Lay puffs of kind K along the way T has come since the last frame, one every `gap` units.
   *  `glow` = how much light its fire throws into the air around it. */
  function lay(T, x, y, z, K, gap, size, vx, vy, vz, dt, glow = 0) {
    const dx = x - T.x, dy = y - T.y, dz = z - T.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!T.on || d > 70) { T.on = true; T.left = 0; } else if (d > 1e-4) {      // (it jumped: another jet, another life)
      let s = T.left;
      for (; s < d; s += gap * (0.75 + 0.5 * rnd())) {
        const f = s / d, o = 0.6 * K.r0[0] * size;
        puff(K, T.x + dx * f + sym(o), T.y + dy * f + sym(o), T.z + dz * f + sym(o), vx * 0.10, vy * 0.10, vz * 0.10, size * (0.62 + 0.76 * rnd()), -1e4, (1 - f) * dt);
        if (glow) shine(T.x + dx * f, T.y + dy * f, T.z + dz * f, vx * 0.4, vy * 0.4, vz * 0.4, 0.12, glow);
      }
      T.left = s - d;
    }
    T.x = x; T.y = y; T.z = z;
  }

  /** A breath of firelight: one of the classic additive dots, big, faint and gone at once. */
  function shine(x, y, z, vx, vy, vz, life, k) { late.emit(late.fxFire, x, y, z, vx, vy, vz, life, 9 * k, 5 * k, 1, 0.50, 0.15, 0.10, 1, 0.24, 0.04, 0, 0, 0); }

  // ── what is left on the surface: white water where it went in, black earth where it burnt ──
  const MARK_N = 6, marks = [];
  {
    const S = 128, cv = document.createElement('canvas'), g = cv.getContext('2d'), r = natRng(0x464F414D);
    cv.width = cv.height = S; g.strokeStyle = g.fillStyle = '#fff';
    // lace, as the sea's own foam is: rings that touch, close together in the middle
    for (let i = 0; i < 330; i++) {
      const a = r() * 6.283, d = Math.pow(r(), 0.62) * 55, R = 1.6 + 4.6 * r();
      g.globalAlpha = (0.35 + 0.5 * r()) * Math.min(1, (60 - d) / 22); g.lineWidth = 0.7 + 1.5 * r();
      g.beginPath(); g.ellipse(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, R, R * (0.6 + 0.4 * r()), r() * 3, 0, 6.283);
      if (i % 5) g.stroke(); else g.fill();
    }
    const map = new THREE.CanvasTexture(cv), geo = new THREE.PlaneGeometry(2, 2, 8, 8).rotateX(-Math.PI / 2);
    for (let i = 0; i < MARK_N; i++) {
      const mat = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0, depthWrite: false });
      seaShore.ride(mat, 0.6, true);              // (the jet's own shadow lies on the world in the same way: one shader for both)
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = -1; mesh.visible = false; mesh.frustumCulled = false; scene.add(mesh);
      marks.push({ mesh, mat, t: 1, life: 0, wet: false, r: 0 });
    }
  }
  function stain(x, y, z, wet, r) {
    let m = marks[0];
    for (const o of marks) if (o.t / (o.life || 1e-9) > m.t / (m.life || 1e-9)) m = o;
    m.t = 0; m.life = wet ? 9 : 40; m.wet = wet; m.r = r;
    m.mesh.position.set(x, y + 0.6, z); m.mesh.rotation.y = rnd() * 6.283; m.mesh.visible = true;
  }
  function stepMarks(dt) {
    const s = CLOUD_LIGHT.uSunT.value, a = CLOUD_LIGHT.uAmbT.value;
    for (const m of marks) {
      if (!m.mesh.visible) continue;
      const u = (m.t += dt) / m.life;
      if (u >= 1) { m.mesh.visible = false; continue; }
      const R = m.wet ? m.r * (0.35 + 0.65 * Math.pow(u, 0.38)) : m.r;
      m.mesh.scale.set(R, 1, R);
      if (m.wet) m.mesh.position.y = seaHeight(m.mesh.position.x, m.mesh.position.z, time) + 0.6;
      m.mat.opacity = (m.wet ? 0.95 : 0.9) * clamp01(m.t * 6) * (1 - u) * (m.wet ? 1 - 0.4 * u : 1);
      if (m.wet) m.mat.color.setRGB(0.55 * s.r + 0.45 * a.r, 0.55 * s.g + 0.45 * a.g, 0.55 * s.b + 0.45 * a.b); else m.mat.color.setRGB(0.012, 0.011, 0.010);
    }
  }

  // ── places that burn ──
  const SITE_MAX = 7, sites = [];
  function site(x, y, z, kind, size) {
    if (sites.length >= SITE_MAX) sites.shift();
    sites.push({ x, y, z, kind, size, t: 0, life: kind === SEA ? 9 + 3 * rnd() : 16 + 6 * rnd(), a: 0, b: 0 });
  }
  function stepSites(dt) {
    for (let i = sites.length - 1; i >= 0; i--) {
      const s = sites[i];
      if ((s.t += dt) > s.life) { sites.splice(i, 1); continue; }
      const u = s.t / s.life, k = (1 - u) * (1 - u * 0.4), y = s.kind === SEA ? seaHeight(s.x, s.z, time) : s.y, r = (s.kind === SEA ? 4.6 : 3.4) * s.size;
      for (s.a += dt * (2.2 + 5.2 * k); s.a >= 1; s.a--) puff(SOOT.column, s.x + sym(r), y + 1.2, s.z + sym(r), 0, 3.5, 0, s.size * (0.62 + 0.38 * k), y);
      for (s.b += dt * 20 * k; s.b >= 1; s.b--) {
        const x = s.x + sym(r), z = s.z + sym(r);
        puff(SOOT.blaze, x, y + 0.4, z, 0, 2, 0, s.size * (0.55 + 0.45 * k), y);
        shine(x, y + 2, z, 0, 6, 0, 0.35, 0.5 + 0.7 * k);
      }
    }
  }

  /** Something hits what is under it. `s` = how big it was. */
  function impact(b, y, s) {
    const x = b.x, z = b.z, wet = under === SEA;
    if (under !== DECK) stain(x, y, z, wet, (wet ? 13 : 9) * Math.sqrt(s));
    if (s >= 0.9) {
      _e.set(x, y + 1.5, z);
      // the flash, the sparks and the light are the classic blast's own; its smoke goes through burst()
      natQuiet(() => FX.explosion(_e, wet ? 1.0 : 1.5, wet ? { water: true } : {}), (rnd() * 1e9) | 0);
      if (wet) for (let i = 0; i < 5; i++) puff(SOOT.ball, x + b.vx * 0.05 + sym(2), y + 1 + rnd() * 2, z + b.vz * 0.05 + sym(2), b.vx * 0.2 + sym(5), 6 + 8 * rnd(), b.vz * 0.2 + sym(5), 0.7, y);
      // on land the fuel goes up in one rolling ball, well over the treetops
      else for (let i = 0; i < 16; i++) puff(SOOT.roll, x + sym(3), y + 2 + 2 * rnd(), z + sym(3), b.vx * 0.22 + sym(9), 8 + 40 * (i + rnd()) / 16, b.vz * 0.22 + sym(9), (0.75 + 0.35 * rnd()) * Math.sqrt(s), y);
      site(x, y, z, under, wet ? 0.8 : 1.05);
      boom(x, y, z);
    } else if (wet) splash(x, y, z, s);
    if (!wet) {
      // it came in fast: most of the dirt flies on the way it was going
      const n = Math.round(16 * s), fx = b.vx * 0.22, fz = b.vz * 0.22;
      for (let i = 0; i < n && under === LAND; i++) puff(SOOT.dirt, x + sym(2.5), y + 0.8, z + sym(2.5), fx + sym(13), (9 + 16 * rnd()) * Math.sqrt(s), fz + sym(13), 0.6 + 0.6 * s, y - 1);
      for (let i = 0; i < 12 * s; i++) shard(x, y + 1, z, fx * 1.6 + sym(17), 12 + 22 * rnd(), fz * 1.6 + sym(17), 0.8);
    }
  }
  /** A column of water, the ring it throws out, and the mist that hangs there after. */
  function splash(x, y, z, s) {
    const q = Math.sqrt(s), n = Math.round(38 * q);
    // (the fastest of it is the finest, so the column ends in a feather)
    for (let i = 0; i < n; i++) { const u = (i + rnd()) / n; puff(SOOT.spray, x + sym(1.6 * q), y + 0.5, z + sym(1.6 * q), sym(4 * q), (7 + 38 * u) * q, sym(4 * q), (1.05 - 0.5 * u) * q, y); }
    for (let i = 0; i < n * 0.6; i++) { const a = 6.283 * (i + rnd()) / (n * 0.6), v = (8 + 9 * rnd()) * q; puff(SOOT.spray, x + Math.cos(a) * 1.8 * q, y + 0.4, z + Math.sin(a) * 1.8 * q, Math.cos(a) * v, (6 + 10 * rnd()) * q, Math.sin(a) * v, 0.62 * q, y); }
    for (let i = 0; i < 4 * q; i++) puff(SOOT.mist, x + sym(3 * s), y + 1.5, z + sym(3 * s), sym(4), 3 * rnd(), sym(4), q, y);
  }
  /** The thud of it, by how far off it is. */
  function boom(x, y, z) {
    const k = 1 - camera.position.distanceTo(_e.set(x, y, z)) / 1100;
    if (k > 0.04 && late.SFX) natQuiet(() => late.SFX.play('crash', { gain: k * k }), (rnd() * 1e9) | 0);
  }

  /** FX.explosion's fire and smoke: burning fuel that rolls up into a black cloud, or water. */
  function burst(x, y, z, s, water) {
    if (s < 0.5) {                                // the player's jet scrapes along the swell, or the ground
      // (the game calls a trough of the swell ground: what is drawn there decides)
      const g = surface(x, z);
      if (under === SEA) for (let i = 0; i < 7; i++) puff(SOOT.spray, x + sym(2), g + 0.4, z + sym(2), sym(8), 5 + 11 * rnd(), sym(8), 0.8, g);
      if (under === LAND) for (let i = 0; i < 4; i++) puff(SOOT.dirt, x + sym(1.5), g + 0.4, z + sym(1.5), sym(9), 4 + 8 * rnd(), sym(9), 0.6, g - 1);
      return;
    }
    if (water) {                                  // (it went off low down: near the sea, or near a low shore)
      const g = surface(x, z);
      // (well above the water: the catapult's steam. She does not count as solid while she throws)
      if (under === DECK || y > g + 14) { for (let i = 0; i < 9; i++) puff(SOOT.mist, x + sym(2), y + 0.6, z + sym(3), sym(9), 1 + 3 * rnd(), sym(9), 0.42, y); return; }
      if (under === SEA) { splash(x, g, z, Math.min(s, 2.4)); return; }
      if (under === LAND) for (let i = 0; i < 12 * s; i++) puff(SOOT.dirt, x + sym(3), g + 0.8, z + sym(3), sym(12), 7 + 14 * rnd(), sym(12), 0.6 + 0.4 * s, g - 1);
    }
    const n = Math.min(30, Math.round(7 + 9 * s)), q = 0.42 + 0.50 * s;
    for (let i = 0; i < n; i++) {
      const c = sym(1), a = 6.283 * rnd(), h = Math.sqrt(1 - c * c), dx = Math.cos(a) * h, dz = Math.sin(a) * h, v = (6 + 17 * rnd()) * Math.sqrt(s) * (s > 2 ? 1.5 : 1), o = 0.8 * s * rnd();
      puff(SOOT.ball, x + dx * o, y + c * o, z + dz * o, dx * v, c * v * 0.85 + 2, dz * v, q);
    }
  }

  // ── a jet is hit, hurt, killed ──
  /** A round struck T at p (which lies on its generous hit sphere, not on its skin). */
  function jetHit(T, p) {
    T.worldPos(_v);
    _w.copy(p).sub(_v);
    const l = _w.length() || 1, r = T.kind === 'hardpoint' ? 3.2 : 1.5;
    _w.multiplyScalar(Math.min(l, r) / l).add(_v);
    velOf(T, _e);
    for (let i = 0; i < 2; i++) puff(SOOT.hit, _w.x + sym(0.7), _w.y + sym(0.4), _w.z + sym(0.7), _e.x * 0.7 + sym(5), _e.y * 0.7 + sym(5) + 2, _e.z * 0.7 + sym(5));
    shard(_w.x, _w.y, _w.z, _e.x * 0.75 + sym(15), _e.y * 0.75 + 4 + sym(10), _e.z * 0.75 + sym(15), 0.42);
  }
  /** How fast something is going: a rival's measured speed, or along its nose. */
  function velOf(T, out) {
    if (T.vel) return out.copy(T.vel);
    if (T.kind === 'hardpoint') return G.boss ? out.set(0, 0, -1).applyQuaternion(G.boss.root.quaternion).multiplyScalar(G.boss.speed) : out.set(0, 0, 0);
    return out.set(0, 0, -1).applyQuaternion(T.root.quaternion).multiplyScalar(T.speed || 90);
  }
  /** Shot down. The jet itself is hidden; what falls is ours. */
  function crashJet(T) {
    const p = T.root.position;
    velOf(T, _e);
    _q.copy(T.root.quaternion).multiply(T.model.quaternion);
    T.root.traverse((o) => { if (o.isMesh && o.material.map && o.material.vertexColors) skin.map = o.material.map; });
    T.root.visible = false;
    const b = launch(WHOLE, true, p.x, p.y, p.z, _e.x, _e.y + 3, _e.z, _q);
    // a missile tears it apart, a burst of gunfire more often leaves it whole, for now
    const hard = T.hp < -14, u = rnd(), side = rnd() < 0.5 ? WING_L : WING_R, roll = side === WING_L ? 1 : -1;
    b.pop = 0.55 + 1.1 * rnd();
    if (hard && u < 0.5) { shed(b, side); shed(b, TAIL); b.wx = sym(3); b.wy = sym(2); b.wz = roll * (3 + 3 * rnd()); b.pop = 0; } else if (u < (hard ? 1 : 0.45)) {
      shed(b, side); b.wz = roll * (3.6 + 2.6 * rnd()); b.wx = -0.5 * rnd(); b.vane = 0.9;          // it rolls over the side that has no wing
    } else if (u < 0.68) { shed(b, TAIL); b.wx = (rnd() < 0.5 ? -1 : 1) * (2.6 + 1.6 * rnd()); b.wz = sym(1.6); } else { b.wz = roll * (0.9 + 1.2 * rnd()); b.vane = 1.1; }
    for (let i = 0; i < 16; i++) shard(p.x + sym(2), p.y + sym(1), p.z + sym(3), _e.x * 0.8 + sym(24), _e.y * 0.8 + 5 + sym(18), _e.z * 0.8 + sym(24), 0.9);
    // burning fuel that goes on with it
    for (let i = 0; i < 9; i++) puff(SOOT.ball, p.x + sym(2), p.y + sym(1.2), p.z + sym(2), _e.x * (0.25 + 0.6 * rnd()) + sym(6), _e.y * 0.5 + sym(6) + 3, _e.z * (0.25 + 0.6 * rnd()) + sym(6), 0.85);
  }

  /* Where a body burns, by the piece it is made round: up to two places, its own axes */
  const FIRE = [[[0, 0.35, 2.2], [0, 0.1, 0.2]], [[0, 0.2, -1.2]], [[1.1, 0, 0.2]], [[-1.1, 0, 0.2]]];
  function stepBody(b, dt) {
    b.t += dt;
    const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz), f = Math.exp(-b.drag * v * dt);
    b.vx *= f; b.vy = b.vy * f - 24 * dt; b.vz *= f;
    b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
    const Q = b.g.quaternion, a = Math.sqrt(b.wx * b.wx + b.wy * b.wy + b.wz * b.wz) * dt;
    if (a > 1e-6) Q.multiply(_q.setFromAxisAngle(_v.set(b.wx, b.wy, b.wz).normalize(), a));
    if (b.vane && v > 1) {                        // what still has a tail turns its nose down the way it falls
      _v.set(0, 0, -1).applyQuaternion(Q); _w.set(b.vx / v, b.vy / v, b.vz / v);
      const c = clamp(_v.dot(_w), -1, 1);
      _v.cross(_w);
      if (_v.lengthSq() > 1e-8) Q.premultiply(_q.setFromAxisAngle(_v.normalize(), Math.min(Math.acos(c), b.vane * dt)));
    }
    Q.normalize();
    b.g.position.set(b.x, b.y, b.z);
    const y = surface(b.x, b.z);
    if (b.y <= y + (b.main ? 0.8 : 0.2)) { b.on = false; b.g.visible = false; impact(b, y, b.main ? 1.2 : 0.32); return; }
    // the fuel left in it goes up, and takes another piece off
    if (b.pop && b.t > b.pop) {
      b.pop = 0;
      burst(b.x, b.y, b.z, 0.75, false);
      const w = b.mask & WING_L && (rnd() < 0.5 || !(b.mask & WING_R)) ? WING_L : WING_R;
      if (rnd() < 0.6) { shed(b, b.mask & TAIL && rnd() < 0.4 ? TAIL : w); b.wx += sym(1.5); b.wz += sym(3); }
    }
    const F = FIRE[heart(b.mask)];
    for (let i = 0; i < F.length; i++) {
      _v.set(F[i][0], F[i][1], F[i][2]).applyQuaternion(Q);
      if (b.main) lay(b.fire[i], b.x + _v.x, b.y + _v.y, b.z + _v.z, i ? SOOT.thin : SOOT.trail, i ? 3.4 : 2.0, i ? 1.25 : 1, b.vx, b.vy, b.vz, dt, i ? 0 : 1);
      else if (b.t < 1.9) lay(b.fire[i], b.x + _v.x, b.y + _v.y, b.z + _v.z, SOOT.thin, 1.15, 1.1 - 0.25 * b.t, b.vx, b.vy, b.vz, dt);
    }
  }

  /** Every living target that has been hurt leaves a trail, and it gets worse. */
  function stepHurt(dt) {
    for (const T of G.targets) {
      const h = T.hp / T.maxHp, F = T._hurt || (T._hurt = mark());
      if (!T.alive || h > 0.66 || (T.has === false)) { F.on = false; continue; }
      T.worldPos(_v); velOf(T, _e);
      // whoever hangs on its tail looks right along the trail, and has to see what to shoot at
      const v = _e.length() || 1, k = 1 + 2.2 * smoothstep(0.86, 0.99, _w.copy(_v).sub(camera.position).normalize().dot(_e) / v);
      if (T.kind === 'hardpoint') { lay(F, _v.x, _v.y + 3, _v.z, h < 0.34 ? SOOT.hurt : SOOT.leak, 4.2, 1.7, _e.x, _e.y, _e.z, dt); continue; }
      // from one engine, or beside it once it burns
      _w.set(T.id & 1 ? 1.3 : -1.3, 0.15, h < 0.34 ? 3.2 : 4.6).applyQuaternion(T.model.quaternion).applyQuaternion(T.root.quaternion);
      lay(F, _v.x + _w.x, _v.y + _w.y, _v.z + _w.z, h < 0.34 ? SOOT.hurt : SOOT.leak, (h < 0.34 ? 1.7 : 1.9) * k, 1 / Math.sqrt(k), _e.x, _e.y, _e.z, dt, h < 0.34 ? 0.6 : 0);
    }
    const B = G.boss;
    if (!B) return;
    // where a turret was torn off the bomber, it burns
    for (const h of B.hardpoints) {
      const F = h._stump || (h._stump = mark()), T = BOSS_TURRETS[h.ix];
      if (h.alive) { F.on = false; continue; }
      B.model.localToWorld(_v.set(T[0] * BOSS_K, T[1] * BOSS_K, T[2] * BOSS_K)); velOf(h, _e);
      lay(F, _v.x, _v.y + 1, _v.z, SOOT.hurt, 4.4, 2.0, _e.x, _e.y, _e.z, dt);
    }
  }

  /** The trail of a piece of the bomber (or all of it), in place of FX.smokeTrail's grey one. */
  let step0 = 1 / 60;
  function burnTrail(o) {
    if (o.down) return;
    if (o.mesh && o.mesh.material === bossMats.glow) { o.mesh.visible = false; return; }      // (its engines are out)
    middle(o);
    const F = o._burn || (o._burn = mark()), s = clamp(0.75 + 0.42 * o.trailSize, 1, 2.9), i = 1 / Math.max(step0, 1e-3), k = o.prev && step0 > 0 ? i : 0;
    if (o.fresh) { o.fresh = false; F.on = false; }
    lay(F, _v.x, _v.y, _v.z, SOOT.trail, 2.1 * s, s, (o.pos.x - o.prev.x) * k, (o.pos.y - o.prev.y) * k, (o.pos.z - o.prev.z) * k, step0);
  }
  /** _v = the middle of a piece of the bomber. (Where its mesh stands is the whole bomber's middle: a wing is 20 units from there.) */
  function middle(o) {
    const g = o.mesh && o.mesh.geometry;
    if (!g) return _v.copy(o.pos);
    if (!g.boundingSphere) g.computeBoundingSphere();
    return _v.copy(g.boundingSphere.center).multiply(o.mesh.scale).applyQuaternion(o.mesh.quaternion).add(o.pos);
  }
  /** The game only looks for the sea under the bomber's parts. On land they crash too. */
  function stepChunks() {
    for (const c of bossChunks) {
      if (c.down) continue;
      middle(c);
      const y = surface(_v.x, _v.z);
      if (under === SEA || _v.y > y + 1.5) continue;
      c.down = true; c.mesh.visible = false;
      _hit.x = _v.x; _hit.z = _v.z; _hit.vx = c.vx; _hit.vz = c.vz;
      impact(_hit, y, c.trailSize > 2 ? 1.6 : 0.9);
    }
  }
  const _hit = { x: 0, z: 0, vx: 0, vz: 0 };

  registerSystem('crash', 82, (dt, t) => {
    time = t; step0 = dt;
    if (dt <= 0) return;                          // paused
    for (const b of bodies) if (b.on) stepBody(b, dt);
    if (bossChunks.length) stepChunks();
    stepHurt(dt);
    stepSites(dt);
    stepMarks(dt);
  }, { always: true });

  function crashClear() {
    for (const b of bodies) { b.on = false; b.g.visible = false; }
    for (const m of marks) { m.mesh.visible = false; m.t = 1; m.life = 0; }
    sites.length = 0; sootClear();
  }
  // what the modules before this one call when something happens (nothing, with ?nature=0)
  provide({
    get burst() { return burst; },
    get burnTrail() { return burnTrail; },
    get crashClear() { return crashClear; },
    get crashJet() { return crashJet; },
    get jetHit() { return jetHit; },
  });
  if (G.dev) window.__CRASH = { bodies, sites, GEO, skin, launch, shed, impact, burst, wreck: () => bodies.find((b) => b.on && b.main) || null };
}, 0x43524154);

export {
  landY,
  waterY,
};
