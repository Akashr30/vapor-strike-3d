// VAPOR STRIKE — src/player/player.js

import * as THREE from 'three';
import { G } from '../core/boot.js';
import { scene } from '../render/renderer.js';
import { createSu57 } from '../entities/su57/factory.js';

// ══════════════════════════════════════════════════════════════
// SECTION: PLAYER
// jet  = world position + heading (steering math writes here)
// model = cosmetic bank/bob ONLY. Never put heading on the model.
// ══════════════════════════════════════════════════════════════
const jet = new THREE.Group();
const jetModel = new THREE.Group();
jetModel.add(createSu57({ livery: 'player', detail: 'high' }));
jet.add(jetModel);
jet.position.set(0, 96, 0);
scene.add(jet);

G.player = {
  root: jet, model: jetModel,
  speed: 90, baseSpeed: 90, boostSpeed: 165,
  boosting: false,
  pitchInput: 0, rollInput: 0,
  // written every frame by FLIGHT; camera / FX / HUD / audio read them
  boost01: 0,      // 0..1 how far into the afterburner the speed actually is
  bank: 0,         // radians, + = rolled right (cosmetic, drives the turn)
  climb: 0,        // radians, + = nose up
  turn01: 0,       // 0..1 |bank| — "am I in a hard turn" for vapor/g-load
  // soft envelope FLIGHT keeps the jet inside; step 12 may retune these
  altFloor: 12, altCeil: 640,
  vel: new THREE.Vector3(),
  // gun/missile muzzle, in world space (nose is local −Z)
  nosePos(v3) { return this.model.localToWorld(v3.set(0, 0.02, -6.25)); },
  // normalized world forward
  forward(v3) { return v3.set(0, 0, -1).applyQuaternion(this.root.quaternion); },
};

export {
  jet,
};
