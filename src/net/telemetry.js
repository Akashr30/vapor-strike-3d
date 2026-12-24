// VAPOR STRIKE — src/net/telemetry.js

import { G, PUBLIC, registerSystem } from '../core/boot.js';
import { HUD_ALT_K, HUD_SPD_K } from '../ui/hud.js';

// ══════════════════════════════════════════════════════════════
// SECTION: TELEMETRY (optional, silent, same-origin only)
// Reports health to the local dashboard.py server, if that is what is serving us.
//
// This must never affect the game. Four guarantees:
//   0. It is off in the copy published on the internet: visitors are not measured.
//   1. It is a hard no-op unless the page came over http(s) — a double-clicked
//      file:// game has no origin to post to, and stays exactly as it was.
//   2. It only ever posts to a SAME-ORIGIN relative path, so no external URL is
//      introduced and the "one CDN dependency" rule still holds.
//   3. sendBeacon cannot throw and ignores the response; the fetch fallback swallows
//      its own rejection. A missing/plain static server (which answers POST with 501)
//      therefore produces no console error and no unhandled rejection.
// One 5 s heartbeat plus a few one-shot events — negligible cost.
// ══════════════════════════════════════════════════════════════
const TELE_ON = !PUBLIC && (location.protocol === 'http:' || location.protocol === 'https:');
const TELE_URL = 'api/beacon';          // relative: same origin, whatever the port
const TELE_HB = 5;                      // s between heartbeats
const _teleSid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
let _teleNext = 0, _teleFpsMin = 0, _teleWave = -1, _teleErrs = 0, _teleState = '';

function tele(kind, extra) {
  if (!TELE_ON) return;
  // speed/altitude go through the SAME constants the HUD uses, so the dashboard can
  // never disagree with the numbers the pilot is reading. G.player is null on the menu.
  const p = G.player;
  const body = JSON.stringify(Object.assign({
    sid: _teleSid, kind,
    state: G.state, wave: G.wave, score: G.score,
    kills: G.kills || 0, fps: Math.round(G.fps || 0), fps_min: Math.round(_teleFpsMin),
    spd: p ? Math.round(p.speed * HUD_SPD_K) : 0,
    alt: p ? Math.round(Math.max(0, p.root.position.y) * HUD_ALT_K) : 0,
  }, extra || {}));
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon(TELE_URL, new Blob([body], { type: 'application/json' }));
    } else {
      fetch(TELE_URL, { method: 'POST', body, keepalive: true,
        headers: { 'Content-Type': 'application/json' } }).catch(() => {});
    }
  } catch (e) { /* telemetry is never allowed to matter */ }
}

// Surface whatever the error sink caught, so the dashboard shows real runtime errors.
function teleDrainErrors() {
  const errs = window.__ERRS__;
  if (!errs || errs.length <= _teleErrs) return;
  for (let i = _teleErrs; i < errs.length; i++) tele('error', { msg: String(errs[i]) });
  _teleErrs = errs.length;
}

if (TELE_ON) {
  registerSystem('telemetry', 99.5, (dt, t, rdt) => {
    if (G.fps > 0) _teleFpsMin = _teleFpsMin ? Math.min(_teleFpsMin, G.fps) : G.fps;
    teleDrainErrors();
    if (G.wave !== _teleWave) {                 // wave changes are worth their own event
      const first = _teleWave === -1;
      _teleWave = G.wave;
      if (!first && G.wave > 0) tele('wave');
    }
    // Takeoffs and deaths are read off the state machine rather than hooked into
    // startGame()/damagePlayer(), so game logic stays untouched by telemetry.
    if (G.state !== _teleState) {
      const prev = _teleState; _teleState = G.state;
      if (G.state === 'gameover') tele('death', { deaths: 1, cause: G.deathBy || '' });
      else if (prev && (G.state === 'playing' || G.state === 'launch')) tele('start');
    }
    if (G.realTime >= _teleNext) { _teleNext = G.realTime + TELE_HB; tele('hb'); }
  }, { always: true });

  // one last beacon on the way out, so the dashboard sees the tab close rather than
  // waiting for the heartbeat to time out
  addEventListener('pagehide', () => tele('end'));
  tele('open');
}


