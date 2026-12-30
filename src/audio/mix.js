// VAPOR STRIKE — src/audio/mix.js
import * as THREE from 'three';
import { G } from '../core/boot.js';
import { late } from '../core/late.js';
import { clamp, clamp01, damp, lerp, smoothstep } from '../core/math.js';
import { natRng } from '../world/nature.js';
import { camera } from '../render/renderer.js';
import { _ckOn } from '../camera/camera.js';
import { groundHeightAt } from '../world/terrain.js';
import { BANK } from './bank.js';

// ══════════════════════════════════════════════════════════════
// SECTION: THE MIX — where every sound of bank.js is heard from, and how loud
//
//   engine ─ too much ─┬───┐
//   calm ──────────────┤   ├─ hull ──┐    our own jet: what it does (engine) and what is heard when
//                      └ again ┘     │    it does nothing (calm); and all of it once more, a moment later
//   world ── wall ───────────────────┤    everything outside: guns, rockets, explosions, the other jets
//   hills ── wall ───────────────────┼── squeeze ── out      (hills = the echo, a convolver)
//   near  ───────────────────────────┤    what the pilot hears at first hand: the rounds that hit him
//   ear   ───────────────────────────┘    tones in the headset, turned up as the engines get louder
//
// * In flight there is the plane and nothing else: no wind, no creaking, no ship, and no note that
//   goes on and on. (All that was in here once, and was heard as rain on the glass, as an open car
//   window and as one long "goinnnnn".) What was left then was heard as air, not as an engine: how
//   the two differ stands at the top of bank.js.
// * A thing with a place is heard FROM there: fainter and duller with distance, left or right of
//   the CAMERA. The three nearest jets and two nearest rockets are sounds that never stop; they
//   are only moved, and their pitch follows how fast they come or go (Doppler). A pass close by
//   needs nothing else. OUR OWN JET is one of them: on the catapult it tears away from the lens and
//   the lens then rushes up to it, and with a sound that stayed the same all the while the take-off
//   did not fit what was seen.
// * What is seen is heard in the same frame. A far bang is NOT late, as it would be in truth (it
//   once was, by a third of a second, and all it did was to look wrong); the burner's sound comes
//   and goes by the same law as its flame (burner.js); and the mix comes after the camera (order
//   91.4), or it would hear where everything was a frame ago, and waver when frames are uneven.
// * Each thing the pilot does has the sound the player chose for it (engines()): flying along, Shift,
//   climbing, diving, hard turns, the J-turn, the cockpit. They are all parts of one engine that
//   come forward and go back; nothing is switched.
// * What turns is never heard standing still (that is a note) nor running down (that is a siren).
//   It wavers a little all the time, sinks when nothing happens, and is taken away while it comes down.
// * The cannon keeps its own time. fireRound() falls on frames, and a gun that falls on frames
//   limps; so a round only says "still firing", and the shots are laid down on an even grid ahead.
// * Nothing here is ever built twice: the graph stands from the first click on, and a frame only
//   turns knobs (set()), each only when it has really moved.
// * `?sound=old`, or the classic look (?nature=0), has the old beeps and hums (sfx.js).
// ══════════════════════════════════════════════════════════════
const MIX = { on: BANK.on, live: false };

// how loud, all by ear of the meter: cruise about -25 dB, burner -18, a burst -17, a near explosion -11
const LOUD = { engine: 0.30, calm: 0.33, jet: 2.7, rocket: 1.5, gun: 0.27, egun: 0.72 };
const GUN_BEAT = 1 / 26;                   // 1560 rounds a minute: two for every tracer that is drawn
const SOUND_V = 340, MACH1 = 0.41;         // units a second; Mach 1 on the dial (wake.js)
const HOME = 28.4;                         // how far behind the jet the camera flies when all is calm
const AGAIN = [0.0029, 0.0033];            // how late our engines are heard the second time, left and right, in seconds. IT STANDS STILL: moving, it is that "eeeewww"
const OVER = Float32Array.from({ length: 4097 }, (_, i) => Math.tanh(8.8 * (i / 2048 - 1)));      // they are a little more than an ear can take: the peaks are rounded off

