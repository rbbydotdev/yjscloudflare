import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import Placeholder from "@tiptap/extension-placeholder";
import type { User } from "./lib/identity";

// The editor is decoupled from the CRDT behind `provider` (a Yjs provider).
// It never sees the network: TipTap mutates provider.doc (a Y.Doc), Yjs syncs
// it, and remote changes flow back through Collaboration — no manual diffing,
// no cursor-jump glue. (Swapping the Yjs provider for a cr-sqlite/crsql_doc
// provider later changes only this prop, not the editor.)
export function Editor({
  provider,
  user,
}: {
  // y-partyserver's YProvider — has `.doc` (Y.Doc) and `.awareness`.
  provider: { doc: unknown; awareness: unknown };
  user: User;
}) {
  const editor = useEditor(
    {
      extensions: [
        // Collaboration owns undo/redo, so disable StarterKit's history.
        StarterKit.configure({ undoRedo: false }),
        Placeholder.configure({
          placeholder:
            "Write in markdown — # heading, **bold**, - list, > quote, ``` code…",
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        Collaboration.configure({ document: provider.doc as any }),
        CollaborationCaret.configure({
          provider,
          user: { name: user.name, color: user.color },
        }),
      ],
      editorProps: {
        attributes: {
          class:
            "prose prose-stone prose-lg max-w-none focus:outline-none min-h-[60vh] " +
            "prose-headings:font-semibold prose-headings:tracking-tight " +
            "prose-pre:bg-stone-900 prose-pre:text-stone-100 " +
            "prose-code:before:content-none prose-code:after:content-none",
        },
      },
    },
    [provider],
  );

  return <EditorContent editor={editor} spellCheck={false} />;
}
