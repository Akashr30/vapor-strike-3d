// The public server's rules, tested without a network: `npm test` (Node's own test runner,
// no packages). Time is a plain number the tests move by hand, so nothing here waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PLAYERS, Pilot, Room, ROOM_RE, zoneAt } from './room.js';

function setup(names = [], opts = {}) {
  const w = { t: 1_000_000, all: [] };
  let seed = 7;
  w.room = new Room({ now: () => w.t, zoneScale: opts.zoneScale || 1,
    random: () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; } });
  w.add = (name, key) => {
    const got = [];
    const c = new Pilot((text) => got.push(JSON.parse(text)), (why) => { c.why = why; });
    c.got = got; c.say = (m) => { const ok = w.room.message(c, typeof m === 'string' ? m : JSON.stringify(m)); return ok; };
    c.last = (t) => got.filter((m) => m.t === t).pop();
    c.count = (t) => got.filter((m) => m.t === t).length;
    if (w.room.connect(c)) { c.say({ t: 'hello', name, key }); w.all.push(c); }
    return c;
  };
  w.run = (ms, each) => { for (let e = w.t + ms; w.t < e;) { w.t += 100; if (each) each(); w.room.tick(); } };
  w.fly = () => { for (const c of w.all) if (c.alive && c.pos) c.say({ t: 'st', n: [pose(c, w.t)] }); };
  for (const n of names) w.add(n);
  return w;
}
/** where an honest jet would be now: straight on at cruise from wherever it was last */
const pose = (c, at, o = {}) => ({ p: o.p || [...c.pos], q: [0, 0, 0, 1], b: 0, mx: 0, s: 90, hp: 100, fire: !!o.fire, ab: 0, at });
/** two pilots in a running match, `gap` units apart */
function duel(gap = 300, opts) {
  const w = setup(['ASHA', 'RAVI'], opts), [a, b] = w.all;
  a.say({ t: 'ready' }); b.say({ t: 'ready' });
  w.run(3200); w.run(4200, w.fly);
  assert.equal(w.room.phase, 'playing');
  b.pos = [a.pos[0] + gap, a.pos[1], a.pos[2]]; b.posAt = a.posAt = w.t;
  return { w, a, b };
}

test('room codes', () => {
  for (const ok of ['BCDFG', 'AB12', 'ABCD1234']) assert.ok(ROOM_RE.test(ok), ok);
  for (const no of ['', 'ABC', 'ABCDEFGHI', 'AB-12', '../X', 'abcde']) assert.ok(!ROOM_RE.test(no), no);
});

test('a room seats three, says so to the fourth, and tells names apart', () => {
  const w = setup(['ace', 'Ace', '<b>ACE</b>']);
  assert.deepEqual(w.all.map((c) => c.name), ['ACE', 'ACE-2', 'BACEB']);
  assert.equal(w.room.pilots.size, MAX_PLAYERS);
  const late = w.add('LATE');
  assert.match(late.last('error').msg, /full/);
  assert.equal(late.open, false);
  assert.equal(w.room.waiting.size, 0);
});

test('everyone ready: starts after 3 s, and a misclick can still be taken back', () => {
  const w = setup(['A', 'B']), [a, b] = w.all;
  a.say({ t: 'ready' }); b.say({ t: 'ready' }); w.run(2000);
  b.say({ t: 'ready', on: false }); w.run(5000);
  assert.equal(w.room.phase, 'lobby');
  b.say({ t: 'ready' }); w.run(3200);
  assert.equal(w.room.phase, 'countdown');
  const s = a.last('start');
  assert.equal(Object.keys(s.spawns).length, 2);
  assert.ok(Math.hypot(s.spawns[1][0] - s.spawns[2][0], s.spawns[1][2] - s.spawns[2][2]) > 2900, 'spawned far apart');
});

test('one idle visitor cannot hold the room up', () => {
  const w = setup(['A', 'B', 'IDLER']), [a, b, idle] = w.all;
  a.say({ t: 'ready' }); b.say({ t: 'ready' });
  assert.equal(a.last('lobby').launchAll, false);
  w.run(20000, () => idle.say({ t: 'ping', c: 1 }));
  assert.equal(w.room.phase, 'lobby');
  w.run(11000, () => { for (const c of w.all) c.say({ t: 'ping', c: 1 }); });
  assert.notEqual(w.room.phase, 'lobby');
  assert.equal(idle.last('start').spawns[idle.id], undefined, 'the idler sits this one out');
});

test('poses are relayed with the pilot’s own time, two to a message', () => {
  const { w, a, b } = duel();
  const p = [...a.pos], n = b.count('st');
  w.t += 100;
  a.say({ t: 'st', n: [pose(a, w.t - 50, { p: [p[0], p[1], p[2] - 4.5] }), pose(a, w.t, { p: [p[0], p[1], p[2] - 9] })] });
  assert.equal(b.count('st'), n + 1);
  const m = b.last('st');
  assert.equal(m.id, a.id); assert.equal(m.n.length, 2); assert.equal(m.n[1].at - m.n[0].at, 50);
  assert.equal(a.last('st')?.id === a.id, false, 'never echoed to the sender');
});

