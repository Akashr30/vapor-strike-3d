// VAPOR STRIKE — src/world/land.js

import * as THREE from 'three';
import { clamp01, lerp, smoothstep } from '../core/math.js';
import { renderer } from '../render/renderer.js';
import { SUN_DIR } from '../render/sky.js';
import { FOREST_E1, NATURE, TREELINE, forestDensity, forestGlade, natNoise, natQuiet } from './nature.js';
import { HAZE_U } from './haze.js';
import { LAND_TEX, natBake } from './landArt.js';
import { seaShore } from './ocean.js';

// ══════════════════════════════════════════════════════════════
// SECTION: LAND — what the ground is made of, and how the sun reaches it (NATURE only)
//
// ONE painter (natGround) and ONE material (landMaterial) for every piece of land, the
// islands and the mainland alike, so a beach, a forest floor or a cliff is the same
// thing wherever it stands.
//
//  • THE PAINTER runs once per vertex and decides WHAT is there: the colour of the soil
//    and its plants, and how much is rock, forest and snow. It follows nature.js's biome
//    rule, so forest floor lies exactly where trees.js plants its forests.
//  • THE MATERIAL turns that into a surface, per pixel. The mesh is smooth-shaded (the
//    painter's slope is the normal) and the sheets of landArt.js add what the mesh is
//    too coarse to hold: cut stone on three axes so a cliff never smears, tufted ground,
//    and a closed canopy where the real trees have thinned out with distance. Rock and
//    soil meet along the relief of the stone (rock keeps its ribs, soil fills the
//    cracks), not along the edges of triangles.
//  • SUNLIGHT is a separate factor on the key light alone, never on the colour: a spot
//    in shade keeps its sky light and turns cool, as it does outdoors. Three things
//    block it: the hills (the painter's horizon angle against the sun's height), the
//    clouds, and the trees (treeShadows.js draws them into a small depth map). The
//    trees use the same function, so a wood darkens together with its ground.
// ══════════════════════════════════════════════════════════════
const C_GRASS = new THREE.Color('#65723f'), C_LUSH = new THREE.Color('#59683a');
const C_DRY = new THREE.Color('#958a58'), C_HEATH = new THREE.Color('#6b5d46');
const C_ALPINE = new THREE.Color('#7d7e53'), C_GRAVEL = new THREE.Color('#8a8375');
const C_FLOOR1 = new THREE.Color('#3b4427'), C_FLOOR2 = new THREE.Color('#585334');
const C_SAND = new THREE.Color('#cbb68e'), C_SILT = new THREE.Color('#8f8263'), C_BAR = new THREE.Color('#8e8168');
const C_SNOW = new THREE.Color('#e3e5e6');
// snow through the grade: at dusk it is lit almost only by the blue-violet sky, and a
// full white there turned every shaded snowfield periwinkle
const C_SNOW_DUSK = new THREE.Color('#b2aaa4');
// The sun's bearing never changes (applyTod moves its height only) and a cached vertex
// must paint the same at noon and at dusk, so the painter uses the day key's direction.
const NAT_SX = SUN_DIR.x, NAT_SZ = SUN_DIR.z, NAT_SH = 1 / (Math.sqrt(NAT_SX * NAT_SX + NAT_SZ * NAT_SZ) || 1);
/** Unit vector over the ground toward the sun: the bearing a horizon is measured along. */
const SUN_HX = NAT_SX * NAT_SH, SUN_HZ = NAT_SZ * NAT_SH;

/** natNoise on turned axes, so no two scales line their lattices up into squares. */
function natRot(x, z, s, c, sn, salt) {
  return natNoise((x * c - z * sn) / s, (x * sn + z * c) / s, salt);
}
/** natGround's output: ground r, g, b (linear), bedding, snow (sand: negative), rock, forest, rock tone. */
const NAT_G = new Float32Array(8);

/**
 * Paint one land vertex into NAT_G. `e` = true elevation, `hb` = height above this
 * coast's shoreline, `slope` = rise/run with (dx, dz) the uphill gradient, `g` = how
 * deep in the gorge (warm sandstone walls), `top` = extra bare rock (island summits),
 * `fs` = the slope the FOREST rule reads, from the shared samplers (terSlopeAt /
 * islSlopeAt): the very number the tree planter feeds forestDensity at the same point.
 */
