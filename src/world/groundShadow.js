// VAPOR STRIKE — src/world/groundShadow.js

import * as THREE from 'three';
import { late } from '../core/late.js';
import { G, registerSystem } from '../core/boot.js';
import { scene } from '../render/renderer.js';
import { SUN_DIR } from '../render/sky.js';
import { NATURE } from './nature.js';
import { seaHeight, seaShore } from './ocean.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v6 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: GROUND SHADOW
// The one §8b suggestion the build skipped. Without it the jet reads as pasted ON the
// water during low passes — nothing anchors it to the surface. Shadow maps are ruled
// out by the perf budget, so this is a single textured quad laid on whatever is below
// (wave crest or terrain), thrown along the sun vector the way a real shadow falls.
// Costs 1 draw call and one 64px texture, and it removes itself above SH_FADE_TOP so
// normal cruising altitude pays nothing at all.
// ══════════════════════════════════════════════════════════════
// Scale note: AGL here is world units (the HUD shows ~3.28 ft per unit) and §12 calls
// AGL < 60 "low", so the blob is tuned to be a low-pass effect — it has faded out well
// before normal combat altitude, where a shadow on the sea would just be noise.
const SH_FADE_TOP = 150;   // fully invisible at this altitude AGL (~490 ft)
const SH_MAX_A    = 0.38;  // opacity sitting right on the deck
const SH_BASE_R   = 7.2;   // half-width at zero altitude; grows as it softens
const SH_THROW_MAX = 34;   // cap the sun-throw: a physically-correct shadow is ~390
                           // units away at cruise, which anchors nothing — this is a
                           // contact cue, so it has to stay under the aircraft

function makeBlobTexture() {
  const S = 64, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0.00, 'rgba(0,0,0,1)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.72)');
  g.addColorStop(1.00, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const shMat = new THREE.MeshBasicMaterial({
  map: makeBlobTexture(), transparent: true, opacity: 0, depthWrite: false,
});
// NATURE: draped over the land and the water as they are drawn (one flat quad cut through
// every slope), so it needs a few more corners
if (seaShore) seaShore.ride(shMat, 0.6, true);
const shMesh = new THREE.Mesh(NATURE ? new THREE.PlaneGeometry(1, 1, 8, 8) : new THREE.PlaneGeometry(1, 1), shMat);
shMesh.geometry.rotateX(-Math.PI / 2);   // baked flat, so no per-frame euler work
shMesh.renderOrder = -1;                 // beneath every additive effect
shMesh.visible = false;
scene.add(shMesh);

// always:true so the blob is guaranteed to be cleared on death/menu — a system that
// simply stops running would leave the last frame's shadow stamped on the sea.
registerSystem('groundshadow', 33, (dt, t) => {
  const playing = G.state === 'playing' || G.state === 'launch';
  const p = G.player && G.player.root.position;
  if (!playing || !p) { shMesh.visible = false; return; }
  // land wins wherever terrain has risen above the waves
  const gh = late.groundHeightAt(p.x, p.z);
  const surf = gh > 0 ? gh : seaHeight(p.x, p.z, t);
  const agl = p.y - surf;
  if (agl <= 0 || agl > SH_FADE_TOP) { shMesh.visible = false; return; }
  const k = 1 - agl / SH_FADE_TOP;
  // lean along the sun vector, as a real shadow does as you climb — but clamped
  const spread = Math.min(agl / Math.max(SUN_DIR.y, 0.12), SH_THROW_MAX);
  shMesh.position.set(p.x - SUN_DIR.x * spread, surf + 0.45, p.z - SUN_DIR.z * spread);
  G.player.forward(_v6);
  shMesh.rotation.y = Math.atan2(_v6.x, _v6.z);   // keep it aligned with the airframe
  const r = SH_BASE_R + agl * 0.11;               // widens and softens with height
  shMesh.scale.set(r * 2, 1, r * 2 * 1.18);       // slightly long, hinting the planform
  shMat.opacity = SH_MAX_A * k * k;               // squared: no smudge left at altitude
  shMesh.visible = true;
}, { always: true });


