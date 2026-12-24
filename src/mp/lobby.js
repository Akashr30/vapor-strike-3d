// VAPOR STRIKE — src/mp/lobby.js

// ══════════════════════════════════════════════════════════════
// SECTION: MULTIPLAYER — the screens
// The lobby card, the countdown / result banner, the kill feed and the pilots panel.
// DOM only: every decision is the match section's, which hands this section its
// callbacks (UI.cb) and calls the paint functions below.
//
// Body classes carry the layout, so a transition is one class write:
//   mpl — the lobby card is up (the start screen hides under it)
//   mp  — a match is on (the score / wave panel gives way to the pilots panel)
//   mpr — this server has rooms: CREATE / ROOM CODE / invite link instead of one JOIN
// ══════════════════════════════════════════════════════════════
const $ = (id) => document.getElementById(id);
const UI = {
  open: $('mpOpen'), card: $('mp'),
  joinRow: $('mpJoin'), name: $('mpName'), joinBtn: $('mpJoinBtn'),
  kick: $('mpKick'), create: $('mpNew'), code: $('mpCode'), codeBtn: $('mpCodeBtn'),
  codeOut: $('mpCodeOut'), copy: $('mpCopy'),
  room: $('mpRoom'), list: $('mpList'), ready: $('mpReady'),
  msg: $('mpMsg'), back: $('mpBack'),
  banner: $('mpBanner'), big: $('mpBig'), small: $('mpSmall'),
  warn: $('mpWarn'), feed: $('mpFeed'), info: $('mpInfo'),
  cb: { open: null, join: null, ready: null, back: null, create: null, code: null, copy: null },
};

// Clicks on the card must never reach #screens beneath it (that would start a
// single-player sortie), and typing a callsign must not fly the jet or cycle a lock.
function guard(el, fn) {
  if (!el) return;
  el.addEventListener('click', (e) => { e.stopPropagation(); if (fn) fn(e); });
  el.addEventListener('mousedown', (e) => e.stopPropagation());
}
guard(UI.open, () => UI.cb.open && UI.cb.open());
guard(UI.joinBtn, () => UI.cb.join && UI.cb.join(UI.name.value));
guard(UI.ready, () => UI.cb.ready && UI.cb.ready());
guard(UI.back, () => UI.cb.back && UI.cb.back());
guard(UI.create, () => UI.cb.create && UI.cb.create());
guard(UI.codeBtn, () => UI.cb.code && UI.cb.code());
guard(UI.copy, () => UI.cb.copy && UI.cb.copy());
guard(UI.card, null);
function field(el, enter) {
  if (!el) return;
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') enter();
  });
  el.addEventListener('keyup', (e) => e.stopPropagation());
}
field(UI.name, () => UI.cb.join && UI.cb.join(UI.name.value));
field(UI.code, () => UI.cb.code && UI.cb.code());

/** This server has rooms (once, at boot). `code` = the room an invite link asked for. */
function setRooms(code) {
  document.body.classList.add('mpr');
  if (UI.kick) UI.kick.textContent = 'ONLINE \u00b7 LAST JET FLYING';
  if (UI.code && code) UI.code.value = code;
}
function setCode(code) { if (UI.codeOut) UI.codeOut.textContent = code; }

function showOpenButton(on) { if (UI.open) UI.open.style.display = on ? '' : 'none'; }

function showLobby(on) {
  document.body.classList.toggle('mpl', on);
  if (on && UI.joinRow.style.display !== 'none' && UI.name) setTimeout(() => UI.name.focus(), 0);
}

function setJoined(joined) {
  UI.joinRow.style.display = joined ? 'none' : '';
  UI.room.style.display = joined ? '' : 'none';
}

function setMsg(text, bad) {
  UI.msg.textContent = text || '';
  UI.msg.classList.toggle('bad', !!bad);
}

