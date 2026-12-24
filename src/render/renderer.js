// VAPOR STRIKE — src/render/renderer.js

import * as THREE from 'three';
import { provide } from '../core/late.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get FX_LOW() { return FX_LOW; }, set FX_LOW(v) { FX_LOW = v; },
  get _prScale() { return _prScale; }, set _prScale(v) { _prScale = v; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: RENDERER
// ══════════════════════════════════════════════════════════════
const scene = new THREE.Scene();
const BASE_FOV = 70;
const camera = new THREE.PerspectiveCamera(BASE_FOV, innerWidth / innerHeight, 0.5, 6200);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
// This scene is FILL-bound, not vertex-bound: the sky dome shades every pixel through a
// multi-pow() shader and is then painted over, the sea is a full-screen lit
// MeshStandardMaterial with a normal map, and 34 alpha cloud billboards sit on top. On a
// DPR-2 laptop the old 1.6 cap rendered 2.56× the pixels of DPR 1 *with* 4× MSAA — the
// single most likely reason a machine misses 60 fps. At this art style MSAA does more for
// edge quality than supersampling does, so the static cap is 1.25 and the devhud system
// (order 99) steps it down further, hysteretically, if G.fps actually falls short.
const PR_MAX = Math.min(devicePixelRatio || 1, 1.25);
const PR_MIN = 0.75;
let _prScale = 1;
// true once adaptive resolution has bottomed out: systems that own an expensive
// fill-bound effect check it and skip themselves. Read by the sun flare (order 91.5).
let FX_LOW = false;
renderer.setPixelRatio(PR_MAX);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;   // filmic roll-off on the sun/whitecaps
renderer.toneMappingExposure = 1.1;
document.getElementById('app').appendChild(renderer.domElement);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const clock = new THREE.Clock();

export {
  BASE_FOV,
  FX_LOW,
  PR_MAX,
  PR_MIN,
  _prScale,
  camera,
  clock,
  renderer,
  scene,
};
