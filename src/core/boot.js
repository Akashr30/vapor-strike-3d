// VAPOR STRIKE — src/core/boot.js

import * as THREE from 'three';

// ══════════════════════════════════════════════════════════════
// SECTION: BOOT/DEV — global state, query flags, system registry
// ══════════════════════════════════════════════════════════════
const QS = new URLSearchParams(location.search);
// The copy published on the internet carries <meta name="vapor-host" content="public">
// (build.mjs adds it to cloud/public/index.html, nowhere else). It is the same game; the
// flag only means: multiplayer uses room codes (cloud/), telemetry is off, the multiplayer
// autopilot and probe flags do nothing, and a phone is told it needs a keyboard and mouse.
const PUBLIC = !!document.querySelector('meta[name="vapor-host"][content="public"]');
if (PUBLIC) document.body.classList.add('pub');

const G = {
  // --- lifecycle ---
  state: 'menu',        // 'menu' | 'launch' | 'playing' | 'paused' | 'gameover'
  time: 0,              // scaled game time (seconds)
  realTime: 0,          // unscaled wall time (seconds)
  timeScale: 1,         // 1 normal, <1 slow-mo, 0 hard pause
  frame: 0,

  // --- score / progress ---
  score: 0,
  bestScore: 0,         // session variable ONLY — never persisted
  wave: 0,
  waveState: 'idle',    // 'idle' | 'spawning' | 'active' | 'clearing'

  // --- player ---
  player: null,
  health: 100, maxHealth: 100,
  flares: 3, maxFlares: 3,

  // --- entity registries (systems push/splice; never reassign the arrays) ---
  targets: [],
  enemies: [],
  // NOTE: no `flares: []` here — `flares` above is the COUNT (§7: 3 per wave,
  // restocked by startWave), and a duplicate key in this literal silently made it
  // an array, which showed every flare pip spent. Decoy entities live in G.decoys.
  bullets: [], missiles: [], enemyBullets: [], enemyMissiles: [], decoys: [],
  boss: null,

  // --- combat ---
  lock: null,
  lockTime: 0,
  lockHard: false,
  missileCooldown: 0,
  incoming: [],

  // --- dev ---
  dev: QS.get('dev') === '1',
  autostart: QS.get('autostart') === '1',
  nosound: QS.get('nosound') === '1',
  fps: 0,
};
if (QS.has('wave')) G.wave = Math.max(0, parseInt(QS.get('wave'), 10) || 0);
if (G.dev) document.body.classList.add('dev');

// ── system registry: every per-frame job registers here. NEVER edit animate(). ──
const SYSTEMS = [];
/**
 * @param name   string, unique
 * @param order  number — see the slot table in the contract
 * @param update (dt, t, rdt) => void   dt scaled, t=G.time, rdt unscaled
 * @param opts   { always:boolean }  always=true → also runs when paused/menu/gameover
 */
function registerSystem(name, order, update, opts = {}) {
  SYSTEMS.push({ name, order, update, always: !!opts.always });
  SYSTEMS.sort((a, b) => a.order - b.order);
}

// ── Targetable registry helpers (§5). Everything lockable goes through these. ──
let _id = 0; const nextId = () => ++_id;
function addTarget(t) { G.targets.push(t); return t; }
function removeTarget(t) { const i = G.targets.indexOf(t); if (i >= 0) G.targets.splice(i, 1); }

// ── module-scope scratch: zero allocations in per-frame paths ──

export {
  G,
  PUBLIC,
  QS,
  SYSTEMS,
  addTarget,
  nextId,
  registerSystem,
  removeTarget,
};
