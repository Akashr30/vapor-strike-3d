// VAPOR STRIKE — src/world/seaArt.js

import * as THREE from 'three';
import { renderer } from '../render/renderer.js';
import { NATURE, natQuiet, natRng } from './nature.js';
import { TILE_GLSL, natBake, natCompile } from './landArt.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SEA ART — the two wave sheets the open sea is made of (NATURE only)
//
// Water looks like water because of the SPREAD of its waves: hundreds of them, most
// running with the wind, the long ones in step and the short ones every which way. Two
// tiling sheets hold that, each the sum of a few hundred real waves, computed by a
// shader once at boot:
//   WIND  the wind sea: crests ~30–130 units apart, long-crested, running along +u
//   CHOP  what rides on it: 1.5–30 units, spread wide. Equally steep at every size, as
//         real chop is, so waves.js can use the same sheet again at a seventh of the size
// A texel is (slope along u, slope along v, height, white): slopes and height in world
// units for a sheet laid out at its own size; `white` is where the wind sea breaks (with
// the foam it leaves behind), and in the chop sheet the lace that foam is torn into.
//
// The steps: (1) add the waves up, with how far each pushes the water sideways; (2) push
// it: water piles up into narrow crests between broad troughs, and where it would fold
// over itself, it breaks; (3) slopes of the result.
// ══════════════════════════════════════════════════════════════
const SEA_S = 512;
const WIND_T = 420, CHOP_T = 61;           // each sheet's own size, world units
const WIND_SLOPE = 0.074, CHOP_SLOPE = 0.150;   // rms steepness

const ADD_FRAG = `
uniform highp sampler2D uWaves;
uniform int uCount;
void main() {
  vec2 uv = gl_FragCoord.xy / ${SEA_S.toFixed(1)};
  vec3 r = vec3( 0.0 );
  for ( int i = 0; i < uCount; i ++ ) {
    vec4 w = texelFetch( uWaves, ivec2( i, 0 ), 0 );
    float p = 6.28318530718 * dot( w.xy, uv ) + w.w;
    r += w.z * vec3( cos( p ), normalize( w.xy ) * sin( p ) );
  }
  gl_FragColor = vec4( r, 1.0 );
}`;
const PUSH_FRAG = `
uniform highp sampler2D uA;
uniform float uT, uChop;
void main() {
  vec2 p = gl_FragCoord.xy / ${SEA_S.toFixed(1)}, q = p;
  for ( int i = 0; i < 12; i ++ ) q = mix( q, p + uChop / uT * texture2D( uA, q ).yz, 0.7 );
  const vec2 e = vec2( ${(1 / SEA_S).toFixed(8)}, 0.0 );
  float k = uChop * ${(SEA_S / 2).toFixed(1)} / uT;
  vec2 a = k * ( texture2D( uA, q + e.xy ).yz - texture2D( uA, q - e.xy ).yz ), b = k * ( texture2D( uA, q + e.yx ).yz - texture2D( uA, q - e.yx ).yz );
  gl_FragColor = vec4( texture2D( uA, q ).x, ( 1.0 - a.x ) * ( 1.0 - b.y ) - a.y * b.x, 0.0, 1.0 );
}`;
const SLOPE_FRAG = `
uniform highp sampler2D uB;
uniform float uT;
uniform int uKind;
${TILE_GLSL}
void main() {
  vec2 uv = gl_FragCoord.xy / ${SEA_S.toFixed(1)};
  const vec2 e = vec2( ${(1 / SEA_S).toFixed(8)}, 0.0 );
  vec4 c = texture2D( uB, uv );
  vec2 s = vec2( texture2D( uB, uv + e.xy ).x - texture2D( uB, uv - e.xy ).x, texture2D( uB, uv + e.yx ).x - texture2D( uB, uv - e.yx ).x ) * ${(SEA_S / 2).toFixed(1)} / uT;
  float w = 0.0;
  if ( uKind == 0 ) {
    // breaking: a sharp front on the crest, and the foam it left on the water it came over
    for ( int i = 0; i < 20; i ++ ) {
      float t = float( i ) / 20.0;
      vec4 q = texture2D( uB, uv + vec2( t * 21.0 / uT, 0.0 ) );
      w = max( w, smoothstep( 0.60, 0.25, q.y ) * smoothstep( 0.1, 0.9, q.x ) * pow( 1.0 - t, 1.6 ) );
    }
  } else {
    // lace: a net of bubbles round open holes, at two sizes
    ivec2 id;
    vec2 q = uv + 0.050 * vec2( fbm( uv, 6, 4, 5u ), fbm( uv + 0.41, 6, 4, 7u ) );
    vec4 a = cells( q, 11, 91u, id ), b = cells( q + 0.013, 27, 93u, id );
    float n = fbm( uv, 7, 4, 95u );
    w = clamp( 0.62 * ( 1.0 - smoothstep( 0.02, 0.38, a.y - a.x ) ) + 0.46 * ( 1.0 - smoothstep( 0.02, 0.42, b.y - b.x ) ) + 0.55 * n, 0.0, 1.0 );
  }
  gl_FragColor = vec4( s, c.x, w );
}`;

