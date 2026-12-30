// VAPOR STRIKE — src/world/natureWarm.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { scene } from '../render/renderer.js';
import { natBoot, natSoon } from './landArt.js';
import { NATURE, natQuiet } from './nature.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SHADER WARM-UP — every program the flight will need, drawn once at boot
//                                                              (order 99.9, NATURE only)
//
// three.js compiles a material's program the first time an object using it is DRAWN,
// and on the Mac's Metal GPU the first draw of a program costs 200–450 ms (ANGLE turns
// it into a Metal library and a pipeline). Every FX pool, tracer ribbon, missile and
// marker in this game is created hidden and first drawn in the middle of a fight —
// which is exactly when a quarter-second freeze hurts most.
//
// So on its first frame (the start screen, or frame 1 of an autostart) this module
// draws a stand-in for everything the game can draw, in the real scene pass, with the
// real lights and fog, into the real framebuffer — the program AND the Metal pipeline
// (blend, vertex layout, render target) are then built while nothing is moving:
//  • every renderable already in the scene (hidden pools, empty ribbons, LOD meshes
//    with no instances yet) gets a PROXY: the same object type sharing its real
//    geometry and material, so the program key and the vertex layout are identical.
//  • things the game only builds later (the enemy missile pool is made on the first
//    launch) get a LOOK-ALIKE: a material with the same program-defining parameters on
//    a geometry with the same attribute layout. Creating the game's real objects early
//    would shift the Math.random stream (three draws it for every uuid) and change the
//    single-player run, so the look-alikes are throwaways built here, inside natQuiet.
//  • nothing shows: each stand-in is collapsed to a point 10 units BEHIND the camera
//    (zero scale), and drawn through a 1×1 scissor in case a shader ignores its
//    matrices; an empty draw range or instance count is lifted to one primitive for
//    that draw only and put back straight after.
// Before that frame every program is handed to the driver: the big ones the moment they are
// made (natSoon, landArt.js), the rest here, all at once. It builds them side by side while the
// rest of the game starts, and the frame then only waits for the slowest. Asked for one by one,
// as they are drawn, they add up to seconds on a browser's very first visit.
//
// The stand-ins leave the scene after that one frame but stay referenced here, so the
// look-alike materials are never disposed (that would release their programs).
// With ?nature=0 this module creates, adds and registers nothing.
// ══════════════════════════════════════════════════════════════

const WARM = [];                          // the stand-ins, kept alive (see the banner)
const _wv = new THREE.Vector3(), _ws = new THREE.Vector4();
let _wsOn = false, _wDR = 0, _wIC = -1, _wOC = -1;

/** Collapse a stand-in behind the lens and open its draw for one primitive. */
function warmBefore(r, sc, cam, geo) {
  _wv.set(0, 0, 10).applyMatrix4(cam.matrixWorld);
  this.matrixWorld.makeScale(0, 0, 0).setPosition(_wv);
  r.getScissor(_ws); _wsOn = r.getScissorTest();
  r.setScissor(0, 0, 1, 1); r.setScissorTest(true);
  _wDR = geo.drawRange.count;
  if (_wDR === 0) geo.drawRange.count = 3;
  _wIC = geo.isInstancedBufferGeometry && geo.instanceCount === 0 ? 0 : -1;
  if (_wIC === 0) geo.instanceCount = 1;
  _wOC = this.isInstancedMesh && this.count === 0 ? 0 : -1;
  if (_wOC === 0) this.count = 1;
}
function warmAfter(r, sc, cam, geo) {
  geo.drawRange.count = _wDR;
  if (_wIC === 0) geo.instanceCount = 0;
  if (_wOC === 0) this.count = 0;
  r.setScissor(_ws); r.setScissorTest(_wsOn);
}

/** A stand-in of object o's own type, sharing its geometry and material. */
function proxyOf(o) {
  let p;
  if (o.isInstancedMesh) {
    p = new THREE.InstancedMesh(o.geometry, o.material, 1);
    if (o.instanceColor) p.instanceColor = o.instanceColor;
  } else if (o.isSprite) p = new THREE.Sprite(o.material);
  else if (o.isPoints) p = new THREE.Points(o.geometry, o.material);
  else if (o.isLineSegments) p = new THREE.LineSegments(o.geometry, o.material);
  else if (o.isLineLoop) p = new THREE.LineLoop(o.geometry, o.material);
  else if (o.isLine) p = new THREE.Line(o.geometry, o.material);
  else if (o.isMesh && !o.isSkinnedMesh) p = new THREE.Mesh(o.geometry, o.material);
  else return null;
  p.layers.mask = o.layers.mask;
  return p;
}

/** A throwaway geometry with the given attribute layout {name: itemSize}, one triangle. */
function geoOf(layout) {
  const g = new THREE.BufferGeometry();
  for (const k in layout) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(3 * layout[k]), layout[k]));
  return g;
}

// Look-alikes for what the game creates only on first use. Each line is the object
// type, the attribute layout of its geometry and the program-defining material
// parameters (colours, roughness and the like are uniforms — they do not matter).
const LOOKS = [
  // the enemy missile pool (combat/enemyWeapons.js makeEMissile on the first launch):
  // mslGeo is a lathe with vertex colours, emslMat a flat-shaded vertex-colour standard
  () => new THREE.Mesh(geoOf({ position: 3, normal: 3, uv: 2, color: 3 }),
    new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true })),
];

function warmBoot() {
  natQuiet(() => {
    scene.traverse((o) => {
      if (!o.material || (!o.geometry && !o.isSprite)) return;
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      if (!ms.some((m) => m.visible)) return;
      const p = proxyOf(o);
      if (p) WARM.push(p);
    });
    for (const f of LOOKS) WARM.push(f());
  }, 0x5741524D);
  for (const p of WARM) {
    p.frustumCulled = false;
    p.matrixAutoUpdate = false; p.matrixWorldAutoUpdate = false;
    p.onBeforeRender = warmBefore; p.onAfterRender = warmAfter;
  }
  for (const p of WARM) scene.add(p);
  natSoon(scene);
  for (const p of WARM) scene.remove(p);
  natQuiet(natBoot, 0x424F4F54);              // all the programs are on their way: now paint what the boot has to paint
  let phase = 0;
  registerSystem('naturewarm', 99.9, () => {
    if (phase > 1) return;
    // frame 1: in for this frame's render; frame 2: out again for good
    if (phase === 0) { for (const p of WARM) scene.add(p); } else { for (const p of WARM) scene.remove(p); }
    phase++;
  }, { always: true });
  if (G.dev) window.__WARM = WARM;
}

if (NATURE) warmBoot();
