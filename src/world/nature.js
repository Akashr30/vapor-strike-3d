// VAPOR STRIKE — src/world/nature.js

import { QS } from '../core/boot.js';

// ══════════════════════════════════════════════════════════════
// SECTION: NATURE — the switch and the shared maths for the living-world layer
// (forests, rivers, snow, finer mountains, birds).
//
// On by default; ?nature=0 restores the classic look EXACTLY (same pixels, same
// state). The layer is VISUAL ONLY: nothing in it is solid, and it never feeds
// groundHeightAt / terrainElev / islandHeightAt — so gameplay is identical either
// way, and multiplayer pilots with different settings still share one world.
//
// Two rules every nature module follows:
//  1. NEVER call Math.random(). The game's random stream drives enemy spawns and
//     island shapes; one extra draw would shift it and single-player would play
//     differently. Use natHash / natNoise / natRng below — pure and deterministic.
//  2. Gate on NATURE, and when it is false do not create, add or change anything.
//  3. Build THREE objects only at boot and only inside natQuiet() (below) — their
//     uuids are Math.random() draws too.
//  4. Stand things on the RENDERED ground, not the height field: terrain.js
//     terRenderedY() / world.js islRenderedY() are the mesh the player sees. Biome
//     maths (forestDensity) take their slope from terSlopeAt() / islSlopeAt(), the
//     same samplers the ground painter uses, so a forest stands on forest floor.
// ══════════════════════════════════════════════════════════════
const NATURE = QS.get('nature') !== '0';
if (NATURE) document.body.classList.add('real');      // (the page's own overlay: see body.real in the template)

/** 0..1 hash of an integer lattice point (+ a salt to decorrelate uses). */
function natHash(ix, iz, salt = 0) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(salt | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth 2-D value noise, 0..1, one octave on the unit lattice. */
function natNoise(x, z, salt = 0) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = natHash(ix, iz, salt), b = natHash(ix + 1, iz, salt);
  const c = natHash(ix, iz + 1, salt), d = natHash(ix + 1, iz + 1, salt);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** A seeded generator (mulberry32) for code that wants a stream, not a field. */
function natRng(seed) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Run fn() with Math.random pointed at a private natRng(seed) stream, and put the
 * game's own generator back afterwards whatever happens (finally). This is the ONE
 * place a nature module may build THREE objects: three r160's generateUUID() draws
 * Math.random() four times for every Object3D / Material / BufferGeometry / Texture
 * (eight for a Texture, whose Source has its own uuid), and the game's stream drives
 * enemy spawns and island shapes — one stray mesh would make single-player play
 * differently. Build everything at boot inside this; never construct THREE objects
 * at run time (refill, rebuild, recycle, first frame) in a nature module at all.
 * Each module passes its own seed, so their uuids never depend on load order.
 */
function natQuiet(fn, seed) {
  const keep = Math.random;
  Math.random = natRng(seed);
  try { return fn(); } finally { Math.random = keep; }
}

// ── the one biome rule that both the forests and the ground colour read, so a
//    forest always stands on forest-floor ground and never on a painted meadow ──
// Elevation bands (world units above sea level; the mainland tops out near 300):
//   below ~6        beach / waterline — no trees
//   6 … 150         forest zone, broken into stands and clearings by noise
//   150 … 190       thinning alpine scrub (the tree line)
//   above ~190      bare rock and snow
const FOREST_E0 = 6, FOREST_E1 = 150, TREELINE = 190;

/**
 * natNoise on ROTATED axes, turned by (c, sn) = (cos, sin) of its own angle and
 * scaled by `s` world units. Value noise keeps its lattice's axis-aligned squares and
 * any threshold sharpens them — a forest edge drawn from it reads as a field boundary
 * from altitude. A turned lattice per octave stops the squares ever lining up.
 */
function natNoiseRot(x, z, s, c, sn, salt) {
  return natNoise((x * c - z * sn) / s, (x * sn + z * c) / s, salt);
}

/**
 * 0..1 forest cover at a world point, given its ground elevation `e` and slope
 * (rise/run). Steep faces and the waterline stay bare; above FOREST_E1 the cover
 * thins out to nothing at TREELINE.
 * `slope` must come from the SHARED samplers — terrain.js terSlopeAt() on the
 * mainland, world.js islSlopeAt() on an island — never from a local measure: the
 * ground painter and the tree planter both call this, and two baselines would put
 * stands on meadow and forest floor under bare ground.
 *
 * STANDS: a domain-warped noise, three octaves on turned lattices (~640 / ~210 / ~80
 * units), thresholded into wide cores that sit at 1 — the floor under them is all
 * forest floor and the planter packs them — with soft, ragged margins. The warp
 * (~±110 units, itself ~280 units across) bends every edge, so no stand keeps the
 * lattice's squares or a straight side.
 */
function forestDensity(x, z, e, slope) {
  if (e < FOREST_E0 || e > TREELINE) return 0;
  const steep = slope > 0.9 ? 0 : slope < 0.45 ? 1 : (0.9 - slope) / 0.45;
  if (steep <= 0) return 0;
  const lo = Math.min(1, (e - FOREST_E0) / 8);
  const hi = e < FOREST_E1 ? 1 : 1 - (e - FOREST_E1) / (TREELINE - FOREST_E1);
  const wx = x + (natNoiseRot(x, z, 280, 0.799, 0.602, 13) - 0.5) * 220;
  const wz = z + (natNoiseRot(x, z, 280, -0.391, 0.920, 17) - 0.5) * 220;
  const n = 0.56 * natNoiseRot(wx, wz, 640, 0.940, 0.342, 11)
          + 0.30 * natNoiseRot(wx, wz, 210, 0.174, -0.985, 23)
          + 0.14 * natNoiseRot(wx, wz, 80, -0.707, 0.707, 29);
  const t = Math.max(0, Math.min(1, (n - 0.385) / 0.17));
  return lo * hi * steep * t * t * (3 - 2 * t);
}
/**
 * Clearings inside the stands, ~130 units across: 0 in one, 1 under closed trees. One rule for
 * both: the planter leaves them open, and the painter draws no far canopy there (it did, and a
 * low sun turned it into black stripes on bare ground).
 */
function forestGlade(x, z) {
  const t = Math.max(0, Math.min(1, (natNoiseRot(x, z, 130, -0.616, 0.788, 73) - 0.16) / 0.16));
  return t * t * (3 - 2 * t);
}

export {
  FOREST_E0,
  FOREST_E1,
  NATURE,
  TREELINE,
  forestDensity,
  forestGlade,
  natHash,
  natNoise,
  natNoiseRot,
  natQuiet,
  natRng,
};
