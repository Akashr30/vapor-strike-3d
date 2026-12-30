// VAPOR STRIKE — src/world/world.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp01, lerp, rand, smoothstep } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { C_HORIZON, SUN_DIR, rimLight, skyMat, sunLight } from '../render/sky.js';
import { C_OPEN_DEEP, C_OPEN_LIT, C_SEA_CAP, C_SEA_DEEP, C_SEA_LIT, sea } from './ocean.js';
import { NATURE, natNoise, natQuiet } from './nature.js';
import { AIR } from './air.js';
import { C_SNOW, C_SNOW_DUSK, NAT_G, NAT_SNOW_U, SUN_HX, SUN_HZ, SUN_U, landMaterial, natGround, natRot } from './land.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  // (the clouds as drawn: the nature layer has its own, see clouds.js)
  get CLD_N() { return cldSky.on ? cldSky.n : CLD_N; },
  get cldA() { return cldSky.on ? cldSky.a : cldA; },
  get cldW() { return cldSky.on ? cldSky.w : cldW; },
  get cldX() { return cldSky.on ? cldSky.x : cldX; },
  get cldY() { return cldSky.on ? cldSky.y : cldY; },
  get cldZ() { return cldSky.on ? cldSky.z : cldZ; },
  get cldVeil() { return cldSky.veil; },
  get hemiLight() { return hemiLight; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: WORLD — islands, cloud layer, day→dusk grade  (order 30)
//
// Three jobs, one system, because they all read the same "what time is it" value:
//
//  • GRADE  — ONE palette drives every light-bearing thing TOGETHER: the four sky
//    uniforms, the fog colour (which MUST stay equal to uHorizon or a seam opens
//    where the ocean plane ends), the sun disc's elevation + its DirectionalLight,
//    the hemisphere fill, the sea's three vertex-colour keys and the cloud tint.
//    Keyframing them apart is exactly what makes a day/dusk shift look broken.
//  • ISLANDS — 12 records (§7 caps 14), each with its OWN procedural shape, all
//    merged into ONE mesh: 1 draw call, ~5.5k tris. Beach/grass/scrub/rock/scree
//    banding is vertex colour by local height and slope, no textures. Islands are
//    RECYCLED ahead of the jet, never spawned, and the visible subset is packed
//    into the front of the index buffer so distant/behind ones cost nothing.
//  • CLOUDS — 34 Y-axis billboards (§7 caps 40) rebuilt into ONE quad mesh each
//    frame, depth-sorted back-to-front, alpha from a 4-blob procedural atlas, and
//    faded out as the lens enters one so you fly THROUGH a puff, not through a card.
// ══════════════════════════════════════════════════════════════
const hemiLight = scene.children.find((o) => o.isHemisphereLight);
G.tod = 0;                   // 0 = full day, 1 = deep dusk

// own scratch: orders 20/32/40 all hold _v1.._v6 mid-frame
const _wl1 = new THREE.Vector3(), _wl2 = new THREE.Vector3(), _wl3 = new THREE.Vector3();

// ─────────────────────── day → dusk palette ───────────────────────
// COLOUR SPACE: skyMat and the cloud shader below write gl_FragColor RAW (no
// tonemapping/colorspace chunk), so a THREE.Color's LINEAR value is what lands on
// screen — the same convention step 1 tuned the day sky in, and the reason these
// hexes look darker on screen than they do in a swatch. The sun/hemi/rim colours,
// the sea keys and the island tint feed colour-managed paths, where the linear
// value is what is wanted anyway. Every key below is plain THREE.Color(hex).
const TOD_PERIOD = 190;      // s of flying from full day to deep dusk
const TOD_PIN = QS.has('tod');
const TOD_FIXED = TOD_PIN ? clamp01(parseFloat(QS.get('tod')) || 0) : 0;

const TOD_KEYS = [
  // hor is COOL, not khaki. It is simultaneously the fog colour, the dome's
  // below-horizon colour and — via the haze mix — the dominant colour of the lower sky,
  // so '#bfb49f' turned the whole world into smog: sky above the horizon sampled #938168
  // (brown), the far sea #6c6f6b (dead neutral), and distant islands washed to cream
  // meringue. hemiG is warm so steep terrain faces are not lit only by blue sky.
  // opD / opL are the NATURE sea's open water. seaD / seaL came out as dark on screen (4 to 10
  // of 100, looking down) as the shaded side of a bandit (5 to 10), so jets vanished in front
  // of it. These land at about 25 to 40. (The last hour's look far too bright on paper: hardly any light is left
  // by then to bring them out, and with less of it a bandit is gone again.)
  { t: 0.00, sunE: 0.2507, sunI: 2.85, hemiI: 1.25, rimI: 0.85,
    fogNear: 520, fogFar: 3400, seaRough: 0.50,
    zen: '#0f3d78', mid: '#5f9ed6', hor: '#c6d3d8', haze: '#ffdcb0', sun: '#ffe1ae',
    sunC: '#ffdcae', hemiS: '#9cc0e8', hemiG: '#3a3428', rimC: '#9cc4ff',
    seaD: '#071b2a', seaL: '#175a78', seaC: '#dceaef', opD: '#122f40', opL: '#2b6880',
    cldT: '#ffffff', cldB: '#dbe6f2', islT: '#dfe6e4' },
  { t: 0.56, sunE: 0.1330, sunI: 2.50, hemiI: 1.20, rimI: 0.78,
    fogNear: 470, fogFar: 3150, seaRough: 0.46,
    zen: '#123a72', mid: '#5d8ec4', hor: '#c99a72', haze: '#ffc98a', sun: '#ffcf92',
    sunC: '#ffb877', hemiS: '#a8b6d4', hemiG: '#3a3428', rimC: '#a9b8ff',
    seaD: '#08161f', seaL: '#255a6a', seaC: '#f2e2cc', opD: '#1c3644', opL: '#3d6c80',
    cldT: '#ffe8c6', cldB: '#bb928c', islT: '#fff2e2' },
  // DUSK IS A FLOOR, NOT A NIGHT. The sun sits on the waterline here, so it contributes
  // almost nothing to up-facing surfaces (sin 2° ≈ 0.03) and the hemisphere fill plus
  // the rim are carrying the entire read of the jet, the enemies and the sea. Tuned
  // purely on sky colour this hour photographed gorgeously and was unplayable — the jet
  // was a silhouette and a dark enemy livery vanished. hemiI/rimI/the sea keys are
  // lifted rather than the sun, so the sunset itself keeps its drama.
  // hor '#b0703f', not the muddy mauve '#7a6a78': the warm band has to reach ±90° from
  // the sun or the anti-sun side keeps a grey seam strip across the frame.
  { t: 1.00, sunE: 0.0360, sunI: 1.95, hemiI: 1.55, rimI: 0.92,
    fogNear: 420, fogFar: 2900, seaRough: 0.42,
    zen: '#101d4a', mid: '#42609b', hor: '#b0703f', haze: '#ff8a3c', sun: '#ff9a52',
    sunC: '#ff9560', hemiS: '#8290c2', hemiG: '#3b3428', rimC: '#8f9cff',
    seaD: '#111f33', seaL: '#31567a', seaC: '#a8b6cc', opD: '#3a586b', opL: '#75a7c3',
    cldT: '#9a92b4', cldB: '#544e6c', islT: '#bcc1da' },
].map((o) => ({
  t: o.t, sunE: o.sunE, sunI: o.sunI, hemiI: o.hemiI, rimI: o.rimI,
  fogNear: o.fogNear, fogFar: o.fogFar, seaRough: o.seaRough,
  zen: new THREE.Color(o.zen), mid: new THREE.Color(o.mid), hor: new THREE.Color(o.hor),
  haze: new THREE.Color(o.haze), sun: new THREE.Color(o.sun),
  cldT: new THREE.Color(o.cldT), cldB: new THREE.Color(o.cldB),
  sunC: new THREE.Color(o.sunC), hemiS: new THREE.Color(o.hemiS),
  hemiG: new THREE.Color(o.hemiG), rimC: new THREE.Color(o.rimC),
  seaD: new THREE.Color(o.seaD), seaL: new THREE.Color(o.seaL),
  seaC: new THREE.Color(o.seaC), islT: new THREE.Color(o.islT),
  opD: new THREE.Color(o.opD), opL: new THREE.Color(o.opL),
}));

// the sun only ever changes ELEVATION; its compass bearing stays step 1's framing
// choice (ahead and off to the left, so the glitter path stays in shot)
const SUN_AZ = Math.atan2(SUN_DIR.x, SUN_DIR.z);
const CLD_TOP = TOD_KEYS[0].cldT.clone(), CLD_BOT = TOD_KEYS[0].cldB.clone();

/** Write the whole grade for tod v (0 = day, 1 = deep dusk). */
function applyTod(v) {
  let i = 0;
  while (i < TOD_KEYS.length - 2 && v > TOD_KEYS[i + 1].t) i++;
  const a = TOD_KEYS[i], b = TOD_KEYS[i + 1];
  const f = smoothstep(a.t, b.t, v);

  skyMat.uniforms.uZenith.value.lerpColors(a.zen, b.zen, f);
  skyMat.uniforms.uMid.value.lerpColors(a.mid, b.mid, f);
  C_HORIZON.lerpColors(a.hor, b.hor, f);           // uHorizon shares this object
  skyMat.uniforms.uSunHaze.value.lerpColors(a.haze, b.haze, f);
  skyMat.uniforms.uSun.value.lerpColors(a.sun, b.sun, f);

  scene.background.copy(C_HORIZON);
  scene.fog.color.copy(C_HORIZON);                 // == uHorizon == dome below horizon
  scene.fog.near = lerp(a.fogNear, b.fogNear, f);
  scene.fog.far = lerp(a.fogFar, b.fogFar, f);

  let e = lerp(a.sunE, b.sunE, f);
  const ce = Math.cos(e);
  SUN_DIR.set(Math.sin(SUN_AZ) * ce, Math.sin(e), Math.cos(SUN_AZ) * ce);
  sunLight.position.copy(SUN_DIR).multiplyScalar(300);
  sunLight.color.lerpColors(a.sunC, b.sunC, f);
  sunLight.intensity = lerp(a.sunI, b.sunI, f);
  rimLight.color.lerpColors(a.rimC, b.rimC, f);
  rimLight.intensity = lerp(a.rimI, b.rimI, f);
  if (hemiLight) {
    hemiLight.color.lerpColors(a.hemiS, b.hemiS, f);
    hemiLight.groundColor.lerpColors(a.hemiG, b.hemiG, f);
    hemiLight.intensity = lerp(a.hemiI, b.hemiI, f);
  }

  // the ocean loop reads these three keys every frame, so mutating in place is all
  C_SEA_DEEP.lerpColors(a.seaD, b.seaD, f);
  C_SEA_LIT.lerpColors(a.seaL, b.seaL, f);
  C_SEA_CAP.lerpColors(a.seaC, b.seaC, f);
  sea.material.roughness = lerp(a.seaRough, b.seaRough, f);

  CLD_TOP.lerpColors(a.cldT, b.cldT, f);
  CLD_BOT.lerpColors(a.cldB, b.cldB, f);
  islMat.color.lerpColors(a.islT, b.islT, f);
  if (NATURE) {
    // the sun, the sky and the haze are not this table's but the air's own (air.js); what the
    // ground and the sea throw back up is a small share of what falls on them
    const A = AIR.at(v), S = skyMat.uniforms, most = (c) => Math.max(c[0], c[1], c[2]), ce = Math.cos(A.e), sy = Math.sin(A.e);
    e = A.e;
    SUN_DIR.set(Math.sin(SUN_AZ) * ce, sy, Math.cos(SUN_AZ) * ce);
    sunLight.position.copy(SUN_DIR).multiplyScalar(300);
    sunLight.intensity = most(A.sun); sunLight.color.setRGB(A.sun[0], A.sun[1], A.sun[2]).multiplyScalar(1 / sunLight.intensity);
    hemiLight.intensity = most(A.sky); hemiLight.color.setRGB(A.sky[0], A.sky[1], A.sky[2]).multiplyScalar(1 / hemiLight.intensity);
    hemiLight.groundColor.setRGB((A.sun[0] * sy + A.sky[0]) * 0.080, (A.sun[1] * sy + A.sky[1]) * 0.090, (A.sun[2] * sy + A.sky[2]) * 0.080).multiplyScalar(1 / hemiLight.intensity);
    rimLight.intensity *= 0.40; rimLight.color.copy(hemiLight.color);
    islMat.color.setRGB(0.80, 0.82, 0.81);          // (no tint of the hour on the land: its light has the colour already)
    S.uZenith.value.fromArray(A.zen); S.uMid.value.fromArray(A.mid); C_HORIZON.fromArray(A.hor); S.uSunHaze.value.fromArray(A.glow); S.uSun.value.copy(sunLight.color);
    scene.background.copy(C_HORIZON); scene.fog.color.copy(C_HORIZON);
    C_OPEN_DEEP.lerpColors(a.opD, b.opD, f);
    C_OPEN_LIT.lerpColors(a.opL, b.opL, f);
    NAT_SNOW_U.value.lerpColors(C_SNOW, C_SNOW_DUSK, smoothstep(0.35, 1.0, v));
    SUN_U.uCldK.value = 0.80 * smoothstep(0.045, 0.20, e);
  }
}

// ─────────────────────── islands ───────────────────────
const ISL_N = 12;
// NATURE samples the same field, in the same places, about four times as closely: at 22
// spokes a coastline was a polygon with 80-unit sides. 96 spokes put a vertex every ~18
// units along the shore of a big island.
const ISL_SPOKES = NATURE ? 96 : 22;
// normalized land-ring radii, bunched near the rim where the beach band and the
// coastline wobble need the resolution; one extra ring is the underwater skirt
const ISL_DL = NATURE
  ? [0.05, 0.10, 0.155, 0.21, 0.265, 0.32, 0.375, 0.43, 0.485, 0.54, 0.595, 0.65, 0.70, 0.75,
     0.795, 0.835, 0.87, 0.90, 0.925, 0.95, 0.975, 1.00]
  : [0.11, 0.24, 0.37, 0.49, 0.61, 0.72, 0.82, 0.90, 0.955, 1.00];
// NATURE: the FORESHORE past the rim, nine more rings that carry the land down through the
// waterline and on under the sea, at these fractions of a width islShore() picks per
// spoke. The height FIELD is untouched: islandHeightAt() still says open sea out there.
// It is a visual skin that starts at the rim's own height and only ever falls.
const ISL_APF = NATURE ? [0.16, 0.34, 0.52, 0.70, 0.86, 1.0, 1.35, 1.85, 2.5] : [];
const ISL_RINGS = ISL_DL.length + ISL_APF.length + 1;
const ISL_VN = 1 + ISL_RINGS * ISL_SPOKES;                 // verts per island
const ISL_TN = ISL_SPOKES + (ISL_RINGS - 1) * ISL_SPOKES * 2;
const ISL_RIM = 5.0;         // shoreline height: wave crests reach ~8.6, so they lap it
// The skirt is deliberately a near-vertical WALL, not a shelf. A wide shallow
// shelf surfaced through every wave trough as a hard-edged pale slab; 5% of the
// radius dropping 34 units keeps the waterline honest at any sea state.
const ISL_SKIRT = 0.05;
const ISL_DROP = 18;         // just past the deepest wave trough (~-9); no more wall
const ISL_KEEP = 3400;       // recycle past this
const ISL_BEHIND = 1800;     // …or this, once it is behind the jet
const ISL_SPAWN0 = 1600, ISL_SPAWN1 = 2900;
const ISL_VIS = 2700;        // past fog far — nothing left to see
// Clearance between two shorelines. 620 was unsatisfiable — 12 islands each wanting
// 620 + both radii cannot fit in the forward spawn wedge, so the placement loop ran
// out of tries and stacked mountains inside each other (measured: 6 overlapping pairs,
// two centres 91 units apart with radii ~247). 300 still leaves a flyable channel.
const ISL_SEP = 300;

// Warm, but no longer cream: at #e0c795 across a band running from 1.5 to 7-9 units of
// elevation, every island wore a wide bright shelf that read as a PLINTH it had been
// placed on rather than a coastline, and washed to solid pale humps with distance.
// Desaturated here, and the band itself is narrowed to a waterline strip below.
const C_ISL_SAND = new THREE.Color('#c9b189');
// olive, not kelly: on the flat canyon floor a saturated green covers hundreds of
// pixels at once and reads as felt. The patch mix in terPaint/islPaint does the rest.
const C_ISL_GRASS = new THREE.Color('#5f7342');
const C_ISL_VEG = new THREE.Color('#3a5730');
const C_ISL_ROCK = new THREE.Color('#655e53');
const C_ISL_SCREE = new THREE.Color('#aaa294');

const islMat = new THREE.MeshStandardMaterial({
  vertexColors: true, flatShading: true, roughness: 0.94, metalness: 0,
});

const C_NAT_SUNROCK = new THREE.Color('#8a7a62');    // the classic look's sunlit rock (terrain.js)

if (NATURE) landMaterial(islMat);
// dev: the land's live inputs, for staging and probes
if (NATURE && G.dev) window.__LAND = { sun: SUN_U, snow: NAT_SNOW_U,
  shore: (n) => { islShore(islands[n]); return { b: Array.from(SH_B), r: Array.from(SH_R), w: Array.from(SH_E) }; } };
const islGeo = new THREE.BufferGeometry();
const islPosA = new Float32Array(ISL_N * ISL_VN * 3);
const islNorA = new Float32Array(ISL_N * ISL_VN * 3);
const islColA = new Float32Array(ISL_N * ISL_VN * 3);
const islNatA = NATURE ? new Float32Array(ISL_N * ISL_VN * 4) : null;   // bedding, snow, slope x/z
const islMatA = NATURE ? new Uint8Array(ISL_N * ISL_VN * 4) : null;     // rock, forest, rock tone, horizon
const islIdxA = new Uint16Array(ISL_N * ISL_TN * 3);
const islIdxRef = new Uint16Array(ISL_N * ISL_TN * 3);     // template: island n in slot n
const islIdxView = [];
{
  let w = 0;
  for (let n = 0; n < ISL_N; n++) {
    const o = n * ISL_VN, start = w;
    for (let i = 0; i < ISL_SPOKES; i++) {                 // centre fan
      const j = (i + 1) % ISL_SPOKES;
      islIdxRef[w++] = o; islIdxRef[w++] = o + 1 + i; islIdxRef[w++] = o + 1 + j;
    }
    for (let k = 0; k < ISL_RINGS - 1; k++) {
      const r0 = o + 1 + k * ISL_SPOKES, r1 = r0 + ISL_SPOKES;
      for (let i = 0; i < ISL_SPOKES; i++) {
        const j = (i + 1) % ISL_SPOKES;
        islIdxRef[w++] = r0 + i; islIdxRef[w++] = r1 + i; islIdxRef[w++] = r1 + j;
        islIdxRef[w++] = r0 + i; islIdxRef[w++] = r1 + j; islIdxRef[w++] = r0 + j;
      }
    }
    islIdxView.push(islIdxRef.subarray(start, w));
  }
  islGeo.setAttribute('position', new THREE.BufferAttribute(islPosA, 3));
  islGeo.setAttribute('normal', new THREE.BufferAttribute(islNorA, 3));
  islGeo.setAttribute('color', new THREE.BufferAttribute(islColA, 3));
  if (NATURE) {
    islGeo.setAttribute('aNat', new THREE.BufferAttribute(islNatA, 4));
    islGeo.setAttribute('aMat', new THREE.BufferAttribute(islMatA, 4, true));
  }
  islGeo.setIndex(new THREE.BufferAttribute(islIdxA, 1));
  islGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
}
const islands = [];
for (let n = 0; n < ISL_N; n++) {
  islands.push({ x: 0, z: 0, R: 200, H: 90, sx: 1, rot: 0, tint: 1,
                 peaks: [[0, 0, 0.5, 1]], lobe: [0.16, 0, 0], live: false });
}
G.islands = islands;         // step 12 (terrain proximity) reads this
const isl = new THREE.Mesh(islGeo, islMat);
isl.frustumCulled = false;
// NATURE: one mesh per island over the SAME buffers, each drawing its own stretch of an
// index that never changes. Packing the visible islands into one index meant sending all
// of it again whenever one came into view, and at this density that is 400 KB in a frame.
const islMeshes = [];
if (!NATURE) scene.add(isl);
else natQuiet(() => {
  islIdxA.set(islIdxRef);
  for (let n = 0; n < ISL_N; n++) {
    const g = new THREE.BufferGeometry();
    for (const k in islGeo.attributes) if (k !== 'normal') g.setAttribute(k, islGeo.attributes[k]);
    g.setIndex(islGeo.index);
    g.setDrawRange(n * ISL_TN * 3, ISL_TN * 3);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    const m = new THREE.Mesh(g, islMat);
    m.matrixAutoUpdate = false; m.visible = false;
    islMeshes.push(m); scene.add(m);
  }
}, 0x49534C41);
let _islMask = -1;           // bitmask of the set currently packed into the index

/** Coastline wobble: 3 harmonics, so an outline is never a circle. */
function islWob(o, a) {
  return 1 + o.lobe[0] * Math.sin(3 * a + o.lobe[1])
           + 0.10 * Math.sin(5 * a + o.lobe[2]) + 0.06 * Math.sin(7 * a - o.lobe[1]);
}

/**
 * Island height above sea level in NORMALIZED disc coords (rim always at radius 1,
 * the wobble lives in the world radius instead). Pure function of the record, so
 * the mesh builder, the colour banding and islandHeightAt() cannot disagree.
 */
function islProfile(o, nx, nz) {
  let h = 0;
  for (let i = 0; i < o.peaks.length; i++) {
    const q = o.peaks[i];
    const dx = nx - q[0], dz = nz - q[1];
    h += q[3] * Math.exp(-(dx * dx + dz * dz) / (q[2] * q[2]));
  }
  // The BASE term is what makes this land and not a cone: a broad tableland with
  // the summits riding on top. Keep it LOW — the base times the island height is
  // literally the height of the shore cliff, and a tall cliff faces the chase cam
  // as one big sky-lit slab. The ridge term is high-frequency on purpose: without
  // it a 22×10 radial grid interpolates into a billiard ball.
  const ridge = 0.105 * Math.sin(nx * 7.3 + o.lobe[1]) * Math.sin(nz * 6.1 + o.lobe[2])
              + 0.055 * Math.sin(nx * 13.7 - o.lobe[2]) * Math.sin(nz * 11.9 + o.lobe[1]);
  return smoothstep(1.0, 0.90, Math.sqrt(nx * nx + nz * nz)) * (0.17 + h + ridge);
}

/** Terrain height at a world point, 0 over open sea. Step 12's hook. */
function islandHeightAt(x, z) {
  let best = 0;
  for (let n = 0; n < ISL_N; n++) {
    const o = islands[n];
    if (!o.live) continue;
    const dx = x - o.x, dz = z - o.z;
    // generous reject: the true world radius is R × sx × wob, and sx reaches 1.35
    // while wob reaches ~1.38 — a tight R-based test silently reported open sea
    // over the widest islands, which would have handed step 12 a phantom altitude
    const rr = o.R * 2.0;
    if (dx * dx + dz * dz > rr * rr) continue;
    const c = Math.cos(o.rot), s = Math.sin(o.rot);
    const X = dx / o.R, Z = dz / o.R;
    const lx = (X * c - Z * s) / o.sx, lz = X * s + Z * c;   // inverse of islBuild
    const w = islWob(o, Math.atan2(-lz, lx)) || 1;
    const h = islProfile(o, lx / w, lz / w);
    if (h > 0) best = Math.max(best, ISL_RIM + h * o.H);
  }
  return best;
}

/**
 * The island's analytic slope at a NORMALIZED disc point, into _IG (gx, gz). ONE
 * definition: islBuild's normals and colour bands, the nature painter's forest rule
 * and islSlopeAt() (the tree planter) all read it, so they cannot disagree.
 */
const ISL_EPS = 0.035;
const _IG = [0, 0];
function islGrad(o, nx, nz) {
  const eps = ISL_EPS, kSlope = o.H / (o.R * eps * 2);
  _IG[0] = (islProfile(o, nx + eps, nz) - islProfile(o, nx - eps, nz)) * kSlope;
  _IG[1] = (islProfile(o, nx, nz + eps) - islProfile(o, nx, nz - eps)) * kSlope;
}

/**
 * Island n's slope (rise/run, as the painter measures it) at a world point: the same
 * world → disc inverse islandHeightAt uses, then islGrad. 0 when n is not live.
 */
function islSlopeAt(n, x, z) {
  const o = islands[n];
  if (!o.live) return 0;
  const c = Math.cos(o.rot), s = Math.sin(o.rot);
  const X = (x - o.x) / o.R, Z = (z - o.z) / o.R;
  const lx = (X * c - Z * s) / o.sx, lz = X * s + Z * c;
  const w = islWob(o, Math.atan2(-lz, lx)) || 1;
  islGrad(o, lx / w, lz / w);
  return Math.sqrt(_IG[0] * _IG[0] + _IG[1] * _IG[1]);
}

/** Barycentric y of one island triangle at (x, z) in world space, or NaN if outside. */
function islTriY(ia, ib, ic, x, z) {
  const P = islPosA;
  const ax = P[ia * 3], az = P[ia * 3 + 2], bx = P[ib * 3], bz = P[ib * 3 + 2];
  const cx = P[ic * 3], cz = P[ic * 3 + 2];
  const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  if (den > -1e-9 && den < 1e-9) return NaN;
  const w1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den;
  const w2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den;
  const w3 = 1 - w1 - w2;
  if (w1 < -1e-5 || w2 < -1e-5 || w3 < -1e-5) return NaN;
  return w1 * P[ia * 3 + 1] + w2 * P[ib * 3 + 1] + w3 * P[ic * 3 + 1];
}

/**
 * Height of island n's RENDERED mesh at a world point, -1 if the point is not on it.
 * The point goes into the island's local frame only to find its spoke sector (every
 * vertex of a spoke lies on one ray there); the hit itself is the real vertex buffer
 * and the real triangle list (centre fan, then r0+i,r1+i,r1+j / r0+i,r1+j,r0+j per
 * ring), so it follows ISL_SPOKES / ISL_DL whatever they are set to.
 */
function islRenderedY(n, x, z) {
  const o = islands[n];
  if (!o.live) return -1;
  const dx = x - o.x, dz = z - o.z, rr = o.R * 2.0;
  if (dx * dx + dz * dz > rr * rr) return -1;
  const c = Math.cos(o.rot), s = Math.sin(o.rot), X = dx / o.R, Z = dz / o.R;
  const lx = (X * c - Z * s) / o.sx, lz = X * s + Z * c;
  let a = Math.atan2(-lz, lx);
  if (a < 0) a += Math.PI * 2;
  const i = Math.floor(a * ISL_SPOKES / (Math.PI * 2)) % ISL_SPOKES, j = (i + 1) % ISL_SPOKES;
  const base = n * ISL_VN;
  let y = islTriY(base, base + 1 + i, base + 1 + j, x, z);
  if (y === y) return y;
  // the ring it should be in, from its share of the way out to the rim along this spoke,
  // then the rings either side of that, alternately, until one holds the point
  const p0 = (base + 1 + (ISL_DL.length - 1) * ISL_SPOKES + i) * 3;
  const rx = islPosA[p0] - o.x, rz = islPosA[p0 + 2] - o.z;
  const f = Math.sqrt((dx * dx + dz * dz) / (rx * rx + rz * rz));
  let g = 0;
  while (g < ISL_DL.length - 1 && ISL_DL[g + 1] < f) g++;
  if (f > 1) g = Math.min(ISL_RINGS - 2, ISL_DL.length - 1 + Math.floor((f - 1) * 25));
  for (let d = 0; d < ISL_RINGS; d++) for (let sg = 0; sg < (d ? 2 : 1); sg++) {
    const k = sg ? g - d : g + d;
    if (k < 0 || k > ISL_RINGS - 2) continue;
    const r0 = base + 1 + k * ISL_SPOKES, r1 = r0 + ISL_SPOKES;
    y = islTriY(r0 + i, r1 + i, r1 + j, x, z); if (y === y) return y;
    y = islTriY(r0 + i, r1 + j, r0 + j, x, z); if (y === y) return y;
  }
  return -1;
}

// ─────────────────────── island shores (NATURE only) ───────────────────────
// The height field gives every island the same shore: it drops the whole tableland to the
// rim, 5 units up, over the last tenth of the radius, and there the land simply ends. A
// wall under the rim is what made an island look like a slab laid on the water.
// The field must not change (it is solid, and every multiplayer client shares it), so the
// land carries on past it, visually, down through the waterline and under the sea. What
// kind of shore is decided per spoke from what the field already says, plus a coastline
// noise seeded by the island's own record (every client draws the same coast):
//   • BEACH where that bearing's shore cliff is low and gentle: 45-90 units of sand;
//   • ROCK where the cliff is steep: a short broken ledge that drops away into deep water;
//   • GREEN everywhere else: meadow down to a strip of shingle.
// The sea is calm inside the shallows (ocean.js), so the waterline lies on that slope.
const SH_B = new Float32Array(ISL_SPOKES);     // beach weight
const SH_R = new Float32Array(ISL_SPOKES);     // rock-coast weight
const SH_E = new Float32Array(ISL_SPOKES);     // foreshore width, in disc radii
const SH_T = new Float32Array(ISL_SPOKES);     // rock tone
const SH_S = new Float32Array(ISL_SPOKES);     // bedding gate
// heights of the foreshore's rings, rim side first, for each kind of coast
const SH_Y_BEACH = [4.5, 3.3, 1.9, 0.3, -1.5, -3.2, -5.4, -9.5, -17];
const SH_Y_ROCK = [4.3, 2.2, -1.0, -4.2, -7.0, -9.6, -13, -18, -24];
const SH_Y_GREEN = [4.0, 2.7, 1.1, -1.0, -3.2, -5.4, -8.6, -13, -20];
const C_SH_SAND = new THREE.Color('#cdb891'), C_SH_SHINGLE = new THREE.Color('#7d776b');

/** Classify island o's coast, spoke by spoke, into SH_*. Pure function of the record. */
function islShore(o) {
  const ox = o.lobe[1] * 3.7, oz = o.lobe[2] * 2.9;
  for (let i = 0; i < ISL_SPOKES; i++) {
    const a = (i / ISL_SPOKES) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    const w = islWob(o, a);
    // the shore cliff's mean slope along this spoke: the rim is 0 by construction
    const run = 0.12 * o.R * w * Math.sqrt(ca * ca * o.sx * o.sx + sa * sa);
    const sCl = islProfile(o, ca * 0.88, -sa * 0.88) * o.H / run;
    // (a circle through the noise lattice, so the coast wraps round seamlessly)
    const nB = natNoise(ox + ca * 1.7, oz + sa * 1.7, 61);
    const nR = natNoise(ox + ca * 2.3 + 9, oz + sa * 2.3, 67);
    const bw = smoothstep(1.05, 0.50, sCl + (nB - 0.5) * 1.1);
    SH_B[i] = bw;
    SH_R[i] = smoothstep(0.80, 1.35, sCl + (nR - 0.5) * 0.9) * (1 - bw);
    // (a second noise varies the width, so a beach has spits and coves; never finer than a few
    //  spokes: at one or two the waterline was a star, not a coast)
    const wv = 0.62 + 0.76 * natNoise(ox + ca * 2.6, oz + sa * 2.6, 79);
    SH_E[i] = wv * lerp(lerp(38, 26, SH_R[i]), 52 + 0.10 * o.R, bw) / o.R;
    SH_T[i] = natNoise(ox + ca * 2.9 - 4, oz + sa * 2.9 + 7, 71);
    SH_S[i] = smoothstep(0.55, 0.78, natNoise(ox + ca * 1.3 + 3, oz + sa * 1.3 - 5, 73));
  }
}

/**
 * NATURE: what the drawn land adds to the smooth height field, at a world point: knolls
 * and broken ground a few units high. It stays inside the jet's own belly clearance
 * (TER_HIT, 3.2), so what you see and what you can hit never disagree by a visible gap.
 */
function islBump(x, z) {
  return 3.0 * (natRot(x, z, 41, 0.79, 0.61, 107) - 0.32) + 1.5 * (natRot(x, z, 19, 0.36, -0.93, 109) - 0.4);
}

/** Regenerate one island's vertex block in world space. Only runs on recycle. */
function islBuild(n) {
  if (NATURE) { islBuildN(n); return; }
  const o = islands[n];
  const base = n * ISL_VN, c = Math.cos(o.rot), s = Math.sin(o.rot);
  for (let vi = 0; vi < ISL_VN; vi++) {
    let a = 0, pn = 0, rw = 0, skirt = false;
    if (vi > 0) {
      const k = ((vi - 1) / ISL_SPOKES) | 0, i = (vi - 1) % ISL_SPOKES;
      a = (i / ISL_SPOKES) * Math.PI * 2;
      const w = islWob(o, a);
      skirt = k === ISL_RINGS - 1;
      pn = skirt ? 1 : ISL_DL[k];
      rw = skirt ? w + ISL_SKIRT : pn * w;
    }
    const nx = Math.cos(a) * pn, nz = -Math.sin(a) * pn;
    const hr = skirt ? 0 : islProfile(o, nx, nz);
    const y = skirt ? ISL_RIM - ISL_DROP : ISL_RIM + hr * o.H;
    // analytic gradient: drives the normal AND the rock-on-steep-faces mix
    islGrad(o, nx, nz);
    const gx = _IG[0], gz = _IG[1];
    const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1);
    const lx = Math.cos(a) * rw, lz = -Math.sin(a) * rw;
    const k3 = (base + vi) * 3;
    islPosA[k3] = o.x + (lx * o.sx * c + lz * s) * o.R;
    islPosA[k3 + 1] = y;
    islPosA[k3 + 2] = o.z + (-lx * o.sx * s + lz * c) * o.R;
    islNorA[k3] = (-gx * c - gz * s) * inv;
    islNorA[k3 + 1] = inv;
    islNorA[k3 + 2] = (gx * s - gz * c) * inv;

    // ── banding, as four sequential mixes so the bands never fight each other.
    // The BEACH boundary is in metres (a shoreline is the same width on every
    // island) while the scrub/rock/scree lines are relative to the summit.
    const ya = hr * o.H;
    const b1 = smoothstep(0.5, 4.0, ya);       // wet sand → grass (a strip, not a shelf)
    const b2 = smoothstep(0.28, 0.52, hr);     // grass → scrub
    const b3 = smoothstep(0.55, 0.78, hr);     // scrub → rock
    const b4 = smoothstep(0.82, 1.00, hr);     // rock → sunlit scree
    let cr = lerp(C_ISL_SAND.r, C_ISL_GRASS.r, b1);
    let cg = lerp(C_ISL_SAND.g, C_ISL_GRASS.g, b1);
    let cb = lerp(C_ISL_SAND.b, C_ISL_GRASS.b, b1);
    cr = lerp(cr, C_ISL_VEG.r, b2); cg = lerp(cg, C_ISL_VEG.g, b2); cb = lerp(cb, C_ISL_VEG.b, b2);
    cr = lerp(cr, C_ISL_ROCK.r, b3); cg = lerp(cg, C_ISL_ROCK.g, b3); cb = lerp(cb, C_ISL_ROCK.b, b3);
    cr = lerp(cr, C_ISL_SCREE.r, b4); cg = lerp(cg, C_ISL_SCREE.g, b4); cb = lerp(cb, C_ISL_SCREE.b, b4);
    // gx/gz are true world slopes (tan), so 0.30 ≈ 17°: cliffs go bare rock
    // the shore cliff must read as ROCK, not as a pale sand slab, so the gate opens
    // just above the beach instead of well inland
    const rk = clamp01((Math.sqrt(gx * gx + gz * gz) - 0.26) * 2.1) * smoothstep(1.5, 9, ya) * 0.92;
    cr = lerp(cr, C_ISL_ROCK.r, rk);
    cg = lerp(cg, C_ISL_ROCK.g, rk);
    cb = lerp(cb, C_ISL_ROCK.b, rk);
    // the wet skirt goes DARK: at 0.34/0.40/0.44 it was still light enough to catch the
    // haze and became the bright outer ring of the plinth
    if (skirt) { cr = C_ISL_ROCK.r * 0.18; cg = C_ISL_ROCK.g * 0.24; cb = C_ISL_ROCK.b * 0.30; }
    const wet = 1 - 0.28 * (1 - smoothstep(0, 4.5, ya));
    // cheap hash mottle so the big facets do not read as flat paint
    const m = o.tint * wet
            * (0.90 + 0.20 * (Math.sin(vi * 12.9898 + o.rot * 78.233) * 0.5 + 0.5));
    islColA[k3] = cr * m; islColA[k3 + 1] = cg * m; islColA[k3 + 2] = cb * m;
  }
  const A = islGeo.attributes;
  A.position.needsUpdate = true;
  A.normal.needsUpdate = true;
  A.color.needsUpdate = true;
}

