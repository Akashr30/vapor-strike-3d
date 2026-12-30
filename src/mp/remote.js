// VAPOR STRIKE — src/mp/remote.js

import * as THREE from 'three';
import { late } from '../core/late.js';
import { G, nextId, removeTarget } from '../core/boot.js';
import { clamp, clamp01 } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { createSu57 } from '../entities/su57/factory.js';
import { dropLock } from '../combat/lockon.js';
import { FX } from '../fx/effects.js';
import { SFX } from '../audio/sfx.js';
import { NET, hitBox, send } from './net.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: MULTIPLAYER — the other pilots
// A RemotePlayer is another human's jet: a Targetable (§5), so lock-on, the radar,
// the gun assist and every hit test treat it exactly like a bandit, with no special
// casing anywhere. Its pose is NOT simulated here — it is replayed from the 20 Hz
// snapshots its owner sends, a little behind real time so there is nearly always a
// snapshot on each side of the frame to blend between.
//
// How far behind is each jet's own `delay`. On an office network MP_INTERP_MS is plenty.
// Across the internet snapshots arrive later and less evenly, so every arrival measures
// how long the previous one HAD to last (`late`) and the delay follows that — up quickly,
// down slowly, and by bending playback speed a few percent, never by a jump. The snapshots
// carry the time their pilot took them (`at`), so a bumpy connection cannot bend the path.
//
// Damage authority (see mp.py): when OUR guns hit it we report the hit and its owner
// applies it; its hull bar shows the hp its owner last reported. Our missiles are
// for show — the owner's game flies the real one (see match.js) — so a missile
// reaching it here detonates for the eye and deals nothing.
// ══════════════════════════════════════════════════════════════
const MP_INTERP_MS = 120;     // draw a jet at least this far behind real time…
const MP_DELAY_MAX = 450;     // …and at most this far, however bad the connection
const MP_DELAY_PAD = 12;      // ms kept in hand over the latest arrival seen
const MP_LATE_FADE = 0.012;   // ms of `late` forgotten per ms: one hiccup fades in ~10 s
const MP_EXTRAP_S = 0.35;     // past the newest snapshot, coast at most this long
const MP_GUN_SCALE = 0.5;     // a bandit dies to ~15 rounds; a pilot should take ~30
const MP_COSMETIC = 1e-6;     // the damage our display-only missiles carry
const REMOTE_R = 9.0;         // the same generous sphere a bandit gets (E_RADIUS)
const FLASH_GAP = 0.075;      // s between muzzle flashes while a remote fires

const tagsEl = document.getElementById('mpTags');

class RemotePlayer {
  constructor(info) {
    // ---- Targetable interface ----
    this.id = nextId();
    this.kind = 'remote';
    this.alive = true;
    this.hp = 100; this.maxHp = 100;
    this.radius = REMOTE_R;
    this.scoreValue = 0;
    // ---- who ----
    this.pid = info.id;
    this.name = String(info.name || 'PILOT');
    this.color = String(info.color || '#ffffff');
    // ---- the airframe: same split as the player, heading on root, bank on model ----
    this.root = new THREE.Group();
    this.model = new THREE.Group();
    this.model.add(createSu57({ livery: 'enemy', detail: 'high' }));
    this.root.add(this.model);
    this.object3D = this.root;
    this.root.visible = false;               // until the first snapshot lands
    scene.add(this.root);
    // ---- replay state ----
    this.buf = [];                           // snapshots, oldest first
    this.late = 0; this.delay = MP_INTERP_MS;
    this.speed = 90; this.bank = 0; this.fire = false; this.boost = false;
    this.vel = new THREE.Vector3();
    this.prev = new THREE.Vector3();
    this.has = false;
    this.flashT = 0; this.hitT = 0;
    this.tag = makeTag(this);
  }

  worldPos(out) { return out.copy(this.root.position); }

  onHit(damage, hitPos, source) {
    if (!this.alive) return false;
    if (damage <= MP_COSMETIC * 2) return false;      // our missile's display copy
    // the public server counts rounds and works the damage out itself (match.js packs them)
    if (NET.rooms) hitBox.set(this.pid, (hitBox.get(this.pid) || 0) + 1);
    else send({ t: 'hit', target: this.pid, dmg: Math.round(damage * MP_GUN_SCALE * 100) / 100, kind: 'guns' });
    this.hitsOut = (this.hitsOut || 0) + 1;
    this.hitT = 0.16;
    if (typeof SFX !== 'undefined' && SFX.play) SFX.at('hit', this.root.position);
    return false;                            // never "killed" here: its owner says so
  }

