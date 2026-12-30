// VAPOR STRIKE — src/world/terrain.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, QS, SYSTEMS, registerSystem } from '../core/boot.js';
import { clamp01, damp, lerp, smoothstep } from '../core/math.js';
import { scene } from '../render/renderer.js';
import { SUN_DIR } from '../render/sky.js';
import { seaHeight } from './ocean.js';
import { INPUT } from '../player/input.js';
import { TURN_RATE } from '../player/flight.js';
import { _ckOn } from '../camera/camera.js';
import { NATURE, natQuiet } from './nature.js';
import { natSoon } from './landArt.js';
import { NAT_G, SUN_HX, SUN_HZ, natGround } from './land.js';
import { CLD_N, C_ISL_GRASS, C_NAT_SUNROCK, C_ISL_ROCK, C_ISL_SAND, C_ISL_SCREE, C_ISL_VEG, ISL_N, ISL_SPAWN0, ISL_SPAWN1, cldDraw, cldRecycle, islCull, islMat, islPaintStep, islRecycle, islandHeightAt } from './world.js';
// names an earlier module needs at run time (see core/late.js)
provide({
  get _terLive() { return _terLive; },
  get terDrawnElev() { return terDrawnElev; },
  get terPaintAt() { return terPaintAt; },
  get groundHeightAt() { return groundHeightAt; },
  get terrainHeightAt() { return terrainHeightAt; },
});

// ══════════════════════════════════════════════════════════════
// SECTION: TERRAIN — mainland, mountains and a winding canyon  (order 34)
//
// The world is a DETERMINISTIC HEIGHTFIELD, not stored geometry: terrainElev(x, z)
// is a pure function of the world point, so any system can ask "how high is the
// ground here" for the price of a few integer hashes, and nothing has to keep a
// grid of the planet in memory.
//
//   mask   — one slow value-noise field decides land vs open sea (~28% land, blobs
//            several km across, so the run alternates ocean legs and mainland legs)
//   top    — RIDGED noise (1-|2n-1|) cubed, which is what turns rolling hills into
//            spines with real summits
//   canyon — the ISO-CONTOUR of a second slow noise: |n - 0.5| < w is a meandering
//            curve that never repeats and needs no path data, so carving the land
//            down to CFLOOR along it gives a winding gorge network for free
//
// The VISIBLE mesh is a two-ring clipmap snapped to the coarse lattice: a fine
// 34-unit grid under the jet and a 136-unit ring out to 2176 units, both in ONE
// geometry (1 draw call) whose local vertex positions NEVER move. Only the heights
// are rewritten, and only when the jet crosses a coarse cell — that snapping is
// what stops the facets from crawling across a static mountain.
// ══════════════════════════════════════════════════════════════
const TER_SEED = 1337;
// The field is OFFSET rather than re-seeded: this window puts 2400 units of open
// water around the spawn (the opening shot is step 10's sea, and step 13 needs
// deck room) with the first coastline 2350 units down the launch heading.
const TER_OX = -4500, TER_OZ = -2750;
const TER_MS = 1 / 3050;     // continental mask
const TER_RS = 1 / 700;      // ridge octave 0
const TER_CS = 1 / 1450;     // canyon meander
const TER_DS = 1 / 130;      // facet detail (a second octave at 2.5× rides on it)
const TER_COAST = 0.512;     // the mask value that IS the shoreline
const TER_SH_K = 8.6;        // mask units → "how far inland" (1 ≈ full height)
const TER_SKIRT_K = 13.0;    // below water: how fast the shelf drops away
const TER_DEEP = 34;         // seafloor, well under the -8.6 wave troughs
const TER_RIM = 4.0;         // shoreline height, like ISL_RIM
const TER_MESA = 74;         // rolling highland
const TER_PEAK = 210;        // summits riding on top of it
const TER_CW0 = 0.054, TER_CW1 = 0.072;   // canyon: floor band / wall taper
const TER_CFLOOR = 18;       // canyon floor: above the +8.6 wave crests, or the
                             // ocean plane surfaces through it as hard-edged puddles
// 150, not 230: the tallest summits are ~TER_PEAK, so a 230 normaliser meant hr never
// reached the b4 band and C_ISL_SCREE was dead code — nothing on the map ever went pale.
const TER_H_REF = 150;       // normaliser for the colour bands
const C_TER_SUNROCK = C_NAT_SUNROCK;                // warm rock on sun-facing slopes (one colour)
const C_TER_DRY = new THREE.Color('#8d8a58');       // dry grass, the other half of the patchwork

