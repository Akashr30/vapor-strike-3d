// VAPOR STRIKE — src/mp/match.js

import * as THREE from 'three';
import { late, provide } from '../core/late.js';
import { G, PUBLIC, QS, addTarget, registerSystem } from '../core/boot.js';
import { clamp, clamp01 } from '../core/math.js';
import { INPUT } from '../player/input.js';
import { ISL_N, ISL_SPAWN0, islRecycle, islands } from '../world/world.js';
import { groundHeightAt } from '../world/terrain.js';
import { cvDepthAt, cvMenuPark, cvPlace, cvRelease, cvSnap } from '../world/carrier.js';
import { cycleLock, dropLock } from '../combat/lockon.js';
import { MSL_DMG, fireMissile } from '../combat/missiles.js';
import { EM_DMG, WARN_MSL, launchEMissile } from '../combat/enemyWeapons.js';
import { FX } from '../fx/effects.js';
import { SFX } from '../audio/sfx.js';
import { HUD } from '../ui/hud.js';
import { damagePlayer, resetRun } from '../game/flow.js';
import { KEY, NET, close, connect, hitBox, mpAvailable, netTick, send, serverNow } from './net.js';
import { MP_COSMETIC, RemotePlayer, drawTags } from './remote.js';
import {
  UI, banner, bannerOff, feed, renderInfo, renderList, setCode, setJoined, setMatchLayout,
  setMsg, setRooms, showLobby, showOpenButton, uiTick, warn,
} from './lobby.js';
// this module's OWN scratch — never shared, so no other module can clobber it mid-use
const _v1 = new THREE.Vector3();

// ══════════════════════════════════════════════════════════════
// SECTION: MULTIPLAYER — the match
// Lobby → countdown → fight → (shot down → spectate) → result → lobby, for 2–4 pilots.
// The server is a relay with a referee's notebook; each game flies its own jet and
// replays everyone else's. Two servers speak the same messages: the office one (mp.py,
// one arena for the whole LAN) and the public one (cloud/, NET.rooms: a room per code,
// reached by an invite link). What differs here is only how you get in, how a dropped
// connection is handled, and how messages are packed (flushPack).
//
// Single-player is untouched by construction. Everything here waits behind MP.on (the
// lobby is open) or G.mode === 'mp' (a match is on); the four hooks in other sections
// (gameOver, togglePause, fireMissile, island recycling) all test G.mode first. The
// systems below are registered unconditionally but return on their first line when
// multiplayer is off, so a single-player frame does no extra work beyond that test.
//
// States a match adds to G.state, alongside the single-player ones:
//   'mpwait'  spawned, flying straight, the countdown running (no weapons, no damage)
//   'playing' the fight — the ordinary state, so every combat system just works
//   'mpdead'  shot down: the wreck, then spectating whoever is still up
//   'mpend'   the result banner, until the server sends everyone back to the lobby
// The lobby itself is 'menu' — the jet sits on the deck behind the card, as it does
// behind the start screen.
// ══════════════════════════════════════════════════════════════
const MP_MSL_DMG = 34;          // a pilot takes 3 missiles, not the bandit's 7 (EM_DMG 14)
const SEND_HZ = 20;
const SPEC_DELAY = 2.6;         // seconds of wreck before the camera moves to a survivor
const HIT_MEMORY = 15;          // a crash this long after someone hit you is their kill
const ESC_CONFIRM = 1.6;        // second Esc within this many seconds leaves the match
const RESULT_HOLD = 2.2;        // the last pilot down reads their own death banner this long first
const SEED_WAIT = 1;            // match start: frames left to the spawn's terrain + forest refill…
const SEED_PER_FRAME = 3;       // …before the islands are placed, this many a frame
const PACK = 2;                 // rooms: snapshots per message (that host counts messages)
const RETRY_S = [1, 2, 4, 8, 8];                 // rooms: waits between reconnection attempts
const CODE_SET = 'BCDFGHJKMNPQRTVWXY346789';     // no vowels (no accidental words), no 0/O 1/I/L 2/Z 5/S
const CODE_LEN = 5;             // ~8 million rooms: nobody guesses their way into yours

// dev / test: ?mp=1 opens the lobby on load, ?name= fills the callsign (and joins
// straight away with ?mp=1), ?mpready=1 readies on joining, ?mpbot=1 flies the jet at
// the nearest pilot and shoots, ?mpprobe=1 reports state to the server's probe log.
const DEV_MP = QS.get('mp') === '1';
const DEV_NAME = (QS.get('name') || '').slice(0, 16);
const DEV_READY = QS.get('mpready') === '1';
// …the last two never on the published game: an autopilot that aims is a cheat there
const TESTING = !PUBLIC || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const DEV_BOT = TESTING && QS.get('mpbot') === '1';
const DEV_PROBE = !PUBLIC && QS.get('mpprobe') === '1';

