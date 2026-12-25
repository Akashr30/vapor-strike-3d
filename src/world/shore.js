// VAPOR STRIKE — src/world/shore.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { renderer } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';
import { natBake } from './landArt.js';
import { seaShore } from './ocean.js';
import { islGen, islMeshes } from './world.js';
import { _terOX, _terOZ, terMesh } from './terrain.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SHORE — the height map the sea reads  (order 34.5, NATURE only)
//
// ocean.js needs the height of the ground under every drop of water: for how clear it
// is, where its waves break, how far the swell runs in. Asking the height fields for
// that on the CPU gave one land/sea bit per 12 units. Here the GPU simply looks at the
// land from straight above: the very meshes that are drawn (the mainland's rings and
// every island, sharing their buffers, so nothing is uploaded) are rendered into a
// 1024² map that covers the terrain's whole reach, 4.25 units to a texel. The waterline
// it gives is therefore the waterline on screen, always.
//   red   = height of the ground, world units (deep where there is none)
//   green = land 1 / sea 0; its mips are "how near is the coast"
// It is redrawn only when the terrain re-snaps (every 68 units, 16 texels exactly, so
// nothing shimmers) or an island moves: about a third of a millisecond, twice a second.
// ══════════════════════════════════════════════════════════════
const GROUND_S = 1024, GROUND_DEEP = -40;
if (NATURE && seaShore) {
  let bake = null, map = null;
  natQuiet(() => {
    const ext = renderer.extensions;
    const half = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
    if (!half) return;                           // (no such GPU is known; the sea then has no shore)
    map = new THREE.WebGLRenderTarget(GROUND_S, GROUND_S, { format: THREE.RGFormat, type: THREE.HalfFloatType,
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    const C = seaShore.U.seaGC.value;
    const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { uC: { value: C } },
      vertexShader: `uniform vec2 uC; varying float vY;
void main() { vec4 w = modelMatrix * vec4( position, 1.0 ); vY = w.y;
  gl_Position = vec4( ( w.xz - uC ) / ${seaShore.R.toFixed(1)}, 0.5 - w.y / 700.0, 1.0 ); }`,
      fragmentShader: `varying float vY;
void main() { gl_FragColor = vec4( vY, smoothstep( -0.7, 0.7, vY ), 0.0, 1.0 ); }` });
    const sc = new THREE.Scene(), cam = new THREE.Camera();
    sc.matrixWorldAutoUpdate = false;            // (or three would put the terrain back at the origin)
    // an empty map is deep water: a floor under everything, drawn first
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ depthTest: false, depthWrite: false,
      vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: `void main() { gl_FragColor = vec4( ${GROUND_DEEP.toFixed(1)}, 0.0, 0.0, 1.0 ); }` }));
    floor.renderOrder = -1;
    const ter = new THREE.Mesh(terMesh.geometry, mat), isl = islMeshes.map((m) => new THREE.Mesh(m.geometry, mat));
    for (const m of [floor, ter, ...isl]) { m.frustumCulled = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false; sc.add(m); }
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
    // dev: read the map back at a world point → [ground height, land 0..1]
    if (G.dev) window.__SHORE = { map, bakes: () => n, at: (x, z) => {
      const b = new Uint16Array(4), t = (v, c) => Math.floor(((v - c) / (2 * seaShore.R) + 0.5) * GROUND_S);
      renderer.readRenderTargetPixels(map, t(x, ox), t(z, oz), 1, 1, b);
      return [THREE.DataUtils.fromHalfFloat(b[0]), THREE.DataUtils.fromHalfFloat(b[1])];
    } };
  }
}
