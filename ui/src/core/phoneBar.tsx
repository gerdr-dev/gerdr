import { useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePhone } from "@/lib/phone";
import { PanelKeyContext, PanelPaneContext } from "./visible";

/**
 * A panel's own content in Gerdr's phone top bar. On a phone a panel sits under a 44px bar holding only ☰ (and the
 * page / assistant switch when there is one), and a panel's own header went below it: two strips on top before any
 * of the page, half a phone screen on the content panel (user report). `<PhoneBar>` puts its children in that bar,
 * right of ☰, through a portal (so they keep the panel's own contexts: its router, its state); anywhere without
 * that bar (a wider window, outside a panel) they render where they are, so a panel writes its header once.
 */

const slots = new Map<string, HTMLElement>(); // panel key → the bar's slot element, while WorkView's phone bar is up
const filled = new Map<string, number>(); // panel key → how many <PhoneBar>s are in its slot
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));

/** WorkView's phone bar: the element for `key`'s content (null on unmount). */
export function setPhoneBarSlot(key: string, el: HTMLElement | null) {
  if (el) slots.set(key, el);
  else slots.delete(key);
  emit();
}

/** Whether panel `key` has put something in its bar (WorkView moves its own switch aside then). */
export function usePhoneBarFilled(key: string | null | undefined): boolean {
  return useSyncExternalStore(subscribe, () => !!key && (filled.get(key) ?? 0) > 0);
}

/**
 * Children in Gerdr's phone top bar when the panel is shown under one, else rendered in place. A panel's page in a
 * pane or a section of another panel's screen (usePanelPane) isn't under that bar: its own screen's bar (kept mounted, hidden)
 * would take the header out of sight. On a phone it gets a strip shaped like the bar instead, so a header written for
 * the bar (flex-1 to fill its row) lays out the same: in place it filled the page's height and the title sat halfway
 * down an empty screen (the person, the 内容 panel opened full screen from a chip in the drawer, 2026-12-09).
 */
export function PhoneBar({ children }: { children: ReactNode }) {
  const key = useContext(PanelKeyContext);
  const pane = useContext(PanelPaneContext);
  const phone = usePhone();
  const slot = useSyncExternalStore(subscribe, () => (key && !pane ? slots.get(key) : undefined));
  useEffect(() => {
    if (!key || !slot) return;
    filled.set(key, (filled.get(key) ?? 0) + 1);
    emit();
    return () => {
      filled.set(key, (filled.get(key) ?? 1) - 1);
      emit();
    };
  }, [key, slot]);
  if (slot) return createPortal(children, slot);
  if (pane && phone) return <div className="flex h-11 shrink-0 items-center gap-1 border-b px-1.5">{children}</div>;
  return <>{children}</>;
}
