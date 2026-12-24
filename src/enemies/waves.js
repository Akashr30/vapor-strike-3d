import * as THREE from 'three';
// VAPOR STRIKE — src/enemies/waves.js

import { late } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { clamp, clamp01, lerp } from '../core/math.js';
import { camera } from '../render/renderer.js';
import { BAR_A_FULL, BAR_A_HURT, BAR_C_BG, BAR_C_LOW, BAR_C_MID, BAR_C_OK, BAR_H, BAR_NEAR, BAR_SC_MAX, BAR_W, BAR_Y, DEV_SPAWN, E_BAR_FAR, E_BAR_MAX, E_MAX_ALIVE, E_SPAWN_GAP, _barF, _barR, _barU, barGeo, enemyStep, faceQuat, spawnEnemy, stepWreck, wrecks, writeBarQuad } from './enemies.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: ENEMIES — WAVES  (order 40)
// ══════════════════════════════════════════════════════════════
function isBossWave(n) { return n > 0 && n % 5 === 0; }
function waveEnemyCount(n) { return isBossWave(n) ? 0 : Math.min(3 + Math.floor((n - 1) * 1.1), 9); }
function aliveEnemies() {
  let k = 0;
  for (let i = 0; i < G.enemies.length; i++) if (G.enemies[i].alive) k++;
  return k;
}

let _spawnT = 0;
// §2 — PUBLIC, because CARRIER's catapult (order 25) and the ?ter= dev seeder both hold
// the wave machine off while the player is not yet flying. It was a module-private `let`
// written from two other sections, which no grep from either side would have shown.
G.waveGrace = 0;

/** Begin wave n. Boss waves spawn no normal enemies. */
function startWave(n) {
  G.wave = n;
  G.waveCount = waveEnemyCount(n);
  G.waveSpawned = 0;
  G.waveState = 'spawning';
  _spawnT = 0.25; G.waveGrace = 0;
  G.flares = G.maxFlares;                 // §7: 3 flares, restocked every wave
  if (typeof late.HUD !== 'undefined' && late.HUD.toast) late.HUD.toast('WAVE ' + n);
  if (isBossWave(n)) {
    // waves 5, 10, 15… are handed to spawnBoss() in the BOSS section
    late.spawnBoss(n);
    G.waveState = 'active';
    G.waveGrace = 2.0;                    // an empty boss wave must not self-clear
  }                                       // in the same frame it started
}

/** Step 9's hook — advance to the next wave. Safe to call from anywhere. */
function nextWave() { startWave((G.wave || 0) + 1); }

registerSystem('enemies', 40, (dt, t) => {
  // ── wave pacing ──
  if (G.waveState === 'idle') startWave(G.wave > 0 ? G.wave : 1);
  if (G.waveState === 'spawning') {
    _spawnT -= dt;
    if (_spawnT <= 0) {
      if (spawnEnemy()) G.waveSpawned++;
      _spawnT = E_SPAWN_GAP;              // pool full? retry on the next beat
    }
    // Also promote on a FULL SKY: waveEnemyCount() reaches 9 from wave 7 while
    // E_MAX_ALIVE is 8, so spawnEnemy() returns null forever and G.waveSpawned would
    // stick at 8 — leaving the wave in 'spawning' for the whole fight, which both lies
    // on the HUD and skips the wave-clear beat (that test lives in the 'active' branch).
    // Promoting keeps escalation past 8 total spawns per wave, which a hard clamp would not.
    if (G.waveSpawned >= G.waveCount || G.enemies.length >= E_MAX_ALIVE) G.waveState = 'active';
  }
  if (G.waveState === 'active') {
    if (G.waveGrace > 0) G.waveGrace -= dt;
    else if (!G.boss && aliveEnemies() === 0) G.waveState = 'clearing';
  }
  // 'clearing' is GAME FLOW's: it owns the slow-mo beat, the banner and nextWave().

  // ── AI + wreckage ──
  for (let i = 0; i < G.enemies.length; i++) {
    const e = G.enemies[i];
    if (e.alive) enemyStep(e, dt, t);
  }
  for (let i = wrecks.length - 1; i >= 0; i--) if (!stepWreck(wrecks[i], dt)) wrecks.splice(i, 1);
});

