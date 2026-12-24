// VAPOR STRIKE — src/world/rivers.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { smoothstep } from '../core/math.js';
import { camera, renderer, scene } from '../render/renderer.js';
import { SUN_DIR, skyMat, sunLight } from '../render/sky.js';
import { NATURE, natNoise, natQuiet, natRng } from './nature.js';
import { C_SEA_CAP, C_SEA_DEEP, C_SEA_LIT, seaShore } from './ocean.js';
import { ISL_N, islMat, islandHeightAt, islands } from './world.js';
import { TER_C, TER_CC, TER_CFLOOR, TER_CW1, TER_HOLE0, TER_HOLE1, TER_K, TER_NI, TER_NO, TER_R, _terOX, _terOZ, terGorge, terGorgeNoise, terPosA, terSplitBC, terrainElev } from './terrain.js';

// ══════════════════════════════════════════════════════════════
// SECTION: RIVERS — water on the canyon floors  (order 35, NATURE only)
//
// The canyon floor is not flat: terrainElev pulls it to TER_CFLOOR and then lays
// damped facet noise over it, so the bed undulates a few units either side of 18.
// A water sheet a little above that level is therefore a braided river for free —
// channels where the bed dips under it, bars where it pokes through — and like the
// canyon itself it needs no path data. The water line is a pure function of the
// world point too (high on the gorge's centre line, sinking toward its walls and as
// the walls fall away; see THE CHANNEL and BANKS), sampled per lattice vertex.
//
// What makes it read as water rather than paint:
//  • the sheet IS the terrain clipmap's topology: the same two rings, the same vertex
//    numbering, and every wet quad split along the diagonal terrain.js terSplitBC()
//    chose for that quad in this build. Its bed is read straight from the drawn
//    vertex buffer (terPosA: stitch and rim fade included), so inside every triangle
//    both the bed and the water are the same planes the player sees and their
//    difference is linear. Depth is therefore a per-vertex attribute that
//    interpolates EXACTLY, and the waterline fades against the real bed.
//  • its OUTLINE is drawn per fragment, not per cell. The signed distance to the
//    gorge's centre line is linear across a cell, so it interpolates exactly too, and
//    the river's edge (the core on a plain, the ribbon far away) is a smooth curve
//    wherever the lattice happens to put its vertices — not the staircase that a
//    per-vertex mask traces along the cells. The sheet runs on a cell or two past
//    that edge, just over the bed, so the geometry never cuts it first.
//  • it is WATER, composed the way water is: a dark body (green-brown over the
//    shallows and bars, deep and dark in the channel) through which the bed shows by
//    depth; the sky — the dome's own gradient — mirrored by a Schlick Fresnel term,
//    so only a grazing reach turns to sky; the gorge walls mirrored where the
//    reflected ray hits them before the sky (the canyon is dark water, not a strip of
//    sky); and the sun's own glints. All keyed off the sea's graded colours, the
//    dome's uniforms, SUN_DIR and the scene's lights, so the day→dusk grade lands on
//    the river exactly as on the sea.
//  • it FLOWS: a two-phase flow map advects the ripple texture down the gorge. The
//    downstream direction is the canyon noise's own iso-line tangent (rot90 of its
//    gradient), which is continuous along the whole network — no seams — and its
//    speed rises where the gorge narrows, because a steep gradient IS a narrow gorge.
//
// THE CORE keeps it ONE river. The water line above is a local rule, and a local
// rule left the gorge network as broken strips: dry wherever a bump of the bed poked
// through, gone on every plain and on the whole coastal reach. So a narrow core along
// the centre line is always wet — the water line there never drops below the bed —
// which makes the river continuous along the whole iso-line, across the plains as a
// narrower stream, and down the falling floor to the coast, where it meets the swell.
// Where the core has to climb over the bed it runs fast and breaks white (RAPIDS).
// Far away (the coarse ring) the river is a soft ribbon draped on the bed instead,
// faded out with distance, so it never reads as hard-edged blue polygons.
//
// UPLOADS. The sheet moves with the terrain's snap, so every lattice vertex holds a
// new world point after each one. But only the wet cells are drawn — a few hundred of
// the 13 600 — so the GPU copy is COMPACTED: just the vertices those cells use, packed
// from 0, uploaded as that one range (~55 KB, not the ~530 KB of the whole lattice);
// it alternates between two sheets so a rewrite never touches buffers the GPU may still
// be reading, and it is rebuilt the frame after a snap, not in the snap frame itself.
// The lattice (rvMesh: water line + mask per terrain vertex) stays on the CPU, where
// trees.js reads it to keep the river clear; it is never drawn.
//
// Visual only: nothing here is solid, nothing feeds groundHeightAt, and with
// ?nature=0 not a single object is created. Never Math.random() (see nature.js).
// The same goes for the SHORE section at the end, which fills ocean.js's land mask.
// ══════════════════════════════════════════════════════════════
// THE CHANNEL. A single flat sheet over the whole floor flooded it wall to wall and
// read as a lake. Instead the water line is high along the gorge's centre line and
// drops away from it, so the river is a meandering channel a few cells wide whose
// edges braid into bars, with only the deepest hollows of the outer floor holding
// pools. Distance to the centre line is |n - 0.5| / |grad n| in world units — exact
// enough on a field this smooth — and the channel's half-width wanders with noise.
const RV_LEVEL = TER_CFLOOR + 1.2;   // water line on the channel (bed noise straddles 18)
const RV_LOW = TER_CFLOOR - 7.5;     // …and out on the floor, where only the deepest hollows hold water
const RV_W0 = 26, RV_W1 = 30;        // channel half-width: base + noise swing
const RV_HW_MIN = 1.1;               // …but never under this many cells of its ring
const RV_TAPER = 2.5;                // how far the line sinks as a canyon opens out
// lattice cache: a ring buffer per clipmap ring. A power of two (slots are masked) and
// wider than the ring plus its smoothing pad (97 + 2·4 fine, 65 + 2·2 coarse)
const RV_CN = 128, RV_CM = RV_CN - 1;
const RV_PAD_W = 68;                 // bed/bank smoothing radius in world units
const RV_K = TER_K;                  // fine cells per coarse cell
const RV_HOLE0 = TER_HOLE0, RV_HOLE1 = TER_HOLE1;   // the coarse ring's hole, in coarse cells
const RV_RIM0 = 0.70, RV_RIM1 = 0.79; // coarse river fades out before terBuild's rim sink (TER_FADE0 0.80)
// gorge membership that still counts as floor: the walls start lifting off at ~0.9
const RV_G0 = 0.55, RV_G1 = 0.88;
// BANKS: the gorge only carves where the land was higher than the floor, so across a
// plain the same noise band is just a strip of lowland, and on the coast it runs out
// to sea level. A fixed water line would float over both. So the line is also held a
// few units under the (smoothed) banks: in a real canyon that changes nothing, across
// a plain the river shrinks to the hollows of its bed — pools and runs — and as the
// land falls to the coast it sinks with it. Only THE CORE (below) is kept wet through
// all of that, down to the sea swell (crests reach +8.6), which laps over the mouth.
const RV_BANK_R0 = 30, RV_BANK_R1 = 140, RV_BANK_MAX = 900;
const RV_BANK_DROP = 0.5;            // water line at least this far under the banks
const RV_TREND_K = 2.6;              // …and no higher than this over the smoothed bed
const RV_LOW0 = 0.0, RV_LOW1 = 2.0;  // nothing is drawn under sea level: the sea is there
// THE CORE: half-width (world units) — wide in a deep canyon, a stream on a plain, and
// never under RV_CORE_MIN (1.4 fine cells: narrower aliases into single-vertex shards)
const RV_CORE_MIN = 1.4 * TER_C, RV_CORE_K0 = 0.32, RV_CORE_K1 = 0.23;
const RV_CORE_D = 1.4;               // core water at least this deep over its own vertex
const RV_CORE_M = 1.6;               // …and over the smoothed bed
// where the core's edge is the river's edge (no water off it), the sheet carries on
// this far past it before dropping under the bed, so the fragment outline, not the
// lattice, is what the eye sees (any point inside the edge lies in a triangle whose
// corners are all within a cell diagonal, 1.41 cells, of it)
const RV_CORE_RUN0 = 1.5 * TER_C, RV_CORE_RUN1 = 2.5 * TER_C;
const RV_CORE_EDGE = 2.5;            // the core's outline: soft over this many units either side
const RV_MOUTH = 0.5;                // water line at a sea vertex: under the swell, not over it
// the coarse ring (816+ units out): a ribbon draped this far over the drawn bed, its
// edge softened over this many units either side, faded out with distance from the jet
const RV_DRAPE = 1.0;
const RV_FAR_EDGE = 4;
const RV_FAR_DEPTH = 3.0;            // the depth the ribbon is coloured as: open water
const RV_FAR0 = 1050, RV_FAR1 = 1400;
const RV_FLOW = 7.0;                 // downstream speed, world units / s
const RV_GREF = 3.3e-4;              // the median canyon-noise gradient on a floor (per unit)
const RV_RAPID_S = 0.15;             // water-line fall (rise/run) that is a full rapid
const RV_RAPID_K = 2.2;              // …and how much faster than the river it runs
const RV_CALM = 7.0;                 // bed height under which the mouth runs calm (no rapids)
const RV_FAR_S = 1e5;                // "no centre line near": the signed distance off the floor
const RV_BUDGET = 1000;                // lattice samples per frame while refilling: a diagonal
                                     // one-cell snap (4 fine rows + 1 coarse, both axes) is ~960,
                                     // so an ordinary snap always lands the same frame

