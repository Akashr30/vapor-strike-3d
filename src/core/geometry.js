// VAPOR STRIKE — src/core/geometry.js

import * as THREE from 'three';

// Pure geometry helpers shared by the carrier and the boss. They take a geometry and
// return it; nothing here touches game state, so the module can load as early as it
// likes — and must, because the carrier builds its hull with them during startup.
// UV straight off two model axes at a fixed world scale, so the plate grid is the
// same size on every part. ui/vi are position component indices (0=x, 1=y, 2=z).
function bossUV(geo, ui, vi, k) {
  const p = geo.attributes.position, a = p.array, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = a[i * 3 + ui] * k; uv[i * 2 + 1] = a[i * 3 + vi] * k; }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}
// ExtrudeGeometry is non-indexed and mergeGeos needs an index on every input.
function bossIndex(geo) {
  if (!geo.index) {
    const n = geo.attributes.position.count, a = new Array(n);
    for (let i = 0; i < n; i++) a[i] = i;
    geo.setIndex(a);
  }
  return geo;
}

export {
  bossIndex,
  bossUV,
};
