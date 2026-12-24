// VAPOR STRIKE — src/world/world.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, registerSystem } from '../core/boot.js';
import { clamp01, lerp, rand, smoothstep } from '../core/math.js';
import { camera, scene } from '../render/renderer.js';
import { C_HORIZON, SUN_DIR, rimLight, skyMat, sunLight } from '../render/sky.js';
import { C_SEA_CAP, C_SEA_DEEP, C_SEA_LIT, sea } from './ocean.js';
import { FOREST_E1, NATURE, TREELINE, forestDensity, natHash, natNoise } from './nature.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get CLD_N() { return CLD_N; },
  get cldA() { return cldA; },
  get cldW() { return cldW; },
  get cldX() { return cldX; },
  get cldY() { return cldY; },
  get cldZ() { return cldZ; },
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
  { t: 0.00, sunE: 0.2507, sunI: 2.85, hemiI: 1.25, rimI: 0.85,
    fogNear: 520, fogFar: 3400, seaRough: 0.50,
    zen: '#0f3d78', mid: '#5f9ed6', hor: '#c6d3d8', haze: '#ffdcb0', sun: '#ffe1ae',
    sunC: '#ffdcae', hemiS: '#9cc0e8', hemiG: '#3a3428', rimC: '#9cc4ff',
    seaD: '#071b2a', seaL: '#175a78', seaC: '#dceaef',
    cldT: '#ffffff', cldB: '#dbe6f2', islT: '#dfe6e4' },
  { t: 0.56, sunE: 0.1330, sunI: 2.50, hemiI: 1.20, rimI: 0.78,
    fogNear: 470, fogFar: 3150, seaRough: 0.46,
    zen: '#123a72', mid: '#5d8ec4', hor: '#c99a72', haze: '#ffc98a', sun: '#ffcf92',
    sunC: '#ffb877', hemiS: '#a8b6d4', hemiG: '#3a3428', rimC: '#a9b8ff',
    seaD: '#08161f', seaL: '#255a6a', seaC: '#f2e2cc',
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
    seaD: '#111f33', seaL: '#31567a', seaC: '#a8b6cc',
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

  const e = lerp(a.sunE, b.sunE, f), ce = Math.cos(e);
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
    NAT_SNOW_U.value.lerpColors(C_NAT_SNOW, C_NAT_SNOW_DUSK, smoothstep(0.35, 1.0, v));
    NAT_CLD_K.value = 0.40 * smoothstep(0.045, 0.20, e);
  }
}

// ─────────────────────── islands ───────────────────────
const ISL_N = 12;
// NATURE doubles the spokes and nearly doubles the rings. The 22×10 grid was the
// "billiard ball" floor: islProfile's ridge term and the 3/5/7 coastline harmonics
// are both finer than it could draw, so silhouettes came out as smooth polygons and
// every ridge as one long facet. Same field, same placement — just sampled closer.
const ISL_SPOKES = NATURE ? 48 : 22;
// normalized land-ring radii, bunched near the rim where the beach band and the
// coastline wobble need the resolution; one extra ring is the underwater skirt
const ISL_DL = NATURE
  ? [0.06, 0.13, 0.20, 0.27, 0.34, 0.41, 0.48, 0.55, 0.62, 0.68, 0.74, 0.79, 0.84,
     0.88, 0.92, 0.95, 0.975, 1.00]
  : [0.11, 0.24, 0.37, 0.49, 0.61, 0.72, 0.82, 0.90, 0.955, 1.00];
// NATURE: a BEACH APRON past the rim — three more rings at these fractions of a width
// that islShore() picks per spoke (0 on a cliff coast, ~30-45 units on a gentle one).
// The height FIELD is untouched: islandHeightAt() still says open sea out there, and
// the apron is a visual skin no higher than a wave crest or two (see islShore).
const ISL_APF = NATURE ? [0.45, 0.74, 1.0] : [];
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