/** 32-bit integer hash → 0..1. No trig, no allocation; ~24 of these per sample. */
function terHash(ix, iz) {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + TER_SEED;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}
/** Value noise, smoothstep-interpolated. Period 1 in lattice units. */
function terNoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = terHash(xi, zi), b = terHash(xi + 1, zi);
  const c = terHash(xi, zi + 1), d = terHash(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Ridged: the noise folded about 0.5, which puts a crease where it peaks. */
function terRidge(x, z) { const n = terNoise(x, z); return 1 - Math.abs(n + n - 1); }

/** 0..1 canyon membership at a world point (1 = on the gorge floor). */
function terGorge(x, z) {
  return 1 - smoothstep(TER_CW0, TER_CW1,
    Math.abs(terNoise((x + TER_OX) * TER_CS + 7.3, (z + TER_OZ) * TER_CS + 2.1) - 0.5));
}
/**
 * The raw canyon meander noise behind terGorge (0..1): its 0.5 iso-line is the gorge
 * centre line, the floor ends at |n - 0.5| = TER_CW0 and the walls at TER_CW1. Read-only
 * for the rivers (nature), which take the flow direction and the wall distances from it.
 */
export function terGorgeNoise(x, z) {
  return terNoise((x + TER_OX) * TER_CS + 7.3, (z + TER_OZ) * TER_CS + 2.1);
}
export { TER_CW0, TER_CW1 };

/**
 * SIGNED ground elevation. Negative = seafloor (the mesh needs it, so the shelf
 * stays under the wave troughs instead of surfacing as flat plates); positive =
 * land. This is the single source of truth — the mesh, the collision test, the
 * PULL UP scan and the low-altitude bonus all read it, so they cannot disagree.
 */
function terrainElev(x, z) {
  const X = x + TER_OX, Z = z + TER_OZ;
  const m = 0.70 * terNoise(X * TER_MS, Z * TER_MS)
          + 0.30 * terNoise(X * TER_MS * 2.35 + 11.7, Z * TER_MS * 2.35 + 5.3);
  const sh = (m - TER_COAST) * TER_SH_K;
  // offshore: a short steep skirt to the seafloor. A gentle shelf would breach
  // every wave trough as a hard-edged pale slab (the same trap ISL_SKIRT solved).
  if (sh <= 0) return -TER_DEEP * Math.min(1, -sh * TER_SKIRT_K);
  const r = 0.54 * terRidge(X * TER_RS, Z * TER_RS)
          + 0.29 * terRidge(X * TER_RS * 2.1 + 3.1, Z * TER_RS * 2.1 - 1.7)
          + 0.17 * terRidge(X * TER_RS * 4.3 - 5.5, Z * TER_RS * 4.3 + 2.9);
  let e = TER_RIM + (TER_MESA * r + TER_PEAK * r * r * r) * smoothstep(0, 1, Math.min(sh, 1));
  const g = terGorge(x, z);
  if (g > 0 && e > TER_CFLOOR) e = lerp(e, TER_CFLOOR, g);
  // Two fast octaves LAST, because a 34-unit facet grid draped over smooth ridge
  // noise renders as a handful of enormous untextured planes — this is what gives
  // the low-poly read its facets. After the carve, not before: the lerp above
  // collapses everything it touches toward a constant, which sanded the gorge
  // walls into two flawless ramps. Damped on the floor itself so the flight line
  // down the middle of the canyon stays clean.
  if (e > 0) e += (20 * (terNoise(X * TER_DS, Z * TER_DS) - 0.5)
      + 9 * (terNoise(X * TER_DS * 2.5 + 3.7, Z * TER_DS * 2.5 - 2.3) - 0.5))
    * Math.min(1, sh * 4.5) * (1 - 0.55 * g);
  return e;
}

// NATURE: THE FORESHORE. In the field the mainland simply ends, 4 units up, and the bed
// drops 34 units in the next few dozen: a wall, and the land stood on the sea like a slab
// of card. The field cannot change (it is solid), so only what is DRAWN past its edge
// does: the ground carries on from that same +4, down over a beach, through the
// waterline and out along a shelf that fades from turquoise to deep water. It is a skin
// that only ever falls, and only what is drawn reads it: the mesh, the river, the sea's
// shading, and the shores of islands that lie against the mainland.
//
// It is measured in world units from the field's shoreline, and it falls ALL the way: every
// bump in it is a sandbar with its own white outline, and one finer than the mesh's cells is
// a corner in the waterline. Only how wide the beach is changes, slowly, along the coast.
//   x: how far out from the shoreline, y: the ground's height there
const TER_BEACH = [[0, 4], [10, 2.8], [20, 1.35], [29, 0], [44, -1.6], [66, -3.5], [98, -6.2], [140, -10], [200, -18], [290, -TER_DEEP]];
const TER_OUT = 300;         // …and past this it is all seafloor
const _TG = [0, 0, 0];
/** terNoise() and its slope: value, d/dx, d/dz into _TG. */
function terNoiseG(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = terHash(xi, zi), b = terHash(xi + 1, zi) - a, c = terHash(xi, zi + 1) - a, k = terHash(xi + 1, zi + 1) - a - b - c;
  _TG[0] = a + b * u + c * v + k * u * v;
  _TG[1] = 6 * fx * (1 - fx) * (b + k * v); _TG[2] = 6 * fz * (1 - fz) * (c + k * u);
}
/** The coast mask, less its shoreline value: + inland. Its slope over the ground goes into _TG[1..2]. */
function terMaskG(x, z) {
  const X = x + TER_OX, Z = z + TER_OZ, k = TER_MS * 2.35;
  terNoiseG(X * TER_MS, Z * TER_MS);
  const m = 0.70 * _TG[0], gx = 0.70 * TER_MS * _TG[1], gz = 0.70 * TER_MS * _TG[2];
  terNoiseG(X * k + 11.7, Z * k + 5.3);
  _TG[1] = gx + 0.30 * k * _TG[1]; _TG[2] = gz + 0.30 * k * _TG[2];
  return m + 0.30 * _TG[0] - TER_COAST;
}
/**
 * How far a point lies from the field's shoreline, in world units: + out at sea, - inland
 * (TER_OUT at most). Out at sea it WALKS to the shore down the mask's slope: the mask over
 * its slope alone is a distance only where that slope is even, and where it is not, the sea
 * bed came up again as sandbars.
 */
function terShoreDist(x, z) {
  let px = x, pz = z, m = terMaskG(x, z);
  if (m >= 0) return -Math.min(TER_OUT, m / (Math.hypot(_TG[1], _TG[2]) || 1e-9));
  for (let k = 0; k < 4; k++) {
    const l = Math.hypot(_TG[1], _TG[2]) || 1e-9, d = Math.max(-TER_OUT, Math.min(TER_OUT, -m / l));
    px += _TG[1] / l * d; pz += _TG[2] / l * d;
    if (k === 0 && d >= TER_OUT) return TER_OUT;
    if (k < 3) m = terMaskG(px, pz);
  }
  return Math.min(TER_OUT, Math.hypot(px - x, pz - z));
}
/** What kind of shore: 0 a sand beach, 1 the meadow comes down to a narrow strip of it. */
function terGreen(x, z) { return smoothstep(0.50, 0.68, terNoise(x / 640 - 5.2, z / 640 + 1.3)); }
/** How wide the foreshore is there, as a factor. */
function terWide(x, z) { return (0.80 + 0.62 * terNoise(x / 430 + 3.1, z / 430 - 7.7)) * (1 - 0.40 * terGreen(x, z)); }
// WHERE A RIVER MEETS THE SEA. The gorge runs on to the coast and ends there with its wall, so
// a river stopped dead on the sand, 4 units up. Near the shore its bed is therefore cut down
// through the beach: TER_MB under the sea at the shoreline, rising inland until it meets the
// natural ground. The sea fills the cut, and the river (rivers.js) comes down to meet it.
const TER_MB = -2.6, TER_MI = 0.045, TER_MO = 0.03;   // the bed there; its rise inland, its fall outward, per unit
const TER_MW0 = 6, TER_MW1 = 48;                      // flat this far from the centre line, the banks' tops this far
const TER_MR0 = 130, TER_MR1 = 270;                   // whole up to here inland, gone here
// [the bed on the centre line, how much of the cut there is at that place along the river],
// as the last call of terDrawnElev() left them: the river's water line is worked out from it
const terCut = [0, 0];
/** terrainElev(), with the drawn foreshore in place of the wall, and the river's mouth in it. */
function terDrawnElev(x, z) {
  const e = terrainElev(x, z);
  terCut[1] = 0;
  if (e >= 20) return e;
  const D = terShoreDist(x, z);
  let y = e;
  if (D <= 0) {
    // (inland the field's own bumps reach under sea level here and there: sand fills those,
    //  or each would be a pool with a surf of its own)
    if (e < 4) { const q = Math.max(1 - Math.abs(e - 3), 0); y = Math.max(e, 3) + q * q * 0.25; }
  } else {
    const d = D / terWide(x, z);
    let k = 1;
    while (k < TER_BEACH.length - 1 && TER_BEACH[k][0] < d) k++;
    const a = TER_BEACH[k - 1], b = TER_BEACH[k];
    y = lerp(a[1], b[1], Math.min(1, (d - a[0]) / (b[0] - a[0])));
  }
  const bed = TER_MB - (D > 0 ? TER_MO : TER_MI) * D;
  if (D < -TER_MR1 || D >= TER_OUT || y <= bed) return y;
  terNoiseG((x + TER_OX) * TER_CS + 7.3, (z + TER_OZ) * TER_CS + 2.1);
  const c = Math.abs(_TG[0] - 0.5) / (TER_CS * Math.hypot(_TG[1], _TG[2]) || 1e-9);
  if (c >= TER_MW1 * 2) return y;
  const w = (1 - smoothstep(TER_MR0, TER_MR1, -D)) * (1 - smoothstep(12, 20, y));
  terCut[0] = bed; terCut[1] = w * smoothstep(0, 1.5, y - bed);
  return y + (bed - y) * w * (1 - smoothstep(TER_MW0, TER_MW1, c));
}
// The same foreshore on the GPU (shore.js draws the sea's height map with it): terShoreY(l, c, y)
// = the drawn ground l units from the snap origin c, given y, the height of the mesh there. A
// mesh can only cut the sea in straight lines, 17 or 68 units long; this gives the curve.
// (A function, because the rings' own measures stand further down.)
const terShoreGLSL = () => `
float terH( ivec2 i ) { uint h = uint( i.x ) * 374761393u + uint( i.y ) * 668265263u + ${TER_SEED}u; h = ( h ^ ( h >> 13 ) ) * 1274126177u; return float( h ^ ( h >> 16 ) ) * 2.3283064365386963e-10; }
vec3 terNG( vec2 p ) {
  vec2 i = floor( p ), f = p - i, u = f * f * ( 3.0 - 2.0 * f ), g = 6.0 * f * ( 1.0 - f );
  ivec2 q = ivec2( i );
  float a = terH( q ), b = terH( q + ivec2( 1, 0 ) ) - a, c = terH( q + ivec2( 0, 1 ) ) - a, k = terH( q + ivec2( 1, 1 ) ) - a - b - c;
  return vec3( a + b * u.x + c * u.y + k * u.x * u.y, g * ( vec2( b, c ) + k * u.yx ) );
}
vec3 terMG( vec2 w ) {                        // the coast mask, less its shoreline value, and its slope
  vec2 X = w + vec2( ${TER_OX.toFixed(1)}, ${TER_OZ.toFixed(1)} );
  return terNG( X * ${TER_MS.toExponential(9)} ) * vec3( 0.70, vec2( ${(0.70 * TER_MS).toExponential(9)} ) )
    + terNG( X * ${(TER_MS * 2.35).toExponential(9)} + vec2( 11.7, 5.3 ) ) * vec3( 0.30, vec2( ${(0.30 * TER_MS * 2.35).toExponential(9)} ) ) - vec3( ${TER_COAST.toFixed(4)}, 0.0, 0.0 );
}
float terShoreY( vec2 l, vec2 c, float y ) {
  vec2 w = l + c, r = abs( l ) / ${TER_R.toFixed(1)}, p = w;
  // (hills and deep water are nowhere near a shore: the mesh is right there. By more on the far
  //  ring, where one cell can reach from the sea to a hilltop)
  bool far = max( r.x, r.y ) * ${TER_R.toFixed(1)} > ${(TER_C * TER_NI / 2 - 1).toFixed(1)};
  if ( y > ( far ? 70.0 : 28.0 ) || y < ( far ? ${(0.5 - TER_DEEP).toFixed(1)} : -22.0 ) ) return y;
  float f = 1.0 - smoothstep( ${TER_FADE0.toFixed(2)}, 0.995, max( r.x, r.y ) );       // (the rim sinks: terFillN)
  vec3 m = terMG( w );
  float D = -m.x / max( length( m.yz ), 1e-9 );
  if ( D > 0.0 && D < ${TER_OUT.toFixed(1)} ) {
    for ( int k = 0; k < 4; k ++ ) {
      float q = max( length( m.yz ), 1e-9 ), s = clamp( -m.x / q, ${(-TER_OUT).toFixed(1)}, ${TER_OUT.toFixed(1)} );
      p += m.yz / q * s;
      if ( k == 3 || abs( s ) < 0.3 ) break;
      m = terMG( p );
    }
    D = length( p - w );
  }
  if ( D <= 0.0 ) y = max( y, 4.0 );
  else if ( D >= ${TER_OUT.toFixed(1)} ) y = ${(-TER_DEEP).toFixed(1)};
  else {
    float d = D / ( ( 0.80 + 0.62 * terNG( w / 430.0 + vec2( 3.1, -7.7 ) ).x ) * ( 1.0 - 0.40 * smoothstep( 0.50, 0.68, terNG( w / 640.0 + vec2( -5.2, 1.3 ) ).x ) ) );
    y = ${(-TER_DEEP).toFixed(1)};
${TER_BEACH.slice(1).map(([x1, y1], k) => { const [x0, y0] = TER_BEACH[k]; return `    if ( d >= ${x0.toFixed(1)} && d < ${x1.toFixed(1)} ) y = mix( ${y0.toFixed(2)}, ${y1.toFixed(2)}, ( d - ${x0.toFixed(1)} ) / ${(x1 - x0).toFixed(1)} );`; }).join('\n')}
  }
  float bed = ${TER_MB.toFixed(2)} - ( D > 0.0 ? ${TER_MO.toFixed(3)} : ${TER_MI.toFixed(3)} ) * D;
  if ( D > ${(-TER_MR1).toFixed(1)} && D < ${TER_OUT.toFixed(1)} && y > bed && y < 20.0 ) {
    vec3 g = terNG( ( w + vec2( ${TER_OX.toFixed(1)}, ${TER_OZ.toFixed(1)} ) ) * ${TER_CS.toExponential(9)} + vec2( 7.3, 2.1 ) );
    float c = abs( g.x - 0.5 ) / max( ${TER_CS.toExponential(9)} * length( g.yz ), 1e-9 );
    y += ( bed - y ) * ( 1.0 - smoothstep( ${TER_MR0.toFixed(1)}, ${TER_MR1.toFixed(1)}, -D ) ) * ( 1.0 - smoothstep( 12.0, 20.0, y ) ) * ( 1.0 - smoothstep( ${TER_MW0.toFixed(1)}, ${TER_MW1.toFixed(1)}, c ) );
  }
  return mix( ${(-TER_DEEP).toFixed(1)}, y, f );
}`;

/** Height above sea level, 0 over open water. */
function terrainHeightAt(x, z) { const e = terrainElev(x, z); return e > 0 ? e : 0; }

/** Everything solid: mainland OR one of step 10's islands. The collision hook. */
function groundHeightAt(x, z) {
  const a = terrainHeightAt(x, z), b = islandHeightAt(x, z);
  let h = a > b ? a : b;
  // step 13's carrier is solid ground too, which is the whole of its physics: the
  // envelope lifts you over the deck, PULL UP warns about the island and a belly
  // scrape costs hull, all of it already written here. `_cvSolid` is a bare `var`
  // declared in a LATER section on purpose — islRecycle calls this at module scope
  // before that section exists, and a const would throw on its TDZ instead of
  // reading as undefined.
  if (late._cvSolid) { const c = late.cvHeightAt(x, z); if (c > h) h = c; }
  return h;
}

// ─────────────────────── the clipmap mesh ───────────────────────
// TER_CC is the snap step for BOTH rings, so every fine vertex stays on the
// 34-unit lattice and the coarse ring's hole lines up with the fine grid exactly.
// NATURE halves both cells over the SAME spans (fine 17 × 96, coarse 68 × 64): the
// field's facet octaves are 130 and 52 units across, and a 34-unit grid could only
// draw the first of them — ridgelines came out as long single creases and the gorge
// rims as two-facet ramps. ~4× the triangles (+19k), still one draw call, and the
// world-keyed caches below keep the refill cost per crossing BELOW the classic one.
const TER_C = NATURE ? 17 : 34, TER_NI = NATURE ? 96 : 48;   // fine: 1632 span either way
const TER_K = 4, TER_CC = TER_C * TER_K;         // coarse cell / snap step = 136 (68)
const TER_NO = NATURE ? 64 : 32;                 // coarse: 4352 span either way
const TER_R = TER_NO * TER_CC * 0.5;             // 2176 — past fog far at dusk
// coarse cells the fine grid covers (10…21 classic, 20…43 nature)
const TER_HOLE0 = (TER_NO - TER_NI / TER_K) / 2, TER_HOLE1 = TER_HOLE0 + TER_NI / TER_K - 1;
const TER_VI = (TER_NI + 1) * (TER_NI + 1);      // 2401 (9409)
const TER_VO = (TER_NO + 1) * (TER_NO + 1);      // 1089 (4225)
const TER_FADE0 = 0.80;                          // rim fade: land sinks into the haze

const terPosA = new Float32Array((TER_VI + TER_VO) * 3);
const terColA = new Float32Array((TER_VI + TER_VO) * 3);
const terHI = new Float32Array(TER_VI);
const terHO = new Float32Array(TER_VO);
const terGeo = new THREE.BufferGeometry();
{
  // local x/z are written ONCE and never change; the mesh translates instead
  for (let j = 0; j <= TER_NI; j++) for (let i = 0; i <= TER_NI; i++) {
    const k = (j * (TER_NI + 1) + i) * 3;
    terPosA[k] = (i - TER_NI * 0.5) * TER_C;
    terPosA[k + 2] = (j - TER_NI * 0.5) * TER_C;
  }
  for (let j = 0; j <= TER_NO; j++) for (let i = 0; i <= TER_NO; i++) {
    const k = (TER_VI + j * (TER_NO + 1) + i) * 3;
    terPosA[k] = (i - TER_NO * 0.5) * TER_CC;
    terPosA[k + 2] = (j - TER_NO * 0.5) * TER_CC;
  }
  const idx = [];
  for (let j = 0; j < TER_NI; j++) for (let i = 0; i < TER_NI; i++) {
    const a = j * (TER_NI + 1) + i, b = a + 1, c = a + TER_NI + 1, d = c + 1;
    idx.push(a, c, d, a, d, b);
  }
  for (let j = 0; j < TER_NO; j++) for (let i = 0; i < TER_NO; i++) {
    if (i >= TER_HOLE0 && i <= TER_HOLE1 && j >= TER_HOLE0 && j <= TER_HOLE1) continue;
    const a = TER_VI + j * (TER_NO + 1) + i, b = a + 1;
    const c = a + TER_NO + 1, d = c + 1;
    idx.push(a, c, d, a, d, b);
  }
  // (NATURE draws from private copies — terPosA stays the CPU copy of whatever is
  //  drawn, see TERRAIN STAGING below; classic draws straight from terPosA/terColA)
  terGeo.setAttribute('position', new THREE.BufferAttribute(NATURE ? terPosA.slice() : terPosA, 3));
  terGeo.setAttribute('color', new THREE.BufferAttribute(NATURE ? new Float32Array(terColA.length) : terColA, 3));
  if (NATURE) {
    terGeo.setAttribute('aNat', new THREE.BufferAttribute(new Float32Array((TER_VI + TER_VO) * 4), 4));  // bedding, snow, slope x/z
    terGeo.setAttribute('aMat', new THREE.BufferAttribute(new Uint8Array((TER_VI + TER_VO) * 4), 4, true));   // rock, forest, rock tone, horizon
  }
  terGeo.setIndex(idx);
  terGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), TER_R * 1.5);
}
// islMat is reused deliberately: same flatShading/vertex-colour recipe as the
// islands (so the two read as one landscape) and step 10's day→dusk tint lands on
// the mainland for free. flatShading takes its normal from screen derivatives, so
// this geometry carries no normal attribute at all.
const terMesh = new THREE.Mesh(terGeo, islMat);
terMesh.frustumCulled = false;
scene.add(terMesh);
if (NATURE) natSoon(terMesh);

