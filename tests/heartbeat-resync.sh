#!/usr/bin/env bash
# E2E regression for the heartbeat watchdog (createSync.ts).
#
# Covers the SILENT case the browser events can't: a link that dies without
# firing online/focus/visibility (a network blip while the tab stays
# foregrounded). The fix polls each peer conn's ICE state and forces a reconnect
# when it's failed/closed. Here we fake iceConnectionState='failed' on the live
# conns (and break their send so edits can't cross), then assert the session
# self-heals from the heartbeat ALONE — no 'online' event, no refresh.
#
# Self-contained (builds + runs its own AUTO_FALLBACK-off server). Needs agent-browser.
set -uo pipefail
cd "$(dirname "$0")/.."

PORT=8799
BASE="http://localhost:$PORT"
DOC="hb-$RANDOM$RANDOM"
URL="$BASE/?doc=$DOC&sync=p2p-selfhost"
SRV_PID=""
cleanup() { agent-browser close --all >/dev/null 2>&1; [[ -n "$SRV_PID" ]] && kill "$SRV_PID" 2>/dev/null; pkill -f "wrangler dev --port $PORT" 2>/dev/null; }
trap cleanup EXIT
fail() { echo "FAIL: $1"; exit 1; }
ev() { agent-browser --session "$1" eval "$2" 2>/dev/null; }
has() { ev "$1" "document.querySelector('.ProseMirror').innerText.includes('$2')"; }
peers() { ev "$1" "window.__fugueSync?.rtc?.room?.webrtcConns?.size ?? -1"; }

echo "building…"; pnpm build >/tmp/hb-build.log 2>&1 || fail "build failed (see /tmp/hb-build.log)"
echo "starting wrangler dev (AUTO_FALLBACK off)…"
npx --no-install wrangler dev --port "$PORT" --local --var AUTO_FALLBACK:false >/tmp/hb-wd.log 2>&1 &
SRV_PID=$!
for i in $(seq 1 30); do curl -sf "$BASE/config" >/dev/null 2>&1 && break; sleep 1; done
curl -sf "$BASE/config" | grep -q '"autoFallback":false' || fail "server not up / fallback not disabled"

agent-browser close --all >/dev/null 2>&1
agent-browser --session a open "$URL" >/dev/null 2>&1; agent-browser --session a wait --load networkidle >/dev/null 2>&1
agent-browser --session b open "$URL" >/dev/null 2>&1; agent-browser --session b wait --load networkidle >/dev/null 2>&1

echo "waiting for a real WebRTC peer conn…"
linked=""
for i in $(seq 1 20); do sleep 2; [[ "$(peers a)" -ge 1 && "$(peers b)" -ge 1 ]] && { linked=1; break; }; done
[[ -n "$linked" ]] || fail "peers never established a WebRTC conn"

# baseline propagates
agent-browser --session a find first ".ProseMirror" click >/dev/null 2>&1
agent-browser --session a keyboard type "# base" >/dev/null 2>&1; sleep 3
[[ "$(has b base)" == "true" ]] || fail "baseline did not propagate"

# Isolate the link but keep ICE HEALTHY. Pin the event-driven auto-resync OFF on
# both (so stray focus events from typing can't heal it), and break send both
# ways so the edit can't cross. Crucially, no ICE is faked yet — so the heartbeat
# watchdog should see a healthy link and do nothing.
for S in a b; do
  ev "$S" "(()=>{window.__fugueNoAutoResync=true;let n=0;window.__fugueSync.rtc.room.webrtcConns.forEach(c=>{c.peer.send=()=>{};n++;});return n})()" >/dev/null
done
agent-browser --session a find first ".ProseMirror" click >/dev/null 2>&1
agent-browser --session a keyboard press End >/dev/null 2>&1
agent-browser --session a keyboard type " HEARTBEATTOKEN" >/dev/null 2>&1

# negative control: across >1 heartbeat tick, a HEALTHY-looking link must NOT be
# torn down — the token stays stuck (proves the watchdog doesn't churn good links
# and nothing else is healing it).
echo "negative control: 13s isolated with healthy ICE (heartbeat must ignore)…"
sleep 13
[[ "$(has b HEARTBEATTOKEN)" == "false" ]] || fail "isolation leaked — a healthy-ICE link got healed"
echo "still isolated (watchdog correctly ignores a healthy link)"

# now make it genuinely dead: fake ICE 'failed' on B's conns. No browser event is
# fired — only the heartbeat (via ICE state) can notice.
ev b "(()=>{let n=0;window.__fugueSync.rtc.room.webrtcConns.forEach(c=>{try{Object.defineProperty(c.peer._pc,'iceConnectionState',{get:()=>'failed',configurable:true})}catch(e){}n++;});return n})()" >/dev/null
echo "faked ICE=failed on B; waiting for heartbeat watchdog to self-heal (no online event)…"
for i in $(seq 1 8); do
  sleep 3
  if [[ "$(has b HEARTBEATTOKEN)" == "true" ]]; then
    echo "PASS: heartbeat detected dead ICE and recovered after ~$((i*3))s — no event/refresh"
    exit 0
  fi
done
fail "heartbeat did not recover the dead link (B never received the token)"
