import { useRef } from "react";
import { PAST_LIMIT } from "@/lib/chipPull";
import { cn } from "@/lib/utils";

// The chip's edges and corners, a little outside it too so they're easy to catch on a chip 32px tall. Its middle keeps
// moving it (useChipDrag) and a click there still opens it.
const EDGES: { l?: boolean; r?: boolean; t?: boolean; b?: boolean; cls: string }[] = [
  { l: true, cls: "inset-y-1.5 -left-1 w-2.5 cursor-ew-resize" },
  { r: true, cls: "inset-y-1.5 -right-1 w-2.5 cursor-ew-resize" },
  { t: true, cls: "inset-x-3 -top-1 h-2 cursor-ns-resize" },
  { b: true, cls: "inset-x-3 -bottom-1 h-2 cursor-ns-resize" },
  { l: true, t: true, cls: "-left-1 -top-1 size-3 cursor-nwse-resize" },
  { r: true, b: true, cls: "-right-1 -bottom-1 size-3 cursor-nwse-resize" },
  { r: true, t: true, cls: "-right-1 -top-1 size-3 cursor-nesw-resize" },
  { l: true, b: true, cls: "-left-1 -bottom-1 size-3 cursor-nesw-resize" },
];

/** The chip's edge or corner pulled: the box's sides across from it stay where the chip's were. */
export type PullEdge = { l?: boolean; r?: boolean; t?: boolean; b?: boolean };

/**
 * A minimized browser's chip held by an edge or corner: the chip's half of the one gesture lib/chipPull.ts describes
 * (shrinking the box into the chip, played the other way, and on into any shape). Each move reports the pulled rect
 * (from the chip's sides across from the edge held, to the pointer), the area the box is laid out in, whether it is
 * out past PAST_LIMIT yet (the distance a box is pulled past its smallest size to turn into the chip, so the two
 * directions mirror each other); the caller decides what it is (onMove) and keeps it when let go (onEnd).
 * Drawn inside the chip (a positioned element); the gesture outlives the chip, which unmounts once the box is out.
 */
export function ChipGrow({
  onMove,
  onEnd,
}: {
  onMove: (pulled: DOMRect, room: DOMRect, edge: PullEdge, out: boolean, chip: DOMRect) => void;
  onEnd: () => void;
}) {
  // a pull that moved eats the click it ends with (the chip's own click opens it too)
  const pulled = useRef(false);
  const press = (e: React.PointerEvent<HTMLElement>, g: (typeof EDGES)[number]) => {
    if (e.button !== 0) return;
    // not the chip's own drag (a move)
    e.stopPropagation();
    e.preventDefault();
    const el = e.currentTarget.parentElement as HTMLElement;
    const chip = el.getBoundingClientRect();
    // the area the box is laid out in: the chip's positioned parent, past a row of chips it sits in (as useChipDrag)
    let box = el.offsetParent as HTMLElement | null;
    if (box?.hasAttribute("data-chip-row")) box = box.offsetParent as HTMLElement | null;
    const room = box?.getBoundingClientRect();
    if (!room) return;
    const x0 = e.clientX,
      y0 = e.clientY;
    const cursor = getComputedStyle(e.currentTarget).cursor;
    pulled.current = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0,
        dy = ev.clientY - y0;
      // outward only
      const gx = g.r ? Math.max(0, dx) : g.l ? Math.max(0, -dx) : 0;
      const gy = g.b ? Math.max(0, dy) : g.t ? Math.max(0, -dy) : 0;
      if (!pulled.current && Math.hypot(gx, gy) < 4) return;
      if (!pulled.current) {
        pulled.current = true;
        document.body.style.cursor = cursor;
        document.body.style.userSelect = "none";
      }
      const r = new DOMRect(g.l ? chip.left - gx : chip.left, g.t ? chip.top - gy : chip.top, chip.width + gx, chip.height + gy);
      onMove(r, room, g, Math.max(gx, gy) >= PAST_LIMIT, chip);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (pulled.current) onEnd();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const onClick = (e: React.MouseEvent) => {
    if (!pulled.current) return;
    pulled.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      {EDGES.map((g, i) => (
        <span key={i} aria-hidden className={cn("absolute z-10 touch-none", g.cls)} onPointerDown={(e) => press(e, g)} onClick={onClick} />
      ))}
    </>
  );
}