// ─────────────────────── TERRAIN STAGING (NATURE only) ───────────────────────
// A re-snap rewrites every vertex of the drawn rings (the mesh is row-major in LOCAL
// coordinates, so a one-cell move shifts all of it): ~750 KB of position, colour,
// aNat, aMat and index in one frame, and on the Mac's Metal GPU a burst that size in one
// frame stalls the frame for tens of ms while the GPU process catches up.
// So NATURE keeps TWO GPU copies of the rings. One is drawn (terMesh); the other sits
// in terStage, an undrawn twin (draw range 0 — three still uploads its buffers when it
// renders, and draws nothing). While the jet flies, the twin is filled for the origin
// the NEXT re-snap will pick (the cell boundary the jet's velocity crosses first),
// then its buffers go up in ~96 KB pieces, one a frame. When the snap comes the two swap:
// that frame uploads nothing. A wrong guess (a hard turn, a teleport, the boot) fills
// the twin at once and sends whatever it has not sent yet — what every snap cost
// before. Same arrays, same maths, so the swapped-in mesh is the one terBuild would
// have written; terPosA is copied from it on the swap and stays the CPU copy of the
// mesh as DRAWN, which is what terRenderedY / terSplitBC / the rivers read.
let terCur = null, terStg = null, terStage = null;
const terSetOf = (geo) => ({ geo, pos: geo.attributes.position.array, col: geo.attributes.color.array,
  nat: geo.attributes.aNat.array, mat: geo.attributes.aMat.array, idx: geo.index.array, ox: 1e9, oz: 1e9, up: 0, fillF: -1e9 });
if (NATURE) {
  natQuiet(() => {
    const g2 = new THREE.BufferGeometry();
    for (const k of ['position', 'color', 'aNat', 'aMat']) {
      const a = terGeo.attributes[k];
      g2.setAttribute(k, new THREE.BufferAttribute(a.array.slice(), a.itemSize, a.normalized));
    }
    g2.setIndex(new THREE.BufferAttribute(terGeo.index.array.slice(), 1));
    g2.boundingSphere = new THREE.Sphere(new THREE.Vector3(), TER_R * 1.5);
    g2.setDrawRange(0, 0);
    terStage = new THREE.Mesh(g2, islMat);
    terStage.frustumCulled = false;
    terStage.matrixAutoUpdate = false;
  }, 0x54455253);
  scene.add(terStage);
  terCur = terSetOf(terGeo); terStg = terSetOf(terStage.geometry);
  // the first render CREATES both copies' buffers from their whole arrays and leaves
  // any update ranges queued before it in place — drop them, or the next piece sent
  // would carry the whole boot build along with it
  terStage.onAfterRender = () => {
    for (const S of [terCur, terStg]) for (let k = 0; k < 5; k++) terBuf(S, k).clearUpdateRanges();
    delete terStage.onAfterRender;
  };
}
let _terOX = 1e9, _terOZ = 1e9;    // current snap origin; 1e9 forces the first build
var _terLive;                      // hoisted: islRecycle reads it before this runs

/**
 * Vertex colour, exactly step 10's island banding so the coast of an island and
 * the coast of the mainland are the same beach. Vertex colours on a Standard
 * material are LINEAR, which is what the C_ISL_* THREE.Colors already hold.
 */
