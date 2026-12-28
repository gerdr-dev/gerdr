import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Where each was scrolled to, by `at` (this window's memory, as back / forward are: lib/actions/nav.ts). */
const saved = new Map<string, number>();
/** `at` is opened anew rather than come back to: from its top */
export const forgetScroll = (at: string) => void saved.delete(at);

/**
 * A scrolling box that comes back where it was: a task folder's file after back / forward, its list after a file on a
 * narrow box (docs/dev/OWNERSHIP.md rule 8). Panel pages get the same from ScrollKeep (internal/uisite/routes.go),
 * which goes by routes; this has none. Give it `at` as its key too, so each thing shown has its own box.
 */
export function KeptScroll({ at, className, children }: { at: string; className: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const to = saved.get(at) ?? 0;
    // What it shows loads after it mounts (a file's text): put back as soon as it is tall enough, for 2 s at most
    let putting = to > 0;
    const until = Date.now() + 2000;
    let frame = 0;
    const tick = () => {
      if (!putting) return;
      el.scrollTop = to;
      if (Math.abs(el.scrollTop - to) <= 1 || Date.now() > until) putting = false;
      else frame = requestAnimationFrame(tick);
    };
    tick();
    const onScroll = () => void (putting || saved.set(at, el.scrollTop));
    // The person scrolling or clicking meanwhile wins
    const mine = () => void (putting = false);
    const by = ["wheel", "touchstart", "keydown", "pointerdown"];
    el.addEventListener("scroll", onScroll);
    by.forEach((e) => el.addEventListener(e, mine, { passive: true }));
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
      by.forEach((e) => el.removeEventListener(e, mine));
    };
  }, [at]);
  return (
    <div ref={box} className={className}>
      {children}
    </div>
  );
}