// the canyon field itself, from terrain.js (the one definition): its gradient is the
// downstream direction, its distance from 0.5 the distance to the centre line, and
// TER_CW1 where the walls end — so the banks and the water line follow the gorge
// terrain.js actually carves, whatever its constants are set to
const rvCanyonN = terGorgeNoise;

// rvMesh: the sheet's LATTICE RECORD — per terrain vertex, the water line (position.y)
// and depth / mask (rvData.x / .y), around the terrain's snap origin (rvMesh.position).
// trees.js reads it to keep plants out of the drawn water. It is not in the scene:
// The compacted copies of its wet cells (two sheets, drawn in turn) are what the GPU
// draws; rvDraw is the one on screen.
let rvMesh = null, rvDraw = null, rvMat = null;
// the SHORE section's per-frame step (end of file); the rivers system runs it, so the
// nature layer keeps its one slot (35) in main.js's order table
let shoreStep = null;

if (NATURE) {
  // THREE stamps every texture, geometry, material and mesh it creates with a uuid
  // drawn from Math.random() — four draws apiece. Building them at boot would shift the
  // game's random stream (enemy spawns, island shapes) as surely as calling it here, so
  // the whole block runs inside nature.js natQuiet(); nothing THREE is made after it.
  natQuiet(() => {
    // ── ripple sheet: R/G = surface slope, B = a height field the foam breaks up on.
    //    Integer frequencies so it tiles; a falling 1/f^1.5 slope spectrum for the same
    //    reason as the sea's (a flat one aliases into speckle at grazing angles). ──
    const rvRipple = (() => {
      const S = 128, TAU = Math.PI * 2, rnd = natRng(0x51ea7);
      const H = new Float32Array(S * S);
      for (let w = 0; w < 28; w++) {
        const r = 2 * Math.pow(2, ((w / 28) * 3 | 0) + rnd());           // 2 .. 16
        const a = rnd() * TAU;
        const wx = Math.round(Math.cos(a) * r), wy = Math.round(Math.sin(a) * r);
        if (!wx && !wy) continue;
        const amp = 1 / Math.pow(Math.sqrt(wx * wx + wy * wy), 1.5), ph = rnd() * TAU;
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++)
          H[y * S + x] += amp * Math.sin(TAU * (wx * x + wy * y) / S + ph);
      }
      let lo = 1e9, hi = -1e9, acc = 0;
      for (let k = 0; k < S * S; k++) { if (H[k] < lo) lo = H[k]; if (H[k] > hi) hi = H[k]; }
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const e = H[y * S + ((x + 1) % S)] - H[y * S + ((x + S - 1) % S)];
        acc += e * e;
      }
      const gain = 0.5 / (Math.sqrt(acc / (S * S)) || 1);
      const cv = document.createElement('canvas'); cv.width = cv.height = S;
      const g = cv.getContext('2d'), img = g.createImageData(S, S), d = img.data;
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const k = y * S + x;
        const sx = (H[y * S + ((x + 1) % S)] - H[y * S + ((x + S - 1) % S)]) * gain;
        const sz = (H[((y + 1) % S) * S + x] - H[((y + S - 1) % S) * S + x]) * gain;
        d[k * 4]     = Math.max(0, Math.min(255, (sx * 0.5 + 0.5) * 255));
        d[k * 4 + 1] = Math.max(0, Math.min(255, (sz * 0.5 + 0.5) * 255));
        d[k * 4 + 2] = (H[k] - lo) / (hi - lo || 1) * 255;
        d[k * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      const t = new THREE.CanvasTexture(cv);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.NoColorSpace;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      return t;
    })();

    // ── the lattice: TWO rings exactly like the terrain clipmap (the fine TER_C grid
    //    under the jet, the coarse TER_CC ring out to TER_R with a hole where the fine
    //    one is). Vertex q here is vertex q of terPosA — rvWrite relies on it. ──
    const rvRing = (step, n, pad, v0) => ({
      step, n, n1: n + 1, h: n >> 1, pad, v0,
      cIX: new Int32Array(RV_CN * RV_CN).fill(0x7fffffff), cIZ: new Int32Array(RV_CN * RV_CN),
      cE: new Float32Array(RV_CN * RV_CN), cG: new Float32Array(RV_CN * RV_CN),
      cB: new Float32Array(RV_CN * RV_CN), cL: new Float32Array(RV_CN * RV_CN),
      cFx: new Float32Array(RV_CN * RV_CN), cFz: new Float32Array(RV_CN * RV_CN),
      // distance to the centre line, core half-width, the width the river shows from afar
      cD: new Float32Array(RV_CN * RV_CN), cH: new Float32Array(RV_CN * RV_CN),
      cV: new Float32Array(RV_CN * RV_CN),
      // the SIGNED distance to the centre line (+ toward the canyon noise's gradient)
      // and the gorge's half-width at its wall tops, both in world units
      cS: new Float32Array(RV_CN * RV_CN), cW: new Float32Array(RV_CN * RV_CN),
    });
    const RF = rvRing(TER_C, TER_NI, Math.max(1, Math.round(RV_PAD_W / TER_C)), 0);
    const RC = rvRing(TER_CC, TER_NO, Math.max(1, Math.round(RV_PAD_W * 2 / TER_CC)), RF.n1 * RF.n1);
    const RV_RINGS = [RF, RC];
    const RV_V = RC.v0 + RC.n1 * RC.n1;
    // the record (see rvMesh): water line in position.y, depth and mask in rvData.xy
    const rvPos = new Float32Array(RV_V * 3), rvDat = new Float32Array(RV_V * 4);
    const rvLX = new Float32Array(RV_V), rvLZ = new Float32Array(RV_V);   // local x/z per vertex
    // per lattice vertex: bed (the drawn one), water line, the record's mask, and what
    // the shader needs to draw the outline itself — the mask in the core and off it,
    // the signed centre-line distance, the core's inner/outer edge, the gorge
    // half-width and the walls' height over the water
    const wE = new Float32Array(RV_V), wL = new Float32Array(RV_V), wM = new Float32Array(RV_V);
    const wB = new Float32Array(RV_V), wO = new Float32Array(RV_V), wS = new Float32Array(RV_V);
    const wE0 = new Float32Array(RV_V), wE1 = new Float32Array(RV_V);
    const wW = new Float32Array(RV_V), wH = new Float32Array(RV_V);
    const wT = new Float32Array(RV_V);   // the smoothed bed (fine ring), NaN where not computed
    for (const R of RV_RINGS) for (let j = 0; j < R.n1; j++) for (let i = 0; i < R.n1; i++) {
      const q = R.v0 + j * R.n1 + i;
      rvLX[q] = (i - R.h) * R.step; rvLZ[q] = (j - R.h) * R.step;
      rvPos[q * 3] = rvLX[q]; rvPos[q * 3 + 1] = RV_LEVEL; rvPos[q * 3 + 2] = rvLZ[q];
    }
    const rvGeo = new THREE.BufferGeometry();
    rvGeo.setAttribute('position', new THREE.BufferAttribute(rvPos, 3));
    rvGeo.setAttribute('rvData', new THREE.BufferAttribute(rvDat, 4));

    // ── the drawn sheet: the vertices the wet cells use, packed from 0 (dMap: lattice
    //    vertex → packed one, valid while dStamp matches), and the cells' index. TWO of
    //    them, written in turn: a rewrite never touches the buffers the GPU may still be
    //    drawing from (the frame in flight), which on Metal stalls the upload for
    //    milliseconds however few bytes it sends; the other copy was last drawn a whole
    //    snap ago. ──
    const dMap = new Int32Array(RV_V), dStamp = new Int32Array(RV_V);
    let dGen = 0;
    //    Everything that changes is INTERLEAVED in one buffer (one upload call, not four),
    //    RV_STRIDE floats per vertex: position xyz, then rvData, rvFlow, rvEdge. ──
    const RV_STRIDE = 13;
    const rvSheet = () => {
      const vb = new Float32Array(RV_V * RV_STRIDE), nor = new Float32Array(RV_V * 3);
      for (let q = 0; q < RV_V; q++) nor[q * 3 + 1] = 1;
      const ib = new THREE.InterleavedBuffer(vb, RV_STRIDE);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0));
      geo.setAttribute('rvData', new THREE.InterleavedBufferAttribute(ib, 4, 3));   // depth, core mask, off-core mask, wall height
      geo.setAttribute('rvFlow', new THREE.InterleavedBufferAttribute(ib, 2, 7));   // downstream velocity, world units / s
      geo.setAttribute('rvEdge', new THREE.InterleavedBufferAttribute(ib, 4, 9));   // signed distance, core edge in/out, gorge half-width
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));                // straight up, never rewritten
      geo.setIndex(new THREE.BufferAttribute(new Uint16Array((RF.n * RF.n + RC.n * RC.n) * 6), 1));
      geo.setDrawRange(0, 0);
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), TER_R * 1.5);
      return { geo, ib, vb, idx: geo.index.array, mesh: null };
    };
    const SHEETS = [rvSheet(), rvSheet()];
    let dCur = 0;                        // the sheet on screen
    let dVB = null;                      // the vertex buffer rvEmit writes (the sheet being rebuilt)

    // ── material: the sea's lighting (MeshStandardMaterial, the scene's lights, fog),
    //    used for the light falling ON the water — albedo 1, so the lighting result is
    //    the irradiance — and the water composed from it at the end. The key colours
    //    are the SAME THREE.Color objects applyTod grades (sea keys, island tint, the
    //    dome's uniforms, SUN_DIR), so the grade needs no hook of its own. ──
    const C_RV_BED = new THREE.Color('#6f8a5c');        // olive gravel seen through the shallows
    const SU = skyMat.uniforms;
    const rvU = {
      rvTime: { value: 0 }, rvRip: { value: rvRipple },
      rvDeep: { value: C_SEA_DEEP }, rvLit: { value: C_SEA_LIT }, rvCap: { value: C_SEA_CAP },
      rvBed: { value: C_RV_BED }, rvLand: { value: islMat.color },
      rvZen: SU.uZenith, rvMid: SU.uMid, rvHor: SU.uHorizon, rvSun: SU.uSun, rvHaze: SU.uSunHaze,
      rvSunDir: { value: SUN_DIR },
      rvSunC: { value: new THREE.Color() },   // the key light's colour × intensity (set per frame)
    };
    rvMat = new THREE.MeshStandardMaterial({
      roughness: 1, metalness: 0, fog: true,
      transparent: true, depthWrite: false,
    });
    rvMat.customProgramCacheKey = () => 'vs-rivers-2';
    rvMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, rvU);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
