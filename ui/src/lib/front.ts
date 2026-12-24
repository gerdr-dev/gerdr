// Whether this window is in front (shown and focused) and someone is using it, as a hook. Unread and the inbox are
// shared by every device (store.ts unreadSync, lib/inbox.ts), so a session counts as read only when someone actually
// looks: a focused pane in a window behind others, on a phone in a pocket, or in a window left open on a desk while
// its user is away on the phone, must not clear what another device just marked unread.
import { useSyncExternalStore } from "react";

/** No key, click, scroll or pointer move for this long: nobody is at this window. */
const IDLE_MS = 3 * 60_000;

let lastInput = Date.now();
let idle = false;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());

function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idle = true;
    tell();
  }, IDLE_MS);
}

function onInput() {
  const now = Date.now();
  // Pointer moves come many a second: re-arming once a second is plenty
  if (!idle && now - lastInput < 1000) return;
  lastInput = now;
  if (idle) {
    idle = false;
    tell();
  }
  armIdle();
}

if (typeof window !== "undefined") {
  for (const ev of ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"]) window.addEventListener(ev, onInput, { capture: true, passive: true });
  // Coming back to the window counts as being there
  window.addEventListener("focus", onInput);
  // In the phone Apps the page keeps its focus while in the background, so coming back shows only here. Without it the
  // page a notification opened, minutes after the last touch, still took its person for away: the card about the very
  // conversation on screen came up over it and stayed
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && onInput());
  armIdle();
}

/**
 * document.hasFocus(), but true in the iOS App: its web view has no focus until a finger has been on the page, though
 * the page is all there is on the screen. The conversation the App opened on counted as looked at by nobody.
 */
export const windowFocused = () => "gerdrIOS" in window || document.hasFocus();

export const windowInFront = () => document.visibilityState === "visible" && windowFocused() && !idle && Date.now() - lastInput < IDLE_MS;

function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("focus", cb);
  window.addEventListener("blur", cb);
  document.addEventListener("visibilitychange", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("focus", cb);
    window.removeEventListener("blur", cb);
    document.removeEventListener("visibilitychange", cb);
  };
}

export const useWindowInFront = () => useSyncExternalStore(subscribe, windowInFront);
