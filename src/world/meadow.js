// VAPOR STRIKE — src/world/meadow.js

import * as THREE from 'three';
import { G, registerSystem } from '../core/boot.js';
import { FX_LOW, camera, renderer, scene } from '../render/renderer.js';
import { NATURE, natQuiet } from './nature.js';
import { natBake, natCompile, natSoon } from './landArt.js';
import { NOISE_GLSL, SUN_GLSL } from './land.js';
import { seaShore } from './ocean.js';
import { islGen, islMat, islMeshes, islands } from './world.js';
import { _terOX, _terOZ, terMesh, terrainElev } from './terrain.js';
import { TREE_GEO } from './treeArt.js';
import { treeMaterial } from './trees.js';

// ══════════════════════════════════════════════════════════════
// SECTION: MEADOW — the grass that stands up round the camera  (order 36.6, NATURE only)
//
// From the air the ground's own sheet is the grass (landArt.js). Flying low it has to stand
// up: some twelve thousand tufts, all in ONE draw call, and the processor places none of them.
// The vertex shader does: instance k is a cell of a lattice that lies still in the world while
// the window over it moves with the camera (so nothing slides), and what grows in a cell is
// hashed from its number (so the same spot always grows the same tuft).
//  • WHERE IT STANDS is read from the sea's height map (shore.js): the ground AS DRAWN.
//  • WHAT IT STANDS ON is read from a second small map, made here: the land round the
//    camera painted from straight above, its own colour, and in alpha how much of it is
//    meadow (no tuft on sand, rock, snow or under water; fewer under trees). So a tuft
//    always has the colour of the ground it stands in, and no edge shows where they end.
//  • IT THINS OUT, it does not end: every tuft has its own reach and sinks into the ground
//    at the end of it.
// They are lit by the trees' own material (treeMaterial, with another vertex shader).
// ══════════════════════════════════════════════════════════════
const MD_N = 112, MD_CELL = 2.6;           // the window, in cells, and one cell in world units
const MD_R = 200, MD_AHEAD = 95;           // no tuft beyond this; the window lies this far ahead of the eye
const MD_LOW_N = 76, MD_LOW_R = 128;       // …on a machine that cannot keep up
const MAP_S = 512, MAP_R = 340;            // the map of the ground: texels, half its side in world units
const MD_U = { uMid: { value: new THREE.Vector2() }, uMdN: { value: MD_N }, uMdR: { value: MD_R }, uMdA: { value: new THREE.Vector3() },
  uMead: { value: null }, uMeadC: { value: new THREE.Vector2(1e6, 1e6) } };

