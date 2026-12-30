// VAPOR STRIKE — src/render/lensFlare.js

import * as THREE from 'three';
import { late } from '../core/late.js';
import { registerSystem } from '../core/boot.js';
import { damp, smoothstep } from '../core/math.js';
import { FX_LOW, camera, scene } from './renderer.js';
import { SUN_DIR } from './sky.js';
import { NATURE } from '../world/nature.js';

// ══════════════════════════════════════════════════════════════
// SECTION: ATMOSPHERE — sun lens flare  (order 91.5)
// A lens artefact, so it is built in SCREEN space and lives on the LENS: ten quads
// strung along the sun→screen-centre axis, additive, depth-test off, in ONE mesh
// (1 draw call, 20 tris). Four things gate it, and the gating is the whole trick —
// an ungated flare reads as a sticker on the glass:
//   • how directly the lens faces the sun (smoothstep on the dot, so it blooms in
//     as you turn into it and is gone when the sun is off the shoulder),
//   • the sun's own elevation, so a sun on the waterline cannot flare from below it,
//   • the GROUND: the sun ray is marched against groundHeightAt(), one sample per
//     frame round-robin, and the whole flare fades as a headland or a mountain
//     crosses the disc. At dusk the sun sits 2° up, so this fires constantly.
//   • the CLOUD LAYER, tested every frame — the clouds already draw over the sun
//     sprites, so a flare blazing through an overcast was the one visible lie.
// Registered at 91.5 — AFTER camshake (91) — so the projection uses the final lens
// and the flare is welded to the screen even while the camera is rattling.
// ══════════════════════════════════════════════════════════════
const LF_Z = 3.0;            // world units in front of the lens the quads sit at
const LF_OCC = [170, 470, 1050, 1950];   // metres along the sun ray to probe
// k = position along the sun→centre axis (0 at the sun, 1 at the centre, >1 past it),
// size in screen half-heights, cell 0 = soft blob / 1 = iris ghost ring, then the
// x-stretch and a DISPLAY-space colour (this material writes gl_FragColor raw).
// Tamed. The two elements that read as LIGHT — the bloom round the disc and the
// anamorphic streak — are untouched. Everything downstream of them was a ghost with no
// visible source: the k=0 veil was a 368 px additive wash sitting on the player's own
// jet, and the 0.150 iris ring appeared as a grey donut in empty sky in most renders.
// It is deleted; the two remaining rings are at half alpha.
const LF_EL = [
  [0.000, 0.40, 0, 1.00, 1.00, 0.90, 0.68, 0.26],   // bloom wrapped round the disc
  [0.000, 0.095, 0, 9.00, 1.00, 0.94, 0.80, 0.30],  // anamorphic streak
  [0.170, 0.055, 0, 1.00, 1.00, 0.82, 0.52, 0.42],
  [0.330, 0.105, 1, 1.00, 0.52, 0.88, 1.00, 0.10],  // cool iris ghost
  [0.470, 0.038, 0, 1.00, 1.00, 0.72, 0.44, 0.50],
  [0.800, 0.028, 0, 1.00, 0.66, 1.00, 0.86, 0.52],
  [1.000, 0.110, 0, 1.00, 1.00, 0.84, 0.60, 0.05],  // soft veil across the axis
  [1.230, 0.070, 1, 1.00, 0.82, 0.66, 1.00, 0.09],
  [1.440, 0.115, 0, 1.00, 1.00, 0.60, 0.34, 0.15],
];
const LF_N = LF_EL.length;
// (the real sky glares round the sun by itself: there the lens adds only a trace)
const LF_K = NATURE ? 0.36 : 1;

// own scratch: order 91.5 runs while nothing else is mid-frame, but _v1.._v6 belong
// to the systems above and the vapor ribbon shares this section's names
const _at1 = new THREE.Vector3();
const _atQ = new THREE.Quaternion();