const MP = {
  on: false,                    // the lobby (or a match) is open
  joined: false,
  phase: 'lobby',               // the server's phase, from the last lobby message
  players: [], max: 3,
  arena: { x: 0, z: 0, r: 2600 },
  zone: null,                   // the server's zone plan from 'start' (zone.js draws and burns it)
  startAt: 0,
  launchAt: 0,                  // enough are ready: the server starts the match at this time
  launchAll: true,              // …with everyone, or (rooms) without whoever is still idle
  remotes: new Map(),           // pid → RemotePlayer
  roster: [],                   // the match's pilots, for the panel: {id,name,color}
  alive: new Set(),
  won: false, dead: false,
  stats: { hitOut: 0, hitIn: 0, mslOut: 0, mslIn: 0, rounds: 0 },   // for the dev probe
};
let _lastHitter = 0, _lastHitT = -1e9;
let _deadT = 0, _specPid = 0, _sendAcc = 0;
let _escT = -1e9, _probeT = 0, _gunHeld = false, _botKeys = false, _camPid = 0;
let _deadRT = -1e9, _endBan = null;   // when we went down; a result waiting for our banner
let _seedJob = null;                  // the match's world placement, spread over frames
let _pack = [];                       // rooms: snapshots waiting to share one message
let _retry = 0, _retryT = 0;          // rooms: reconnection attempts so far, the pending one
const _deathPos = new THREE.Vector3();

// ── opening and leaving the lobby ─────────────────────────────────────────────
const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const newCode = () => [...crypto.getRandomValues(new Uint8Array(CODE_LEN))].map((b) => CODE_SET[b % CODE_SET.length]).join('');
const INVITE = NET.rooms ? cleanCode(QS.get('room')) : '';       // the page was opened from an invite link

UI.cb.open = () => openLobby();
// Enter in the callsign box does the obvious thing: the room that is typed in, or a new one
UI.cb.join = (name) => { if (NET.rooms) enter(cleanCode(UI.code.value) || newCode()); else join(name); };
UI.cb.create = () => enter(newCode());
UI.cb.code = () => { if (cleanCode(UI.code.value)) enter(UI.code.value); else setMsg('TYPE THE ROOM CODE FIRST', true); };
UI.cb.copy = copyInvite;
UI.cb.ready = () => {
  const me = MP.players.find((p) => p.id === NET.id);
  send({ t: 'ready', on: !(me && me.ready) });
  if (typeof SFX !== 'undefined' && SFX.play) SFX.play('uiClick');
};
UI.cb.back = leave;

function openLobby(byItself = false) {
  if (G.state !== 'menu') return;
  if (!byItself && typeof SFX !== 'undefined' && SFX.init) SFX.init();   // the click IS the audio gesture
  MP.on = true;
  setJoined(MP.joined);
  setMsg(MP.joined ? '' : !NET.rooms ? 'ENTER A CALLSIGN TO JOIN THE ARENA'
    : INVITE ? 'YOU ARE INVITED TO ROOM ' + INVITE + ' — PICK A CALLSIGN AND JOIN'
      : 'PICK A CALLSIGN, THEN CREATE A ROOM AND INVITE A FRIEND');
  if (UI.name && !UI.name.value) UI.name.value = DEV_NAME;
  showLobby(true);
}

function join(name) {
  name = String(name || '').trim().toUpperCase().replace(/[^A-Z0-9 _-]/g, '').slice(0, 16);
  if (!name) { setMsg('PICK A CALLSIGN FIRST', true); return; }
  if (UI.name) UI.name.value = name;
  setMsg(NET.rooms ? 'OPENING ROOM ' + NET.room + '…' : 'CONNECTING…');
  connect(() => send(NET.rooms ? { t: 'hello', name, key: KEY } : { t: 'hello', name }), onConnectionLost);
}

// ── rooms (the public server) ──
function enter(code) {
  code = cleanCode(code);
  if (code.length < 4) { setMsg('ROOM CODES ARE AT LEAST 4 LETTERS', true); return; }
  if (typeof SFX !== 'undefined' && SFX.init) SFX.init();   // the first click after an invite link
  stopRetry();
  NET.room = code;
  join(UI.name.value);
}

const inviteLink = () => location.origin + location.pathname + '?room=' + NET.room;

