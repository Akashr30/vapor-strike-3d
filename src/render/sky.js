// VAPOR STRIKE — src/render/sky.js

import * as THREE from 'three';
import { registerSystem } from '../core/boot.js';
import { camera, scene } from './renderer.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SKY & LIGHTING
// Gradient dome (hand-written ShaderMaterial) + sun disc/glow aligned to the
// DirectionalLight. Fog colour == the dome's horizon band, so the sea, the sky
// and the fog all dissolve into the same haze instead of looking pasted on.
// ══════════════════════════════════════════════════════════════
// ahead, well off to the left and low: cross-lights the jet's facets instead of
// back-lighting it into a silhouette, and keeps the glitter path in frame.
const SUN_DIR = new THREE.Vector3(-0.60, 0.248, -0.76).normalize();
const C_ZENITH  = new THREE.Color('#0f3d78');
const C_MID     = new THREE.Color('#5f9ed6');
// COOL, pale haze — see the day key in TOD_KEYS for why this must not be khaki.
const C_HORIZON = new THREE.Color('#c6d3d8');   // haze band — also the fog colour
const C_SUNHAZE = new THREE.Color('#ffdcb0');   // warm bloom the sun paints on the haze
const C_SUN     = new THREE.Color('#ffe1ae');

scene.background = C_HORIZON.clone();           // fallback if the dome ever fails
// 520/3400, not 380/2500: against a 4200-unit sea grid the old far plane left a wide band
// of flat unbroken haze above the water, and killed the sea's colour long before its edge.
scene.fog = new THREE.Fog(C_HORIZON.getHex(), 520, 3400);

const skyMat = new THREE.ShaderMaterial({
  uniforms: {
    uZenith: { value: C_ZENITH }, uMid: { value: C_MID },
    uHorizon: { value: C_HORIZON }, uSun: { value: C_SUN },
    uSunHaze: { value: C_SUNHAZE }, uSunDir: { value: SUN_DIR },
  },
  vertexShader: `
    varying vec3 vDir;
    void main(){
      vDir = position;                      // dome is re-centred on the camera each frame
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: `
    uniform vec3 uZenith, uMid, uHorizon, uSun, uSunHaze, uSunDir;
    varying vec3 vDir;
    void main(){
      vec3 d = normalize(vDir);
      float y = d.y;
      vec3 col = mix(uMid, uZenith, pow(clamp(y, 0.0, 1.0), 0.60));
      // 6.5 and 0.62, not 4.1 and 0.92: the haze was climbing two thirds of the dome at
      // near-full strength, so the horizon colour WAS the sky and the gradient was gone.
      float haze = exp(-max(y, 0.0) * 6.5);                 // 1 at the horizon, 0 overhead
      col = mix(col, uHorizon, haze * 0.62);
      float sd = max(dot(d, uSunDir), 0.0);
      // warm the sun side by MIXING (adding warm over blue would go magenta)
      col = mix(col, uSunHaze, pow(sd, 3.6) * 0.58 * (0.40 + 0.60 * haze));
      col += uSun * (pow(sd, 2600.0) * 2.2 + pow(sd, 90.0) * 0.22);
      // A tighter, brighter band hugging the waterline: aerial perspective piles up
      // along the longest sight-line, so the last degree above the sea is always the
      // palest part of the sky. Held strictly ABOVE y=0 (the smoothstep) so the
      // below-horizon region stays exactly uHorizon and the seam with the fogged
      // edge of the ocean plane cannot open. Widens a little on the sun side.
      // haze^5 == exp(-20.5*y): a tight band for four multiplies instead of a second
      // exp(), and the linear clamp replaces a smoothstep. Measured 4.8 ms/frame on the
      // software rasteriser for the naive version — the dome is half the screen.
      float h2 = haze * haze;
      float band = h2 * h2 * haze * clamp(y * 33.0, 0.0, 1.0);
      col = mix(col, uHorizon * 1.10 + uSunHaze * (0.045 + 0.10 * sd * sd), band * 0.46);
      col = mix(col, uHorizon, clamp(-y * 5.0, 0.0, 1.0));   // below-horizon == fog, no seam
      gl_FragColor = vec4(col, 1.0);
    }`,
  side: THREE.BackSide, depthWrite: false, fog: false,
});
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(4600, 32, 20), skyMat);
skyDome.renderOrder = -1;
skyDome.frustumCulled = false;
scene.add(skyDome);

// ── sun disc + additive glow (billboarded sprites, procedural canvas gradients) ──
function radialTex(stops, size = 128) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const s of stops) gr.addColorStop(s[0], s[1]);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const sunGroup = new THREE.Group();
{
  // near-neutral falloff: a warm additive halo over blue sky turns magenta
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialTex([[0, 'rgba(255,248,232,0.34)'], [0.16, 'rgba(255,244,222,0.13)'],
                    [0.46, 'rgba(255,240,216,0.03)'], [1, 'rgba(255,240,216,0)']], 160),
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false,
  }));
  glow.scale.setScalar(430);
  const disc = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialTex([[0, 'rgba(255,253,246,1)'], [0.34, 'rgba(255,250,238,1)'],
                    [0.44, 'rgba(255,244,224,0.45)'], [0.60, 'rgba(255,240,218,0.06)'],
                    [1, 'rgba(255,240,218,0)']], 96),
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false,
  }));
  disc.scale.setScalar(135);
  sunGroup.add(glow, disc);
  sunGroup.frustumCulled = false;
}
scene.add(sunGroup);

// ── lights: warm key on the sun axis, cool sky/sea fill, cool rim from behind ──
const sunLight = new THREE.DirectionalLight(0xffdcae, 2.85);
sunLight.position.copy(SUN_DIR).multiplyScalar(300);
scene.add(sunLight);
// ground colour is WARM (0x3a3428, not 0x21384a): bounce off land and sea is not blue,
// and with a blue ground term every steep terrain face was lit only by sky and read navy
scene.add(new THREE.HemisphereLight(0x9cc0e8, 0x3a3428, 1.25));
const rimLight = new THREE.DirectionalLight(0x9cc4ff, 0.85);   // separates the jet's facets
rimLight.position.set(0.62, 0.30, 0.95).multiplyScalar(300);
scene.add(rimLight);

// dome + sun ride with the camera so the sky never "runs out"
registerSystem('sky', 31, () => {
  skyDome.position.copy(camera.position);
  sunGroup.position.copy(camera.position).addScaledVector(SUN_DIR, 3000);
}, { always: true });

export {
  C_HORIZON,
  SUN_DIR,
  rimLight,
  skyDome,
  skyMat,
  sunGroup,
  sunLight,
};