// ─────────────────────── nature ground (NATURE only) ───────────────────────
// ONE painter for every piece of land — the mainland clipmap calls it too — so a
// beach, a forest floor or a snowfield is the same colour on an island and on the
// continent, and both follow nature.js's biome rule: the ground under a forest is
// painted forest floor from the SAME forestDensity() the trees are planted by, so a
// stand reads as a forest even between its trunks, and a clearing reads as a clearing.
//
// Bands, low to high: wet sand → meadow (lush in the regional lows) with dry-grass
// patches → heath → alpine meadow above FOREST_E1 → bare rock by TREELINE → snow.
// Every boundary is pushed around by noise at three scales (~1100 / 280 / 75 units),
// because a band at a fixed height draws a contour line straight across a massif.
//
// Two things vertex colour cannot do at a 17-unit spacing go to the fragment shader
// as a per-vertex weight pair (aNat): ROCK STRATA (a canyon wall spans two or three
// vertices — horizontal layers need per-pixel height) and the SNOW EDGE (interpolated
// weights smear white down a slope; the shader thresholds them against world-space
// noise so the edge is crisp and ragged, and steep facets shed it to show the rock).
const C_NAT_LUSH = new THREE.Color('#4d6a36');
const C_NAT_FOREST = new THREE.Color('#2e4425');
const C_NAT_FOREST2 = new THREE.Color('#465c2c');
const C_NAT_DRY = new THREE.Color('#968c58');
const C_NAT_HEATH = new THREE.Color('#6e5c4b');
const C_NAT_ALPINE = new THREE.Color('#7a8a4d');
const C_NAT_ROCKC = new THREE.Color('#5c5e60');      // cool granite, the other half of the rock
const C_NAT_ROCKW = new THREE.Color('#9a7655');      // warm sandstone on the gorge walls
const C_NAT_SCREE = new THREE.Color('#8e897f');
const C_NAT_SUNROCK = new THREE.Color('#8a7a62');
const C_NAT_SNOW = new THREE.Color('#e3e5e6');
// The sun's bearing never changes (applyTod moves elevation only), and a cached tile
// must paint the same at noon and at dusk or the land would seam where it refilled —
// so the painter uses the day key's direction, fixed at load, not the live SUN_DIR.
const NAT_SX = SUN_DIR.x, NAT_SY = SUN_DIR.y, NAT_SZ = SUN_DIR.z;
const NAT_SH = 1 / (Math.sqrt(NAT_SX * NAT_SX + NAT_SZ * NAT_SZ) || 1);
/**
 * natNoise on ROTATED axes. Value noise keeps its lattice's axis-aligned squares, and
 * every threshold below (patch edges, the tree line) sharpens them — from altitude
 * the land read as a quilt of square fields. Each octave is turned by its own angle
 * (cos/sin pairs), so no two lattices line up and the squares never stack.
 */
function natRot(x, z, s, c, sn, salt) {
  return natNoise((x * c - z * sn) / s, (x * sn + z * c) / s, salt);
}
/** natGround's output: linear r, g, b, then the strata weight and the snow weight. */
const NAT_G = new Float32Array(5);

/**
 * Paint one land vertex into NAT_G. `e` is the true ground elevation (what the trees
 * read), `hb` the height above this coast's shoreline (the beach is the same width on
 * every coast), `slope` rise/run with (dx, dz) the uphill gradient, `g` how much the
 * rock goes warm sandstone (terGorge on the mainland; the shore cliff on an island)
 * and `top` an extra summit-rock weight (islands). `fs` is the slope the FOREST rule
 * reads, from the shared samplers (terrain.js terSlopeAt / islSlopeAt) — the very
 * number the tree planter feeds forestDensity at the same point; `slope` stays the
 * ring's own measure for rock, scree and snow.
 */
