// VAPOR STRIKE — src/world/treeArt.js

import * as THREE from 'three';
import { G } from '../core/boot.js';
import { clamp01, lerp, smoothstep } from '../core/math.js';
import { renderer } from '../render/renderer.js';
import { NATURE, natQuiet, natRng } from './nature.js';
import { natBake, natCompile } from './landArt.js';

// ══════════════════════════════════════════════════════════════
// SECTION: TREE ART — what a tree looks like, near and far (NATURE only)
//
// Made at boot, from nothing but code; trees.js plants the result.
//
//  1. THE LEAF SHEET: sprays of leaves, a fir bough, a palm frond, bark and grass, each
//     painted leaf by leaf into a 1024² texture (red/green = the leaf's tilt, blue = its
//     tone, alpha = its shape).
//  2. THE MODELS: a real skeleton (trunk, limbs) carrying some seventy cards of that
//     sheet. What makes a heap of flat cards read as a crown is the SHADING NORMAL: a
//     card is lit as part of the round clump of leaves it belongs to, not as the plane
//     it is, and darkened by how deep inside the crown it sits; on top of that every leaf
//     tilts its own way (cardTilt). A dark core in the middle keeps daylight from showing
//     straight through. Bushes, reeds, boulders and tufts of grass are made here as well.
//  3. THE FAR TREES: each model photographed from 8 sides × 4 heights into two 2048²
//     atlases (colour, and surface normal, so a far tree is lit like a near one). One
//     far tree is then a single upright card, and thousands of them cost next to nothing.
//
// Models are unit height with their foot at y = 0 and a crown about 1 wide; an instance
// scales them. Colours are linear and rather bright: the leaf's tone, the depth in the
// crown and the per-tree tint all multiply them down.
// ══════════════════════════════════════════════════════════════
const TAU = Math.PI * 2;
const T_SPRAY = 0, T_BOUGH = 1, T_FROND = 2, T_BARK = 3, T_GRASS = 4;   // (the last two share a tile)
/** Variants in the far atlas, in block order. */
const IMP_BROAD = 0, IMP_BROAD2 = 1, IMP_CON = 2, IMP_CON2 = 3, IMP_PALM = 4, IMP_SNAG = 5, IMP_BUSH = 6;
const IMP_AZ = 8, IMP_EL = 4, IMP_N = 8;
const IMP_IN = 0.90;                             // how much of its square a photograph fills
const TREE_TEX = { uLeaf: { value: null }, uImpC: { value: null }, uImpN: { value: null },
  uImpE: { value: [] } };                        // per variant: half width, half height, centre height
const TREE_GEO = {};                             // name → BufferGeometry