function terPaint(k3, e, slope, hi, hj, dx = 0, dz = 0) {
  if (e <= 0) {                                  // submerged shelf: dark wet rock
    terColA[k3] = C_ISL_ROCK.r * 0.18;
    terColA[k3 + 1] = C_ISL_ROCK.g * 0.24;
    terColA[k3 + 2] = C_ISL_ROCK.b * 0.30;
    return;
  }
  const hr = e / TER_H_REF;
  const b1 = smoothstep(0.5, 4.0, e);            // wet sand → grass (a waterline strip)
  const b2 = smoothstep(0.24, 0.46, hr);         // grass → scrub
  const b3 = smoothstep(0.50, 0.74, hr);         // scrub → rock
  const b4 = smoothstep(0.84, 1.00, hr);         // rock → sunlit scree
  let cr = lerp(C_ISL_SAND.r, C_ISL_GRASS.r, b1);
  let cg = lerp(C_ISL_SAND.g, C_ISL_GRASS.g, b1);
  let cb = lerp(C_ISL_SAND.b, C_ISL_GRASS.b, b1);
  cr = lerp(cr, C_ISL_VEG.r, b2); cg = lerp(cg, C_ISL_VEG.g, b2); cb = lerp(cb, C_ISL_VEG.b, b2);
  cr = lerp(cr, C_ISL_ROCK.r, b3); cg = lerp(cg, C_ISL_ROCK.g, b3); cb = lerp(cb, C_ISL_ROCK.b, b3);
  cr = lerp(cr, C_ISL_SCREE.r, b4); cg = lerp(cg, C_ISL_SCREE.g, b4); cb = lerp(cb, C_ISL_SCREE.b, b4);
  // Canyon walls and coastal cliffs go bare rock — but GATED BY HEIGHT, because on a
  // real mountain the old (slope-0.22)*2.4*0.92 saturated to 1.0 everywhere and
  // overwrote b2/b3/b4 entirely: the whole massif collapsed to one flat #655e53 and
  // photographed as unpainted low-poly clay spanning 21 luma levels.
  const rk = clamp01((slope - 0.22) * 2.4) * smoothstep(1.5, 10, e)
           * (0.30 + 0.40 * smoothstep(0.30, 0.55, hr));
  cr = lerp(cr, C_ISL_ROCK.r, rk); cg = lerp(cg, C_ISL_ROCK.g, rk); cb = lerp(cb, C_ISL_ROCK.b, rk);
  // …and a warm SUNLIT rock tone on the faces that actually face the key light, so a
  // lit slope and a shadowed slope are not the same colour. flatShading gives the
  // lighting a normal but nothing gave the ALBEDO one.
  const nInv = 1 / Math.sqrt(dx * dx + dz * dz + 1);
  const lit = clamp01((-dx * SUN_DIR.x + SUN_DIR.y - dz * SUN_DIR.z) * nInv * 1.6);
  const sl = rk * lit * 0.80;
  cr = lerp(cr, C_TER_SUNROCK.r, sl);
  cg = lerp(cg, C_TER_SUNROCK.g, sl);
  cb = lerp(cb, C_TER_SUNROCK.b, sl);
  // wet sand at the waterline, plus a lattice-keyed mottle (keyed on the LATTICE,
  // never on the vertex slot, or the speckle would crawl when the grid snaps).
  // TWO octaves: the 7× term alone is keyed to a 34-unit lattice, which on the flat
  // canyon floor was invisible and left hundreds of pixels of uniform kelly-green felt.
  // FIELD PATCHWORK at HALF the lattice frequency (hi>>1 is a ~68-unit cell): per-vertex
  // noise cannot break up a flat canyon floor no matter how it is scrambled, because the
  // scramble does not change the FREQUENCY. Two-sided — dark scrub one way, dry grass the
  // other — so the average tone is preserved and only the variance goes up.
  const pg = (1 - b3) * smoothstep(1.0, 7.0, e);
  const ph = terHash((hi >> 1) + 91, (hj >> 1) + 17);
  const pv = clamp01((ph - 0.45) * 1.9) * pg * 0.55;
  const pd = clamp01((0.45 - ph) * 1.9) * pg * 0.45;
  cr = lerp(lerp(cr, C_ISL_VEG.r, pv), C_TER_DRY.r, pd);
  cg = lerp(lerp(cg, C_ISL_VEG.g, pv), C_TER_DRY.g, pd);
  cb = lerp(lerp(cb, C_ISL_VEG.b, pv), C_TER_DRY.b, pd);
  const wet = 1 - 0.28 * (1 - smoothstep(0, 4.5, e));
  const m = wet * (0.86 + 0.28 * terHash(hi * 7 + 1, hj * 7 + 3))
                * (0.88 + 0.24 * terHash(hi + 3, hj + 5));
  terColA[k3] = cr * m; terColA[k3 + 1] = cg * m; terColA[k3 + 2] = cb * m;
}

/** Rebuild both rings around the snap origin. ~3.5k samples, a few times a minute. */
function terBuild(ox, oz) {
  if (NATURE) { terBuildN(ox, oz); return; }
  _terOX = ox; _terOZ = oz;
  terMesh.position.set(ox, 0, oz);
  const NI1 = TER_NI + 1, NO1 = TER_NO + 1;
  // coarse ring. terHO keeps the TRUE elevation: the rim fade below is applied to
  // the written y only, because banding on a faded height painted every distant
  // massif sand-coloured — pale humps floating on the horizon.
  for (let j = 0; j < NO1; j++) {
    const lz = (j - TER_NO * 0.5) * TER_CC;
    for (let i = 0; i < NO1; i++) terHO[j * NO1 + i] =
      terrainElev(ox + (i - TER_NO * 0.5) * TER_CC, oz + lz);
  }
  for (let j = 0; j < NI1; j++) {
    const lz = (j - TER_NI * 0.5) * TER_C;
    for (let i = 0; i < NI1; i++) terHI[j * NI1 + i] =
      terrainElev(ox + (i - TER_NI * 0.5) * TER_C, oz + lz);
  }
  // ── stitch: a fine boundary vertex must sit exactly on the coarse edge it
  //    shares, or a ridge crossing the seam tears open a crack you can see sky
  //    through. Both rings sample the same field, so linear interpolation between
  //    the two coarse-aligned neighbours is an exact match.
  for (let s = 0; s < NI1; s++) {
    const s0 = (s >> 2) << 2, s1 = Math.min(s0 + TER_K, TER_NI), u = (s - s0) / TER_K;
    terHI[s] = lerp(terHI[s0], terHI[s1], u);                                   // j = 0
    const b = TER_NI * NI1;
    terHI[b + s] = lerp(terHI[b + s0], terHI[b + s1], u);                       // j = NI
    terHI[s * NI1] = lerp(terHI[s0 * NI1], terHI[s1 * NI1], u);                 // i = 0
    terHI[s * NI1 + TER_NI] = lerp(terHI[s0 * NI1 + TER_NI], terHI[s1 * NI1 + TER_NI], u);
  }
  // ── write y + colour. Slope comes from the neighbouring heights (free), and it
  //    is what puts rock on the cliffs and sand on the canyon floor.
  const gx0 = Math.round(ox / TER_C), gz0 = Math.round(oz / TER_C);
  for (let j = 0; j < NI1; j++) for (let i = 0; i < NI1; i++) {
    const q = j * NI1 + i, k3 = q * 3, e = terHI[q];
    terPosA[k3 + 1] = e;
    const iL = i > 0 ? q - 1 : q, iR = i < TER_NI ? q + 1 : q;
    const jL = j > 0 ? q - NI1 : q, jR = j < TER_NI ? q + NI1 : q;
    const dx = (terHI[iR] - terHI[iL]) / ((iR - iL) * TER_C);
    const dz = (terHI[jR] - terHI[jL]) / (((jR - jL) / NI1) * TER_C);
    terPaint(k3, e, Math.sqrt(dx * dx + dz * dz),
      gx0 + i - (TER_NI >> 1), gz0 + j - (TER_NI >> 1), dx, dz);
  }
  const gx1 = Math.round(ox / TER_CC), gz1 = Math.round(oz / TER_CC);
  for (let j = 0; j < NO1; j++) for (let i = 0; i < NO1; i++) {
    const q = j * NO1 + i, k3 = (TER_VI + q) * 3, e = terHO[q];
    // sink the outer rows under the waves so the mainland dissolves into the haze
    // instead of ending at a straight edge you can see across the whole horizon
    const cheb = Math.max(Math.abs(terPosA[k3]), Math.abs(terPosA[k3 + 2])) / TER_R;
    const f = 1 - smoothstep(TER_FADE0, 0.995, cheb);
    terPosA[k3 + 1] = f < 1 ? -TER_DEEP + (e + TER_DEEP) * f : e;
    const iL = i > 0 ? q - 1 : q, iR = i < TER_NO ? q + 1 : q;
    const jL = j > 0 ? q - NO1 : q, jR = j < TER_NO ? q + NO1 : q;
    const dx = (terHO[iR] - terHO[iL]) / ((iR - iL) * TER_CC);
    const dz = (terHO[jR] - terHO[jL]) / (((jR - jL) / NO1) * TER_CC);
    terPaint(k3, e, Math.sqrt(dx * dx + dz * dz),
      (gx1 + i - (TER_NO >> 1)) * TER_K, (gz1 + j - (TER_NO >> 1)) * TER_K, dx, dz);
  }
  terGeo.attributes.position.needsUpdate = true;
  terGeo.attributes.color.needsUpdate = true;
}

// ─────────────────────── the nature refill (NATURE only) ───────────────────────
// The finer grid has 4× the vertices, and the painter is far richer than terPaint —
// re-sampling all of it on every crossing would be a visible hitch every half second
// on the burner. But the field is a pure function of the WORLD point, so both rings
// keep a TOROIDAL cache keyed on the world lattice: slot = (gx mod N, gz mod N). A
// window of N consecutive lattice indices maps one-to-one onto the slots, so a move of
// one coarse cell evicts exactly the strip that scrolled out, and only that strip is
// sampled (~4 rows of 97 fine + 1 row of 65 coarse, against 3.5k classic samples).
//
// Colour is cached with it. Every vertex is painted from a CENTRAL slope — a stencil
// tap that falls outside the window is sampled from the field directly — so a cached
// colour is the same whenever and from wherever it was filled: nothing crawls or
// pops when the grid snaps, and an incremental refill is bit-identical to a full one.
const TC_NONE = -2147483648;
const TER_NI1 = TER_NI + 1, TER_NO1 = TER_NO + 1;
function tcMake(n) {
  return NATURE ? { gx: new Int32Array(n).fill(TC_NONE), gz: new Int32Array(n).fill(TC_NONE),
    e: new Float32Array(n), c: new Float32Array(n * 7), m: new Uint8Array(n * 4), ok: new Uint8Array(n),
    slot: new Int32Array(n) } : null;
}
const tcF = tcMake(TER_VI), tcO = tcMake(TER_VO);
// The coarse ring's slope is measured over 136 units, the fine ring's over 68, so the
// same cliff reads gentler out there; this brings its rock and snow into line at the seam.
const TER_SLOPE_O = 1.15;

