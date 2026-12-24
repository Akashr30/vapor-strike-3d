"""
VAPOR STRIKE — multiplayer arena (WebSocket relay). Standard library only.

One arena per server: players join a lobby, ready up, and a match starts 3 s after
everyone in the lobby (at least 2) is ready. Last jet flying wins, then everyone returns to the lobby.
A shrinking zone (below) guarantees every match ends and pushes the survivors together.

The server is a RELAY with a referee's notebook, not a physics engine. Each client
simulates its own jet and sends its state ~20x a second; the server stamps it with
server time and forwards it to everyone else. What the server owns: who is in the
lobby, when the match starts, where everyone spawns, the shared world seed, the zone
plan, who is still alive, and who won.

Damage authority (decided once, so clients never disagree):
  - guns:     the SHOOTER decides a hit and reports it ("hit" → forwarded to target)
  - missiles: the TARGET decides. A launch ("msl") is forwarded to the target, whose
              own game flies it with the ordinary enemy-missile code — so flares, the
              J-turn and the MISSILE warning all work exactly as in single-player.
  - death:    the victim reports it ("dead"); the server checks for a winner.
  - the zone: the server only PLANS it; each pilot's own game measures itself against
              the circle and applies the outside damage to itself, like a missile.

Protocol — JSON text frames, every message has a "t" field.
  client → server
    hello {name}                          join the lobby
    ready {on}                            toggle ready
    st    {p,q,b,s,hp,fire,...}           my jet state (relayed as-is, plus id/ts)
    hit   {target, dmg, kind}             my gun hit someone
    msl   {target}                        I fired a missile at someone
    fx    {k, ...}                        cosmetic event (flares, J-turn) for others
    dead  {by, cause?}                    I was shot down (cause "zone": the zone got me)
    ping  {c}                             clock sync
    leave {}
  server → client
    welcome {id, color, max, now}
    lobby   {phase, players:[{id,name,ready,color,alive}], max, startAt, launchAt, now}
    start   {seed, startAt, arena:{x,z,r}, zone, spawns:{id:[x,y,z,yaw]}}
    st      {id, ts, ...}                 another jet's state
    hit     {from, dmg, kind}
    msl     {from}
    fx      {id, k, ...}
    dead    {id, by, cause?}
    left    {id}
    end     {winner, name}
    pong    {c, s}
    error   {msg}

The zone ("zone" in start) — a plan fixed at match start, so every client computes the
same circle at the same server instant and nothing about it is sent again:
    {x, z, r, dps,                         the opening circle (= the arena) and its burn
     stages: [{at, end, x, z, r, dps}]}    each stage shrinks the circle linearly from the
                                           previous one to (x, z, r) over [at, end] ms
                                           after startAt, then holds until the next "at"
Outside the circle a pilot loses `dps` hull per second, where dps is the opening one
until the first stage starts shrinking and that stage's from then on. The last stage
closes to r = 0, so at that point everyone is outside and the burn ends the match.
Each new centre is a seeded random point that keeps the new circle inside the old one.
Dev: VAPOR_MP_ZONE_SCALE=0.25 time-compresses the whole plan (default 1 = as designed).
"""

import base64
import hashlib
import json
import math
import os
import random
import struct
import threading
import time

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_PLAYERS = max(2, min(4, int(os.environ.get("VAPOR_MP_MAX", "3"))))
LAUNCH_S = 3.0            # everyone ready → this long to cancel (a late joiner, a misclick)
COUNTDOWN_S = 4.0         # lobby → match: time to see where you are before control
RESULTS_S = 9.0           # match over → back to the lobby
ARENA_R = 2600.0          # arena radius (world units) the zone will start from
SPAWN_R = 1500.0          # spawn ring: far apart, every jet facing the centre
SPAWN_Y = 330.0           # clients lift this above any terrain at their spawn
IDLE_TIMEOUT_S = 15.0     # a socket silent this long is treated as gone
# the zone: hold the open arena long enough to find a fight, then four shrinks with
# breathing room between them. (hold before it s, shrink s, new radius, burn while/after)
ZONE_DPS0 = 3.0           # outside the opening circle: a nudge, not a sentence
ZONE_STAGES = [(40, 30, 1500.0, 5.0), (20, 28, 850.0, 8.0),
               (20, 26, 400.0, 12.0), (20, 25, 0.0, 20.0)]


