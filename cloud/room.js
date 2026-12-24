// VAPOR STRIKE — cloud/room.js
//
// ONE multiplayer room for the PUBLIC server: 2–3 pilots who share a room code. Pure
// JavaScript with no Cloudflare API in it, so it can be run and tested anywhere;
// worker.js wires it to real sockets.
//
// Same rules and messages as the office server (mp.py — its docstring is the protocol),
// with what the open internet needs on top:
//   rooms      one Room per code, so strangers never land in your match and one idle
//              visitor can hold up nobody but the people who invited them
//   fewer      a client packs two snapshots and its gun hits into one `st` message, ten a
//   messages   second: the host's free plan counts messages, not bytes
//   doubt      nothing a client claims is taken on trust — see "what is checked" below
//
//   st   {n:[snap, snap], h:[[pid, rounds], …]}   client → server (h only when hitting)
//        snap = {p,q,b,mx,s,hp,fire,ab,at}        at = server time the pose was sampled
//   st   {id, ts, n:[…]}                          server → the others
//
// What is checked: message size and rate; every number finite and in range; a jet cannot
// teleport; a hit needs a trigger that was down, a target in range and a rate of fire the
// cannon has, and its damage is worked out HERE; a missile needs its cooldown and range.
// The server also keeps its own count of each hull (gun hits + the zone's burn). An
// honest client is always at or below that count, so one that flies on well past zero is
// declared down. What a client still decides for itself is whether a missile got it —
// that needs the whole flight simulated, and this is a relay, not a physics engine.

export const ROOM_RE = /^[A-Z0-9]{4,8}$/;
export const MAX_PLAYERS = 3;

const LAUNCH_MS = 3000;          // everyone ready → this long to cancel (a misclick, a late friend)
const LAUNCH_PART_MS = 30000;    // two ready, someone idle → go without them after this
const COUNTDOWN_MS = 4000;       // lobby → match: time to see where you are before control
const RESULTS_MS = 9000;         // match over → back to the lobby
const HELLO_MS = 10000;          // a socket that never says hello is dropped after this
const SILENT_MS = 45000;         // in a match, a socket silent this long is gone (pings: every 8 s)
const SILENT_LOBBY_MS = 150000;  // …longer in the lobby: a hidden tab may only ping once a minute,
                                 // and pasting the invite into a chat is exactly when it is hidden
const EMPTY_MS = 15 * 60000;     // a lobby where nothing starts is closed, not kept forever
const WAITING_MAX = 12;          // sockets allowed to sit unseated at once
const ARENA_R = 2600, SPAWN_R = 1500, SPAWN_Y = 330;
const ZONE_DPS0 = 3;
const ZONE_STAGES = [[40, 30, 1500, 5], [20, 28, 850, 8], [20, 26, 400, 12], [20, 25, 0, 20]];
const OVERTIME_MS = 25000;       // the zone has closed and someone is still "alive": call it
const PALETTE = ['#4fd1ff', '#ffb347', '#c38bff', '#7dff9b'];

// ── the limits a real jet stays inside ──
const MAX_BYTES = 4096;          // a full message is ~450
const RATE = 25, RATE_BURST = 60;      // messages/s; a real client sends ~10.5
const RATE_KICK = 300;           // this many over the limit and the socket is closed
const V_MAX = 215;               // u/s — the burner is 165; the rest is clock and rounding error
const SLACK = 60;                // u a jet may run ahead of V_MAX in total, ever (not per message)
const SPAWN_SLACK = 480;         // …more for the first pose: clients lift the spawn over terrain
const HULL = 100;
const GUN_HIT = 3.5;             // hull per round: GUN_DMG 7 × MP_GUN_SCALE 0.5 (remote.js)
const GUN_RATE = 14, GUN_BURST = 9;    // rounds/s that can land; the cannon peaks at 13
const GUN_RANGE = 950;           // ~770 u of reach + what both jets fly meanwhile + lag
const GUN_TRIGGER_MS = 2600;     // a round lives 1.5 s, so the trigger was down this recently
const MSL_GAP_MS = 1200;         // MSL_COOLDOWN is 1.5 s; the rest is network jitter
const MSL_RANGE = 1900;          // LOCK_RANGE 1500 + lag
const DRAW_MS = 700;             // two jets that shoot each other down this close together: a draw
const HIT_MEMORY_MS = 15000;     // a crash this long after someone hit you is their kill
const ZONE_TRUST = 0.8;          // the server burns a little slower than the client does…
const DOWN_GRACE_MS = 2500;      // …and waits this long, so an honest client reports first

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fin = (v, a, b) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, a, b) : NaN);
const round = (v, k) => Math.round(v * k) / k;