/** A tilt read from the leaf sheet (its own x and y), as a direction: along the card as it lies at this pixel. */
const CARD_GLSL = `vec3 cardTilt( vec3 p, vec2 u, vec2 t ) {
  vec3 a = dFdx( p ), b = dFdy( p ); vec2 c = dFdx( u ), d = dFdy( u ); float s = c.x * d.y - d.x * c.y < 0.0 ? -1.0 : 1.0;
  return ( normalize( ( a * d.y - b * c.y ) * s + 1e-6 ) * t.x + normalize( ( b * c.x - a * d.x ) * s + 1e-6 ) * t.y );
}`;
// ─────────────────────── 1. the leaf sheet ───────────────────────
const LEAF_FRAG = `
varying vec2 vUv; varying vec4 vT;
uniform float uA;
float hh( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float vn( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( hh( i ), hh( i + vec2( 1.0, 0.0 ) ), f.x ), mix( hh( i + vec2( 0.0, 1.0 ) ), hh( i + vec2( 1.0, 1.0 ) ), f.x ), f.y ); }
void main() {
  float t = vUv.y * 0.5 + 0.5, w = 1.0, tone = vT.x; vec2 n = vT.yz;
  if ( vT.w < 0.5 ) {                            // a leaf: broad below the middle, pointed
    w = sin( 3.14159 * pow( t, 0.72 ) );
    tone *= mix( 0.90, 1.03, smoothstep( 0.02, 0.30, abs( vUv.x ) ) );   // the midrib
    n.x += vUv.x * 0.16;
  } else if ( vT.w < 1.5 ) w = smoothstep( 1.02, 0.55, t );              // a needle, a blade
  else if ( vT.w > 2.5 ) {                       // bark
    // ridges that part and meet again, with dark furrows between them
    vec2 p = vUv * vec2( 15.0, 4.5 ); p.x += 1.3 * vn( p * vec2( 0.35, 0.9 ) ); float a = vn( p + 0.6 * vn( p * 0.7 + 9.0 ) ), b = vn( p * vec2( 3.1, 3.4 ) + 4.0 );
    tone = 0.14 + 0.62 * smoothstep( 0.18, 0.62, a ) + 0.30 * b; n = vec2( vn( p + vec2( 0.25, 0.0 ) ) - vn( p - vec2( 0.25, 0.0 ) ), 0.0 ) * 1.4;
  }
  float a = clamp( ( w - abs( vUv.x ) ) / max( fwidth( vUv.x ), 1e-4 ) + 0.5, 0.0, 1.0 );
  if ( a <= 0.0 ) discard;
  gl_FragColor = vec4( clamp( n * 0.5 + 0.5, 0.0, 1.0 ), clamp( tone, 0.0, 1.0 ), a );
}`;
function leafSheet() {
  const pos = [], uv = [], tt = [], ix = [];
  const rnd = natRng(0x1EAF);
  // one quad: foot at (x, y), pointing along angle a, in the tile's own −1..1
  const quad = (tile, x, y, a, len, wid, tone, nx, ny, kind) => {
    const ux = Math.cos(a), uy = Math.sin(a), i0 = pos.length / 3;
    const cx = (tile & 1) - 0.5, cy = (tile >> 1) - 0.5;         // tile centres in NDC
    for (const [s, t] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
      const px = x + ux * len * t - uy * wid * s, py = y + uy * len * t + ux * wid * s;
      pos.push(cx + px * 0.482, cy + py * 0.482, 0); uv.push(s, t * 2 - 1); tt.push(tone, nx, ny, kind);
    }
    ix.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
  };
  // a spray of leaves: a dozen twigs, each a small dome of its own: dark leaves deep in it, bright ones on
  // top, and tilted outward, so that the sun has a side of every twig to shine on. (One even heap of
  // leaves averages out to a flat green card from a little way off; this does not)
  for (let c = 0; c < 15; c++) {
    const ca = c * 2.39996 + rnd() * 0.8, cr = c === 14 ? 0.10 : (0.30 + 0.42 * Math.sqrt(rnd())), cx = Math.cos(ca) * cr, cy = Math.sin(ca) * cr, R = 0.21 + 0.10 * rnd(), lift = 0.86 + 0.28 * rnd();
    for (let i = 0; i < 62; i++) {
      const k = i / 62, a = rnd() * TAU, q = Math.sqrt(rnd()) * (k < 0.36 ? 1.12 : lerp(1.02, 0.50, (k - 0.36) / 0.64)), dir = a + (rnd() - 0.5) * 2.4;
      const len = 0.070 + 0.052 * rnd(), tl = 0.25 * rnd();
      quad(T_SPRAY, Math.max(-0.92, Math.min(0.92, cx + Math.cos(a) * q * R)), Math.max(-0.92, Math.min(0.92, cy + Math.sin(a) * q * R)), dir, len, len * (0.24 + 0.10 * rnd()),
        (k < 0.36 ? 0.10 + 0.16 * rnd() : 0.34 + 0.36 * (k - 0.36) / 0.64 + 0.30 * rnd()) * lift, Math.cos(dir) * tl + Math.cos(a) * q * 0.72, Math.sin(dir) * tl + Math.sin(a) * q * 0.72, 0);
    }
  }
  // a fir bough: a stem, side shoots shortening to the tip, twigs on the longer ones, all of it full of
  // fine needles, and none of it regular: some shoots are missing, some hang
  const shoot = (x, y, a, len, t0, twigs) => {
    const n = Math.max(4, Math.round(len / 0.017)), bend = (rnd() - 0.5) * 0.7;
    let px = x, py = y, q = a;
    for (let k = 0; k <= n; k++) {
      const s = k / n;
      for (const sd of [-1, 1]) {
        const na = q + sd * (0.62 + 0.40 * rnd()) * (1 - 0.45 * s), l = (0.050 + 0.030 * rnd()) * (1 - 0.35 * s);
        quad(T_BOUGH, px, py, na, l, 0.0058, t0 + 0.34 * s + 0.26 * rnd(), Math.cos(na) * 0.35, Math.sin(na) * 0.35, 1);
      }
      if (twigs && k > 3 && k < n - 3 && k % 6 === 3) shoot(px, py, q + (k % 12 === 3 ? 1 : -1) * (0.62 + 0.25 * rnd()), len * (0.42 - 0.26 * s), t0 + 0.05, false);
      px += Math.cos(q) * len / n; py += Math.sin(q) * len / n; q += bend / n;
    }
    quad(T_BOUGH, x, y, a + bend * 0.4, len * 0.9, 0.007, t0 * 0.5, 0, 0, 2);
  };
  for (let k = 0; k < 19; k++) {
    const s = k / 19, x = -0.94 + 1.74 * s, l = (0.80 * Math.pow(1 - s, 0.75) + 0.10) * (0.62 + 0.55 * rnd());
    for (const sd of [-1, 1]) if (rnd() > 0.14) shoot(x + 0.04 * (rnd() - 0.5), 0, sd * (0.92 - 0.24 * s + 0.26 * (rnd() - 0.5)), Math.min(l, 0.88), 0.24 + 0.16 * rnd(), l > 0.38);
  }
  shoot(-0.98, 0, 0, 1.86, 0.40, false);
  // a palm frond: long leaflets off one rib
  for (let k = 0; k < 46; k++) {
    const s = k / 46, x = -0.92 + 1.80 * s, l = 0.86 * Math.pow(Math.sin(Math.PI * (0.10 + 0.86 * s)), 0.7);
    for (const sd of [-1, 1]) {
      const a = sd * (1.12 - 0.55 * s + 0.10 * (rnd() - 0.5));
      quad(T_FROND, x, 0, a, l * (0.88 + 0.16 * rnd()), 0.022, 0.42 + 0.34 * rnd(), Math.cos(a) * 0.2, sd * 0.45, 1);
    }
  }
  quad(T_FROND, -0.99, 0, 0, 1.94, 0.018, 0.75, 0, 0, 2);
  // bark fills the left half of the last tile, a tuft of grass the right
  quad(T_BARK, -0.5, -1.04, Math.PI / 2, 2.08, 0.54, 0.6, 0, 0, 3);
  // (each blade rises, leans out and hangs over at its tip: a strip of short pieces, thinner and thinner)
  for (let k = 0; k < 110; k++) {
    const f = 0.62 * (rnd() + rnd() - 1) + 0.38 * (2 * rnd() - 1), back = 1 - k / 110, q = rnd(), len = (0.42 + 1.42 * q * q) * (1 - 0.35 * f * f), w0 = 0.0065 + 0.0065 * rnd();
    let x = 0.52 + f * 0.36, y = -0.99, a = Math.PI / 2 - f * 0.26 + (rnd() - 0.5) * 0.62;
    const bend = (rnd() < 0.5 + 0.35 * f ? -1 : 1) * (0.10 + 1.15 * rnd() * rnd()), n = 7, i0 = pos.length / 3, dry = rnd();
    for (let j = 0; j <= n; j++) {
      const s = j / n, w = w0 * (1 - 0.93 * s * s), nx = -Math.sin(a), ny = Math.cos(a);
      for (const sd of [-1, 1]) {
        const px = Math.min(0.99, Math.max(0.06, x + nx * w * sd)), py = Math.min(0.99, y + ny * w * sd);
        pos.push(0.5 + px * 0.482, 0.5 + py * 0.482, 0); uv.push(sd * 0.6, s * 2 - 1);
        tt.push((0.40 + 0.34 * s + 0.26 * dry) * (1 - 0.30 * back), nx * sd * 0.18 + Math.cos(a) * 0.35, 0.12, 2);
      }
      if (j) { const q = i0 + j * 2; ix.push(q - 2, q - 1, q, q - 1, q + 1, q); }
      x += Math.cos(a) * len / n; y += Math.sin(a) * len / n; a += bend * (0.4 + 1.2 * s) / n;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(tt, 4));
  g.setIndex(ix);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uA: { value: 1 } }, vertexShader: 'attribute vec4 aT; varying vec2 vUv; varying vec4 vT;\nvoid main() { vUv = uv; vT = aT; gl_Position = vec4( position, 1.0 ); }',
    fragmentShader: LEAF_FRAG }));
  m.frustumCulled = false;
  const sc = new THREE.Scene(); sc.add(m);
  sc.background = new THREE.Color(0.5, 0.5, 0.5);
  const rt = new THREE.WebGLRenderTarget(1024, 1024, { depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4 });
  const cam = new THREE.Camera();
  natCompile(rt, sc, cam);
  natBake(rt, () => { sc.background = null; renderer.setClearColor(0x808080, 0); renderer.render(sc, cam); });
  TREE_TEX.uLeaf.value = rt.texture;
}