attribute vec4 rvData;
attribute vec2 rvFlow;
attribute vec4 rvEdge;
varying vec4 vRv;
varying vec2 vRvF;
varying vec4 vRvE;
varying vec3 vRvP;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
vRv = rvData; vRvF = rvFlow; vRvE = rvEdge;
vRvP = ( modelMatrix * vec4( position, 1.0 ) ).xyz;`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
uniform float rvTime;
uniform sampler2D rvRip;
uniform vec3 rvDeep, rvLit, rvCap, rvBed, rvLand;
uniform vec3 rvZen, rvMid, rvHor, rvSun, rvHaze, rvSunDir, rvSunC;
varying vec4 vRv;
varying vec2 vRvF;
varying vec4 vRvE;
varying vec3 vRvP;
// a linear colour as it lands on screen (this material's own tone map and encoding),
// for the terms composed after them
vec3 rvOut( vec3 c ) {
#ifdef TONE_MAPPING
  c = toneMapping( c );
#endif
  return linearToOutputTexel( vec4( c, 1.0 ) ).rgb;
}
// the sky dome (sky.js) in direction d. The dome writes its colour raw, so this is
// already what lands on screen, and it is the dome's own uniforms: it grades with it.
vec3 rvSky( vec3 d ) {
  float y = max( d.y, 0.0 );
  vec3 col = mix( rvMid, rvZen, pow( y, 0.60 ) );
  float haze = exp( -y * 6.5 );
  col = mix( col, rvHor, haze * 0.62 );
  float sd = max( dot( d, rvSunDir ), 0.0 );
  return mix( col, rvHaze, pow( sd, 3.6 ) * 0.58 * ( 0.40 + 0.60 * haze ) );
}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
  // two-phase flow map: each phase drags the ripples downstream for one period and is
  // faded out as it resets, the other covering it half a period apart
  float rvPh0 = fract( rvTime * 0.25 ), rvPh1 = fract( rvTime * 0.25 + 0.5 );
  float rvW0 = 1.0 - abs( 1.0 - 2.0 * rvPh0 );
  vec2 rvFl = vRvF * 4.0;
  vec2 rvB = vRvP.xz / 26.0;
  vec4 rvT = mix( texture2D( rvRip, rvB - rvFl * rvPh1 / 26.0 + 0.5 ),
                  texture2D( rvRip, rvB - rvFl * rvPh0 / 26.0 ), rvW0 );
  // a finer, faster layer on top so the surface never reads as one sliding sheet
  vec2 rvB2 = vRvP.xz / 9.0;
  vec4 rvT2 = mix( texture2D( rvRip, rvB2 - rvFl * 1.6 * rvPh1 / 9.0 + 0.25 ),
                   texture2D( rvRip, rvB2 - rvFl * 1.6 * rvPh0 / 9.0 + 0.75 ), rvW0 );
  float rvDist = length( vViewPosition );
  float rvD = vRv.x;
  // THE OUTLINE: the core's edge (or the far ribbon's) from the interpolated signed
  // distance — exact across a cell, so a smooth curve — wobbled slowly so the banks are
  // not ruled lines; inside it the core's mask, outside it the off-core water's
  float rvWob = texture2D( rvRip, vRvP.xz / 150.0 + 0.13 ).b - 0.5;
  float rvEc = 0.5 * ( vRvE.y + vRvE.z ), rvEw = max( 0.5 * ( vRvE.z - vRvE.y ), fwidth( vRvE.x ) * 1.2 );
  float rvK = 1.0 - smoothstep( rvEc - rvEw, rvEc + rvEw, abs( vRvE.x ) + rvWob * rvEc * 0.35 );
  float rvM = mix( vRv.z, vRv.y, rvK );
  // the rippled normal, calmer with distance (a texel finer than a pixel is speckle)
  vec2 rvS = ( ( rvT.xy * 2.0 - 1.0 ) * 0.13 + ( rvT2.xy * 2.0 - 1.0 ) * 0.07 ) / ( 1.0 + rvDist / 600.0 );
  vec3 rvN = normalize( vec3( -rvS.x, 1.0, -rvS.y ) );
  // the glitter's own, finer chop: sun on moving water breaks into points, not blobs
  vec2 rvB3 = vRvP.xz / 3.3;
  vec4 rvT3 = mix( texture2D( rvRip, rvB3 - rvFl * 2.2 * rvPh1 / 3.3 + 0.6 ),
                   texture2D( rvRip, rvB3 - rvFl * 2.2 * rvPh0 / 3.3 + 0.1 ), rvW0 );
  vec2 rvS3 = rvS + ( rvT3.xy * 2.0 - 1.0 ) * 0.16 / ( 1.0 + rvDist / 250.0 );
  vec3 rvNg = normalize( vec3( -rvS3.x, 1.0, -rvS3.y ) );
  // foam: a faint broken line where the water thins over the bed, in patches
  float rvFoam = 1.0 - smoothstep( 0.0, 0.45, rvD + ( rvT.b + rvT2.b - 1.0 ) * 0.6 );
  rvFoam *= step( 0.0, rvD ) * smoothstep( 0.3, 0.75, texture2D( rvRip, vRvP.xz / 170.0 + 0.37 ).b ) * 0.35;
  // RAPIDS: water running much faster than the river (see RV_RAPID_K) breaks white
  float rvRap = smoothstep( 20.0, 30.0, length( vRvF ) );
  rvFoam = max( rvFoam, rvRap * smoothstep( 0.35, 0.75, rvT.b * 0.6 + rvT2.b * 0.6 ) );
  diffuseColor.rgb = vec3( 1.0 );   // unit albedo: what the lights compute is the light on the water`)
        .replace('#include <normal_fragment_maps>', `
  normal = normalize( ( viewMatrix * vec4( rvN, 0.0 ) ).xyz );`)
        .replace('#include <fog_fragment>', `{
  vec3 rvIrr = totalDiffuse;            // albedo 1: the light falling on the water
  vec3 rvV = normalize( cameraPosition - vRvP );
  // Schlick, water's F0: looking down you see into it, only a grazing reach is a mirror
  float rvF = 0.02 + 0.98 * pow( 1.0 - clamp( dot( rvN, rvV ), 0.0, 1.0 ), 5.0 );
  vec3 rvR = reflect( -rvV, rvN );
  rvR.y = abs( rvR.y );
  vec3 rvRef = rvSky( rvR );
  // THE WALLS: a reflected ray that climbs slower than the gorge walls rise across its
  // path sees rock, not sky (the walls run along the flow; their tops stand vRv.w over
  // the water, vRvE.w either side of the centre line). Their silhouette, broken up by
  // the ripples, is what a canyon river mirrors.
  float rvOc = 0.0;
  float rvFl2 = length( vRvF );
  if ( vRv.w > 0.05 && rvFl2 > 1e-3 ) {
    vec2 rvAx = vec2( vRvF.y, -vRvF.x ) / rvFl2;
    float rvRp = dot( rvR.xz, rvAx );
    float rvDw = max( vRvE.w - vRvE.x * sign( rvRp ), 4.0 );
    rvOc = smoothstep( -0.025, 0.025, ( vRv.w * abs( rvRp ) - rvR.y * rvDw ) / ( vRv.w + rvDw ) )
         * smoothstep( 0.5, 4.0, vRv.w );
    // the wall it meets faces back across the gorge, tilted up a little: lit by part of
    // the sky the water sees and by the sun as it falls on THAT face (warm at dusk on
    // the sunward wall, in shade on the other)
    vec3 rvWn = normalize( vec3( -sign( rvRp ) * rvAx.x, 0.55, -sign( rvRp ) * rvAx.y ) );
    vec3 rvWl = rvIrr * 0.5 + rvSunC * max( dot( rvWn, rvSunDir ), 0.0 ) * RECIPROCAL_PI;
    rvRef = mix( rvRef, rvOut( rvLand * vec3( 0.20, 0.155, 0.10 ) * rvWl ), rvOc );
  }
  // the sun's glints: its reflection, broken into sparkles by the ripples (not where
  // the walls stand between it and the water)
  float rvSd = max( dot( reflect( -rvV, rvNg ), rvSunDir ), 0.0 );
  float rvSb = max( dot( rvR, rvSunDir ), 0.0 );
  rvRef += rvSun * ( pow( rvSd, 2500.0 ) * 16.0 + pow( rvSb, 48.0 ) * 0.28 ) * ( 1.0 - rvOc );
  // the BODY: green-brown over shallows and bars, dark in the channel, lit like the sea
  float rvDeepK = smoothstep( 0.2, 3.0, rvD );
  vec3 rvAlb = mix( rvBed * rvLand * 0.5, rvDeep * vec3( 2.6, 4.2, 1.9 ) + rvLit * 0.10, rvDeepK );
  vec3 rvBody = rvOut( rvAlb * rvIrr );
  // the bed seen through it, by depth: what the blend lets through is that light, what
  // it adds is the body's colour and the reflection
  float rvTr = 0.78 * exp( -1.2 * max( rvD, 0.0 ) );
  float rvA = 1.0 - ( 1.0 - rvF ) * rvTr;
  vec3 rvP = rvF * rvRef + ( 1.0 - rvF ) * ( 1.0 - rvTr ) * rvBody;
  rvP = mix( rvP, rvOut( rvCap * rvIrr * 0.9 ), rvFoam * 0.65 );
  rvA = mix( rvA, 1.0, rvFoam * 0.7 );
  // the waterline melts against the bed instead of cutting a facet edge into it (wider
  // from afar, where a unit of depth is a fraction of a pixel)
  float rvEdgeK = smoothstep( 0.0, mix( 0.3, 0.9, smoothstep( 200.0, 620.0, rvDist ) ), rvD );
  gl_FragColor = vec4( rvP / max( rvA, 1e-3 ), rvA * rvM * rvEdgeK );
}
#include <fog_fragment>`);
    };

    rvMesh = new THREE.Mesh(rvGeo, rvMat);     // the record: never added to the scene
    rvMesh.visible = false;
    for (const S of SHEETS) {
      S.mesh = new THREE.Mesh(S.geo, rvMat);
      S.mesh.frustumCulled = false;
      S.mesh.visible = false;
      // ground-level water: drawn before every other transparent thing, so a cloud or a
      // smoke puff nearer than the gorge is never painted over by it; the ground shadow
      // (-1) still lands on top
      S.mesh.renderOrder = -2;
      scene.add(S.mesh);
    }
    rvDraw = SHEETS[0].mesh;

    function rvSample(R, ix, iz, s) {
      const x = ix * R.step, z = iz * R.step;
      R.cIX[s] = ix; R.cIZ[s] = iz;
      const e = terrainElev(x, z), g = terGorge(x, z);
      R.cE[s] = e; R.cG[s] = g;
      if (g < RV_G0 * 0.8 || e < 0) {
        R.cB[s] = 0; R.cL[s] = RV_LOW; R.cFx[s] = 0; R.cFz[s] = 0;
        R.cD[s] = 1e9; R.cH[s] = 0; R.cV[s] = 0; R.cS[s] = RV_FAR_S; R.cW[s] = 0;
        return;
      }
      // gradient of the canyon noise, in world units
      const h = 2, n = rvCanyonN(x, z);
      const gx = (rvCanyonN(x + h, z) - rvCanyonN(x - h, z)) / (2 * h);
      const gz = (rvCanyonN(x, z + h) - rvCanyonN(x, z - h)) / (2 * h);
      const gl = Math.sqrt(gx * gx + gz * gz) || 1e-9;
      const sp = RV_FLOW * Math.min(1.8, Math.max(0.6, gl / RV_GREF));
      R.cFx[s] = (-gz / gl) * sp; R.cFz[s] = (gx / gl) * sp;
      // banks: the land the gorge was cut INTO, sampled just past each wall top. The
      // gradient points across the gorge and the walls end where |n - 0.5| reaches the
      // taper's outer edge, so the distance to each one is known without searching.
      const px = gx / gl, pz = gz / gl, o = n - 0.5;
      const du = Math.min(RV_BANK_MAX, (TER_CW1 - o) / gl), dd = Math.min(RV_BANK_MAX, (TER_CW1 + o) / gl);
      const up = Math.max(terrainElev(x + px * (du + RV_BANK_R0), z + pz * (du + RV_BANK_R0)),
        terrainElev(x + px * (du + RV_BANK_R1), z + pz * (du + RV_BANK_R1)));
      const dn = Math.max(terrainElev(x - px * (dd + RV_BANK_R0), z - pz * (dd + RV_BANK_R0)),
        terrainElev(x - px * (dd + RV_BANK_R1), z - pz * (dd + RV_BANK_R1)));
      const bank = up < dn ? up : dn;
      R.cB[s] = bank;
      R.cS[s] = Math.max(-RV_FAR_S, Math.min(RV_FAR_S, o / gl));
      R.cW[s] = Math.min(RV_BANK_MAX, TER_CW1 / gl);
      // the channel. It never gets narrower than one lattice cell of its ring — a channel
      // finer than the grid aliases into a zig-zag of single wet vertices, each one a
      // pale arrow-head shard — so as the walls fall away onto a plain the river does not
      // pinch, it SINKS: the water line drops into the bed and only the deepest runs of
      // the channel hold water before it is gone.
      const dc = Math.abs(o) / gl;
      const hw = Math.max(R.step * RV_HW_MIN, RV_W0 + RV_W1 * natNoise(x / 520, z / 520, 41));
      const deep = smoothstep(RV_LEVEL + 2, RV_LEVEL + 40, bank);   // 1 = a real canyon
      const top = RV_LEVEL - RV_TAPER * (1 - deep);
      R.cL[s] = top - (top - RV_LOW) * smoothstep(hw * 0.55, hw * 1.5, dc);
      // THE CORE, and the width the whole river shows (what the line above leaves wet
      // in a canyon, the core on a plain): the coarse ring's ribbon is drawn that wide
      const hc = Math.max(RV_CORE_MIN, hw * (RV_CORE_K0 + RV_CORE_K1 * deep));
      R.cD[s] = dc; R.cH[s] = hc; R.cV[s] = Math.max(hc * 0.85, hw * 0.8 * deep);
    }
    const slot = (ix, iz) => (iz & RV_CM) * RV_CN + (ix & RV_CM);

    /**
     * Sample missing lattice points of one ring around a snap origin, at most `budget`
     * of them. Returns the budget left over, or -1 if the ring is not complete yet.
     */
    function rvFill(R, ox, oz, budget) {
      const gx0 = Math.round(ox / R.step), gz0 = Math.round(oz / R.step), W = R.h + R.pad;
      for (let iz = gz0 - W; iz <= gz0 + W; iz++) for (let ix = gx0 - W; ix <= gx0 + W; ix++) {
        const s = slot(ix, iz);
        if (R.cIX[s] === ix && R.cIZ[s] === iz) continue;
        if (budget <= 0) return -1;
        budget--;
        rvSample(R, ix, iz, s);
      }
      return budget;
    }

    /** Water line, masks and outline data for every vertex of one ring, from the cache. */
    function rvLevels(R, ox, oz) {
      const gx0 = Math.round(ox / R.step), gz0 = Math.round(oz / R.step), P = R.pad;
      const coarse = R === RC;
      for (let j = 0; j < R.n1; j++) for (let i = 0; i < R.n1; i++) {
        const ix = gx0 + i - R.h, iz = gz0 + j - R.h, s = slot(ix, iz), q = R.v0 + j * R.n1 + i;
        const g = R.cG[s], e = R.cE[s];
        let lv = R.cL[s], mr = 0, mb = 0, mo = 0, e0 = 0, e1 = 0, kg = 0, bank = R.cB[s], tr0 = NaN;
        if (g > RV_G0 && e > 0) {
          let m = smoothstep(RV_G0, RV_G1, g);
          // the coarse ring's outer rows are SUNK into the haze by terBuild (the rim
          // fade starts at 0.80 of TER_R), so its bed there is no longer terrainElev:
          // the river must be gone before that starts — and it fades with distance
          // well before that, so far water melts into the haze instead of ending
          if (coarse) {
            m *= 1 - smoothstep(RV_RIM0, RV_RIM1, Math.max(Math.abs(i - R.h), Math.abs(j - R.h)) / R.h);
            m *= 1 - smoothstep(RV_FAR0, RV_FAR1, Math.hypot(i - R.h, j - R.h) * R.step);
          }
          const dc = R.cD[s], hc = R.cH[s];
          const k = 1 - smoothstep(hc * 0.55, hc * 1.15, dc);
          if (m > 0 && coarse) {
            // far: the ribbon the river's real width, its edge drawn by the shader; the
            // record keeps the coverage of that width over this vertex's cell
            const cv = R.cV[s];
            mb = m; e0 = cv - RV_FAR_EDGE; e1 = cv + RV_FAR_EDGE;
            mr = m * Math.max(0, Math.min(1, (cv - dc) / R.step + 0.5));
          } else if (m > 0) {
            // the bed trend and the banks, both smoothed over the neighbourhood: a
            // per-point value steps the water line from one vertex to the next
            let sum = 0, wt = 0, bs = 0, bw = 0;
            for (let b = -P; b <= P; b++) for (let a = -P; a <= P; a++) {
              const t = slot(ix + a, iz + b), w = R.cG[t] > RV_G1 ? 1 : 0.15;
              sum += R.cE[t] * w; wt += w;
              if (R.cB[t] > 0) { bs += R.cB[t]; bw++; }
            }
            const mean = sum / wt, tr = mean + RV_TREND_K;
            tr0 = mean;
            if (tr < lv) lv = tr;
            if (bw) bank = bs / bw;
            const bk = (bw ? bank : 0) - RV_BANK_DROP;
            if (bk < lv) lv = bk;
            // off the core, water only stands in a real canyon: on a plain or a coastal
            // flat the same rule left pale isolated puddles and a milky lagoon
            const cf = smoothstep(RV_LEVEL + 2, RV_LEVEL + 24, R.cB[s]);
            // THE CORE: never under its own bed, nor under the smoothed one — eased
            // off across the core's edge so the line falls back to the channel's
            // (blended, not offset: out by the walls the smoothed bed includes them).
            // Where nothing stands off the core, the sheet runs on past its edge (see
            // RV_CORE_RUN0) so the shader's outline is the one that shows.
            kg = Math.max(k, (1 - cf) * (1 - smoothstep(hc * 1.15 + RV_CORE_RUN0, hc * 1.15 + RV_CORE_RUN1, dc)));
            const core = Math.max(e + RV_CORE_D, mean + RV_CORE_M);
            if (kg > 0 && core > lv) lv += (core - lv) * kg;
            mb = m * smoothstep(RV_LOW0, RV_LOW1, lv);
            mo = mb * cf;
            mr = mb * (k + (1 - k) * cf);
            e0 = hc - RV_CORE_EDGE; e1 = hc + RV_CORE_EDGE;
          }
        }
        // outside the river the line stays under the bed, so a quad shared with a wet
        // vertex is cut at a waterline instead of tilting a faded sheet up into the air;
        // out at sea it sits just under the swell, so the mouth runs out level into it
        if (e <= 0) lv = RV_MOUTH;
        else if (mo <= 0 && kg <= 0 && lv > e - 0.5) lv = e - 0.5;   // (far ring: draped below)
        wL[q] = lv; wM[q] = mr; wB[q] = mb; wO[q] = mo;
        wS[q] = R.cS[s]; wE0[q] = e0; wE1[q] = e1; wW[q] = R.cW[s]; wH[q] = bank; wT[q] = tr0;
      }
    }

    const W_STITCH = [wL, wM, wB, wO, wS, wE0, wE1, wW, wH];
    function rvStitch(q, q0, q1, u) {
      for (let n = 0; n < W_STITCH.length; n++) { const A = W_STITCH[n]; A[q] = A[q0] + (A[q1] - A[q0]) * u; }
    }

    /** Lattice vertex q (ring R, column i, row j) into packed vertex v of the drawn sheet. */
    function rvEmit(R, q, i, j, s, v) {
      let fx = R.cFx[s], fz = R.cFz[s];
      const N1 = R.n1;
      // RAPIDS: where the river falls DOWNSTREAM (a run dropping off the end of a
      // canyon toward a plain or the coast) the flow speeds up, and the shader turns
      // fast water white. Only the along-flow fall counts: the channel's own
      // cross-slope at its edges is perpendicular to the flow and projects to zero.
      // The fall is read off the SMOOTHED bed where there is one (fine ring): the
      // water line itself follows the bed vertex by vertex there, and its differences
      // lit the foam in cell-shaped blocks. (Not at the mouth: where the bed is down at
      // the swell the river runs out into the sea's own surf, so the last cells do not
      // whiten into a fan.)
      if (wE[q] > RV_CALM && i > 0 && j > 0 && i < R.n && j < R.n) {
        const inv = 0.5 / R.step;
        const sm = wT[q - 1] === wT[q - 1] && wT[q + 1] === wT[q + 1]
          && wT[q - N1] === wT[q - N1] && wT[q + N1] === wT[q + N1];
        const H = R === RF && sm ? wT : wL;
        const lx = (H[q + 1] - H[q - 1]) * inv, lz = (H[q + N1] - H[q - N1]) * inv;
        const fl = Math.sqrt(fx * fx + fz * fz) || 1;
        const fall = Math.abs(lx * fx + lz * fz) / fl;
        const k = 1 + RV_RAPID_K * Math.min(1, fall / RV_RAPID_S);
        fx *= k; fz *= k;
      }
      const B = dVB, o = v * RV_STRIDE;
      B[o] = rvLX[q]; B[o + 1] = wL[q]; B[o + 2] = rvLZ[q];
      B[o + 3] = R === RC ? RV_FAR_DEPTH : wL[q] - wE[q];
      B[o + 4] = wB[q]; B[o + 5] = wO[q]; B[o + 6] = Math.max(0, wH[q] - wL[q]);
      B[o + 7] = fx; B[o + 8] = fz;
      B[o + 9] = wS[q]; B[o + 10] = wE0[q]; B[o + 11] = wE1[q]; B[o + 12] = wW[q];
    }

    /** Upload only the packed prefix — the first n items — of a buffer (attribute or interleaved). */
    function rvUpload(buf, n) {
      buf.clearUpdateRanges();
      buf.addUpdateRange(0, n * (buf.stride || buf.itemSize));
      buf.needsUpdate = true;
    }

    /** Rebuild the sheet from the cache (no field samples): the record, then the drawn cells. */
    function rvWrite(ox, oz) {
      rvLevels(RF, ox, oz);
      rvLevels(RC, ox, oz);
      // stitch, exactly as terBuild does: the fine ring's boundary vertices sit on the
      // coarse edge they share, so everything interpolated there is the lerp of the two
      // coarse-aligned corners, or the seam would open a crack.
      // (The bed needs no stitch here: it is read from the drawn mesh just below.)
      const N = RF.n, N1 = RF.n1, K = RV_K;
      for (let s = 0; s <= N; s++) {
        const s0 = Math.floor(s / K) * K, s1 = Math.min(s0 + K, N), u = (s - s0) / K;
        rvStitch(s, s0, s1, u);                                         // j = 0
        rvStitch(N * N1 + s, N * N1 + s0, N * N1 + s1, u);             // j = N
        rvStitch(s * N1, s0 * N1, s1 * N1, u);                          // i = 0
        rvStitch(s * N1 + N, s0 * N1 + N, s1 * N1 + N, u);              // i = N
      }
      // …and the bed is then the DRAWN one, vertex for vertex: the stitched seam rows,
      // and the coarse ring's sunk rim (which the cache's raw field does not know about).
      // rvWrite only ever runs for the terrain's current snap origin, so terPosA is the
      // mesh on screen this frame.
      for (let q = 0; q < RV_V; q++) wE[q] = terPosA[q * 3 + 1];
      // far ring: the ribbon is draped over the DRAWN bed
      for (let q = RC.v0; q < RV_V; q++) wL[q] = wE[q] + RV_DRAPE;
      // the record trees.js reads
      for (let q = 0; q < RV_V; q++) {
        rvPos[q * 3 + 1] = wL[q];
        rvDat[q * 4] = q >= RC.v0 ? 1.6 + 2.2 * wM[q] : wL[q] - wE[q]; rvDat[q * 4 + 1] = wM[q];
      }
      // the drawn cells: in the river, actually under water, and near enough the
      // outline (the signed distance is linear across a cell, so the nearest a cell
      // comes to the centre line is 0 where its corners straddle it, else its nearest
      // corner's) — each split along the diagonal the terrain chose for the same quad
      // (terSplitBC, the rule terrain.js triangulates with) so the bed and the sheet are
      // the same triangles, and wound exactly as terQuad winds them
      dGen++;
      const SH = SHEETS[dCur ^ 1], dIdx = SH.idx;
      dVB = SH.vb;
      let n = 0, nv = 0;
      const quad = [0, 0, 0, 0];
      for (let r = 0; r < RV_RINGS.length; r++) {
        const R = RV_RINGS[r], gx0 = Math.round(ox / R.step), gz0 = Math.round(oz / R.step);
        for (let j = 0; j < R.n; j++) for (let i = 0; i < R.n; i++) {
          if (R === RC && i >= RV_HOLE0 && i <= RV_HOLE1 && j >= RV_HOLE0 && j <= RV_HOLE1) continue;
          const a = R.v0 + j * R.n1 + i, b = a + 1, c = a + R.n1, d = c + 1;
          if (wB[a] + wB[b] + wB[c] + wB[d] <= 0) continue;
          if (wL[a] <= wE[a] && wL[b] <= wE[b] && wL[c] <= wE[c] && wL[d] <= wE[d]) continue;
          if (wO[a] + wO[b] + wO[c] + wO[d] <= 0) {
            const s0 = Math.min(wS[a], wS[b], wS[c], wS[d]), s1 = Math.max(wS[a], wS[b], wS[c], wS[d]);
            const near = s0 <= 0 && s1 >= 0 ? 0 : Math.min(Math.abs(s0), Math.abs(s1));
            const o1 = Math.max(wE1[a], wE1[b], wE1[c], wE1[d]), o0 = Math.min(wE0[a], wE0[b], wE0[c], wE0[d]);
            if (near > o1 + 0.45 * (o1 - o0) + 1) continue;
          }
          quad[0] = a; quad[1] = b; quad[2] = c; quad[3] = d;
          for (let t = 0; t < 4; t++) {
            const q = quad[t];
            if (dStamp[q] === dGen) continue;
            dStamp[q] = dGen; dMap[q] = nv;
            const li = (q - R.v0) % R.n1, lj = ((q - R.v0) / R.n1) | 0;
            rvEmit(R, q, li, lj, slot(gx0 + li - R.h, gz0 + lj - R.h), nv++);
          }
          const A = dMap[a], B = dMap[b], C = dMap[c], D = dMap[d];
          if (terSplitBC(a, b, c, d)) {
            dIdx[n++] = A; dIdx[n++] = C; dIdx[n++] = B;
            dIdx[n++] = B; dIdx[n++] = C; dIdx[n++] = D;
          } else {
            dIdx[n++] = A; dIdx[n++] = C; dIdx[n++] = D;
            dIdx[n++] = A; dIdx[n++] = D; dIdx[n++] = B;
          }
        }
      }
      const dGeo = SH.geo;
      dGeo.setDrawRange(0, n);
      if (n > 0) {
        rvUpload(dGeo.index, n);
        rvUpload(SH.ib, nv);
      }
      // the record changed (trees.js watches its version); it is never uploaded
      rvGeo.attributes.position.needsUpdate = true;
      rvMesh.position.set(ox, 0, oz);
      SH.mesh.position.set(ox, 0, oz);
      rvMesh.visible = SH.mesh.visible = n > 0;
      SHEETS[dCur].mesh.visible = false;
      dCur ^= 1;
      rvDraw = SH.mesh;
    }
    // the river's program is built on the first frame (below), not the first time a
    // gorge scrolls into view: compiling a MeshStandardMaterial variant mid-flight is a
    // visible hitch on most GPUs. On the first frame, because every light is in the
    // scene by then (a later module adds one), so the program matches the real draw.
    // The idle sheet is shown (empty) for that one frame too, so the GPU buffers of BOTH
    // sheets are created on the start screen, not on the first snap in flight.
    let rvWarm = 0;

    // the sheet follows the terrain's snap origin, never its own: the two grids must be
    // the same triangles or the exact-depth trick above stops being exact
    let rvOX = _terOX, rvOZ = _terOZ, rvPend = false, rvDue = false;
    rvFill(RC, rvOX, rvOZ, rvFill(RF, rvOX, rvOZ, 1e9));
    rvWrite(rvOX, rvOZ);

    // dev: the caches, so a probe can ask why a stretch of gorge is dry
    if (G.dev) {
      window.__RV = { RF, RC, slot, rvSample, rvCanyonN, rvGeo, rvFill, rvWrite,
        dGeos: SHEETS.map((S) => S.geo), rvDraws: SHEETS.map((S) => S.mesh) };
      Object.defineProperty(window.__RV, 'dGeo', { get: () => SHEETS[dCur].geo });     // the sheet on screen
      Object.defineProperty(window.__RV, 'rvDraw', { get: () => SHEETS[dCur].mesh });
    }

    registerSystem('rivers', 35, (dt, t) => {
      if (rvWarm < 2) {
        const I = SHEETS[dCur ^ 1];
        if (rvWarm++ === 0) {
          natQuiet(() => renderer.compile(I.mesh, camera, scene), 0x52495653);
          I.geo.setDrawRange(0, 0); I.mesh.visible = true;
        } else I.mesh.visible = false;
      }
      rvU.rvTime.value = t;
      rvU.rvSunC.value.copy(sunLight.color).multiplyScalar(sunLight.intensity);
      if (_terOX !== rvOX || _terOZ !== rvOZ) { rvOX = _terOX; rvOZ = _terOZ; rvPend = true; rvDue = false; }
      // refill incrementally: a one-cell snap is a few hundred samples and lands the same
      // frame; a teleport spreads over several, while the old sheet (still correct in
      // world space) stays up. The sheet itself is rebuilt — and so uploaded — the frame
      // AFTER the cache completes, never in the snap frame: that one already carries the
      // terrain's whole re-upload, and on the GPU a stall there lands on whichever upload
      // comes next. For that one frame the old sheet is drawn over the new terrain: the
      // same world lattice, so the same water on the same triangles everywhere but the
      // ring seam 816 units out.
      if (rvDue) { rvDue = false; rvWrite(rvOX, rvOZ); }
      else if (rvPend) {
        let b = rvFill(RF, rvOX, rvOZ, RV_BUDGET);
        if (b >= 0) b = rvFill(RC, rvOX, rvOZ, b);
        if (b >= 0) { rvPend = false; rvDue = true; }
      }
      if (shoreStep) shoreStep();
    }, { always: true });
  }, 0x52495652);
}