let C = null, N = null;                    // the audio context; its lasting parts
const rnd = natRng(4711), _p = new THREE.Vector3(), _r = new THREE.Vector3(), _f = new THREE.Vector3();
const now = () => C.currentTime;

const knob = (p) => ({ p, v: p.value });
function set(k, v, tau) {
  if (!(Math.abs(v - k.v) > 1e-4 + 0.004 * Math.abs(k.v))) return;      // (written so that a NaN stops here as well)
  k.v = v; k.p.setTargetAtTime(v, now(), tau);
}
const gain = (v, to) => { const g = C.createGain(); g.gain.value = v; if (to) g.connect(to); return g; };
function filter(type, f, q, to) { const b = C.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.connect(to); return b; }

// ── the parts that last ──
/** A sound that never stops, silent until its knob is turned. It waits for the bank if it has to. */
function lasting(name, to, off = 0) { const g = gain(0, to), o = { name, node: g, g: knob(g.gain), src: null, rate: null, off }; N.lasting.push(o); return o; }
function wake(o) {
  const b = BANK.sounds[o.name]; if (o.src || !b) return;
  o.src = C.createBufferSource(); o.src.buffer = b[0]; o.src.loop = true; o.src.connect(o.node); o.rate = knob(o.src.playbackRate); o.src.start(now(), o.off % b[0].duration);
}
/** A convolver takes nothing but the context's own rate, so the echo is stretched to it. */
function echoOf(b) {
  const k = b.sampleRate / C.sampleRate, n = Math.floor((b.length - 1) / k), o = C.createBuffer(b.numberOfChannels, n, C.sampleRate);
  for (let c = 0; c < b.numberOfChannels; c++) { const x = b.getChannelData(c), y = o.getChannelData(c); for (let i = 0; i < n; i++) { const u = i * k, j = u | 0; y[i] = x[j] + (x[j + 1] - x[j]) * (u - j); } }
  return o;
}
const arrived = () => { if (!C) return; N.lasting.forEach(wake); if (!N.hills.buffer && BANK.sounds.hills) N.hills.buffer = echoOf(BANK.sounds.hills[0]); };

/** One thing that moves about out there: its noise, its whine, how dull, which side. */
function mover(a, b, off) {
  const pan = C.createStereoPanner ? C.createStereoPanner() : null; if (pan) pan.connect(N.world);
  const lp = filter('lowpass', 4000, 0.4, pan || N.world);
  return { of: null, d: 0, dop: 1, lp: knob(lp.frequency), pan: pan && knob(pan.pan), a: lasting(a, lp, off), b: b ? lasting(b, lp, off * 0.7) : null };
}