/**
 * NATURE: island n's vertices, its foreshore and its true (mesh) slopes, at once: the
 * trees and the sea read them the same frame. The PAINT follows over the next few frames
 * (islPaintStep), out in the haze where a recycled island always lands.
 */
const _inrm = NATURE ? new Float32Array(ISL_VN * 3) : null;
const islPaintAt = new Int32Array(ISL_N).fill(-1);     // next vertex to paint; -1 = done
// WHERE AN ISLAND STANDS AGAINST THE MAINLAND their two shores run into each other. Left to
// themselves they met in a crease, each with a sand, a shade and a waterline of its own. So
// the island's is fitted: within SH_FIT units of the mainland's drawn ground it comes down to
// touch it instead of cutting through it (by half a unit at the crossing itself, less than
// islBump()), and it is painted as the mainland is on the way: islMain = how much, per
// vertex. Only the look: the island's place and its solid shape are the field's.
const islMain = NATURE ? new Float32Array(ISL_N * ISL_VN) : null;
const SH_AT = new Uint8Array(ISL_SPOKES);              // does this spoke's shore reach the mainland's?
const SH_FIT = 2.2;
let islGen = 0;                                        // counts rebuilds (shore.js)
function islBuildN(n) {
  if (!late._terLive) return;                          // (the first islands: islBuildAll())
  const o = islands[n], base = n * ISL_VN, c = Math.cos(o.rot), s = Math.sin(o.rot);
  const ND = ISL_DL.length, NA = ISL_APF.length, P = islPosA;
  islShore(o);
  for (let i = 0; i < ISL_SPOKES; i++) {
    const a = (i / ISL_SPOKES) * Math.PI * 2, w = islWob(o, a) * o.R, lx = Math.cos(a) * w * o.sx, lz = -Math.sin(a) * w;
    const X = lx * c + lz * s, Z = lz * c - lx * s, f = 1 + SH_E[i] * ISL_APF[NA - 1];
    SH_AT[i] = late.terDrawnElev(o.x + X, o.z + Z) > -20 || late.terDrawnElev(o.x + X * f, o.z + Z * f) > -20 ? 1 : 0;
  }
  for (let vi = 0; vi < ISL_VN; vi++) {
    let a = 0, pn = 0, rw = 0, y, k = -1, i = 0, m = 0;
    if (vi > 0) {
      k = ((vi - 1) / ISL_SPOKES) | 0; i = (vi - 1) % ISL_SPOKES;
      a = (i / ISL_SPOKES) * Math.PI * 2;
      const w = islWob(o, a);
      pn = k < ND ? ISL_DL[k] : 1 + SH_E[i] * (k - ND < NA ? ISL_APF[k - ND] : 3.2);
      rw = pn * w;
    }
    const ca = Math.cos(a), sa = Math.sin(a), lx = ca * rw, lz = -sa * rw, k3 = (base + vi) * 3;
    const x = P[k3] = o.x + (lx * o.sx * c + lz * s) * o.R, z = P[k3 + 2] = o.z + (-lx * o.sx * s + lz * c) * o.R;
    if (k < ND) {
      const hr = islProfile(o, ca * pn, -sa * pn);
      y = ISL_RIM + hr * o.H + islBump(x, z) * smoothstep(1.0, 0.93, pn);
    } else if (k - ND < NA) {
      const q = k - ND, bw = SH_B[i], rk = SH_R[i];
      y = lerp(lerp(SH_Y_GREEN[q], SH_Y_ROCK[q], rk), SH_Y_BEACH[q], bw);
      // a rock ledge stands higher here, lower there (never finer than the spokes are apart)
      y += rk * 2.6 * (natRot(x, z, 41, 0.6, 0.8, 113) - 0.5) * (q < 4 ? 1 : 0.4);
      if (q > 4) y += (q - 4) * 1.6 * (natRot(x, z, 90, 0.31, 0.95, 149) - 0.5);
    } else y = -30;
    if (k >= ND - 4 && k < ND + NA && SH_AT[i]) {
      const yM = late.terDrawnElev(x, z), d = y - yM, f = SH_FIT;
      if (d < f * 1.2) m = smoothstep(f * 1.2, -f * 0.4, d);
      if (d < f && d > -f) y = yM + (d + f) * (d + f) / (4 * f);
    }
    islMain[base + vi] = m;
    P[k3 + 1] = y;
  }
  // the mesh's own normals, as slopes: the shader's smooth surface, foreshore included
  _inrm.fill(0);
  const ix = islIdxView[n];
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, d = ix[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
    const mx = uy * vz - uz * vy, my = uz * vx - ux * vz, mz = ux * vy - uy * vx;
    for (const q of [a, b, d]) { const w = q - base * 3; _inrm[w] += mx; _inrm[w + 1] += my; _inrm[w + 2] += mz; }
  }
  for (let vi = 0; vi < ISL_VN; vi++) {
    const k = vi * 3, k4 = (base + vi) * 4, l = Math.hypot(_inrm[k], _inrm[k + 1], _inrm[k + 2]) || 1;
    const up = Math.max(_inrm[k + 1], 0.12 * l);
    islNatA[k4 + 2] = -_inrm[k] / up; islNatA[k4 + 3] = -_inrm[k + 2] / up;
  }
  islSend(islGeo.attributes.position, n, 3); islSend(islGeo.attributes.aNat, n, 4);
  islPaintAt[n] = 0; islGen++;
}
/** NATURE: the islands placed at boot, built once the mainland they may touch is there (shore.js). */
function islBuildAll() {
  for (let n = 0; n < ISL_N; n++) if (islands[n].live) islBuildN(n);
  islPaintStep(1e9);
  // the first draw sends every buffer whole: what is queued so far would go up twice
  for (const k in islGeo.attributes) islGeo.attributes[k].clearUpdateRanges();
}
/** Upload island n's block of one buffer: the other eleven did not change. */
function islSend(at, n, w) { at.addUpdateRange(n * ISL_VN * w, ISL_VN * w); at.needsUpdate = true; }
/** Paint up to `budget` waiting vertices; an island's colours go up once it is finished. */
function islPaintStep(budget) {
  for (let n = 0; n < ISL_N && budget > 0; n++) {
    if (islPaintAt[n] < 0) continue;
    const o = islands[n], v1 = Math.min(ISL_VN, islPaintAt[n] + budget);
    islShore(o);
    let vi = islPaintAt[n];
    // (a vertex on the mainland's shore is painted twice, the second time dearly)
    for (; vi < v1 && budget > 0; vi++) { islPaintN(o, n * ISL_VN + vi, vi); budget -= islMain[n * ISL_VN + vi] > 0 ? 5 : 1; }
    islPaintAt[n] = vi < ISL_VN ? vi : -1;
    if (vi < ISL_VN) return;
    const A = islGeo.attributes;
    islSend(A.color, n, 3); islSend(A.aNat, n, 4); islSend(A.aMat, n, 4);
  }
}