def _env_scale(name, default=1.0):
    """A dev knob from the environment: a bad value warns and falls back, it never stops
    the arena (and with it the whole dashboard) from starting."""
    raw = os.environ.get(name, "")
    try:
        v = float(raw) if raw.strip() else default
    except ValueError:
        print(f"[mp] ignoring {name}={raw!r}: not a number, using {default}")
        return default
    if not math.isfinite(v) or v <= 0:
        print(f"[mp] ignoring {name}={raw!r}: must be a positive number, using {default}")
        return default
    return v


ZONE_SCALE = max(0.05, _env_scale("VAPOR_MP_ZONE_SCALE"))   # dev: time-compress the zone
PALETTE = ["#4fd1ff", "#ffb347", "#c38bff", "#7dff9b"]

now_ms = lambda: int(time.time() * 1000)


# ── WebSocket framing (RFC 6455, server side) ────────────────────────────────

def accept_key(key):
    return base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()


def read_exact(rf, n):
    buf = b""
    while len(buf) < n:
        chunk = rf.read(n - len(buf))
        if not chunk:
            raise ConnectionError("socket closed")
        buf += chunk
    return buf


def read_message(rf, send_ctl):
    """One complete message (fragments joined); answers pings itself. None on close."""
    parts, opcode0 = [], None
    while True:
        b0, b1 = read_exact(rf, 2)
        fin, op = b0 & 0x80, b0 & 0x0F
        masked, n = b1 & 0x80, b1 & 0x7F
        if n == 126:
            n = struct.unpack("!H", read_exact(rf, 2))[0]
        elif n == 127:
            n = struct.unpack("!Q", read_exact(rf, 8))[0]
        if n > 1 << 20:
            raise ConnectionError("frame too large")
        mask = read_exact(rf, 4) if masked else b"\0\0\0\0"
        data = bytearray(read_exact(rf, n))
        for i in range(n):
            data[i] ^= mask[i & 3]
        if op == 0x8:                          # close
            return None
        if op == 0x9:                          # ping → pong, then keep reading
            send_ctl(0xA, bytes(data))
            continue
        if op == 0xA:                          # pong
            continue
        if op in (0x1, 0x2):
            opcode0, parts = op, [bytes(data)]
        elif op == 0x0:                        # continuation
            parts.append(bytes(data))
        if fin:
            return b"".join(parts).decode("utf-8", "replace")


def frame(payload, opcode=0x1):
    n = len(payload)
    if n < 126:
        head = struct.pack("!BB", 0x80 | opcode, n)
    elif n < 65536:
        head = struct.pack("!BBH", 0x80 | opcode, 126, n)
    else:
        head = struct.pack("!BBQ", 0x80 | opcode, 127, n)
    return head + payload


class Client:
    def __init__(self, sock):
        self.sock, self.lock = sock, threading.Lock()
        self.id, self.name, self.color = 0, "", PALETTE[0]
        self.ready, self.alive, self.in_match = False, False, False
        self.last_seen = time.time()
        self.open = True

    def send(self, obj):
        self.send_raw(json.dumps(obj, separators=(",", ":")).encode())

    def send_raw(self, payload, opcode=0x1):
        if not self.open:
            return
        try:
            with self.lock:
                self.sock.sendall(frame(payload, opcode))
        except OSError:
            self.open = False


# ── the arena ────────────────────────────────────────────────────────────────