/** Fill one ring's raw heights (into hA) from its cache, sampling only cache misses. */
function tcFill(tc, n1, cell, gx0, gz0, hA) {
  for (let j = 0; j < n1; j++) {
    const gz = gz0 + j, sj = (((gz % n1) + n1) % n1) * n1;
    for (let i = 0; i < n1; i++) {
      const gx = gx0 + i, s = sj + ((gx % n1) + n1) % n1;
      if (tc.gx[s] !== gx || tc.gz[s] !== gz) {
        tc.gx[s] = gx; tc.gz[s] = gz; tc.ok[s] = 0;
        tc.e[s] = terDrawnElev(gx * cell, gz * cell);
      }
      const q = j * n1 + i;
      hA[q] = tc.e[s]; tc.slot[q] = s;
    }
  }
}

/**
 * The tangent of the angle the land rises to in front of the sun, seen from (x, y, z).
 * The shader compares it with the sun's height, so mountains throw shade that lengthens
 * through the day (the sun's bearing never changes).
 */
const TER_HZ = [24, 58, 108, 180, 290, 450];
function terHorizon(x, y, z) {
  let t = 0;
  for (let k = 0; k < 6; k++) {
    const h = terrainElev(x + SUN_HX * TER_HZ[k], z + SUN_HZ * TER_HZ[k]);
    if (h > 0 && h - y > t * TER_HZ[k]) t = (h - y) / TER_HZ[k];
  }
  return t;
}
/** The mainland's ground at (x, z), drawn height e, into NAT_G (land.js natGround()). */
function terGround(x, z, e, sl, dx, dz, fs) {
  // how deep in the gorge; on its floor, 1 + how near the river's own line
  let g = e > 4 ? terGorge(x, z) : 0;
  if (g > 0.98 && sl < 0.5) g = 1 + 0.98 * (1 - smoothstep(0.34, 0.74, Math.abs(terGorgeNoise(x, z) - 0.5) / TER_CW0));
  // (how high the sand reaches: on a green stretch of coast the turf comes down to it)
  natGround(x, z, e, e - 2.5 + (e > 0 && e < 14 ? 2.6 * terGreen(x, z) : 0), sl, dx, dz, g, 0, fs);
}
/** The same for any one point: an island's shore is painted with it where it runs into the
 *  mainland's (world.js). Returns the ground's slope there, [dh/dx, dh/dz]. */
const _tpS = [0, 0];
function terPaintAt(x, z) {
  const d = TER_SLOPE_D;
  _tpS[0] = (terDrawnElev(x + d, z) - terDrawnElev(x - d, z)) / (2 * d);
  _tpS[1] = (terDrawnElev(x, z + d) - terDrawnElev(x, z - d)) / (2 * d);
  terGround(x, z, terDrawnElev(x, z), Math.hypot(_tpS[0], _tpS[1]), _tpS[0], _tpS[1], terSlopeAt(x, z));
  return _tpS;
}

/**
 * Colour one ring from its cache, painting misses; writes the colour / aNat / aMat arrays
 * of GPU copy S (see TERRAIN STAGING) from vertex v0. The slope is a
 * central difference `w` cells each way: the fine ring uses w = 2,
 * i.e. the same 68-unit baseline the classic 34-unit grid measured. A one-cell slope
 * at 17 units picks up every bump of the 52-unit facet octave, and the colour then
 * flips rock/forest/meadow vertex by vertex — the land photographed as a pixel mosaic.
 */
function tcPaint(tc, n1, cell, gx0, gz0, hA, v0, kSlope, w, S) {
  const n = n1 - 1, col = S.col, nat = S.nat, mat = S.mat;
  for (let j = 0; j < n1; j++) for (let i = 0; i < n1; i++) {
    const q = j * n1 + i, s = tc.slot[q], c7 = s * 7, m4 = s * 4;
    if (!tc.ok[s]) {
      const x = (gx0 + i) * cell, z = (gz0 + j) * cell, e = hA[q], d = w * cell;
      // (taps outside the window are rounded like the cached ones, so the fine ring's
      //  slope is bit-for-bit terSlopeAt() — see FOREST SLOPE below)
      const hL = i >= w ? hA[q - w] : Math.fround(terDrawnElev(x - d, z));
      const hR = i <= n - w ? hA[q + w] : Math.fround(terDrawnElev(x + d, z));
      const hD = j >= w ? hA[q - w * n1] : Math.fround(terDrawnElev(x, z - d));
      const hU = j <= n - w ? hA[q + w * n1] : Math.fround(terDrawnElev(x, z + d));
      const dx = (hR - hL) / (2 * d) * kSlope, dz = (hU - hD) / (2 * d) * kSlope;
      const sl = Math.sqrt(dx * dx + dz * dz);
      // the forest rule always gets the SHARED slope: the fine ring already measured
      // exactly that (w·cell = TER_SLOPE_D, kSlope 1) unless a tap fell on the drawn
      // foreshore (never above +4); there, and on the coarse ring, it is measured here
      const fs = d === TER_SLOPE_D && kSlope === 1 && Math.min(hL, hR, hD, hU) > 4 ? sl : terSlopeAt(x, z);
      terGround(x, z, e, sl, dx, dz, fs);
      tc.m[m4] = Math.round(255 * clamp01(NAT_G[5]));
      tc.m[m4 + 1] = Math.round(255 * clamp01(NAT_G[6]));
      tc.m[m4 + 2] = Math.round(255 * clamp01(NAT_G[7]));
      tc.m[m4 + 3] = Math.round(255 * clamp01(terHorizon(x, e, z)));
      tc.c[c7] = NAT_G[0]; tc.c[c7 + 1] = NAT_G[1]; tc.c[c7 + 2] = NAT_G[2];
      tc.c[c7 + 3] = NAT_G[3]; tc.c[c7 + 4] = NAT_G[4];
      // the SMOOTH surface's slope, the shader's normal (land.js landMaterial): one cell
      // each way, so it follows the facets it smooths
      if (w === 1) { tc.c[c7 + 5] = dx / kSlope; tc.c[c7 + 6] = dz / kSlope; }
      else {
        const gL = i >= 1 ? hA[q - 1] : Math.fround(terDrawnElev(x - cell, z));
        const gR = i <= n - 1 ? hA[q + 1] : Math.fround(terDrawnElev(x + cell, z));
        const gD = j >= 1 ? hA[q - n1] : Math.fround(terDrawnElev(x, z - cell));
        const gU = j <= n - 1 ? hA[q + n1] : Math.fround(terDrawnElev(x, z + cell));
        tc.c[c7 + 5] = (gR - gL) / (2 * cell); tc.c[c7 + 6] = (gU - gD) / (2 * cell);
      }
      tc.ok[s] = 1;
    }
    const k3 = (v0 + q) * 3, k4 = (v0 + q) * 4;
    col[k3] = tc.c[c7]; col[k3 + 1] = tc.c[c7 + 1]; col[k3 + 2] = tc.c[c7 + 2];
    nat[k4] = tc.c[c7 + 3]; nat[k4 + 1] = tc.c[c7 + 4];
    nat[k4 + 2] = tc.c[c7 + 5]; nat[k4 + 3] = tc.c[c7 + 6];
    mat[k4] = tc.m[m4]; mat[k4 + 1] = tc.m[m4 + 1]; mat[k4 + 2] = tc.m[m4 + 2]; mat[k4 + 3] = tc.m[m4 + 3];
  }
}

/**
 * THE diagonal rule, for the mesh and for everything that must agree with it: true
 * when quad (a b / c d, row-major vertex ids into terPosA) is split along b–c, false
 * for the a–d split. Classic always splits a–d (the fixed a,c,d / a,d,b index).
 * Reads the CURRENT terPosA, so it answers for the mesh as it is drawn right now.
 */
function terSplitBC(a, b, c, d) {
  return NATURE && terSplitIn(terPosA, a, b, c, d);
}
/** terSplitBC on any copy of the rings' positions (the staging twin builds from its own). */
function terSplitIn(P, a, b, c, d) {
  // Only a DECISIVE preference flips the diagonal. A wall running near a lattice axis
  // has both diagonals equally far off its contour, so the bare comparison flipped on
  // noise from quad to quad — and flat-shaded, that alternation was the harlequin of
  // light and dark teeth along every canyon wall and rim. A clear crest or gully
  // (one pair of corners much more alike) still gets its edge.
  const ad = Math.abs(P[a * 3 + 1] - P[d * 3 + 1]), bc = Math.abs(P[b * 3 + 1] - P[c * 3 + 1]);
  return ad > bc * 1.6 + 1.5;
}

/** One quad (a b / c d, row-major) into the index at w; returns the next w. */
function terQuad(P, ix, w, a, b, c, d) {
  if (!terSplitIn(P, a, b, c, d)) {
    ix[w] = a; ix[w + 1] = c; ix[w + 2] = d; ix[w + 3] = a; ix[w + 4] = d; ix[w + 5] = b;
  } else {                                       // same winding, other diagonal
    ix[w] = a; ix[w + 1] = c; ix[w + 2] = b; ix[w + 3] = b; ix[w + 4] = c; ix[w + 5] = d;
  }
  return w + 6;
}
/**
 * Pick each quad's diagonal from its heights: split along the pair of corners that
 * are most alike. A crest or a gully running corner-to-corner then becomes a real
 * EDGE of the mesh instead of being cut across, which is what makes a ridgeline read
 * as a ridgeline — and it breaks up the uniform split that, flat-shaded on a regular
 * grid, lit the land as rows of identical stair-stepped facets. The choice depends
 * only on the four drawn heights, which are world-anchored everywhere except the
 * stitched seam rows and the sunk rim — so an interior quad never flips when the grid
 * snaps; cell edges are untouched, so the seam stitch is exactly as before. ~13k quads,
 * only on a rebuild, written in place into the existing index (no allocation). The
 * rule itself is terSplitBC(): the river sheet and terRenderedY() read it too.
 * Writes GPU copy S's index from S's own positions.
 */