/**
 * The tangent of the angle the island itself rises to in front of the sun, seen from
 * (x, y, z): the shader compares it with the sun's height, so the hills throw shade that
 * lengthens through the day.
 */
const ISL_HZ = [16, 36, 64, 102, 155, 225];
function islHorizon(o, x, y, z) {
  const c = Math.cos(o.rot), s = Math.sin(o.rot);
  let t = 0;
  for (let k = 0; k < ISL_HZ.length; k++) {
    const X = (x + SUN_HX * ISL_HZ[k] - o.x) / o.R, Z = (z + SUN_HZ * ISL_HZ[k] - o.z) / o.R;
    const lx = (X * c - Z * s) / o.sx, lz = X * s + Z * c, w = islWob(o, Math.atan2(-lz, lx)) || 1;
    const h = islProfile(o, lx / w, lz / w);
    if (h > 0) t = Math.max(t, (ISL_RIM + h * o.H - y) / ISL_HZ[k]);
  }
  return t;
}

/**
 * NATURE island colour: the shared painter, fed the TRUE elevation (the forest rule and
 * the snow line are absolute, so an island and the mainland agree on them) and the slope
 * the tree planter reads; the coast treatment comes from islShore()'s classification of
 * this vertex's spoke. `v` = its slot in the buffers, `vi` = its number in the island.
 */