class Arena:
    def __init__(self):
        self.lock = threading.RLock()
        self.clients = {}
        self.next_id = 1
        self.phase = "lobby"              # lobby | countdown | playing | ended
        self.start_at = 0
        self.launch_at = 0                # everyone is ready: the match starts at this time
        self.end_at = 0
        self.match = None                 # {seed, arena, spawns, winner}
        self.reports = {}                 # dev probe reports, by player name
        threading.Thread(target=self._tick, daemon=True).start()

    # -- lobby --
    def summary(self):
        with self.lock:
            return {"ok": True, "phase": self.phase, "max": MAX_PLAYERS,
                    "players": [self._pub(c) for c in self.clients.values()]}

    def _pub(self, c):
        return {"id": c.id, "name": c.name, "ready": c.ready, "color": c.color, "alive": c.alive}

    def _lobby(self):
        return {"t": "lobby", "phase": self.phase, "max": MAX_PLAYERS, "startAt": self.start_at,
                "launchAt": self.launch_at, "now": now_ms(),
                "players": [self._pub(c) for c in self.clients.values()]}

    def broadcast(self, obj, exclude=None):
        payload = json.dumps(obj, separators=(",", ":")).encode()
        for c in list(self.clients.values()):
            if c is not exclude:
                c.send_raw(payload)

    def join(self, client, name):
        with self.lock:
            if client.id:
                return
            if len(self.clients) >= MAX_PLAYERS:
                client.send({"t": "error", "msg": f"arena full ({MAX_PLAYERS} players)"})
                return False
            client.id = self.next_id
            self.next_id += 1
            used = {c.color for c in self.clients.values()}
            client.color = next((p for p in PALETTE if p not in used), PALETTE[0])
            client.name = (str(name).strip()[:16] or f"PILOT-{client.id}").upper()
            self.clients[client.id] = client
            client.send({"t": "welcome", "id": client.id, "color": client.color,
                         "max": MAX_PLAYERS, "now": now_ms()})
            self._arm_launch()
            self.broadcast(self._lobby())
            return True

    def leave(self, client):
        with self.lock:
            if not self.clients.pop(client.id, None):
                return
            if client.in_match and self.phase in ("countdown", "playing"):
                client.alive = False
                self.broadcast({"t": "left", "id": client.id})
                self._check_winner()
            if self.phase == "countdown" and self._match_size() < 2:
                self.phase, self.start_at, self.match = "lobby", 0, None
            self._arm_launch()
            self.broadcast(self._lobby())

    def _match_size(self):
        return sum(1 for c in self.clients.values() if c.in_match)

    def set_ready(self, client, on):
        with self.lock:
            if self.phase != "lobby":
                return
            client.ready = bool(on)
            self._arm_launch()
            self.broadcast(self._lobby())

    def _arm_launch(self):
        """Everyone in the lobby ready (2+)? Then start after LAUNCH_S — not at once, so a
        pilot still typing a callsign, or one who readied by mistake, is not left behind.
        Anything that breaks "all ready" (a join, an un-ready, a leave) disarms it."""
        if self.phase != "lobby":
            return
        ready = [c for c in self.clients.values() if c.ready]
        if len(ready) >= 2 and len(ready) == len(self.clients):
            if not self.launch_at:
                self.launch_at = now_ms() + int(LAUNCH_S * 1000)
        else:
            self.launch_at = 0

    def _start(self, players):
        seed = random.randrange(1, 2 ** 31)
        rng = random.Random(seed)
        a0 = rng.uniform(0, 2 * math.pi)
        spawns = {}
        for i, c in enumerate(players):
            a = a0 + i * 2 * math.pi / len(players)
            x, z = math.cos(a) * SPAWN_R, math.sin(a) * SPAWN_R
            yaw = math.atan2(x, z)        # local −Z forward → facing the arena centre
            spawns[c.id] = [round(x, 2), SPAWN_Y, round(z, 2), round(yaw, 5)]
            c.in_match, c.alive = True, True
        self.phase = "countdown"
        self.start_at = now_ms() + int(COUNTDOWN_S * 1000)
        arena = {"x": 0, "z": 0, "r": ARENA_R}
        # the zone draws from its OWN stream: the spawn ring above stays what it always was
        zone = zone_plan(random.Random(seed ^ 0x5A0E), arena)
        self.match = {"seed": seed, "arena": arena, "zone": zone,
                      "spawns": spawns, "winner": 0}
        self.broadcast({"t": "start", "seed": seed, "startAt": self.start_at,
                        "arena": arena, "zone": zone, "spawns": spawns,
                        "players": [self._pub(c) for c in players]})
        self.broadcast(self._lobby())

    def _check_winner(self):
        if self.phase not in ("countdown", "playing"):
            return
        alive = [c for c in self.clients.values() if c.in_match and c.alive]
        if len(alive) <= 1:
            w = alive[0] if alive else None
            self.match["winner"] = w.id if w else 0
            self.phase, self.end_at = "ended", time.time() + RESULTS_S
            self.broadcast({"t": "end", "winner": w.id if w else 0, "name": w.name if w else ""})
            self.broadcast(self._lobby())

    def _tick(self):
        while True:
            time.sleep(0.1)
            with self.lock:
                for c in list(self.clients.values()):       # silent sockets are gone
                    if time.time() - c.last_seen > IDLE_TIMEOUT_S:
                        c.open = False
                        try:
                            c.sock.close()
                        except OSError:
                            pass
                if self.phase == "lobby" and self.launch_at and now_ms() >= self.launch_at:
                    self.launch_at = 0
                    ready = [c for c in self.clients.values() if c.ready]
                    if len(ready) >= 2 and len(ready) == len(self.clients):
                        self._start(ready)
                elif self.phase == "countdown" and now_ms() >= self.start_at:
                    self.phase = "playing"
                    self.broadcast(self._lobby())
                elif self.phase == "ended" and time.time() >= self.end_at:
                    self.phase, self.start_at, self.match = "lobby", 0, None
                    for c in self.clients.values():
                        c.ready, c.alive, c.in_match = False, False, False
                    self.broadcast(self._lobby())

    # -- messages --
    def on_message(self, c, m):
        t = m.get("t")
        c.last_seen = time.time()
        if t == "ping":
            c.send({"t": "pong", "c": m.get("c"), "s": now_ms()})
        elif t == "hello":
            self.join(c, m.get("name", ""))
        elif not c.id:
            return                                            # everything else needs a seat
        elif t == "ready":
            self.set_ready(c, m.get("on", True))
        elif t == "leave":
            self.leave(c)
        elif t == "st":
            # "ended" too: the survivor's victory lap must not freeze on everyone else's screen
            if c.in_match and c.alive and self.phase in ("countdown", "playing", "ended"):
                m["id"], m["ts"] = c.id, now_ms()
                self.broadcast(m, exclude=c)
        elif t in ("hit", "msl"):
            with self.lock:
                tgt = self.clients.get(int(m.get("target", 0) or 0))
                if tgt and tgt.alive and c.alive and self.phase == "playing":
                    out = {"t": t, "from": c.id}
                    if t == "hit":
                        out["dmg"] = max(0.0, min(40.0, float(m.get("dmg", 0) or 0)))
                        out["kind"] = str(m.get("kind", "guns"))[:12]
                    tgt.send(out)
        elif t == "fx":
            if c.in_match:
                m["id"] = c.id
                self.broadcast(m, exclude=c)
        elif t == "dead":
            with self.lock:
                if c.in_match and c.alive and self.phase in ("countdown", "playing"):
                    c.alive = False
                    out = {"t": "dead", "id": c.id, "by": int(m.get("by", 0) or 0)}
                    if m.get("cause"):
                        out["cause"] = str(m.get("cause"))[:12]
                    self.broadcast(out)
                    self._check_winner()
                    self.broadcast(self._lobby())
        elif t == "probe":                                    # dev: test harness reports
            rep = {"at": now_ms(), "data": m.get("data")}
            d = m.get("data") if isinstance(m.get("data"), dict) else {}
            z = d.get("zone") if isinstance(d.get("zone"), dict) else None
            with self.lock:
                if z and self.match and "zone" in self.match and isinstance(z.get("st"), (int, float)):
                    # the server's own answer for the instant the client measured at
                    rep["zone"] = zone_at(self.match["zone"], z["st"] - self.start_at)
            self.reports[c.name] = rep


