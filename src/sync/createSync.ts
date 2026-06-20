import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import YProvider from "y-partyserver/provider";
import { WebrtcProvider } from "y-webrtc";
import { IndexeddbPersistence } from "y-indexeddb";
import type { User } from "../lib/identity";

// A swappable sync backend. The editor only ever touches { doc, awareness }, so
// the transport underneath is interchangeable: a Cloudflare WebSocket relay, or
// WebRTC peer-to-peer (public or self-hosted signaling) — with an automatic
// fallback to the relay when a direct P2P link can't be formed.
export type SyncMode = "cloudflare" | "p2p-public" | "p2p-selfhost";
export type Status = "connecting" | "connected" | "offline";

// Operator-tunable policy, served by the Worker's /config endpoint so it can be
// changed from the backend (env vars) WITHOUT rebuilding the front end. The
// front end still overrides the mode per-session via ?sync= / the dropdown.
export interface SyncConfig {
  defaultMode: SyncMode;
  allowedModes: SyncMode[];
  // When a P2P mode can't reach a peer within fallbackTimeoutMs, attach the
  // Cloudflare relay on the same doc so sync still works (strict/symmetric NATs).
  autoFallback: boolean;
  fallbackTimeoutMs: number;
  // ICE servers for NAT traversal. STUN (free, Google's) lets peers find each
  // other for a DIRECT link. Add TURN creds here for a WebRTC-level relay before
  // the Cloudflare fallback kicks in (no free public TURN exists).
  iceServers: RTCIceServer[];
  publicSignaling: string[];
}

export interface SyncState {
  status: Status;
  usingFallback: boolean; // P2P couldn't connect → routing through the relay
}

export interface SyncSession {
  mode: SyncMode;
  doc: Y.Doc;
  awareness: Awareness;
  state: SyncState;
  rtc: WebrtcProvider | null; // the P2P provider (null in cloudflare mode)
  resync(): void; // force a fresh handshake (flush stale peer conns, re-sync)
  subscribe(cb: () => void): () => void;
  destroy(): void;
}

export const DEFAULT_CONFIG: SyncConfig = {
  defaultMode: "cloudflare",
  allowedModes: ["cloudflare", "p2p-selfhost", "p2p-public"],
  autoFallback: true,
  fallbackTimeoutMs: 8000,
  iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }],
  publicSignaling: ["wss://signaling.yjs.dev", "wss://y-webrtc-eu.fly.dev"],
};

const MODES: SyncMode[] = ["cloudflare", "p2p-public", "p2p-selfhost"];
const isMode = (m: unknown): m is SyncMode => MODES.includes(m as SyncMode);