function copyInvite() {
  const ok = () => setMsg('INVITE LINK COPIED — SEND IT TO A FRIEND');
  const no = () => setMsg('COPY THE ADDRESS OF THIS PAGE AND SEND IT TO A FRIEND');   // it IS the link
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(inviteLink()).then(ok, no);
  else no();
}

/** While in a room the page's own address is its invite link: a reload comes straight back,
 *  and the link can be copied from the address bar. */
function setAddress(code) {
  const q = new URLSearchParams(location.search);
  if (code) q.set('room', code); else q.delete('room');
  const s = q.toString();
  history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
}

function stopRetry() { clearTimeout(_retryT); _retryT = 0; _retry = 0; }

function leave() {
  send({ t: 'leave' });
  close();
  stopRetry();
  if (NET.rooms) { NET.room = ''; setAddress(''); }
  if (G.mode === 'mp') teardownMatch();
  MP.on = false; MP.joined = false; MP.players = [];
  showLobby(false);
  setJoined(false);
}

function onConnectionLost() {
  const inMatch = G.mode === 'mp', wasIn = MP.joined || _retry > 0;
  if (inMatch) teardownMatch();
  MP.joined = false; MP.players = [];
  if (!MP.on) return;
  setJoined(false);
  // this connection crosses the internet: one drop is no reason to lose the room
  if (NET.rooms && wasIn && _retry < RETRY_S.length) {
    showLobby(true);
    setMsg('CONNECTION LOST — RETURNING TO ROOM ' + NET.room + '…', true);
    _retryT = setTimeout(() => join(UI.name.value), RETRY_S[_retry++] * 1000);
    return;
  }
  stopRetry();
  setMsg(NET.rooms ? 'CANNOT REACH THE MULTIPLAYER SERVER — PLEASE TRY AGAIN IN A MINUTE' : inMatch ? 'CONNECTION LOST — THE MATCH IS OVER FOR YOU' : 'CANNOT REACH THE ARENA SERVER', true);
  showLobby(true);
}

// ── server messages ───────────────────────────────────────────────────────────
NET.on.welcome = (m) => {
  NET.id = m.id; NET.color = m.color;
  MP.joined = true; MP.max = m.max || MP.max;
  setJoined(true);
  if (NET.rooms) { stopRetry(); setCode(NET.room); setAddress(NET.room); }
  setMsg('READY UP — THE MATCH STARTS WHEN EVERYONE IS READY (2+ PILOTS)');
  if (DEV_READY) send({ t: 'ready', on: true });
};

NET.on.error = (m) => {
  setMsg(String(m.msg || 'SERVER ERROR').toUpperCase(), true);
  close();
  stopRetry();
  MP.joined = false; setJoined(false);
};

NET.on.lobby = (m) => {
  const had = MP.players.length;
  MP.phase = m.phase; MP.players = m.players || []; MP.max = m.max || MP.max;
  MP.launchAt = m.phase === 'lobby' ? +m.launchAt || 0 : 0;
  MP.launchAll = m.launchAll !== false;
  // someone took up the invite — often while this tab is behind the chat it was sent from
  if (NET.rooms && MP.joined && had && MP.players.length > had && typeof SFX !== 'undefined' && SFX.play) SFX.play('lockHard');
  renderList(MP.players, NET.id, MP.phase, MP.max);
  if (G.mode === 'mp') {
    for (const p of MP.players) if (MP.alive.has(p.id) && !p.alive && MP.phase !== 'lobby') MP.alive.delete(p.id);
    paintInfo();
    if (MP.phase === 'lobby') {
      teardownMatch(); showLobby(true); setMsg('READY UP FOR THE NEXT ROUND');
      if (DEV_READY) send({ t: 'ready', on: true });
    }
  } else if (MP.joined) {
    if (MP.phase === 'countdown' || MP.phase === 'playing') setMsg('A MATCH IS ON — YOU ARE IN THE NEXT ONE');
    else if (MP.phase === 'lobby') {
      const n = MP.players.length, r = MP.players.filter((p) => p.ready).length;
      if (!MP.launchAt) setMsg(n > 1 ? r + ' OF ' + n + ' READY'
        : NET.rooms ? 'SEND A FRIEND THE INVITE LINK — THEY WILL SHOW UP HERE' : 'WAITING FOR ANOTHER PILOT TO JOIN');
      const me = MP.players.find((p) => p.id === NET.id);
      if (DEV_READY && me && !me.ready) send({ t: 'ready', on: true });   // test clients re-ready
    }
  }
};

NET.on.start = (m) => {
  const sp = m.spawns && m.spawns[String(NET.id)];
  if (!sp || !MP.on) return;                         // a match we are not in
  startMatch(m, sp);
};