function mixStart(ctx, out) {
  C = ctx; N = { lasting: [] };
  const squeeze = C.createDynamicsCompressor();
  squeeze.threshold.value = -15; squeeze.knee.value = 9; squeeze.ratio.value = 5; squeeze.attack.value = 0.002; squeeze.release.value = 0.22;
  squeeze.connect(out);
  const sum = gain(0.36, squeeze);           // so that only the big bangs reach the squeeze
  N.wall = filter('lowpass', 15000, 0.5, sum); N.hull = filter('lowpass', 15000, 0.5, sum); N.wallF = knob(N.wall.frequency); N.hullF = knob(N.hull.frequency);
  const side = C.createStereoPanner ? C.createStereoPanner() : gain(1); side.connect(N.hull); N.side = side.pan ? knob(side.pan) : null;
  N.world = gain(1, N.wall);
  N.own = gain(1, side); N.near = gain(1, sum); N.phones = gain(0.8, sum); N.ear = filter('bandpass', 1500, 0.55, N.phones); N.phonesG = knob(N.phones.gain);
  N.hills = C.createConvolver(); N.hills.connect(N.wall); N.echo = gain(1, N.hills);
  N.guns = gain(1, N.world); N.guns.connect(gain(0.22, N.echo));
  // Our own engines. All they do goes into one sum (in the seat: through the hull), is turned up until it is a little more than
  // the ear can take, and is heard once more a moment later. What is heard when nothing happens is only heard twice; that takes
  // away what lies at 155 Hz, so it is given back there
  const push = gain(0, N.own), top = filter('lowpass', 5000, -4.4, push), over = C.createWaveShaper(); over.curve = OVER; over.connect(top); N.push = knob(push.gain);
  const body = filter('peaking', 155, 1.1, over), in2 = filter('lowpass', 18000, -3.1, body), in1 = filter('lowpass', 18000, -3.1, in2); N.engine = gain(1, in1);
  N.seat = [[in1.frequency, 18000, 1500], [in2.frequency, 18000, 2600], [body.gain, 0, 6], [top.frequency, 5000, 2600]].map(([k, out, seat]) => ({ k: knob(k), out, seat }));
  const ears = C.createChannelSplitter(2), again = C.createChannelMerger(2); again.connect(filter('lowpass', 3000, -4.4, gain(0.6, N.own)));
  AGAIN.forEach((t, i) => { const d = C.createDelay(0.02); d.delayTime.value = t; ears.connect(d, i); d.connect(again, 0, i); });
  const still = filter('peaking', 155, 1.2, N.own); still.gain.value = 5; still.connect(gain(0.83, ears)); push.connect(ears);
  N.dry = lasting('own', N.engine); N.burn = lasting('burner', N.engine, 1.7); N.turbine = lasting('turbine', N.engine);
  const fine = filter('lowpass', 3000, -3.1, over); N.fine = knob(fine.frequency); N.spool = lasting('spool', fine);
  const thru = filter('lowpass', 18000, -3.1, still); N.seat.push({ k: knob(thru.frequency), out: 18000, seat: 1300 }); N.calm = lasting('roar', thru, 4.1); N.sing = lasting('whine', thru, 2.2);
  N.jets = [mover('roar', 'whine', 1.3), mover('roar', 'whine', 3.1), mover('roar', 'whine', 5.2)];
  N.rockets = [mover('burn', null, 0.9), mover('burn', null, 3.3)];
  MIX.live = true; arrived();
}

// ── one-shots ──
const took = Object.create(null);
/** Another take each time, never the same twice running. */
function take(name) { const l = BANK.sounds[name]; if (!l) return null; const n = l.length; return l[took[name] = n < 2 ? 0 : ((took[name] ?? 0) + 1 + ((rnd() * (n - 1)) | 0)) % n]; }

let slow = 1;                              // slow motion is deeper, too
function one(name, vol, { rate = 1, pan = 0, dull = 0, wait = 0, echo = 0, to = N.world } = {}) {
  const b = take(name); if (!b || !(vol > 0.002)) return;
  const s = C.createBufferSource(); s.buffer = b; s.playbackRate.value = rate * slow * (0.96 + 0.08 * rnd());
  let end = s;
  if (dull) { const f = C.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = dull; f.Q.value = 0.4; end.connect(f); end = f; }
  const g = gain(vol); end.connect(g); end = g;
  if (pan && C.createStereoPanner) { const q = C.createStereoPanner(); q.pan.value = clamp(pan, -1, 1); end.connect(q); end = q; }
  end.connect(to); if (echo) end.connect(gain(echo, N.echo));
  s.start(now() + wait);
}
/** What distance does to a sound at `at`; `near` = where it is down to half. */
const far = { d: 0, k: 1, pan: 0, dull: 0 };
function from(at, near) {
  _p.copy(at).sub(camera.position); const d = far.d = _p.length();
  _r.set(1, 0, 0).applyQuaternion(camera.quaternion);
  far.pan = d > 1 ? clamp(_p.dot(_r) / d, -1, 1) * 0.85 * clamp01(d / 20) : 0;
  far.k = near / (near + d); far.dull = 15000 / (1 + d / 110);
  return far;
}
function placed(name, vol, at, near, o = {}) {
  if (!at) { one(name, vol, o); return; }
  const f = from(at, near); one(name, vol * f.k, { ...o, pan: f.pan, dull: f.dull });
}
/** A tone in the headset. */
function tone(f0, sec, vol, { f1 = f0, wait = 0, type = 'triangle' } = {}) {
  const o = C.createOscillator(), g = C.createGain(), t = now() + wait; o.type = type;
  o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + sec);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.006); g.gain.setValueAtTime(vol, t + Math.max(0.007, sec - 0.015)); g.gain.linearRampToValueAtTime(0, t + sec);
  o.connect(g); g.connect(N.ear); o.start(t); o.stop(t + sec + 0.01);
}
let gunTill = -1, gunNext = 0, side = 1;
function gunTime() {
  const t = now(), end = Math.min(t + 0.055, gunTill); if (gunNext < t) gunNext = t;
  for (; gunNext < end; gunNext += GUN_BEAT) one('shot', LOUD.gun * (0.92 + 0.16 * rnd()), { wait: gunNext - t, to: N.guns });
}