function islPaintN(o, v, vi) {
  const ND = ISL_DL.length, k3 = v * 3, k4 = v * 4;
  const k = vi ? ((vi - 1) / ISL_SPOKES) | 0 : -1, i = vi ? (vi - 1) % ISL_SPOKES : 0;
  const x = islPosA[k3], y = islPosA[k3 + 1], z = islPosA[k3 + 2], t = o.tint;
  const bw = SH_B[i], rkw = SH_R[i];
  const sx = islNatA[k4 + 2], sz = islNatA[k4 + 3], ms = Math.sqrt(sx * sx + sz * sz);
  let cr, cg, cb, bed = 0, snow = 0, rock, wood = 0;
  let tone = 0.10 + 0.62 * SH_T[i];
  if (k >= ND) {
    // the foreshore: sand on a beach, shingle under a meadow, bare stone under a cliff. Stone
    // and sand part cleanly: a little of each cut black claws into the beach
    const rkw = smoothstep(0.32, 0.68, SH_R[i]);
    const m = 0.90 + 0.20 * natRot(x, z, 33, 0.94, -0.34, 89), dp = 1 - 0.45 * smoothstep(0, 12, -y);
    cr = lerp(C_SH_SHINGLE.r, C_SH_SAND.r, bw) * m * dp; cg = lerp(C_SH_SHINGLE.g, C_SH_SAND.g, bw) * m * dp; cb = lerp(C_SH_SHINGLE.b, C_SH_SAND.b, bw) * m * dp;
    rock = rkw;
    bed = rkw * 0.3; snow = -(0.78 + 0.22 * bw) * (1 - rkw);
  } else {
    const a = (i / ISL_SPOKES) * Math.PI * 2, pn = vi ? ISL_DL[k] : 0;
    const hr = islProfile(o, Math.cos(a) * pn, -Math.sin(a) * pn);
    islGrad(o, Math.cos(a) * pn, -Math.sin(a) * pn);
    const sl = Math.sqrt(_IG[0] * _IG[0] + _IG[1] * _IG[1]);     // == islSlopeAt() here
    const band = smoothstep(0.84, 0.93, pn), veg = band * (1 - rkw);
    // off the rock coasts the meadow drapes the shore bluff, so rock reads a gentler face
    natGround(x, z, y, y - ISL_RIM + 0.5 + 6 * rkw * band, Math.max(sl, ms * 0.8) * (1 - 0.50 * veg), sx, sz, 0,
      smoothstep(0.84, 1.0, hr) * 0.62, sl);
    cr = NAT_G[0]; cg = NAT_G[1]; cb = NAT_G[2];
    rock = Math.max(NAT_G[5], rkw * band); wood = NAT_G[6]; snow = NAT_G[4];
    tone = lerp(NAT_G[7], tone, Math.max(band, 0.5));
    bed = rock * (band * rkw * (0.15 + 0.6 * SH_S[i]) + (1 - band) * 0.4);
    const sw = bw * smoothstep(0.96, 1.0, pn);
    cr = lerp(cr, C_SH_SAND.r, sw); cg = lerp(cg, C_SH_SAND.g, sw); cb = lerp(cb, C_SH_SAND.b, sw);
    snow = Math.min(snow, -sw);
  }
  const w = islMain[v] * (1 - smoothstep(0.55, 1.0, ms));
  if (w > 0) {
    // (on the way down to the mainland's shore it turns into the mainland; a cliff stays a
    //  cliff, sharp at its foot)
    const g = late.terPaintAt(x, z);
    cr = lerp(cr, NAT_G[0] / t, w); cg = lerp(cg, NAT_G[1] / t, w); cb = lerp(cb, NAT_G[2] / t, w);
    bed = lerp(bed, NAT_G[3], w); snow = lerp(snow, NAT_G[4], w); rock = lerp(rock, NAT_G[5], w);
    wood = lerp(wood, NAT_G[6], w); tone = lerp(tone, NAT_G[7], w);
    islNatA[k4 + 2] = lerp(sx, g[0], w); islNatA[k4 + 3] = lerp(sz, g[1], w);
  }
  islColA[k3] = cr * t; islColA[k3 + 1] = cg * t; islColA[k3 + 2] = cb * t;
  islNatA[k4] = bed; islNatA[k4 + 1] = snow;
  islMatA[k4] = Math.round(clamp01(rock) * 255); islMatA[k4 + 1] = Math.round(clamp01(wood) * 255);
  islMatA[k4 + 2] = Math.round(clamp01(tone) * 255); islMatA[k4 + 3] = Math.round(clamp01(islHorizon(o, x, y, z)) * 255);
}

