// VAPOR STRIKE — cloud/door.js
//
// Who may open a socket into a room. Shared by both addresses of the public game: worker.js
// (workers.dev) and pages/functions/ws.js (pages.dev). env.ROOMS is the same set of rooms
// for both.
import { ROOM_RE } from './room.js';

export function enterRoom(request, env) {
  const url = new URL(request.url);
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket')
    return new Response('this address speaks WebSocket', { status: 426 });
  // only our own page may open sockets here (other sites' scripts carry their own Origin)
  const origin = request.headers.get('Origin');
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* not a URL: refuse */ }
    if (host !== url.host) return new Response('wrong origin', { status: 403 });
  }
  const code = (url.searchParams.get('room') || '').toUpperCase();
  if (!ROOM_RE.test(code)) return new Response('bad room code', { status: 400 });
  return env.ROOMS.getByName(code).fetch(request);
}