/** The roster. `players` is the server's lobby list. */
function renderList(players, myId, phase, max) {
  const L = UI.list;
  while (L.firstChild) L.removeChild(L.firstChild);
  for (const p of players) {
    const li = document.createElement('li');
    li.style.setProperty('--c', p.color);
    const n = document.createElement('b'); n.textContent = p.name + (p.id === myId ? '  (YOU)' : '');
    const s = document.createElement('span');
    s.textContent = phase === 'lobby' ? (p.ready ? 'READY' : 'WAITING') : (p.alive ? 'FLYING' : 'DOWN');
    if (p.ready || p.alive) s.className = 'ok';
    li.appendChild(n); li.appendChild(s);
    L.appendChild(li);
  }
  for (let i = players.length; i < max; i++) {
    const li = document.createElement('li'); li.className = 'empty';
    li.textContent = 'OPEN SLOT';
    L.appendChild(li);
  }
  const me = players.find((p) => p.id === myId);
  UI.ready.textContent = me && me.ready ? 'NOT READY' : 'READY';
  UI.ready.classList.toggle('on', !!(me && me.ready));
  UI.ready.disabled = phase !== 'lobby';
}

// ── the banner: big centre text with an optional line under it ──
let _banT = 0;
function banner(big, small, cls, hold) {
  big = big || ''; small = small || '';
  const c = 'on' + (cls ? ' ' + cls : '');
  // callers may repaint every frame (countdown, spectating): only touch the DOM on change
  if (UI.big.textContent !== big) UI.big.textContent = big;
  if (UI.small.textContent !== small) UI.small.textContent = small;
  if (UI.banner.className !== c) UI.banner.className = c;
  _banT = hold || 0;                       // 0 = stays until replaced or cleared
}
function bannerOff() { UI.banner.className = ''; _banT = 0; }

function warn(text) {
  if (UI.warn.textContent !== text) UI.warn.textContent = text;
  UI.warn.classList.toggle('on', !!text);
}

// ── kill feed: newest on top, four lines, each fades out after FEED_T ──
const FEED_T = 6, FEED_MAX = 4;
const _feed = [];
function feed(text, color) {
  const d = document.createElement('div');
  d.textContent = text;
  if (color) d.style.setProperty('--c', color);
  UI.feed.insertBefore(d, UI.feed.firstChild);
  _feed.unshift({ el: d, t: FEED_T });
  while (_feed.length > FEED_MAX) { const f = _feed.pop(); f.el.remove(); }
}
function feedClear() { while (_feed.length) _feed.pop().el.remove(); }

/** Pilots panel: who is still flying. `rows` = [{name, color, alive, me}]. */
function renderInfo(rows) {
  const I = UI.info;
  while (I.firstChild) I.removeChild(I.firstChild);
  const h = document.createElement('div'); h.className = 'lbl';
  h.textContent = 'PILOTS  ' + rows.filter((r) => r.alive).length + '/' + rows.length;
  I.appendChild(h);
  for (const r of rows) {
    const d = document.createElement('div');
    d.className = 'pl' + (r.alive ? '' : ' down') + (r.me ? ' me' : '');
    d.style.setProperty('--c', r.color);
    d.textContent = r.name + (r.me ? ' (YOU)' : '');
    I.appendChild(d);
  }
}

function setMatchLayout(on) {
  document.body.classList.toggle('mp', on);
  if (!on) { bannerOff(); warn(''); feedClear(); }
}

function uiTick(rdt) {
  if (_banT > 0) { _banT -= rdt; if (_banT <= 0) bannerOff(); }
  for (let i = _feed.length - 1; i >= 0; i--) {
    const f = _feed[i];
    f.t -= rdt;
    if (f.t <= 0) { f.el.remove(); _feed.splice(i, 1); }
    else if (f.t < 1) f.el.style.opacity = f.t.toFixed(2);
  }
}

export {
  UI,
  banner,
  bannerOff,
  feed,
  renderInfo,
  renderList,
  setCode,
  setJoined,
  setMatchLayout,
  setMsg,
  setRooms,
  showLobby,
  showOpenButton,
  uiTick,
  warn,
};