/**
 * Reseat island n ahead of the jet with a fresh shape, then rebuild it.
 * `spread` = place anywhere around the jet instead of in the forward wedge (the
 * initial fill, where there is no "ahead" yet and the whole ring is available).
 */
function islRecycle(n, fa, d0, d1, spread) {
  const o = islands[n];
  const p = G.player.root.position;
  o.R = rand(130, 340);
  o.H = o.R * rand(0.28, 0.52);
  o.sx = rand(0.68, 1.35);
  o.rot = rand(0, Math.PI * 2);
  o.tint = rand(0.88, 1.10);
  o.lobe = [rand(0.10, 0.22), rand(0, 6.283), rand(0, 6.283)];
  const np = 2 + ((Math.random() * 3) | 0);          // 2–4 summits → ridges, not domes
  o.peaks = [];
  for (let i = 0; i < np; i++) {
    const a = rand(0, Math.PI * 2), r = rand(0, 0.38);
    o.peaks.push([Math.cos(a) * r, Math.sin(a) * r, rand(0.42, 0.80), rand(0.40, 0.85)]);
  }
  // normalise the summit stack so hr always tops out near 1.04, whatever the peaks
  // happened to overlap into — the colour bands above are calibrated to that range
  let hmax = 0;
  for (let i = 0; i < np; i++) {
    const q = o.peaks[i];
    let sum = 0;
    for (let j = 0; j < np; j++) {
      const r = o.peaks[j], dx = q[0] - r[0], dz = q[1] - r[1];
      sum += r[3] * Math.exp(-(dx * dx + dz * dz) / (r[2] * r[2]));
    }
    if (sum > hmax) hmax = sum;
  }
  if (hmax > 0) for (let i = 0; i < np; i++) o.peaks[i][3] *= 0.80 / hmax;
  // Placement is BEST-OF-N, not first-fit. First-fit kept the LAST random try when it
  // ran out of attempts, which is how mountains ended up inside each other; scoring
  // every candidate by its worst clearance and keeping the roomiest degrades into
  // "a bit tight" instead of "interpenetrating", and stops early once one truly fits.
  let bx = p.x + Math.sin(fa) * d1, bz = p.z + Math.cos(fa) * d1, bs = -1e9;
  for (let tries = 0; tries < 14; tries++) {
    const a = spread ? rand(-Math.PI, Math.PI) : fa + rand(-1.6, 1.6);
    // sqrt keeps the seed fill uniform per unit AREA rather than bunched at the centre
    const dist = spread ? Math.sqrt(rand(0.1, 1)) * d1 : rand(d0, d1);
    const x = p.x + Math.sin(a) * dist, z = p.z + Math.cos(a) * dist;
    let score = 1e9;
    for (let m = 0; m < ISL_N; m++) {
      if (m === n || !islands[m].live) continue;
      const dx = islands[m].x - x, dz = islands[m].z - z;
      const gap = Math.sqrt(dx * dx + dz * dz) - islands[m].R - o.R - ISL_SEP;
      if (gap < score) score = gap;
    }
    // step 12: a buried island is a wasted island, and half-buried is worse
    if (late._terLive && late.terrainHeightAt(x, z) > 0) score -= 6000;
    if (score > bs) { bs = score; bx = x; bz = z; }
    if (bs > 0) break;
  }
  o.x = bx; o.z = bz;
  o.live = true;
  islBuild(n);
  _islMask = -1;                                    // force an index repack
}

