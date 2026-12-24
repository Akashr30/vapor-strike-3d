#!/usr/bin/env python3
"""
VAPOR STRIKE multiplayer bot — a stand-in pilot for testing (and practice).

    python3 tools/mp_bot.py                     # one bot on localhost:7777
    python3 tools/mp_bot.py --name ICEMAN --host 10.0.0.5 --port 7777
    python3 tools/mp_bot.py --count 2 --seconds 60 --quiet
    python3 tools/mp_bot.py --room BCDFG --host vapor-strike.pages.dev --secure

Each bot joins the arena lobby, readies up, and once the match starts flies a circle
around the CURRENT zone centre at 60% of the zone's radius, so it follows the zone in
as it shrinks, sending its state 20 times a second like a real client. Shoot it and it
takes damage; outside the zone it burns like a real pilot (the zone plan from 'start',
see mp.py); at zero hull it reports its own death. A bots-only match therefore ends
when the zone closes. It never fires back unless --attack is given (then it reports gun
hits and missile launches at the first pilot it sees, without aiming — a test of the
receiving side; the public server refuses such claims). --rejoin readies up again after
every match. --room joins a room on the public server (cloud/). Standard library only.
"""

import argparse
import base64
import json
import math
import os
import socket
import ssl
import struct
import sys
import threading
import time

ZONE_TICK = 0.5          # burn pulses, as the game applies them (src/mp/zone.js)
HIT_MEMORY = 15.0        # a zone death this soon after a hit is the hitter's kill
ORBIT_K = 0.6            # fly the zone at this fraction of its radius…
ORBIT_MIN = 40.0         # …but no tighter than this: the final close catches the bot


def zone_at(plan, t):
    """The zone circle t ms after startAt: (x, z, r, dps, stage) — mp.py's zone_at."""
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
    return x, z, r, dps, k


