import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/lib/i18n";
import { insertComposerText } from "@/lib/composerText";

/**
 * Something dragged onto a conversation (or the new-conversation page) goes into its composer, as if copied and pasted
 * there: a panel's row says what with `dataTransfer.setData("application/x-gerdr-text", …)` (a page of the 内容 panel:
 * its file's path). Anywhere on the conversation, as files are taken (the chat's own drop); a type of its own, so
 * other drags of text keep the browser's behaviour. Gerdr's, not @gerdr/chat's: one listener for every place a
 * composer is drawn, and panels are in this same document.
 */
export const COMPOSER_TEXT = "application/x-gerdr-text";

/** The composer a drop at `el` goes to, and the area that takes it. Not a whole pane: a page with a box in it isn't a chat. */
function targetOf(el: EventTarget | null) {
  const area = (el as Element | null)?.closest?.<HTMLElement>("[data-gerdr-chat], [data-composer-scope]");
  const box = area?.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
  return area && box ? { area, box } : undefined;
}

function put(box: HTMLTextAreaElement, text: string) {
  const { value: v, selectionStart: a, selectionEnd: b } = box;
  const s = (a > 0 && !/\s/.test(v[a - 1]) ? " " : "") + text + (/\s/.test(v[b] ?? "") ? "" : " ");
  box.focus({ preventScroll: true });
  // As typed, so ⌘Z takes it out again
  if (!document.execCommand("insertText", false, s)) insertComposerText(box.dataset.composer!, s);
}

export function ComposerDrop() {
  const [area, setArea] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // On the way up, after the page's own rows: a drop one of them takes (sorting a list) is theirs
    const at = (e: DragEvent) => (!e.defaultPrevented && e.dataTransfer?.types.includes(COMPOSER_TEXT) ? targetOf(e.target) : undefined);
    const over = (e: DragEvent) => {
      const to = at(e);
      setArea(to?.area ?? null);
      if (!to) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
    };
    const drop = (e: DragEvent) => {
      const to = at(e);
      setArea(null);
      if (!to) return;
      e.preventDefault();
      const text = e.dataTransfer!.getData(COMPOSER_TEXT);
      if (text) put(to.box, text);
    };
    const end = () => setArea(null);
    // Out of the window: no dragover follows to clear it
    const leave = (e: DragEvent) => !e.relatedTarget && end();
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", end);
    window.addEventListener("dragleave", leave);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", end);
      window.removeEventListener("dragleave", leave);
    };
  }, []);
  if (!area) return null;
  const r = area.getBoundingClientRect();
  return createPortal(
    <div
      className="pointer-events-none fixed z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-brand/60 bg-background/80 text-sm text-foreground"
      style={{ left: r.left + 8, top: r.top + 8, width: r.width - 16, height: r.height - 16 }}
    >
      {t("composerDrop.release")}
    </div>,
    document.body,
  );
}