const NEXT = Object.create(null), GAP = { egun: 0.05, hit: 0.045, struck: 0.05, explosion: 0.02, lock: 0.05, crash: 0.09, zip: 0.05 };
/** `at` = where it happens (a Vector3), or nothing for "right here". */
function mixPlay(name, vol = 1, at = null) {
  if (!MIX.live) return;
  if (name === 'gun') { gunTill = now() + 0.125; gunTime(); return; }
  if (GAP[name]) { const t = now(); if (NEXT[name] > t) return; NEXT[name] = t + GAP[name]; }
  switch (name) {
    case 'rgun': case 'egun': placed('shot', LOUD.egun * vol, at, 90, { rate: 0.86, echo: 0.2 }); placed('shot', LOUD.egun * vol * 0.9, at, 90, { rate: 0.88, wait: GUN_BEAT, echo: 0.2 }); break;
    case 'zip': placed('zip', 0.5 * vol, at, 14); break;
    case 'hit': placed('tick', 0.80 * vol, at, 200, { echo: 0.1 }); break;
    case 'struck': one('bang', 0.60 * vol, { to: N.near, pan: (side = -side) * 0.3 * rnd() }); break;
    case 'explosion': placed('boom', 0.62 * vol, at, 260, { echo: 0.30, rate: 1.06 - 0.10 * vol }); break;
    case 'splash': placed('sea', 0.60 * vol, at, 200, { echo: 0.2, rate: 1.1 }); break;
    case 'crash': placed('ground', 0.70 * vol, at, 280, { echo: 0.35 }); break;
    case 'crashSea': placed('sea', 0.70 * vol, at, 280, { echo: 0.3 }); break;
    case 'diveSea': one('sea', 0.65, { echo: 0.3 }); one('boom', 0.30, { echo: 0.3 }); break;
    case 'diveLand': one('ground', 0.65, { echo: 0.4 }); one('boom', 0.40, { echo: 0.3, wait: 0.03 }); break;
    case 'bossDeath': placed('boom', 0.75, at, 420, { rate: 0.62, echo: 0.5 }); placed('ground', 0.6, at, 420, { rate: 0.7, wait: 0.24, echo: 0.4 }); placed('boom', 0.5, at, 420, { rate: 0.78, wait: 0.62, echo: 0.4 }); break;
    case 'missile': if (at) placed('launch', 0.62 * vol, at, 120, { echo: 0.25 }); else one('launch', 0.36 * vol, { pan: (side = -side) * 0.22, echo: 0.28 }); break;
    case 'flare': one('flare', 0.32 * vol, { echo: 0.12 }); break;
    case 'cat': kick(0.24 * vol); break;                              // (the ship's machinery is not heard: only what the engines do)
    case 'swing': one('jturn', 0.62 * vol, { to: N.engine }); break;
    case 'lock': tone(1180, 0.045, 0.10); break;
    case 'lockHard': tone(1480, 0.07, 0.12); tone(1960, 0.13, 0.12, { wait: 0.085 }); break;
    case 'warning': if (G.incoming.length) break;      // (the missile tone is on already: sfx.js)
    case 'pullup': tone(560, 0.24, 0.16, { f1: 1180 }); break;
    case 'uiClick': if (G.state === 'launch') break; tone(1900, 0.018, 0.09); tone(950, 0.030, 0.08, { wait: 0.012 }); break;
    default: break;
  }
}