/** A pilot's connection. `send(text)` and `close(reason)` are supplied by the transport. */
export class Pilot {
  constructor(send, close) {
    this.sendRaw = send; this.closeRaw = close;
    this.id = 0; this.name = ''; this.key = ''; this.color = PALETTE[0];
    this.ready = false; this.alive = false; this.inMatch = false; this.open = true;
    this.seen = 0; this.since = 0; this.tokens = RATE_BURST; this.tokenAt = 0; this.over = 0;
    this.reset(null);
  }
  reset(spawn) {
    this.pos = spawn ? [spawn[0], spawn[1], spawn[2]] : null;
    this.posAt = 0; this.slack = SPAWN_SLACK; this.fireAt = -1e9; this.mslAt = -1e9;
    this.hull = HULL; this.downAt = 0; this.guns = GUN_BURST; this.gunsAt = 0;
    this.hitBy = 0; this.hitAt = -1e9; this.burnAt = 0;
  }
  send(obj) { if (this.open) this.sendRaw(typeof obj === 'string' ? obj : JSON.stringify(obj)); }
  close(reason) { if (this.open) { this.open = false; this.closeRaw(reason); } }
}

export class Room {
  /** opts: now() ms clock · random() 0..1 · zoneScale (tests: 0.1 = ten times faster) */
  constructor(opts = {}) {
    this.now = opts.now || Date.now;
    this.random = opts.random || Math.random;
    this.zoneScale = opts.zoneScale > 0 ? opts.zoneScale : 1;
    this.pilots = new Map();                 // seated: id → Pilot
    this.waiting = new Set();                // connected, no hello yet
    this.nextId = 1;
    this.phase = 'lobby';                    // lobby | countdown | playing | ended
    this.startAt = 0; this.launchAt = 0; this.launchAll = false; this.endAt = 0;
    this.decideAt = 0;                       // one jet left: the result is called at this time
    this.match = null;
    this.idleFrom = this.now();
  }

  get empty() { return this.pilots.size === 0 && this.waiting.size === 0; }

  // ── talking ──
  pub(c) { return { id: c.id, name: c.name, ready: c.ready, color: c.color, alive: c.alive }; }
  broadcast(obj, except) {
    const text = JSON.stringify(obj);
    for (const c of [...this.pilots.values()]) if (c !== except) c.send(text);
  }
  lobby() {
    this.broadcast({ t: 'lobby', phase: this.phase, max: MAX_PLAYERS, startAt: this.startAt,
      launchAt: this.launchAt, launchAll: this.launchAll, now: this.now(),
      players: [...this.pilots.values()].map((c) => this.pub(c)) });
  }

  // ── coming and going ──
  /** A new socket. False = too many are already waiting; do not accept it. */
  connect(c) {
    if (this.waiting.size >= WAITING_MAX) return false;
    c.seen = c.since = this.now();
    this.waiting.add(c);
    return true;
  }

  join(c, name, key) {
    if (c.id) return;
    this.waiting.delete(c);
    // the same browser coming back after a dropped connection: its old socket may not know
    // it is dead yet, and must not go on holding the seat (or fly on as a ghost)
    key = typeof key === 'string' ? key.slice(0, 40) : '';
    if (key) for (const p of [...this.pilots.values()]) if (p.key === key) { this.leave(p); p.close('replaced'); }
    if (this.pilots.size >= MAX_PLAYERS) {
      c.send({ t: 'error', msg: `this room is full (${MAX_PLAYERS} pilots)` });
      c.close('room full');
      return;
    }
    c.id = this.nextId++; c.key = key;
    const used = new Set([...this.pilots.values()].map((p) => p.color));
    c.color = PALETTE.find((p) => !used.has(p)) || PALETTE[0];
    c.name = this.callsign(name, c.id);
    this.pilots.set(c.id, c);
    this.idleFrom = this.now();
    c.send({ t: 'welcome', id: c.id, color: c.color, name: c.name, max: MAX_PLAYERS, now: this.now() });
    this.arm();
    this.lobby();
  }

  callsign(raw, id) {
    const base = String(raw || '').toUpperCase().replace(/[^A-Z0-9 _-]/g, '').trim().slice(0, 16) || `PILOT-${id}`;
    const taken = new Set([...this.pilots.values()].map((p) => p.name));
    let name = base;
    for (let k = 2; taken.has(name); k++) name = `${base.slice(0, 14)}-${k}`;
    return name;
  }