// ─────────────────────── 2. the models ───────────────────────
let P, N, U, C, I;                               // scratch: position, normal, uv, colour + leaf, index
const _s = [0, 0, 0, 0];                         // a shade function's answer: normal, how open to the sky
const gStart = () => { P = []; N = []; U = []; C = []; I = []; };
/** (u, v) in 0..1 of a tile → the sheet. */
function tileUv(tile, u, v) {
  if (tile === T_BARK) { u = u * 0.40 + 0.05; v = v * 0.9 + 0.05; }
  else if (tile === T_GRASS) { tile = T_BARK; u = 0.52 + u * 0.47; v = v * 0.96 + 0.01; }
  else { u = 0.01 + u * 0.98; v = 0.01 + v * 0.98; }
  U.push(((tile & 1) + u) * 0.5, ((tile >> 1) + v) * 0.5);
}
function gVert(x, y, z, nx, ny, nz, col, k, leaf) {
  const l = Math.hypot(nx, ny, nz) || 1;
  P.push(x, y, z); N.push(nx / l, ny / l, nz / l); C.push(col.r * k, col.g * k, col.b * k, leaf);
}
/** A card of leaves: centre, half-vectors right (r) and up (u), lit by shade(x, y, z) → _s. */
function gCard(c, r, u, tile, col, shade, leaf = 1) {
  const i0 = P.length / 3;
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const x = c[0] + r[0] * a + u[0] * b, y = c[1] + r[1] * a + u[1] * b, z = c[2] + r[2] * a + u[2] * b;
    shade(x, y, z);
    gVert(x, y, z, _s[0], _s[1], _s[2], col, _s[3], leaf);
    tileUv(tile, a * 0.5 + 0.5, b * 0.5 + 0.5);
  }
  I.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** A round limb through points [x, y, z, radius], n-sided, smooth. */
