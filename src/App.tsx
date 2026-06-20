import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Editor } from "./Editor";
import { LiveCursors } from "./lib/live-cursors";
import { getUser, initials, type User } from "./lib/identity";
import { getDocId, shareUrl } from "./lib/doc";
import {
  createSync,
  loadConfig,
  pickMode,
  SYNC_MODES,
  type SyncConfig,
  type SyncMode,
  type SyncSession,
} from "./sync/createSync";

interface Peer {
  clientId: number;
  name: string;
  color: string;
}

// Create the chosen sync backend once; tear it down on unmount.
function useSync(mode: SyncMode, docId: string, user: User, config: SyncConfig): SyncSession {
  const [session] = useState(() => createSync(mode, docId, user, config));
  useEffect(() => () => session.destroy(), [session]);
  return session;
}

// Subscribe to the session's reactive state (status + fallback).
function useSyncState(session: SyncSession) {
  return useSyncExternalStore(session.subscribe, () => session.state);
}

// Live presence from Yjs awareness (CollaborationCaret publishes state.user).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function usePeers(awareness: any): Peer[] {
  const [peers, setPeers] = useState<Peer[]>([]);
  useEffect(() => {
    if (!awareness) return;
    const update = () => {
      const out: Peer[] = [];
      awareness.getStates().forEach((state: { user?: User }, clientId: number) => {
        if (clientId === awareness.clientID) return;
        const u = state?.user;
        if (u?.name) out.push({ clientId, name: u.name, color: u.color });
      });
      setPeers(out);
    };
    awareness.on("change", update);
    update();
    return () => awareness.off("change", update);
  }, [awareness]);
  return peers;
}

function switchMode(m: SyncMode) {
  const url = new URL(location.href);
  if (m === "cloudflare") url.searchParams.delete("sync");
  else url.searchParams.set("sync", m);
  location.href = url.toString(); // reload to re-create the backend
}

function Avatar({ name, color, ring }: { name: string; color: string; ring?: boolean }) {
  return (
    <div
      title={name}
      className={
        "grid h-8 w-8 place-items-center rounded-full text-xs font-semibold text-white shadow-sm ring-2 " +
        (ring ? "ring-violet-300" : "ring-white")
      }
      style={{ backgroundColor: color }}
    >
      {initials(name)}
    </div>
  );
}

export default function App() {
  // Backend policy first (default/allowed modes, fallback, ICE) — then mount.
  const [config, setConfig] = useState<SyncConfig | null>(null);
  useEffect(() => {
    let live = true;
    loadConfig().then((c) => live && setConfig(c));
    return () => {
      live = false;
    };
  }, []);

  if (!config) {
    return (
      <div className="grid min-h-screen place-items-center bg-stone-50 text-sm text-stone-400">
        loading…
      </div>
    );
  }
  return <Workspace config={config} />;
}

function Workspace({ config }: { config: SyncConfig }) {
  const user = useMemo<User>(() => getUser(), []);
  const docId = useMemo(() => getDocId(), []);
  const mode = useMemo(() => pickMode(config), [config]);
  const session = useSync(mode, docId, user, config);
  const cardRef = useRef<HTMLDivElement>(null);
  const { status, usingFallback } = useSyncState(session);
  const peers = usePeers(session.awareness);
  const [copied, setCopied] = useState(false);

  const onShare = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  };

  const live =
    status === "connected"
      ? usingFallback
        ? { dot: "bg-sky-500", label: "live · relay" }
        : { dot: "bg-emerald-500", label: "live" }
      : status === "connecting"
        ? usingFallback
          ? { dot: "bg-amber-500", label: "connecting · relay" }
          : { dot: "bg-amber-500", label: mode === "cloudflare" ? "connecting" : "waiting for peer" }
        : { dot: "bg-stone-400", label: "offline" };

  const modeMeta = SYNC_MODES.find((m) => m.id === mode)!;
  const options = SYNC_MODES.filter((m) => config.allowedModes.includes(m.id));

  return (
    <div className="flex min-h-screen flex-col bg-stone-50 text-stone-800">
      <header className="sticky top-0 z-10 border-b border-stone-200 bg-white/80 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-4xl items-center gap-3 px-5">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-violet-600 text-sm text-white">
              ✶
            </span>
            <div className="leading-tight">
              <div className="text-sm font-semibold tracking-tight">fugue</div>
              <div className="text-[11px] text-stone-400">collaborative markdown</div>
            </div>
          </div>

          <div className="ml-auto flex items-center gap-4">
            {/* sync backend selector (only the backend-allowed modes) */}
            {options.length > 1 && (
              <select
                value={mode}
                onChange={(e) => switchMode(e.target.value as SyncMode)}
                title={modeMeta.hint}
                className="rounded-md border border-stone-200 bg-white px-2 py-1 text-xs text-stone-600 outline-none hover:border-stone-300"
              >
                {options.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center -space-x-2">
              {peers.slice(0, 5).map((p) => (
                <Avatar key={p.clientId} name={p.name} color={p.color} />
              ))}
              <Avatar name={user.name} color={user.color} ring />
            </div>

            <div className="flex items-center gap-1.5 text-xs text-stone-500">
              <span className={"h-2 w-2 rounded-full " + live.dot} />
              {live.label}
            </div>

            <button
              onClick={onShare}
              className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-stone-700"
            >
              {copied ? "Link copied ✓" : "Share"}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-10">
        <div
          ref={cardRef}
          className="relative rounded-2xl bg-white px-8 py-10 shadow-sm ring-1 ring-stone-200 sm:px-12 sm:py-14"
        >
          <Editor provider={session} user={user} docId={docId} />
          <LiveCursors awareness={session.awareness} containerRef={cardRef} />
        </div>
        <p className="mt-4 text-center text-xs text-stone-400">
          Syncing via <span className="font-medium text-stone-500">{modeMeta.label}</span>
          {usingFallback && " (relay fallback — no direct peer link)"} — {modeMeta.hint}. Open
          this link in another tab or device to collaborate.
        </p>
      </main>
    </div>
  );
}