  leave(c) {
    this.waiting.delete(c);
    if (!this.pilots.delete(c.id)) return;
    if (c.inMatch && (this.phase === 'countdown' || this.phase === 'playing')) {
      c.alive = false;
      this.broadcast({ t: 'left', id: c.id });
      this.checkWinner();
    }
    this.arm();
    this.lobby();
  }

  // ── lobby → match ──
  /** Everyone ready (2+) starts in 3 s. Two or more ready with someone idle starts in 30 s
   *  WITHOUT the idle one, so nobody can hold a room up by not pressing the button. */
  arm() {
    if (this.phase !== 'lobby') return;
    const n = this.pilots.size, r = [...this.pilots.values()].filter((c) => c.ready).length;
    if (r < 2) { this.launchAt = 0; this.launchAll = false; return; }
    const all = r === n, t = this.now();
    if (all && !(this.launchAt && this.launchAll)) this.launchAt = Math.min(this.launchAt || Infinity, t + LAUNCH_MS);
    else if (!all && (!this.launchAt || this.launchAll)) this.launchAt = t + LAUNCH_PART_MS;
    this.launchAll = all;
  }

  start(pilots) {
    const t = this.now(), seed = 1 + Math.floor(this.random() * 2147483646);
    const a0 = this.random() * 2 * Math.PI, spawns = {};
    pilots.forEach((c, i) => {
      const a = a0 + (i * 2 * Math.PI) / pilots.length;
      const x = Math.cos(a) * SPAWN_R, z = Math.sin(a) * SPAWN_R;
      // local −Z is forward, so this heading faces the arena centre
      spawns[c.id] = [round(x, 100), SPAWN_Y, round(z, 100), round(Math.atan2(x, z), 1e5)];
      c.inMatch = true; c.alive = true; c.reset(spawns[c.id]);
    });
    this.phase = 'countdown'; this.decideAt = 0;
    this.startAt = t + COUNTDOWN_MS;
    const arena = { x: 0, z: 0, r: ARENA_R }, zone = this.zonePlan(arena);
    this.match = { seed, arena, zone, closeAt: this.startAt + zone.stages[zone.stages.length - 1].end };
    this.broadcast({ t: 'start', seed, startAt: this.startAt, arena, zone, spawns, players: pilots.map((c) => this.pub(c)) });
    this.lobby();
  }

  /** The whole zone, decided up front (mp.py zone_plan): hold, shrink, hold… to nothing. */
  zonePlan(arena) {
    let { x, z, r } = arena, t = 0;
    const plan = { x, z, r, dps: ZONE_DPS0, stages: [] };
    for (const [hold, shrink, r1, dps] of ZONE_STAGES) {
      const a = this.random() * 2 * Math.PI, d = (r - r1) * 0.9 * Math.sqrt(this.random());
      x = round(x + Math.cos(a) * d, 10); z = round(z + Math.sin(a) * d, 10); r = r1;
      t += hold * 1000 * this.zoneScale;
      const at = Math.floor(t);
      t += shrink * 1000 * this.zoneScale;
      plan.stages.push({ at, end: Math.floor(t), x, z, r, dps });
    }
    return plan;
  }

  /** One jet left wins, but not in the same breath: in a head-on pass both can go down, and
   *  whichever report had the shorter trip would otherwise crown a pilot already in the sea. */
  checkWinner() {
    if (this.phase !== 'countdown' && this.phase !== 'playing') return;
    const up = [...this.pilots.values()].filter((c) => c.inMatch && c.alive);
    if (!up.length) this.finish(null);
    else if (up.length === 1 && !this.decideAt) this.decideAt = this.now() + DRAW_MS;
  }

  finish(w) {
    this.phase = 'ended'; this.decideAt = 0;
    this.endAt = this.now() + RESULTS_MS;
    this.broadcast({ t: 'end', winner: w ? w.id : 0, name: w ? w.name : '' });
    this.lobby();
  }

