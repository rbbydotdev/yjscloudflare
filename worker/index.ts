/**
 * Cloudflare Worker for the collaborative editor. Serves the SPA and provides
 * TWO server-backed sync options the client can pick between:
 *
 *  - mode "cloudflare"   → /parties/document/:room → the `Document` Durable
 *    Object (y-partyserver): full Yjs sync + awareness, relayed + persisted.
 *  - mode "p2p-selfhost" → /signal → the `Signaling` Durable Object: a minimal
 *    y-webrtc signaling broker. It only passes the WebRTC handshake (SDP offers/
 *    answers + ICE candidates) between peers; the document data flows
 *    browser-to-browser over WebRTC and never touches the server.
 *
 * (mode "p2p-public" uses external public Yjs signaling and needs nothing here.)
 *
 * `Env` is the ambient interface from `wrangler types` (worker-configuration.d.ts).
 */
import { routePartykitRequest } from "partyserver";
import { YServer } from "y-partyserver";
import { DurableObject } from "cloudflare:workers";
import * as Y from "yjs";

// ── Cloudflare WebSocket sync (always-on durable peer) ──────────────────────
export class Document extends YServer<Env> {
  private get storage(): DurableObjectStorage {
    return (this as unknown as { ctx: DurableObjectState }).ctx.storage;
  }
  async onLoad(): Promise<void> {
    const saved = await this.storage.get<Uint8Array>("doc");
    if (saved) Y.applyUpdate(this.document, saved);
  }
  async onSave(): Promise<void> {
    await this.storage.put("doc", Y.encodeStateAsUpdate(this.document));
  }
}

// ── WebRTC signaling broker (handshake only; document data is P2P) ──────────
// Minimal y-webrtc signaling: topic-based pub/sub over WebSocket. A socket
// subscribes to topics (room names); each `publish` is relayed to every OTHER
// socket subscribed to that topic. No document data passes through. Hibernatable
// — each socket's topics live in its attachment so they survive eviction.
type Attach = { topics: string[] };

export class Signaling extends DurableObject<Env> {
  async fetch(_req: Request): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") return;
    let msg: { type?: string; topics?: string[]; topic?: string };
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }
    const topicsOf = (s: WebSocket): string[] =>
      (s.deserializeAttachment() as Attach | null)?.topics ?? [];

    if (msg.type === "subscribe" && Array.isArray(msg.topics)) {
      const t = new Set(topicsOf(ws));
      for (const x of msg.topics) t.add(x);
      ws.serializeAttachment({ topics: [...t] } satisfies Attach);
    } else if (msg.type === "unsubscribe" && Array.isArray(msg.topics)) {
      const t = new Set(topicsOf(ws));
      for (const x of msg.topics) t.delete(x);
      ws.serializeAttachment({ topics: [...t] } satisfies Attach);
    } else if (msg.type === "publish" && msg.topic) {
      for (const peer of this.ctx.getWebSockets()) {
        if (peer === ws) continue;
        if (topicsOf(peer).includes(msg.topic)) {
          try {
            peer.send(message);
          } catch {
            /* peer closing */
          }
        }
      }
    } else if (msg.type === "ping") {
      try {
        ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        /* closing */
      }
    }
  }
}

// Operator-tunable sync policy, sourced from env vars (wrangler `vars`, or
// secrets / dashboard overrides) so the backend can change defaults, restrict
// modes, and supply STUN/TURN WITHOUT a front-end rebuild. The client fetches
// this on boot; unset vars fall back to sane built-ins.
// ICE_SERVERS (JSON) and PUBLIC_SIGNALING aren't declared in `vars` — they're
// optional backend overrides (e.g. drop in TURN creds without touching code).
type SyncEnv = Env & { ICE_SERVERS?: string; PUBLIC_SIGNALING?: string };

function syncConfig(env: SyncEnv): Record<string, unknown> {
  const csv = (v: string | undefined, fallback: string[]) =>
    v ? v.split(",").map((s) => s.trim()).filter(Boolean) : fallback;
  let iceServers: unknown = [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  ];
  if (env.ICE_SERVERS) {
    try {
      iceServers = JSON.parse(env.ICE_SERVERS);
    } catch {
      /* keep STUN default */
    }
  }
  return {
    defaultMode: env.DEFAULT_SYNC ?? "cloudflare",
    allowedModes: csv(env.ALLOWED_MODES, ["cloudflare", "p2p-selfhost", "p2p-public"]),
    autoFallback: String(env.AUTO_FALLBACK) !== "false",
    fallbackTimeoutMs: Number(env.FALLBACK_TIMEOUT_MS ?? "8000"),
    iceServers,
    publicSignaling: csv(env.PUBLIC_SIGNALING, [
      "wss://signaling.yjs.dev",
      "wss://y-webrtc-eu.fly.dev",
    ]),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // backend-driven sync policy (read by the client on boot)
    if (url.pathname === "/config") {
      return Response.json(syncConfig(env));
    }
    // self-hosted WebRTC signaling (one global broker holds all rooms/topics)
    if (url.pathname === "/signal") {
      return env.Signaling.getByName("global").fetch(request);
    }
    // Cloudflare WebSocket sync (/parties/document/:room), else the SPA.
    return (await routePartykitRequest(request, env)) ?? env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
