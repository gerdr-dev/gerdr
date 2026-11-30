// A floating box turning into its minimized chip and back (Panes.tsx FloatPane, SessionBrowser.tsx PanelFloat): each
// is moved and scaled onto the other's place while one fades out and the other in. Only transform and opacity change,
// so the page's picture inside the box is not laid out again on every frame.

/** How long the box takes to turn into its chip and back (ms). */
export const MORPH_MS = 220;
export const MORPH = `transform ${MORPH_MS}ms cubic-bezier(0.2, 0, 0, 1), opacity ${MORPH_MS}ms ease-out`;

type Rect = { left: number; top: number; width: number; height: number };

/** The transform (origin top left) that puts what is drawn at `a` onto `b`. */
export function onto(a: Rect, b: Rect) {
  return `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width}, ${b.height / a.height})`;
}

/** An element's rect without the transform it may be animating (a quick back-and-forth catches it mid-way). */
export function bareRect(el: HTMLElement) {
  const was = el.style.transform;
  el.style.transform = "none";
  const r = el.getBoundingClientRect();
  el.style.transform = was;
  return r;
}

/** Jump to `from` with no transition, then transition to `to` ("" = the element's own). */
export function play(el: HTMLElement, from: { transform: string; opacity: string }, to: { transform: string; opacity: string }) {
  el.style.transformOrigin = "0 0";
  el.style.transition = "none";
  el.style.transform = from.transform;
  el.style.opacity = from.opacity;
  void el.offsetWidth; // the start has to be computed, or the browser goes straight to the end
  el.style.transition = MORPH;
  el.style.transform = to.transform;
  el.style.opacity = to.opacity;
}

/** Transition from where it is now to `to`. */
export function glide(el: HTMLElement, to: { transform: string; opacity: string }) {
  el.style.transformOrigin = "0 0";
  el.style.transition = MORPH;
  el.style.transform = to.transform;
  el.style.opacity = to.opacity;
}

/** Where each minimized chip was when clicked (pane / panel key): the box it puts back grows out of it. */
export const growFrom = new Map<string, DOMRect>();