  // ── the clock: call this ~10 times a second while anyone is connected ──
  tick() {
    const t = this.now();
    for (const c of [...this.waiting]) if (t - c.since > HELLO_MS) { this.waiting.delete(c); c.close('no hello'); }
    const limit = this.phase === 'lobby' ? SILENT_LOBBY_MS : SILENT_MS;
    for (const c of [...this.pilots.values()])
      if (t - c.seen > (c.inMatch ? limit : SILENT_LOBBY_MS)) { c.close('silent'); this.leave(c); }
    if (this.decideAt && t >= this.decideAt && (this.phase === 'countdown' || this.phase === 'playing')) {
      this.finish([...this.pilots.values()].find((c) => c.inMatch && c.alive) || null);
    } else if (this.phase === 'lobby') {
      if (this.launchAt && t >= this.launchAt) {
        this.launchAt = 0; this.launchAll = false;
        const ready = [...this.pilots.values()].filter((c) => c.ready);
        if (ready.length >= 2) this.start(ready);
      } else if (this.pilots.size && t - this.idleFrom > EMPTY_MS) {
        for (const c of [...this.pilots.values()]) {
          c.send({ t: 'error', msg: 'room closed after 15 minutes without a match' });
          this.pilots.delete(c.id); c.close('idle room');
        }
      }
    } else if (this.phase === 'countdown') {
      if (t >= this.startAt) {
        this.phase = 'playing';
        for (const c of this.pilots.values()) c.burnAt = t;
        this.lobby();
      }
    } else if (this.phase === 'playing') {
      this.referee(t);
    } else if (this.phase === 'ended' && t >= this.endAt) {
      this.phase = 'lobby'; this.startAt = 0; this.launchAt = 0; this.launchAll = false; this.match = null;
      this.idleFrom = t;
      for (const c of this.pilots.values()) { c.ready = false; c.alive = false; c.inMatch = false; }
      this.lobby();
    }
  }

  /** The server's own count of every hull: burn those outside the zone, call those who
   *  should have gone down, and end a match that has outlived its zone. */
  referee(t) {
    const Z = zoneAt(this.match.zone, t - this.startAt);
    for (const c of [...this.pilots.values()]) {
      if (!c.inMatch || !c.alive) continue;
      const dt = clamp((t - c.burnAt) / 1000, 0, 1);
      c.burnAt = t;
      if (c.pos && Math.hypot(c.pos[0] - Z.x, c.pos[2] - Z.z) > Z.r) c.hull -= Z.dps * ZONE_TRUST * dt;
      if (c.hull > 0) { c.downAt = 0; continue; }
      if (!c.downAt) c.downAt = t;
      else if (t - c.downAt > DOWN_GRACE_MS) this.down(c, '', true);
      if (this.phase !== 'playing') return;
    }
    if (t > this.match.closeAt + OVERTIME_MS * Math.max(0.3, this.zoneScale)) {
      const up = [...this.pilots.values()].filter((c) => c.inMatch && c.alive).sort((a, b) => b.hull - a.hull);
      this.finish(up[0] || null);
    }
  }

  down(c, cause, forced) {
    const t = this.now();
    c.alive = false;
    const by = t - c.hitAt < HIT_MEMORY_MS && this.pilots.has(c.hitBy) ? c.hitBy : 0;
    const out = { t: 'dead', id: c.id, by };
    if (cause) out.cause = cause;
    if (forced) out.forced = true;           // the pilot's own game has not noticed: tell it
    this.broadcast(out);
    this.checkWinner();
    this.lobby();
  }

