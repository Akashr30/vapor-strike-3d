// VAPOR STRIKE — src/mp/net.js

import { PUBLIC } from '../core/boot.js';

// ══════════════════════════════════════════════════════════════
// SECTION: MULTIPLAYER — the wire
// One WebSocket to the arena, a clock synced to the server's, and a handler table keyed
// by message type. Knows nothing about jets: the match section registers handlers and
// reads NET.id / serverNow().
//
// Two servers speak this protocol. The office one (mp.py, mounted by dashboard.py at /ws)
// is a single arena. The public one (cloud/, NET.rooms) has a room per code, and its host
// counts MESSAGES — so there a client packs two snapshots and its gun hits (hitBox) into
// one message ten times a second, and pings only as often as the clock needs.
//
// Nothing here runs unless a pilot opens the multiplayer lobby. A page loaded from
// file:// (the double-click build) never even probes for a server.
// ══════════════════════════════════════════════════════════════
const NET = {
  ws: null, open: false,
  id: 0, color: '#ffffff',
  rooms: PUBLIC,          // the public server: rooms by code, packed messages
  room: '',               // …the one we are in, or about to join
  offset: 0,              // server ms − performance.now(): serverNow() is the sum
  rtt: 0,                 // round trip of the sample the offset came from (ms)
  on: Object.create(null),
};
let _bestRtt = Infinity, _pings = 0, _pingT = 0, _keep = 0;

const PING_FAST = 0.15, PING_FAST_N = 6;           // a quick burst first, to set the clock
const PING_S = PUBLIC ? 8 : 2;                     // …then this often
const PING_HIDDEN_MS = PUBLIC ? 8000 : 5000;       // …and off a timer while the tab is hidden
const hitBox = new Map();                          // rooms: rounds landed, pid → count, since the last pack
// rooms: tells the server a reconnecting browser from a new pilot, so the dead connection
// cannot go on holding the seat. New for every page load, never stored, says nothing else.
const KEY = PUBLIC ? [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('') : '';

/** Server time in ms. Every match timestamp (start, snapshots) is on this clock. */
function serverNow() { return performance.now() + NET.offset; }

/** Can this page reach an arena at all? file:// pages and plain static hosts cannot.
 *  A clean "no" (a 404 from a plain static server) is final; a request that fails
 *  outright is retried — the very first one on a fresh page load was seen failing in
 *  0 ms while the same request a second later succeeded. */
function mpAvailable(tries = 4) {
  if (!/^https?:$/.test(location.protocol)) return Promise.resolve(false);
  if (NET.rooms) return Promise.resolve(true);      // nothing to ask: the page came with its server
  return fetch('/api/mp', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json().then((j) => !!(j && j.ok), () => false) : false),
      () => (tries > 1
        ? new Promise((ok) => setTimeout(ok, 1500)).then(() => mpAvailable(tries - 1))
        : false));
}

function connect(onOpen, onClose) {
  close();
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'
    + (NET.rooms ? '?room=' + encodeURIComponent(NET.room) : ''));
  NET.ws = ws; _bestRtt = Infinity; _pings = 0; _pingT = 0; hitBox.clear();
  // The frame loop stops while a tab is hidden, and netTick with it — which is exactly when
  // a pilot is pasting the invite into a chat. A plain timer keeps the seat meanwhile.
  _keep = setInterval(() => { if (document.hidden) ping(); }, PING_HIDDEN_MS);
  ws.onopen = () => { if (NET.ws !== ws) return; NET.open = true; ping(); if (onOpen) onOpen(); };
  // only the CURRENT socket reports a close: a deliberate close() of an old one is not news
  ws.onclose = () => {
    if (NET.ws !== ws) return;
    NET.ws = null; NET.open = false; NET.id = 0; clearInterval(_keep);
    if (onClose) onClose();
  };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'pong') { onPong(m); return; }
    const h = NET.on[m.t];
    if (h) h(m);
  };
}

function send(obj) {
  const ws = NET.ws;
  if (ws && NET.open && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function close() {
  const ws = NET.ws;
  NET.ws = null; NET.open = false; NET.id = 0; clearInterval(_keep);
  if (ws) try { ws.close(); } catch (e) { /* already gone */ }
}

function ping() { send({ t: 'ping', c: performance.now() }); }

// The tightest round trip wins: its midpoint is the best estimate of the offset. The
// best is let to age a little per sample so a route change cannot pin a stale one.
function onPong(m) {
  const now = performance.now(), rtt = now - m.c;
  if (!(rtt >= 0) || typeof m.s !== 'number') return;
  _pings++;
  _bestRtt *= 1.05;
  if (rtt <= _bestRtt) { _bestRtt = rtt; NET.rtt = rtt; NET.offset = m.s + rtt / 2 - now; }
}

/** Ping cadence: a quick burst to converge, then every PING_S. The pings double as the
 *  keep-alive — a server drops a socket that has been silent too long. */
function netTick(rdt) {
  if (!NET.open) return;
  _pingT -= rdt;
  if (_pingT <= 0) { ping(); _pingT = _pings < PING_FAST_N ? PING_FAST : PING_S; }
}

export {
  KEY,
  NET,
  close,
  connect,
  hitBox,
  mpAvailable,
  netTick,
  send,
  serverNow,
};