function terTriangulate(S) {
  const ix = S.idx, P = S.pos;
  let w = 0;
  for (let j = 0; j < TER_NI; j++) for (let i = 0; i < TER_NI; i++) {
    const a = j * (TER_NI + 1) + i;
    w = terQuad(P, ix, w, a, a + 1, a + TER_NI + 1, a + TER_NI + 2);
  }
  for (let j = 0; j < TER_NO; j++) for (let i = 0; i < TER_NO; i++) {
    if (i >= TER_HOLE0 && i <= TER_HOLE1 && j >= TER_HOLE0 && j <= TER_HOLE1) continue;
    const a = TER_VI + j * (TER_NO + 1) + i;
    w = terQuad(P, ix, w, a, a + 1, a + TER_NO + 1, a + TER_NO + 2);
  }
}

/** Fill GPU copy S with the NATURE clipmap around (ox, oz): same rings, same stitch,
 *  cached refill. Touches neither the drawn mesh nor terPosA. */
function terFillN(S, ox, oz) {
  const NI1 = TER_NI1, NO1 = TER_NO1, P = S.pos;
  const gx1 = Math.round(ox / TER_CC) - (TER_NO >> 1), gz1 = Math.round(oz / TER_CC) - (TER_NO >> 1);
  tcFill(tcO, NO1, TER_CC, gx1, gz1, terHO);
  tcPaint(tcO, NO1, TER_CC, gx1, gz1, terHO, TER_VI, TER_SLOPE_O, 1, S);
  for (let q = 0; q < TER_VO; q++) {
    // same rim fade as the classic ring: on the written y only, never the banding
    const k3 = (TER_VI + q) * 3, e = terHO[q];
    const cheb = Math.max(Math.abs(P[k3]), Math.abs(P[k3 + 2])) / TER_R;
    const f = 1 - smoothstep(TER_FADE0, 0.995, cheb);
    P[k3 + 1] = f < 1 ? -TER_DEEP + (e + TER_DEEP) * f : e;
  }
  const gx0 = Math.round(ox / TER_C) - (TER_NI >> 1), gz0 = Math.round(oz / TER_C) - (TER_NI >> 1);
  tcFill(tcF, NI1, TER_C, gx0, gz0, terHI);
  tcPaint(tcF, NI1, TER_C, gx0, gz0, terHI, 0, 1, 2, S);   // colour from the RAW heights…
  // …then the classic stitch (see terBuild): boundary vertices onto the coarse edge
  for (let s = 0; s < NI1; s++) {
    const s0 = Math.floor(s / TER_K) * TER_K, s1 = Math.min(s0 + TER_K, TER_NI), u = (s - s0) / TER_K;
    terHI[s] = lerp(terHI[s0], terHI[s1], u);
    const b = TER_NI * NI1;
    terHI[b + s] = lerp(terHI[b + s0], terHI[b + s1], u);
    terHI[s * NI1] = lerp(terHI[s0 * NI1], terHI[s1 * NI1], u);
    terHI[s * NI1 + TER_NI] = lerp(terHI[s0 * NI1 + TER_NI], terHI[s1 * NI1 + TER_NI], u);
  }
  for (let q = 0; q < TER_VI; q++) P[q * 3 + 1] = terHI[q];
  terTriangulate(S);
  S.ox = ox; S.oz = oz; S.up = 0;
}
/** GPU copy S's k-th buffer: position, colour, aNat, aMat, index. */
function terBuf(S, k) {
  const A = S.geo.attributes;
  return k === 0 ? A.position : k === 1 ? A.color : k === 2 ? A.aNat : k === 3 ? A.aMat : S.geo.index;
}
// The staging sends the five buffers in pieces of at most this many bytes, one piece a
// frame: about what the ocean already streams every frame, so a staging frame costs no
// more than an ordinary one. (~750 KB → 10 pieces.)
const TER_STAGE_PIECE = 96 * 1024;
const TER_PIECES = [];                   // [buffer, first element, element count]
function terPieces(S) {
  if (TER_PIECES.length) return TER_PIECES;
  for (let k = 0; k < 5; k++) {
    const a = terBuf(S, k).array, n = a.length, step = Math.floor(TER_STAGE_PIECE / a.BYTES_PER_ELEMENT);
    for (let i = 0; i < n; i += step) TER_PIECES.push([k, i, Math.min(step, n - i)]);
  }
  return TER_PIECES;
}
/** Send piece i of GPU copy S (uploaded by the next render that draws S's mesh). */
function terSend(S, i) {
  const pc = terPieces(S)[i], b = terBuf(S, pc[0]);
  b.addUpdateRange(pc[1], pc[2]);
  b.needsUpdate = true;
}

// re-snaps by how much of the swapped-in twin was already on the GPU (?dev=1: __DEV.terStage)
const TER_STAGE_STATS = { ready: 0, partial: 0, miss: 0 };
/** terBuild for the NATURE clipmap: swap in the staged twin (filling it first on a miss). */
function terBuildN(ox, oz) {
  const S = terStg, n = terPieces(S).length;
  if (S.ox !== ox || S.oz !== oz) { terFillN(S, ox, oz); TER_STAGE_STATS.miss++; }
  else TER_STAGE_STATS[S.up < n ? 'partial' : 'ready']++;
  // whatever the staging has not sent yet goes in this frame (a miss, a teleport, boot)
  for (; S.up < n; S.up++) terSend(S, S.up);
  terStg = terCur; terCur = S;
  terMesh.geometry = S.geo; terStage.geometry = terStg.geo;
  S.geo.setDrawRange(0, Infinity); terStg.geo.setDrawRange(0, 0);
  _terOX = ox; _terOZ = oz;
  terMesh.position.set(ox, 0, oz);
  terPosA.set(S.pos);
}

/**
 * One frame of staging: aim the twin at the origin the NEXT re-snap will pick, fill it
 * (one frame, ~0.5 ms of CPU), then send one piece of its buffers per frame.
 * (px, pz) / (vx, vz): the jet's position and velocity — the terrain follows the jet.
 */
const TER_STAGE_REFILL = 10;             // frames between two fills of the twin (a dither guard)
function terStageStep(px, pz, vx, vz) {
  // the snap moves an axis when round(p / TER_CC) changes: the half-cell boundary ahead
  const cx = _terOX / TER_CC, cz = _terOZ / TER_CC;
  const tx = vx > 1e-3 ? ((cx + 0.5) * TER_CC - px) / vx : vx < -1e-3 ? ((cx - 0.5) * TER_CC - px) / vx : 1e9;
  const tz = vz > 1e-3 ? ((cz + 0.5) * TER_CC - pz) / vz : vz < -1e-3 ? ((cz - 0.5) * TER_CC - pz) / vz : 1e9;
  if (tx >= 1e9 && tz >= 1e9) return;
  // the axis crossed first (both, when they cross within a few frames of each other)
  const both = Math.abs(tx - tz) < 0.03;
  const nx = _terOX + (tx <= tz || both ? Math.sign(vx) * TER_CC : 0);
  const nz = _terOZ + (tz <= tx || both ? Math.sign(vz) * TER_CC : 0);
  const S = terStg;
  if (S.ox !== nx || S.oz !== nz) {
    if (G.frame - S.fillF < TER_STAGE_REFILL) return;
    S.fillF = G.frame;
    terFillN(S, nx, nz);
    return;
  }
  if (S.up < terPieces(S).length) terSend(S, S.up++);
}

// ─────────────────────── the rendered surface + the shared slope ───────────────────────
// Anything that has to sit ON the land the player sees (trees, the river sheet) reads
// these, never terrainElev(): the clipmap's facets cut tens of units off a ridge, the
// seam rows are stitched onto the coarse edge, the rim sinks into the haze, and each
// quad picks its own diagonal. One implementation, so none of that can drift.

/**
 * Height of the RENDERED mainland mesh at a world point: the ring that covers it, the
 * triangle of that quad (with the diagonal terSplitBC chose) and its plane, read from
 * the live vertex buffer — stitch and rim fade included. -1e9 outside both rings.
 * Valid for the clipmap as last built (it follows _terOX/_terOZ).
 */
function terRenderedY(x, z) {
  let n1, q, fx, fz;
  const fi = (x - _terOX) / TER_C + TER_NI * 0.5, fj = (z - _terOZ) / TER_C + TER_NI * 0.5;
  if (fi >= 0 && fj >= 0 && fi < TER_NI && fj < TER_NI) {
    const i = Math.floor(fi), j = Math.floor(fj);
    n1 = TER_NI + 1; q = j * n1 + i; fx = fi - i; fz = fj - j;
  } else {
    const gi = (x - _terOX) / TER_CC + TER_NO * 0.5, gj = (z - _terOZ) / TER_CC + TER_NO * 0.5;
    if (!(gi >= 0 && gj >= 0 && gi < TER_NO && gj < TER_NO)) return -1e9;
    const i = Math.floor(gi), j = Math.floor(gj);
    n1 = TER_NO + 1; q = TER_VI + j * n1 + i; fx = gi - i; fz = gj - j;
  }
  const a = q, b = q + 1, c = q + n1, d = q + n1 + 1, P = terPosA;
  const ya = P[a * 3 + 1], yb = P[b * 3 + 1], yc = P[c * 3 + 1], yd = P[d * 3 + 1];
  if (terSplitBC(a, b, c, d)) {                  // triangles a,c,b and b,c,d
    return fx + fz <= 1 ? ya + fx * (yb - ya) + fz * (yc - ya)
                        : yd + (1 - fx) * (yc - yd) + (1 - fz) * (yb - yd);
  }
  return fx <= fz ? ya + fx * (yd - yc) + fz * (yc - ya)      // a,c,d
                  : ya + fx * (yb - ya) + fz * (yd - yb);     // a,d,b
}