// Fetch operator config from the Worker; fall back to built-in defaults offline.
export async function loadConfig(): Promise<SyncConfig> {
  try {
    const res = await fetch("/config");
    if (!res.ok) throw new Error(String(res.status));
    const c = (await res.json()) as Partial<SyncConfig>;
    const allowed = (c.allowedModes ?? DEFAULT_CONFIG.allowedModes).filter(isMode);
    return {
      ...DEFAULT_CONFIG,
      ...c,
      allowedModes: allowed.length ? allowed : DEFAULT_CONFIG.allowedModes,
      defaultMode: isMode(c.defaultMode) ? c.defaultMode : DEFAULT_CONFIG.defaultMode,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

// Resolve the mode for this session: ?sync= wins (front-end switch), else the
// backend default — but always constrained to the operator's allowed set.
export function pickMode(config: SyncConfig): SyncMode {
  const urlMode = new URL(location.href).searchParams.get("sync");
  const wanted = isMode(urlMode) ? urlMode : config.defaultMode;
  if (config.allowedModes.includes(wanted)) return wanted;
  return config.allowedModes[0] ?? "cloudflare";
}

export function createSync(
  mode: SyncMode,
  docId: string,
  _user: User,
  config: SyncConfig,
): SyncSession {
  const doc = new Y.Doc();
  // One awareness shared by every transport, so presence/cursors survive a
  // fallback (P2P → relay) without flicker.
  const awareness = new Awareness(doc);
  const subs = new Set<() => void>();
  const state: SyncState = { status: "connecting", usingFallback: false };
  const cleanups: Array<() => void> = [];
  let rtc: WebrtcProvider | null = null;
  let resync: () => void = () => {};

  const emit = () => subs.forEach((f) => f());
  const set = (patch: Partial<SyncState>) => {
    let changed = false;
    if (patch.status !== undefined && patch.status !== state.status) {
      state.status = patch.status;
      changed = true;
    }
    if (patch.usingFallback !== undefined && patch.usingFallback !== state.usingFallback) {
      state.usingFallback = patch.usingFallback;
      changed = true;
    }
    if (changed) emit();
  };

  // The Cloudflare relay — used directly in cloudflare mode, or attached as the
  // P2P fallback. Shares this session's doc + awareness.
  const startRelay = () => {
    const p = new YProvider(window.location.host, docId, doc, { party: "document", awareness });
    p.on("status", (e: { status?: string }) =>
      set({
        status:
          e?.status === "connected" ? "connected" : e?.status === "connecting" ? "connecting" : "offline",
      }),
    );
    p.on("sync", (synced: boolean) => {
      if (synced) set({ status: "connected" });
    });
    cleanups.push(() => p.destroy());
  };

  if (mode === "cloudflare") {
    startRelay();
  } else {
    // WebRTC peer-to-peer. Document data flows browser-to-browser; only the
    // handshake goes through signaling. y-indexeddb gives local durability since
    // there's no always-on peer.
    const signaling = mode === "p2p-public" ? config.publicSignaling : [selfHostSignaling()];
    const provider = new WebrtcProvider(docId, doc, {
      signaling,
      awareness,
      peerOpts: { config: { iceServers: config.iceServers } },
    });
    rtc = provider;
    const idb = new IndexeddbPersistence(docId, doc);
    cleanups.push(() => provider.destroy());
    cleanups.push(() => void idb.destroy());

    let webrtcPeers = 0;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let relayStarted = false;

    provider.on("peers", (e: { webrtcPeers?: unknown[] }) => {
      webrtcPeers = e?.webrtcPeers?.length ?? 0;
      if (webrtcPeers > 0) {
        if (fallbackTimer) clearTimeout(fallbackTimer);
        set({ status: "connected" });
      } else if (!relayStarted) {
        set({ status: "connecting" });
      }
    });

    // Auto-fallback: if no real peer arrives in time, light up the relay so the
    // session syncs anyway. We keep WebRTC running too — if a peer shows up
    // later, data still takes the direct path.
    if (config.autoFallback) {
      fallbackTimer = setTimeout(() => {
        if (webrtcPeers === 0 && !relayStarted) {
          relayStarted = true;
          set({ usingFallback: true });
          startRelay();
        }
      }, config.fallbackTimeoutMs);
      cleanups.push(() => fallbackTimer && clearTimeout(fallbackTimer));
    }

    // Robust resync. y-webrtc doesn't reliably notice a dropped link: a network
    // blip rarely fires a clean 'close', so a stale peer conn lingers looking
    // "connected" while edits silently fail to cross — and never resync until a
    // full teardown (why a manual refresh was the only cure). Force a fresh
    // handshake whenever connectivity or focus returns: disconnect() flushes the
    // stale conns + signaling, connect() re-announces, and the new peer
    // connection re-runs syncStep1 so offline edits converge. Debounced so a
    // healthy link isn't churned.
    let lastReconnect = 0;
    const reconnect = () => {
      lastReconnect = Date.now();
      try {
        provider.disconnect();
        provider.connect();
      } catch {
        /* torn down */
      }
    };
    // Auto-trigger from browser events: debounced so a healthy link isn't
    // churned, and skippable via a test/debug pin (see tests/offline-resync.sh).
    const forceReconnect = () => {
      if ((window as Window & { __fugueNoAutoResync?: boolean }).__fugueNoAutoResync) return;
      if (Date.now() - lastReconnect < 3000) return;
      reconnect();
    };
    resync = reconnect; // explicit resync: ignores the debounce + pin
    const onVisible = () => {
      if (!document.hidden) forceReconnect();
    };
    window.addEventListener("online", forceReconnect);
    window.addEventListener("pageshow", forceReconnect);
    window.addEventListener("focus", forceReconnect);
    document.addEventListener("visibilitychange", onVisible);
    cleanups.push(() => {
      window.removeEventListener("online", forceReconnect);
      window.removeEventListener("pageshow", forceReconnect);
      window.removeEventListener("focus", forceReconnect);
      document.removeEventListener("visibilitychange", onVisible);
    });

    // Heartbeat watchdog for the silent case: a link can die without firing any
    // browser event (a network blip while the tab stays foregrounded, no
    // navigator.onLine toggle). Browser events can't catch that — but the
    // connection's own ICE state can. Poll it; a conn that's failed/closed, or
    // stuck 'disconnected' across ticks (transient drops self-heal, so we grant
    // a grace period), is dead → force the same reconnect. No extra traffic.
    const HEARTBEAT_MS = 10000;
    const badTicks = new Map<string, number>();
    const heartbeat = setInterval(() => {
      let dead = false;
      provider.room?.webrtcConns?.forEach((conn, id) => {
        const pc = (conn.peer as { _pc?: RTCPeerConnection } | undefined)?._pc;
        const ice = pc?.iceConnectionState;
        if (ice === "failed" || ice === "closed") {
          dead = true;
          badTicks.delete(id);
        } else if (ice === "disconnected") {
          const n = (badTicks.get(id) ?? 0) + 1;
          badTicks.set(id, n);
          if (n >= 2) dead = true; // ~20s of disconnected without recovery
        } else {
          badTicks.delete(id);
        }
      });
      // Independent liveness path: reconnect() directly (not the event-gated
      // forceReconnect), so a dead link self-heals even with no browser event.
      if (dead) reconnect();
    }, HEARTBEAT_MS);
    cleanups.push(() => clearInterval(heartbeat));
  }

  const session: SyncSession = {
    mode,
    doc,
    awareness,
    state,
    rtc,
    resync,
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    destroy() {
      subs.clear();
      for (const c of cleanups)
        try {
          c();
        } catch {
          /* already torn down */
        }
      doc.destroy();
    },
  };
  // Debug / e2e hook: lets a console or test reach the live session (e.g. to
  // simulate a peer dropping and verify resync). Harmless read-only reference.
  (window as Window & { __fugueSync?: SyncSession }).__fugueSync = session;
  return session;
}

function selfHostSignaling(): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/signal`;
}

export const SYNC_MODES: { id: SyncMode; label: string; hint: string }[] = [
  { id: "cloudflare", label: "Cloudflare", hint: "Durable Object relay — always-on, durable" },
  { id: "p2p-selfhost", label: "WebRTC · self-host", hint: "Peer-to-peer via our /signal endpoint" },
  { id: "p2p-public", label: "WebRTC · public", hint: "Peer-to-peer via public Yjs signaling" },
];