function natGround(x, z, e, hb, slope, dx, dz, g, top, fs) {
  const o = NAT_G;
  if (e <= 0) {                                  // submerged shelf: dark wet rock
    o[0] = C_ISL_ROCK.r * 0.18; o[1] = C_ISL_ROCK.g * 0.24; o[2] = C_ISL_ROCK.b * 0.30;
    o[3] = 0; o[4] = 0;
    return;
  }
  const nL = natRot(x, z, 1100, 0.8, 0.6, 31);       // regional
  const nM = natRot(x, z, 280, 0.966, -0.259, 37);   // a slope's worth
  const nS = natRot(x, z, 75, 0.423, 0.906, 41);     // a few facets
  // 1. sand strip → meadow, lusher in the regional lows
  const b1 = smoothstep(0.6, 3.6, hb + (nS - 0.5) * 2.5);
  const lu = smoothstep(0.30, 0.70, nL);
  let cr = lerp(C_ISL_GRASS.r, C_NAT_LUSH.r, lu);
  let cg = lerp(C_ISL_GRASS.g, C_NAT_LUSH.g, lu);
  let cb = lerp(C_ISL_GRASS.b, C_NAT_LUSH.b, lu);
  cr = lerp(C_ISL_SAND.r, cr, b1); cg = lerp(C_ISL_SAND.g, cg, b1); cb = lerp(C_ISL_SAND.b, cb, b1);
  // 2. dry grass in the low country, heath higher up — as PATCHES, two-sided noise
  const pt = clamp01((0.7 * nM + 0.3 * nS - 0.50) * 3.6) * smoothstep(6, 16, e) * 0.78;
  const hh = smoothstep(90, 150, e + (nS - 0.5) * 40);
  cr = lerp(cr, lerp(C_NAT_DRY.r, C_NAT_HEATH.r, hh), pt);
  cg = lerp(cg, lerp(C_NAT_DRY.g, C_NAT_HEATH.g, hh), pt);
  cb = lerp(cb, lerp(C_NAT_DRY.b, C_NAT_HEATH.b, hh), pt);
  // …and a field-sized two-sided mottle on the flat low ground (valley and canyon
  // floors). Flat ground is lit uniformly, so ALBEDO is the only thing that can break
  // it up — without this a gorge floor photographed as one sheet of green felt.
  const lm = natRot(x, z, 120, 0.208, 0.978, 59), lg = (1 - smoothstep(0.30, 0.55, slope))
           * (1 - smoothstep(90, 130, e)) * smoothstep(5, 12, e);
  const lv = clamp01((0.42 - lm) * 3.2) * lg * 0.55, ld = clamp01((lm - 0.58) * 3.2) * lg * 0.50;
  cr = lerp(lerp(cr, C_NAT_LUSH.r * 0.82, lv), C_NAT_DRY.r, ld);
  cg = lerp(lerp(cg, C_NAT_LUSH.g * 0.82, lv), C_NAT_DRY.g, ld);
  cb = lerp(lerp(cb, C_NAT_LUSH.b * 0.82, lv), C_NAT_DRY.b, ld);
  // 3. alpine meadow over the forest, bare rock by the tree line (both lines ragged)
  const ea = e + (nM - 0.5) * 40 + (nS - 0.5) * 14;
  const al = smoothstep(FOREST_E1 - 15, FOREST_E1 + 20, ea);
  cr = lerp(cr, C_NAT_ALPINE.r, al); cg = lerp(cg, C_NAT_ALPINE.g, al); cb = lerp(cb, C_NAT_ALPINE.b, al);
  // 4. forest floor, from the very rule the trees are planted by
  const fd = forestDensity(x, z, e, fs);
  // (its own two tones follow a stand-sized noise, so a forest floor is never one
  //  flat sheet of green either)
  const ff = Math.min(1, fd * 1.3) * 0.88;
  const fv = clamp01(0.55 * nS + 0.45 * natRot(x, z, 150, 0.616, -0.788, 53));
  cr = lerp(cr, lerp(C_NAT_FOREST.r, C_NAT_FOREST2.r, fv), ff);
  cg = lerp(cg, lerp(C_NAT_FOREST.g, C_NAT_FOREST2.g, fv), ff);
  cb = lerp(cb, lerp(C_NAT_FOREST.b, C_NAT_FOREST2.b, fv), ff);
  // the field mottle carries on under the forest as light and shade, so a wooded
  // valley floor keeps its patchwork too
  const fm = 1 + (lm - 0.5) * 0.7 * lg * ff;
  cr *= fm; cg *= fm; cb *= fm;
  // 5. rock: above the tree line, on steep faces, and on bare island summits. Its
  //    own colour wanders between brown and cool granite, and goes warm sandstone
  //    on the gorge walls so a canyon reads as cut stone, not as a green ditch.
  const ar = smoothstep(TREELINE - 12, TREELINE + 22, ea);
  const st = smoothstep(0.42, 0.88, slope) * smoothstep(2, 12, hb);
  const rk = Math.max(ar, st, top * (1 - fd));
  // (two scales, so a whole massif is not one rock colour)
  const rc = smoothstep(0.30, 0.70, 0.62 * nM + 0.38 * nS);
  let rr = lerp(C_ISL_ROCK.r, C_NAT_ROCKC.r, rc);
  let rg = lerp(C_ISL_ROCK.g, C_NAT_ROCKC.g, rc);
  let rb = lerp(C_ISL_ROCK.b, C_NAT_ROCKC.b, rc);
  const gw = g > 0 ? smoothstep(0.05, 0.55, g) * (1 - ar) : 0;
  rr = lerp(rr, C_NAT_ROCKW.r, gw); rg = lerp(rg, C_NAT_ROCKW.g, gw); rb = lerp(rb, C_NAT_ROCKW.b, gw);
  // …warm where the face turns to the key light (flatShading lights the facet but
  //    nothing else gives the ALBEDO a sun side)
  const nInv = 1 / Math.sqrt(dx * dx + dz * dz + 1);
  const lit = clamp01((-dx * NAT_SX + NAT_SY - dz * NAT_SZ) * nInv * 1.6);
  const sl = lit * 0.55;
  rr = lerp(rr, C_NAT_SUNROCK.r, sl); rg = lerp(rg, C_NAT_SUNROCK.g, sl); rb = lerp(rb, C_NAT_SUNROCK.b, sl);
  // …and weathering STREAKS down the fall line: noise stretched along the gradient,
  // so rain-darkened runnels and pale washes run downhill instead of across
  if (slope > 0.3) {
    const gl = 1 / Math.sqrt(dx * dx + dz * dz);
    const ux = dx * gl, uz = dz * gl;
    const sk = natNoise((x * uz - z * ux) / 46, (x * ux + z * uz) / 170, 103);
    const sv = 1 + (sk - 0.5) * 0.36 * smoothstep(0.3, 0.8, slope);
    rr *= sv; rg *= sv; rb *= sv;
  }
  cr = lerp(cr, rr, rk); cg = lerp(cg, rg, rk); cb = lerp(cb, rb, rk);
  // 6. scree: the talus apron on moderate slopes under the high cliffs
  const sc = smoothstep(0.26, 0.46, slope) * (1 - smoothstep(0.72, 1.0, slope))
           * smoothstep(TREELINE - 45, TREELINE, ea) * smoothstep(0.40, 0.62, nS) * 0.8;
  cr = lerp(cr, C_NAT_SCREE.r, sc); cg = lerp(cg, C_NAT_SCREE.g, sc); cb = lerp(cb, C_NAT_SCREE.b, sc);
  // 7. snow weight (thresholded at 0.5 in the shader): a ragged line that sits LOWER
  //    on faces turned from the sun and on gentle ground, higher on sunny steep rock
  const hl = Math.sqrt(dx * dx + dz * dz) || 1;
  const face = (-dx * NAT_SX - dz * NAT_SZ) * NAT_SH / hl * clamp01(slope * 3);
  const snl = TREELINE + 34 + 26 * face + 40 * (nM - 0.5);
  o[4] = clamp01((e - snl) / 26 + 0.5 + (0.45 - slope) * 0.35);
  o[3] = Math.max(rk, sc) * (0.55 + 0.45 * gw);
  // 8. brightness at two more scales, then the waterline darkening
  const wet = 1 - 0.28 * (1 - smoothstep(0, 4.5, hb));
  const m = wet * (0.90 + 0.20 * natRot(x, z, 520, 0.940, 0.342, 43))
                * (0.94 + 0.12 * natHash(Math.round(x / 17), Math.round(z / 17), 47));
  o[0] = cr * m; o[1] = cg * m; o[2] = cb * m;
}