function gLimb(n, pts, col, k0, k1) {
  const i0 = P.length / 3;
  for (let j = 0; j < pts.length; j++) {
    const p = pts[j], q = pts[Math.min(j + 1, pts.length - 1)], o = pts[Math.max(j - 1, 0)];
    const d = unit([q[0] - o[0], q[1] - o[1], q[2] - o[2]]);
    const e = unit(cross(d, Math.abs(d[1]) > 0.8 ? [1, 0, 0] : [0, 1, 0])), f = cross(e, d);
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU, ca = Math.cos(a), sa = Math.sin(a);
      const nx = e[0] * ca + f[0] * sa, ny = e[1] * ca + f[1] * sa, nz = e[2] * ca + f[2] * sa;
      gVert(p[0] + nx * p[3], p[1] + ny * p[3], p[2] + nz * p[3], nx, ny, nz, col, lerp(k0, k1, j / (pts.length - 1)), 0);
      tileUv(T_BARK, i / n, clamp01(j / (pts.length - 1)));
    }
  }
  for (let j = 0; j < pts.length - 1; j++) for (let i = 0; i < n; i++) {
    const a = i0 + j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
    I.push(a, b, c, b, d, c);
  }
}
/** A dark closed core (an ellipsoid of 8 + 8 triangles) behind the leaves. */
function gCore(c, rx, ry, col, k) {
  const i0 = P.length / 3;
  const v = (x, y, z) => { gVert(c[0] + x * rx, c[1] + y * ry, c[2] + z * rx, x, y + 0.2, z, col, k * (0.75 + 0.35 * y), 1); tileUv(T_BARK, 0.5, 0.5); };
  v(0, 1, 0); for (let i = 0; i < 6; i++) v(Math.cos(i / 6 * TAU) * 0.86, 0.35, Math.sin(i / 6 * TAU) * 0.86);
  for (let i = 0; i < 6; i++) v(Math.cos((i + 0.5) / 6 * TAU) * 0.86, -0.35, Math.sin((i + 0.5) / 6 * TAU) * 0.86);
  v(0, -1, 0);
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    I.push(i0, i0 + 1 + j, i0 + 1 + i, i0 + 1 + i, i0 + 1 + j, i0 + 7 + i, i0 + 1 + j, i0 + 7 + j, i0 + 7 + i, i0 + 7 + i, i0 + 7 + j, i0 + 13);
  }
}
function gEnd() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('aCol', new THREE.Float32BufferAttribute(C, 4));
  g.setIndex(I);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  return g;
}
const C_WHITE = new THREE.Color(1, 1, 1);
const C_BARK = new THREE.Color('#645c52'), C_BARK_FIR = new THREE.Color('#5d5147'), C_BARK_DEAD = new THREE.Color('#7e766a');
const C_LEAF = new THREE.Color('#5d7036'), C_LEAF_TOP = new THREE.Color('#728141');
const C_FIR = new THREE.Color('#3f5a41'), C_FIR_TIP = new THREE.Color('#587350');
const C_PINE = new THREE.Color('#4e643d'), C_PINE_TIP = new THREE.Color('#6b7c4e');
const C_FROND = new THREE.Color('#6b8340'), C_SCRUB = new THREE.Color('#5e6c3d'), C_GRASS = new THREE.Color('#7b8449');
const _c = new THREE.Color();

/**
 * A broadleaf tree: trunk, limbs, and a crown of round clumps (`puffs`), each one a ball
 * of leaf cards. `o`: crown centre height, radii, clumps, cards per clump, seed.
 */
function geoBroad(o) {
  gStart();
  const rnd = natRng(o.seed), cy = o.cy, rx = o.rx, ry = o.ry, puffs = [];
  puffs.push([0.04 * (rnd() - 0.5), cy + ry * 0.62, 0.04 * (rnd() - 0.5), 0.19]);
  for (let i = 0; i < o.puffs; i++) {
    // a golden-angle spread over the crown's shell: ragged, but round from every side
    const h = 0.55 - 1.25 * ((i + 0.5) / o.puffs), a = i * 2.39996 + rnd() * 0.7, q = Math.sqrt(Math.max(0.05, 1 - h * h));
    const f = 0.54 + 0.32 * rnd();
    puffs.push([Math.cos(a) * q * rx * f, cy + h * ry * 0.82 + 0.05 * (rnd() - 0.5), Math.sin(a) * q * rx * f, (0.108 + 0.088 * rnd()) * (o.pr || 1)]);
  }
  gLimb(6, [[0, -0.15, 0, 0.052], [0.004, 0.02, 0, 0.036], [0.012, cy * 0.5, 0.008, 0.026], [0.02, cy * 0.95, 0.01, 0.015]], C_BARK, 0.75, 0.55);
  for (let i = 1; i < puffs.length; i += 3) {
    const p = puffs[i], y0 = cy * (0.42 + 0.35 * rnd());
    gLimb(3, [[0.01, y0, 0, 0.017], [p[0] * 0.55, lerp(y0, p[1], 0.62), p[2] * 0.55, 0.012], [p[0], p[1], p[2], 0.005]], C_BARK, 0.55, 0.35);
  }
  gCore([0, cy, 0], rx * 0.60, ry * 0.62, C_LEAF, 0.13);
  for (const p of puffs) {
    const shade = (x, y, z) => {
      // the light sees a clump on a crown on a tree, not a card
      const ax = x / rx, ay = (y - cy) / ry, az = z / rx, r = Math.hypot(ax, ay, az);
      const bx = (x - p[0]) / p[3], by = (y - p[1]) / p[3], bz = (z - p[2]) / p[3];
      _s[0] = ax * 0.62 + bx * 0.42; _s[1] = ay * 0.62 + by * 0.42 + 0.16; _s[2] = az * 0.62 + bz * 0.42;
      _s[3] = lerp(0.22, 1, smoothstep(0.42, 1.02, r)) * lerp(0.50, 1, smoothstep(-0.95, 0.55, ay)) * lerp(0.72, 1, smoothstep(-0.8, 0.5, by));
    };
    for (let k = 0; k < o.cards; k++) {
      const h = 1 - 2 * (k + 0.5) / o.cards, a = k * 2.39996 + rnd() * 1.2, q = Math.sqrt(1 - h * h);
      const d = [Math.cos(a) * q, h * 0.9 + 0.1, Math.sin(a) * q];
      // cards facing the middle of the crown would never be seen
      if (d[0] * p[0] / rx + d[1] * (p[1] - cy) / ry + d[2] * p[2] / rx < -0.45) continue;
      const m = unit([d[0] + (rnd() - 0.5) * 1.1, d[1] + (rnd() - 0.5) * 1.1, d[2] + (rnd() - 0.5) * 1.1]);
      const r = unit(cross(m, [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5])), u = cross(m, r), s = p[3] * (0.86 + 0.34 * rnd());
      const ct = [p[0] + d[0] * p[3] * 0.60, p[1] + d[1] * p[3] * 0.60, p[2] + d[2] * p[3] * 0.60];
      _c.copy(C_LEAF).lerp(C_LEAF_TOP, smoothstep(cy, cy + ry, ct[1]) * 0.8);
      gCard(ct, r.map((v) => v * s), u.map((v) => v * s), T_SPRAY, _c, shade);
    }
  }
  return gEnd();
}

