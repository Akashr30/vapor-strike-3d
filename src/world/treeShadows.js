// VAPOR STRIKE — src/world/treeShadows.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { smoothstep } from '../core/math.js';
import { FX_LOW, camera, renderer } from '../render/renderer.js';
import { SUN_DIR } from '../render/sky.js';
import { NATURE, natQuiet } from './nature.js';
import { natBake, natCompile, natLater } from './landArt.js';
import { SHM_S, SUN_U, shadowRT } from './land.js';
import { IMP_AZ, IMP_EL, IMP_IN, TREE_GEO, TREE_TEX } from './treeArt.js';
import { SPECIES, SP_FAR, TR_INST, TR_PICK, TR_U, treeGen } from './trees.js';
import { terRenderedY } from './terrain.js';

// ══════════════════════════════════════════════════════════════
// SECTION: TREE SHADOWS — what stands a forest on its ground  (order 36.5, NATURE only)
//
// The sun looks at the woods from its own side and writes down how far it can see: one
// depth map holding two square boxes, a sharp one round the ground just ahead of the
// camera and a wide one round everything near. land.js and trees.js then ask it, for any
// point, whether a tree stands in front of the sun there (treeLight()).
//
//  • THE CASTERS are the far cards of trees.js, turned to face the sun instead of the
//    camera: same instances, same buffers, nothing extra to upload, two triangles a
//    tree, and the photograph gives the shadow the crown's real outline.
//  • IT IS DRAWN ONLY WHEN IT HAS TO BE: when the view has moved a good way from where a
//    box stands, when trees near it changed, or when the sun has. One box a frame at
//    most. A box moves in whole texels, so standing shadows never crawl.
//  • THE LAND casts none here: hills shade through the painter's horizon angle.
//  • At dusk the sun sinks so low that every shadow would run to the horizon: they fade
//    out with it. On a machine at the bottom of the quality ladder they are off.
// ══════════════════════════════════════════════════════════════
const BOXES = [
  { half: 215, ahead: 120, slack: 26, wait: 10, deep: 900 },      // sharp: 0.42 units to a texel
  { half: 860, ahead: 420, slack: 110, wait: 45, deep: 2600 },    // wide
];
if (NATURE && shadowRT) {
  const X = new THREE.Vector3(), Y = new THREE.Vector3(), P = new THREE.Vector3(), F = new THREE.Vector3();
  const uM = { value: new THREE.Matrix4() }, clip = new THREE.Matrix4().set(2, 0, 0, -1, 0, 2, 0, -1, 0, 0, 2, -1, 0, 0, 0, 1);
  let draw = null, bakes = 0, sunY = -1, sunX = 0;
  natQuiet(() => {
    const src = SPECIES[SP_FAR].geo, geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', TREE_GEO.card.attributes.position); geo.setIndex(TREE_GEO.card.index);
    for (const n of ['aA', 'aB', 'aC']) geo.setAttribute(n, src.attributes[n]);
    const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, colorWrite: false,
      uniforms: Object.assign({ uShM: uM }, TR_U, TREE_TEX, SUN_U),
      vertexShader: `uniform mat4 uShM; varying vec4 vQ; varying vec3 vB;
${TR_INST}
void main() {
  trInst();
  vec2 z = trSize(); int v = int( floor( aB.z ) );
  vec3 E = uImpE[ v ], c = aA.xyz + vec3( 0.0, E.z * z.y, 0.0 );
  trCard( c, uNatSun, E, z.x, z.y );
  vQ = vec4( position.xy, trCardF );
  vB = vec3( float( v & 1 ) * ${IMP_AZ.toFixed(1)}, float( v >> 1 ) * ${IMP_EL.toFixed(1)}, trA );
  gl_Position = trA <= 0.0 || aA.w <= 0.0 ? vec4( 2.0, 2.0, 2.0, 1.0 ) : uShM * vec4( trCardP, 1.0 );
}`,
      fragmentShader: `uniform sampler2D uImpC; varying vec4 vQ; varying vec3 vB;
${TR_PICK}
void main() {
  vec2 uv = trPick( vQ.xy, floor( vQ.z + 0.5 ), floor( vQ.w + 0.5 ), vB.xy );
  if ( vB.z <= trIgn( gl_FragCoord.xy ) || textureGrad( uImpC, uv, dFdx( vQ.xy ) * ${(IMP_IN / 32).toFixed(4)}, dFdy( vQ.xy ) * ${(IMP_IN / 32).toFixed(4)} ).a < 0.42 ) discard;
  gl_FragColor = vec4( 1.0 );
}` });
    const mesh = new THREE.Mesh(geo, mat), sc = new THREE.Scene(), cam = new THREE.Camera();
    mesh.frustumCulled = false; sc.add(mesh); natCompile(shadowRT, sc, cam);
    let auto = true;
    draw = (b) => {
      const B = BOXES[b];
      geo.instanceCount = SPECIES[SP_FAR].count;
      uM.value.multiplyMatrices(clip, B.M);
      // half of the map only: the other box's shadows stay
      shadowRT.viewport.set(b * SHM_S, 0, SHM_S, SHM_S);
      shadowRT.scissor.copy(shadowRT.viewport); shadowRT.scissorTest = true;
      const keep = renderer.getRenderTarget();
      auto = renderer.autoClear; renderer.autoClear = false;
      renderer.setRenderTarget(shadowRT);
      renderer.clear(true, true, false);
      if (geo.instanceCount > 0) renderer.render(sc, cam);
      renderer.autoClear = auto;
      renderer.setRenderTarget(keep);
      shadowRT.scissorTest = false; shadowRT.viewport.set(0, 0, 2 * SHM_S, SHM_S);
      bakes++;
    };
    for (const B of BOXES) { B.M = new THREE.Matrix4(); B.cx = B.cy = B.cz = 1e9; B.gen = -1; B.at = -1e9; }
  }, 0x5AAD0);

  /** Point box b at the ground `ahead` of the camera; true if it had to move. */
  const aim = (b, force) => {
    const B = BOXES[b], c = camera.position;
    P.set(c.x + F.x * B.ahead, 0, c.z + F.z * B.ahead);
    P.y = Math.max(0, terRenderedY(P.x, P.z));
    const px = P.dot(X), py = P.dot(Y), pz = P.dot(SUN_DIR);
    if (!force && Math.abs(px - B.cx) < B.slack && Math.abs(py - B.cy) < B.slack && Math.abs(pz - B.cz) < B.slack * 3) return false;
    const t = 2 * B.half / SHM_S;                 // whole texels
    B.cx = Math.round(px / t) * t; B.cy = Math.round(py / t) * t; B.cz = Math.round(pz / 20) * 20;
    const s = 0.5 / B.half, d = 0.5 / B.deep;
    // world → the box, 0..1 on each axis, depth growing away from the sun
    B.M.set(X.x * s, X.y * s, X.z * s, 0.5 - B.cx * s, Y.x * s, Y.y * s, Y.z * s, 0.5 - B.cy * s,
      -SUN_DIR.x * d, -SUN_DIR.y * d, -SUN_DIR.z * d, 0.5 + B.cz * d, 0, 0, 0, 1);
    return true;
  };
  const step = (all) => {
    const k = FX_LOW ? 0 : 0.92 * smoothstep(0.05, 0.13, SUN_DIR.y);
    SUN_U.uShK.value = k;
    if (k <= 0) return;
    const turned = Math.abs(SUN_DIR.y - sunY) > 0.0015 || Math.abs(SUN_DIR.x - sunX) > 0.0015;
    if (turned) {
      sunY = SUN_DIR.y; sunX = SUN_DIR.x;
      X.set(SUN_DIR.z, 0, -SUN_DIR.x).normalize(); Y.crossVectors(SUN_DIR, X);
    }
    camera.getWorldDirection(F); F.y = 0; if (F.lengthSq() > 1e-6) F.normalize();
    for (let b = 0; b < BOXES.length; b++) {
      const B = BOXES[b];
      if (turned) B.turn = true;
      if (!aim(b, B.turn || all) && !(B.gen !== treeGen && G.frame - B.at >= B.wait)) continue;
      B.turn = false; B.gen = treeGen; B.at = G.frame;
      SUN_U[b ? 'uShB' : 'uShA'].value.copy(B.M);
      draw(b);
      if (!all) break;                            // (the other one next frame)
    }
  };
  // a restored context comes back empty: draw both again
  natQuiet(() => natBake(shadowRT, () => { renderer.clear(); for (const B of BOXES) B.at = -1e9, B.gen = -1; }), 0x5AAD1);
  natLater(() => step(true));                     // (it needs the far trees' pictures)
  registerSystem('treeShadows', 36.5, () => step(false), { always: true });
  if (G.dev) window.__SHADE = { bakes: () => bakes, BOXES, rt: shadowRT, step };
}