// ══════════════════════════════════════════════════════════════
// SECTION: SHORE — the land mask behind ocean.js's surf and shallows  (NATURE only)
//
// ocean.js owns the texture and the shader (see seaShore there); this fills it,
// because the mask samples the mainland and the islands and both load after the sea.
// One byte per SHORE_S-unit world cell, 255 = land (mainland terrainElev > 0, or an
// island's islandHeightAt > 0 — exactly where each one rises out of the sea), in a
// toroidal window of N² cells round a snapped origin. Cells are keyed by their world
// index, so a move refills only the strip that came into range; an island that is
// recycled (or reseeded for a match) clears the cells under its old and new footprint.
// The texture is uploaded once a refill is complete, never mid-way. Pure reads of the
// height fields, no THREE objects (the texture was built at boot inside natQuiet).
// ══════════════════════════════════════════════════════════════
if (NATURE && seaShore) {
  const { N, S, data, tex } = seaShore, M = N - 1, H = N >> 1;
  const SH_SNAP = 8;                   // origin snap, cells: a 96-unit step refills a 8×256 strip
  const SH_BUDGET = 3000;              // cell samples per frame (~0.5 ms): a straight snap lands in one
  const kX = new Int32Array(N * N).fill(0x7fffffff), kZ = new Int32Array(N * N);
  const isl0 = new Float64Array(ISL_N * 6).fill(NaN);
  let shOX = 0, shOZ = 0, shPend = false, shDirty = false;
  const shOrigin = (p) => [Math.round(p.x / S / SH_SNAP) * SH_SNAP, Math.round(p.z / S / SH_SNAP) * SH_SNAP];
  function shFill(budget) {
    for (let iz = shOZ - H; iz < shOZ + H; iz++) for (let ix = shOX - H; ix < shOX + H; ix++) {
      const s = (iz & M) * N + (ix & M);
      if (kX[s] === ix && kZ[s] === iz) continue;
      if (budget-- <= 0) return false;
      const x = ix * S, z = iz * S;
      data[s] = terrainElev(x, z) > 0 || islandHeightAt(x, z) > 0 ? 255 : 0;
      kX[s] = ix; kZ[s] = iz; shDirty = true;
    }
    return true;
  }
  /** Forget every cached cell within r of (x, z), so the next fill resamples it. */
  function shForget(x, z, r) {
    const i0 = Math.floor((x - r) / S), i1 = Math.ceil((x + r) / S);
    const j0 = Math.floor((z - r) / S), j1 = Math.ceil((z + r) / S);
    for (let iz = j0; iz <= j1; iz++) for (let ix = i0; ix <= i1; ix++) {
      const s = (iz & M) * N + (ix & M);
      if (kX[s] === ix && kZ[s] === iz) kX[s] = 0x7fffffff;
    }
  }
  /** Islands that moved since the last look: clear their old and new footprints. */
  function shIslands() {
    let moved = false;
    for (let n = 0; n < ISL_N; n++) {
      const o = islands[n], b = n * 6, live = o.live ? 1 : 0;
      if (isl0[b] === live && isl0[b + 1] === o.x && isl0[b + 2] === o.z && isl0[b + 3] === o.R
        && isl0[b + 4] === o.rot && isl0[b + 5] === o.sx) continue;
      // islandHeightAt's own reject radius is 2R, whatever the shape
      if (isl0[b] === 1) shForget(isl0[b + 1], isl0[b + 2], isl0[b + 3] * 2 + S);
      if (live) shForget(o.x, o.z, o.R * 2 + S);
      isl0[b] = live; isl0[b + 1] = o.x; isl0[b + 2] = o.z; isl0[b + 3] = o.R;
      isl0[b + 4] = o.rot; isl0[b + 5] = o.sx;
      moved = true;
    }
    return moved;
  }
  {
    [shOX, shOZ] = shOrigin(G.player.root.position);
    shIslands();
    shFill(Infinity);
    tex.needsUpdate = true; shDirty = false;
  }
  if (G.dev) window.__SHORE = { data, kX, kZ, origin: () => [shOX, shOZ], fill: shFill };

  // run at the end of the rivers system (order 35), after the terrain and the islands moved
  shoreStep = () => {
    const [ox, oz] = shOrigin(G.player.root.position);
    if (ox !== shOX || oz !== shOZ) {
      // a jump (teleport, restart, match spawn) refills the whole window at once rather
      // than show the old coast in the wrong place for a dozen frames
      const far = Math.abs(ox - shOX) >= H || Math.abs(oz - shOZ) >= H;
      shOX = ox; shOZ = oz; shPend = true;
      if (far) { shIslands(); shFill(Infinity); shPend = false; }
    }
    if (shIslands()) shPend = true;
    if (shPend && shFill(SH_BUDGET)) shPend = false;
    if (!shPend && shDirty) { tex.needsUpdate = true; shDirty = false; }
  };
}

export {
  RV_LEVEL,
  rvMesh,
};