// The fragment half: strata on steep rock, the snow edge, the smoothed cliff normal
// and the cloud shadows. Injected into the shared land material, so islands and
// mainland get it in one program — no extra draw call.
//
// aNat = (strata weight, snow weight, ground slope dh/dx, dh/dz). The slope is the
// SMOOTH surface under the facets: flatShading lights every triangle by its own
// normal, and on a wall that crosses the lattice at an angle the two triangles of each
// quad (and the diagonals that alternate with them) came out as a regular harlequin of
// light and dark teeth. On steep faces only, the lit normal leans toward the smooth one
// — gentle ground keeps its crisp low-poly facets.
const NAT_SNOW_U = { value: new THREE.Color().copy(C_NAT_SNOW) };
// snow ALBEDO through the grade: at dusk the shadow side is lit almost only by the
// blue-violet sky fill, through a bluish land tint — a full #e3e5e6 there turned every
// shaded snowfield saturated periwinkle and made it the brightest thing on the ground.
// A darker, faintly warm albedo keeps it reading as snow in shade.
const C_NAT_SNOW_DUSK = new THREE.Color('#b2aaa4');
// CLOUD SHADOWS: the NAT_CLD nearest shadows (cldShade picks them each frame), each
// (x, z, cloud height, footprint radius) + density; the shader traces the fragment up
// the live sun direction to the cloud's height and darkens it inside a soft, lumpy
// disc. uCldK scales it with how much of the light the sun actually carries: 0.40 at
// noon, nothing once the sun sits on the horizon. Land only (the sea is ocean.js's).
const NAT_CLD = 8;
const NAT_CLD_U = { value: [] };
const NAT_CLD_D = { value: new Float32Array(NAT_CLD) };
for (let i = 0; i < NAT_CLD; i++) NAT_CLD_U.value.push(new THREE.Vector4(0, 0, 1e5, 1));
const NAT_CLD_K = { value: 0 };
const NAT_SUN_U = { value: SUN_DIR };
// (unrolled with constant indices: SwiftShader, and so possibly some drivers, read
//  only element 0 of a uniform array indexed by the loop counter here)
let NAT_CLD_GLSL = '';
for (let k = 0; k < NAT_CLD; k++) NAT_CLD_GLSL += `
          { vec4 c = uCld[${k}]; float h = max(c.z - vNatW.y, 0.0);
            vec2 q = (vNatW.xz + sd * h - c.xy) / c.w;
            float d = length(vec2(dot(q, sh) * el, q.x * sh.y - q.y * sh.x))
                    + 0.30 * (natN(q * 2.3 + c.xy * 0.01) - 0.5);
            cs = max(cs, uCldD[${k}] * step(0.001, h) * (1.0 - smoothstep(0.55, 1.0, d))); }`;