NET.on.st = (m) => {
  const r = MP.remotes.get(m.id);
  if (!r || !r.alive) return;
  const now = serverNow();
  if (Array.isArray(m.n)) for (const s of m.n) { if (s) r.push(s, m.ts, now); }
  else r.push(m, m.ts, now);
};

NET.on.hit = (m) => {
  if (G.state !== 'playing') return;
  _lastHitter = m.from | 0; _lastHitT = G.realTime;
  MP.stats.hitIn++;
  damagePlayer(clamp(+m.dmg || 0, 0, 40), 'guns');
};

NET.on.msl = (m) => {
  const r = MP.remotes.get(m.from);
  if (G.state !== 'playing' || !r || !r.alive || !r.has) return;
  _lastHitter = r.pid; _lastHitT = G.realTime;
  // the real missile: the ordinary enemy missile, launched off THEIR jet at us, so
  // the warning tone, flares and the J-turn all work exactly as against a bandit
  MP.stats.mslIn++;
  const em = launchEMissile(r);
  if (em) em.damage = MP_MSL_DMG;
};

NET.on.dead = (m) => {
  MP.alive.delete(m.id);
  const by = MP.remotes.get(m.by), r = MP.remotes.get(m.id);
  if (m.id === NET.id) {                             // our own echo: the banner said it…
    if (m.forced) mpOnDeath('', true);               // …unless the server called it (rooms: a frozen tab)
    paintInfo();
    return;
  }
  if (r) r.kill(true);
  if (m.cause === 'zone') {
    if (m.by === NET.id) { G.kills = (G.kills || 0) + 1; HUD.toast('SPLASH ONE'); }
    feed((r ? r.name : 'A PILOT') + ' CAUGHT BY THE ZONE', r && r.color);
  } else if (m.by === NET.id) {
    G.kills = (G.kills || 0) + 1;
    feed('YOU SHOT DOWN ' + (r ? r.name : 'A PILOT'), NET.color);
    HUD.toast('SPLASH ONE');
  } else if (by) feed(by.name + ' SHOT DOWN ' + (r ? r.name : 'A PILOT'), by.color);
  else feed((r ? r.name : 'A PILOT') + ' WENT DOWN', r && r.color);
  if (r && _specPid === r.pid) pickSpectate(1);
  paintInfo();
};

NET.on.left = (m) => {
  MP.alive.delete(m.id);
  const r = MP.remotes.get(m.id);
  if (r) { feed(r.name + ' LEFT THE ARENA', r.color); r.kill(true); }
  if (r && _specPid === r.pid) pickSpectate(1);
  paintInfo();
};

NET.on.end = (m) => {
  if (G.mode !== 'mp') return;
  MP.won = m.winner === NET.id;
  if (G.state === 'playing' || G.state === 'mpwait') {
    // the survivor's victory lap: hands off, wings level, a gentle climb
    const p = G.player;
    p.bank = 0; p.climb = Math.max(p.climb, 0.10);
  }
  G.state = 'mpend';
  retireShots();
  warn('');
  if (MP.won) {
    banner('VICTORY', 'LAST JET FLYING', 'win');
    if (typeof SFX !== 'undefined' && SFX.play) SFX.play('lockHard');
    return;
  }
  const big = m.name ? m.name + ' WINS' : 'DRAW';
  const small = MP.dead && G.deathBy === 'zone' ? 'CAUGHT BY THE ZONE · BACK TO THE LOBBY SHORTLY'
    : 'BACK TO THE LOBBY SHORTLY';
  // the last pilot down: 'end' lands a round-trip after our own death report, so
  // showing it now would wipe CAUGHT BY THE ZONE / SHOT DOWN in the same frame
  if (MP.dead && G.realTime - _deadRT < RESULT_HOLD) _endBan = { big, small, at: _deadRT + RESULT_HOLD };
  else banner(big, small, 'lose');
};

// ── the match ─────────────────────────────────────────────────────────────────
function startMatch(m, sp) {
  G.mode = 'mp';
  for (const r of MP.remotes.values()) r.dispose();
  MP.remotes.clear();
  resetRun();
  G.waveState = 'mp';                  // the wave machine only reacts to idle/spawning/active
  cvRelease();
  _endBan = null;
  MP.arena = m.arena || MP.arena;
  MP.zone = m.zone || null;            // an older server sends none: zone.js falls back to the ring
  seedWorld(m.seed | 0, MP.arena);
  MP.roster = []; MP.alive.clear();
  for (const p of m.players || []) {
    MP.roster.push({ id: p.id, name: p.name, color: p.color });
    MP.alive.add(p.id);
    if (p.id === NET.id) continue;
    const r = new RemotePlayer(p);
    MP.remotes.set(p.id, r);
    addTarget(r);
  }
  spawnAt(sp);
  MP.startAt = m.startAt; MP.won = false; MP.dead = false;
  MP.stats.rounds++;
  _lastHitter = 0; _lastHitT = -1e9; _specPid = 0; _camPid = 0;
  _sendAcc = 1; _pack = []; hitBox.clear();
  G.state = 'mpwait';
  showLobby(false);
  setMatchLayout(true);
  paintInfo();
}