test('nobody teleports or outruns the burner, but a stalled jet catches up', () => {
  const { w, a, b } = duel();
  const seen = () => b.count('st'), x0 = a.pos[0];
  let n = seen();
  w.t += 100; a.say({ t: 'st', n: [pose(a, w.t, { p: [x0 + 900, a.pos[1], a.pos[2]] })] });
  assert.equal(seen(), n, 'a 900 u jump is not shown to anyone');
  // 400 u/s, a little at a time: the reserve runs out within a second
  let shown = 0;
  for (let i = 1; i <= 40; i++) { w.t += 50; n = seen(); a.say({ t: 'st', n: [pose(a, w.t, { p: [x0 + i * 20, a.pos[1], a.pos[2]] })] }); if (seen() > n) shown++; }
  assert.ok(a.pos[0] - x0 <= 215 * 2.1 + 60, `kept to the speed limit (moved ${Math.round(a.pos[0] - x0)})`);
  // honest: five silent seconds, then the true position at burner speed
  const from = a.pos[0]; w.t += 5000; n = seen();
  a.say({ t: 'st', n: [pose(a, w.t, { p: [from + 165 * 5, a.pos[1], a.pos[2]] })] });
  assert.equal(seen(), n + 1);
});

test('junk numbers never reach another pilot', () => {
  const { w, a, b } = duel();
  const n = b.count('st');
  for (const p of [[NaN, 1, 1], ['x', 1, 1], [1e999, 1, 1], [1, 2], null, {}]) { w.t += 60; a.say({ t: 'st', n: [{ ...pose(a, w.t), p }] }); }
  for (const raw of ['{', '[]', '7', 'null', '"x"', '{"t":"st","n":7}', '{"t":"nope"}', '{"t":"st","p":[1,2,3],"q":"abcd"}']) { w.t += 60; assert.equal(a.say(raw), true); }
  assert.equal(b.count('st'), n);
  assert.equal(a.say('x'.repeat(5000)), false, 'an oversized message ends the connection');
});

test('gun hits: need a trigger, range and a real rate of fire; the server sets the damage', () => {
  const { w, a, b } = duel(300);
  const hits = () => b.got.filter((m) => m.t === 'hit').reduce((s, m) => s + m.dmg, 0);
  a.say({ t: 'st', n: [pose(a, w.t + 1)], h: [[b.id, 3]] });
  assert.equal(hits(), 0, 'trigger never down');
  w.t += 100; a.say({ t: 'st', n: [pose(a, w.t, { fire: true })], h: [[b.id, 2]] });
  assert.equal(hits(), 7);
  assert.equal(b.last('hit').from, a.id);
  a.say({ t: 'st', n: [pose(a, w.t + 1, { fire: true })], h: [[b.id, 2, 9999]] });
  assert.equal(hits(), 14, 'a claimed damage figure is ignored');
  // machine-gunning messages: 20 claims of 6 rounds in half a second
  for (let i = 0; i < 20; i++) { w.t += 25; a.say({ t: 'st', n: [pose(a, w.t, { fire: true })], h: [[b.id, 6]] }); }
  assert.ok(hits() <= 14 + (9 + 14 * 0.6) * 3.5, `limited to the cannon’s rate (did ${hits()})`);
  const far = duel(1200); far.w.t += 100;
  far.a.say({ t: 'st', n: [pose(far.a, far.w.t, { fire: true })], h: [[far.b.id, 2]] });
  assert.equal(far.b.count('hit'), 0, 'out of range');
});

test('missiles: cooldown and range', () => {
  const { w, a, b } = duel(1000);
  a.say({ t: 'msl', target: b.id }); w.t += 400; a.say({ t: 'msl', target: b.id });
  assert.equal(b.count('msl'), 1);
  w.t += 1200; a.say({ t: 'msl', target: b.id });
  assert.equal(b.count('msl'), 2);
  a.say({ t: 'msl', target: a.id }); a.say({ t: 'msl', target: 99 }); a.say({ t: 'msl', target: 'x' });
  assert.equal(b.count('msl'), 2);
});

test('a kill: credit goes to whoever really hit them last, and the match ends', () => {
  const { w, a, b } = duel(300);
  w.t += 100; a.say({ t: 'st', n: [pose(a, w.t, { fire: true })], h: [[b.id, 2]] });
  b.say({ t: 'dead', by: 777 });
  assert.deepEqual([a.last('dead').id, a.last('dead').by], [b.id, a.id]);
  w.run(800); assert.equal(a.last('end').winner, a.id);
  w.run(9200, () => { for (const c of w.all) c.say({ t: 'ping', c: 1 }); });
  assert.equal(w.room.phase, 'lobby');
  assert.equal(a.last('lobby').players.some((p) => p.ready), false, 'ready again for the next round');
});

