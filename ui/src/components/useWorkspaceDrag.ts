import { useLayoutEffect, useRef } from "react";

// The same gesture works on wrapped shortcuts and on the scrolling directory list.
// Keep the buttons in place until release: reflowing a long name can change which row is under the finger.
export function useWorkspaceDrag(move: (from: string, to: string) => void) {
  const cancel = useRef<(() => void) | null>(null);
  const dragged = useRef(false);
  useLayoutEffect(() => () => cancel.current?.(), []);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    cancel.current?.();
    if (!e.isPrimary || e.button !== 0) return;
    dragged.current = false;
    const el = e.currentTarget;
    const list = el.closest<HTMLElement>("[data-dir-list]");
    const box = list ?? el.parentElement!;
    const vertical = !!list;
    const items = Array.from(box.querySelectorAll<HTMLElement>("[data-dir]"));
    const from = items.indexOf(el);
    if (from < 0 || items.length < 2) return;
    const touch = e.pointerType === "touch";
    const { clientX: sx, clientY: sy, pointerId } = e;
    const controller = new AbortController();
    const { signal } = controller;
    let active = false,
      x = sx,
      y = sy,
      to = from,
      frame = 0;
    const scroll = box.scrollTop;
    const bounds = box.getBoundingClientRect();
    const rects = items.map((item) => item.getBoundingClientRect());
    const maxScroll = box.scrollHeight - box.clientHeight;
    const mark = (index: number) => {
      if (to === index) return;
      items[to]?.removeAttribute("data-insert");
      to = index;
      if (to >= 0 && to !== from) items[to].dataset.insert = to < from ? "before" : "after";
    };
    const draw = () => {
      const dy = box.scrollTop - scroll;
      // Keep the dragged button under the pointer, as on the project rail.
      const r = rects[from];
      const dx = vertical ? 0 : Math.max(bounds.left - r.left, Math.min(x - sx, bounds.right - r.right));
      el.style.transform = `translate(${dx}px,${y - sy + dy}px)`;
      if (x < bounds.left - 24 || x > bounds.right + 24 || y < bounds.top - 30 || y > bounds.bottom + 30) return mark(-1);
      let best = Infinity,
        target = from;
      for (const [i, r] of rects.entries()) {
        // Compare rows first, then horizontal distance to the button, regardless of its label width.
        const d = Math.abs(y + dy - r.top - r.height / 2) * bounds.width + Math.max(0, r.left - x, x - r.right);
        if (d < best) {
          best = d;
          target = i;
        }
      }
      mark(target);
    };
    const autoScroll = () => {
      frame = 0;
      const speed = y < bounds.top + 26 ? -5 : y > bounds.bottom - 26 ? 5 : 0;
      if (!speed || to < 0) return;
      const before = box.scrollTop;
      box.scrollTop = Math.min(maxScroll, before + speed);
      if (box.scrollTop !== before) {
        draw();
        frame = requestAnimationFrame(autoScroll);
      }
    };
    const start = () => {
      if (!el.isConnected) return stop();
      try {
        el.setPointerCapture(pointerId);
      } catch {
        return stop();
      }
      active = true;
      dragged.current = true;
      el.dataset.dragging = "";
      if (touch) draw();
    };
    const timer = touch ? window.setTimeout(start, 350) : undefined;
    const finish = (drop: boolean) => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      controller.abort();
      cancel.current = null;
      if (!active) return;
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
      delete el.dataset.dragging;
      el.style.transform = "";
      items[to]?.removeAttribute("data-insert");
      if (drop && to >= 0 && to !== from) move(el.dataset.dir!, items[to].dataset.dir!);
    };
    const stop = () => finish(false);
    cancel.current = stop;
    // Pointer capture doesn't capture touch events. Once the hold wins, keep touchmove
    // off the parent pager as well as blocking native scrolling. Leave touchend and
    // touchcancel alone so the pager can clear the touch it saw start.
    el.addEventListener(
      "touchmove",
      (ev) => {
        if (!active) return;
        ev.stopPropagation();
        if (ev.cancelable) ev.preventDefault();
      },
      { capture: true, passive: false, signal },
    );
    window.addEventListener(
      "pointermove",
      (ev) => {
        if (ev.pointerId !== pointerId) return;
        x = ev.clientX;
        y = ev.clientY;
        if (!active) {
          if (Math.hypot(x - sx, y - sy) < 7) return;
          if (touch) return stop();
          start();
          if (!active) return;
        }
        draw();
        if (vertical && !frame) frame = requestAnimationFrame(autoScroll);
      },
      { signal },
    );
    window.addEventListener(
      "pointerup",
      (ev) => {
        if (ev.pointerId === pointerId) finish(true);
      },
      { signal },
    );
    window.addEventListener(
      "pointercancel",
      (ev) => {
        if (ev.pointerId === pointerId) stop();
      },
      { signal },
    );
    window.addEventListener("pointerdown", stop, { capture: true, signal });
    window.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          stop();
        }
      },
      { capture: true, signal },
    );
    window.addEventListener("blur", stop, { signal });
    window.addEventListener("resize", stop, { signal });
  };
  // Touch can dispatch a delayed click after release. The next real press resets the guard.
  const suppressDragClick = (e: React.MouseEvent) => {
    if (dragged.current && e.detail) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  return { onPointerDown, onClickCapture: suppressDragClick, onDoubleClickCapture: suppressDragClick };
}