/** A conifer: whorls of drooping boughs round a straight stem. `o`: first whorl, radius, whorls… */
function geoConifer(o) {
  gStart();
  const rnd = natRng(o.seed);
  const R = (y) => o.r * Math.pow(clamp01(1 - (y - o.y0) / (1.0 - o.y0)), o.pw) + 0.018;
  gLimb(5, [[0, -0.15, 0, 0.034], [0, 0.03, 0, 0.024], [0.004, 0.5, 0.003, 0.015], [0, 0.97, 0, 0.004]], C_BARK_FIR, 0.70, 0.45);
  // the shade between the boughs
  const i0 = P.length / 3;
  gVert(0, 0.90, 0, 0, 1, 0, o.col, 0.20, 1); tileUv(T_BARK, 0.5, 0.5);
  for (let i = 0; i <= 6; i++) {
    const a = i / 6 * TAU; gVert(Math.cos(a) * o.r * 0.40, o.y0 + 0.05, Math.sin(a) * o.r * 0.40, Math.cos(a), 0.25, Math.sin(a), o.col, 0.13, 1); tileUv(T_BARK, 0.5, 0.5);
  }
  for (let i = 0; i < 6; i++) I.push(i0, i0 + 2 + i, i0 + 1 + i);
  for (let w = 0; w < o.whorls; w++) {
    const t = w / (o.whorls - 1), y = lerp(o.y0 + 0.03, 0.945, Math.pow(t, 0.88)), n = Math.round(lerp(o.n0, 3, t));
    const a0 = rnd() * TAU;
    for (let i = 0; i < n; i++) {
      if (o.gap && rnd() < o.gap) continue;
      const a = a0 + (i / n) * TAU + (rnd() - 0.5) * 0.5, L = R(y) * (0.84 + 0.30 * rnd()), ca = Math.cos(a), sa = Math.sin(a);
      const dr = o.droop * (1 - 0.55 * t) + (rnd() - 0.5) * 0.16;       // the tip's fall, rise/run
      const f = unit([ca, -dr, sa]), roll = (i & 1 ? 1 : -1) * (0.35 + 0.75 * rnd());
      const s0 = [-sa, 0, ca], up = cross(s0, f), cr = Math.cos(roll), sr = Math.sin(roll);
      const s = [s0[0] * cr + up[0] * sr, s0[1] * cr + up[1] * sr, s0[2] * cr + up[2] * sr], h = L * (o.wid || 0.46) + 0.012;
      const c = [f[0] * L * 0.5, y + f[1] * L * 0.5, f[2] * L * 0.5];
      const yy = y;
      _c.copy(o.col).lerp(o.tip, 0.25 + 0.5 * rnd());
      gCard(c, f.map((v) => v * L * 0.5), s.map((v) => v * h), T_BOUGH, _c, (x, py, z) => {
        const q = Math.hypot(x, z), rr = q / Math.max(R(yy), 0.03);
        _s[0] = x / Math.max(q, 0.02) * 0.80; _s[1] = 0.62; _s[2] = z / Math.max(q, 0.02) * 0.80;
        _s[3] = lerp(0.20, 1, smoothstep(0.15, 0.95, rr)) * lerp(0.62, 1, t);
      });
    }
  }
  // the leader
  for (let k = 0; k < 2; k++) {
    const a = k * Math.PI / 2 + 0.4, h = 0.055;
    gCard([0, 0.965, 0], [0, 0.055, 0], [Math.cos(a) * h * 0.6, 0, Math.sin(a) * h * 0.6], T_BOUGH, o.tip, () => { _s[0] = 0; _s[1] = 1; _s[2] = 0; _s[3] = 1; });
  }
  return gEnd();
}