def zone_plan(rng, arena):
    """The whole zone for one match, decided up front from the match seed (see the
    docstring). Times are ms after startAt; centres are rounded so the JSON that every
    client lerps between is exactly the plan the server checks probes against."""
    x, z, r = float(arena["x"]), float(arena["z"]), float(arena["r"])
    plan = {"x": x, "z": z, "r": r, "dps": ZONE_DPS0, "stages": []}
    t = 0.0
    for hold, shrink, r1, dps in ZONE_STAGES:
        # a centre whose circle fits inside the current one; sqrt spreads it evenly over
        # the disc, the 0.9 keeps the new edge off the old one (no free "already safe")
        a, d = rng.uniform(0, 2 * math.pi), (r - r1) * 0.9 * math.sqrt(rng.random())
        x, z, r = round(x + math.cos(a) * d, 1), round(z + math.sin(a) * d, 1), r1
        t += hold * 1000 * ZONE_SCALE
        at = int(t)
        t += shrink * 1000 * ZONE_SCALE
        plan["stages"].append({"at": at, "end": int(t), "x": x, "z": z, "r": r, "dps": dps})
    return plan


def zone_at(plan, t):
    """The circle `t` ms after startAt: [x, z, r, dps, stage]. stage counts the shrinks
    that have begun (0 = the opening hold). The client's zone.js is the same function."""
    x, z, r, dps, k = plan["x"], plan["z"], plan["r"], plan["dps"], 0
    for s in plan["stages"]:
        if t < s["at"]:
            break
        k += 1
        dps = s["dps"]
        f = 1.0 if t >= s["end"] else (t - s["at"]) / max(1, s["end"] - s["at"])
        x, z, r = x + (s["x"] - x) * f, z + (s["z"] - z) * f, r + (s["r"] - r) * f
        if f < 1.0:
            break
    return [round(x, 2), round(z, 2), round(r, 2), dps, k]


ARENA = Arena()


def handle_ws(handler):
    """Upgrade an http.server request to a WebSocket and serve it until it closes."""
    key = handler.headers.get("Sec-WebSocket-Key")
    if not key or "websocket" not in handler.headers.get("Upgrade", "").lower():
        handler.send_response(400)
        handler.end_headers()
        return
    handler.send_response(101, "Switching Protocols")
    handler.send_header("Upgrade", "websocket")
    handler.send_header("Connection", "Upgrade")
    handler.send_header("Sec-WebSocket-Accept", accept_key(key))
    handler.end_headers()
    handler.wfile.flush()
    handler.close_connection = True                      # the socket is ours from here on

    sock = handler.connection
    sock.settimeout(IDLE_TIMEOUT_S)
    c = Client(sock)
    try:
        while c.open:
            text = read_message(handler.rfile, lambda op, d: c.send_raw(d, op))
            if text is None:
                break
            try:
                m = json.loads(text)
            except ValueError:
                continue
            if isinstance(m, dict):
                ARENA.on_message(c, m)
    except (OSError, ConnectionError, ValueError):
        pass
    finally:
        c.open = False
        ARENA.leave(c)
        try:
            c.send_raw(b"", 0x8)
        except OSError:
            pass