// FOREST SLOPE: the one slope the biome rule (nature.js forestDensity) is fed on the
// mainland, by the ground painter and by the tree planter alike. A central difference
// of the field over TER_SLOPE_D each way — the fine ring's own colour baseline, so the
// fine ring paints with exactly this number (its taps are float32 like the cache's).
const TER_SLOPE_D = 2 * TER_C;
function terSlopeAt(x, z) {
  const d = TER_SLOPE_D;
  const dx = (Math.fround(terrainElev(x + d, z)) - Math.fround(terrainElev(x - d, z))) / (2 * d);
  const dz = (Math.fround(terrainElev(x, z + d)) - Math.fround(terrainElev(x, z - d))) / (2 * d);
  return Math.sqrt(dx * dx + dz * dz);
}

// ─────────────────────── consequences ───────────────────────
// The whole point of §12: the ground is now lethal, but the jet is EASY TO FLY and
// HARD TO CRASH. Three things make that true at once:
//
//  • The soft altitude envelope FLIGHT already owns becomes GROUND-RELATIVE — this
//    system writes p.altFloor from the terrain a second ahead, so the nose lifts
//    over a ridge on its own. Step 2 built altFloor for exactly this and asked
//    later steps to retune it rather than edit the envelope; nothing in FLIGHT moved.
//  • A graze is a SCRAPE, not a death: contact drains the hull per second and the
//    jet skips along the surface while the envelope hauls it back up. Only a real
//    impact — more than TER_PEN_KILL of ground swallowed in one frame, i.e. flying
//    into a cliff face — destroys it.
//  • PULL UP is PREDICTIVE. It samples the field along the flight vector out to
//    430 units (2.6 s at cruise, 1.6 s on the burner), so the warning and the tone
//    arrive while there is still time to do something.
// ══════════════════════════════════════════════════════════════
const TER_FLOOR0 = 20;       // envelope floor over open water (step 1 had a flat 12)
const TER_CLEAR = 26;        // …and how far above the rock the envelope holds you
const TER_PUSH = 40;         // how far a committed nose-down drops that floor
const TER_PUSH_K = 0.5;      // …and how slowly it earns it (τ ≈ 2 s, then squared)
const TER_HIT = 3.2;         // belly clearance under p.root
const TER_PEN_KILL = 24;     // ground swallowed in ONE frame that means "cliff face"
const TER_SCRAPE_DPS = 34;   // hull/second while dragging along the ground
const TER_SCRAPE_MIN = 9;    // …and the minimum a single touch costs
const TER_WARN = 28;         // predicted clearance that lights PULL UP
const TER_WARN_BEEP = 0.62;  // s between warning tones
const WARN_TER = 'PULL UP';  // second of HUD_WARN_MAX=2 lines (step 8 owns the first)
// [0..2] also set the envelope floor; every entry feeds the PULL UP scan. Near
// samples only for the floor, or a peak 400 units away would fly you over a canyon
// you were deliberately threading.
const TER_SCAN = [0, 48, 108, 190, 300, 430];
const TER_FLOOR_N = 3;
const TER_LOW_AGL = 60;      // "low" for the bonus
const TER_LOW_SPD = 108;     // …and "fast" (cruise is 90, burner 165)
const TER_LOW_SIDE = 110;    // how far out to look for canyon walls
const TER_LOW_TICK = 1.0;    // s per award
const TER_LOW_GRACE = 0.55;  // s the streak survives a brief pop over the AGL ceiling
const TER_LOW_PTS = 150;
const TER_E_CLEAR = 18, TER_B_CLEAR = 46;   // bandits / bomber vs the rock

// own scratch: orders 20/32 hold _v1.._v6 and the world section holds _wl1.._wl3
const _tv1 = new THREE.Vector3(), _tv2 = new THREE.Vector3();
let _terWarnT = 0, _terHurtT = 0, _terFxT = 0, _terPush = 0;
let _lowOn = false, _lowT = 0, _lowTotal = 0, _lowConfirm = 0, _lowGrace = 0;

/** Whatever is solid at a world point: rock, island, or the sea surface itself. */
function terSolidAt(x, z, t) {
  const g = groundHeightAt(x, z), w = seaHeight(x, z, t);
  return g > w ? g : w;
}

registerSystem('terrain', 34, (dt, t, rdt) => {
  const p = G.player, pos = p.root.position;
  // follow the jet in whole coarse cells — snapping is what keeps the facets still
  const ox = Math.round(pos.x / TER_CC) * TER_CC, oz = Math.round(pos.z / TER_CC) * TER_CC;
  if (ox !== _terOX || oz !== _terOZ) terBuild(ox, oz);
  if (NATURE) terStageStep(pos.x, pos.z, p.vel.x, p.vel.z);

  // ── one predictive scan drives the envelope, the warning and the bonus ──
  // It follows the TURN ARC, not a straight ray: bank is the only way this jet
  // turns, so a straight-ahead probe in a hard bank looks at ground the jet will
  // never reach — which is how a sloppy pilot kept flying into hillsides the assist
  // had already cleared. Same yaw rate FLIGHT uses, integrated segment by segment.
  p.forward(_tv1);
  const fy = _tv1.y, chz = Math.sqrt(Math.max(0, 1 - fy * fy));
  const yawRate = -Math.sin(p.bank) * TURN_RATE, invSpd = 1 / Math.max(p.speed, 1);
  let yaw = p.root.rotation.y, sx = pos.x, sy = pos.y, sz = pos.z, prevD = 0;
  let floorG = 0, minClearNear = 1e9;
  for (let i = 0; i < TER_SCAN.length; i++) {
    const seg = TER_SCAN[i] - prevD;
    prevD = TER_SCAN[i];
    if (seg > 0) {
      const half = yawRate * seg * invSpd * 0.5;
      yaw += half;                                    // mid-segment heading
      sx -= Math.sin(yaw) * chz * seg;
      sz -= Math.cos(yaw) * chz * seg;
      sy += fy * seg;
      yaw += half;
    }
    const g = groundHeightAt(sx, sz);
    const clear = sy - terSolidAt(sx, sz, t);
    // a NEAR minimum over the first four samples (0/48/108/190). The warning used
    // to fire off the 300/430 probes, which the envelope never reacts to: the game
    // shouted continuously about ridges it was already flying over for you, which is
    // exactly how a player learns to ignore the one warning that matters.
    if (i <= TER_FLOOR_N && clear < minClearNear) minClearNear = clear;
    if (i < TER_FLOOR_N && g > floorG) floorG = g;
  }
  // Ground-relative envelope: over water this is step 1's flat floor, over land it rides
  // the rock, so hands off the stick the jet flies itself over a mountain range — then
  // YIELDS TO A COMMITTED DIVE, which is the whole "easy to fly, hard to crash" deal.
  // Two things that look wrong and are not: the floor must go BELOW the surface (the
  // envelope settles ~10 units above whatever floor it is handed, so ground+2 still
  // cannot make contact), and the override ramps and is then SQUARED, so it takes a few
  // seconds of held stick to earn — on stick position alone, twitchy input wrote the
  // hull off inside four minutes.
  _terPush = damp(_terPush, clamp01((-INPUT.pitch - 0.62) / 0.38), TER_PUSH_K, dt);
  p.altFloor = (floorG > 0 ? floorG + TER_CLEAR : TER_FLOOR0)
    - _terPush * _terPush * TER_PUSH;

  // …and the catapult is exempt: step 13 flies the jet 20 units over the swell with
  // the player's hands off the stick, so a PULL UP banner there is the game shouting
  // at someone who cannot answer it.
  const live = (G.state === 'playing' || G.state === 'launch') && late._catPhase !== 2;
  if (!live) {
    if (_lowOn) { _lowOn = false; _lowT = 0; _lowTotal = 0; _lowGrace = 0; }
    _lowConfirm = 0;
    if (typeof late.HUD !== 'undefined') late.HUD.setWarning(WARN_TER, false);
    return;
  }

  // ── PULL UP: predictive, with its own tone. Latched by exact text, so step 8's
  //    MISSILE banner stacks with it instead of fighting over the line. ──
  const warn = minClearNear < TER_WARN;
  if (typeof late.HUD !== 'undefined') late.HUD.setWarning(WARN_TER, warn);
  if (warn) {
    _terWarnT -= rdt;
    if (_terWarnT <= 0) {
      _terWarnT = TER_WARN_BEEP;
      if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('pullup');
    }
  } else _terWarnT = 0;

  // ── contact ──
  // not terSolidAt(): the branch below needs to know WHICH of the two won (spray vs
  // soot, water vs terrain as the cause of death), and that is exactly the comparison
  const gh = groundHeightAt(pos.x, pos.z), wh = seaHeight(pos.x, pos.z, t);
  const solid = gh > wh ? gh : wh;
  const pen = solid + TER_HIT - pos.y;
  if (pen > 0) {
    const water = gh <= wh;
    _tv2.set(pos.x, solid, pos.z);
    // pen alone can only ever reach ONE frame of relative motion, because the graze
    // branch snaps y back to the surface every contact frame — so it needs a >20-unit
    // rise inside one frame's horizontal travel, which only a canyon wall gives. A
    // committed dive into the sea therefore just water-skied. The closing rate counts
    // too: 55 u/s is well clear of the ~48 u/s the low-altitude envelope can produce
    // on its own, so an assisted skim can never trip it.
    const sink = p.speed * Math.max(0, -Math.sin(p.climb));
    if (pen > TER_PEN_KILL || (_terHurtT === 0 && sink > 55)) {
      // a cliff face, or a dive straight in: the jet is gone
      late.FX.explosion(_tv2, 1.7, { water });
      late.FX.shake(1.0);
      late.FX.flash(water ? '#a8e4ff' : '#ffb070', 0.75);
      if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play(water ? 'diveSea' : 'diveLand');
      late.damagePlayer(G.maxHealth * 2, water ? 'water' : 'terrain');
    } else {
      // a graze: skip along the surface, bleed hull, and let the envelope save you
      pos.y = solid + TER_HIT;
      p.root.updateMatrixWorld(true);          // orders 40+ read this matrix
      const first = _terHurtT === 0;
      _terHurtT += dt;
      // The drain scales with how much ground is actually being swallowed, so the
      // IMPACT costs and the drag afterwards is cheap. At a flat rate, a 1.5 s skip
      // across the swell cost 50 hull and reading it as "carelessness" was a stretch.
      const step = TER_SCRAPE_DPS * (0.30 + 0.70 * clamp01(pen / TER_PEN_KILL)) * dt;
      late.damagePlayer(first ? Math.max(step, TER_SCRAPE_MIN) : step,
        water ? 'water' : 'terrain');
      late.FX.shake(0.10 + 0.35 * clamp01(pen / TER_PEN_KILL));
      _terFxT -= rdt;
      if (_terFxT <= 0) {
        _terFxT = 0.07;
        late.FX.explosion(_tv2, water ? 0.42 : 0.34, { water });
        if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('hit');
      }
    }
  } else _terHurtT = 0;

  // ── LOW ALTITUDE BONUS: low, fast, and walls or rock under you ──
  const agl = pos.y - solid;
  let walls = 0;
  if (agl < TER_LOW_AGL && p.speed > TER_LOW_SPD) {
    const rx = -_tv1.z, rz = _tv1.x;                 // flight vector, rotated 90°
    const rl = Math.sqrt(rx * rx + rz * rz) || 1;
    const wx = (rx / rl) * TER_LOW_SIDE, wz = (rz / rl) * TER_LOW_SIDE;
    walls = Math.max(groundHeightAt(pos.x + wx, pos.z + wz),
      groundHeightAt(pos.x - wx, pos.z - wz));
  }
  const lowGood = agl > 0 && agl < TER_LOW_AGL && p.speed > TER_LOW_SPD
    && (gh > 2 || walls > pos.y - 6);
  // a 0.35 s confirm stops a single bounce over a ridge from opening a streak
  if (lowGood) _lowConfirm = Math.min(_lowConfirm + dt, 1); else _lowConfirm = 0;
  if (_lowConfirm >= 0.35 && !_lowOn) {
    _lowOn = true; _lowTotal = 0;
    // the FIRST tick is already most of the way in, so the banner pays almost at once
    // instead of promising points a real canyon run never gets to collect
    _lowT = TER_LOW_TICK * 0.72;
    if (typeof late.HUD !== 'undefined') late.HUD.toast('LOW ALTITUDE BONUS');
  }
  // …and GRACE, not a hard close: a brief excursion over 60 units of AGL used to zero
  // the whole streak, and measured over 20 s of canyon flying the streak never once
  // survived long enough to award anything.
  if (_lowOn && !lowGood) _lowGrace += rdt; else _lowGrace = 0;
  if (_lowOn && (lowGood || _lowGrace < TER_LOW_GRACE)) {
    if (lowGood) _lowT += dt;
    if (_lowT >= TER_LOW_TICK) {
      _lowT -= TER_LOW_TICK;
      // faster and lower pays more, capped so it cannot become the main income
      const mult = 1 + clamp01((TER_LOW_AGL - agl) / TER_LOW_AGL) * 0.8
                     + clamp01((p.speed - TER_LOW_SPD) / 55) * 0.6;
      const pts = Math.round(TER_LOW_PTS * mult / 10) * 10;
      _lowTotal += pts;
      // from the seat a 34-unit anchor is overflown in ~0.15 s; lead it by the closure
      // rate in cockpit. Chase is untouched: _ckOn is false there, so this is still 34.
      _tv2.copy(pos).addScaledVector(_tv1, _ckOn ? 34 + G.player.speed * 0.8 : 34); _tv2.y += 11;
      late.addScore(pts, _tv2);
      if (typeof late.SFX !== 'undefined' && late.SFX.play) late.SFX.play('uiClick');
    }
  } else if (_lowOn && !lowGood) {
    _lowOn = false; _lowT = 0;
    if (_lowTotal > 0 && typeof late.HUD !== 'undefined')
      late.HUD.toast('LOW ALTITUDE  +' + _lowTotal);
    _lowTotal = 0;
  }

  // ── keep the AI out of the rock. A hard clamp, not a force: an enemy that wants
  //    to be lower just slides along the ridge instead of oscillating through it. ──
  for (let i = 0; i < G.enemies.length; i++) {
    const e = G.enemies[i];
    if (!e.alive) continue;
    const g = groundHeightAt(e.root.position.x, e.root.position.z) + TER_E_CLEAR;
    if (e.root.position.y < g) e.root.position.y = g;
  }
  if (G.boss && !G.boss.dying && G.boss.root) {
    const b = G.boss.root.position;
    const g = groundHeightAt(b.x, b.z) + TER_B_CLEAR;
    if (b.y < g) b.y = g;
  }
}, { always: true });