/**
 * Pack the visible islands into the front of the index buffer. This IS the cull:
 * out-of-range and hard-behind islands never reach the rasteriser, and because
 * every island keeps a fixed vertex slot the repack is a few memcpys that run only
 * when the set actually changes (a handful of times a minute).
 */
function islCull() {
  const p = G.player.root.position;
  camera.getWorldDirection(_wl3);
  let mask = 0;
  for (let n = 0; n < ISL_N; n++) {
    const o = islands[n];
    if (!o.live) continue;
    const dx = o.x - p.x, dz = o.z - p.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d - o.R > ISL_VIS) continue;
    if (d > o.R + 500 && (dx * _wl3.x + dz * _wl3.z) / (d || 1) < -0.34) continue;
    mask |= 1 << n;
  }
  if (mask === _islMask) return;
  _islMask = mask;
  if (NATURE) { for (let n = 0; n < ISL_N; n++) islMeshes[n].visible = (mask & (1 << n)) !== 0; return; }
  let w = 0;
  for (let n = 0; n < ISL_N; n++) {
    if (!(mask & (1 << n))) continue;
    islIdxA.set(islIdxView[n], w); w += ISL_TN * 3;
  }
  islGeo.setDrawRange(0, w);
  islGeo.index.needsUpdate = true;
}

