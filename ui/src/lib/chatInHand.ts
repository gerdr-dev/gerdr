import { useEffect, useState, type RefObject } from "react";

/**
 * Whether a chat drawn outside the panes (the right column's assistant, a chat beside a page, a phone's assistant tab)
 * is the place touched last: pressed in, or the cursor put in it. It is to such a chat what the layout's focus is to a
 * pane: what is said there then counts as read (with the window in front). Being on screen isn't enough, as for a pane
 * of a split without the focus. Nothing said so for them, and their unread dot stayed for good however long the person
 * talked there (the person, 2026-12-24: 「这个绿点点永远去不掉」).
 */
export function useChatInHand(box: RefObject<HTMLElement | null>): boolean {
  const [inHand, setInHand] = useState(false);
  useEffect(() => {
    const at = (e: Event) => setInHand(!!box.current && e.target instanceof Node && box.current.contains(e.target));
    // Mounted with the cursor already in it
    setInHand(!!box.current?.contains(document.activeElement));
    window.addEventListener("pointerdown", at, { capture: true, passive: true });
    window.addEventListener("focusin", at, true);
    return () => {
      window.removeEventListener("pointerdown", at, true);
      window.removeEventListener("focusin", at, true);
    };
  }, [box]);
  return inHand;
}

/** The element is drawn: a panel left by a key stays mounted out of sight, its chat still the last one touched. */
export const inSight = (el: HTMLElement | null) => !!el?.checkVisibility({ visibilityProperty: true });