/** Back to the lobby: forget the match, put everything the match bent back how it was. */
function teardownMatch() {
  for (const r of MP.remotes.values()) r.dispose();
  MP.remotes.clear();
  MP.roster = []; MP.alive.clear();
  MP.zone = null;
  _endBan = null;
  if (_seedJob) seedStep(ISL_N);       // finish (cheaply) rather than leave islands half-seeded
  retireShots();
  // our missiles and the ones fired at us carried match damage; the pools are shared
  for (const m of G.missiles) m.damage = MSL_DMG;
  for (const m of G.enemyMissiles) m.damage = EM_DMG;
  delete G.mode;
  resetRun();
  G.player.root.visible = true;
  G.state = 'menu';
  cvMenuPark();
  setMatchLayout(false);
  releaseBotKeys();
}

/**
 * Every player must fly through the SAME islands and around the same carrier — they
 * are solid. Both come from the match seed: Math.random is swapped for a seeded
 * generator for the length of each placement step, and island recycling is frozen for
 * the match (world.js tests G.mode), so nothing re-rolls them later.
 *
 * The placement is SPREAD over the first frames of the countdown instead of landing
 * in the 'start' handler on top of the spawn teleport: that frame already rebuilds the
 * whole terrain ring and refills the forest round the new camera, and the 12 island
 * rebuilds (nature paints every vertex) used to pile onto it. Now the pre-match
 * islands vanish at once, the spawn's ground settles first (SEED_WAIT), then the new
 * islands go in SEED_PER_FRAME a frame and the carrier last; their trees grow in under
 * the forest's own per-frame budget. The generator is ONE stream carried across the
 * steps and every call happens in the same order as a single pass, so the world is
 * identical on every client however their frames fall (islRecycle reads only the
 * islands already placed, the fixed terrain field and the position it is handed).
 * Nothing solid is missing where it matters: this is the countdown ('mpwait': no
 * damage), the spawns sit at 330 over any island, and it is done in under 0.1 s.
 */
function seedWorld(seed, A) {
  // all dead first: placement scores clearance against LIVE islands, and the ones
  // from before the match sit wherever this pilot happened to be flying
  for (let n = 0; n < ISL_N; n++) islands[n].live = false;
  _seedJob = { rnd: mulberry32(seed || 1), A, n: 0, wait: SEED_WAIT };
}