// ─────────────────────── clouds ───────────────────────
const CLD_N = 34;
const CLD_KEEP = 1700, CLD_SPAWN0 = 700, CLD_SPAWN1 = 1650;
const CLD_Y0 = 150, CLD_Y1 = 380;             // the jet's cruise band: weave through
const CLD_W0 = 80, CLD_W1 = 175;              // half width
const CLD_WIND_X = 2.6, CLD_WIND_Z = 1.3;
// The atlas is a 2×2 grid of 128px cells, but a cumulus only fills a BAND of its
// cell, so each quad samples exactly that band — and the quad's aspect is derived
// from it. Getting this wrong is what turns billboard clouds into grey smears:
// stretching a 1.4:1 blob onto a 2.6:1 card reads as motion blur, not as sky.
const CLD_CELL = 128, CLD_ATLAS = 256;
const CLD_U0 = 2, CLD_U1 = 126, CLD_V0 = 20, CLD_V1 = 108;   // px inside the cell
const CLD_ASP = (CLD_U1 - CLD_U0) / (CLD_V1 - CLD_V0);

/** 2×2 atlas of soft cumulus alpha blobs — variety without a second draw call. */
function cloudTex() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = CLD_ATLAS;
  const g = cv.getContext('2d');
  // three rows of overlapping puffs: a broad base, a narrower shoulder and a cap.
  // [y, count, half-span, r near the ends, r at the middle]
  const ROWS = [[-14, 7, 36, 18, 27], [-34, 5, 26, 15, 24], [-52, 3, 14, 13, 19]];
  for (let k = 0; k < 4; k++) {
    const cx = (k & 1) * CLD_CELL, cy = (k >> 1) * CLD_CELL;
    g.save();
    g.beginPath(); g.rect(cx, cy, CLD_CELL, CLD_CELL); g.clip();
    g.translate(cx + CLD_CELL * 0.5, cy + 96);      // origin = the flat cloud base
    let sd = 9781 + k * 3167;
    const rnd = () => { sd = (sd * 1103515 + 12345) & 0x7fffffff; return (sd % 10007) / 10007; };
    for (let r = 0; r < ROWS.length; r++) {
      const R = ROWS[r], n = R[1];
      for (let i = 0; i < n; i++) {
        const u = n === 1 ? 0.5 : i / (n - 1);
        const px = (u - 0.5) * 2 * R[2] + (rnd() - 0.5) * 10;
        const py = R[0] + (rnd() - 0.5) * 9;
        const rr = lerp(R[3], R[4], Math.sin(u * Math.PI)) * (0.86 + 0.28 * rnd());
        const gr = g.createRadialGradient(px, py, 0, px, py, rr);
        gr.addColorStop(0, 'rgba(255,255,255,0.86)');
        gr.addColorStop(0.46, 'rgba(255,255,255,0.44)');
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = gr;
        g.beginPath(); g.arc(px, py, rr, 0, Math.PI * 2); g.fill();
      }
    }
    // flatten the base: cumulus sit ON their air mass, they do not hang from it
    g.globalCompositeOperation = 'destination-out';
    const fl = g.createLinearGradient(0, -4, 0, 14);
    fl.addColorStop(0, 'rgba(0,0,0,0)'); fl.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = fl; g.fillRect(-CLD_CELL, -4, CLD_CELL * 2, CLD_CELL);
    g.globalCompositeOperation = 'source-over';
    g.restore();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// hand-rolled fog so ALPHA fades with distance too: mixing a transparent card
// toward the fog colour still leaves a visible rectangle out at the far plane.
const cldMat = new THREE.ShaderMaterial({
  uniforms: {
    uMap: { value: cloudTex() }, uFog: { value: C_HORIZON },
    uNear: { value: 380 }, uFar: { value: 2500 },
  },
  vertexShader: `
    attribute vec4 aCol;
    varying vec4 vCol; varying vec2 vUv; varying float vDepth;
    void main(){
      vCol = aCol; vUv = uv;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vDepth = -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    uniform sampler2D uMap; uniform vec3 uFog; uniform float uNear, uFar;
    varying vec4 vCol; varying vec2 vUv; varying float vDepth;
    void main(){
      float a = texture2D(uMap, vUv).a * vCol.a;
      if (a < 0.004) discard;
      float f = smoothstep(uNear, uFar, vDepth);
      gl_FragColor = vec4(mix(vCol.rgb, uFog, f * 0.92), a * (1.0 - f));
    }`,
  transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
});
const cldGeo = new THREE.BufferGeometry();
const cldPosA = new Float32Array(CLD_N * 12);
const cldUvA = new Float32Array(CLD_N * 8);
const cldColA = new Float32Array(CLD_N * 16);
const cldIdxA = new Uint16Array(CLD_N * 6);
cldGeo.setAttribute('position', new THREE.BufferAttribute(cldPosA, 3));
cldGeo.setAttribute('uv', new THREE.BufferAttribute(cldUvA, 2));
cldGeo.setAttribute('aCol', new THREE.BufferAttribute(cldColA, 4));
cldGeo.setIndex(new THREE.BufferAttribute(cldIdxA, 1));
cldGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
const clouds = new THREE.Mesh(cldGeo, cldMat);
clouds.frustumCulled = false;
clouds.renderOrder = 1;      // after opaque, before smoke(2)/bars(3)/fire(4)/reticle(6)
scene.add(clouds);

const cldX = new Float32Array(CLD_N), cldY = new Float32Array(CLD_N);
const cldZ = new Float32Array(CLD_N), cldW = new Float32Array(CLD_N);
const cldH = new Float32Array(CLD_N), cldA = new Float32Array(CLD_N);
const cldOrd = new Int32Array(CLD_N), cldDist = new Float32Array(CLD_N);
for (let i = 0; i < CLD_N; i++) cldOrd[i] = i;

/** Reseat cloud i; `spread` = anywhere around the jet (the initial fill). */
function cldRecycle(i, fa, spread) {
  const p = G.player.root.position;
  const a = spread ? rand(-Math.PI, Math.PI) : fa + rand(-1.5, 1.5);
  const d = spread ? Math.sqrt(Math.random()) * CLD_KEEP * 0.95 : rand(CLD_SPAWN0, CLD_SPAWN1);
  cldX[i] = p.x + Math.sin(a) * d;
  cldZ[i] = p.z + Math.cos(a) * d;
  cldY[i] = rand(CLD_Y0, CLD_Y1);
  cldW[i] = rand(CLD_W0, CLD_W1);
  cldH[i] = cldW[i] / CLD_ASP * rand(0.88, 1.14);        // aspect comes from the atlas
  cldA[i] = rand(0.50, 0.88);
  // sample only the drawn band of one cell. CanvasTexture is flipY, so canvas rows
  // count DOWN while v counts up — hence 1 - y/atlas.
  const cx = (i & 1) * CLD_CELL, cy = ((i >> 1) & 1) * CLD_CELL;
  const u0 = (cx + CLD_U0) / CLD_ATLAS, u1 = (cx + CLD_U1) / CLD_ATLAS;
  const vb = 1 - (cy + CLD_V1) / CLD_ATLAS, vt = 1 - (cy + CLD_V0) / CLD_ATLAS;
  const u = i * 8;
  cldUvA[u] = u0; cldUvA[u + 1] = vb;
  cldUvA[u + 2] = u1; cldUvA[u + 3] = vb;
  cldUvA[u + 4] = u1; cldUvA[u + 5] = vt;
  cldUvA[u + 6] = u0; cldUvA[u + 7] = vt;
  cldGeo.attributes.uv.needsUpdate = true;
}

// NATURE: filled in by clouds.js, which then draws the sky's clouds itself
// (veil: how much of a cloud the eye is in, or close to, hangs before the sun: 0..1)
const cldSky = { on: false, n: 0, x: null, y: null, z: null, w: null, a: null, veil: 0 };

/** Rebuild every cloud quad as a Y-axis billboard, written far→near. */
function cldDraw(dt) {
  const p = G.player.root.position;
  // Y-axis billboarding: the layer stays upright when the jet banks, which is what
  // sells it as sky instead of as cards pinned to the lens
  camera.getWorldDirection(_wl1);
  let rx = -_wl1.z, rz = _wl1.x;
  const rl = Math.sqrt(rx * rx + rz * rz) || 1; rx /= rl; rz /= rl;
  const sax = Math.sin(SUN_AZ), saz = Math.cos(SUN_AZ);
  const hz = skyMat.uniforms.uSunHaze.value;      // the graded bloom colour, same space
  const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  const fa = Math.atan2(G.player.forward(_wl2).x, _wl2.z);

  for (let i = 0; i < CLD_N; i++) {
    cldX[i] += CLD_WIND_X * dt; cldZ[i] += CLD_WIND_Z * dt;
    const ddx = cldX[i] - p.x, ddz = cldZ[i] - p.z;
    if (ddx * ddx + ddz * ddz > CLD_KEEP * CLD_KEEP) cldRecycle(i, fa, false);
    const ex = cldX[i] - cx, ey = cldY[i] - cy, ez = cldZ[i] - cz;
    cldDist[i] = Math.sqrt(ex * ex + ey * ey + ez * ez);
  }
  if (cldSky.on) return;                         // (moved and recycled all the same: that draws random numbers)
  // insertion sort on a near-sorted array: back-to-front, so the puffs blend right
  for (let k = 1; k < CLD_N; k++) {
    const v = cldOrd[k], d = cldDist[v];
    let j = k - 1;
    while (j >= 0 && cldDist[cldOrd[j]] < d) { cldOrd[j + 1] = cldOrd[j]; j--; }
    cldOrd[j + 1] = v;
  }

  for (let s = 0; s < CLD_N; s++) {
    const i = cldOrd[s], w = cldW[i], h = cldH[i];
    const x = cldX[i], y = cldY[i], z = cldZ[i];
    const k = i * 12;
    cldPosA[k] = x - rx * w; cldPosA[k + 1] = y - h; cldPosA[k + 2] = z - rz * w;
    cldPosA[k + 3] = x + rx * w; cldPosA[k + 4] = y - h; cldPosA[k + 5] = z + rz * w;
    cldPosA[k + 6] = x + rx * w; cldPosA[k + 7] = y + h; cldPosA[k + 8] = z + rz * w;
    cldPosA[k + 9] = x - rx * w; cldPosA[k + 10] = y + h; cldPosA[k + 11] = z - rz * w;
    // fade out as the lens enters the puff, or you fly through a card edge
    const a = cldA[i] * clamp01((cldDist[i] - w * 0.5) / (w * 0.9));
    // clouds on the sun's side catch the light; the rest keep their own shade
    const dl = Math.sqrt((x - cx) * (x - cx) + (z - cz) * (z - cz)) || 1;
    const sd = clamp01(((x - cx) / dl * sax + (z - cz) / dl * saz) * 0.5 + 0.5);
    const lit = 0.84 + 0.30 * sd;
    // …and they take the sky's own bloom COLOUR with it, cubed so only the puffs
    // genuinely pointing at the sun warm up. uSunHaze is cream at noon and deep
    // orange at dusk, which is what stops a sunset lighting a grey-purple overcast.
    const warm = sd * sd * sd * 0.46;
    const c = i * 16;
    for (let v = 0; v < 4; v++) {
      const src = v >= 2 ? CLD_TOP : CLD_BOT;
      const m = lit * (v >= 2 ? 1 : 0.94), wm = warm * m;
      cldColA[c + v * 4] = src.r * (m - wm) + hz.r * wm;
      cldColA[c + v * 4 + 1] = src.g * (m - wm) + hz.g * wm;
      cldColA[c + v * 4 + 2] = src.b * (m - wm) + hz.b * wm;
      cldColA[c + v * 4 + 3] = a;
    }
    const o = i * 4, qi = s * 6;
    cldIdxA[qi] = o; cldIdxA[qi + 1] = o + 1; cldIdxA[qi + 2] = o + 2;
    cldIdxA[qi + 3] = o; cldIdxA[qi + 4] = o + 2; cldIdxA[qi + 5] = o + 3;
  }
  cldGeo.attributes.position.needsUpdate = true;
  cldGeo.attributes.aCol.needsUpdate = true;
  cldGeo.index.needsUpdate = true;
}

// ─────────────────────── the system ───────────────────────
let _todT = 0, _todLast = -1, _islT = 0;

/** Rewind the day→dusk clock. resetRun() calls this: `tod` is clamped, so without it
 *  a run longer than TOD_PERIOD left every LATER run pinned at the darkest grade. */
function todReset() { _todT = 0; _todLast = -1; }

registerSystem('world', 30, (dt, t, rdt) => {
  // tod runs on FLYING time, so parking on the start screen does not burn the day
  if (G.state === 'playing' || G.state === 'launch') _todT += dt;
  const tod = TOD_PIN ? TOD_FIXED : clamp01(_todT / TOD_PERIOD);
  G.tod = tod;
  if (Math.abs(tod - _todLast) > 0.0008) { applyTod(tod); _todLast = tod; }
  cldMat.uniforms.uNear.value = scene.fog.near;
  cldMat.uniforms.uFar.value = scene.fog.far;

  const p = G.player.root.position;
  const fa = Math.atan2(G.player.forward(_wl1).x, _wl1.z);
  // recycling is throttled AND capped at one rebuild per tick: at 90–165 u/s that
  // is far more headroom than needed, and it keeps the geometry rebuild off the
  // frame a wave spawns on
  _islT += rdt;
  // In a multiplayer match the islands are SOLID terrain every player must agree on,
  // placed once from the match seed — recycling them around one pilot would put an
  // island in front of you that nobody else can see.
  if (_islT > 0.28 && G.mode !== 'mp') {
    _islT = 0;
    for (let n = 0; n < ISL_N; n++) {
      const o = islands[n];
      const dx = o.x - p.x, dz = o.z - p.z;
      const d2 = dx * dx + dz * dz;
      const behind = (dx * Math.sin(fa) + dz * Math.cos(fa)) < 0;
      if (!o.live || d2 > ISL_KEEP * ISL_KEEP || (behind && d2 > ISL_BEHIND * ISL_BEHIND)) {
        islRecycle(n, fa, ISL_SPAWN0, ISL_SPAWN1);
        break;
      }
    }
  }
  if (NATURE) islPaintStep(420);
  islCull();
  cldDraw(dt);
}, { always: true });

// ── seed the world before frame 1: headless renders ~one frame, and no run should
// open on an empty sea. ?isl=N parks a big island N units dead ahead, ?tod=v pins
// the grade (0 = day, 1 = deep dusk) so any hour can be photographed.
{
  const fa0 = Math.atan2(G.player.forward(_wl1).x, _wl1.z);
  // The scripted "hero" pair — pulled in close so the opening shot has land on the
  // horizon — is laid down FIRST, so the best-of-N placement of the other ten sees it
  // as an obstacle. Seeding everything and then overwriting two of them re-created the
  // exact overlap the placement scoring exists to prevent.
  const seed = [[980, 0.30, 320, 0.44], [1460, -0.52, 250, 0.36]];
  for (let i = 0; i < seed.length; i++) {
    const o = islands[i], a = fa0 + seed[i][1];
    islRecycle(i, fa0, ISL_SPAWN0, ISL_SPAWN1, true);   // for the shape; position follows
    o.x = G.player.root.position.x + Math.sin(a) * seed[i][0];
    o.z = G.player.root.position.z + Math.cos(a) * seed[i][0];
    o.R = seed[i][2]; o.H = o.R * seed[i][3]; o.sx = 1 + i * 0.2;
    islBuild(i);
  }
  for (let n = seed.length; n < ISL_N; n++) islRecycle(n, fa0, ISL_SPAWN0, ISL_SPAWN1, true);
  if (QS.has('isl')) {
    const o = islands[0], d = parseFloat(QS.get('isl')) || 700;
    o.x = G.player.root.position.x + Math.sin(fa0) * d;
    o.z = G.player.root.position.z + Math.cos(fa0) * d;
    o.R = 280; o.H = 118; o.sx = 1.1;
    islBuild(0);
  }
  for (let i = 0; i < CLD_N; i++) cldRecycle(i, fa0, true);
  applyTod(TOD_PIN ? TOD_FIXED : 0);
  _todLast = TOD_PIN ? TOD_FIXED : 0;
  islCull();
  cldDraw(0);
}

export {
  CLD_N,
  C_ISL_GRASS,
  C_ISL_ROCK,
  C_ISL_SAND,
  C_ISL_SCREE,
  C_ISL_VEG,
  ISL_N,
  ISL_SPAWN0,
  ISL_SPAWN1,
  ISL_VIS,
  C_NAT_SUNROCK,
  TOD_KEYS,
  TOD_PERIOD,
  applyTod,
  cldDist,
  cldDraw,
  cldMat,
  cldRecycle,
  cldSky,
  cldW,
  cldX,
  cldY,
  cldZ,
  clouds,
  hemiLight,
  isl,
  islBuild,
  islBuildAll,
  islCull,
  islGen,
  islHorizon,
  islMat,
  islMeshes,
  islPaintStep,
  islRecycle,
  islRenderedY,
  islSlopeAt,
  islandHeightAt,
  islands,
  todReset,
};