function geoPalm() {
  gStart();
  const rnd = natRng(0x9A17), top = [0.17, 0.90, 0.02];
  const trunk = [];
  for (let i = 0; i <= 5; i++) { const t = i / 5; trunk.push([0.17 * t * t, -0.12 + 1.03 * t, 0.02 * t, lerp(0.030, 0.017, Math.pow(t, 0.6))]); }
  gLimb(5, trunk, C_BARK_DEAD, 0.55, 0.62);
  for (let i = 0; i < 17; i++) {
    const a = i * 2.39996 + rnd() * 0.4, lift = lerp(0.95, -0.45, i / 16) + (rnd() - 0.5) * 0.2, L = 0.40 + 0.09 * rnd();
    const ca = Math.cos(a), sa = Math.sin(a), s = [-sa, 0, ca], w = 0.088;
    // three segments: up and out, over, and down
    let p = top.slice(), pit = lift;
    const i0 = P.length / 3;
    for (let k = 0; k <= 3; k++) {
      const nx = -ca * Math.sin(pit), ny = Math.cos(pit), nz = -sa * Math.sin(pit);
      for (const b of [-1, 1]) {
        gVert(p[0] + s[0] * w * b, p[1] - (b * b) * 0.012, p[2] + s[2] * w * b, nx + ca * 0.4, ny + 0.25, nz + sa * 0.4, C_FROND, lerp(0.55, 1.0, k / 3) * lerp(1, 0.6, i / 16), 1);
        tileUv(T_FROND, k / 3, b * 0.5 + 0.5);
      }
      p = [p[0] + ca * Math.cos(pit) * L / 3, p[1] + Math.sin(pit) * L / 3, p[2] + sa * Math.cos(pit) * L / 3];
      pit -= 0.52;
    }
    for (let k = 0; k < 3; k++) { const q = i0 + k * 2; I.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
  }
  return gEnd();
}

function geoBush() {
  gStart();
  const rnd = natRng(0xB05B), lumps = [[0.02, 0.34, 0.0, 0.34], [0.30, 0.20, 0.10, 0.25], [-0.24, 0.24, 0.20, 0.26], [-0.10, 0.17, -0.32, 0.23], [0.12, 0.56, -0.06, 0.20]];
  gCore([0, 0.22, 0], 0.34, 0.26, C_SCRUB, 0.14);
  lumps.forEach((p, j) => {
    const n = j === 0 ? 7 : 5;
    for (let k = 0; k < n; k++) {
      const h = 0.95 - 1.35 * (k + 0.5) / n, a = k * 2.39996 + j * 1.3 + rnd(), q = Math.sqrt(Math.max(0, 1 - h * h)), d = [Math.cos(a) * q, h, Math.sin(a) * q];
      const m = unit([d[0] + (rnd() - 0.5) * 1.2, d[1] + (rnd() - 0.5) * 0.9, d[2] + (rnd() - 0.5) * 1.2]);
      const r = unit(cross(m, [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5])), u = cross(m, r), s = p[3] * (0.80 + 0.45 * rnd());
      gCard([p[0] + d[0] * p[3] * 0.55, Math.max(0.05, p[1] + d[1] * p[3] * 0.55), p[2] + d[2] * p[3] * 0.55], r.map((v) => v * s), u.map((v) => v * s), T_SPRAY, C_SCRUB, (x, y, z) => {
        _s[0] = x * 1.0 + (x - p[0]) * 1.8; _s[1] = (y - 0.15) * 0.8 + (y - p[1]) * 1.6 + 0.25; _s[2] = z * 1.0 + (z - p[2]) * 1.8; _s[3] = lerp(0.40, 1.04, smoothstep(0.0, 0.62, y));
      });
    }
  });
  return gEnd();
}

/** A dead tree: a bleached, broken trunk and bare limbs. */
function geoSnag() {
  gStart();
  const rnd = natRng(0x54A6);
  gLimb(5, [[0, -0.15, 0, 0.042], [0.005, 0.10, 0, 0.030], [0.015, 0.55, 0.01, 0.021], [0.0, 0.96, 0.02, 0.006]], C_BARK_DEAD, 0.6, 1);
  for (let i = 0; i < 9; i++) {
    const y = 0.32 + 0.60 * (i / 9), a = i * 2.39996, l = 0.26 * (1 - 0.6 * (i / 9)) * (0.6 + 0.6 * rnd()), up = 0.35 + 0.5 * rnd();
    gLimb(3, [[0.01, y, 0.005, 0.011], [Math.cos(a) * l * 0.6, y + l * up * 0.4, Math.sin(a) * l * 0.6, 0.007], [Math.cos(a) * l, y + l * up, Math.sin(a) * l, 0.002]], C_BARK_DEAD, 0.8, 1);
  }
  return gEnd();
}

function geoReed() {
  gStart();
  for (let k = 0; k < 5; k++) {
    const a = k * Math.PI / 5 + 0.3, w = 0.30, ox = Math.cos(k * 2.4) * 0.12, oz = Math.sin(k * 2.4) * 0.12;
    gCard([ox, 0.42, oz], [Math.cos(a) * w, 0, Math.sin(a) * w], [0, 0.56, 0], T_GRASS, C_GRASS, (x, y) => { _s[0] = 0; _s[1] = 1; _s[2] = 0.2; _s[3] = lerp(0.35, 1, clamp01(y)); });
  }
  return gEnd();
}

/** A tuft of meadow grass (meadow.js): three cards leaning out from one foot, 1 high and about 1 wide. */
function geoTuft() {
  gStart();
  for (let k = 0; k < 3; k++) {
    const a = k * TAU / 3 + 0.2, c = Math.cos(a), s = Math.sin(a), w = 0.56 + 0.06 * k;
    gCard([c * 0.24, 0.47, s * 0.24], [-s * w, 0, c * w], [c * 0.20, 0.53, s * 0.20], T_GRASS, C_WHITE, (x, y) => { _s[0] = c * 0.8; _s[1] = 0.6; _s[2] = s * 0.8; _s[3] = lerp(0.92, 1.75, clamp01(y)); }, 1);
  }
  const g = gEnd(), q = g.attributes.aCol;
  for (let i = 0; i < q.count; i++) q.setW(i, g.attributes.position.getY(i) > 0.5 ? 1 : 0);      // (what sways: the top)
  return g;
}

/** A boulder: a ball cut by a handful of planes, worn round, a third of it in the ground. */
function geoRock() {
  gStart();
  const rnd = natRng(0x60CB), src = new THREE.IcosahedronGeometry(1, 1).attributes.position, cut = [], key = new Map();
  for (let i = 0; i < 9; i++) { const h = 1 - 2 * (i + 0.5) / 9, a = i * 2.39996 + rnd(), q = Math.sqrt(1 - h * h); cut.push([Math.cos(a) * q, h, Math.sin(a) * q, 0.62 + 0.24 * rnd()]); }
  for (let i = 0; i < src.count; i++) {
    const p = [src.getX(i), src.getY(i), src.getZ(i)], k = p.map((v) => Math.round(v * 1e4)).join();
    let id = key.get(k);
    if (id === undefined) {
      id = P.length / 3; key.set(k, id);
      const w = 1 + 0.10 * Math.sin(p[0] * 5.1 + p[1] * 3.3) + 0.07 * Math.sin(p[2] * 7.7 - p[0] * 4.0);
      const q = p.map((v) => v * w);
      for (const c of cut) { const d = q[0] * c[0] + q[1] * c[1] + q[2] * c[2] - c[3]; if (d > 0) { q[0] -= c[0] * d; q[1] -= c[1] * d; q[2] -= c[2] * d; } }
      P.push(q[0] * 0.72, 0.16 + q[1] * 0.60, q[2] * 0.66); N.push(0, 0, 0); U.push(q[0], q[1]);
      const o = 0.60 + 0.40 * clamp01(q[1] + 0.4); C.push(o, o, o, 0);
    }
    I.push(id);
  }
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const n = cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
    for (const q of [a, b, c]) { N[q] += n[0]; N[q + 1] += n[1]; N[q + 2] += n[2]; }
  }
  for (let i = 0; i < N.length; i += 3) { const n = unit([N[i], N[i + 1], N[i + 2]]); N[i] = n[0]; N[i + 1] = n[1]; N[i + 2] = n[2]; }
  return gEnd();
}