  /** One snapshot, stamped `ts` by the server, landing at server time `now`. */
  push(m, ts, now) {
    if (!Array.isArray(m.p) || !Array.isArray(m.q) || typeof ts !== 'number') return;
    // the pilot's own sampling time, unless their clock is plainly wrong
    const at = typeof m.at === 'number' && Math.abs(m.at - ts) < 2000 ? m.at : ts;
    const B = this.buf;
    if (B.length) {
      const last = B[B.length - 1].ts;
      if (at <= last) return;                                // out of order: drop it
      const need = now - last;                               // how long `last` had to last
      if (need > this.late && need < 2000) this.late = need;
    }
    B.push({
      ts: at,
      p: new THREE.Vector3(+m.p[0] || 0, +m.p[1] || 0, +m.p[2] || 0),
      q: new THREE.Quaternion(+m.q[0] || 0, +m.q[1] || 0, +m.q[2] || 0, +m.q[3] || 1).normalize(),
      b: +m.b || 0, mx: +m.mx || 0, s: +m.s || 0,
      hp: typeof m.hp === 'number' ? m.hp : this.hp,
      fire: !!m.fire, ab: !!m.ab,
    });
    if (B.length > 40) B.shift();
  }

  /** Pose for this frame: blend the pair around (now − delay), or coast past the end. */
  step(now, dt) {
    const B = this.buf;
    if (!B.length) return;
    const ms = dt * 1000;
    this.late = Math.max(0, this.late - MP_LATE_FADE * ms);
    const want = clamp(this.late + MP_DELAY_PAD, MP_INTERP_MS, MP_DELAY_MAX);
    this.delay += clamp(want - this.delay, -0.05 * ms, 0.12 * ms);
    const rt = now - this.delay;
    while (B.length > 2 && B[1].ts <= rt) B.shift();
    const a = B[0], z = B[B.length - 1], r = this.root;
    let cur = a;
    if (rt > z.ts) {
      // starved: coast down the last known heading rather than freezing in the air
      const ex = Math.min((rt - z.ts) / 1000, MP_EXTRAP_S);
      _v1.set(0, 0, -1).applyQuaternion(z.q);
      r.position.copy(z.p).addScaledVector(_v1, z.s * ex);
      r.quaternion.copy(z.q);
      this.bank = z.b; this.speed = z.s; this.model.rotation.x = z.mx;
      cur = z;
    } else if (B.length >= 2 && rt >= a.ts) {
      const b = B[1], u = clamp01((rt - a.ts) / Math.max(1, b.ts - a.ts));
      r.position.lerpVectors(a.p, b.p, u);
      r.quaternion.slerpQuaternions(a.q, b.q, u);
      this.bank = a.b + (b.b - a.b) * u;
      this.speed = a.s + (b.s - a.s) * u;
      this.model.rotation.x = a.mx + (b.mx - a.mx) * u;
      cur = u > 0.5 ? b : a;
    } else {
      r.position.copy(a.p); r.quaternion.copy(a.q);   // too early: hold the oldest
      this.bank = a.b; this.speed = a.s; this.model.rotation.x = a.mx;
    }
    this.hp = cur.hp; this.fire = cur.fire; this.boost = cur.ab;
    this.model.rotation.z = -this.bank;
    if (this.has && dt > 1e-5) this.vel.copy(r.position).sub(this.prev).multiplyScalar(1 / dt);
    this.prev.copy(r.position);
    if (!this.has) { this.has = true; if (this.alive) r.visible = true; }
    r.updateMatrixWorld(true);

    if (this.hitT > 0) this.hitT -= dt;
    // its guns: a muzzle flash at the nose is enough to read "they are shooting"
    if (this.alive && this.fire) {
      this.flashT -= dt;
      if (this.flashT <= 0) {
        this.flashT = FLASH_GAP;
        this.model.localToWorld(_v2.set(0, 0.02, -6.25));
        _v1.set(0, 0, -1).applyQuaternion(r.quaternion);
        FX.muzzleFlash(_v2, _v1);
        if (typeof SFX !== 'undefined' && SFX.play) SFX.at('rgun', _v2);
      }
    }
  }

