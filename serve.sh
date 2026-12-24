#!/usr/bin/env bash
#
# VAPOR STRIKE — local game server.
#
#   ./serve.sh start          serve on http://localhost:7777  (this Mac only)
#   ./serve.sh start --lan    also expose to your Wi-Fi/LAN   (other devices can play)
#   ./serve.sh stop
#   ./serve.sh status
#   ./serve.sh restart [--lan]
#   ./serve.sh open           start if needed, then open the game in your browser
#   ./serve.sh dev            same, but open dev.html — the live src/ modules, no build step
#
# Multiplayer: start with --lan, then everyone opens the LAN address and clicks MULTIPLAYER.
# This server is for the office network only. The public version is cloud/ (npm run deploy).
#
# Why host it at all, when index.html works from a double-click? A file:// page has a
# "null" origin, which makes browsers apply their strictest rules — audio autoplay,
# and anything origin-scoped, behave oddly. Served over http:// it is a normal page.
#
# Runtime state lives in /tmp, not here, so the project directory stays clean.

set -uo pipefail

PORT="${VAPOR_PORT:-7777}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIDFILE="/tmp/vapor-strike-server.pid"
LOGFILE="/tmp/vapor-strike-server.log"

running_pid() {                       # echo the live server pid, or nothing
  local p
  if [ -f "$PIDFILE" ]; then
    p=$(cat "$PIDFILE" 2>/dev/null)
    [ -n "${p:-}" ] && kill -0 "$p" 2>/dev/null && { echo "$p"; return 0; }
    rm -f "$PIDFILE"
  fi
  # The pidfile is only a cache. macOS's periodic /tmp cleanup deletes it out from
  # under a server that has been up for a few days, which made `status` report "not
  # running", `stop` do nothing, and `start` mistake our own server for a stranger on
  # the port. So fall back to the real source of truth — whoever is LISTENING on the
  # port — and adopt it if it is this project's server.
  p=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1)
  [ -n "${p:-}" ] || return 1
  case "$(ps -o command= -p "$p" 2>/dev/null)" in
    *"$DIR/dashboard.py"*|*http.server*"$DIR"*) echo "$p" > "$PIDFILE"; echo "$p"; return 0 ;;
  esac
  return 1
}

lan_ip() {                            # first real IPv4 on en0/en1, else empty
  for i in en0 en1; do
    local ip; ip=$(ipconfig getifaddr "$i" 2>/dev/null)
    [ -n "${ip:-}" ] && { echo "$ip"; return; }
  done
}

cmd_start() {
  local bind="127.0.0.1" scope="this Mac only"
  [ "${1:-}" = "--lan" ] && { bind="0.0.0.0"; scope="LAN — reachable by other devices"; }

  if pid=$(running_pid); then
    echo "already running (pid $pid) → http://localhost:$PORT/"
    return 0
  fi
  # A different process LISTENING on the port would make us die silently at bind time.
  # Must filter to -sTCP:LISTEN: a plain `lsof -ti:PORT` also matches browsers' leftover
  # client sockets in CLOSE_WAIT, which made this refuse to start for no reason.
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
    echo "port $PORT is already taken by another listener:"
    lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | sed -n '1,3p'
    echo "pick another:  VAPOR_PORT=8080 $0 start"
    return 1
  fi

  # dashboard.py = static serving + telemetry + /dashboard. Fall back to the plain
  # stdlib server if it is missing, so the game is always servable.
  if [ -f "$DIR/dashboard.py" ]; then
    VAPOR_PORT="$PORT" VAPOR_BIND="$bind" nohup python3 "$DIR/dashboard.py" \
      >"$LOGFILE" 2>&1 &
  else
    echo "note: dashboard.py missing — serving without telemetry"
    nohup python3 -m http.server "$PORT" --bind "$bind" --directory "$DIR" \
      >"$LOGFILE" 2>&1 &
  fi
  echo $! > "$PIDFILE"
  sleep 1

  if ! pid=$(running_pid); then
    echo "failed to start — last lines of $LOGFILE:"; tail -5 "$LOGFILE"; return 1
  fi
  # Probe /api/stats rather than index.html: that endpoint is counted as dashboard
  # traffic, so our own health check cannot inflate the "game hits" figure it reports.
  # Falls back to index.html when running without dashboard.py.
  if ! curl -fsS -o /dev/null "http://localhost:$PORT/api/stats" \
     && ! curl -fsS -o /dev/null "http://localhost:$PORT/index.html"; then
    echo "started (pid $pid) but not answering yet; check $LOGFILE"; return 1
  fi

  echo "VAPOR STRIKE is up — $scope"
  echo "  game:      http://localhost:$PORT/"
  [ -f "$DIR/dashboard.py" ] && echo "  dashboard: http://localhost:$PORT/dashboard"
  if [ "$bind" = "0.0.0.0" ]; then
    local ip; ip=$(lan_ip)
    [ -n "${ip:-}" ] && echo "  http://$ip:$PORT/   (from other devices)"
    echo "  note: needs mouse + keyboard, so this suits other computers, not phones"
  fi
  echo "stop with: $0 stop"
}

cmd_stop() {
  if pid=$(running_pid); then
    kill "$pid" 2>/dev/null
    for _ in 1 2 3 4 5; do kill -0 "$pid" 2>/dev/null || break; sleep 0.3; done
    kill -9 "$pid" 2>/dev/null
    rm -f "$PIDFILE"
    echo "stopped (pid $pid)"
  else
    echo "not running"
  fi
}

cmd_status() {
  if pid=$(running_pid); then
    # -a is required: lsof ORs -p with -i by default, which would report some other
    # process's socket instead of ours.
    local bind; bind=$(lsof -nP -a -p "$pid" -iTCP -sTCP:LISTEN 2>/dev/null | awk 'NR==2{print $9}')
    echo "running — pid $pid, listening on ${bind:-?}"
    echo "  http://localhost:$PORT/"
    curl -fsS -o /dev/null -w "  responds: HTTP %{http_code}\n" "http://localhost:$PORT/index.html" \
      || echo "  responds: NO"
  else
    echo "not running"
  fi
}

case "${1:-status}" in
  start)   shift; cmd_start "${1:-}" ;;
  stop)    cmd_stop ;;
  restart) shift; cmd_stop; cmd_start "${1:-}" ;;
  status)  cmd_status ;;
  open)    running_pid >/dev/null || cmd_start; open "http://localhost:$PORT/" ;;
  dev)     running_pid >/dev/null || cmd_start; open "http://localhost:$PORT/dev.html" ;;
  *)       sed -n '3,20p' "${BASH_SOURCE[0]}"; exit 1 ;;
esac
