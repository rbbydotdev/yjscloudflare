#!/usr/bin/env bash
# E2E regression for the offline/reconnect P2P resync bug.
#
# Bug: y-webrtc doesn't reliably detect a dropped link — a network blip rarely
# fires a clean 'close', so a stale peer conn lingers looking "connected" while
# edits silently fail to cross, and never resync until a full teardown (a manual
# page refresh). Fix (createSync.ts): force a fresh handshake on
# online/focus/visibility/pageshow, which converges offline edits automatically.
#
# Faithfully simulates the stale link by no-op'ing the WebRTC `send` on both
# peers (y-webrtc still believes it's connected), makes divergent edits, proves
# they DON'T cross and STAY stuck (negative control), then fires the real
# `online` event and asserts both sides converge — no refresh.
#
# Self-contained: builds, starts its own `wrangler dev` with AUTO_FALLBACK off
# (so WebRTC is the ONLY path — the Cloudflare relay can't mask the bug), and
# tears the server down on exit. Requires `agent-browser`.
set -uo pipefail
cd "$(dirname "$0")/.."

PORT=8798
BASE="http://localhost:$PORT"
DOC="resync-$RANDOM$RANDOM"
URL="$BASE/?doc=$DOC&sync=p2p-selfhost"
SRV_PID=""

cleanup() { agent-browser close --all >/dev/null 2>&1; [[ -n "$SRV_PID" ]] && kill "$SRV_PID" 2>/dev/null; pkill -f "wrangler dev --port $PORT" 2>/dev/null; }
trap cleanup EXIT
fail() { echo "FAIL: $1"; exit 1; }
ev() { agent-browser --session "$1" eval "$2" 2>/dev/null; }
# does session $1's editor contain token $2 → prints clean "true"/"false"
has() { ev "$1" "document.querySelector('.ProseMirror').innerText.includes('$2')"; }
peers() { ev "$1" "window.__fugueSync?.rtc?.room?.webrtcConns?.size ?? -1"; }
diverged() { [[ "$(has a AAAOFFLINE)" == "true" && "$(has a BBBOFFLINE)" == "false" && "$(has b AAAOFFLINE)" == "false" && "$(has b BBBOFFLINE)" == "true" ]]; }
converged() { [[ "$(has a AAAOFFLINE)" == "true" && "$(has a BBBOFFLINE)" == "true" && "$(has b AAAOFFLINE)" == "true" && "$(has b BBBOFFLINE)" == "true" ]]; }
state() { echo "a=[$(has a AAAOFFLINE),$(has a BBBOFFLINE)] b=[$(has b AAAOFFLINE),$(has b BBBOFFLINE)]"; }

echo "building…"; pnpm build >/tmp/resync-build.log 2>&1 || fail "build failed (see /tmp/resync-build.log)"
echo "starting wrangler dev (AUTO_FALLBACK off)…"
npx --no-install wrangler dev --port "$PORT" --local --var AUTO_FALLBACK:false >/tmp/resync-wd.log 2>&1 &
SRV_PID=$!
for i in $(seq 1 30); do curl -sf "$BASE/config" >/dev/null 2>&1 && break; sleep 1; done
curl -sf "$BASE/config" | grep -q '"autoFallback":false' || fail "server not up / fallback not disabled"

agent-browser close --all >/dev/null 2>&1
agent-browser --session a open "$URL" >/dev/null 2>&1; agent-browser --session a wait --load networkidle >/dev/null 2>&1
agent-browser --session b open "$URL" >/dev/null 2>&1; agent-browser --session b wait --load networkidle >/dev/null 2>&1

echo "waiting for a real WebRTC peer conn on both sides…"
linked=""
for i in $(seq 1 20); do
  sleep 2
  [[ "$(peers a)" -ge 1 && "$(peers b)" -ge 1 ]] && { linked=1; break; }
done
[[ -n "$linked" ]] || fail "peers never established a WebRTC conn"

# baseline: the live link must propagate
agent-browser --session a find first ".ProseMirror" click >/dev/null 2>&1
agent-browser --session a keyboard type "# base" >/dev/null 2>&1; sleep 3
[[ "$(ev b "document.querySelector('.ProseMirror').innerText.includes('base')")" == "true" ]] \
  || fail "baseline did not propagate over WebRTC"

# make both links stale: send becomes a no-op, but y-webrtc stays "connected".
# Also pin auto-resync OFF so stray focus/visibility events don't rebuild the
# link mid-test — we want to drive recovery explicitly via the 'online' event.
for S in a b; do
  ev "$S" "(()=>{window.__fugueNoAutoResync=true;const r=window.__fugueSync.rtc.room;let n=0;r.webrtcConns.forEach(c=>{c.peer.send=()=>{};n++;});return n})()" >/dev/null
done

# divergent edits while the link is dead
agent-browser --session a find first ".ProseMirror" click >/dev/null 2>&1
agent-browser --session a keyboard press End >/dev/null 2>&1
agent-browser --session a keyboard type " AAAOFFLINE" >/dev/null 2>&1
agent-browser --session b find first ".ProseMirror" click >/dev/null 2>&1
agent-browser --session b keyboard press End >/dev/null 2>&1
agent-browser --session b keyboard type " BBBOFFLINE" >/dev/null 2>&1
sleep 3

diverged || fail "did not reproduce divergence ($(state))"
echo "reproduced: diverged across the stale link — $(state)"

# negative control: without recovery it STAYS diverged (no auto-resync)
sleep 6
diverged || fail "unexpectedly self-healed — negative control broken ($(state))"
echo "negative control: still diverged after 6s (no auto-resync), as expected"

# fix: B "comes back online" — unpin auto-resync and fire the real event the fix
# listens for. (Recovering B alone must cascade to A via the clean teardown.)
agent-browser --session b eval "window.__fugueNoAutoResync=false; window.dispatchEvent(new Event('online'))" >/dev/null 2>&1
for i in $(seq 1 7); do
  sleep 3
  if converged; then
    echo "PASS: both converged ${i}x3s after 'online' — no refresh ($(state))"
    exit 0
  fi
done
fail "did not converge after recovery event ($(state))"