const MD_PARS = `
varying vec4 vTrF; varying vec3 vTrC; varying vec2 vTrU;
attribute vec4 aCol;
uniform sampler2D uMead, seaGround;
uniform vec2 uMid, uMeadC, seaGC;
uniform vec3 uMdA;
uniform float uTime, uMdR;
uniform int uMdN;
${NOISE_GLSL}${SUN_GLSL}
uint mdH( uvec3 p ) { p *= uvec3( 374761393u, 668265263u, 2246822519u ); uint h = p.x + p.y + p.z; h = ( h ^ ( h >> 13 ) ) * 1274126177u; return h ^ ( h >> 16 ); }
vec4 mdRnd( ivec2 c, uint s ) { uint h = mdH( uvec3( uint( c.x + 1048576 ), uint( c.y + 1048576 ), s ) ), k = mdH( uvec3( h, s, 77u ) );
  return vec4( float( h & 65535u ), float( h >> 16 ), float( k & 65535u ), float( k >> 16 ) ) / 65535.0; }
vec4 mdGround( vec2 p ) { return textureLod( seaGround, ( p - seaGC ) / ${seaShore ? (seaShore.R * 2).toFixed(1) : '1.0'} + 0.5, 0.0 ); }`;
const MD_VERT = `
vec3 trP = vec3( 0.0 ), objectNormal = vec3( 0.0, 1.0, 0.0 ); float trA = 0.0;
vTrF = vec4( 0.0 ); vTrC = vec3( 0.0 ); vTrU = uv;
{
  ivec2 c = ivec2( uMid ) + ivec2( gl_InstanceID % uMdN, gl_InstanceID / uMdN ) - uMdN / 2;
  vec4 h = mdRnd( c, 5u );
  vec2 p = ( vec2( c ) + h.xy ) * ${MD_CELL.toFixed(2)}, e = abs( p - uMid * ${MD_CELL.toFixed(2)} ) / ( float( uMdN ) * ${(MD_CELL / 2).toFixed(3)} ), m = ( p - uMeadC ) / ${(MAP_R * 2).toFixed(1)} + 0.5;
  float R = uMdR * mix( 0.42, 1.0, h.z ), far = distance( p, uMdA.xz );
  if ( far < R && max( abs( m.x - 0.5 ), abs( m.y - 0.5 ) ) < 0.495 ) {
    vec4 g = textureLod( uMead, m, 0.0 );
    // (in groups, with short grass between them: evenly spread they are dots on a cloth)
    float herd = natN( p * 0.105 + 1.7 ) * 0.65 + 0.35 * natN( p * 0.31 + 9.1 );
    float s = smoothstep( 0.0, 0.30, g.a * smoothstep( 0.24, 0.72, herd ) - 0.62 * h.w );
    if ( s > 0.0 ) {
      vec4 q = mdGround( p ), k = mdRnd( c, 9u );
      float y = q.r, d = distance( vec3( p.x, y, p.y ), uMdA );
      trA = s * ( 1.0 - smoothstep( 0.70 * R, R, d ) ) * ( 1.0 - smoothstep( 0.86, 1.0, max( e.x, e.y ) ) ) * smoothstep( 3.0, 11.0, d );
      if ( trA > 0.02 ) {
        // it grows tall in some places and short in others, and where it is tall it is drier
        float tall = natN( p * 0.043 + 7.3 ), dry = clamp( 0.55 * k.x + 0.75 * natN( p * 0.021 + 3.1 ) - 0.15, 0.0, 1.0 );
        float H = mix( 0.60, 1.75, tall * tall ) * mix( 0.72, 1.28, k.y ) * trA, W = mix( 1.00, 1.55, k.z ) * ( 0.55 + 0.45 * trA ) * mix( 0.95, 1.20, tall );
        float a = k.w * 6.2832, ca = cos( a ), sa = sin( a );
        vec3 v = vec3( position.x * W, position.y * H, position.z * W );
        v.xz = vec2( ca * v.x - sa * v.z, sa * v.x + ca * v.z );
        v.xz += aCol.a * H * ( 0.10 * vec2( h.w - 0.5, k.y - 0.5 ) + 0.045 * vec2( sin( uTime * 1.7 + p.x * 0.11 + p.y * 0.05 ), cos( uTime * 1.4 + p.y * 0.12 ) ) );
        // (the hill it stands on, from the height map: it follows the slope and takes its light)
        vec2 gr = vec2( mdGround( p + vec2( 5.0, 0.0 ) ).r - mdGround( p - vec2( 5.0, 0.0 ) ).r, mdGround( p + vec2( 0.0, 5.0 ) ).r - mdGround( p - vec2( 0.0, 5.0 ) ).r ) / 10.0;
        trP = vec3( p.x + v.x, y - 0.10 + v.y + dot( gr, v.xz ), p.y + v.z );
        vec3 lean = vec3( ca * normal.x - sa * normal.z, normal.y, sa * normal.x + ca * normal.z );
        objectNormal = normalize( normalize( vec3( -gr.x, 1.0, -gr.y ) ) + 0.45 * lean );
        float rise = uNatSun.y / max( length( uNatSun.xz ), 1e-3 );
        vTrF = vec4( 1.0, 0.0, smoothstep( -0.030, 0.045, rise - q.a ) * cloudLight( trP, 0.0 ) * treeLight( trP + vec3( 0.0, 0.5, 0.0 ) ), 0.9 );
        vTrC = 0.98 * g.rgb * g.rgb * aCol.rgb * mix( vec3( 0.98, 1.03, 0.94 ), vec3( 1.22, 1.16, 1.00 ), dry ) * mix( 0.85, 1.15, k.x );
      }
    }
  }
}`;
const MD_POS = `#include <project_vertex>
if ( trA <= 0.02 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );`;