function seedStep(k) {
  const J = _seedJob, keep = Math.random;
  const pp = G.player.root.position;
  _v1.copy(pp);
  Math.random = J.rnd;
  try {
    pp.set(J.A.x, pp.y, J.A.z);                   // islRecycle places around the player
    for (let i = 0; i < k && J.n < ISL_N; i++, J.n++) islRecycle(J.n, 0, ISL_SPAWN0, J.A.r, true);
    if (J.n < ISL_N) return;
    // the carrier: open water nearest the centre (golden-angle spiral, as the
    // carrier section does it), on a seeded heading
    const A = J.A, yaw = J.rnd() * Math.PI * 2, N = 500, maxR = A.r * 0.8;
    let bx = A.x, bz = A.z, bs = -1e9;
    for (let q = 0; q < N; q++) {
      const a = q * 2.39996, r = Math.sqrt(q / N) * maxR;
      const x = A.x + Math.sin(a) * r, z = A.z + Math.cos(a) * r;
      const s = cvDepthAt(x, z, yaw) - r * 0.004;
      if (s > bs) { bs = s; bx = x; bz = z; }
    }
    cvPlace(bx, bz, yaw);
    _seedJob = null;
  } finally {
    Math.random = keep;
    pp.copy(_v1);
  }
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Teleport to the spawn, level, at cruise, facing the centre; cut the camera there. */
function spawnAt(sp) {
  const p = G.player, x = +sp[0], z = +sp[2], yaw = +sp[3] || 0;
  p.root.position.set(x, Math.max(+sp[1] || 330, groundHeightAt(x, z) + 140), z);
  p.root.rotation.set(0, yaw, 0);
  p.bank = 0; p.climb = 0; p.turn01 = 0;
  p.model.rotation.set(0, 0, 0); p.model.position.set(0, 0, 0);
  p.speed = p.baseSpeed; p.boost01 = 0; p.boosting = false;
  p.forward(p.vel).multiplyScalar(p.speed);
  p.root.visible = true;
  p.root.updateMatrixWorld(true);
  cvSnap();
}

/** Projectiles that are not ticking any more (missiles stop outside 'playing'). */
function retireShots() {
  for (const m of G.missiles) { if (m.alive) { m.alive = false; m.mesh.visible = false; } }
}

// ── the two hooks other sections call (see core/late.js) ──
provide({
  get mpOnDeath() { return mpOnDeath; },
  get mpFireMissile() { return mpFireMissile; },
});

/** gameOver() lands here in a match: no death screen — the wreck, then spectating.
 *  `told` = the server already knows (it is the one telling us). */
function mpOnDeath(cause, told = false) {
  if (G.state !== 'playing') return;
  const p = G.player;
  G.health = 0;
  G.deathBy = cause || '';
  G.state = 'mpdead';
  MP.dead = true;
  _deadRT = G.realTime;
  const by = G.realTime - _lastHitT < HIT_MEMORY ? _lastHitter : 0;
  if (NET.rooms) flushPack();          // rounds that landed before we went down still count
  if (!told) send(cause === 'zone' ? { t: 'dead', by, cause } : { t: 'dead', by });
  _deathPos.copy(p.root.position); _deadT = 0;
  FX.explosion(p.root.position, 1.8);
  FX.shake(1.0);
  FX.flash('#ffb070', 0.70);
  if (typeof SFX !== 'undefined' && SFX.play) SFX.play('explosion');
  p.root.visible = false;
  dropLock();
  retireShots();
  HUD.setWarning(WARN_MSL, false);
  warn('');
  const killer = MP.remotes.get(by);
  _specPid = killer && killer.alive ? killer.pid : 0;
  const weapon = cause === 'guns' || cause === 'emissile';
  if (cause === 'zone') banner('CAUGHT BY THE ZONE', killer ? 'LAST HIT BY ' + killer.name : '', 'lose long');
  else banner(killer || weapon ? 'SHOT DOWN' : 'AIRCRAFT LOST',
    killer ? 'BY ' + killer.name : weapon ? '' : 'CRASHED', 'lose');
}

/** fireMissile() lands here in a match: launch our display copy, tell the target. */
function mpFireMissile() {
  if (G.state !== 'playing') return null;
  const tg = G.lock && G.lock.kind === 'remote' && G.lock.alive ? G.lock : null;
  // the ordinary launch, once — G.mode is lifted only for the length of the call
  G.mode = 'mp:launch';
  let m = null;
  try { m = fireMissile(); } finally { G.mode = 'mp'; }
  if (!m) return null;
  m.damage = MP_COSMETIC;               // it may arrive here; it deals nothing here
  if (tg) { send({ t: 'msl', target: tg.pid }); MP.stats.mslOut++; }
  return m;
}

// ── spectating ──
function aliveRemotes() {
  const out = [];
  for (const r of MP.remotes.values()) if (r.alive && r.has) out.push(r);
  return out;
}
function pickSpectate(dir) {
  const L = aliveRemotes();
  if (!L.length) { _specPid = 0; return; }
  const i = L.findIndex((r) => r.pid === _specPid);
  _specPid = L[(i < 0 ? 0 : i + dir + L.length) % L.length].pid;
}

/** Spectating is the chase camera riding a survivor: the hidden player rig is moved
 *  onto their jet, so the camera, sky, terrain and islands all follow them for free. */
function possess(r) {
  const p = G.player;
  p.root.position.copy(r.root.position);
  p.root.quaternion.copy(r.root.quaternion);
  p.bank = r.bank; p.speed = r.speed;
  p.vel.copy(r.vel);
  p.boost01 = clamp01((r.speed - p.baseSpeed) / (p.boostSpeed - p.baseSpeed));
  p.turn01 = clamp01(Math.abs(r.bank) / 1.05);
  p.root.updateMatrixWorld(true);
}

addEventListener('keydown', (e) => {
  if (!MP.on || e.repeat) return;
  if (e.code === 'Escape') {
    if (G.mode !== 'mp') { if (document.body.classList.contains('mpl')) leave(); return; }
    if (G.realTime - _escT < ESC_CONFIRM) { leave(); return; }
    _escT = G.realTime;
    HUD.toast('ESC AGAIN TO LEAVE THE MATCH');
    return;
  }
  if (e.code === 'Space' && G.state === 'mpdead' && _deadT >= SPEC_DELAY) pickSpectate(1);
});
addEventListener('mousedown', (e) => { if (e.button === 0) _gunHeld = true; });
addEventListener('mouseup', (e) => { if (e.button === 0) _gunHeld = false; });
addEventListener('blur', () => { _gunHeld = false; });

// ── systems: every one returns on its first line unless multiplayer is open ──

// 12 — clock, countdown. The zone (its burn, wall and panel) is zone.js's, at 13.
registerSystem('mpclock', 12, (dt, t, rdt) => {
  if (!MP.on) return;
  netTick(rdt);
  if (G.mode !== 'mp') return;
  if (_seedJob) { if (_seedJob.wait > 0) _seedJob.wait--; else seedStep(SEED_PER_FRAME); }
  if (G.state === 'mpwait') {
    const left = (MP.startAt - serverNow()) / 1000;
    if (left <= 0) {
      G.state = 'playing';
      banner('FIGHT', '', 'go', 1.3);
      if (typeof SFX !== 'undefined' && SFX.play) SFX.play('lockHard');
    } else banner(String(Math.ceil(left)), 'LAST JET FLYING WINS', 'count');
  }
}, { always: true });

// 15 — dev autopilot for unattended test clients (?mpbot=1). Writes the stick and the
// triggers AFTER input (10) has sampled the real ones and BEFORE flight (20) reads them.
registerSystem('mpbot', 15, () => {
  if (!DEV_BOT || G.mode !== 'mp') return;
  if (G.state !== 'playing') { releaseBotKeys(); return; }
  let best = null, bd = Infinity;
  const p = G.player, pos = p.root.position;
  for (const r of MP.remotes.values()) {
    if (!r.alive || !r.has) continue;
    const d = r.root.position.distanceTo(pos);
    if (d < bd) { bd = d; best = r; }
  }
  if (!best) { releaseBotKeys(); return; }
  _v1.copy(best.root.position).sub(pos);
  let err = Math.atan2(-_v1.x, -_v1.z) - p.root.rotation.y;
  while (err > Math.PI) err -= Math.PI * 2;
  while (err < -Math.PI) err += Math.PI * 2;
  const wantClimb = Math.atan2(_v1.y, Math.hypot(_v1.x, _v1.z));
  INPUT.roll = clamp(-err * 2.4, -1, 1);           // + bank turns right = heading down
  INPUT.pitch = clamp((wantClimb - p.climb) * 3, -1, 1);
  const K = INPUT.keys;
  K.KeyX = Math.abs(err) < 0.10 && Math.abs(wantClimb - p.climb) < 0.12 && bd < 700;
  K.ShiftLeft = bd > 650 && Math.abs(err) < 0.6;
  if (!G.lock && bd < 1400 && Math.abs(err) < 0.45) cycleLock();
  K.KeyF = !!(G.lock && G.lockHard);
  _botKeys = true;
});
function releaseBotKeys() {
  if (!_botKeys) return;
  _botKeys = false;
  INPUT.keys.KeyX = false; INPUT.keys.KeyF = false; INPUT.keys.ShiftLeft = false;
}

// 22 — replay the other jets for this frame (before lock-on, guns and the hit tests
// read them), then let a spectator's camera rig ride one
registerSystem('mpremote', 22, (dt, t, rdt) => {
  if (G.mode !== 'mp') return;
  const now = serverNow();
  for (const r of MP.remotes.values()) r.step(now, rdt);
  if (G.state === 'mpdead' || (G.state === 'mpend' && MP.dead)) {
    _deadT += rdt;
    if (_deadT >= SPEC_DELAY) {
      let r = MP.remotes.get(_specPid);
      if (!r || !r.alive || !r.has) { pickSpectate(0); r = MP.remotes.get(_specPid); }
      if (r && r.alive) {
        possess(r);
        if (_camPid !== r.pid) { _camPid = r.pid; cvSnap(); }    // a cut, not a swoop
        if (G.state === 'mpdead')
          banner('SPECTATING ' + r.name, aliveRemotes().length > 1 ? 'SPACE — NEXT PILOT' : '', 'spec');
        return;
      }
    }
    const p = G.player;
    p.root.position.copy(_deathPos);              // hold the lens on the wreck
    p.root.updateMatrixWorld(true);
  }
}, { always: true });

// 86 — our own state, 20 times a second, after flight has moved the jet
registerSystem('mpsend', 86, (dt, t, rdt) => {
  if (G.mode !== 'mp') return;
  if (G.state !== 'playing' && G.state !== 'mpwait' && !(G.state === 'mpend' && !MP.dead)) return;
  _sendAcc += rdt;
  if (_sendAcc < 1 / SEND_HZ) return;
  _sendAcc = Math.min(_sendAcc - 1 / SEND_HZ, 1 / SEND_HZ);
  const p = G.player, pos = p.root.position, q = p.root.quaternion;
  const r2 = (v) => Math.round(v * 100) / 100, r4 = (v) => Math.round(v * 10000) / 10000;
  const snap = {
    p: [r2(pos.x), r2(pos.y), r2(pos.z)],
    q: [r4(q.x), r4(q.y), r4(q.z), r4(q.w)],
    b: r4(p.bank), mx: r4(p.model.rotation.x), s: r2(p.speed),
    hp: Math.round(G.health * 10) / 10,
    fire: G.state === 'playing' && !!(INPUT.keys.KeyX || _gunHeld),
    ab: p.boosting ? 1 : 0,
    at: Math.round(serverNow()),       // when this pose was true, on the server's clock
  };
  if (!NET.rooms) { send({ t: 'st', ...snap }); return; }
  _pack.push(snap);
  if (_pack.length >= PACK) flushPack();
}, { always: true });

/** Rooms: the waiting snapshots, and any gun hits since the last pack, as one message. */
function flushPack() {
  if (!_pack.length && !hitBox.size) return;
  const m = { t: 'st', n: _pack };
  if (hitBox.size) { m.h = [...hitBox]; hitBox.clear(); }
  _pack = [];
  send(m);
}

// 96.3 — nameplates (after the camera has moved), banners, the probe
registerSystem('mpui', 96.3, (dt, t, rdt) => {
  if (!MP.on) return;
  uiTick(rdt);
  if (_endBan && G.realTime >= _endBan.at) { banner(_endBan.big, _endBan.small, 'lose'); _endBan = null; }
  if (MP.launchAt && G.mode !== 'mp')
    setMsg((MP.launchAll ? 'ALL READY — LAUNCHING IN ' : 'LAUNCHING WITH WHOEVER IS READY IN ') + Math.max(1, Math.ceil((MP.launchAt - serverNow()) / 1000)));
  if (G.mode === 'mp') drawTags(MP.remotes.values(), G.state === 'mpdead' || MP.dead ? _specPid : 0);
  if (DEV_PROBE) {
    _probeT -= rdt;
    if (_probeT <= 0) { _probeT = 1; probe(); }
  }
}, { always: true });

function paintInfo() {
  const rows = [];
  for (const p of MP.roster) rows.push({ name: p.name, color: p.color, alive: MP.alive.has(p.id), me: p.id === NET.id });
  renderInfo(rows);
}

function probe() {
  const pos = G.player.root.position, rem = [];
  for (const r of MP.remotes.values()) {
    MP.stats.hitOut += (r.hitsOut || 0); r.hitsOut = 0;
    rem.push({ pid: r.pid, name: r.name, alive: r.alive, has: r.has, hp: r.hp, buf: r.buf.length,
      p: [Math.round(r.root.position.x), Math.round(r.root.position.y), Math.round(r.root.position.z)] });
  }
  send({ t: 'probe', data: {
    state: G.state, mode: G.mode || '', id: NET.id, hp: Math.round(G.health * 10) / 10,
    p: [Math.round(pos.x), Math.round(pos.y), Math.round(pos.z)], kills: G.kills || 0,
    lock: G.lock ? (G.lock.pid || G.lock.kind) : 0, hard: G.lockHard, em: G.enemyMissiles.filter((m) => m.alive).length,
    rtt: Math.round(NET.rtt), off: Math.round(NET.offset), won: MP.won, dead: MP.dead, stats: MP.stats,
    remotes: rem, targets: G.targets.length, isl: islands.map((o) => Math.round(o.x) + ',' + Math.round(o.z)).join(' '),
    zone: late.mpZoneProbe ? late.mpZoneProbe() : null,
    errs: (window.__ERRS__ || []).slice(0, 5),
  } });
}

// ── is there an arena to join? Only a served page asks; file:// never does. ──
mpAvailable().then((ok) => {
  showOpenButton(ok);
  if (!ok) return;
  if (NET.rooms) setRooms(INVITE);
  if (!DEV_MP && !INVITE) return;
  openLobby(true);
  if (DEV_MP && DEV_NAME) { if (NET.rooms) enter(INVITE || newCode()); else join(DEV_NAME); }
});

export {
  MP,
  MP_MSL_DMG,
};