function natGround(x, z, e, hb, slope, dx, dz, g, top, fs) {
  const o = NAT_G, bar = g > 1 ? g - 1 : 0;       // (g over 1: how near the river, see terrain.js)
  if (g > 1) g = 1;
  if (e <= 0) {                                  // under water: sand, then silt
    const d = smoothstep(0, 14, -e);
    o[0] = lerp(C_SAND.r, C_SILT.r * 0.5, d); o[1] = lerp(C_SAND.g, C_SILT.g * 0.5, d); o[2] = lerp(C_SAND.b, C_SILT.b * 0.5, d);
    o[3] = 0; o[4] = -1; o[5] = clamp01((slope - 0.5) * 1.6); o[6] = 0; o[7] = 0.4;
    return;
  }
  const nL = natRot(x, z, 1100, 0.8, 0.6, 31);       // regional
  const nM = natRot(x, z, 280, 0.966, -0.259, 37);   // a slope's worth
  const nS = natRot(x, z, 75, 0.423, 0.906, 41);     // a clearing
  // 1. sand → meadow, lusher in the regional lows
  const b1 = smoothstep(1.2, 5.2, hb + (nS - 0.5) * 3.4);
  const lu = smoothstep(0.30, 0.70, nL);
  let cr = lerp(C_GRASS.r, C_LUSH.r, lu), cg = lerp(C_GRASS.g, C_LUSH.g, lu), cb = lerp(C_GRASS.b, C_LUSH.b, lu);
  // 2. dry grass in the low country, heath higher up, in patches
  const pt = clamp01((0.7 * nM + 0.3 * nS - 0.48) * 3.4) * smoothstep(5, 15, e) * 0.85;
  const hh = smoothstep(90, 150, e + (nS - 0.5) * 40);
  cr = lerp(cr, lerp(C_DRY.r, C_HEATH.r, hh), pt);
  cg = lerp(cg, lerp(C_DRY.g, C_HEATH.g, hh), pt);
  cb = lerp(cb, lerp(C_DRY.b, C_HEATH.b, hh), pt);
  // 3. flat low ground keeps a field-sized mottle: it is lit evenly, so only its
  //    colour can break it up
  const lm = natRot(x, z, 120, 0.208, 0.978, 59), lg = (1 - smoothstep(0.30, 0.55, slope))
           * (1 - smoothstep(90, 130, e)) * smoothstep(5, 12, e);
  const lv = clamp01((0.44 - lm) * 3.2) * lg * 0.6, ld = clamp01((lm - 0.56) * 3.2) * lg * 0.55;
  cr = lerp(lerp(cr, C_LUSH.r * 0.80, lv), C_DRY.r, ld);
  cg = lerp(lerp(cg, C_LUSH.g * 0.80, lv), C_DRY.g, ld);
  cb = lerp(lerp(cb, C_LUSH.b * 0.80, lv), C_DRY.b, ld);
  // 4. alpine meadow over the forest, gravel above that (every line ragged)
  const ea = e + (nM - 0.5) * 40 + (nS - 0.5) * 14;
  const al = smoothstep(FOREST_E1 - 15, FOREST_E1 + 20, ea), gr = smoothstep(TREELINE - 22, TREELINE + 26, ea);
  cr = lerp(lerp(cr, C_ALPINE.r, al), C_GRAVEL.r, gr);
  cg = lerp(lerp(cg, C_ALPINE.g, al), C_GRAVEL.g, gr);
  cb = lerp(lerp(cb, C_ALPINE.b, al), C_GRAVEL.b, gr);
  // 5. forest floor, from the very rule the trees are planted by
  const fd = forestDensity(x, z, e, fs), ff = Math.min(1, fd * 1.3) * 0.92;
  const fv = clamp01(0.55 * nS + 0.45 * natRot(x, z, 150, 0.616, -0.788, 53));
  cr = lerp(cr, lerp(C_FLOOR1.r, C_FLOOR2.r, fv), ff);
  cg = lerp(cg, lerp(C_FLOOR1.g, C_FLOOR2.g, fv), ff);
  cb = lerp(cb, lerp(C_FLOOR1.b, C_FLOOR2.b, fv), ff);
  // 6. the beach, and the gravel bars of a river, are a weight of their own: the shader
  //    cuts their edge into tongues and tufts (a colour blended here was a soft smear)
  const sd = Math.max(1 - b1, bar * smoothstep(0.34, 0.60, 0.6 * nS + 0.4 * nM));
  // 7. rock: steep faces, bare summits, broken crags above the tree line. The shader
  //    cuts it out along the stone's own relief; this is only how much there is
  const ar = smoothstep(TREELINE - 30, TREELINE + 30, ea) * (0.45 + 0.35 * smoothstep(0.35, 0.7, nM));
  const st = smoothstep(0.46, 0.92, slope + (nS - 0.5) * 0.16) * smoothstep(1.5, 8, hb);
  const sc = smoothstep(0.30, 0.52, slope) * smoothstep(0.46, 0.68, nS) * 0.55 * smoothstep(20, 60, e);
  const rk = Math.max(ar, st, sc * (1 - fd), top * (1 - fd));
  // its stone: dark basalt 0 · grey granite 1/3 · brown 2/3 · warm sandstone 1
  const gw = g > 0 ? smoothstep(0.05, 0.55, g) * (1 - ar) : 0;
  const tn = 0.24 + 0.42 * smoothstep(0.25, 0.75, 0.62 * nM + 0.38 * nL);
  // 8. snow (cut at 0.5 in the shader): lower on faces turned from the sun and on
  //    gentle ground, higher on sunny steep rock
  const hl = Math.sqrt(dx * dx + dz * dz) || 1;
  const face = (-dx * NAT_SX - dz * NAT_SZ) * NAT_SH / hl * clamp01(slope * 3);
  const snl = TREELINE + 34 + 26 * face + 40 * (nM - 0.5);
  const m = 0.90 + 0.20 * natRot(x, z, 520, 0.940, 0.342, 43);
  o[0] = cr * m; o[1] = cg * m; o[2] = cb * m;
  o[3] = rk * (0.55 + 0.45 * gw);
  o[4] = clamp01((e - snl) / 26 + 0.5 + (0.45 - slope) * 0.35) || -sd;
  o[5] = rk;
  // (the far canopy: only where the planter does put trees, so not in a stand's clearings and
  //  not on a canyon's flat floor. On bare ground a low sun made black stripes of it)
  o[6] = fd > 0 ? Math.min(1, fd * 1.25) * b1 * forestGlade(x, z) * (1 - smoothstep(0.80, 0.97, g) * (1 - smoothstep(24, 34, e))) : 0;
  o[7] = lerp(tn, 0.95, gw);
}

