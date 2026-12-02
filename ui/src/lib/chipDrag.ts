import { useRef, useState } from "react";
import type React from "react";

/**
 * Where a minimized browser's chip sits, in px from its container's right / top edge (the default corner is the top
 * right, so the right edge is what it keeps to when the window is resized). Kept with the pane (layout.FloatBox.chip,
 * a panel's column) so it comes back there the next time.
 */
export type ChipSpot = { r: number; t: number };

// how far (px) the pointer goes before a press on the chip is a drag and not a click
const DRAG_FROM = 4;

/** The chip's place as CSS, kept inside its container when that got smaller than where it was dropped. */
export function chipStyle(s: ChipSpot): React.CSSProperties {
  return { right: `max(0px, min(${s.r}px, 100% - 3rem))`, top: `max(0px, min(${s.t}px, 100% - 2rem))`, left: "auto" };
}

/**
 * A chip the user can drag anywhere in its container (asked for: the corner covered things there). A press that
 * doesn't move is still a click (the chip restores its browser); one that moved drops the chip there and eats the
 * click. style: the shift to draw it with while dragged, before the drop is saved.
 */
export function useChipDrag(onDrop: (s: ChipSpot) => void) {
  const [live, setLive] = useState<{ dx: number; dy: number }>();
  const moved = useRef(false);
  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    // the area it moves in: its positioned parent, past a row of chips it is drawn in (data-chip-row) while it sits in
    // the corner with others
    let box = el.offsetParent as HTMLElement | null;
    if (box?.hasAttribute("data-chip-row")) box = box.offsetParent as HTMLElement | null;
    const room = box?.getBoundingClientRect();
    if (!room) return;
    const r0 = el.getBoundingClientRect();
    const x0 = e.clientX,
      y0 = e.clientY;
    moved.current = false;
    let at: ChipSpot | undefined;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0,
        dy = ev.clientY - y0;
      if (!moved.current && Math.hypot(dx, dy) < DRAG_FROM) return;
      if (!moved.current) {
        moved.current = true;
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
      }
      const r = Math.min(Math.max(0, room.right - r0.right - dx), room.width - r0.width);
      const t = Math.min(Math.max(0, r0.top - room.top + dy), room.height - r0.height);
      at = { r: Math.round(r), t: Math.round(t) };
      // shown as a shift from where it is, so a chip in a row of them follows the pointer without leaving it
      setLive({ dx: room.right - r0.right - at.r, dy: at.t - (r0.top - room.top) });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (at) onDrop(at);
      setLive(undefined);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  // the click that ends a drag
  const onClickCapture = (e: React.MouseEvent) => {
    if (!moved.current) return;
    moved.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  const style: React.CSSProperties | undefined = live && { transform: `translate(${live.dx}px, ${live.dy}px)`, transition: "none" };
  return { style, onPointerDown, onClickCapture };
}