  // ── messages ──
  /** One raw text frame. Returns false when the socket should be dropped. */
  message(c, text) {
    const t = this.now();
    c.seen = t;
    if (typeof text !== 'string' || text.length > MAX_BYTES) return false;
    c.tokens = Math.min(RATE_BURST, c.tokens + ((t - (c.tokenAt || t)) / 1000) * RATE);
    c.tokenAt = t;
    if (c.tokens < 1) return ++c.over < RATE_KICK;
    c.tokens--;
    let m;
    try { m = JSON.parse(text); } catch { return true; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return true;
    if (m.t === 'ping') { c.send({ t: 'pong', c: typeof m.c === 'number' ? m.c : 0, s: t }); return true; }
    if (m.t === 'hello') { this.join(c, m.name, m.key); return true; }
    if (!c.id) return true;                  // everything else needs a seat
    if (m.t === 'ready') {
      if (this.phase === 'lobby') { c.ready = m.on !== false; this.idleFrom = t; this.arm(); this.lobby(); }
    } else if (m.t === 'leave') {
      this.leave(c); c.close('left');
    } else if (m.t === 'st') this.state(c, m, t);
    else if (m.t === 'msl') this.missile(c, m, t);
    else if (m.t === 'dead') {
      if (c.inMatch && c.alive && this.phase === 'playing') this.down(c, m.cause === 'zone' ? 'zone' : '', false);
    }
    return true;
  }

  state(c, m, t) {
    // "ended" too: the survivor's victory lap must not freeze on everyone else's screen
    if (!c.inMatch || !c.alive || this.phase === 'lobby') return;
    const list = Array.isArray(m.n) ? m.n.slice(0, 4) : [m];
    const out = [];
    for (const raw of list) { const s = this.snapshot(c, raw, t); if (s) out.push(s); }
    if (out.length) this.broadcast({ t: 'st', id: c.id, ts: t, n: out }, c);
    if (Array.isArray(m.h) && this.phase === 'playing') for (const h of m.h.slice(0, 3)) this.guns(c, h, t);
  }

  /** One pose, checked. Null = not believable, and nobody else ever sees it. */
  snapshot(c, m, t) {
    if (!m || !Array.isArray(m.p) || !Array.isArray(m.q)) return null;
    const p = [fin(m.p[0], -2e4, 2e4), fin(m.p[1], -60, 4000), fin(m.p[2], -2e4, 2e4)];
    const q = [0, 1, 2, 3].map((i) => fin(m.q[i], -1.01, 1.01));
    if (p.some(Number.isNaN) || q.some(Number.isNaN) || Math.hypot(...q) < 0.5) return null;
    // the pilot's own sampling time keeps the motion even however bumpy the network is —
    // but only close to our clock, and never running backwards
    let at = typeof m.at === 'number' && Math.abs(m.at - t) < 1500 ? m.at : t;
    at = Math.min(at, t + 60);
    if (at <= c.posAt) return null;
    if (c.pos) {
      // a budget, not a per-message allowance: distance is paid for with time at V_MAX plus
      // one small reserve. Time counts from the last pose we BELIEVED, so an honest jet
      // whose messages stalled can always afford to catch up
      const can = c.slack + V_MAX * (c.posAt ? (at - c.posAt) / 1000 : 0);
      const d = Math.hypot(p[0] - c.pos[0], p[1] - c.pos[1], p[2] - c.pos[2]);
      if (d > can) return null;
      c.slack = Math.min(SLACK, can - d);
    }
    c.pos = p; c.posAt = at;
    const fire = m.fire === true || m.fire === 1;
    if (fire) c.fireAt = t;
    const num = (v, a, b, k) => { const n = fin(v, a, b); return Number.isNaN(n) ? 0 : round(n, k); };
    return { p, q, b: num(m.b, -3.2, 3.2, 1e4), mx: num(m.mx, -3.2, 3.2, 1e4), s: num(m.s, 0, V_MAX, 100),
      hp: Math.min(num(m.hp, 0, HULL, 10), Math.max(0, Math.ceil(c.hull))), fire, ab: m.ab ? 1 : 0, at: Math.round(at) };
  }

  dist(a, b) { return a.pos && b.pos ? Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) : Infinity; }

  /** "My cannon landed n rounds on them." The rounds are checked, the damage is ours. */
  guns(c, h, t) {
    if (!Array.isArray(h)) return;
    const tgt = this.pilots.get(h[0]);
    let n = Math.floor(fin(h[1], 0, 6));
    if (!(n > 0) || !tgt || tgt === c || !tgt.inMatch || !tgt.alive) return;
    if (t - c.fireAt > GUN_TRIGGER_MS || this.dist(c, tgt) > GUN_RANGE) return;
    c.guns = Math.min(GUN_BURST, c.guns + ((t - (c.gunsAt || t)) / 1000) * GUN_RATE);
    c.gunsAt = t;
    n = Math.min(n, Math.floor(c.guns));
    if (n < 1) return;
    c.guns -= n;
    tgt.hull -= n * GUN_HIT; tgt.hitBy = c.id; tgt.hitAt = t;
    tgt.send({ t: 'hit', from: c.id, dmg: n * GUN_HIT, kind: 'guns' });
  }

  missile(c, m, t) {
    const tgt = this.pilots.get(m.target);
    if (this.phase !== 'playing' || !c.alive || !tgt || tgt === c || !tgt.inMatch || !tgt.alive) return;
    if (t - c.mslAt < MSL_GAP_MS || this.dist(c, tgt) > MSL_RANGE) return;
    c.mslAt = t;
    tgt.hitBy = c.id; tgt.hitAt = t;
    tgt.send({ t: 'msl', from: c.id });
  }
}

/** The circle `t` ms after the start. The client's zone.js and mp.py have the same function. */
export function zoneAt(plan, t) {
  let { x, z, r, dps } = plan, stage = 0;
  for (const s of plan.stages) {
    if (t < s.at) break;
    stage++; dps = s.dps;
    const f = t >= s.end ? 1 : (t - s.at) / Math.max(1, s.end - s.at);
    x += (s.x - x) * f; z += (s.z - z) * f; r += (s.r - r) * f;
    if (f < 1) break;
  }
  return { x, z, r, dps, stage };
}