// ─────────────────────── what blocks the sun ───────────────────────
// CLOUDS: the NAT_CLD nearest shadows (world.js cldShade picks them each frame), each
// (x, z, cloud height, footprint radius) + density. A point is traced up the sun's
// direction to the cloud's height and darkened inside a soft, lumpy ellipse (a cloud is
// a blob: under a low sun its shadow stretches). uCldK follows how much of the light the
// sun carries, and is 0 once it sits on the horizon.
// TREES: one depth map holding two boxes, a sharp near one and a wide far one, both
// looking along the sun (treeShadows.js). 0..1 inside a box, compared in hardware.
const NAT_CLD = 8, SHM_S = 1024;
const SUN_U = {
  uCld: { value: [] }, uCldD: { value: new Float32Array(NAT_CLD) }, uCldK: { value: 0 },
  uNatSun: { value: SUN_DIR },
  uShT: { value: null }, uShA: { value: null }, uShB: { value: null }, uShK: { value: 0 },
};
let shadowRT = null;
if (NATURE) natQuiet(() => {
  for (let i = 0; i < NAT_CLD; i++) SUN_U.uCld.value.push(new THREE.Vector4(0, 0, 1e5, 1));
  const d = new THREE.DepthTexture(SHM_S * 2, SHM_S, THREE.UnsignedIntType);
  d.compareFunction = THREE.LessEqualCompare;
  d.magFilter = d.minFilter = THREE.LinearFilter;
  shadowRT = new THREE.WebGLRenderTarget(SHM_S * 2, SHM_S, { format: THREE.RedFormat, generateMipmaps: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: d });
  SUN_U.uShT.value = d;
  // (three makes a render target's textures the first time it is drawn into, and a shadow
  //  sampler with nothing behind it fails the whole draw: clear it once, now)
  natBake(shadowRT, () => renderer.clear());
  SUN_U.uShA.value = new THREE.Matrix4(); SUN_U.uShB.value = new THREE.Matrix4();
}, 0x53554E);