// ── our own engines ──
const us = { d: HOME, dop: 1, near: 1, thr: 0.26, rpm: 0.26, fire: 0, stir: 0, deck: 0, up: 0, dive: 0, load: 0, calm: 0, fresh: 0, spin: 0, drop: false, hush: 0, v: 0, bank: 0, climb: 0, boom: 0, lit: false, seat: false, swish: 0 };
let low = 0, clock = 0;
/** The burners catch: a push in the chest. */
const kick = (vol) => one('light', vol * (us.seat ? 0.8 : 1), { to: N.engine });

function engines(p, on, menu, seat, dt, rdt) {
  const launch = G.state === 'launch', live = G.state === 'playing', b = p.boost01, held = launch && p.speed < 1, jt = p.jturn > 0, fast = clamp01(p.speed / 165);
  // from where: how far off, coming or going, left or right
  _p.copy(p.root.position).sub(camera.position); const d = Math.max(_p.length(), 1);
  if (seat || us.seat || Math.abs(d - us.d) > 6 + 300 * rdt) us.dop = 1;            // (in the seat; or the picture was cut)
  else if (dt > 0) us.dop = damp(us.dop, clamp(1 / (1 + (d - us.d) / dt / SOUND_V), 0.9, 1.1), 14, rdt);      // (no more than this: a long slide of the pitch is that "eeeewww" again)
  us.d = d; us.seat = seat; us.near = seat ? 1 : Math.pow(HOME / Math.max(d, 16), 0.45);
  if (N.side) set(N.side, seat ? 0 : clamp(_p.dot(_r) / d, -1, 1) * 0.6, 0.04);
  // what they do
  const lit = !!on && p.boosting, fire = us.fire += ((lit ? 1 : 0) - us.fire) * (1 - Math.exp(-(lit ? 7.5 : 5) * dt)), flame = lit ? Math.sqrt(fire) : fire;      // (just as burner.js lets the flame grow and die)
  if (lit && !us.lit) kick(0.19);
  us.fresh = lit && !us.lit ? 1 : damp(us.fresh, 0, 0.8, rdt); us.lit = lit;
  const pull = jt ? 0.7 : live ? smoothstep(0.6, 1, p.turn01) : 0, up = us.up = damp(us.up, live && !jt ? clamp(p.climb / 0.5, -1, 1) : 0, 2.4, rdt), load = us.load = damp(us.load, pull, pull > us.load ? 14 : 6, rdt);
  const want = menu ? 0.26 : held ? 0.40 + 0.60 * Math.sqrt(2 * b) : lit || jt ? 1 : 0.5 + (up > 0 ? 0.36 : 0.08) * up;
  us.thr = damp(us.thr, want, want > us.thr ? 10 : 6, rdt); us.rpm = damp(us.rpm, us.thr, us.thr > us.rpm ? 3.6 : 1.7, rdt);      // (what turns takes a moment to run up)
  us.deck = damp(us.deck, launch && (held || b >= 1) ? 1 : 0, 2.5, rdt);
  // how much is changing: speed won or lost, the stick, the lens
  if (dt > 0) {
    const k = 1 / dt, v = Math.abs(p.speed - us.v) * k, r = Math.abs(p.bank - us.bank) * k, c = Math.abs(p.climb - us.climb) * k;
    const s = on * clamp01(clamp01(v / 90) + clamp01((r - 0.4) / 2.5) + clamp01((c - 0.1) / 0.9) + (jt || us.deck > 0.5 ? 1 : 0)); us.stir = damp(us.stir, s, s > us.stir ? 12 : 0.55, rdt);      // (and for two seconds after)
    // a quick roll into a hard turn tears the air
    us.swish -= dt; if (live && !jt && pull > 0.12 && r > 1.1 && Math.abs(p.bank) > Math.abs(us.bank) && us.swish <= 0) { us.swish = 1.1; one('swish', 0.34 * (seat ? 0.5 : 1), { pan: p.bank > 0 ? 0.35 : -0.35, to: N.engine }); }
  }
  us.v = p.speed; us.bank = p.bank; us.climb = p.climb;
  if (N.dry.src && N.burn.src) {           // (the others may come a moment later)
    // Which of the player's choices is heard: `calm` = he flies along, climbs or dives: the other jets' own roar with a little of the
    // exhaust below it, and it swells, more on the way up than on the way down; the exhaust and the burner when he asks for power or
    // turns; the turbine when he sits in the cockpit, where a climb or a dive lets that roar in through the walls instead
    const quiet = live ? (1 - fire) * (1 - load) * (seat ? 0.8 * Math.abs(up) : 1) : 0, calm = us.calm = damp(us.calm, quiet, quiet > us.calm ? 3 : 9, rdt);
    const swells = (up > 0 ? 1 + 0.85 * up : 1 - 0.5 * up) * (seat ? 1.5 : 1);
    const turn = slow * us.dop, air = on * us.near * clamp(us.dop * us.dop, 0.8, 1.25) * (1 + 0.35 * (menu || launch ? 0 : low)), work = Math.pow(us.thr, 1.2);
    clock += rdt; const sway = 1 + 0.022 * Math.sin(0.9 * clock) + 0.014 * Math.sin(2.3 * clock + 1), swell = Math.exp(0.22 * Math.sin(0.7 * clock + 0.5) + 0.14 * Math.sin(1.9 * clock));      // (what turns never stands still)
    set(N.dry.g, 0.62 * work * (1 + 0.8 * load) * (1 - 0.4 * fire) * (1 - 0.75 * calm) * (up > 0 ? 1 : 1 - 0.6 * up), 0.03); set(N.dry.rate, turn * (0.84 + 0.14 * us.thr + 0.16 * fast) * (1 - 0.10 * load) * (1 + 0.10 * up), 0.04);
    set(N.burn.g, flame * (1 + 0.4 * load), 0.03); set(N.burn.rate, turn * (0.92 + 0.10 * fast) * (1 - 0.06 * load) * (1 + 0.06 * up), 0.04);
    // The turbine may run up, but it never slides DOWN where it can be heard: that is a siren, a cat's meow, the player's "eeeewww".
    // When it has to come down it is taken away at the height where it is, and is back, softly, when it has got there
    us.dive = up < -0.3 ? Math.min(1, us.dive + rdt / 3) : 0;                  // (the longer he dives the faster it turns)
    const goal = turn * (0.42 + 0.38 * Math.max(Math.min(us.rpm, us.thr), 0.5) + 0.20 * fast) * (1 + (up > 0 ? 0.16 : 0.04) * up) * (1 - 0.08 * load) * (1 + 0.16 * us.dive);
    if (!us.drop) { us.spin = Math.max(goal, us.spin * (1 - 0.03 * rdt)); us.drop = goal < us.spin * 0.98; } else if (us.hush > 0.93) { us.spin = goal; us.drop = false; }
    us.hush = damp(us.hush, us.drop ? 1 : 0, us.drop ? 13 : 2.2, rdt);
    const spin = us.spin * sway, heard = swell * (1 - us.hush);
    if (N.turbine.src) { set(N.turbine.g, 0.80 * Math.pow(Math.max(us.rpm, -0.62 * up), 1.9) * (1 + 0.35 * Math.abs(up) + 0.3 * load) * (seat ? (0.10 + 0.22 * us.stir) * (1 - 0.75 * Math.abs(up)) + 0.3 * fire * (0.3 + 0.7 * us.fresh) : 0) * heard, 0.05); set(N.turbine.rate, spin, 0.04); }
    if (N.spool.src) { set(N.spool.g, menu ? 0 : Math.max(0.03 + 0.015 * calm, 0.18 * Math.pow(us.rpm, 0.9) * (launch ? 1 : Math.max(fire * (0.3 + 0.7 * us.fresh), 0.5 * load))) * heard, 0.05); set(N.spool.rate, spin, 0.04); set(N.fine, 3000 + 2000 * clamp01(Math.max(launch ? 1 : 0, fire, load) * (seat ? 0 : 1)), 0.1); }
    us.boom = damp(us.boom, 0, 1.6, rdt);                                     // (for a moment the boom is all that is heard)
    set(N.push, LOUD.engine * air * (1 - 0.55 * us.boom) * (0.34 + 0.36 * us.thr + 0.30 * fire + 0.14 * load + 0.16 * Math.max(0, -up)), 0.03);
    set(N.calm.g, LOUD.calm * calm * air * swells, 0.05); if (N.calm.src) set(N.calm.rate, turn * (0.84 + 0.14 * us.thr + 0.16 * fast) * (1 + 0.06 * up), 0.04);
    set(N.sing.g, LOUD.calm * (0.15 + 0.12 * Math.abs(up)) * calm * air * swells * (0.25 + 0.75 * us.stir) * (1 - 0.8 * us.hush), 0.05); if (N.sing.src) set(N.sing.rate, turn * sway * (0.62 + 0.30 * us.thr + 0.12 * fast) * (1 + 0.1 * up), 0.04);
  }
  for (const f of N.seat) set(f.k, seat ? f.seat : f.out, 0.05);
  set(N.phonesG, 0.8 * (1 + on * (1.7 * Math.max(0, us.thr - 0.26) + 0.8 * fire + (us.up > 0 ? 0.5 : -0.9) * us.up)), 0.05);      // (the headset is turned up with the engines, or a lock is not heard on the burner, nor PULL UP in a dive)
}