if (NATURE && seaShore && seaShore.U.seaGround.value) {
  let bake = null, mesh = null, mat = null;
  natQuiet(() => {
    // ── the ground round the camera, from above
    const map = new THREE.WebGLRenderTarget(MAP_S, MAP_S, { generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const C = MD_U.uMeadC.value;
    const look = new THREE.ShaderMaterial({ side: THREE.DoubleSide, vertexColors: true, uniforms: { uC: { value: C } },
      vertexShader: `attribute vec4 aNat, aMat; uniform vec2 uC; varying vec3 vC; varying vec4 vG; varying float vY;
void main() { vec4 w = modelMatrix * vec4( position, 1.0 ); vC = color; vG = vec4( max( -aNat.y, 0.0 ), max( aNat.y, 0.0 ), aMat.x, aMat.y ); vY = w.y;
  gl_Position = vec4( ( w.xz - uC ) / ${MAP_R.toFixed(1)}, clamp( -w.y / 600.0, -0.99, 0.99 ), 1.0 ); }`,
      fragmentShader: `varying vec3 vC; varying vec4 vG; varying float vY;
void main() {
  float k = ( 1.0 - smoothstep( 0.12, 0.46, vG.x ) ) * ( 1.0 - smoothstep( 0.16, 0.40, vG.y ) ) * ( 1.0 - smoothstep( 0.24, 0.52, vG.z ) ) * smoothstep( 1.2, 4.0, vY );
  gl_FragColor = vec4( sqrt( clamp( vC, 0.0, 1.0 ) ), k * mix( 1.0, 0.60, vG.w ) );
}` });
    const sc = new THREE.Scene(), cam = new THREE.Camera();
    sc.matrixWorldAutoUpdate = false;
    const ter = new THREE.Mesh(terMesh.geometry, look), isl = islMeshes.map((m) => new THREE.Mesh(m.geometry, look));
    for (const m of [ter, ...isl]) { m.frustumCulled = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false; sc.add(m); }
    natCompile(map, sc, cam);
    bake = natBake(map, () => {
      C.set(_terOX, _terOZ);
      ter.geometry = terMesh.geometry;           // (the terrain draws from two copies in turn)
      ter.matrixWorld.makeTranslation(_terOX, 0, _terOZ);
      renderer.clear();
      renderer.render(sc, cam);
    });
    MD_U.uMead.value = map.texture;
    // ── the tufts
    const src = TREE_GEO.tuft, geo = new THREE.InstancedBufferGeometry();
    for (const n in src.attributes) geo.setAttribute(n, src.attributes[n]);
    geo.setIndex(src.index); geo.instanceCount = MD_N * MD_N;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    mat = treeMaterial(2, { name: 'meadow', pars: MD_PARS, vert: MD_VERT, pos: MD_POS,
      uniforms: { ...MD_U, seaGround: seaShore.U.seaGround, seaGC: seaShore.U.seaGC } });
    mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.visible = false;
    mesh.renderOrder = -0.4;                     // before the ground: what they hide is then never painted
    const eye = MD_U.uMdA.value, dir = new THREE.Vector3();
    mesh.onBeforeRender = (r, s, c) => {
      c.getWorldPosition(eye); c.getWorldDirection(dir);
      const l = Math.hypot(dir.x, dir.z), k = l > 0.05 ? MD_AHEAD * (MD_U.uMdR.value / MD_R) * Math.min(1, l * 1.4) / l : 0;
      MD_U.uMid.value.set(Math.round((eye.x + dir.x * k) / MD_CELL), Math.round((eye.z + dir.z * k) / MD_CELL));
    };
    scene.add(mesh); natSoon(mesh);
  }, 0x4D454144);
  let ox = _terOX, oz = _terOZ, gen = islGen, tick = 0;
  /** Is any land near enough below for a tuft to show? (asked every few frames) */
  const near = () => {
    const p = camera.position, R = MD_U.uMdR.value + 20;
    for (let k = 0; k < 13; k++) {
      const a = k * 1.0472, r = k === 0 ? 0 : k < 7 ? 95 : 190, y = terrainElev(p.x + Math.cos(a) * r, p.z + Math.sin(a) * r);
      if (y > 0 && p.y - y < R) return true;
    }
    for (const o of islands) if (o.live && Math.hypot(o.x - p.x, o.z - p.z) < o.R * 2 + R) return true;
    return false;
  };
  registerSystem('meadow', 36.6, () => {
    mat.color.copy(islMat.color);
    if (ox !== _terOX || oz !== _terOZ || gen !== islGen) { ox = _terOX; oz = _terOZ; gen = islGen; bake(); }
    const n = FX_LOW ? MD_LOW_N : MD_N;
    if (MD_U.uMdN.value !== n) { MD_U.uMdN.value = n; mesh.geometry.instanceCount = n * n; MD_U.uMdR.value = FX_LOW ? MD_LOW_R : MD_R; }
    if (tick++ % 6 === 0) mesh.visible = near();
  }, { always: true });
  if (G.dev) window.__MEADOW = { U: MD_U, mesh };
}
