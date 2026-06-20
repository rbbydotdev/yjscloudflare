import { useEffect, useRef, useState, type RefObject } from "react";
import type { User } from "./identity";

// Live multiplayer mouse pointers, carried by the SAME Yjs awareness that powers
// the text carets — no new transport, no new server. The local pointer is
// published (throttled to one frame) as a `pointer` field on our awareness
// state; remote pointers are read back and drawn as floating cursors.
//
// Animation follows the Liveblocks "how to animate multiplayer cursors" piece:
// network updates arrive sparse + jittery (throttled, + latency), so rendering
// only on update looks robotic. We decouple render from network with a SPRING —
// each frame the cursor accelerates toward the latest target and carries
// momentum, giving organic, responsive motion (their recommended approach).
// Transforms are written imperatively in the rAF loop, off React's render path,
// so movement never triggers a re-render.

interface Identity {
  clientId: number;
  name: string;
  color: string;
}
interface Cursor extends Identity {
  tx: number;
  ty: number; // target (latest from network)
  x: number;
  y: number; // rendered (interpolated)
  vx: number;
  vy: number; // velocity
  el: HTMLDivElement | null;
}

// Spring tuning: stiffness = pull toward target, damping = momentum retained.
// A touch of overshoot reads as "alive" without jitter.
const STIFFNESS = 0.16;
const DAMPING = 0.76;

export function LiveCursors({
  awareness,
  containerRef,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  awareness: any;
  containerRef: RefObject<HTMLElement | null>;
}) {
  const [ids, setIds] = useState<Identity[]>([]);
  const cursors = useRef<Map<number, Cursor>>(new Map());

  // publish local pointer (only the active tab broadcasts)
  useEffect(() => {
    const el = containerRef.current;
    if (!awareness || !el) return;
    let raf = 0;
    let pending: { x: number; y: number } | null = null;
    const flush = () => {
      raf = 0;
      if (pending) awareness.setLocalStateField("pointer", pending);
    };
    const onMove = (e: MouseEvent) => {
      if (document.hidden) return;
      const r = el.getBoundingClientRect();
      pending = { x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) };
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const clear = () => awareness.setLocalStateField("pointer", null);
    el.addEventListener("mousemove", onMove);
    el.addEventListener("mouseleave", clear);
    window.addEventListener("blur", clear);
    return () => {
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", clear);
      window.removeEventListener("blur", clear);
      if (raf) cancelAnimationFrame(raf);
      clear();
    };
  }, [awareness, containerRef]);

  // sync remote targets + identities from awareness (positions go to the ref,
  // not state — only add/remove of a cursor re-renders)
  useEffect(() => {
    if (!awareness) return;
    const update = () => {
      const seen = new Set<number>();
      let rosterChanged = false;
      awareness
        .getStates()
        .forEach((state: { user?: User; pointer?: { x: number; y: number } | null }, clientId: number) => {
          if (clientId === awareness.clientID) return;
          const p = state?.pointer;
          const u = state?.user;
          if (!p || !u?.name) return;
          seen.add(clientId);
          const existing = cursors.current.get(clientId);
          if (!existing) {
            // spawn already at its real position (no fly-in from 0,0)
            cursors.current.set(clientId, {
              clientId,
              name: u.name,
              color: u.color,
              tx: p.x,
              ty: p.y,
              x: p.x,
              y: p.y,
              vx: 0,
              vy: 0,
              el: null,
            });
            rosterChanged = true;
          } else {
            existing.tx = p.x;
            existing.ty = p.y;
            if (existing.name !== u.name || existing.color !== u.color) {
              existing.name = u.name;
              existing.color = u.color;
              rosterChanged = true;
            }
          }
        });
      for (const id of [...cursors.current.keys()]) {
        if (!seen.has(id)) {
          cursors.current.delete(id);
          rosterChanged = true;
        }
      }
      if (rosterChanged) {
        setIds(
          [...cursors.current.values()].map((c) => ({ clientId: c.clientId, name: c.name, color: c.color })),
        );
      }
    };
    awareness.on("change", update);
    update();
    return () => awareness.off("change", update);
  }, [awareness]);

  // spring loop — runs only while cursors are present
  useEffect(() => {
    if (ids.length === 0) return;
    let raf = 0;
    const tick = () => {
      cursors.current.forEach((c) => {
        c.vx = (c.vx + (c.tx - c.x) * STIFFNESS) * DAMPING;
        c.vy = (c.vy + (c.ty - c.y) * STIFFNESS) * DAMPING;
        // settle: snap when essentially arrived, to kill sub-pixel jitter
        if (Math.abs(c.tx - c.x) < 0.1 && Math.abs(c.vx) < 0.1) {
          c.x = c.tx;
          c.vx = 0;
        } else c.x += c.vx;
        if (Math.abs(c.ty - c.y) < 0.1 && Math.abs(c.vy) < 0.1) {
          c.y = c.ty;
          c.vy = 0;
        } else c.y += c.vy;
        if (c.el) c.el.style.transform = `translate(${c.x}px, ${c.y}px)`;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ids.length]);

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl">
      {ids.map((c) => (
        <Pointer
          key={c.clientId}
          name={c.name}
          color={c.color}
          register={(el) => {
            const cur = cursors.current.get(c.clientId);
            if (!cur) return;
            cur.el = el;
            if (el) el.style.transform = `translate(${cur.x}px, ${cur.y}px)`;
          }}
        />
      ))}
    </div>
  );
}

function Pointer({
  name,
  color,
  register,
}: {
  name: string;
  color: string;
  register: (el: HTMLDivElement | null) => void;
}) {
  return (
    <div ref={register} data-cursor-name={name} className="absolute left-0 top-0 will-change-transform">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" style={{ filter: "drop-shadow(0 1px 1.5px rgba(0,0,0,.25))" }}>
        <path d="M4 2 L20 10 L12.5 12.5 L9.5 20 Z" fill={color} stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
      <span
        className="absolute left-[14px] top-[16px] whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium text-white shadow-sm"
        style={{ backgroundColor: color }}
      >
        {name}
      </span>
    </div>
  );
}