// Bars run at 92 — AFTER the camera at 90 — so the billboard basis is this
// frame's, not last frame's. {always:true} keeps them correct while paused.
registerSystem('enemybars', 92, () => {
  _barR.set(1, 0, 0).applyQuaternion(camera.quaternion);
  _barU.set(0, 1, 0).applyQuaternion(camera.quaternion);
  _barF.set(0, 0, -1).applyQuaternion(camera.quaternion);
  let n = 0;
  for (let i = 0; i < G.enemies.length && n < E_BAR_MAX; i++) {
    const e = G.enemies[i];
    if (!e.alive) continue;
    const frac = clamp01(e.hp / e.maxHp);
    const al = (frac > 0.999 && e.hitT <= 0) ? BAR_A_FULL : BAR_A_HURT;
    _v1.copy(e.root.position).sub(camera.position);
    if (_v1.dot(_barF) < 14) continue;                     // behind or inside the lens
    const dist = _v1.length();
    if (dist > BAR_NEAR) continue;                         // too far to read anyway

    const sc = clamp(1 + dist / 460, 1, BAR_SC_MAX);       // stay legible with range
    const hw = BAR_W * 0.5 * sc, hh = BAR_H * 0.5 * sc;
    const cx = e.root.position.x, cz = e.root.position.z;
    const cy = e.root.position.y + BAR_Y + 1.8 * (sc - 1);
    const A = frac > 0.5 ? BAR_C_MID : BAR_C_LOW, B = frac > 0.5 ? BAR_C_OK : BAR_C_MID;
    const u = frac > 0.5 ? (frac - 0.5) * 2 : frac * 2;
    let cr = lerp(A[0], B[0], u), cg = lerp(A[1], B[1], u), cb = lerp(A[2], B[2], u);
    if (e.hitT > 0) {                       // every hit strobes that jet's bar white
      const f = clamp01(e.hitT / 0.16);
      cr = lerp(cr, 1, f); cg = lerp(cg, 1, f); cb = lerp(cb, 1, f);
    }
    const vo = n * 8;
    writeBarQuad(vo, cx, cy, cz, hw, hh, BAR_C_BG[0], BAR_C_BG[1], BAR_C_BG[2], al);  // plate
    const iw = hw - 0.11 * sc, ih = hh - 0.10 * sc, fw = iw * frac;
    writeBarQuad(vo + 4, cx + _barR.x * (fw - iw), cy + _barR.y * (fw - iw),
      cz + _barR.z * (fw - iw), fw, ih, cr, cg, cb, al);              // fill
    n++;
  }
  // Second pass: step 11's boss hardpoints share this pool. They are Targetables
  // with hp/maxHp/hitT like any bandit, so the only difference is that their
  // position lives in a world MATRIX (they are children of the bomber) and the bar
  // sits a little higher and smaller so six of them do not merge into one strip.
  if (G.boss) {
    const HPS = G.boss.hardpoints;
    for (let i = 0; i < HPS.length && n < E_BAR_MAX; i++) {
      const h = HPS[i];
      if (!h.alive) continue;
      const frac = clamp01(h.hp / h.maxHp);
      const al = (frac > 0.999 && h.hitT <= 0) ? BAR_A_FULL : BAR_A_HURT;
      h.worldPos(_v2);
      _v1.copy(_v2).sub(camera.position);
      if (_v1.dot(_barF) < 14) continue;
      const dist = _v1.length();
      if (dist > E_BAR_FAR) continue;

      const sc = clamp(1 + dist / 460, 1, BAR_SC_MAX) * 0.82;
      const hw = BAR_W * 0.5 * sc, hh = BAR_H * 0.5 * sc;
      const cy = _v2.y + late.BOSS_BAR_Y + 1.8 * (sc - 1);
      const A = frac > 0.5 ? BAR_C_MID : BAR_C_LOW, B = frac > 0.5 ? BAR_C_OK : BAR_C_MID;
      const u = frac > 0.5 ? (frac - 0.5) * 2 : frac * 2;
      let cr = lerp(A[0], B[0], u), cg = lerp(A[1], B[1], u), cb = lerp(A[2], B[2], u);
      if (h.hitT > 0) {
        const f = clamp01(h.hitT / 0.16);
        cr = lerp(cr, 1, f); cg = lerp(cg, 1, f); cb = lerp(cb, 1, f);
      }
      const vo = n * 8;
      writeBarQuad(vo, _v2.x, cy, _v2.z, hw, hh, BAR_C_BG[0], BAR_C_BG[1], BAR_C_BG[2], al);
      const iw = hw - 0.11 * sc, ih = hh - 0.10 * sc, fw = iw * frac;
      writeBarQuad(vo + 4, _v2.x + _barR.x * (fw - iw), cy + _barR.y * (fw - iw),
        _v2.z + _barR.z * (fw - iw), fw, ih, cr, cg, cb, al);
      n++;
    }
  }
  barGeo.setDrawRange(0, n * 12);
  if (n) {
    // slots are compacted into [0, n), so upload only those — not all 12 capacities
    const bp = barGeo.attributes.position, bc = barGeo.attributes.color;
    bp.updateRange.offset = 0; bp.updateRange.count = n * 8 * 3;
    bc.updateRange.offset = 0; bc.updateRange.count = n * 8 * 4;
    bp.needsUpdate = true; bc.needsUpdate = true;
  }
}, { always: true });

// dev seeding: puts a whole wave in frame before frame 1, with chewed-up health
// so the bars are visible too. Absent from normal play (?spawn=N only).
if (DEV_SPAWN) (function seedEnemies() {
  if (G.wave <= 0) G.wave = 3;
  startWave(G.wave);
  const p = G.player;
  p.forward(_v1);
  _v2.set(-_v1.z, 0, _v1.x).normalize();
  for (let i = 0; i < DEV_SPAWN; i++) {
    const e = spawnEnemy();
    if (!e) break;
    const u = i / Math.max(1, DEV_SPAWN - 1) - 0.5;
    e.root.position.copy(p.root.position)
      .addScaledVector(_v1, 88 + (i % 3) * 40)
      .addScaledVector(_v2, u * 104);
    e.root.position.y = p.root.position.y + 3 + (i % 2) * 11;
    e.root.quaternion.copy(faceQuat(e.root.position, p.root.position));
    e.hp = e.maxHp * (0.22 + 0.7 * ((i * 37) % 100) / 100);
    e.root.updateMatrixWorld(true);
  }
  G.waveSpawned = G.waveCount;
  G.waveState = 'active';
})();

export {
  isBossWave,
  nextWave,
  startWave,
  waveEnemyCount,
};
