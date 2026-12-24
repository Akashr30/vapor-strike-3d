// VAPOR STRIKE — src/combat/collisions.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { clamp01 } from '../core/math.js';
import { E_RAM_R } from '../enemies/enemies.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3();
// names an earlier module needs at run time (see core/late.js)
provide({
  get registerProjectiles() { return registerProjectiles; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: COLLISIONS  (order 70)
// One generic resolver, so weapon steps never write a hit test. A weapon step
// registers its POOL once; every live projectile is swept (prev → pos, so fast
// tracers cannot tunnel) against every Targetable sphere, and damage is applied
// through Targetable.onHit (§5). Mid-air collisions with the player live here too.
// ══════════════════════════════════════════════════════════════
const PLAYER_R = 4.2;
const PROJECTILES = [];
const _hitPos = new THREE.Vector3();
const _prevPP = new THREE.Vector3();   // player position last frame — ram sweep origin

/**
 * @param name  string, unique — debugging only
 * @param list  array of pooled projectiles. Live entries expose:
 *              alive:boolean, pos:Vector3, prev:Vector3 (last frame; optional),
 *              radius:number, damage:number
 * @param opts  { vsTargets=true, vsPlayer=false, source='player',
 *                onImpact(proj, target|null, hitPos) }  — onImpact defaults to
 *              retiring the projectile (proj.alive = false).
 */
function registerProjectiles(name, list, opts = {}) {
  const spec = {
    name, list,
    vsTargets: opts.vsTargets !== false,
    vsPlayer: !!opts.vsPlayer,
    source: opts.source || 'player',
    onImpact: opts.onImpact || null,
  };
  PROJECTILES.push(spec);
  return spec;
}

// closest approach of segment a→b to sphere (c, r). Leaves the contact point in _v6.
function segSphere(a, b, c, r) {
  _v4.copy(b).sub(a);
  const ab2 = _v4.lengthSq();
  let u = 0;
  if (ab2 > 1e-8) { _v5.copy(c).sub(a); u = clamp01(_v5.dot(_v4) / ab2); }
  _v6.copy(a).addScaledVector(_v4, u);
  return _v6.distanceToSquared(c) <= r * r;
}

registerSystem('collisions', 70, () => {
  const T = G.targets, pp = G.player.root.position;
  for (let s = 0; s < PROJECTILES.length; s++) {
    const spec = PROJECTILES[s], list = spec.list;
    for (let i = 0; i < list.length; i++) {
      const pr = list[i];
      if (!pr || !pr.alive) continue;
      const from = pr.prev || pr.pos, pRad = pr.radius || 0;
      let hit = null;
      if (spec.vsTargets) {
        for (let k = 0; k < T.length; k++) {
          const tg = T[k];
          if (!tg.alive) continue;
          tg.worldPos(_v1);
          if (segSphere(from, pr.pos, _v1, tg.radius + pRad)) { hit = tg; break; }
        }
      }
      if (!hit && spec.vsPlayer && segSphere(from, pr.pos, pp, PLAYER_R + pRad)) {
        _hitPos.copy(_v6);
        late.damagePlayer(pr.damage || 8, spec.name);
        if (spec.onImpact) spec.onImpact(pr, null, _hitPos); else pr.alive = false;
        continue;
      }
      if (hit) {
        _hitPos.copy(_v6);                     // scratch: consume it immediately
        hit.onHit(pr.damage || 10, _hitPos, spec.source);
        if (spec.onImpact) spec.onImpact(pr, hit, _hitPos); else pr.alive = false;
      }
    }
  }
  // Flying through an enemy. SWEPT like every other hit test in the file: a point
  // test on a 170–290 u/s closing rate silently stops firing below ~30 fps, which made
  // the punishment frame-rate dependent. The kill DOES score — a head-on merge is not
  // fully avoidable, so charging the player 18 hull *and* denying the 100 points read
  // as a bug rather than as a mistake.
  const rr = E_RAM_R + PLAYER_R;
  for (let i = G.enemies.length - 1; i >= 0; i--) {
    const e = G.enemies[i];
    if (!e.alive) continue;
    if (segSphere(_prevPP, pp, e.root.position, rr)) {
      late.damagePlayer(11, 'collision');
      late.FX.shake(0.6);
      late.killTarget(e, true);
    }
  }
  _prevPP.copy(pp);                          // sweep origin for the next frame
});

export {
  registerProjectiles,
};