test('both down in the same moment is a draw, not a win for the faster connection', () => {
  const { w, a, b } = duel(300);
  a.say({ t: 'dead' }); w.run(300); assert.equal(w.room.phase, 'playing');
  b.say({ t: 'dead' });
  assert.equal(a.last('end').winner, 0); assert.equal(b.last('end').winner, 0);
  const late = duel(300);
  late.a.say({ t: 'dead' }); late.w.run(900); late.b.say({ t: 'dead' });
  assert.equal(late.a.last('end').winner, late.b.id, 'a second later it is simply too late');
});

test('a doctored client cannot stay up on an empty hull', () => {
  const { w, a, b } = duel(300);
  const shoot = () => { a.say({ t: 'st', n: [pose(a, w.t, { fire: true })], h: [[b.id, 2]] }); b.say({ t: 'st', n: [pose(b, w.t)] }); };
  w.run(3500, shoot);
  assert.ok(b.hull <= 0);
  w.run(3500, shoot);
  assert.equal(a.last('dead').id, b.id); assert.equal(b.last('dead').forced, true);
  assert.equal(a.last('end').winner, a.id);
});

test('an honest pilot always goes down by their own report before the server steps in', () => {
  const { w, a, b } = duel(300);
  let health = 100, forced = false;
  w.run(8000, () => {
    if (!b.alive) return;
    const before = b.got.length;
    a.say({ t: 'st', n: [pose(a, w.t, { fire: true })], h: [[b.id, 1]] });
    for (const m of b.got.slice(before)) if (m.t === 'hit') health -= m.dmg;
    if (health <= 0) b.say({ t: 'dead', by: a.id }); else b.say({ t: 'st', n: [{ ...pose(b, w.t), hp: health }] });
    forced ||= !!b.last('dead')?.forced;
  });
  assert.equal(b.alive, false); assert.equal(forced, false);
});

test('the zone: four shrinks to nothing, each inside the last, and everyone reads the same circle', () => {
  for (let k = 0; k < 40; k++) {
    const { a, b } = duel(300);
    const z = a.last('start').zone;
    assert.deepEqual(z, b.last('start').zone);
    assert.deepEqual(z.stages.map((s) => s.r), [1500, 850, 400, 0]);
    let [x, y, r] = [z.x, z.z, z.r];
    for (const s of z.stages) { assert.ok(Math.hypot(s.x - x, s.z - y) + s.r <= r + 0.2); [x, y, r] = [s.x, s.z, s.r]; }
    assert.equal(zoneAt(z, 0).r, 2600); assert.equal(zoneAt(z, 1e9).r, 0);
    const s0 = z.stages[0], mid = zoneAt(z, (s0.at + s0.end) / 2);
    assert.ok(Math.abs(mid.r - 2050) < 2); assert.equal(mid.dps, 5);
  }
});

test('two pilots who ignore the zone are still not a match without end', () => {
  const { w } = duel(300, { zoneScale: 0.1 });
  let secs = 0;
  while (w.room.phase === 'playing' && secs < 120) { w.run(1000, w.fly); secs++; }
  assert.equal(w.room.phase, 'ended');
  assert.ok(secs < 60, `over after ${secs} s`);
});

test('leaving mid-match hands over the win; coming back takes the old seat', () => {
  const { w, a, b } = duel(300);
  w.room.leave(b);
  assert.equal(a.last('left').id, b.id); w.run(800); assert.equal(a.last('end').winner, a.id);
  const w2 = setup([]); const c = w2.add('ASHA', 'browser-1'); w2.add('RAVI', 'browser-2'); w2.add('MEERA', 'browser-3');
  const again = w2.add('ASHA', 'browser-1');             // same browser, the old socket not dead yet
  assert.equal(c.why, 'replaced'); assert.equal(again.name, 'ASHA'); assert.equal(w2.room.pilots.size, 3);
});

test('silence, idling and never saying hello all end; a hidden tab in the lobby does not', () => {
  const w = setup(['A', 'B']), [a, b] = w.all;
  const mute = new Pilot(() => {}, (why) => { mute.why = why; }); w.room.connect(mute);
  w.run(11000); assert.equal(mute.why, 'no hello');
  let k = 0; w.run(120000, () => { if (++k % 600 === 0) { a.say({ t: 'ping', c: 1 }); b.say({ t: 'ping', c: 1 }); } });   // once a minute
  assert.equal(w.room.pilots.size, 2);
  w.run(151000, () => a.say({ t: 'ping', c: 1 })); assert.equal(b.why, 'silent'); assert.equal(w.room.pilots.size, 1);
  w.run(15 * 60000, () => { if (a.open) a.say({ t: 'ping', c: 1 }); });
  assert.match(a.last('error').msg, /15 minutes/); assert.ok(w.room.empty);
});

test('a flood of messages is ignored, then disconnected', () => {
  const w = setup(['A']), [a] = w.all;
  let ok = true, sent = 0;
  while (ok && sent < 2000) { ok = a.say({ t: 'ping', c: 1 }); sent++; }
  assert.equal(ok, false); assert.ok(sent < 500);
  assert.ok(a.count('pong') <= 61);
});
