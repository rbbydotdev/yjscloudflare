# yjscloudflare · collaborative markdown editor

A real-time, local-first **collaborative markdown editor** — Yjs in the browser,
synced through a Cloudflare Durable Object, deployed on Cloudflare Workers.

Open the app, share the URL (`?doc=<id>`); two browsers/devices on the same link
edit together with live cursors, and offline edits converge on reconnect.

## Architecture

- **Editor** — React 19 + Vite + Tailwind v4, **TipTap v3** (WYSIWYG with markdown
  input rules: `#` heading, `**bold**`, `-` list, `>` quote, ` ``` ` code), bound to a
  **Yjs** document via `@tiptap/extension-collaboration` + `collaboration-caret`.
- **CRDT in the browser** — every tab is a full Yjs peer. Edit fully offline; the local
  doc converges on reconnect.
- **Hub = Cloudflare Durable Object** — one DO per document (`y-partyserver`'s `YServer`):
  an always-on **peer, not an authority** that relays the Yjs sync protocol + awareness
  over a hibernatable WebSocket and durably persists each doc (`onLoad`/`onSave` → DO
  storage). Git-like mesh — no leader election; two peers never online together still
  converge through it.
- **One origin** — the same Worker serves the static SPA (ASSETS binding) and the
  `/parties/*` WebSocket. Remote cursors + presence via Yjs awareness.

```
 browser peer  ⇄ WebSocket ⇄  Worker → Durable Object (one per doc)
 (Yjs + TipTap)               (y-partyserver: relay + persist)
```

## Develop

```sh
pnpm install
pnpm build            # build the SPA into dist/
npx wrangler dev      # Worker + Durable Object + assets, locally on one origin
```

## Deploy

```sh
pnpm build && npx wrangler deploy
```