  /** Shot down (or left): a fireball where it was, and it is gone from every list. */
  kill(boom) {
    if (!this.alive) return;
    this.alive = false;
    this.hp = 0;
    removeTarget(this);
    if (G.lock === this) dropLock();
    if (boom && this.has) {
      FX.explosion(this.root.position, 1.5);
      const d = this.root.position.distanceTo(G.player.root.position);
      FX.shake(clamp01(1 - d / 400) * 0.5);
      if (typeof SFX !== 'undefined' && SFX.play) SFX.at('explosion', this.root.position, 1.2);
      if (late.crashJet) late.crashJet(this);          // what falls out of it (fx/crash.js)
    }
    this.root.visible = false;
    this.tag.el.style.display = 'none';
  }

  dispose() {
    if (this.alive) { this.alive = false; removeTarget(this); if (G.lock === this) dropLock(); }
    scene.remove(this.root);
    if (this.tag.el.parentNode) this.tag.el.parentNode.removeChild(this.tag.el);
  }
}

// ── nameplates: DOM, projected after the camera has moved (order 96.3) ──
function makeTag(r) {
  const el = document.createElement('div');
  el.className = 'mpTag';
  el.style.setProperty('--c', r.color);
  el.innerHTML = '<span class="arw"></span><div class="bx"><b></b><i><s></s></i><em></em></div>';
  el.querySelector('b').textContent = r.name;
  el.style.display = 'none';
  if (tagsEl) tagsEl.appendChild(el);
  return { el, bar: el.querySelector('s'), dist: el.querySelector('em'),
    arw: el.querySelector('.arw'), hp: -1, d: -1, edge: null, hit: null };
}

const TAG_LIFT = 2;           // world units above the airframe (the CSS adds a px offset)
const TAG_EDGE = 64;          // px margin when a tag is pinned to the screen edge

function drawTags(remotes, hideId) {
  const W = innerWidth, H = innerHeight;
  camera.updateMatrixWorld();
  for (const r of remotes) {
    const T = r.tag;
    if (!r.alive || !r.has || r.pid === hideId) {
      if (T.el.style.display !== 'none') T.el.style.display = 'none';
      continue;
    }
    _v1.copy(r.root.position); _v1.y += TAG_LIFT;
    const d = r.root.position.distanceTo(camera.position);
    _v2.copy(_v1).applyMatrix4(camera.matrixWorldInverse);       // camera space
    let x, y, edge = false;
    if (_v2.z < -1) {
      _v1.project(camera);
      x = (_v1.x * 0.5 + 0.5) * W; y = (0.5 - _v1.y * 0.5) * H;
      edge = x < TAG_EDGE || x > W - TAG_EDGE || y < TAG_EDGE || y > H - TAG_EDGE;
    } else edge = true;
    let ang = 0;
    if (edge) {
      // off screen or behind: pin to the border, in the direction to turn
      let dx = _v2.x, dy = -_v2.y;
      if (Math.abs(dx) + Math.abs(dy) < 1e-3) dy = 1;
      const hw = W / 2 - TAG_EDGE, hh = H / 2 - TAG_EDGE;
      const k = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
      x = W / 2 + dx * k; y = H / 2 + dy * k;
      ang = Math.atan2(dy, dx);
    }
    if (T.el.style.display === 'none') T.el.style.display = '';
    T.el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
    if (edge !== T.edge) { T.edge = edge; T.el.classList.toggle('edge', edge); }
    if (edge) T.arw.style.transform = 'rotate(' + ang.toFixed(3) + 'rad) translateX(42px)';
    const hp = Math.round(clamp(r.hp, 0, 100));
    if (hp !== T.hp) { T.hp = hp; T.bar.style.width = hp + '%'; }
    const dk = Math.round(d / 100);
    if (dk !== T.d) { T.d = dk; T.dist.textContent = (dk / 10).toFixed(1) + 'K'; }
    const hit = r.hitT > 0;
    if (hit !== T.hit) { T.hit = hit; T.el.classList.toggle('hit', hit); }
  }
}

export {
  MP_COSMETIC,
  MP_GUN_SCALE,
  RemotePlayer,
  drawTags,
};