/** Two-cell alpha atlas: a soft blob and a hollow iris ring. */
function flareTex() {
  const S = 128, cv = document.createElement('canvas');
  cv.width = S * 2; cv.height = S;
  const g = cv.getContext('2d'), c = S * 0.5;
  let gr = g.createRadialGradient(c, c, 0, c, c, c);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.16, 'rgba(255,255,255,0.60)');
  gr.addColorStop(0.44, 'rgba(255,255,255,0.15)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  // hollow centre + bright rim: an iris ghost is a picture of the aperture, not a dot
  gr = g.createRadialGradient(S + c, c, 0, S + c, c, c);
  gr.addColorStop(0, 'rgba(255,255,255,0.06)');
  gr.addColorStop(0.50, 'rgba(255,255,255,0.11)');
  gr.addColorStop(0.74, 'rgba(255,255,255,0.62)');
  gr.addColorStop(0.88, 'rgba(255,255,255,0.26)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(S, 0, S, S);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;          // alpha mask, not colour
  return t;
}

const flareMat = new THREE.ShaderMaterial({
  uniforms: { uMap: { value: flareTex() } },
  vertexShader: `
    attribute vec4 aCol;
    varying vec4 vCol; varying vec2 vUv;
    void main(){
      vCol = aCol; vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform sampler2D uMap;
    varying vec4 vCol; varying vec2 vUv;
    void main(){
      float a = texture2D(uMap, vUv).a * vCol.a;
      if (a < 0.003) discard;
      gl_FragColor = vec4(vCol.rgb * a, a);       // premultiplied: blends ONE/ONE
    }`,
  transparent: true, premultipliedAlpha: true, blending: THREE.AdditiveBlending,
  depthTest: false, depthWrite: false, fog: false,
});

const flareGeo = new THREE.BufferGeometry();
const flPosA = new Float32Array(LF_N * 12);
const flColA = new Float32Array(LF_N * 16);
{
  const uvA = new Float32Array(LF_N * 8), idxA = new Uint16Array(LF_N * 6);
  for (let i = 0; i < LF_N; i++) {
    const cell = LF_EL[i][2], u0 = cell * 0.5 + 0.002, u1 = cell * 0.5 + 0.498;
    const u = i * 8;
    uvA[u] = u0; uvA[u + 1] = 0.004; uvA[u + 2] = u1; uvA[u + 3] = 0.004;
    uvA[u + 4] = u1; uvA[u + 5] = 0.996; uvA[u + 6] = u0; uvA[u + 7] = 0.996;
    const o = i * 4, q = i * 6;
    idxA[q] = o; idxA[q + 1] = o + 1; idxA[q + 2] = o + 2;
    idxA[q + 3] = o; idxA[q + 4] = o + 2; idxA[q + 5] = o + 3;
  }
  flareGeo.setAttribute('position', new THREE.BufferAttribute(flPosA, 3));
  flareGeo.setAttribute('uv', new THREE.BufferAttribute(uvA, 2));
  flareGeo.setAttribute('aCol', new THREE.BufferAttribute(flColA, 4));
  flareGeo.setIndex(new THREE.BufferAttribute(idxA, 1));
  flareGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
}
const sunFlare = new THREE.Mesh(flareGeo, flareMat);
sunFlare.frustumCulled = false;
sunFlare.renderOrder = 5;      // over fire(4), UNDER the reticle(6/7): it must not wash out the lock
sunFlare.visible = false;
scene.add(sunFlare);

const _flOcc = [0, 0, 0, 0];   // 1 = that probe is inside the ground
let _flOccI = 0, _flFade = 0, _flOccF = 1, _flCldF = 1;

/**
 * How much of the sun the cloud layer is covering, 0..1. Perpendicular distance from
 * each billboard's centre to the sun ray — 34 clouds of a dozen flops, and without it
 * the flare blazes through an overcast, which is the one thing that makes a flare read
 * as a decal rather than as light.
 */
function flareCloudCover() {
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  let cover = late.cldVeil;                                  // (0 but in or near a cloud one can fly into)
  for (let i = 0; i < late.CLD_N; i++) {
    const ex = late.cldX[i] - cx, ey = late.cldY[i] - cy, ez = late.cldZ[i] - cz;
    const t = ex * SUN_DIR.x + ey * SUN_DIR.y + ez * SUN_DIR.z;
    if (t <= 0) continue;                                   // behind the lens
    const r = late.cldW[i] * 0.85;                               // the card is wider than tall
    const perp2 = ex * ex + ey * ey + ez * ez - t * t;
    if (perp2 >= r * r) continue;
    const c = (1 - Math.sqrt(perp2) / r) * late.cldA[i];
    if (c > cover) cover = c;
  }
  return cover;
}

registerSystem('flare', 91.5, (dt, t, rdt) => {
  // camera-space sun direction from the QUATERNION alone: valid the instant camshake
  // has rotated the lens, with no matrixWorld round trip
  _atQ.copy(camera.quaternion).invert();
  _at1.copy(SUN_DIR).applyQuaternion(_atQ);
  const depth = -_at1.z;                       // == dot(lens forward, sun): both unit
  // NDC of the sun itself — computed before the gate, because whether the source is on
  // screen is now part of deciding whether the flare fires at all
  const tanH = Math.tan(camera.fov * 0.5 * Math.PI / 180);
  const halfH = LF_Z * tanH, halfW = halfH * camera.aspect;
  const inv = 1 / Math.max(depth, 0.02);
  const nx = (_at1.x * inv) / (tanH * camera.aspect), ny = (_at1.y * inv) / tanH;
  if (depth <= 0.05) {
    // sun behind the lens. Cut rather than fade: the `want` smoothstep below is
    // already 0 for anything under depth 0.28, so nothing can be lit here except on
    // a whip-pan, and a projection at depth≈0 would fling the quads to infinity.
    _flFade = 0; sunFlare.visible = false; return;
  } else if (FX_LOW) {
    _flFade = 0; sunFlare.visible = false; return;   // adaptive res bottomed out
  } else {
    // one ground probe per frame, round-robin: the whole ray is re-tested every 4
    // frames, which is far faster than a headland can cross the disc
    const i = _flOccI = (_flOccI + 1) & 3;
    const d = LF_OCC[i], c = camera.position;
    _flOcc[i] = late.groundHeightAt(c.x + SUN_DIR.x * d, c.z + SUN_DIR.z * d) > c.y + SUN_DIR.y * d ? 1 : 0;
    const blocked = (_flOcc[0] + _flOcc[1] + _flOcc[2] + _flOcc[3]) * 0.25;
    _flOccF = damp(_flOccF, 1 - blocked * 0.94, 5.5, rdt);
    _flCldF = damp(_flCldF, 1 - flareCloudCover() * 0.90, 4.0, rdt);
    // …the sun's own elevation, so a disc under the waterline cannot flare…
    // …and the SOURCE MUST BE ON SCREEN. depth > 0.28 alone allows the sun up to 73°
    // off a 35° half-FOV axis — completely out of frame — while the k = 0…1.44 ghosts
    // are still drawn. A ghost with no visible source is not a flare, it is a
    // fingerprint on the glass.
    const off = Math.max(Math.abs(nx), Math.abs(ny));
    const want = smoothstep(0.28, 0.98, depth) * smoothstep(-0.030, 0.020, SUN_DIR.y)
               * smoothstep(1.25, 0.95, off) * _flOccF * _flCldF;
    _flFade = damp(_flFade, want, 11, rdt);
  }
  // 0.02, not 0: under that every element is below 0.01 alpha, and the two biggest
  // quads span a third of the frame — invisible fill is still fill
  if (_flFade < 0.02) { sunFlare.visible = false; return; }

  const pun = 0.86 + 0.20 * _flFade;           // the whole flare swells as you face it
  for (let e = 0; e < LF_N; e++) {
    const E = LF_EL[e], k = 1 - E[0];
    const cx = nx * k * halfW, cy = ny * k * halfH;
    const ry = E[1] * halfH * pun, rx = ry * E[3];
    const o = e * 12;
    flPosA[o] = cx - rx; flPosA[o + 1] = cy - ry; flPosA[o + 2] = -LF_Z;
    flPosA[o + 3] = cx + rx; flPosA[o + 4] = cy - ry; flPosA[o + 5] = -LF_Z;
    flPosA[o + 6] = cx + rx; flPosA[o + 7] = cy + ry; flPosA[o + 8] = -LF_Z;
    flPosA[o + 9] = cx - rx; flPosA[o + 10] = cy + ry; flPosA[o + 11] = -LF_Z;
    const a = E[7] * _flFade * LF_K, c = e * 16;
    for (let v = 0; v < 4; v++) {
      flColA[c + v * 4] = E[4]; flColA[c + v * 4 + 1] = E[5];
      flColA[c + v * 4 + 2] = E[6]; flColA[c + v * 4 + 3] = a;
    }
  }
  flareGeo.attributes.position.needsUpdate = true;
  flareGeo.attributes.aCol.needsUpdate = true;
  // ride the lens, exactly like the speed lines: the quads are authored in camera space
  sunFlare.position.copy(camera.position);
  sunFlare.quaternion.copy(camera.quaternion);
  sunFlare.visible = true;
}, { always: true });

export {
  LF_EL,
  LF_OCC,
  _flFade,
  _flOccF,
  flareCloudCover,
  sunFlare,
};