// ── build the field around the spawn before frame 1, then let islRecycle see it
//    (a buried island is a wasted island, and half-buried is worse) ──
terBuild(Math.round(G.player.root.position.x / TER_CC) * TER_CC,
  Math.round(G.player.root.position.z / TER_CC) * TER_CC);
_terLive = true;

// dev: a headless frame is always t≈0 at the spawn, which is deliberately 2400
// units of open water — so the only way to photograph the mainland is to be put
// there. ?ter=canyon threads the gorge low and fast, ?ter=ridge frames a summit,
// ?ter=coast sits off a shoreline. ?lowalt=1 arms the bonus for the same frame.
{
  const MODE = QS.get('ter') || '';
  if (MODE) {
    const p = G.player, pos = p.root.position;
    let bx = 0, bz = 0, bs = -1e9, bh = 0;
    // coarse spiral search: the field is a pure function, so this is just maths
    for (let n = 0; n < 4200; n++) {
      const a = n * 2.39996, r = 260 + Math.sqrt(n / 4200) * 6400;
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      const h = terrainHeightAt(x, z);
      let s;
      if (MODE === 'ridge') s = h;
      else if (MODE === 'coast') s = h > 0 ? -1e9 : -Math.abs(terrainElev(x, z) + 6) - r * 0.004;
      else if (h > 2 && h < 26 && terGorge(x, z) > 0.92) {
        // a gorge needs walls on BOTH sides, so score the SECOND highest of the
        // four cardinal walls — the single-max version happily picked open plains
        const w0 = groundHeightAt(x + 190, z), w1 = groundHeightAt(x - 190, z);
        const w2 = groundHeightAt(x, z + 190), w3 = groundHeightAt(x, z - 190);
        const lo = Math.min(Math.max(w0, w1), Math.max(w2, w3));
        s = lo - r * 0.004;
      } else s = -1e9;
      if (s > bs) { bs = s; bx = x; bz = z; bh = h; }
    }
    // pick the heading that keeps the ground lowest ahead (down the gorge / clear
    // of the summit), then place the jet on it
    let ba = 0, bc = 1e9;
    for (let k = 0; k < 32; k++) {
      const a = (k / 32) * Math.PI * 2;
      const dx = Math.sin(a), dz = Math.cos(a);
      let sum = 0;
      for (let d = 90; d <= 540; d += 90) sum += groundHeightAt(bx + dx * d, bz + dz * d);
      if (MODE === 'ridge') sum = -sum;                  // …or straight at it
      if (sum < bc) { bc = sum; ba = a; }
    }
    const dx = Math.sin(ba), dz = Math.cos(ba);
    if (MODE === 'ridge') { bx -= dx * 640; bz -= dz * 640; }
    pos.set(bx, MODE === 'ridge' ? bh * 0.72 + 60 : bh + 26, bz);
    p.root.rotation.set(0, Math.atan2(-dx, -dz), 0);
    p.speed = p.boostSpeed * 0.72;      // over TER_LOW_SPD, short of a streak storm
    terBuild(Math.round(pos.x / TER_CC) * TER_CC, Math.round(pos.z / TER_CC) * TER_CC);
    // the world was seeded around the spawn; bring it along
    for (let i = 0; i < CLD_N; i++) cldRecycle(i, ba + Math.PI, true);
    for (let n = 0; n < ISL_N; n++) islRecycle(n, ba + Math.PI, ISL_SPAWN0, ISL_SPAWN1, true);
    if (NATURE) islPaintStep(1e9);
    islCull(); cldDraw(0);
    // seatCamera() already ran at the origin; rdt=10 makes the chase cam's
    // exponential damping an exact snap, so frame 1 is framed correctly
    p.root.updateMatrixWorld(true);
    for (let i = 0; i < SYSTEMS.length; i++)
      if (SYSTEMS[i].name === 'camera' || SYSTEMS[i].name === 'sky') SYSTEMS[i].update(0, 0, 10);
  }
  if (QS.get('lowalt') === '1') { _lowT = TER_LOW_TICK - 0.02; _lowConfirm = 0.34; }
}

export {
  TER_C,
  TER_CC,
  TER_CFLOOR,
  TER_FADE0,
  TER_HOLE0,
  TER_HOLE1,
  TER_K,
  TER_LOW_AGL,
  TER_LOW_GRACE,
  TER_LOW_PTS,
  TER_LOW_SPD,
  TER_NI,
  TER_NO,
  TER_PEN_KILL,
  TER_PUSH,
  TER_R,
  TER_STAGE_STATS,
  TER_WARN,
  WARN_TER,
  _terOX,
  _terOZ,
  groundHeightAt,
  terBuild,
  terCut,
  terDrawnElev,
  terGorge,
  terHorizon,
  terMesh,
  terPosA,
  terRenderedY,
  terSlopeAt,
  terShoreGLSL,
  terSolidAt,
  terSplitBC,
  terrainElev,
  terrainHeightAt,
};
