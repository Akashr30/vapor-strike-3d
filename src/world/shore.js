// VAPOR STRIKE — src/world/shore.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { renderer } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';
import { natBake, natCompile } from './landArt.js';
import { seaShore } from './ocean.js';
import { islBuildAll, islGen, islMeshes } from './world.js';
import { _terOX, _terOZ, terMesh, terShoreGLSL } from './terrain.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SHORE — the height map the sea reads  (order 34.5, NATURE only)
//
// The sea needs the height of the ground under every drop of water: for how clear it is,
// where its waves break, how far the swell runs in, and where it ENDS. Asking the height
// fields for that on the CPU gave one land/sea bit per 12 units. Here the GPU simply looks at
// the land from straight above: the very meshes that are drawn (the mainland's rings and
// every island, sharing their buffers, so nothing is uploaded) are rendered into a 1024² map
// that covers the terrain's whole reach, 4.25 units to a texel.
//   red   = height of the ground, world units (deep where there is none)
//   green = land 1 / sea 0; its mips are "how near is the coast"
//   blue  = the same height between -14 and +8 only: from far off its average still crosses
//           zero at the waterline, where red's is pulled about by the hills behind
//   alpha = how high the land rises in front of the sun there (land.js aMat.w), for the grass
// THE WATERLINE IS A CURVE, not the place where two meshes cut each other. A mesh of 17-unit
// cells (68 far off) can only give a coast of straight pieces, another one every time it
// is refined, so for the mainland the map takes the height near the shore from the field
// itself, per texel (terrain.js terShoreY()), and waves.js draws the water up to that line.
// It is redrawn only when the terrain re-snaps (every 68 units, 16 texels exactly, so
// nothing shimmers) or an island moves: about half a millisecond, once or twice a second.
// ══════════════════════════════════════════════════════════════
const GROUND_S = 1024, GROUND_DEEP = -40;
if (NATURE) islBuildAll();                       // (the mainland stands: its islands can be fitted to its shore)
if (NATURE && seaShore) {
  let bake = null, map = null;
  natQuiet(() => {
    const ext = renderer.extensions;
    const half = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
    if (!half) return;                           // (no such GPU is known; the sea then has no shore)
    map = new THREE.WebGLRenderTarget(GROUND_S, GROUND_S, { format: THREE.RGBAFormat, type: THREE.HalfFloatType, depthBuffer: false,
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    const C = seaShore.U.seaGC.value;
    // (whatever stands higher wins: the blend keeps the greater value, no depth needed)
    const look = (near) => new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, uniforms: { uC: { value: C } },
      vertexShader: `attribute vec4 aMat; uniform vec2 uC; varying vec3 vP; varying float vHz;
void main() { vec4 w = modelMatrix * vec4( position, 1.0 ); vP = vec3( w.x - uC.x, w.y, w.z - uC.y ); vHz = aMat.w;
  gl_Position = vec4( vP.xz / ${seaShore.R.toFixed(1)}, 0.0, 1.0 ); }`,
      fragmentShader: `uniform vec2 uC; varying vec3 vP; varying float vHz;
${near ? terShoreGLSL() : ''}
void main() { float y = ${near ? 'terShoreY( vP.xz, uC, vP.y )' : 'vP.y'};
  gl_FragColor = vec4( y, smoothstep( -0.7, 0.7, y ), clamp( y, -14.0, 8.0 ), vHz ); }` });
    const mat = look(false);
    const sc = new THREE.Scene(), cam = new THREE.Camera();
    sc.matrixWorldAutoUpdate = false;            // (or three would put the terrain back at the origin)
    // an empty map is deep water: a floor under everything, drawn first
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ depthTest: false, depthWrite: false,
      vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: `void main() { gl_FragColor = vec4( ${GROUND_DEEP.toFixed(1)}, 0.0, -14.0, 0.0 ); }` }));
    floor.renderOrder = -1;
    const ter = new THREE.Mesh(terMesh.geometry, look(true)), isl = islMeshes.map((m) => new THREE.Mesh(m.geometry, mat));
    for (const m of [floor, ter, ...isl]) { m.frustumCulled = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false; sc.add(m); }
    natCompile(map, sc, cam);
    bake = natBake(map, () => {
      C.set(_terOX, _terOZ);
      ter.geometry = terMesh.geometry;           // the terrain draws from two copies in turn
      ter.matrixWorld.makeTranslation(_terOX, 0, _terOZ);
      renderer.render(sc, cam);
    });
    seaShore.U.seaGround.value = map.texture;
  }, 0x53484f53);
  if (bake) {
    let ox = _terOX, oz = _terOZ, gen = islGen, n = 1;
    registerSystem('shore', 34.5, () => {
      if (ox === _terOX && oz === _terOZ && gen === islGen) return;
      ox = _terOX; oz = _terOZ; gen = islGen; n++;
      bake();
    }, { always: true });
    // dev: read the map back at a world point → [ground height, land 0..1, height near the shore]
    if (G.dev) window.__SHORE = { map, bakes: () => n, at: (x, z) => {
      const b = new Uint16Array(4), t = (v, c) => Math.floor(((v - c) / (2 * seaShore.R) + 0.5) * GROUND_S);
      renderer.readRenderTargetPixels(map, t(x, ox), t(z, oz), 1, 1, b);
      return Array.from(b.subarray(0, 3), THREE.DataUtils.fromHalfFloat);
    } };
  }
}