function natMaterial(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNatSnow = NAT_SNOW_U;
    sh.uniforms.uCld = NAT_CLD_U; sh.uniforms.uCldD = NAT_CLD_D;
    sh.uniforms.uCldK = NAT_CLD_K; sh.uniforms.uNatSun = NAT_SUN_U;
    sh.vertexShader = 'attribute vec4 aNat;\nvarying vec4 vNat;\nvarying vec3 vNatW;\n'
      + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        vNat = aNat;
        vNatW = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    sh.fragmentShader = `varying vec4 vNat;
      varying vec3 vNatW;
      uniform vec3 uNatSnow;
      uniform vec4 uCld[${NAT_CLD}];
      uniform float uCldD[${NAT_CLD}];
      uniform float uCldK;
      uniform vec3 uNatSun;
      float natH(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      float natN(vec2 p) {
        vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
        return mix(mix(natH(i), natH(i + vec2(1.0, 0.0)), u.x),
                   mix(natH(i + vec2(0.0, 1.0)), natH(i + vec2(1.0, 1.0)), u.x), u.y);
      }
` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      // the facet's own world normal — flat per triangle, like the lighting
      vec3 natFN = normalize(cross(dFdx(vNatW), dFdy(vNatW)));
      float natUp = abs(natFN.y);
      {
        float dist = length(vViewPosition);
        // STRATA, on real cliffs only. Bedding is not ruled: the layers dip and swell
        // (two warps), their THICKNESS varies (the layer index runs on a height that
        // is itself stretched by a slow noise of height), only some layers part with a
        // dark seam and each seam its own width, and whole faces are left unbedded or
        // eroded by a patch noise. Faded by the layer frequency on screen (fwidth),
        // so it can never alias into moire at range, and by distance.
        float hy = vNatW.y + 9.0 * natN(vNatW.xz * 0.0037) + 3.0 * natN(vNatW.xz * 0.016);
        float lf = (hy + 14.0 * natN(vec2(hy * 0.021, 5.0))) * 0.082;
        float li = floor(lf), fr = fract(lf);
        float lh = natH(vec2(li, 17.0)), lp = natH(vec2(li, 29.0));
        float pw = mix(0.05, 0.20, lp);
        float parting = 1.0 - step(0.42, lp) * 0.22 * (1.0 - smoothstep(0.0, pw, fr));
        float bed = smoothstep(0.22, 0.55, natN(vNatW.xz * 0.0034 + vec2(hy * 0.003, 0.0)))
                  * (0.55 + 0.45 * natN(vec2(li * 0.7, vNatW.x * 0.004 + vNatW.z * 0.003)));
        float aa = 1.0 - smoothstep(0.18, 0.45, fwidth(lf));
        float sk = vNat.x * smoothstep(0.66, 0.42, natUp) * bed * aa
                 * (1.0 - smoothstep(450.0, 1150.0, dist));
        vec3 tone = mix(vec3(0.75, 0.74, 0.79), vec3(1.24, 1.12, 0.95), lh) * parting;
        diffuseColor.rgb *= mix(vec3(1.0), tone, sk);
        // SNOW: the vertex weight against two octaves of world noise, and steep
        // facets shed it so the rock shows through
        float sn = vNat.y + 0.30 * (natN(vNatW.xz * 0.031) - 0.5) + 0.12 * (natN(vNatW.xz * 0.11) - 0.5);
        float sw = smoothstep(0.46, 0.54, sn) * smoothstep(0.52, 0.74, natUp);
        diffuseColor.rgb = mix(diffuseColor.rgb, uNatSnow * diffuse, sw);
        // CLOUD SHADOWS
        if (uCldK > 0.0) {
          float cs = 0.0;
          vec2 sd = uNatSun.xz / max(uNatSun.y, 0.03);
          // a cloud is a BLOB, not a disc: under a low sun its shadow stretches
          // down-sun (top and base land apart), so the footprint is an ellipse
          vec2 sh = normalize(uNatSun.xz + vec2(1e-5, 0.0));
          float el = 1.0 / clamp(1.0 + 0.32 * length(sd), 1.0, 2.4);
          ${NAT_CLD_GLSL}
          diffuseColor.rgb *= 1.0 - uCldK * cs;
        }
      }`).replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
      {
        vec3 nS = normalize(vec3(-vNat.z, 1.0, -vNat.w));
        vec3 nSV = normalize((viewMatrix * vec4(nS, 0.0)).xyz);
        if (dot(nSV, normal) < 0.0) nSV = -nSV;
        // weighted by the steeper of the facet and the smooth surface, so the gentler
        // triangle at a wall's foot blends with the wall it touches instead of
        // standing out as a lit tooth
        float upM = min(natUp, nS.y);
        normal = normalize(mix(normal, nSV, 0.74 * (1.0 - smoothstep(0.58, 0.93, upM))
                                           * step(vNat.w, 1000.0)));
      }`);
  };
}

/**
 * Pick the NAT_CLD cloud shadows nearest the patch of ground the camera is looking at
 * and write them into the land shader's uniforms. Shadows land well DOWN-SUN of their
 * clouds at this low sun (four times the cloud's height at noon), so the choice is by
 * where the shadow falls, not by where the cloud is.
 */