// ── every frame ──
let tick = 0, mach = 0, boomT = 0;
const best = [null, null, null], bestD = [0, 0, 0], shotT = [], shotGone = [];
const offer = (o, d, n) => { for (let i = 0; i < n; i++) if (!best[i] || d < bestD[i]) { for (let j = n - 1; j > i; j--) { best[j] = best[j - 1]; bestD[j] = bestD[j - 1]; } best[i] = o; bestD[i] = d; return; } };
const placeOf = (o) => (o.root ? o.root.position : o.pos);
/** The nearest `voices.length` of what was offered get a voice each; one that already has a voice keeps it. */
function deal(voices, on, dt, turn) {
  const n = voices.length;
  for (const v of voices) if (v.of && !best.includes(v.of)) v.of = null;
  for (let i = 0; i < n; i++) {
    const o = best[i]; if (!o || voices.some((v) => v.of === o)) continue;
    const v = voices.find((w) => !w.of && w.a.g.v < 0.02); if (v) { v.of = o; v.d = bestD[i]; v.dop = 1; }
  }
  for (const v of voices) {
    if (!v.of || !on || !v.a.src) { set(v.a.g, 0, 0.06); if (v.b) set(v.b.g, 0, 0.06); continue; }
    _p.copy(placeOf(v.of)).sub(camera.position); const d = Math.max(_p.length(), 1);
    if (dt > 0) { v.dop = damp(v.dop, clamp(1 / (1 + clamp((d - v.d) / dt, -230, 400) / SOUND_V), 0.55, 1.9), 14, dt); v.d = d; }
    turn(v, v.of, d, _p.multiplyScalar(1 / d));
    if (v.pan) set(v.pan, clamp(_p.dot(_r), -1, 1) * 0.9 * clamp01(d / 16), 0.03);
    set(v.lp, 15000 / (1 + d / 75), 0.05);
  }
  best.fill(null);
}
/** `eye` = from the camera to it, one long. A jet roars backward and whines forward. */
function jetSound(v, J, d, eye) {
  const big = J === G.boss, k = LOUD.jet * Math.pow(50 / (50 + d), 2) * (big ? 1.6 : 1), ahead = _f.set(0, 0, -1).applyQuaternion(J.root.quaternion).dot(eye);   // 1 = flying away from us
  set(v.a.g, k * (0.62 + 0.38 * ahead), 0.05); set(v.b.g, k * 0.16 * clamp01(0.45 - 0.55 * ahead), 0.05);
  set(v.a.rate, slow * v.dop * (big ? 0.62 : 1.06), 0.04); set(v.b.rate, slow * v.dop * (big ? 0.5 : 0.96), 0.04);
}
function rocketSound(v, m, d) { set(v.a.g, LOUD.rocket * Math.pow(32 / (32 + d), 1.8) * smoothstep(0.1, 0.6, m.t), 0.05); set(v.a.rate, slow * v.dop * 1.62, 0.04); }

