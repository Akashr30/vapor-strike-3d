// VAPOR STRIKE — cloud/worker.js
//
// The public server on Cloudflare. Two jobs:
//   • everything except /ws is the page itself, served from public/ by Cloudflare's static
//     hosting (which never sleeps and does not count towards the free plan's limits)
//   • /ws?room=CODE is a WebSocket into that room. Each code is its own Durable Object: one
//     small program, started near whoever opened the room, holding that match in memory
//
// The game has TWO addresses: this Worker on workers.dev, and the same page on pages.dev
// (pages/), because many office networks block workers.dev. The rooms live only HERE; the
// pages.dev one passes its sockets on to them (door.js), so friends meet in the same room
// whichever link they opened. Deleting this Worker would take multiplayer down on both.
//
// All the rules of a match live in room.js; this file only carries messages. The office
// server (dashboard.py + mp.py) is separate and unchanged.
import { DurableObject } from 'cloudflare:workers';
import { enterRoom } from './door.js';
import { Pilot, Room } from './room.js';

const TICK_MS = 100;

export class MatchRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = new Room({ zoneScale: Number(env.ZONE_SCALE) || 1 });
    this.timer = null;
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const pilot = new Pilot(
      (text) => { try { server.send(text); } catch { pilot.open = false; } },
      (why) => { try { server.close(1000, why); } catch { /* already gone */ } });
    if (!this.room.connect(pilot)) {
      server.close(1013, 'busy');
      return new Response(null, { status: 101, webSocket: client });
    }
    const gone = () => { pilot.open = false; this.room.leave(pilot); this.rest(); };
    server.addEventListener('message', (e) => {
      // one bad message costs its sender the connection, never the room
      let ok = false;
      try { ok = this.room.message(pilot, e.data); } catch (err) { console.error('message', err); }
      if (!ok) { pilot.close('bad message'); gone(); }
    });
    server.addEventListener('close', gone);
    server.addEventListener('error', gone);
    if (!this.timer) this.timer = setInterval(() => {
      try { this.room.tick(); } catch (err) { console.error('tick', err); }
      this.rest();
    }, TICK_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Nobody connected: stop the clock, so the room costs nothing and can be put away. */
  rest() {
    if (this.timer && this.room.empty) { clearInterval(this.timer); this.timer = null; }
  }
}

export default {
  async fetch(request, env) {
    return new URL(request.url).pathname === '/ws' ? enterRoom(request, env) : env.ASSETS.fetch(request);
  },
};
