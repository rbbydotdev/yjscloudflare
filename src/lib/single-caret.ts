import { useEffect } from "react";
import type { Editor } from "@tiptap/react";
import type { User } from "./identity";

// One caret per BROWSER, owned by the active (focused) tab.
//
// Identity is shared across a browser's tabs (localStorage), but each tab is a
// separate Yjs awareness client — so without this, one person shows up as N
// same-named carets. We coordinate the browser's tabs over a BroadcastChannel:
// the focused tab "claims" ownership and keeps its awareness state; every other
// tab clears its local awareness (no caret, no duplicate presence). Switch tabs
// and the caret follows you — a single, synced cursor.
//
// Doc sync is unaffected: clearing *awareness* only drops presence/cursor, never
// the Y.Doc edits, so background tabs still stay in sync.

interface Awareness {
  getLocalState(): unknown;
  setLocalState(state: unknown): void;
}

export function useSingleBrowserCaret(
  editor: Editor | null,
  awareness: Awareness | null | undefined,
  docId: string,
  user: User,
): void {
  useEffect(() => {
    if (!editor || !awareness) return;

    const tabId = Math.random().toString(36).slice(2);
    const channel = new BroadcastChannel(`yjsc:caret:${docId}`);
    let ownerTab = "";
    let ownerTs = 0;
    const amOwner = () => ownerTab === tabId;

    // While not the owner, keep this tab out of awareness entirely.
    const enforce = () => {
      if (!amOwner() && awareness.getLocalState() !== null) {
        awareness.setLocalState(null);
      }
    };

    // Become the owner: re-establish presence + republish the caret.
    const claim = () => {
      ownerTab = tabId;
      ownerTs = Date.now();
      channel.postMessage({ tabId, ts: ownerTs });
      awareness.setLocalState({ user: { name: user.name, color: user.color } });
      try {
        // nudge the selection so y-prosemirror re-publishes our cursor
        editor.commands.setTextSelection(editor.state.selection.from);
      } catch {
        /* doc not ready */
      }
    };

    channel.onmessage = (e: MessageEvent) => {
      const data = e.data as { tabId?: string; ts?: number };
      if (data?.tabId && data.tabId !== tabId && (data.ts ?? 0) >= ownerTs) {
        ownerTab = data.tabId;
        ownerTs = data.ts ?? 0;
        enforce();
      }
    };

    const onFocus = () => claim();
    const onVisible = () => {
      if (!document.hidden) claim();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);

    // Claim if this tab is the visible one (in the same window only one tab has
    // document.hidden === false); background tabs yield to the owner's broadcast.
    if (!document.hidden) claim();
    else enforce();
    const iv = window.setInterval(enforce, 750); // belt-and-suspenders

    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      channel.close();
      window.clearInterval(iv);
    };
  }, [editor, awareness, docId, user]);
}
