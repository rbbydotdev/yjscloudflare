# fugue · collaborative markdown editor

A real-time, local-first **collaborative markdown editor**. Rich-text editing
(TipTap) over a **Yjs** CRDT, with **swappable sync backends** — peer-to-peer
WebRTC *or* a Cloudflare Durable Object relay — live carets **and** live mouse
pointers, and sync that survives going offline.

**Live:** https://yjscloudflare.rbbydotdev.workers.dev — open it, share the URL
(`?doc=<id>`), and edit together from another tab, device, or network.

```
 ┌── browser peer ──┐                         ┌── browser peer ──┐
 │  TipTap + Yjs    │ ◀───── WebRTC P2P ─────▶ │  TipTap + Yjs    │   ← document data
 │  IndexedDB       │                          │  IndexedDB       │     never touches a server
 └────────┬─────────┘                          └─────────┬────────┘
          │            handshake only (no data)          │
          └──────────────▶  Worker /signal  ◀────────────┘          ← tiny signaling broker
                                  │
                         Worker /parties/* DO            ← optional always-on relay
                         (relay + durable persistence)     (fallback / durability)
```

## What it does

- **Rich markdown editing** — TipTap v3 / ProseMirror with input rules (`#`
  heading, `**bold**`, `-` list, `>` quote, ` ``` ` code), backed by a Yjs doc.
- **Live presence** — multiplayer text **carets** *and* **mouse pointers**, both
  carried on Yjs awareness (one transport, no extra server). Pointers are
  spring-eased per frame for smooth, non-jittery motion. One caret/pointer per
  browser (the active tab owns it, so multiple tabs don't duplicate you).
- **Local-first** — every browser is a full Yjs peer; edit fully offline and
  converge on reconnect. P2P modes persist locally via IndexedDB.
- **Resilient sync** — offline edits reconcile automatically on reconnect: a
  forced re-handshake on `online`/`focus`/`visibility`, plus an ICE-state
  **heartbeat** that catches silently-dead links (no manual refresh needed).

## Sync modes

The editor only ever touches `{ doc, awareness }`, so the transport underneath is
interchangeable behind a `createSync(mode, docId, user, config)` factory. Pick via
the header dropdown or `?sync=`; the default and the allowed set are
backend-configurable.

| Mode | Transport | Server role | Notes |
|---|---|---|---|
| `p2p-selfhost` *(default)* | WebRTC P2P + Google STUN | own `/signal` (handshake only) | data is browser-to-browser; least server data |
| `p2p-public` | WebRTC P2P + Google STUN | public Yjs signaling | zero Cloudflare in the handshake; servers can be flaky |
| `cloudflare` | WebSocket | Durable Object relay | always-on, durable; the universal fallback |

**STUN vs TURN vs signaling.** *Signaling* brokers the WebRTC handshake (SDP/ICE)
— it never sees document data. *STUN* (free, Google) lets peers find each other
for a **direct** link; it covers most networks. *TURN* would relay data for the
~10–20% behind strict/symmetric NATs that can't go direct — there's no free TURN,
so instead the app **auto-falls-back to the Cloudflare relay** for those peers.
Drop TURN credentials into `ICE_SERVERS` if you'd rather relay via TURN.

## Configure (no rebuild)

The Worker serves policy at `/config` from env vars (`wrangler.jsonc` → `vars`,
or `wrangler secret` / dashboard), read by the client on boot:

| Var | Default | Meaning |
|---|---|---|
| `DEFAULT_SYNC` | `p2p-selfhost` | mode when `?sync=` is absent |
| `ALLOWED_MODES` | `p2p-selfhost,p2p-public,cloudflare` | modes offered in the dropdown |
| `AUTO_FALLBACK` | `true` | attach the relay when P2P can't reach a peer |
| `FALLBACK_TIMEOUT_MS` | `8000` | how long to wait before falling back |
| `ICE_SERVERS` | Google STUN | JSON array; add TURN here |
| `PUBLIC_SIGNALING` | yjs.dev + fly.dev | signaling URLs for `p2p-public` |

## Develop

```sh
pnpm install
pnpm build            # build the SPA into dist/
npx wrangler dev      # Worker + Durable Objects + assets, locally on one origin
```

## Deploy

```sh
pnpm build && npx wrangler deploy
```

## Test

End-to-end resilience tests (need `agent-browser`; each is self-contained and
spins up its own local server):

```sh
tests/offline-resync.sh     # offline edits converge on reconnect (event-driven)
tests/heartbeat-resync.sh   # a silently-dead link self-heals via the ICE heartbeat
```

## Stack

React 19 · Vite · Tailwind v4 · TipTap v3 · **Yjs** · y-webrtc · y-indexeddb ·
y-partyserver · **Cloudflare Workers + Durable Objects** (SQLite-backed,
hibernatable WebSockets).
