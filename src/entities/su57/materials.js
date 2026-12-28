// VAPOR STRIKE — src/entities/su57/materials.js

import * as THREE from 'three';
import { NATURE } from '../../world/nature.js';
import { LIVERY, makeCamoTexture, makeFinTexture, makeNozzleTexture } from './liveries.js';

// ══════════════════════════════════════════════════════════════
// SECTION: Su-57 — MATERIALS
// ══════════════════════════════════════════════════════════════
const _matCache = new Map();
function su57Materials(livery, detail) {
  const key = livery + ':' + detail;
  if (_matCache.has(key)) return _matCache.get(key);
  const P = LIVERY[livery] || LIVERY.player;
  const m = {
    body: new THREE.MeshStandardMaterial({
      map: makeCamoTexture(livery, detail), color: P.tint, vertexColors: true,
      roughness: 0.74, metalness: 0.14, flatShading: true,
    }),
    fin: new THREE.MeshStandardMaterial({
      map: makeFinTexture(livery, detail), color: P.tint,
      roughness: 0.62, metalness: 0.24, flatShading: true,
    }),
    dark: new THREE.MeshStandardMaterial({ color: P.dark, roughness: 0.85, metalness: 0.1, flatShading: true }),
    // openings are single quads seen from either side, so they must be double-sided
    hole: new THREE.MeshStandardMaterial({ color: 0x11151a, roughness: 1, metalness: 0, side: THREE.DoubleSide }),
    hot: new THREE.MeshStandardMaterial({
      map: makeNozzleTexture(), color: P.metal, roughness: 0.52, metalness: 0.55, flatShading: true,
    }),
    // NATURE: the disc is only the dark of a cold engine (the parked jets'); fx/burner.js lights the others
    glow: new THREE.MeshBasicMaterial({ color: NATURE ? 0x08080a : P.glow }),
    glass: new THREE.MeshStandardMaterial({
      color: P.glass, roughness: 0.08, metalness: 0.55, transparent: true, opacity: 0.74,
      emissive: P.glass, emissiveIntensity: 0.55,
    }),
    accent: new THREE.MeshStandardMaterial({ color: P.trim, roughness: 0.55, metalness: 0.3, flatShading: true }),
  };
  if (NATURE) m.hot.color.multiplyScalar(0.45);      // burnt metal: in the sun the petals shone like cream paint
  _matCache.set(key, m);
  return m;
}

export {
  su57Materials,
};
