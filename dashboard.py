#!/usr/bin/env python3
"""
VAPOR STRIKE — local game server + live telemetry dashboard.

Replaces `python3 -m http.server`. Same job (serve index.html) plus:

    /              the game
    /dashboard     live dashboard  (server health, hits, client IPs, game health)
    /api/stats     JSON snapshot the dashboard polls
    /api/beacon    telemetry sink the game POSTs to (fire-and-forget)

Standard library only, no dependencies. Everything is in memory and local to this
machine — no telemetry leaves the box, and nothing is written to disk.

Run it through ./serve.sh, or directly:
    VAPOR_PORT=7777 VAPOR_BIND=127.0.0.1 python3 dashboard.py
"""

import json
import os
import threading
import time
from collections import deque, OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, unquote

import mp   # multiplayer arena: /ws (WebSocket) and /api/mp

GAME_DIR = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("VAPOR_PORT", "7777"))
BIND = os.environ.get("VAPOR_BIND", "127.0.0.1")
START = time.time()

# The dashboard is an admin surface: it lists visitor IPs, browsers and paths. When the
# game is opened to the LAN the dashboard is NOT, so teammates get the game but not the
# telemetry about each other. Set VAPOR_DASH_PUBLIC=1 to share it too.
DASH_PUBLIC = os.environ.get("VAPOR_DASH_PUBLIC", "") not in ("", "0", "false")
LOOPBACK = ("127.0.0.1", "::1", "localhost")

SESSION_TTL = 30      # s without a heartbeat before a game session is "gone"
MAX_EVENTS = 300
MAX_ERRORS = 60
SPARK_MINS = 30

MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json",
    ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
    ".ico": "image/x-icon", ".map": "application/json", ".md": "text/plain; charset=utf-8",
}

_lock = threading.Lock()
S = {
    "game_hits": 0,      # real requests for game assets
    "api_reqs": 0,       # dashboard polling — counted separately so it can't inflate hits
    "bytes": 0,
    "status": {},        # status code -> count
    "paths": {},         # path -> count
    "clients": OrderedDict(),   # ip -> {hits, first, last, ua, paths:set}
    "sessions": OrderedDict(),  # sid -> {...game telemetry...}
    "events": deque(maxlen=MAX_EVENTS),
    "errors": deque(maxlen=MAX_ERRORS),
    "minutes": {},       # epoch-minute -> hits, for the sparkline
    "sessions_total": 0,
}


def _event(kind, text, ip=""):
    S["events"].append({"t": time.time(), "kind": kind, "text": text[:300], "ip": ip})


