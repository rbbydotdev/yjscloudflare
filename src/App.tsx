import { useEffect, useMemo, useState } from "react";
import useYProvider from "y-partyserver/react";
import { Editor } from "./Editor";
import { getUser, initials, type User } from "./lib/identity";
import { getDocId, shareUrl } from "./lib/doc";

type Status = "connecting" | "connected" | "disconnected";
interface Peer {
  clientId: number;
  name: string;
  color: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyProvider = any;

// Subscribe to the provider's connection lifecycle (external system → Effect).
function useConnection(provider: AnyProvider): { status: Status; synced: boolean } {
  const [status, setStatus] = useState<Status>("connecting");
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    const onStatus = (e: { status?: string }) => {
      if (e?.status) setStatus(e.status as Status);
    };
    const onSync = (s: boolean) => setSynced(!!s);
    provider.on?.("status", onStatus);
    provider.on?.("sync", onSync);
    if (provider.synced) setSynced(true);
    return () => {
      provider.off?.("status", onStatus);
      provider.off?.("sync", onSync);
    };
  }, [provider]);
  return { status, synced };
}

// Live presence from Yjs awareness (CollaborationCaret publishes state.user).
function usePeers(provider: AnyProvider): Peer[] {
  const [peers, setPeers] = useState<Peer[]>([]);
  useEffect(() => {
    const awareness = provider.awareness;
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
  }, [provider]);
  return peers;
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
  const user = useMemo<User>(() => getUser(), []);
  const docId = useMemo(() => getDocId(), []);
  const provider = useYProvider({ room: docId, party: "document" });
  const { status, synced } = useConnection(provider);
  const peers = usePeers(provider);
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
    status === "connected" && synced
      ? { dot: "bg-emerald-500", label: "live" }
      : status === "connected"
        ? { dot: "bg-amber-500", label: "syncing" }
        : { dot: "bg-stone-400", label: "offline" };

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
        <div className="rounded-2xl bg-white px-8 py-10 shadow-sm ring-1 ring-stone-200 sm:px-12 sm:py-14">
          <Editor provider={provider} user={user} docId={docId} />
        </div>
        <p className="mt-4 text-center text-xs text-stone-400">
          Edits sync through an always-on Cloudflare peer — open this link in another tab
          or device to collaborate. Offline edits converge on reconnect.
        </p>
      </main>
    </div>
  );
}