// ─────────────────────── 3. the far trees ───────────────────────
const IMP_ELS = [0, Math.PI / 8, Math.PI / 4, Math.PI * 75 / 180];     // the four camera heights
function farAtlas(list) {
  const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide,
    uniforms: { uLeaf: TREE_TEX.uLeaf, uB: { value: new THREE.Vector2() }, uE: { value: new THREE.Vector3() }, uMode: { value: 0 } },
    vertexShader: `attribute vec4 aCol; uniform vec2 uB; uniform vec3 uE;
varying vec2 vUv, vQ; varying vec4 vCol; varying vec3 vN, vP;
const float EL[4] = float[4]( ${IMP_ELS.map((e) => e.toFixed(5)).join(', ')} );
void main() {
  float a = float( gl_InstanceID % ${IMP_AZ} ) * ${(TAU / IMP_AZ).toFixed(6)}, e = EL[ gl_InstanceID / ${IMP_AZ} ];
  vec3 V = vec3( cos( e ) * sin( a ), sin( e ), cos( e ) * cos( a ) ), R = vec3( cos( a ), 0.0, -sin( a ) ), Up = cross( V, R );
  vec3 p = position - vec3( 0.0, uE.z, 0.0 );
  vec2 q = vec2( dot( p, R ) / uE.x, dot( p, Up ) / uE.y );
  vQ = q; q *= ${IMP_IN.toFixed(3)};
  vec2 t = ( uB + vec2( float( gl_InstanceID % ${IMP_AZ} ), float( gl_InstanceID / ${IMP_AZ} ) ) + 0.5 + 0.5 * q ) / 16.0;
  vUv = uv; vCol = aCol; vN = normal; vP = p;
  gl_Position = vec4( t * 2.0 - 1.0, -dot( p, V ) * 0.4, 1.0 );
}`,
    fragmentShader: `uniform sampler2D uLeaf; uniform int uMode; varying vec2 vUv, vQ; varying vec4 vCol; varying vec3 vN, vP;
${CARD_GLSL}
void main() {
  vec4 t = texture2D( uLeaf, vUv ); t.xyz /= max( t.a, 0.02 );
  if ( t.a < 0.42 || max( abs( vQ.x ), abs( vQ.y ) ) > 1.0 ) discard;
  vec3 n = normalize( normalize( vN ) + cardTilt( vP, vUv, t.xy - 0.5 ) * 1.25 );
  gl_FragColor = uMode == 0 ? vec4( sqrt( clamp( vCol.rgb * ( 0.22 + 1.25 * t.z ), 0.0, 1.0 ) ), 1.0 ) : vec4( n * 0.5 + 0.5, 1.0 );
}` });
  const sc = new THREE.Scene(), cam = new THREE.Camera(), ms = [];
  sc.matrixWorldAutoUpdate = false;
  for (let v = 0; v < list.length; v++) {
    const src = list[v], g = new THREE.InstancedBufferGeometry(), p = src.attributes.position;
    for (const k in src.attributes) g.setAttribute(k, src.attributes[k]);
    g.setIndex(src.index); g.instanceCount = IMP_AZ * IMP_EL;
    const m = new THREE.Mesh(g, mat);
    m.frustumCulled = false; m.visible = false; sc.add(m); ms.push(m);
    // how big a card it needs, whichever way it is turned
    let y0 = 9, y1 = -9, hw = 0, hh = 0;
    for (let i = 0; i < p.count; i++) { y0 = Math.min(y0, p.getY(i)); y1 = Math.max(y1, p.getY(i)); hw = Math.max(hw, Math.hypot(p.getX(i), p.getZ(i))); }
    const cy = (Math.max(y0, -0.05) + y1) / 2;
    for (let i = 0; i < p.count; i++) for (const e of IMP_ELS) hh = Math.max(hh, Math.abs(p.getY(i) - cy) * Math.cos(e) * (p.getY(i) < -0.05 ? 0.6 : 1) + Math.hypot(p.getX(i), p.getZ(i)) * Math.sin(e));
    // (a card's corners are empty, so they may fall outside; bare wood may not)
    const k = v === IMP_SNAG ? 1.02 : 0.88;
    TREE_TEX.uImpE.value[v] = new THREE.Vector3(hw * k, Math.max(Math.min(hh, Math.max(hw, (y1 - y0) * 0.52) * 1.12) * k, (y1 - cy) * 1.03), cy);
  }
  while (TREE_TEX.uImpE.value.length < IMP_N) TREE_TEX.uImpE.value.push(new THREE.Vector3(0.5, 0.5, 0.5));
  for (const mode of [0, 1]) {
    const rt = new THREE.WebGLRenderTarget(2048, 2048, { generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    if (!mode) natCompile(rt, sc, cam);
    natBake(rt, () => {
      const auto = renderer.autoClear;
      renderer.clear(); renderer.autoClear = false;
      for (let v = 0; v < ms.length; v++) {
        mat.uniforms.uMode.value = mode; mat.uniforms.uB.value.set((v & 1) * IMP_AZ, (v >> 1) * IMP_EL);
        mat.uniforms.uE.value.copy(TREE_TEX.uImpE.value[v]);
        ms[v].visible = true; renderer.render(sc, cam); ms[v].visible = false;
      }
      renderer.autoClear = auto;
    });
    (mode ? TREE_TEX.uImpN : TREE_TEX.uImpC).value = rt.texture;
  }
}

if (NATURE) natQuiet(() => {
  leafSheet();
  const A = TREE_GEO;
  A.broad = geoBroad({ seed: 0xB1, cy: 0.63, rx: 0.48, ry: 0.36, puffs: 16, cards: 8 });
  A.broad2 = geoBroad({ seed: 0xB2, cy: 0.60, rx: 0.44, ry: 0.41, puffs: 14, cards: 8, pr: 1.08 });
  A.conifer = geoConifer({ seed: 0xC1, y0: 0.09, r: 0.36, pw: 0.92, whorls: 15, n0: 7, droop: 0.42, col: C_FIR, tip: C_FIR_TIP });
  A.conifer2 = geoConifer({ seed: 0xC2, y0: 0.24, r: 0.36, pw: 0.62, whorls: 11, n0: 6, droop: 0.10, gap: 0.14, wid: 0.52, col: C_PINE, tip: C_PINE_TIP });
  A.palm = geoPalm(); A.bush = geoBush(); A.snag = geoSnag(); A.reed = geoReed(); A.rock = geoRock(); A.tuft = geoTuft();
  farAtlas([A.broad, A.broad2, A.conifer, A.conifer2, A.palm, A.snag, A.bush]);
  // the far trees' own card: (−1..1)², stretched and turned by the shader
  const q = new THREE.BufferGeometry();
  q.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  q.setIndex([0, 1, 2, 0, 2, 3]);
  A.card = q;
}, 0x7EEA);
if (NATURE && G.dev) window.__TREEART = { tex: TREE_TEX, geo: TREE_GEO };

export {
  CARD_GLSL,
  IMP_AZ,
  IMP_BROAD,
  IMP_BROAD2,
  IMP_BUSH,
  IMP_CON,
  IMP_CON2,
  IMP_EL,
  IMP_ELS,
  IMP_IN,
  IMP_N,
  IMP_PALM,
  IMP_SNAG,
  TREE_GEO,
  TREE_TEX,
};