def record_request(ip, path, code, size, ua, is_api):
    """Every served request lands here. API polling is tracked apart from game hits."""
    with _lock:
        if is_api:
            S["api_reqs"] += 1
        else:
            S["game_hits"] += 1
            m = int(time.time() // 60)
            S["minutes"][m] = S["minutes"].get(m, 0) + 1
            for k in list(S["minutes"]):
                if k < m - SPARK_MINS:
                    del S["minutes"][k]
            S["paths"][path] = S["paths"].get(path, 0) + 1

        S["bytes"] += max(size, 0)
        S["status"][str(code)] = S["status"].get(str(code), 0) + 1

        if not is_api:
            c = S["clients"].get(ip)
            if c is None:
                c = {"hits": 0, "first": time.time(), "last": 0, "ua": ua, "paths": {}}
                S["clients"][ip] = c
                _event("client", "new client %s" % ip, ip)
            c["hits"] += 1
            c["last"] = time.time()
            if ua:
                c["ua"] = ua
            c["paths"][path] = c["paths"].get(path, 0) + 1


def record_beacon(ip, ua, data):
    """Telemetry from a running game tab. Unknown//malformed fields are ignored."""
    sid = str(data.get("sid", ""))[:40]
    if not sid:
        return
    kind = str(data.get("kind", "hb"))[:20]
    with _lock:
        s = S["sessions"].get(sid)
        if s is None:
            s = {
                "sid": sid, "ip": ip, "ua": ua, "started": time.time(),
                "last": 0, "fps": 0, "fps_min": 0, "state": "?", "wave": 0,
                "score": 0, "kills": 0, "deaths": 0, "errors": 0, "beacons": 0,
                "spd": 0, "alt": 0, "alt_max": 0, "spd_max": 0,
            }
            S["sessions"][sid] = s
            S["sessions_total"] += 1
            _event("session", "game session started (%s)" % ip, ip)

        s["last"] = time.time()
        s["beacons"] += 1
        s["ip"] = ip
        for k in ("state",):
            if k in data:
                s[k] = str(data[k])[:20]
        for k in ("wave", "score", "kills", "fps", "fps_min", "deaths", "spd", "alt"):
            if k in data:
                try:
                    s[k] = int(float(data[k]))
                except (TypeError, ValueError):
                    pass
        # keep the peaks too: a heartbeat every 5s samples the flight rather than
        # tracking it, so "fastest/highest seen" is more informative than the last tick
        s["spd_max"] = max(s["spd_max"], s["spd"])
        s["alt_max"] = max(s["alt_max"], s["alt"])

        if kind == "error":
            msg = str(data.get("msg", "?"))[:300]
            s["errors"] += 1
            S["errors"].append({"t": time.time(), "sid": sid, "ip": ip, "msg": msg})
            _event("error", msg, ip)
        elif kind == "death":
            cause = str(data.get("cause", ""))[:30]
            _event("death", "went down%s — wave %s, score %s"
                   % (" (%s)" % cause if cause else "", s.get("wave"), s.get("score")), ip)
        elif kind == "wave":
            _event("wave", "reached wave %s" % s.get("wave"), ip)
        elif kind == "start":
            _event("start", "took off", ip)


def snapshot():
    now = time.time()
    with _lock:
        sessions = [dict(v) for v in S["sessions"].values()]
        clients = []
        for ip, c in S["clients"].items():
            top = sorted(c["paths"].items(), key=lambda kv: -kv[1])[:3]
            clients.append({
                "ip": ip, "hits": c["hits"], "first": c["first"], "last": c["last"],
                "ua": c["ua"], "top_paths": [{"path": p, "n": n} for p, n in top],
            })
        clients.sort(key=lambda c: -c["hits"])

        m_now = int(now // 60)
        spark = [S["minutes"].get(m_now - i, 0) for i in range(SPARK_MINS - 1, -1, -1)]

        live = [s for s in sessions if now - s["last"] <= SESSION_TTL]
        fps_vals = [s["fps"] for s in live if s["fps"] > 0]
        data = {
            "server": {
                "up": True, "pid": os.getpid(), "port": PORT, "bind": BIND,
                "lan_exposed": BIND not in ("127.0.0.1", "localhost", "::1"),
                "uptime": now - START, "now": now,
                "game_dir": GAME_DIR,
                "game_file_bytes": _game_size(),
            },
            "traffic": {
                "game_hits": S["game_hits"], "api_reqs": S["api_reqs"],
                "bytes": S["bytes"], "unique_ips": len(S["clients"]),
                "status": dict(S["status"]),
                "paths": sorted(
                    [{"path": p, "n": n} for p, n in S["paths"].items()],
                    key=lambda d: -d["n"])[:12],
                "spark": spark,
            },
            "game": {
                "live_sessions": len(live),
                "total_sessions": S["sessions_total"],
                "errors": len(S["errors"]),
                "fps_avg": round(sum(fps_vals) / len(fps_vals), 1) if fps_vals else 0,
                "fps_worst": min(fps_vals) if fps_vals else 0,
                "sessions": sorted(sessions, key=lambda s: -s["last"])[:25],
            },
            "clients": clients,
            "errors": list(S["errors"])[-20:][::-1],
            "events": list(S["events"])[-40:][::-1],
        }
    return data


def _game_size():
    try:
        return os.path.getsize(os.path.join(GAME_DIR, "index.html"))
    except OSError:
        return 0


def safe_path(url_path):
    """Resolve a URL path inside GAME_DIR, refusing traversal."""
    rel = unquote(urlparse(url_path).path).lstrip("/")
    if rel in ("", "/"):
        rel = "index.html"
    full = os.path.abspath(os.path.join(GAME_DIR, rel))
    if full != GAME_DIR and not full.startswith(GAME_DIR + os.sep):
        return None
    return full


class Handler(BaseHTTPRequestHandler):
    server_version = "VaporStrike/1.0"
    protocol_version = "HTTP/1.1"

    # the default handler spams stderr per request; we keep our own stats instead
    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body, ctype="text/plain; charset=utf-8", api=False,
              extra=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        # the dashboard polls constantly and the game is edited live — never cache
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass
        record_request(self.client_address[0], urlparse(self.path).path, code,
                       len(body), self.headers.get("User-Agent", ""), api)

    def _local(self):
        """True when the request came from THIS machine, however it addressed us.

        Checking for 127.0.0.1 alone is not enough: opening the LAN URL on the host
        itself arrives with the host's own LAN address as the source, which would lock
        the operator out of their own dashboard. If both ends of the socket carry the
        same address, it is this machine talking to itself — a teammate always has a
        different source address.
        """
        if DASH_PUBLIC:
            return True
        peer = self.client_address[0]
        if peer in LOOPBACK:
            return True
        try:
            return peer == self.connection.getsockname()[0]
        except OSError:
            return False

    def do_GET(self):
        p = urlparse(self.path).path
        if p == "/ws":                   # multiplayer: the socket stays open for the match
            return mp.handle_ws(self)
        if p == "/api/mp":               # is multiplayer available, and who is in the arena?
            body = mp.ARENA.summary()
            if "probe" in self.path:
                body["reports"] = mp.ARENA.reports
            return self._send(200, json.dumps(body), "application/json", api=True)
        if p == "/dashboard" or p == "/dashboard/":
            if not self._local():
                return self._send(403,
                    "The dashboard is restricted to the machine running the server,\n"
                    "because it lists every visitor's IP address and browser.\n\n"
                    "On the host machine, use:  http://localhost:%d/dashboard\n"
                    "To share it with everyone: VAPOR_DASH_PUBLIC=1 ./serve.sh restart --lan\n"
                    % PORT, api=True)
            return self._send(200, DASHBOARD_HTML, "text/html; charset=utf-8", api=True)
        if p == "/api/stats":
            if not self._local():
                return self._send(403, "restricted to the host machine", api=True)
            return self._send(200, json.dumps(snapshot()), "application/json", api=True)
        if p == "/api/beacon":          # GET form, handy for manual testing
            return self._send(204, b"", api=True)
        if p == "/favicon.ico":
            # browsers fetch this on their own; a 404 here would show up as a phantom
            # failure and an extra "hit" that no human caused
            return self._send(204, b"", api=True)

        full = safe_path(self.path)
        if full is None:
            return self._send(403, "forbidden")
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.isfile(full):
            return self._send(404, "not found")
        try:
            with open(full, "rb") as f:
                body = f.read()
        except OSError:
            return self._send(500, "read error")
        ext = os.path.splitext(full)[1].lower()
        self._send(200, body, MIME.get(ext, "application/octet-stream"))

    def do_POST(self):
        p = urlparse(self.path).path
        if p != "/api/beacon":
            return self._send(404, "not found")
        try:
            n = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            n = 0
        raw = self.rfile.read(min(n, 16384)) if n > 0 else b"{}"
        try:
            data = json.loads(raw.decode("utf-8") or "{}")
            if isinstance(data, dict):
                record_beacon(self.client_address[0],
                              self.headers.get("User-Agent", ""), data)
        except (ValueError, UnicodeDecodeError):
            pass                        # a malformed beacon must never disturb the game
        self._send(204, b"", api=True)


DASHBOARD_HTML = r"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>VAPOR STRIKE — telemetry</title>
<style>
  :root{--bg:#070d0a;--pane:#0c1712;--line:#1d3329;--ink:#b8f5d0;--dim:#5d8a74;
        --hot:#ffcf7a;--bad:#ff7a5e;--ok:#54e39a}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);
       font:13px/1.5 "SF Mono",Menlo,Consolas,monospace}
  header{display:flex;align-items:center;gap:14px;padding:14px 20px;
         border-bottom:1px solid var(--line);background:var(--pane);position:sticky;top:0;z-index:2}
  h1{margin:0;font-size:15px;letter-spacing:.34em;font-weight:600}
  .dot{width:9px;height:9px;border-radius:50%;background:var(--bad);box-shadow:0 0 9px currentColor}
  .dot.up{background:var(--ok);color:var(--ok)}
  .sub{color:var(--dim);font-size:11px;letter-spacing:.12em}
  .spacer{flex:1}
  main{padding:18px 20px 40px;max-width:1280px}
  .grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(184px,1fr));margin-bottom:18px}
  .card{background:var(--pane);border:1px solid var(--line);padding:12px 14px}
  .card .k{color:var(--dim);font-size:10px;letter-spacing:.2em;text-transform:uppercase}
  .card .v{font-size:26px;margin-top:4px;font-variant-numeric:tabular-nums}
  .card .n{color:var(--dim);font-size:11px;margin-top:2px}
  .v.warn{color:var(--hot)} .v.bad{color:var(--bad)} .v.ok{color:var(--ok)}
  section{margin-bottom:22px}
  h2{font-size:11px;letter-spacing:.24em;color:var(--dim);text-transform:uppercase;
     margin:0 0 8px;font-weight:600}
  table{width:100%;border-collapse:collapse;background:var(--pane);border:1px solid var(--line)}
  th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);
        font-size:12px;white-space:nowrap}
  th{color:var(--dim);font-size:10px;letter-spacing:.16em;text-transform:uppercase}
  tr:last-child td{border-bottom:0}
  td.num{text-align:right;font-variant-numeric:tabular-nums}
  .trunc{max-width:340px;overflow:hidden;text-overflow:ellipsis}
  .tag{border:1px solid var(--line);padding:1px 6px;font-size:10px;letter-spacing:.1em;color:var(--dim)}
  .tag.live{color:var(--ok);border-color:#2a5c44}
  .tag.dead{color:var(--dim)}
  .empty{color:var(--dim);padding:12px;background:var(--pane);border:1px solid var(--line);font-size:12px}
  .log{background:var(--pane);border:1px solid var(--line);max-height:260px;overflow:auto}
  .log div{padding:4px 10px;border-bottom:1px solid rgba(29,51,41,.5);font-size:12px}
  .log .kind{color:var(--dim);display:inline-block;min-width:66px}
  .log .kind.error{color:var(--bad)} .log .kind.death{color:var(--hot)}
  .log .kind.session,.log .kind.start{color:var(--ok)}
  svg{display:block;width:100%;height:44px}
  .warnbar{background:#2a1206;border:1px solid #5c2a12;color:var(--hot);
           padding:8px 12px;margin-bottom:16px;font-size:12px}
</style></head><body>
<header>
  <span class="dot" id="dot"></span>
  <h1>VAPOR STRIKE</h1>
  <span class="sub" id="hdr">connecting…</span>
  <span class="spacer"></span>
  <span class="sub" id="tick"></span>
</header>
<main>
  <div id="lanwarn"></div>
  <div class="grid" id="cards"></div>

  <section>
    <h2>Game hits — last 30 min</h2>
    <div class="card" style="padding:10px 12px"><svg id="spark" viewBox="0 0 300 44"
      preserveAspectRatio="none"></svg></div>
  </section>

  <section><h2>Clients</h2><div id="clients"></div></section>
  <section><h2>Game sessions</h2><div id="sessions"></div></section>
  <section><h2>Requests by path</h2><div id="paths"></div></section>
  <section><h2>Runtime errors reported by the game</h2><div id="errors"></div></section>
  <section><h2>Activity</h2><div class="log" id="events"></div></section>
</main>
<script>
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g,
  c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

function dur(s){ s=Math.max(0,Math.floor(s));
  const d=Math.floor(s/86400), h=Math.floor(s%86400/3600),
        m=Math.floor(s%3600/60), x=s%60;
  if(d) return d+'d '+h+'h'; if(h) return h+'h '+m+'m';
  if(m) return m+'m '+x+'s'; return x+'s'; }
function ago(t,now){ return t ? dur(now-t)+' ago' : '—'; }
function bytes(n){ const u=['B','KB','MB','GB']; let i=0;
  while(n>=1024&&i<u.length-1){n/=1024;i++;}
  return (i?n.toFixed(1):n)+' '+u[i]; }
function browser(ua){ ua=ua||'';
  const m=[[/Edg\//,'Edge'],[/OPR\//,'Opera'],[/Chrome\//,'Chrome'],
           [/Safari\//,'Safari'],[/Firefox\//,'Firefox'],[/HeadlessChrome/,'Headless'],
           [/curl/i,'curl'],[/python/i,'python']];
  for(const [re,name] of m) if(re.test(ua)) return name;
  return ua ? ua.slice(0,18) : '—'; }

function table(cols, rows, emptyMsg){
  if(!rows.length) return '<div class="empty">'+emptyMsg+'</div>';
  return '<table><thead><tr>' +
    cols.map(c=>'<th'+(c.num?' style="text-align:right"':'')+'>'+esc(c.h)+'</th>').join('') +
    '</tr></thead><tbody>' + rows.map(r=>'<tr>' +
      cols.map(c=>'<td class="'+(c.num?'num ':'')+(c.trunc?'trunc':'')+'">'+r[c.k]+'</td>').join('') +
    '</tr>').join('') + '</tbody></table>';
}

function spark(vals){
  const w=300,h=44,max=Math.max(1,...vals),n=vals.length,bw=w/n;
  let s='';
  vals.forEach((v,i)=>{ const bh=v?Math.max(2,v/max*(h-6)):0;
    s+='<rect x="'+(i*bw+0.6).toFixed(1)+'" y="'+(h-bh).toFixed(1)+'" width="'+(bw-1.2).toFixed(1)+
       '" height="'+bh.toFixed(1)+'" fill="'+(v?'#54e39a':'#1d3329')+'" opacity="'+(v?0.85:1)+'"/>'; });
  s+='<text x="2" y="10" fill="#5d8a74" font-size="9">peak '+max+'/min</text>';
  $('spark').innerHTML=s;
}

let failures = 0;
async function poll(){
  let d;
  try { const r = await fetch('/api/stats',{cache:'no-store'});
        if(!r.ok) throw new Error(r.status); d = await r.json(); failures = 0; }
  catch(e){ failures++;
    $('dot').className='dot'; $('hdr').textContent='server unreachable ('+failures+')';
    return; }

  const now = d.server.now;
  $('dot').className='dot up';
  $('hdr').textContent = 'pid '+d.server.pid+' · '+d.server.bind+':'+d.server.port+
    ' · up '+dur(d.server.uptime);
  $('tick').textContent = 'refreshed '+new Date().toLocaleTimeString();

  $('lanwarn').innerHTML = d.server.lan_exposed
    ? '<div class="warnbar">This server is bound to <b>'+esc(d.server.bind)+
      '</b> — reachable by other devices on your network.</div>' : '';

  const g = d.game, t = d.traffic;
  const fpsCls = g.fps_avg === 0 ? '' : g.fps_avg >= 55 ? 'ok' : g.fps_avg >= 30 ? 'warn' : 'bad';
  // airborne = heartbeat is fresh AND the jet is actually flying, so a parked menu tab
  // does not drag the live speed readout to zero
  const air = g.sessions.filter(s => (now - s.last <= 30) &&
                                     (s.state === 'playing' || s.state === 'launch'));
  const avg = (arr, k) => arr.length
    ? Math.round(arr.reduce((a,s)=>a+(s[k]||0),0)/arr.length) : 0;
  const spdNow = avg(air,'spd'), altNow = avg(air,'alt');
  const spdPk = Math.max(0, ...g.sessions.map(s=>s.spd_max||0));
  const altPk = Math.max(0, ...g.sessions.map(s=>s.alt_max||0));
  $('cards').innerHTML = [
    ['Server', 'ONLINE', 'up '+dur(d.server.uptime), 'ok'],
    ['Game hits', t.game_hits, t.unique_ips+' unique IP'+(t.unique_ips===1?'':'s'), ''],
    ['Live sessions', g.live_sessions, g.total_sessions+' total this run', g.live_sessions?'ok':''],
    ['Speed', spdNow ? spdNow+' km/h' : '—', spdPk ? 'peak '+spdPk+' km/h' : 'nobody airborne', ''],
    ['Altitude', altNow ? altNow+' ft' : '—', altPk ? 'peak '+altPk+' ft' : 'nobody airborne', ''],
    ['Avg FPS', g.fps_avg || '—', g.fps_worst ? 'worst '+g.fps_worst : 'no live tab', fpsCls],
    ['Game errors', g.errors, g.errors ? 'see below' : 'none reported', g.errors?'bad':'ok'],
    ['Served', bytes(t.bytes), 'game '+bytes(d.server.game_file_bytes), ''],
  ].map(([k,v,n,c])=>'<div class="card"><div class="k">'+k+'</div><div class="v '+c+'">'+
      esc(v)+'</div><div class="n">'+esc(n)+'</div></div>').join('');

  spark(t.spark || []);

  renderClients(d, now);

  $('sessions').innerHTML = table(
    [{h:'Session',k:'sid'},{h:'IP',k:'ip'},{h:'',k:'live'},{h:'State',k:'state'},
     {h:'Spd km/h',k:'spd',num:1},{h:'Alt ft',k:'alt',num:1},
     {h:'Wave',k:'wave',num:1},{h:'Score',k:'score',num:1},{h:'Kills',k:'kills',num:1},
     {h:'FPS',k:'fps',num:1},{h:'Errors',k:'errors',num:1},{h:'Last beacon',k:'last'}],
    g.sessions.map(s=>{
      const flying = (now - s.last <= 30) && (s.state === 'playing' || s.state === 'launch');
      return {
        sid: esc(s.sid.slice(0,8)), ip: esc(s.ip),
        live: (now - s.last <= 30) ? '<span class="tag live">LIVE</span>'
                                   : '<span class="tag dead">ended</span>',
        state: esc(s.state),
        // live value while airborne; peak once the run is over, which is the number
        // that still means something after the fact
        spd: flying ? (s.spd || '—') : (s.spd_max ? '<span class="sub">↑</span>'+s.spd_max : '—'),
        alt: flying ? (s.alt || '—') : (s.alt_max ? '<span class="sub">↑</span>'+s.alt_max : '—'),
        wave: s.wave, score: s.score, kills: s.kills,
        fps: s.fps || '—', errors: s.errors, last: ago(s.last, now),
      };
    }),
    'No game tab has reported in yet. Open the game and the telemetry appears here.');

  $('paths').innerHTML = table(
    [{h:'Path',k:'path',trunc:1},{h:'Requests',k:'n',num:1}],
    t.paths.map(p=>({path:esc(p.path), n:p.n})), 'No requests yet.');

  $('errors').innerHTML = table(
    [{h:'When',k:'t'},{h:'IP',k:'ip'},{h:'Message',k:'msg',trunc:1}],
    d.errors.map(e=>({t:ago(e.t,now), ip:esc(e.ip), msg:esc(e.msg)})),
    'No runtime errors reported. ✓');

  $('events').innerHTML = d.events.length ? d.events.map(e=>
    '<div><span class="kind '+esc(e.kind)+'">'+esc(e.kind)+'</span> '+
    esc(e.text)+' <span class="sub">'+ago(e.t,now)+'</span></div>').join('')
    : '<div class="sub" style="padding:10px">Nothing yet.</div>';
}

function renderClients(d, now){
  $('clients').innerHTML = table(
    [{h:'IP',k:'ip'},{h:'Hits',k:'hits',num:1},{h:'Browser',k:'ua'},
     {h:'Top paths',k:'paths',trunc:1},{h:'First seen',k:'first'},{h:'Last seen',k:'last'}],
    (d.clients||[]).map(c=>({
      ip: esc(c.ip) + (c.ip==='127.0.0.1' ? ' <span class="tag">this Mac</span>' : ''),
      hits: c.hits, ua: esc(browser(c.ua)),
      paths: esc((c.top_paths||[]).map(p=>p.path+' ('+p.n+')').join(', ')),
      first: ago(c.first, now), last: ago(c.last, now),
    })), 'No clients yet.');
}

poll(); setInterval(poll, 2000);
</script></body></html>
"""


def main():
    srv = ThreadingHTTPServer((BIND, PORT), Handler)
    srv.daemon_threads = True
    where = "localhost only" if BIND in ("127.0.0.1", "localhost", "::1") else "LAN"
    print("VAPOR STRIKE server (%s)" % where, flush=True)
    print("  game:      http://localhost:%d/" % PORT, flush=True)
    print("  dashboard: http://localhost:%d/dashboard" % PORT, flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