/** The waves of a sheet, (cycles along u, cycles along v, height, phase) each, scaled to rms steepness `slope`. */
function waveList(kind, T, slope) {
  const rnd = natRng(kind ? 0x43484F50 : 0x57494E44), L = [];
  const add = (m, n, a) => L.push([m, n, a * Math.sqrt(-2 * Math.log(1 - 0.98 * rnd())), rnd() * Math.PI * 2]);
  if (!kind) {
    // every wave that fits the sheet, by a wind-sea spectrum peaked at 72 units
    const kp = T / 72;
    for (let m = 1; m <= 15; m++) for (let n = -12; n <= 12; n++) {
      const k = Math.sqrt(m * m + n * n);
      if (k < 2.6 || k > 15.5) continue;
      const s = 11 * Math.pow(Math.min(kp / k, k / kp), 0.9) + 2;      // the peak runs truest to the wind
      const e = Math.pow(k, -4) * Math.exp(-1.25 * (kp / k) * (kp / k)) * Math.pow(Math.cos(Math.atan2(n, m) / 2), 2 * s);
      add(m, n, Math.sqrt(e));
    }
  } else {
    for (let i = 0; i < 340; i++) {
      const k = 2 * Math.pow(2, 4.3 * (i + rnd()) / 340);
      const a = (rnd() + rnd() + rnd() - 1.5) * (1.5 + 0.9 * i / 340);
      const m = Math.round(Math.cos(a) * k), n = Math.round(Math.sin(a) * k);
      if (m || n) add(m, n, 1 / Math.sqrt(m * m + n * n));
    }
  }
  let v = 0;
  for (const w of L) v += 0.5 * (w[2] * Math.PI * 2 / T) ** 2 * (w[0] * w[0] + w[1] * w[1]);
  for (const w of L) w[2] *= slope / Math.sqrt(v);
  return L;
}

/** Uniform slots of the two sheets; `on` stays false where a GPU cannot draw into them. */
const SEA_TEX = { on: false, uWind: { value: null }, uChopT: { value: null } };
if (NATURE && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'))) natQuiet(() => {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), sc = new THREE.Scene();
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const rtOf = (mips) => new THREE.WebGLRenderTarget(SEA_S, SEA_S, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: mips,
    minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: mips ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1 });
  const matOf = (uniforms, fragmentShader) => new THREE.ShaderMaterial({ uniforms, fragmentShader, depthTest: false, depthWrite: false,
    vertexShader: 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }' });
  const A = rtOf(false), B = rtOf(false);
  const uT = { value: 1 };
  const add = matOf({ uWaves: { value: null }, uCount: { value: 0 } }, ADD_FRAG);
  const push = matOf({ uA: { value: A.texture }, uT, uChop: { value: 1 } }, PUSH_FRAG);
  const slope = matOf({ uB: { value: B.texture }, uT, uKind: { value: 0 } }, SLOPE_FRAG);
  const m = new THREE.Mesh(tri, add);
  m.frustumCulled = false; sc.add(m);
  const pass = (mat, rt) => { m.material = mat; renderer.setRenderTarget(rt); renderer.render(sc, cam); };
  natCompile(A, [add, push, slope]);
  [['uWind', WIND_T, WIND_SLOPE, 2.9], ['uChopT', CHOP_T, CHOP_SLOPE, 1.3]].forEach(([slot, T, rms, chop], kind) => {
    const L = waveList(kind, T, rms);
    const waves = new THREE.DataTexture(new Float32Array(L.flat()), L.length, 1, THREE.RGBAFormat, THREE.FloatType);
    waves.needsUpdate = true;
    const rt = rtOf(true);
    natBake(rt, () => {
      uT.value = T; add.uniforms.uWaves.value = waves; add.uniforms.uCount.value = L.length;
      push.uniforms.uChop.value = chop; slope.uniforms.uKind.value = kind;
      pass(add, A); pass(push, B); pass(slope, rt);
      if (kind) { A.dispose(); B.dispose(); }    // (made again if the context is ever restored)
    });
    SEA_TEX[slot].value = rt.texture;
  });
  SEA_TEX.on = true;
}, 0x53454131);

export {
  CHOP_SLOPE,
  CHOP_T,
  SEA_TEX,
  WIND_SLOPE,
  WIND_T,
};