// (unrolled with constant indices: some drivers read only element 0 of a uniform array
//  indexed by a loop counter)
let CLD_GLSL = '';
for (let k = 0; k < NAT_CLD; k++) CLD_GLSL += `
  { vec4 c = uCld[${k}]; float h = max( c.z - w.y, 0.0 );
    vec2 q = ( w.xz + sd * h - c.xy ) / c.w;
    float d = length( vec2( dot( q, sh ) * el, q.x * sh.y - q.y * sh.x ) ) + lump;
    cs = max( cs, uCldD[${k}] * step( 0.001, h ) * ( 1.0 - smoothstep( 0.55, 1.0, d ) ) ); }`;
/** cloudLight(world, lump) and treeLight(world): 1 = the sun reaches this point, 0 = it does not. `lump` = a ragged edge, ±0.15. */
const NOISE_GLSL = `
float natH( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float natN( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ), u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( natH( i ), natH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( natH( i + vec2( 0.0, 1.0 ) ), natH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
`;
const CLOUD_GLSL = `
uniform vec4 uCld[${NAT_CLD}];
uniform float uCldD[${NAT_CLD}];
uniform float uCldK;
uniform vec3 uNatSun;
float cloudLight( vec3 w, float lump ) {
  if ( uCldK <= 0.0 ) return 1.0;
  float cs = 0.0;
  vec2 sd = uNatSun.xz / max( uNatSun.y, 0.03 ), sh = normalize( uNatSun.xz + vec2( 1e-5, 0.0 ) );
  float el = 1.0 / clamp( 1.0 + 0.32 * length( sd ), 1.0, 2.4 );${CLD_GLSL}
  return 1.0 - uCldK * cs;
}`;
const TREELIGHT_GLSL = `
uniform float uShK;
uniform highp sampler2DShadow uShT;
uniform mat4 uShA, uShB;
float shBox( vec3 p, float x0, float r ) {
  vec2 e = abs( p.xy - 0.5 ) * 2.0;
  float inside = 1.0 - smoothstep( 0.80, 0.97, max( e.x, e.y ) );
  if ( inside <= 0.0 || p.z >= 1.0 ) return 1.0;
  vec2 t = vec2( r / ${(SHM_S * 2).toFixed(1)}, r / ${SHM_S.toFixed(1)} ), u = vec2( p.x * 0.5 + x0, p.y );
  float s = texture( uShT, vec3( u + t * vec2( -0.35, -1.0 ), p.z ) ) + texture( uShT, vec3( u + t * vec2( 1.0, -0.35 ), p.z ) )
          + texture( uShT, vec3( u + t * vec2( 0.35, 1.0 ), p.z ) ) + texture( uShT, vec3( u + t * vec2( -1.0, 0.35 ), p.z ) );
  return mix( 1.0, s * 0.25, inside );
}
float treeLight( vec3 w ) {
  if ( uShK <= 0.0 ) return 1.0;
  vec3 a = ( uShA * vec4( w, 1.0 ) ).xyz, b = ( uShB * vec4( w, 1.0 ) ).xyz;
  vec2 e = abs( a.xy - 0.5 ) * 2.0;
  // inside the sharp box, only the sharp box; the wide one takes over across its rim
  float k = smoothstep( 0.78, 0.94, max( e.x, e.y ) );
  float s = k < 1.0 ? mix( shBox( a, 0.0, 1.5 ), 1.0, k ) : 1.0;
  if ( k > 0.0 ) s = min( s, mix( 1.0, shBox( b, 0.5, 1.3 ), k ) );
  return mix( 1.0, s, uShK );
}`;
const SUN_GLSL = CLOUD_GLSL + TREELIGHT_GLSL;
/** three's own light loop, with the KEY light (the first one in the scene) scaled by `v`,
 *  and the blue rim light (the second: it is there to separate the jet's facets) by `rim`. */
function sunLitLoop(v, rim = '1.0') {
  const c = THREE.ShaderChunk.lights_fragment_begin, at = 'getDirectionalLightInfo( directionalLight, directLight );';
  if (c.split(at).length !== 2) throw new Error('land.js: the light loop changed');
  return c.replace(at, `${at}
		#if UNROLLED_LOOP_INDEX == 0
		directLight.color *= ${v};
		#elif UNROLLED_LOOP_INDEX == 1
		directLight.color *= ${rim};
		#endif`);
}

