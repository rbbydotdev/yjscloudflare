import * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import YProvider from "y-partyserver/provider";
import { WebrtcProvider } from "y-webrtc";
import { IndexeddbPersistence } from "y-indexeddb";
import type { User } from "../lib/identity";

// A swappable sync backend. The editor only ever touches { doc, awareness }, so
// the transport underneath is interchangeable: Cloudflare WebSocket relay, or
// WebRTC peer-to-peer (public or self-hosted signaling).
export type SyncMode = "cloudflare" | "p2p-public" | "p2p-selfhost";
export type Status = "connecting" | "connected" | "offline";

export interface SyncSession {
  mode: SyncMode;
  doc: Y.Doc;
  awareness: Awareness;
  status: Status;
  onStatus(cb: (s: Status) => void): () => void;
  destroy(): void;
}

// Public Yjs signaling servers (handshake only — no document data). Convenient,
// but frequently flaky/down, so P2P can fail to connect through them.
const PUBLIC_SIGNALING = ["wss://signaling.yjs.dev", "wss://y-webrtc-eu.fly.dev"];

// ICE servers for NAT traversal.
//   STUN  — free (Google's public STUN below). Only helps a peer discover its
//           own public address; it never relays your data.
//   TURN  — relays media/data as a fallback when a direct P2P link can't form
//           (strict/symmetric NATs). It's bandwidth-heavy, so there is NO free
//           public TURN (Google provides STUN only). Drop your own TURN creds in
//           below when you need guaranteed connectivity (e.g. Cloudflare
//           Realtime, Twilio, Metered, Xirsys).
const ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  // { urls: "turn:YOUR_TURN_HOST:3478", username: "USER", credential: "PASS" },
];

export function createSync(mode: SyncMode, docId: string, _user: User): SyncSession {
  const doc = new Y.Doc();
  const statusSubs = new Set<(s: Status) => void>();

  const session: SyncSession = {
    mode,
    doc,
    awareness: undefined as unknown as Awareness, // assigned just below
    status: "connecting",
    onStatus(cb) {
      statusSubs.add(cb);
      return () => statusSubs.delete(cb);
    },
    destroy() {},
  };
  const setStatus = (s: Status) => {
    if (session.status === s) return;
    session.status = s;
    statusSubs.forEach((f) => f(s));
  };

  if (mode === "cloudflare") {
    // y-partyserver WebSocket provider → /parties/document/:room Durable Object.
    const provider = new YProvider(window.location.host, docId, doc, { party: "document" });
    session.awareness = provider.awareness;
    provider.on("status", (e: { status?: string }) => {
      setStatus(
        e?.status === "connected" ? "connected" : e?.status === "connecting" ? "connecting" : "offline",
      );
    });
    provider.on("sync", (synced: boolean) => {
      if (synced) setStatus("connected");
    });
    session.destroy = () => {
      statusSubs.clear();
      provider.destroy();
      doc.destroy();
    };
  } else {
    // WebRTC peer-to-peer. Document data flows browser-to-browser; only the
    // handshake goes through signaling. y-indexeddb gives local durability since
    // there's no always-on peer.
    const signaling = mode === "p2p-public" ? PUBLIC_SIGNALING : [selfHostSignaling()];
    const provider = new WebrtcProvider(docId, doc, {
      signaling,
      peerOpts: { config: { iceServers: ICE_SERVERS } },
    });
    session.awareness = provider.awareness;
    const idb = new IndexeddbPersistence(docId, doc);
    provider.on("peers", (e: { webrtcPeers?: unknown[]; bcPeers?: unknown[] }) => {
      const n = (e?.webrtcPeers?.length ?? 0) + (e?.bcPeers?.length ?? 0);
      setStatus(n > 0 ? "connected" : "connecting");
    });
    provider.on("synced", () => setStatus("connected"));
    session.destroy = () => {
      statusSubs.clear();
      provider.destroy();
      void idb.destroy();
      doc.destroy();
    };
  }

  return session;
}

function selfHostSignaling(): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/signal`;
}

export const SYNC_MODES: { id: SyncMode; label: string; hint: string }[] = [
  { id: "cloudflare", label: "Cloudflare", hint: "Durable Object relay — always-on, durable" },
  { id: "p2p-public", label: "WebRTC · public", hint: "Peer-to-peer via public Yjs signaling" },
  { id: "p2p-selfhost", label: "WebRTC · self-host", hint: "Peer-to-peer via our /signal endpoint" },
];

export function syncModeFromUrl(): SyncMode {
  const m = new URL(location.href).searchParams.get("sync");
  return m === "p2p-public" || m === "p2p-selfhost" ? m : "cloudflare";
}
