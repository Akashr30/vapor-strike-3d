// VAPOR STRIKE — cloud/pages/functions/ws.js
// The only address on pages.dev that runs code; every other path is a static file from
// ../public. It passes the socket on to the rooms in the Worker (see ../worker.js).
import { enterRoom } from '../../door.js';

export const onRequest = ({ request, env }) => enterRoom(request, env);