// ─────────────────────── the land material ───────────────────────
// aNat = (bedding, snow or -sand, ground slope dh/dx, dh/dz); aMat = bytes: (rock, forest, rock
// tone, horizon: the tangent of the angle the land rises to in front of the sun)
const NAT_SNOW_U = { value: new THREE.Color().copy(C_SNOW) };
const LAND_VERT = `attribute vec4 aNat;
attribute vec4 aMat;
varying vec4 vNat;
varying vec4 vMat;
varying vec3 vNatW;
varying float vCloud;
${NOISE_GLSL}${CLOUD_GLSL}${seaShore ? `${seaShore.PARS}
/* The shade that hills throw on OTHER land. The painter's horizon knows only the land it
   stands on: where an island lies against the mainland, one's beach was sunlit right up to
   the line where the other's lay in shade. The sea's height map (shore.js) has both. */
float landShade( vec3 p ) {
  float k = ( 1.0 - smoothstep( 14.0, 40.0, p.y ) ) * seaIn( p.xz ), t = 0.0, st = 30.0;
  if ( k <= 0.0 ) return 0.0;
  vec2 s = normalize( uNatSun.xz + vec2( 1e-5, 0.0 ) );
  for ( int i = 0; i < 6; i ++ ) {
    t = max( t, ( textureLod( seaGround, seaUV( p.xz + s * st ), 1.0 + 0.5 * float( i ) ).r - p.y - 2.5 - 0.03 * st ) / st );
    st *= 1.75;
  }
  return t * k;
}` : ''}
`;
const LAND_PARS = `varying vec4 vNat;
varying vec4 vMat;
varying vec3 vNatW;
varying float vCloud;
uniform vec3 uNatSnow, uNatSun;
uniform sampler2D uRock, uGnd, uCan, uGrs;
${NOISE_GLSL}${TREELIGHT_GLSL}
vec3 landN; float landSun, landAO, landRough, landRock;
${['SAND', C_SAND, 1, 'SILT', C_SILT, 0.5, 'GRAVEL', C_BAR, 1, 'DRYG', C_DRY, 1].reduce((a, v, i, l) => i % 3 ? a : a + `const vec3 ${v} = vec3( ${[l[i + 1].r, l[i + 1].g, l[i + 1].b].map((q) => (q * l[i + 2]).toFixed(4)).join(', ')} );\n`, '')}/* cut stone on the three faces of the world; adds its relief to n */
vec4 stone( vec3 p, vec3 dx, vec3 dy, vec3 b, float k, inout vec3 n ) {
  vec4 t = textureGrad( uRock, p.xz, dx.xz, dy.xz ), u = textureGrad( uRock, p.zy + 0.31, dx.zy, dy.zy ), v = textureGrad( uRock, p.xy + 0.67, dx.xy, dy.xy );
  vec2 a = t.xy * 2.0 - 1.0, c = u.xy * 2.0 - 1.0, d = v.xy * 2.0 - 1.0;
  n += k * ( b.y * vec3( a.x, 0.0, a.y ) + b.x * vec3( 0.0, c.y, c.x ) + b.z * vec3( d.x, d.y, 0.0 ) );
  return t * b.y + u * b.x + v * b.z;
}
vec3 stoneCol( float t ) {
  vec3 a = vec3( 0.098, 0.095, 0.091 ), b = vec3( 0.178, 0.176, 0.170 ), c = vec3( 0.185, 0.146, 0.106 ), d = vec3( 0.345, 0.232, 0.130 );
  return t < 0.333 ? mix( a, b, t * 3.0 ) : t < 0.667 ? mix( b, c, t * 3.0 - 1.0 ) : mix( c, d, t * 3.0 - 2.0 );
}
`;
const LAND_COLOR = `
{
  float dist = length( vViewPosition );
  vec3 wx = dFdx( vNatW ), wy = dFdy( vNatW );
  vec3 N0 = normalize( vec3( -vNat.z, 1.0, -vNat.w ) );
  vec2 P = vNatW.xz;
  const mat2 R1 = mat2( 0.80, 0.60, -0.60, 0.80 ), R2 = mat2( 0.28, 0.96, -0.96, 0.28 );
  // ── soil and grass: the same sheet at two turned scales
  vec4 g1 = texture2D( uGnd, P / 27.0 ), g2 = texture2D( uGnd, R1 * P / 163.0 );
  // …and the grass itself: from the air its tussocks, two turned layers of the sheet, now the one, now the
  // other, so that no tussock comes round again every few steps; near by its blades as well
  vec4 g3 = mix( texture2D( uGrs, R2 * P / 31.0 ), texture2D( uGrs, R1 * P / 43.0 + 0.37 ), smoothstep( 0.42, 0.58, g1.w ) );
  float fine = 1.0 - smoothstep( 60.0, 190.0, dist );
  vec4 g0 = vec4( 0.5, 0.5, 0.52, 0.5 );
  if ( fine > 0.0 ) g0 = mix( g0, textureGrad( uGrs, R2 * P / 8.3 + 0.21, R2 * wx.xz / 8.3, R2 * wy.xz / 8.3 ), fine );
  // …sand and gravel run into the grass in tongues, the grass thins and dries toward them
  float sand = clamp( -vNat.y, 0.0, 1.0 ), dry = smoothstep( 0.02, 0.45, sand );
  sand = smoothstep( 0.32, 0.68, sand + 4.0 * sand * ( 1.0 - sand ) * ( ( g2.w - 0.5 ) * 0.9 + ( g1.w - 0.5 ) * 0.8 + ( g0.w - 0.5 ) * 0.3 ) );
  float grass = 1.0 - sand;
  vec3 sandC = mix( mix( SAND, SILT, smoothstep( 0.0, 14.0, -vNatW.y ) ), GRAVEL, smoothstep( 8.0, 13.0, vNatW.y ) );
  float gt = 0.20 * g0.w + 0.30 * g3.w + 0.20 * g1.w + 0.30 * g2.w, gl = ( 0.62 + 0.72 * g0.z ) * ( 0.34 + 1.22 * g3.z ) * ( 0.84 + 0.22 * g2.z );
  vec3 col = mix( vColor, DRYG, 0.6 * dry ) * ( ( 0.72 + 0.62 * gt ) * gl * 1.46 );
  col = mix( col, sandC * ( 0.80 + 0.22 * g2.w + 0.20 * g1.w ), sand );
  col = mix( col, col * vec3( 1.13, 1.03, 0.82 ), grass * smoothstep( 0.50, 0.95, g2.w ) );
  col = mix( col, col * vec3( 0.89, 0.98, 0.90 ), grass * smoothstep( 0.52, 0.12, g2.w ) );
  vec2 gn = ( ( ( g0.xy * 2.0 - 1.0 ) * R2 ) * 0.40 + ( ( g3.xy * 2.0 - 1.0 ) * R2 ) * 0.50 * grass + ( g1.xy * 2.0 - 1.0 ) * 0.16 + ( ( g2.xy * 2.0 - 1.0 ) * R1 ) * 0.22 ) * ( 0.22 + 0.78 * grass );
  // where the sun only grazes the ground its tufts light each other: less relief, no black stripes
  float graze = 0.26 + 0.74 * smoothstep( 0.12, 0.58, dot( N0, uNatSun ) );
  gn *= graze;
  vec3 N = normalize( N0 / N0.y + vec3( gn.x, 0.0, gn.y ) );
  float ao = mix( 1.0, g1.z * 1.35, 0.25 * grass ), sh = 0.5;
  // a blade lets light through: grass between you and the sun glows
  col *= 1.0 + 0.55 * grass * vec3( 1.0, 0.95, 0.35 ) * pow( max( dot( normalize( vNatW - cameraPosition ), uNatSun ), 0.0 ), 3.0 );
  // ── a wood too far away to draw tree by tree: its closed canopy
  float wood = vMat.y * smoothstep( 330.0, 980.0, dist );
  if ( vMat.y > 0.01 ) {
    vec2 q = R2 * P / 150.0, qx = R2 * wx.xz / 150.0, qy = R2 * wy.xz / 150.0;
    vec4 c = textureGrad( uCan, q, qx, qy );
    vec3 cc = mix( vec3( 0.010, 0.017, 0.007 ), mix( vec3( 0.036, 0.060, 0.019 ), vec3( 0.090, 0.112, 0.036 ), c.w ), c.z );
    float cw = smoothstep( 0.25, 0.75, wood + ( c.z - 0.5 ) * 0.5 * wood );
    col = mix( col, cc, cw );
    vec2 cn = ( c.xy * 2.0 - 1.0 ) * R2;
    N = normalize( mix( N, normalize( N0 / N0.y + vec3( cn.x, 0.0, cn.y ) * ( 0.30 + 0.65 * graze ) ), cw ) );
    // …and near by, the shade under the real trees
    ao *= 1.0 - 0.30 * vMat.y * ( 1.0 - cw );
  }
  // ── rock, cut out along its own relief: ribs stay bare, soil fills the cracks
  float rk = 0.0;
  if ( vMat.x > 0.01 ) {
    vec3 b = pow( abs( N0 ), vec3( 3.0 ) ); b /= b.x + b.y + b.z;
    vec3 Nr = N0;
    // (flat stone under a low sun, like the turf: half the relief, or it is all stripes)
    float rel = mix( 1.0, min( 1.0, graze * 1.25 ), smoothstep( 0.82, 0.97, N0.y ) );
    vec4 r1 = stone( vNatW / 46.0, wx / 46.0, wy / 46.0, b, 0.80 * rel, Nr );
    vec4 r2 = stone( vNatW / 211.0, wx / 211.0, wy / 211.0, b, 1.05 * rel, Nr );
    // (near by, its grain)
    vec4 r0 = vec4( 0.5, 0.5, 0.62, 0.5 ); float gr = 1.0 - smoothstep( 90.0, 300.0, dist );
    if ( gr > 0.0 ) { vec3 q = vNatW.zxy / 9.7; r0 = mix( r0, stone( q, wx.zxy / 9.7, wy.zxy / 9.7, b.zxy, 0.0, Nr ), gr ); Nr += gr * 0.55 * rel * vec3( r0.x - 0.5, 0.0, r0.y - 0.5 ); }
    Nr = normalize( Nr );
    sh = 0.5 * r1.z + 0.5 * r2.z;
    rk = smoothstep( 0.34, 0.60, vMat.x + ( sh - 0.52 ) * 0.62 + ( gt - 0.5 ) * 0.22 );
    // grass keeps the ledges
    rk *= 1.0 - 0.75 * smoothstep( 0.84, 0.95, Nr.y ) * ( 1.0 - smoothstep( 0.72, 0.95, vMat.x ) );
    vec3 rc = stoneCol( clamp( vMat.z + ( r2.w - 0.5 ) * 0.24, 0.0, 1.0 ) ) * ( 0.44 + 0.60 * r1.w + 0.60 * r2.w ) * ( 0.62 + 0.46 * r1.z ) * ( 0.70 + 0.42 * r2.z ) * ( 0.50 + 0.34 * r0.w + 0.52 * r0.z );
    // BEDDING on real cliffs. It is not ruled: the layers dip and swell, their thickness
    // varies, only some part with a dark seam, and whole faces are left unbedded. Faded
    // by its own frequency on screen, so it cannot shimmer far away
    float steep = vNat.x * smoothstep( 0.80, 0.52, N0.y ) * ( 1.0 - smoothstep( 600.0, 1500.0, dist ) )
             * ( 1.0 - smoothstep( 0.18, 0.45, ( abs( wx.y ) + abs( wy.y ) ) * 0.10 ) );
    if ( steep > 0.004 ) {
      float hy = vNatW.y + 9.0 * natN( P * 0.0037 ) + 3.0 * natN( P * 0.016 ) + 2.5 * ( r1.z - 0.5 );
      float lf = ( hy + 14.0 * natN( vec2( hy * 0.021, 5.0 ) ) ) * 0.082, li = floor( lf ), fr = lf - li;
      float lh = natH( vec2( li, 17.0 ) ), lp = natH( vec2( li, 29.0 ) );
      float seam = 1.0 - step( 0.42, lp ) * 0.30 * ( 1.0 - smoothstep( 0.0, mix( 0.05, 0.20, lp ), fr ) );
      float bed = smoothstep( 0.22, 0.55, natN( P * 0.0034 + vec2( hy * 0.003, 0.0 ) ) ) * ( 0.55 + 0.45 * natN( vec2( li * 0.7, P.x * 0.004 + P.y * 0.003 ) ) );
      rc *= mix( vec3( 1.0 ), mix( vec3( 0.75, 0.74, 0.79 ), vec3( 1.24, 1.12, 0.95 ), lh ) * seam, steep * bed );
    }
    col = mix( col, rc, rk ); N = normalize( mix( N, Nr, rk ) ); ao = mix( ao, 0.45 + 0.6 * r1.z, rk );
  }
  landRough = 0.96 - 0.10 * rk; landRock = rk;
  // ── snow lies on what faces up, deepest in the hollows of the stone
  // (its line wanders by at most 0.36: below that nothing here can turn white)
  if ( vNat.y > 0.09 ) {
    float sn = vNat.y + 0.30 * ( natN( P * 0.031 ) - 0.5 ) + 0.12 * ( natN( P * 0.11 ) - 0.5 ) + 0.30 * ( 0.5 - sh ) * rk;
    float sw = smoothstep( 0.46, 0.54, sn ) * smoothstep( 0.56, 0.76, mix( N0.y, N.y, 0.6 ) );
    col = mix( col, uNatSnow * ( 0.90 + 0.14 * g2.z ), sw ); landRock *= 1.0 - sw;
    N = normalize( mix( N, N0, 0.6 * sw ) ); ao = mix( ao, 1.0, 0.8 * sw );
  }
  // ── the wet foot of the land: dark and shining where the sea has just been
  float wet = ( 1.0 - smoothstep( 0.5, 2.7, vNatW.y + ( g2.z - 0.5 ) * 1.6 ) );
  col *= mix( 1.0, mix( 0.62, 0.78, rk ), wet ); landRough = mix( landRough, 0.66, wet * 0.9 );
  diffuseColor.rgb = diffuse * col;
  landN = N; landAO = ao;
  // ── and the sun: hills, clouds, trees
  float rise = uNatSun.y / max( length( uNatSun.xz ), 1e-3 );
  landSun = smoothstep( -0.030, 0.040, rise - vMat.w + ( g2.w - 0.5 ) * 0.02 ) * vCloud * treeLight( vNatW );
}`;
/** Turn mat (world.js islMat, shared by the islands and the mainland) into the land. */
function landMaterial(mat) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, HAZE_U, LAND_TEX, SUN_U, seaShore.U, { uNatSnow: NAT_SNOW_U });
    sh.vertexShader = LAND_VERT + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vNat = aNat; vMat = aMat;
      vNatW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
      vMat.w = max( vMat.w, landShade( vNatW ) );
      // (a cloud's shadow is softer than the ground's vertices are apart: worked out here)
      vCloud = cloudLight( vNatW, 0.30 * ( natN( vNatW.xz * 0.013 ) - 0.5 ) );`);
    sh.fragmentShader = LAND_PARS + sh.fragmentShader
      // the bed of the open sea: the water over it is opaque from 11 units down (ocean.js), so
      // it only has to be there. It lies under half the screen: do not paint it
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
      if ( vNatW.y < -12.5 ) { gl_FragColor = vec4( 0.004, 0.016, 0.034, 1.0 ); return; }`)
      .replace('#include <color_fragment>', LAND_COLOR)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = landRough;')
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
      normal = normalize( ( viewMatrix * vec4( landN, 0.0 ) ).xyz );`)
      .replace('#include <lights_fragment_begin>', sunLitLoop('landSun', 'mix( 1.0, 0.30, landRock )'))
      .replace('#include <aomap_fragment>', `// the sky, and what the sunlit ground around throws back: that is warm, and grey stone shows it
      reflectedLight.indirectDiffuse *= landAO * mix( vec3( 3.00, 2.55, 2.20 ), vec3( 3.20, 2.85, 2.35 ), landRock );`);
  };
  mat.customProgramCacheKey = () => 'vs-land';
}

export {
  CLOUD_GLSL,
  C_SNOW,
  C_SNOW_DUSK,
  NAT_CLD,
  NAT_G,
  NAT_SNOW_U,
  NOISE_GLSL,
  SHM_S,
  SUN_GLSL,
  SUN_HX,
  SUN_HZ,
  SUN_U,
  landMaterial,
  natGround,
  natRot,
  shadowRT,
  sunLitLoop,
};