const _cldPick = new Int32Array(NAT_CLD), _cldPickD = new Float32Array(NAT_CLD);
function cldShade() {
  const sy = Math.max(SUN_DIR.y, 0.03), sx = SUN_DIR.x / sy, sz = SUN_DIR.z / sy;
  camera.getWorldDirection(_wl2);
  const fl = Math.sqrt(_wl2.x * _wl2.x + _wl2.z * _wl2.z) || 1;
  const ahead = 300 + Math.max(0, camera.position.y) * 0.8;
  const fx = camera.position.x + _wl2.x / fl * ahead, fz = camera.position.z + _wl2.z / fl * ahead;
  // the ground there, so the pick projects each cloud onto the right height
  const gy = late._terLive ? Math.max(0, late.groundHeightAt(fx, fz)) : 0;
  let n = 0;
  for (let i = 0; i < CLD_N; i++) {
    const h = cldY[i] - gy;
    const dx = cldX[i] - sx * h - fx, dz = cldZ[i] - sz * h - fz;
    const d = dx * dx + dz * dz;
    if (n < NAT_CLD) { _cldPick[n] = i; _cldPickD[n] = d; n++; continue; }
    let worst = 0;
    for (let j = 1; j < NAT_CLD; j++) if (_cldPickD[j] > _cldPickD[worst]) worst = j;
    if (d < _cldPickD[worst]) { _cldPick[worst] = i; _cldPickD[worst] = d; }
  }
  for (let j = 0; j < NAT_CLD; j++) {
    const i = _cldPick[j];
    NAT_CLD_U.value[j].set(cldX[i], cldZ[i], cldY[i] - cldH[i] * 0.35, cldW[i] * 0.78);
    NAT_CLD_D.value[j] = clamp01(cldA[i] * 1.25);
  }
}
if (NATURE) natMaterial(islMat);
// dev: the land shader's live inputs, for staging and probes
if (NATURE && G.dev) window.__LAND = { cld: NAT_CLD_U, cldD: NAT_CLD_D, cldK: NAT_CLD_K, snow: NAT_SNOW_U,
  shore: (n) => { islShore(islands[n]); return { b: Array.from(SH_B), r: Array.from(SH_R), t: Array.from(SH_T) }; } };
const islGeo = new THREE.BufferGeometry();
const islPosA = new Float32Array(ISL_N * ISL_VN * 3);
const islNorA = new Float32Array(ISL_N * ISL_VN * 3);
const islColA = new Float32Array(ISL_N * ISL_VN * 3);
const islNatA = NATURE ? new Float32Array(ISL_N * ISL_VN * 4) : null;   // strata, snow, slope x/z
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
  if (NATURE) islGeo.setAttribute('aNat', new THREE.BufferAttribute(islNatA, 4));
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
scene.add(isl);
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
  for (let k = 0; k < ISL_RINGS - 1; k++) {
    const r0 = base + 1 + k * ISL_SPOKES, r1 = r0 + ISL_SPOKES;
    y = islTriY(r0 + i, r1 + i, r1 + j, x, z); if (y === y) return y;
    y = islTriY(r0 + i, r1 + j, r0 + j, x, z); if (y === y) return y;
  }
  return -1;
}

// ─────────────────────── island shores (NATURE only) ───────────────────────
// The height field gives every island the same shore: smoothstep(1.0, 0.90, r) drops
// the whole tableland into the sea over the last tenth of the radius, so painting it
// by slope alone wrapped each island in one uniform cliff ring — the 'flower pot'.
// The field must not change (it is solid, and every multiplayer client shares it), so
// the SHORE is decided per spoke from what the field already says, plus a coastline
// noise seeded by the island's own record (every client draws the same coast):
//   • BEACH where that bearing's shore cliff is low and gentle: a sand apron laid past
//     the rim (ISL_APF), its berm just above the swell so palms can stand on it, and
//     the bluff behind it draped green;
//   • ROCK where the cliff is genuinely steep: cool grey, brown or dark basalt by
//     sector — never the one warm sandstone band — with bedding only on some of it;
//   • GREEN everywhere else: meadow carried down the shore cliff to a thin strand.
// The apron is a visual skin over open sea: islandHeightAt() says 0 there, and the
// berm (~11) sits about where a wave crest already reaches, so nothing you can fly
// into disagrees with what you see by more than the swell itself.
const ISL_NOSMOOTH = 1e4;                      // aNat.w sentinel: keep the flat facets
const SH_B = new Float32Array(ISL_SPOKES);     // beach weight
const SH_R = new Float32Array(ISL_SPOKES);     // rock-coast weight
const SH_E = new Float32Array(ISL_SPOKES);     // apron width, in disc radii
const SH_T = new Float32Array(ISL_SPOKES);     // rock tone selector
const SH_S = new Float32Array(ISL_SPOKES);     // bedding gate
const SH_Y = new Float32Array(ISL_SPOKES);     // berm height
const C_SH_SAND = new THREE.Color('#c2ae88');
const C_SH_WET = new THREE.Color('#857559');
// (darker and cooler than they look in a swatch: the key light is warm and strong,
//  and at #686a6c a sunlit cliff photographed as the same tan as the sand below it)
const C_SH_GRANITE = new THREE.Color('#4c545d');
const C_SH_BROWN = new THREE.Color('#544a42');
const C_SH_BASALT = new THREE.Color('#33353a');
const C_SH_PALE = new THREE.Color('#767880');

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
    SH_E[i] = bw * (20 + 0.07 * o.R) / o.R;
    SH_T[i] = natNoise(ox + ca * 2.9 - 4, oz + sa * 2.9 + 7, 71);
    SH_S[i] = smoothstep(0.55, 0.78, natNoise(ox + ca * 1.3 + 3, oz + sa * 1.3 - 5, 73));
    SH_Y[i] = 10.4 + 0.9 * natNoise(ox + ca * 6, oz + sa * 6, 79);
  }
}