function mixFrame(dt, rdt) {
  if (!MIX.live) return;
  const p = G.player, menu = G.state === 'menu', off = G.state === 'paused' || G.state === 'gameover', on = !off && p.root.visible ? 1 : 0, b = p.boost01, seat = _ckOn;
  slow = lerp(0.6, 1, G.timeScale > 0 ? clamp01(G.timeScale) : 1);
  if ((++tick & 3) === 0) { const q = p.root.position; low = damp(low, 1 - smoothstep(6, 80, q.y - Math.max(0, groundHeightAt(q.x, q.z))), 8, rdt * 4); }
  _r.set(1, 0, 0).applyQuaternion(camera.quaternion);
  engines(p, on, menu, seat, dt, rdt);
  set(N.hullF, seat ? 2200 : 15000, 0.05); set(N.wallF, seat ? 1500 : 15000, 0.05);
  if (gunTill > now()) gunTime();

  // who else is about
  if (!off) { for (const J of G.targets) if (J.alive && J.root && J.root.visible && (J.kind === 'enemy' || J.kind === 'remote')) offer(J, camera.position.distanceTo(J.root.position), 3); if (G.boss && G.boss.root) offer(G.boss, Math.max(1, camera.position.distanceTo(G.boss.root.position) - 40), 3); }
  deal(N.jets, !off, dt, jetSound);
  if (!off) for (const list of [G.missiles, G.enemyMissiles]) for (let i = 0; i < list.length; i++) if (list[i].alive || list[i].zombie) offer(list[i], camera.position.distanceTo(list[i].pos), 2);
  deal(N.rockets, !off, dt, rocketSound);
  if (off || !(dt > 0)) return;

  // rounds that went past the jet
  const at = p.root.position;
  for (let i = 0; i < G.enemyBullets.length; i++) {
    const s = G.enemyBullets[i]; if (!s.alive) continue;
    if (!(s.t >= shotT[i])) shotGone[i] = false; shotT[i] = s.t;
    if (shotGone[i]) continue;
    _p.copy(at).sub(s.pos); if (_p.dot(s.dir) > 0) continue;
    shotGone[i] = true; const d = _p.length(); if (d < 26) mixPlay('zip', 1 - 0.6 * d / 26, s.pos);
  }
  // Mach 1: heard at any height, or the pilot who picked it would hardly ever hear it. Loudest with the cone of fog, low over
  // the sea (wake.js); elsewhere it is softer, and not again for twenty seconds
  boomT -= dt; if (G.state === 'playing' && mach < MACH1 && b >= MACH1 && boomT <= (late.coneUp ? 15 : 0)) { const k = us.boom = late.coneUp ? 0.75 + 0.25 * low : 0.45; boomT = 20; one('sonic', (seat ? 1.0 : 1.5) * k, { echo: 0.2 }); }
  mach = b;
}

BANK.each = arrived;
if (G.dev) window.__SOUND = { MIX, BANK, LOUD, us, parts: () => N, tone, one, play: mixPlay };

export { MIX, mixFrame, mixPlay, mixStart, tone };