class WS:
    """Minimal WebSocket client: masked text frames out, unmasked frames in."""

    def __init__(self, host, port, path="/ws", secure=False):
        self.s = socket.create_connection((host, port), timeout=10)
        if secure:
            ctx = ssl.create_default_context()
            if os.path.exists("/etc/ssl/cert.pem"):      # python.org builds on a Mac come without a CA list
                ctx.load_verify_locations("/etc/ssl/cert.pem")
            self.s = ctx.wrap_socket(self.s, server_hostname=host)
        key = base64.b64encode(os.urandom(16)).decode()
        at = host if port in (80, 443) else f"{host}:{port}"
        self.s.sendall((f"GET {path} HTTP/1.1\r\nHost: {at}\r\nUpgrade: websocket\r\n"
                        f"User-Agent: Mozilla/5.0 (VAPOR STRIKE test bot)\r\n"
                        f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                        f"Sec-WebSocket-Version: 13\r\n\r\n").encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.s.recv(1024)
            if not chunk:
                raise ConnectionError("handshake failed")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise ConnectionError(head.split(b"\r\n", 1)[0].decode())
        self.buf = head.split(b"\r\n\r\n", 1)[1]
        self.lock = threading.Lock()
        self.s.settimeout(None)

    def send(self, obj):
        data = json.dumps(obj, separators=(",", ":")).encode()
        mask, n = os.urandom(4), len(data)
        head = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else
                                bytes([0x80 | 126]) + struct.pack("!H", n) if n < 65536 else
                                bytes([0x80 | 127]) + struct.pack("!Q", n))
        body = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
        with self.lock:
            self.s.sendall(head + mask + body)

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.s.recv(65536)
            if not chunk:
                raise ConnectionError("closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def recv(self):
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack("!H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", self._read(8))[0]
            data = self._read(n)
            op = b0 & 0x0F
            if op == 0x8:
                raise ConnectionError("server closed")
            if op == 0x1:
                return json.loads(data.decode())


class Bot:
    def __init__(self, host, port, name, quiet=False, rejoin=False, room="", secure=False):
        self.rejoin, self.need_ready = rejoin, False
        self.name, self.quiet = name, quiet
        self.ws = WS(host, port, f"/ws?room={room}" if room else "/ws", secure)
        self.id, self.hp, self.alive = 0, 100.0, False
        self.spawn, self.playing, self.t0, self.log = None, False, 0, []
        self.events = {"hits": 0, "missiles": 0, "seen": set()}
        self.done = False
        self.attack, self.foe, self.next_shot, self.next_msl = False, 0, 0.0, 0.0
        self.target_name = ""
        self.zone, self.offset, self.ang, self.last_t = None, 0.0, 0.0, 0.0
        self.burn_at, self.stage, self.cause = 0.0, -1, ""
        self.last_hitter, self.last_hit_t = 0, -1e9
        threading.Thread(target=self.reader, daemon=True).start()
        self.ws.send({"t": "hello", "name": name})

    def say(self, *a):
        line = f"[{self.name}] " + " ".join(str(x) for x in a)
        self.log.append(line)
        if not self.quiet:
            print(line, flush=True)

    def reader(self):
        try:
            while True:
                m = self.ws.recv()
                t = m.get("t")
                if t == "welcome":
                    self.id = m["id"]
                    self.say("joined as id", self.id)
                    self.ws.send({"t": "ready", "on": True})
                elif t == "start":
                    self.spawn = m["spawns"].get(str(self.id))
                    self.hp, self.alive = 100.0, True
                    self.start_at = m["startAt"] / 1000.0
                    self.zone = m.get("zone")             # None from an older server: the old circle
                    x0, _, z0, _ = self.spawn
                    zx, zz = (self.zone["x"], self.zone["z"]) if self.zone else (0.0, 0.0)
                    self.ang, self.last_t = math.atan2(z0 - zz, x0 - zx), 0.0
                    self.burn_at, self.stage, self.cause = 0.0, -1, ""
                    self.last_hitter, self.last_hit_t = 0, -1e9
                    self.say("match starting, spawn", self.spawn)
                elif t == "lobby" and self.target_name and not self.foe:
                    self.foe = next((p["id"] for p in m.get("players", [])
                                     if p["name"] == self.target_name.upper()), 0)
                    if m.get("phase") == "playing" and self.spawn:
                        self.playing = True
                elif t == "lobby" and m.get("phase") == "playing" and self.spawn:
                    self.playing = True
                elif t == "lobby" and m.get("phase") == "lobby" and self.need_ready:
                    self.need_ready = False             # once per lobby, or it echoes forever
                    self.ws.send({"t": "ready", "on": True})
                elif t == "st":
                    self.events["seen"].add(m["id"])
                    self.foe = self.foe or m["id"]
                elif t == "pong" and isinstance(m.get("c"), (int, float)) and m["c"] > 0:
                    now = time.time() * 1000
                    self.offset = (m["s"] + (now - m["c"]) / 2 - now) / 1000.0   # server − local, s
                elif t == "hit":
                    self.events["hits"] += 1
                    self.last_hitter, self.last_hit_t = m.get("from", 0), time.time()
                    self.hp -= float(m.get("dmg", 0))
                    if self.hp <= 0 and self.alive:
                        self.alive = False
                        self.ws.send({"t": "dead", "by": m.get("from", 0)})
                        self.say("shot down by", m.get("from"))
                elif t == "msl":
                    self.events["missiles"] += 1
                elif t == "end":
                    self.say("match over — winner:", m.get("name") or "nobody")
                    self.playing, self.spawn = False, None
                    self.done = not self.rejoin
                    self.need_ready = self.rejoin
                elif t == "error":
                    self.say("server says:", m.get("msg"))
                    self.done = True
        except (ConnectionError, OSError) as e:
            self.say("disconnected:", e)
            self.done = True

    def server_now(self, now):
        return now + self.offset

    def zone_now(self, now):
        return zone_at(self.zone, (self.server_now(now) - self.start_at) * 1000)

    def state(self, now):
        """A circle around the zone's centre at ORBIT_K of its radius, at the spawn
        altitude — or, with no zone (an older server), the old wide arena circle."""
        if self.zone:
            return self.zone_state(now)
        x0, y, z0, _ = self.spawn
        r0 = math.hypot(x0, z0) or 1.0
        r = r0 * 0.72                                   # spiral in a little so bots meet
        a0 = math.atan2(z0, x0)
        w = 90.0 / r                                    # 90 u/s, the jet's cruise speed
        a = a0 + w * max(0.0, now - self.start_at)
        x, z = math.cos(a) * r, math.sin(a) * r
        vx, vz = -math.sin(a), math.cos(a)              # tangent (counter-clockwise)
        yaw = math.atan2(-vx, -vz)                      # local −Z points along the tangent
        return {"t": "st", "p": [round(x, 2), y, round(z, 2)],
                "q": [0, round(math.sin(yaw / 2), 5), 0, round(math.cos(yaw / 2), 5)],
                "b": 0.42, "s": 90, "hp": round(max(0, self.hp), 1), "fire": False}

    def zone_state(self, now):
        zx, zz, zr, _, _ = self.zone_now(now)
        y = self.spawn[1]
        r = max(zr * ORBIT_K, ORBIT_MIN)
        t = max(0.0, self.server_now(now) - self.start_at)      # hold still in the countdown
        self.ang += (90.0 / r) * max(0.0, t - self.last_t)       # 90 u/s, the jet's cruise speed
        self.last_t = t
        a = self.ang
        x, z = zx + math.cos(a) * r, zz + math.sin(a) * r
        vx, vz = -math.sin(a), math.cos(a)
        yaw = math.atan2(-vx, -vz)
        return {"t": "st", "p": [round(x, 2), y, round(z, 2)],
                "q": [0, round(math.sin(yaw / 2), 5), 0, round(math.cos(yaw / 2), 5)],
                "b": 0.42, "s": 90, "hp": round(max(0, self.hp), 1), "fire": False}

    def zone_step(self, now, pos):
        """Burn our own hull outside the zone, every ZONE_TICK, as a real client does."""
        if not (self.zone and self.playing and self.alive):
            return
        zx, zz, zr, dps, k = self.zone_now(now)
        if k != self.stage:
            self.stage = k
            self.say(f"zone stage {k}: r={zr:.0f} at ({zx:.0f},{zz:.0f}) burn {dps}/s")
        d = math.hypot(pos[0] - zx, pos[2] - zz)
        if d > zr or zr <= 0:
            if not self.burn_at:
                self.burn_at = now + ZONE_TICK
                self.say(f"outside the zone (d={d:.0f} r={zr:.0f})")
            elif now >= self.burn_at:
                self.burn_at += ZONE_TICK
                self.hp -= dps * ZONE_TICK
                if self.hp <= 0 and self.alive:
                    self.alive, self.cause = False, "zone"
                    by = self.last_hitter if now - self.last_hit_t < HIT_MEMORY else 0
                    self.ws.send({"t": "dead", "by": by, "cause": "zone"})
                    self.say("caught by the zone")
        else:
            self.burn_at = 0.0

    def attack_step(self, now):
        """--attack: pretend to shoot the first pilot seen — a gun hit every 0.4 s and a
        missile every 6 s — to exercise the receiving side without a second browser."""
        if now >= self.next_shot:
            self.next_shot = now + 0.4
            self.ws.send({"t": "hit", "target": self.foe, "dmg": 3.5, "kind": "guns"})
        if now >= self.next_msl:
            self.next_msl = now + 6.0
            self.ws.send({"t": "msl", "target": self.foe})

    def run(self, seconds):
        end = time.time() + seconds if seconds else float("inf")
        ping_at = 0.0
        while time.time() < end and not (self.done and seconds):
            now = time.time()
            try:
                if self.spawn and self.alive:
                    st = self.state(now)
                    self.ws.send(st)
                    self.zone_step(now, st["p"])
                if now >= ping_at:                  # keep-alive: the server drops a socket
                    ping_at = now + 2.0             # that has been silent for 15 s
                    self.ws.send({"t": "ping", "c": now * 1000})   # …and the clock sync
                if self.attack and self.playing and self.alive and self.foe:
                    self.attack_step(now)
            except OSError:
                break
            time.sleep(0.05)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="localhost")
    ap.add_argument("--port", type=int, default=0, help="default 7777, or 443 with --secure")
    ap.add_argument("--room", default="", help="room code on the public server")
    ap.add_argument("--secure", action="store_true", help="connect over TLS (wss)")
    ap.add_argument("--name", default="BOT")
    ap.add_argument("--count", type=int, default=1)
    ap.add_argument("--seconds", type=float, default=0, help="exit after N seconds (0 = run forever)")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--attack", action="store_true", help="send gun hits and missiles at the first pilot seen")
    ap.add_argument("--rejoin", action="store_true", help="ready up again after each match instead of exiting")
    ap.add_argument("--target", default="", help="with --attack: the callsign to attack (default: first seen)")
    a = ap.parse_args()
    a.port = a.port or (443 if a.secure else 7777)
    bots = [Bot(a.host, a.port, a.name if a.count == 1 else f"{a.name}-{i + 1}", a.quiet, a.rejoin,
                a.room.upper(), a.secure) for i in range(a.count)]
    for b in bots:
        b.attack, b.target_name = a.attack, a.target
    threads = [threading.Thread(target=b.run, args=(a.seconds,)) for b in bots]
    for t in threads:
        t.start()
    try:
        for t in threads:
            t.join()
    except KeyboardInterrupt:
        pass
    if a.quiet:
        for b in bots:
            print(json.dumps({"name": b.name, "id": b.id, "alive": b.alive, "hp": b.hp, "cause": b.cause,
                              "saw": sorted(b.events["seen"]), "hits": b.events["hits"],
                              "missiles": b.events["missiles"]}))


if __name__ == "__main__":
    sys.exit(main())