/** Regenerate one island's vertex block in world space. Only runs on recycle. */
function islBuild(n) {
  const o = islands[n];
  const base = n * ISL_VN, c = Math.cos(o.rot), s = Math.sin(o.rot);
  const ND = ISL_DL.length;
  if (NATURE) islShore(o);
  for (let vi = 0; vi < ISL_VN; vi++) {
    let a = 0, pn = 0, rw = 0, skirt = false, apron = -1, i = 0, k = -1;
    if (vi > 0) {
      k = ((vi - 1) / ISL_SPOKES) | 0; i = (vi - 1) % ISL_SPOKES;
      a = (i / ISL_SPOKES) * Math.PI * 2;
      const w = islWob(o, a);
      skirt = k === ISL_RINGS - 1;
      if (NATURE && !skirt && k >= ND) apron = ISL_APF[k - ND];
      pn = skirt || apron >= 0 ? 1 + (NATURE ? SH_E[i] * (skirt ? 1 : apron) : 0) : ISL_DL[k];
      rw = skirt ? (NATURE ? pn * w : w) + ISL_SKIRT : pn * w;
    }
    const nx = Math.cos(a) * pn, nz = -Math.sin(a) * pn;
    const hr = skirt || apron >= 0 ? 0 : islProfile(o, nx, nz);
    let y = skirt ? ISL_RIM - ISL_DROP : ISL_RIM + hr * o.H;
    if (NATURE && !skirt) {
      // the beach: the rim vertex rises to the berm, the apron falls to the swash
      const bw = SH_B[i], by = SH_Y[i];
      if (apron >= 0) {
        const bp = apron < 0.5 ? by - 0.3 : apron < 0.9 ? 6.8 : 3.0;
        y = lerp(ISL_RIM - 1.2 * apron, bp, bw);
      } else if (k === ND - 1) y = lerp(ISL_RIM, by, bw);
    }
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
    if (NATURE) { islPaintN(o, k3, i, skirt ? 2 : apron >= 0 ? 1 : 0, apron, pn, hr, y, gx, gz, c, s); continue; }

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
  if (NATURE) {
    // upload only this island's block: the other eleven did not change
    const v0 = n * ISL_VN;
    A.position.addUpdateRange(v0 * 3, ISL_VN * 3);
    A.normal.addUpdateRange(v0 * 3, ISL_VN * 3);
    A.color.addUpdateRange(v0 * 3, ISL_VN * 3);
    A.aNat.addUpdateRange(v0 * 4, ISL_VN * 4);
    A.aNat.needsUpdate = true;
  }
  A.position.needsUpdate = true;
  A.normal.needsUpdate = true;
  A.color.needsUpdate = true;
}

/**
 * NATURE island colour: the shared painter, fed the TRUE elevation (the forest rule
 * and the snow line are absolute, so an island and the mainland agree on them) and a
 * world-space gradient. The analytic gx/gz are in the island's local frame; rotate
 * them like the normal so the sun-side and snow-shadow tests face the right way.
 * Bare summit rock rides on the relative height, so a tall island still gets its top.
 * `kind` 0 = land ring, 1 = beach apron (f = its fraction), 2 = the underwater skirt;
 * the coast treatment comes from islShore()'s classification of spoke i.
 */
function islPaintN(o, k3, i, kind, f, pn, hr, y, gx, gz, c, s) {
  const k4 = (k3 / 3) * 4;
  islNatA[k4] = 0; islNatA[k4 + 1] = 0; islNatA[k4 + 2] = 0; islNatA[k4 + 3] = ISL_NOSMOOTH;
  if (kind === 2) {
    islColA[k3] = C_ISL_ROCK.r * 0.18; islColA[k3 + 1] = C_ISL_ROCK.g * 0.24;
    islColA[k3 + 2] = C_ISL_ROCK.b * 0.30;
    return;
  }
  const x = islPosA[k3], z = islPosA[k3 + 2];
  const bw = SH_B[i], rkw = SH_R[i];
  const t = o.tint;
  if (kind === 1) {
    // sand: dry on the berm, wet and darker toward the swash, a little mottle; where
    // this spoke has no beach the (collapsed) apron is the dark wet foot of the cliff
    const wt = smoothstep(0.42, 0.95, f + (natRot(x, z, 22, 0.6, 0.8, 83) - 0.5) * 0.3);
    const m = (0.93 + 0.12 * natRot(x, z, 35, 0.94, -0.34, 89)) * t;
    const wr = C_ISL_ROCK.r * 0.30, wg = C_ISL_ROCK.g * 0.34, wb = C_ISL_ROCK.b * 0.38;
    islColA[k3] = lerp(wr, lerp(C_SH_SAND.r, C_SH_WET.r, wt) * m, bw);
    islColA[k3 + 1] = lerp(wg, lerp(C_SH_SAND.g, C_SH_WET.g, wt) * m, bw);
    islColA[k3 + 2] = lerp(wb, lerp(C_SH_SAND.b, C_SH_WET.b, wt) * m, bw);
    return;
  }
  const wx = gx * c + gz * s, wz = -gx * s + gz * c;
  // (the slope IS islSlopeAt() at this vertex — islGrad on the same disc point)
  const sl = Math.sqrt(gx * gx + gz * gz);
  // the shore cliff band: off rock coasts the meadow drapes it, so the painter sees a
  // gentler face for ROCK (the forest rule still gets the true slope, sl)
  const band = smoothstep(0.84, 0.93, pn);
  const veg = band * (1 - rkw);
  natGround(x, z, y, y - ISL_RIM + 0.5, sl * (1 - 0.62 * veg),
    wx, wz, 0, smoothstep(0.80, 1.0, hr) * 0.85, sl);
  let cr = NAT_G[0], cg = NAT_G[1], cb = NAT_G[2];
  // green coasts: the meadow comes down the bluff green, not as dry-grass patches
  const gv = veg * 0.45;
  cr = lerp(cr, C_NAT_LUSH.r, gv); cg = lerp(cg, C_NAT_LUSH.g, gv); cb = lerp(cb, C_NAT_LUSH.b, gv);
  // rock coasts: the sector's own stone, weathered in patches, dark and wet at the foot
  const rf = rkw * band;
  if (rf > 0) {
    const tt = SH_T[i];
    let rr, rg, rb;
    if (tt < 0.5) {
      const u = smoothstep(0.2, 0.5, tt);
      rr = lerp(C_SH_GRANITE.r, C_SH_BROWN.r, u); rg = lerp(C_SH_GRANITE.g, C_SH_BROWN.g, u); rb = lerp(C_SH_GRANITE.b, C_SH_BROWN.b, u);
    } else {
      const u = smoothstep(0.5, 0.8, tt);
      rr = lerp(C_SH_BROWN.r, C_SH_BASALT.r, u); rg = lerp(C_SH_BROWN.g, C_SH_BASALT.g, u); rb = lerp(C_SH_BROWN.b, C_SH_BASALT.b, u);
    }
    const wv = smoothstep(0.55, 0.80, natRot(x, z, 48, 0.42, 0.91, 97)) * 0.55;
    rr = lerp(rr, C_SH_PALE.r, wv); rg = lerp(rg, C_SH_PALE.g, wv); rb = lerp(rb, C_SH_PALE.b, wv);
    const m = 0.86 + 0.26 * natRot(x, z, 26, 0.80, -0.60, 101);
    const foot = 1 - 0.55 * (1 - smoothstep(0.5, 9, y - ISL_RIM));
    cr = lerp(cr, rr * m * foot, rf); cg = lerp(cg, rg * m * foot, rf); cb = lerp(cb, rb * m * foot, rf);
  }
  // beaches: the rim vertex IS the berm, and the sand climbs a little way up the bluff
  const sw = bw * smoothstep(0.95, 1.0, pn);
  if (sw > 0) {
    cr = lerp(cr, C_SH_SAND.r, sw); cg = lerp(cg, C_SH_SAND.g, sw); cb = lerp(cb, C_SH_SAND.b, sw);
  }
  islColA[k3] = cr * t; islColA[k3 + 1] = cg * t; islColA[k3 + 2] = cb * t;
  // bedding: only on some rock coasts, a trace inland; snow as painted. The slope pair
  // carries ISL_NOSMOOTH: the radial island mesh has no alternating diagonals to hide,
  // and its facets are what make a sea cliff read as rock
  islNatA[k4] = NAT_G[3] * (band * rkw * (0.10 + 0.55 * SH_S[i]) + (1 - band) * 0.40);
  islNatA[k4 + 1] = NAT_G[4];
  islNatA[k4 + 2] = 0; islNatA[k4 + 3] = ISL_NOSMOOTH;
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
  islCull();
  cldDraw(dt);
  if (NATURE) cldShade();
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
  if (NATURE) cldShade();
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
  NAT_G,
  TOD_KEYS,
  TOD_PERIOD,
  applyTod,
  cldDist,
  cldDraw,
  cldRecycle,
  cldW,
  cldX,
  cldY,
  cldZ,
  clouds,
  hemiLight,
  isl,
  islBuild,
  islCull,
  islMat,
  islRecycle,
  islRenderedY,
  islSlopeAt,
  islandHeightAt,
  islands,
  natGround,
  todReset,
};
