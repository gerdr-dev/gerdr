import { createContext, useContext } from "react";
import { PanelPage } from "@/components/PanelPane";
import { showPanelChat, setSlot } from "@/lib/actions";
import { openBeside, useAssistantBeside } from "@/lib/compose";
import { t } from "@/lib/i18n";
import { currentSpace } from "@/lib/layout";
import { usePanelInfo, usePanels } from "@/lib/panels";
import { pagePiece, useShownPiece } from "@/lib/shownPieces";
import { get, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { CodeSideContext, ListBoxContext, PanelKeyContext, usePanelVisible } from "./visible";

// Other panels' pages in a panel's own code: a screen is written as code (the panel's layout.tsx), and what other panels
// offer is put in it as components. Before (2026-12-08 – 12-10) a screen made of other panels' parts was a JSON
// "compose" in ui.json, drawn by Gerdr; every new arrangement needed a new key, and two days later it was a layout
// language harder to write than JSX (the person, 2026-12-10: "现在 json 那么复杂，反而不如直接写 jsx 了"). Code holds the
// structure; what a person changes by hand as they work (a height, folded, the page a part is on) is state, kept in
// the layout's slots, never in the code. docs/dev/COMPOSE.md.

/** A panel reference in code → its key ("content" in project p → "p/content"; a key stays as it is). */
export const panelRef = (ref: string, space: string) => (ref.includes("/") ? ref : `${space}/${ref}`);

/**
 * Shown regardless of the panel that renders it: true inside a region Gerdr draws on screen for a panel that isn't the
 * one shown itself (the panel whose screen is another's, lib/compose.ts): its root is mounted out of sight.
 */
export const RegionShownContext = createContext(false);

/** The key a piece's state is kept under in the layout's slots: the panel whose code draws it, and its id there. */
export function useSlotId(id: string): string {
  const host = useContext(PanelKeyContext) ?? currentSpace(get().layout);
  return `${host}#${id}`;
}

/**
 * Panel `panel`'s page at `path` (one of its parts, or any page of it), drawn in this box and
 * laid out by its width (the page sees core usePanelPane() = { place: "side" }). What the page does inside (moving
 * to another page) is kept per place, `id` (default: panel and path), so it comes back where it was. A conversation it
 * asks for opens on the right, beside a pane of that panel.
 */
export function PanelPart({ panel, path, id, className }: { panel: string; path?: string; id?: string; className?: string }) {
  const space = useStore((s) => currentSpace(s.layout));
  const key = panelRef(panel, space);
  const sid = useSlotId(id ?? `${panel}${path ?? "/"}`);
  const at = useStore((s) => s.layout.slots?.[sid]?.path);
  // Drawn: the panes its page opened have their way back here (lib/shownPieces.ts). A Section says so too, folded
  const page = pagePiece(key, path);
  useShownPiece(page);
  const info = usePanelInfo(key);
  const beside = useAssistantBeside(key);
  const region = useContext(RegionShownContext);
  const visible = usePanelVisible();
  // In the list's box Gerdr keeps the list's margins round it: the page leaves out its own (PanelPlace.inList)
  const inList = useContext(ListBoxContext) || useContext(CodeSideContext);
  const where = at ?? path;
  return (
    <div className={cn("min-h-0", className)}>
      {info ? (
        <PanelPage
          inList={inList}
          panel={key}
          id={sid}
          place="side"
          path={where}
          onScreen={region || visible}
          // A part is a list's width: the conversation its page asks for opens on the right, with the page
          onChat={(s, how) => s && (beside && how === "open" ? openBeside(s, key) : showPanelChat(key, s, where))}
          onPath={(to) => setSlot(sid, { path: to })}
          // What it opens is reached through this page while one is drawn, for the lists (lib/shownPieces.ts)
          from={page}
        />
      ) : (
        <PanelMissing panel={key} name={panel} />
      )}
    </div>
  );
}

/** In place of a panel that isn't in its project. Nothing until the project's panels are fetched: it may well be there. */
export function PanelMissing({ panel, name = panel }: { panel: string; name?: string }) {
  const { loaded } = usePanels(panel.split("/")[0] || "default");
  return loaded ? <p className="px-3 py-4 text-[12px] text-muted-foreground">{t("composeBlocks.missing", { name: name })}</p> : null;
}
