import { Bot, ChevronRight, Globe, Maximize2, Minimize2, MoreHorizontal, PanelRight, PanelRightClose, X } from "lucide-react";
import { Children, createContext, isValidElement, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PanelIcon } from "@/components/PanelIcon";
import { PanelPage } from "@/components/PanelPane";
import { AssistantMenu, AssistantNewChat, PanelAssistant } from "@/components/WorkView";
import { usePaneHeadHeight, useWindowDragAtTop } from "@/components/Panes";
import { startColResize, COL_EDGE } from "@/components/SidebarChrome";
import { startOpenDrag } from "@/components/TabDrag";
import { blockPane, openAssistant, openFromBlock, panelAway, panelHome, placeLeaf, setSlot, showPanelChat, useBrowserTabs, type PaneSpot } from "@/lib/actions";
import { countRightCol, panelRef, setBesideAssistant, setRegionSlot, toggleRightColumn, useScreenHost } from "@/lib/compose";
import { t } from "@/lib/i18n";
import { BLOCK_SCROLLER, SCROLL_GUTTER } from "@/lib/gutter";
import { IS_MAC } from "@/lib/keys";
import { currentSpace, type SlotState } from "@/lib/layout";
import { dropStep, enterEdit, piecesIn, recordEdit, startEditDrag, useEditMark, useLayoutEdit, type EditDrop, type Piece } from "@/lib/layoutEdit";
import { pagePiece, useShownPiece } from "@/lib/shownPieces";
import { LOOKED_ATTR, frontLeaf, useLooked } from "@/lib/looked";
import { usePanelInfo, usePanels } from "@/lib/panels";
import { usePhone } from "@/lib/phone";
import { codeShown, get, hostsCode, panelKeyOn, set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { PageBrowser } from "./SessionBrowser";
import { RegionShownContext, PanelMissing, PanelPart, useSlotId } from "./parts";
import { PortalContext } from "./portal";
import { CodeSideContext, ListBoxContext, PanelKeyContext, PanelPaneContext, SCREEN_MOUNT } from "./visible";

// The pieces a panel's code lays a screen out with, other panels' pages among them (core PanelPart): a Section (a
// block with a header: fold it, drag the header onto a split, resize it by the line above it), Tiles (small entries
// several to a row, each opening a page in the main area), an Assistant, a Browser; and the regions Gerdr gives a screen
// for them: UnderList (under the sidebar's list), RightColumn (beside the panes), Stack (a column of sections anywhere).
//
// The structure is the code; what a person changes by hand as they work (a section's height, folded, the page a part is
// on, a browser's page) is state in the layout's slots (useSlotId), the same on every device, never written into the
// code. Changing the structure is the panel's agent's job: edit mode (Alt held, lib/layoutEdit.ts) turns the person's
// drags into instructions for it. docs/dev/COMPOSE.md.

const MIN_H = 96;
const MIN_W = 200;
export const DEFAULT_HEIGHT = 300;
const ROW_EDGE = COL_EDGE.replace("cursor-col-resize", "cursor-row-resize");
/** The key that holds edit mode, as it is printed on the keyboard */
const ALT = IS_MAC ? "⌃⌥" : "Ctrl+Alt";
// Edit mode's buttons on a piece: solid and high-contrast, seen at a glance over any page (grey outlined ones were missed)
const EDIT_BTN = "absolute flex size-5 items-center justify-center rounded-full bg-foreground text-background shadow-md ring-2 ring-background";
const TILE_BTN = EDIT_BTN.replace("size-5", "size-4");

/** Inside the phone drawer's row (UnderList / RightColumn on a phone): pieces are chips that open full screen. */
const DrawerContext = createContext(false);

/**
 * A column of sections (Stack, UnderList, RightColumn). fill: the sections share its height in proportion to theirs
 * (a column of its own); else each is as tall as it is, under the list, the first one growing into the list. Seams:
 * the sections with a line above them to drag (an open one above). head: the first one's id, open or folded.
 */
type StackInfo = {
  /** how the code calls it (RightColumn, UnderList, Stack id="x"), and whose code draws it */
  name: string;
  host: string;
  fill: boolean;
  /** the right column: its first section's header is in the window's top row */
  top: boolean;
  live: Record<string, number> | null;
  seams: Set<string>;
  /** the first section, open or folded: in the right column its header is the top row, with the button to hide it */
  head: string | null;
  seam: (e: React.PointerEvent, id: string) => void;
  /** a section came, went, folded or unfolded: the seams are worked out again */
  changed: () => void;
};
const StackContext = createContext<StackInfo | null>(null);

/** A long press starts edit mode on a touch screen (no Alt there); the finger moving away first is a drag instead. */
function pressToEdit(e: React.PointerEvent, press: { current: ReturnType<typeof setTimeout> | undefined }) {
  if (e.pointerType !== "touch") return;
  clearTimeout(press.current);
  const x0 = e.clientX;
  const y0 = e.clientY;
  const stop = () => (clearTimeout(press.current), window.removeEventListener("pointermove", far, true), window.removeEventListener("pointerup", stop, true));
  const far = (ev: PointerEvent) => Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8 && stop();
  window.addEventListener("pointermove", far, true);
  window.addEventListener("pointerup", stop, true);
  press.current = setTimeout(() => (stop(), enterEdit(true)), 500);
}

/**
 * A header's inset round its row, from the sidebar column's edges whatever it sits in: 6px each side and the scrollbar's
 * gutter (lib/gutter.ts), as the list's rows sit in its scroller. Under the list (UnderList) it sits on the column itself;
 * in a panel's own list (CodeView's sidebar: a Stack of sections, the 内容 panel's) it sits inside the list's scroller,
 * which already pads 6px each side and keeps the gutter, so it adds nothing. With the same padding in both, a
 * 内容 header there stood 6px right of the rows and its + 10px left of the button above (the person, 2026-12-11: "是改
 * 的同一个组件吗？为什么在内容面板里面看到的内容列表不一样呢？").
 */
const listInset = (inList: boolean) => (inList ? "overflow-hidden" : cn("px-1.5", SCROLL_GUTTER));
/** A button on a block's header row: a bot row's (core BotGroup), 20px, its icon where the list's +s have theirs. */
const ROW_BTN = "flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground";

/** Whether drop `d` is in region `stack`. */
const inStack = (d: EditDrop, stack: StackInfo | null): d is Extract<EditDrop, { host: string }> =>
  !!d && !!stack && "host" in d && d.host === stack.host && d.region === stack.name;

/**
 * The region element pieces go in: a column. `name`: how the code calls it (RightColumn, UnderList, Stack id="side"),
 * for edit mode's instructions. In edit mode it ends in a place to drop.
 */
function Region({ name, fill, top, className, children }: { name: string; fill: boolean; top?: boolean; className?: string; children: ReactNode }) {
  const host = useContext(PanelKeyContext) ?? "";
  const ref = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<Record<string, number> | null>(null);
  const [order, setOrder] = useState<{ seams: Set<string>; head: string | null }>({ seams: new Set(), head: null });
  const [tick, setTick] = useState(0);
  const { on } = useLayoutEdit();
  // Which sections get a seam, from the order they are drawn in: a fill column's first open one has nothing above it
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const secs = piecesIn(el).filter((x) => x.dataset.piece === "section");
    const open = secs.filter((x) => x.dataset.flat === undefined);
    const seams = new Set(open.filter((_, i) => !fill || i > 0).map((x) => x.dataset.id!));
    const head = secs[0]?.dataset.id ?? null;
    setOrder((o) => (o.head === head && o.seams.size === seams.size && [...seams].every((x) => o.seams.has(x)) ? o : { seams, head }));
  }, [tick, fill]);
  const info = useMemo<StackInfo>(
    () => ({
      name,
      host,
      fill,
      top: !!top,
      live,
      seams: order.seams,
      head: order.head,
      changed: () => setTick((n) => n + 1),
      seam: (e, id) => {
        const el = ref.current;
        if (e.button !== 0 || !el) return;
        const secs = piecesIn(el).filter((x) => x.dataset.piece === "section");
        const open = secs.filter((x) => x.dataset.flat === undefined);
        const now: Record<string, number> = {};
        for (const x of open) now[x.dataset.id!] = Math.round(x.getBoundingClientRect().height);
        const i = open.findIndex((x) => x.dataset.id === id);
        if (i < 0) return;
        const above = i > 0 ? open[i - 1].dataset.id! : null;
        if (fill && !above) return;
        // Under the list, the first one grows into the list, up to the 70% the region may take (Gerdr's slot)
        const box = el.parentElement;
        const room = box?.parentElement ? Math.max(0, Math.round(box.parentElement.clientHeight * 0.7 - box.clientHeight)) : 0;
        const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
        const heights = (d: number) => {
          const next = { ...now };
          if (above) {
            // The line follows the finger: the one above gets taller by what the one below loses. In a fill column
            // the heights are shares of it, taken from what each shows, so moving two of them moves nothing else
            const dd = clamp(d, MIN_H - now[above], now[id] - MIN_H);
            next[above] = now[above] + dd;
            next[id] = now[id] - dd;
          } else next[id] = now[id] + clamp(-d, MIN_H - now[id], room);
          return next;
        };
        startColResize(
          e,
          (d) => setLive(heights(d)),
          "y",
          (d) => {
            setLive(null);
            const next = heights(d);
            if (Object.keys(next).every((k) => next[k] === now[k])) return;
            // Every open one as it shows: what was squeezed to fit is kept at the height it had
            for (const [k, v] of Object.entries(next)) setSlot(`${host}#${k}`, { height: v });
          },
        );
      },
    }),
    [name, fill, top, live, order, host],
  );
  return (
    <StackContext.Provider value={info}>
      <div
        ref={ref}
        data-region={name}
        data-host={host}
        className={cn("flex min-h-0 flex-col", fill && "flex-1 [&>[data-piece]:first-child]:border-t-0", className)}
      >
        {children}
        <Pending before={null} dock={null} />
        {on && <DropEnd grow={fill} />}
      </div>
    </StackContext.Provider>
  );
}

/** Edit mode: the end of a region, where something dropped after its last piece goes (and a target when it is empty). */
function DropEnd({ grow }: { grow?: boolean }) {
  const { drop } = useLayoutEdit();
  const stack = useContext(StackContext);
  const here = inStack(drop, stack) && drop.before === null && !drop.dock;
  return (
    <div data-drop-end className={cn("flex shrink-0", EDIT_INSET, grow ? "min-h-24 flex-1" : "h-14")}>
      <div className={cn("flex flex-1 items-center justify-center border-dashed text-[12px] text-muted-foreground", EDIT_FRAME, here && DROP_ON)}>
        {t("composeBlocks.dropHere")}
      </div>
    </div>
  );
}

/** A column of sections anywhere in a page (a CodeView's sidebar, a page's side): they share its height. */
export function Stack({ id, className, children }: { id?: string; className?: string; children: ReactNode }) {
  return (
    <Region name={id ? `Stack id="${id}"` : "Stack"} fill className={className}>
      {children}
    </Region>
  );
}

/**
 * The regions of the screen that Gerdr draws around a panel's page: drawn while this panel is the one on screen, or
 * the one whose screen it is when its own is another's (ui.json "base"). Its root is mounted out of sight then
 * (App ScreenAdditions): what is in here is shown regardless, and overlays go to the page's body, not the hidden root.
 */
function useRegionSlot(which: "under" | "right"): { el: HTMLElement | null; drawer: boolean; mine: boolean } {
  const host = useContext(PanelKeyContext);
  const place = useContext(PanelPaneContext);
  const screen = useScreenHost();
  const phone = usePhone();
  const el = useStore((s) => (phone ? s.regionSlots.drawer : s.regionSlots[which]));
  // On another's screen (a base) only its hidden mount for that screen draws them; else only its own whole-screen
  // mount. Its own page stays mounted out of sight once it was shown, and drew them a second time
  const based = useStore((s) => !!s.composed[currentSpace(s.layout)]);
  const mine = !!host && host === screen && (based ? place?.id === SCREEN_MOUNT : !place);
  return { el: mine ? el : null, drawer: phone, mine };
}

function InRegion({ drawer, children }: { drawer: boolean; children: ReactNode }) {
  return (
    <RegionShownContext.Provider value>
      <PortalContext.Provider value={null}>
        <DrawerContext.Provider value={drawer}>{children}</DrawerContext.Provider>
      </PortalContext.Provider>
    </RegionShownContext.Provider>
  );
}

/** Under the sidebar's list: sections and tiles, each as tall as it is (the first grows into the list). */
export function UnderList({ children }: { children: ReactNode }) {
  const { el, drawer } = useRegionSlot("under");
  if (!el) return null;
  return createPortal(
    <InRegion drawer={drawer}>
      {drawer ? (
        children
      ) : (
        <Region name="UnderList" fill={false}>
          {children}
        </Region>
      )}
    </InRegion>,
    el,
  );
}

/**
 * A column right of the main area (Code's panes, or a panel's own pages), its sections sharing its height. Its width is
 * the person's (its left edge), kept in the layout like a section's height.
 */
export function RightColumn({ children }: { children: ReactNode }) {
  const host = useContext(PanelKeyContext);
  const { el, drawer, mine } = useRegionSlot("right");
  useEffect(() => {
    if (!host || !mine) return;
    countRightCol(host, 1);
    return () => countRightCol(host, -1);
  }, [host, mine]);
  if (!el) return null;
  return createPortal(
    <InRegion drawer={drawer}>
      {drawer ? (
        children
      ) : (
        <Region name="RightColumn" fill top>
          {children}
        </Region>
      )}
    </InRegion>,
    el,
  );
}

/**
 * The frame every block is drawn in: its header (fold, icon, title, ⋯), the line above it to resize it, edit mode's
 * layer, and its body. `open`: what it shows, opened as a pane (beside `to` when dragged onto a split). `head`: a body
 * that draws its own header (a browser's bar), given the chevron and menu to put in it.
 */
function Shell({
  id,
  title,
  icon,
  code,
  open,
  looked,
  panel,
  path,
  height,
  folded: foldedAt,
  head: ownHead,
  actions,
  menu,
  stays,
  children,
}: {
  id: string;
  title: string;
  icon: ReactNode;
  /** the block's own buttons on its header, before the ⋯ (a list's +) */
  actions?: ReactNode;
  /** more items of its ⋯, open only */
  menu?: ReactNode;
  /** how the code names it, for edit mode's instructions: `<Section id="log" panel="superagent" path="/part/log" />` */
  code: string;
  open?: (to?: PaneSpot) => void;
  /** it can't be opened as a pane while it is on screen here (`open` is then a phone's chip only) */
  stays?: boolean;
  looked?: string;
  /** the panel page it shows (it can shrink to a tile) */
  panel?: string;
  path?: string;
  height?: number;
  folded?: boolean;
  head?: (h: { lead: ReactNode; items: ReactNode; tail: ReactNode; onPointerDown: (e: React.PointerEvent<HTMLElement>) => void }) => ReactNode;
  children: ReactNode;
}) {
  const stack = useContext(StackContext);
  const drawer = useContext(DrawerContext);
  const panes = useStore((s) => codeShown(s));
  const sid = useSlotId(id);
  const st = useStore((s) => s.layout.slots?.[sid]);
  const folded = st?.folded ?? foldedAt ?? false;
  const h = stack?.live?.[id] ?? st?.height ?? height ?? DEFAULT_HEIGHT;
  const { on: editing, drop } = useLayoutEdit();
  const mark = useEditMark(sid);
  // On screen: the panes opened from it are its own, not rows of the lists (lib/shownPieces.ts)
  useShownPiece(sid);
  const paneHead = usePaneHeadHeight();
  const inList = useContext(CodeSideContext);
  const underList = stack?.name === "UnderList";
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const changed = stack?.changed;
  useLayoutEffect(() => {
    changed?.();
    return () => changed?.();
  }, [folded, changed]);
  // The right column's top row, level with the panes' title bars: its first section's header, open or folded. Every
  // header in the column is that tall: with only the top one so, a column of folded headers had one taller than the
  // rest (the person picked equal rows over 12px saved per header, 2026-12-11)
  const top = !!stack?.top && stack.head === id;
  // Up there in the App its empty part drags the window, as a pane's title bar's does (Panes useWindowDragAtTop)
  const atTop = useWindowDragAtTop(top && !drawer, stack?.head);
  if (drawer) return <Chip title={title} icon={icon} onOpen={() => open?.()} />;
  // Only beside panes: on a panel drawing its own pages it left the panel for Code (the person, 2026-12-22)
  const splits = panes && !stays;
  const piece: Piece = { sid, id, title, code, kind: "section", ...(panel ? { panel, path } : {}) };
  // Where a dragged one would go: room opens before it, pushing what is below down (a phone's home screen)
  const slot = inStack(drop, stack) && drop.before === id && !drop.dock;
  const fold = () => setSlot(sid, { folded: !folded });
  const headDown = (e: React.PointerEvent<HTMLElement>) => {
    pressToEdit(e, press);
    if (splits && open) startOpenDrag(e, { open, from: blockPane(get().layout, sid)?.pane.id }, { label: title });
  };
  const items = ((menu && !folded) || (splits && open)) && (
    <>
      {!folded && menu}
      {splits && open && (
        <DropdownMenuItem onClick={() => open()}>
          <PanelRight /> {t("composeBlocks.openRight")}
        </DropdownMenuItem>
      )}
    </>
  );
  // After the title, as the list's groups have theirs ("待办 1 ›"): first, it pushed the icon and title right of the
  // list's icons and titles above (the person, 2026-12-11: "收起来的状态，是没有对齐的，有点丑")
  const chevron = (
    <button
      type="button"
      className={cn("-ml-1", ROW_BTN, "size-4")}
      title={t(folded ? "composeBlocks.unfold" : "composeBlocks.fold")}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => (e.stopPropagation(), fold())}
    >
      <ChevronRight className={cn("size-3 transition-transform", !folded && "rotate-90")} />
    </button>
  );
  // The row a bot has in the list (core BotGroup: the secretary's, every bot's), so a block under the list reads as
  // one more of its rows (the person, 2026-12-11: "把那一行的 ui 和 秘书、bot 的 UI 对齐"): the icon 12px in, the title
  // 8px after it, the chevron right after the title, a click folding it, 20px buttons with the last where the list's
  // + is. Unlike a bot row it isn't lit on hover: it is a block's header, not an entry to pick (the person,
  // 2026-12-11: "去掉 hover 的高亮就行了"). The insets are from the column's edges (listInset) and keep the list's
  // scrollbar gutter, so it lines up whether or not the list scrolls. The arrow cursor, as on a pane's title bar (one
  // rule for bars, the person, 2026-12-11).
  const header = (
    <div ref={atTop.ref} data-section-header className={cn("flex shrink-0 items-center", listInset(inList), stack?.top ? paneHead : "h-7", top && "border-b")}>
      <div
        className="flex min-h-7 min-w-0 flex-1 cursor-default items-center gap-2 py-0.5 pr-1 pl-1.5 text-[12px] text-foreground/90 select-none"
        onPointerDown={headDown}
        onClick={fold}
        title={t(folded ? "composeBlocks.unfold" : "composeBlocks.dragHint", { alt: ALT })}
      >
        {icon}
        <span className="min-w-0 truncate font-medium">{title}</span>
        {chevron}
        {/* The quiet stretch: the window's handle in the App's top row, else part of the header's drag */}
        <div className="flex-1 self-stretch" style={atTop.win} />
        {/* Pressing one doesn't start the header's drag, clicking one doesn't fold it */}
        {actions && !folded && (
          <div className="flex shrink-0 items-center" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            {actions}
          </div>
        )}
        {items && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={ROW_BTN}
                title={t("common.more")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <MoreHorizontal className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            {/* Drawn elsewhere, but its clicks still come up to the header (React), which folds on one */}
            <DropdownMenuContent align="end" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
              {items}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {top && <HideRight />}
      </div>
    </div>
  );
  // A fill column shares its height in proportion to what each shows; under the list each is its height, squeezed in
  // proportion when there isn't room; a folded one is its header
  const flex = folded ? "0 0 auto" : stack?.fill ? `${h} 1 0px` : `0 1 ${h}px`;
  return (
    <>
      <Pending before={id} dock={null} />
      {slot && <DropSlot small={drop.tile} />}
      <div
        data-piece="section"
        data-id={id}
        data-title={title}
        data-flat={folded ? "" : undefined}
        data-top-flat={top && folded ? "" : undefined}
        {...(looked ? { [LOOKED_ATTR]: looked } : {})}
        className={cn(
          // Under a folded top row its line is the one above: no second line of its own
          "relative flex flex-col border-t [[data-top-flat]+&]:border-t-0",
          !folded && "min-h-24",
          mark === "remove" && "opacity-40",
        )}
        style={{ flex }}
      >
        {editing && (
          <div
            className="absolute inset-0 z-20 cursor-grab touch-none bg-background/30 active:cursor-grabbing"
            onPointerDown={(e) => startEditDrag(e, { piece })}
          >
            {/* Its frame, drawn on this layer and inset: on the block itself the page's own layers covered it */}
            <div
              className={cn(
                "pointer-events-none absolute border-dashed",
                EDIT_FRAME_AT,
                EDIT_FRAME,
                mark ? "border-warn bg-warn/10" : "border-brand bg-brand/5",
              )}
            />
            {mark && <MarkBadge mark={mark} className="top-2.5 left-2" />}
            {panel && (
              <button
                type="button"
                className={cn(EDIT_BTN, "right-8 hover:bg-foreground/80", folded ? "top-1/2 -translate-y-1/2" : "top-2.5")}
                title={t("composeBlocks.toEntry")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => recordEdit({ kind: "toTile", piece })}
              >
                <Minimize2 className="size-2.5" strokeWidth={3} />
              </button>
            )}
            <button
              type="button"
              className={cn(EDIT_BTN, "right-2 hover:bg-bad", folded ? "top-1/2 -translate-y-1/2" : "top-2.5")}
              title={t("composeBlocks.remove")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => recordEdit({ kind: "remove", piece })}
            >
              <X className="size-3" strokeWidth={3} />
            </button>
          </div>
        )}
        {/* The line above it, a few px tall to grab (wider for a finger): the seam with what is above */}
        {stack?.seams.has(id) && !folded && (
          <div
            className={cn("absolute inset-x-0 -top-1 z-10 h-2 py-[3px] pointer-coarse:-top-3 pointer-coarse:h-6 pointer-coarse:py-[11px]", ROW_EDGE)}
            title={t("composeBlocks.resize")}
            onPointerDown={(e) => stack.seam(e, id)}
          />
        )}
        {folded ? (
          header
        ) : ownHead ? (
          ownHead({ lead: chevron, items, tail: top ? <HideRight /> : null, onPointerDown: headDown })
        ) : (
          <>
            {header}
            {/* Under the list the body is in the list's box, as in a panel's own list (inside its scroller): 6px each
                side and the scrollbar's gutter, so a list drawn in it lines up with the rows above, and the page leaves
                its own margins out (PanelPlace.inList). On the bare column with margins of its own, the 内容 list's
                rows and its + stood off the list's both sides (the person, 2026-12-11: "我感觉这三处都没有对其") */}
            <div className={cn("relative min-h-0 flex-1", inList && BLOCK_SCROLLER, underList && !inList && cn("flex flex-col px-1.5", SCROLL_GUTTER))}>
              <ListBoxContext.Provider value={inList || underList}>
                {underList && !inList ? <div className="relative min-h-0 flex-1">{children}</div> : children}
              </ListBoxContext.Provider>
            </div>
          </>
        )}
      </div>
    </>
  );
}

/** Edit mode: the room opened where a dragged piece would go (a tile's: a row's height). */
function DropSlot({ small }: { small?: boolean }) {
  return (
    <div className={cn("flex shrink-0", EDIT_INSET, small ? "h-11" : "h-14")}>
      <div className={cn("flex flex-1 items-center justify-center border-dashed text-[12px]", EDIT_FRAME, DROP_ON)}>{t("composeBlocks.dropHere")}</div>
    </div>
  );
}

/**
 * Edit mode and its review: what a step will put here (an addition from the tray, a piece moved here), drawn where it
 * goes, dashed, with a × to take the step back. The code changes only when the agent changes it, so a drop used to
 * leave no trace: the person dragged the same part in again, and the agent was asked to add it twice (2026-12-10).
 * `before` / `dock`: the place, as a Target names it; `inRow`: drawn among tiles (a chip), else in the column.
 */
function Pending({ before, dock, inRow }: { before: string | null; dock: string | null; inRow?: boolean }) {
  const { steps, on, review } = useLayoutEdit();
  const stack = useContext(StackContext);
  if (!(on || review) || !stack) return null;
  const here = steps.flatMap((g, i) =>
    (g.kind === "add" || g.kind === "move") && g.to.host === stack.host && g.to.region === stack.name && g.to.before === before && (g.to.dock ?? null) === dock
      ? [{ i, title: g.kind === "add" ? g.add.title : g.piece.title, sub: g.kind === "add" ? g.add.sub : undefined, tile: g.to.tile, moved: g.kind === "move" }]
      : [],
  );
  if (!here.length) return null;
  const chip = (x: (typeof here)[number]) => (
    <span key={x.i} className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-dashed border-brand bg-brand/10 pr-0.5 pl-1.5 text-[12px]">
      <span className="max-w-32 truncate">{x.title}</span>
      <PendingX i={x.i} />
    </span>
  );
  if (inRow) return <>{here.map(chip)}</>;
  return (
    <>
      {here.map((x) =>
        x.tile ? (
          // A tile with no row there: a row of its own
          <div key={x.i} className="flex shrink-0 flex-wrap gap-1 border-t px-2 py-1.5">
            {chip(x)}
          </div>
        ) : (
          <div key={x.i} className={cn("flex h-14 shrink-0", EDIT_INSET)}>
            <div className={cn("flex min-w-0 flex-1 items-center gap-2 border-dashed border-brand bg-brand/10 pr-1 pl-3 text-[12px]", EDIT_FRAME)}>
              <span className="min-w-0 truncate font-medium">{x.title}</span>
              {x.sub && <span className="min-w-0 truncate text-muted-foreground">{x.sub}</span>}
              <span className="ml-auto shrink-0 text-muted-foreground">{t(x.moved ? "layoutEdit.pendingMove" : "layoutEdit.pendingAdd")}</span>
              <PendingX i={x.i} />
            </div>
          </div>
        ),
      )}
    </>
  );
}

function PendingX({ i }: { i: number }) {
  return (
    <button
      type="button"
      className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
      title={t("layoutEdit.dropStep")}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => dropStep(i)}
    >
      <X className="size-3.5" />
    </button>
  );
}

/**
 * Edit mode: the step waiting about a piece (taken out, moved, made an entry…). One badge for every kind of piece, only
 * its place differs: a block's and an entry's were two sizes side by side (the person, 2026-12-11, "两个 to entry 为什么
 * 字体大小不一样，需要一样").
 */
function MarkBadge({ mark, className }: { mark: string; className: string }) {
  return (
    <span
      className={cn(
        "pointer-events-none absolute rounded-full bg-warn px-1.5 text-[11px] leading-4 font-medium whitespace-nowrap text-background shadow-md",
        className,
      )}
    >
      {t(`layoutEdit.mark.${mark}` as "layoutEdit.mark.remove")}
    </span>
  );
}

/**
 * A block: another panel's page (`panel`, `path`: one of the parts it lists, or any page of it), or what is inside it.
 * `id`: its name in this panel's code, what its state is kept under (height, folded, the page it is on). `height`,
 * `folded`: how it starts, until the person changes it.
 */
export function Section({
  id,
  panel,
  path,
  title,
  icon,
  height,
  folded,
  actions,
  children,
}: {
  id: string;
  panel?: string;
  path?: string;
  title?: string;
  icon?: ReactNode;
  height?: number;
  folded?: boolean;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const space = useStore((s) => currentSpace(s.layout));
  const key = panel ? panelRef(panel, space) : "";
  const info = usePanelInfo(key);
  const sid = useSlotId(id);
  const at = useStore((s) => s.layout.slots?.[sid]?.path);
  const part = panel ? info?.parts?.find((x) => x.path === (path ?? "/")) : undefined;
  const name = title ?? (panel ? `${info?.title ?? panel}${part ? ` · ${part.title}` : ""}` : id);
  const ic = icon ?? (panel ? <PanelIcon icon={part?.icon ?? info?.icon} color={info?.color} className="size-3.5 shrink-0" /> : null);
  const where = at ?? path;
  // Folded, its page isn't drawn, but the block is still the way back to what that page opened (lib/shownPieces.ts)
  useShownPiece(panel ? pagePiece(key, path) : undefined);
  // home: the block's page, where the pane's back button goes
  const open = panel
    ? (to?: PaneSpot) =>
        openFromBlock(sid, { panel: { key, ...(where && where !== "/" ? { path: where } : {}), ...(path && path !== "/" ? { home: path } : {}) } }, to)
    : undefined;
  const code = `<Section id="${id}"${panel ? ` panel="${panel}"` : ""}${path ? ` path="${path}"` : ""}${children ? ">…</Section>" : " />"}`;
  return (
    <Shell
      id={id}
      title={name}
      icon={ic}
      code={code}
      open={open}
      looked={key || undefined}
      panel={panel}
      path={path}
      height={height}
      folded={folded}
      actions={actions}
    >
      {panel ? <PanelPart panel={panel} path={path} id={id} className="h-full" /> : children}
    </Shell>
  );
}

/** What an assistant shows now: the panel (key) and, when it names one, the page that is its assistant. */
type Helper = { key: string; path?: string };

/**
 * An assistant block: the assistant of `panel` (pinned), else of the panel looked at last (lib/looked.ts), else of the
 * panel on screen. A panel's assistant is the page its ui.json names (the Superagent's secretary), else its Work agent.
 */
export function Assistant({ id = "assistant", panel, height, folded }: { id?: string; panel?: string; height?: number; folded?: boolean }) {
  const space = useStore((s) => currentSpace(s.layout));
  const looked = useLooked().panel;
  const shown = useStore((s) => panelKeyOn(s));
  const { panels } = usePanels(space);
  const key = panel ? panelRef(panel, space) : looked || shown;
  const a = key ? panels.find((x) => x.key === key)?.assistant : undefined;
  const helper: Helper | null = key ? { key, ...(a && "path" in a ? { path: a.path } : {}) } : null;
  const info = usePanelInfo(helper?.key ?? "");
  const part = helper?.path ? info?.parts?.find((x) => x.path === helper.path) : undefined;
  const title = helper ? `${t("composeBlocks.assistant")} · ${part?.title ?? info?.title ?? helper.key.split("/").pop()}` : t("composeBlocks.assistant");
  const sid = useSlotId(id);
  // The page it shows (the secretary) leads back to what it opened, folded too (lib/shownPieces.ts)
  useShownPiece(helper?.path ? pagePiece(helper.key, helper.path) : undefined);
  // Its Work agent: what its conversations need is on this header, not on a second title bar of the chat's
  const agent = helper && !helper.path && info && info.assistant !== null ? helper.key : "";
  const phone = usePhone();
  const whose = panel ? panelRef(panel, space) : "";
  // In the right column, folded too: the conversations that panel's pages open come here (lib/compose.ts peekUnlessBeside)
  const stack = useContext(StackContext);
  const beside = !!stack?.top && !phone;
  useEffect(() => {
    if (!beside) return;
    setBesideAssistant(whose, sid, true);
    return () => setBesideAssistant(whose, sid, false);
  }, [beside, whose, sid]);
  return (
    <Shell
      id={id}
      title={title}
      icon={helper ? <PanelIcon icon={info?.icon} color={info?.color} className="size-3.5 shrink-0" /> : <Bot className="size-3.5 shrink-0" />}
      code={`<Assistant id="${id}"${panel ? ` panel="${panel}"` : ""} />`}
      open={helper ? (to) => openAssistant(helper.key, helper.path, to, sid) : undefined}
      // A Work agent shows once on a screen (useAssistantBeside): its pane would come up without it
      stays={!helper?.path}
      looked={helper?.key}
      height={height}
      folded={folded}
      actions={agent ? <AssistantNewChat project={agent} className={ROW_BTN} /> : undefined}
      menu={agent ? <AssistantMenu project={agent} /> : undefined}
    >
      {helper ? <Assistants id={sid} shown={helper} /> : <p className="px-3 py-4 text-[12px] text-muted-foreground">{t("composeBlocks.assistantNone")}</p>}
    </Shell>
  );
}

/**
 * An assistant's body: the assistant of each panel it has shown, kept mounted (a chat's scroll and draft, the
 * secretary's state), the one looked at in sight. Stacked, not display:none: that would lose their scroll.
 */
function Assistants({ id, shown }: { id: string; shown: Helper }) {
  const [seen, setSeen] = useState<Helper[]>([]);
  const list = seen.some((x) => x.key === shown.key) ? seen : [...seen, shown];
  if (list !== seen) setSeen(list);
  return (
    <>
      {list.map((h) => {
        const on = h.key === shown.key;
        return (
          <div key={h.key} className={cn("absolute inset-0", !on && "pointer-events-none invisible")} aria-hidden={!on}>
            <AssistantOf id={`${id}:${h.key}`} h={on ? shown : h} on={on} />
          </div>
        );
      })}
    </>
  );
}

/** Panel h.key's assistant: the page it names (the Superagent's secretary), else its Work agent's conversations. */
function AssistantOf({ id, h, on }: { id: string; h: Helper; on: boolean }) {
  const info = usePanelInfo(h.key);
  if (!info) return <PanelMissing panel={h.key} />;
  if (h.path)
    return (
      <PanelPage
        panel={h.key}
        id={id}
        from={pagePiece(h.key, h.path)}
        place="side"
        path={h.path}
        onScreen={on}
        onChat={(s) => s && showPanelChat(h.key, s, h.path)}
        onPath={() => {}}
      />
    );
  if (info.assistant === null) return <p className="px-3 py-4 text-[12px] text-muted-foreground">{t("composeBlocks.assistantNoneOf", { name: info.title })}</p>;
  return <PanelAssistant project={h.key} bare />;
}

/**
 * A browser block: its own page (starting at `url`), or with `follow`, the page of what the main area is on: what is in
 * front shows the page shown for it last, else the last its agent opened (a task's, or any of a panel's agents'); a
 * thing with no page of its own leaves the page as it is. Its bar is its header.
 */
export function Browser({ id = "browser", url, follow, height, folded }: { id?: string; url?: string; follow?: boolean; height?: number; folded?: boolean }) {
  const space = useStore((s) => currentSpace(s.layout));
  const sid = useSlotId(id);
  const st = useStore((s) => s.layout.slots?.[sid]);
  const title = st?.url ? hostOf(st.url) : t("composeBlocks.browser");
  const open = (to?: PaneSpot) =>
    openFromBlock(sid, { browser: { project: space, ...(st?.tab ? { tab: st.tab } : {}), ...(st?.url || url ? { url: st?.url || url } : {}) } }, to);
  return (
    <Shell
      id={id}
      title={title}
      icon={<Globe className="size-3.5 shrink-0" />}
      code={`<Browser id="${id}"${follow ? " follow" : ""}${url ? ` url="${url}"` : ""} />`}
      open={open}
      height={height}
      folded={folded}
      head={(h) => (
        <BrowserBody
          space={space}
          sid={sid}
          st={st}
          url={url}
          follow={follow}
          lead={h.lead}
          items={h.items}
          tail={h.tail}
          onHeadPointerDown={h.onPointerDown}
        />
      )}
    >
      {null}
    </Shell>
  );
}

function BrowserBody({
  space,
  sid,
  st,
  url,
  follow,
  lead,
  items,
  tail,
  onHeadPointerDown,
}: {
  space: string;
  sid: string;
  st: SlotState | undefined;
  url?: string;
  follow?: boolean;
  lead: ReactNode;
  items: ReactNode;
  tail: ReactNode;
  onHeadPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
}) {
  const looked = useLooked();
  const ctx = follow ? looked.session || looked.panel : "";
  const tabs = useBrowserTabs((x) => x.tabs);
  // A panel in front (its page, not one conversation): the conversations of its agents, its assistant's included
  const theirs = useStore((s) =>
    !ctx || looked.session
      ? ""
      : [...Object.values(s.sessions).flatMap((x) => (x.tags?.panel === looked.panel ? [x.id] : [])), s.config.workSessions?.[looked.panel] ?? ""].join("\n"),
  );
  const own = useMemo(() => {
    if (!ctx) return undefined;
    const by = new Set(looked.session ? [looked.session] : theirs.split("\n").filter(Boolean));
    return tabs.filter((x) => !x.gone && x.session && by.has(x.session)).sort((a, z) => z.opened - a.opened)[0];
  }, [ctx, looked.session, theirs, tabs]);
  const alive = (x: number | undefined) => !!x && tabs.some((y) => y.tab === x && !y.gone);
  const kept = ctx ? shownFor.get(`${sid}\n${ctx}`) : undefined;
  const keptOn = kept && alive(kept.tab) ? kept : undefined;
  // The newer of the page picked here for it and the page its agent opened last: an agent opening one shows it. With
  // neither, the page on show stays (its own page may be long closed by then)
  const shown = useRef<number | undefined>(undefined);
  const tab = (keptOn && (!own || keptOn.at >= own.opened) ? keptOn.tab : own?.tab) ?? (ctx && alive(shown.current) ? shown.current : st?.tab);
  shown.current = tab;
  return (
    <PageBrowser
      project={space}
      tab={tab}
      onTab={(x) => {
        if (ctx && x) shownFor.set(`${sid}\n${ctx}`, { tab: x, at: Date.now() });
        setSlot(sid, { tab: x });
      }}
      lastURL={st?.url || url || undefined}
      onURL={(u) => setSlot(sid, { url: u })}
      compact
      headClassName="h-8"
      onHeadPointerDown={onHeadPointerDown}
      lead={lead}
      items={items}
      tail={tail}
    />
  );
}

/** The page a following browser showed for each thing in front (its slot + what), for coming back to it. */
const shownFor = new Map<string, { tab: number; at: number }>();

// A place to drop, lit: the one a dragged piece would land in
const DROP_ON = "border-brand bg-brand/10 text-foreground";
/**
 * Edit mode's dashed boxes in a region (a section's frame, a place to drop, a pending piece) are one shape at one inset
 * from the region's edges: a section's frame at 4px beside a drop place at 8px read as two different things (the
 * person, 2026-12-10: "这两个虚线为什么padding不一样？"). A tile's is its chip's own outline.
 */
const EDIT_FRAME = "rounded-lg border-2";
const EDIT_INSET = "p-1";
const EDIT_FRAME_AT = "inset-1";

/**
 * A row of tiles: entries, small, several to a row and wrapping, each opening a page in the main area. Where a page is
 * reached from rather than shown: a block per page the person wanted to reach made the sidebar a stack of squeezed
 * pages and folded headers (the person, 2026-12-10: "当我所有东西都要有一个入口的时候，全部挤在一起了，这让我怎么用呢？").
 */
export function Tiles({ children }: { children: ReactNode }) {
  const drawer = useContext(DrawerContext);
  const inList = useContext(CodeSideContext);
  const stack = useContext(StackContext);
  const { drop } = useLayoutEdit();
  // Named by its tiles (their ids, as Tile works them out), not by a React id: a step aiming before this row keeps
  // finding it after the root is put away and back (switching panels), where a useId came back as another
  const fallback = useId();
  const dock = useMemo(() => {
    const ids = Children.toArray(children).flatMap((c) =>
      isValidElement<{ id?: string; panel?: string; path?: string }>(c) && c.props.panel
        ? [c.props.id ?? `${c.props.panel}${c.props.path && c.props.path !== "/" ? c.props.path : ""}`]
        : [],
    );
    return ids.length ? `tiles:${ids.join(",")}` : fallback;
  }, [children, fallback]);
  if (drawer) return <>{children}</>;
  const here = inStack(drop, stack);
  return (
    <>
      {/* A section dragged before this row: room before it */}
      <Pending before={dock} dock={null} />
      {here && !drop.tile && drop.before === dock && <DropSlot />}
      <div
        data-piece="dock"
        data-id={dock}
        data-title={t("layoutEdit.tiles")}
        // As tall as a block's header (h-7): with its own padding round a header-tall entry, the row was half as tall again
        // and stood out between the blocks (the person, 2026-12-11: "这个 padding 太大了，和下面的不一样")
        className={cn("flex min-h-7 shrink-0 flex-wrap content-center gap-1 border-t py-0.5", inList ? "overflow-hidden" : cn("px-1.5", SCROLL_GUTTER))}
        style={{ flex: "0 0 auto" }}
      >
        <DockContext.Provider value={dock}>{children}</DockContext.Provider>
        <Pending before={null} dock={dock} inRow />
        {here && drop.tile && drop.dock === dock && drop.before === null && <TileSlot />}
      </div>
    </>
  );
}

/** The row of tiles a tile is in (its id). */
const DockContext = createContext<string | null>(null);

/**
 * Where a dragged tile would go among tiles: a bar in the gap. Not a room: a room wrapped the row, the column gave it
 * the height, and everything moved up under the pointer, which then aimed two tiles later. Its width and its margin
 * cancel out: nothing moves.
 */
function TileSlot() {
  return (
    <div className="relative -ml-1 h-6 w-0">
      <div className="absolute inset-y-0 -left-[3px] w-1 rounded-full bg-brand" />
    </div>
  );
}

/**
 * A tile: a panel's page (`path`, default its home) as its icon and name. A click opens it in the main area, the pane
 * opened from it before when there is one (as it was left), and again while that is in front goes back to its own page
 * (a tab bar's icon tapped twice); each drag opens a fresh split. Lit while its page is in front.
 */
export function Tile({ id, panel, path, title }: { id?: string; panel: string; path?: string; title?: string }) {
  const drawer = useContext(DrawerContext);
  const space = useStore((s) => currentSpace(s.layout));
  const key = panelRef(panel, space);
  const info = usePanelInfo(key);
  const name = id ?? `${panel}${path && path !== "/" ? path : ""}`;
  // Its state apart from a block's: an entry's default id is its page's name, which a block of that page usually has
  // too (Section id="content" beside Tile panel="content"). In one slot, the two were one thing: a step on one marked
  // both, the page the block moved to was the one the entry opened, and the pane opened from either was both's (the
  // person, 2026-12-11: "如果有两个相同的元素，但是我是希望不互相影响")
  const sid = useSlotId(`tile:${name}`);
  const st = useStore((s) => s.layout.slots?.[sid]);
  const part = info?.parts?.find((x) => x.path === (path ?? "/"));
  const label = title ?? ((path && part?.title) || info?.title || panel);
  const { on: editing, drop } = useLayoutEdit();
  const mark = useEditMark(sid);
  // On screen: the panes opened from it are its own, not rows of the lists (lib/shownPieces.ts)
  useShownPiece(sid);
  const stack = useContext(StackContext);
  const dock = useContext(DockContext);
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const picked = useStore((s) => {
    const f = frontLeaf(s);
    // Beside a panel's own pages the pane in front is out of sight
    if (!f || !hostsCode(s)) return false;
    if (f.block === sid) return true;
    return f.panel?.key === key && (f.panel.path ?? "/") === (path ?? "/");
  });
  const where = st?.path ?? path;
  const panelPage = {
    key,
    ...(where && where !== "/" ? { path: where } : {}),
    ...(path && path !== "/" ? { home: path } : {}),
  };
  const openIt = () => openFromBlock(sid, { panel: panelPage });
  // A tile can split beside its own pane. Passing that pane as "from" would exclude it as a drop target.
  const openCopy = (to: PaneSpot) => placeLeaf({ block: sid, panel: panelPage }, to);
  const open = () => {
    const f = frontLeaf(get());
    if (f?.block === sid && f.panel && panelAway(f.panel)) return panelHome(f.id);
    openIt();
  };
  const icon = <PanelIcon icon={part?.icon ?? info?.icon} color={info?.color} className="size-3.5 shrink-0" />;
  if (drawer) return <Chip title={label} icon={icon} onOpen={openIt} />;
  const piece: Piece = { sid, id: name, title: label, code: `<Tile panel="${panel}"${path ? ` path="${path}"` : ""} />`, kind: "tile", panel, path };
  const slot = inStack(drop, stack) && drop.tile && drop.dock === dock && drop.before === name;
  return (
    <>
      <Pending before={name} dock={dock} inRow />
      {slot && <TileSlot />}
      <div
        data-piece="tile"
        data-id={name}
        data-title={label}
        {...{ [LOOKED_ATTR]: key }}
        className={cn("relative max-w-full", mark === "remove" && "opacity-40")}
      >
        <button
          type="button"
          className={cn(
            // 6px row + 1px border + 5px: the icon 12px in, as the list's icons above it
            "flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-md border pr-1.5 pl-[5px] text-[12px] select-none hover:bg-accent",
            picked ? "border-transparent bg-accent text-accent-foreground" : "text-foreground/80",
          )}
          title={t("composeBlocks.entryHint", { alt: ALT })}
          onPointerDown={(e) => {
            pressToEdit(e, press);
            startOpenDrag(e, { open: openCopy }, { label });
          }}
          onClick={open}
        >
          {icon}
          <span className="min-w-0 truncate">{label}</span>
        </button>
        {editing && (
          <div
            className={cn(
              "absolute inset-0 z-20 cursor-grab touch-none rounded-md border-2 border-dashed active:cursor-grabbing",
              mark ? "border-warn bg-warn/10" : "border-brand bg-brand/10",
            )}
            onPointerDown={(e) => startEditDrag(e, { piece })}
          >
            {mark && <MarkBadge mark={mark} className="-bottom-2 left-1" />}
            {!part?.page && (
              <button
                type="button"
                className={cn(TILE_BTN, "-top-2 -left-2 hover:bg-foreground/80")}
                title={t("composeBlocks.toPage")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => recordEdit({ kind: "toSection", piece })}
              >
                <Maximize2 className="size-2" strokeWidth={3} />
              </button>
            )}
            <button
              type="button"
              className={cn(TILE_BTN, "-top-2 -right-2 hover:bg-bad")}
              title={t("composeBlocks.remove")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => recordEdit({ kind: "remove", piece })}
            >
              <X className="size-2.5" strokeWidth={3} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}

/** A piece in the phone's drawer: a chip; a tap opens it full screen and closes the drawer. */
function Chip({ title, icon, onOpen }: { title: string; icon: ReactNode; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="flex h-7 max-w-44 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[12px] active:bg-accent"
      onClick={() => {
        onOpen();
        set({ drawer: false });
      }}
    >
      {icon}
      <span className="min-w-0 truncate">{title}</span>
    </button>
  );
}

/** Last on the right column's top row: hide the column, the splits get its room (lib/compose.ts rightFolded). */
function HideRight() {
  return (
    <button
      type="button"
      className={ROW_BTN}
      title={t("composeBlocks.hideRight")}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => (e.stopPropagation(), toggleRightColumn())}
    >
      <PanelRightClose className="size-3.5" />
    </button>
  );
}

/** Gerdr's frame of the right column (App.tsx): its width (the left edge), and where RightColumn draws. */
export function RightColumnFrame({ host, width: saved, editing, empty }: { host: string; width: number; editing: boolean; empty: boolean }) {
  const [live, setLive] = useState<number | null>(null);
  const col = useRef<HTMLDivElement>(null);
  const resize = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = col.current;
    const w0 = Math.round(el?.getBoundingClientRect().width ?? saved);
    const main = (el?.previousElementSibling as HTMLElement | null)?.getBoundingClientRect().width ?? 0;
    const max = Math.max(MIN_W, Math.round(w0 + main - 200));
    const to = (dx: number) => Math.max(MIN_W, Math.min(max, Math.round(w0 - dx)));
    startColResize(
      e,
      (dx) => setLive(to(dx)),
      "x",
      (dx) => {
        setLive(null);
        if (to(dx) !== w0) setSlot(`${host}#right`, { width: to(dx) });
      },
    );
  };
  return (
    <div
      ref={col}
      className="relative flex h-full flex-col border-l bg-background"
      style={{ flex: `0 1 ${live ?? saved}px`, minWidth: MIN_W, ...(editing ? TRAY_ROOM : null) }}
    >
      <div
        className={cn("absolute inset-y-0 -left-1 z-10 w-2 px-[3px] pointer-coarse:-left-3 pointer-coarse:w-6 pointer-coarse:px-[11px]", COL_EDGE)}
        title={t("composeBlocks.resizeWidth")}
        onPointerDown={resize}
      />
      {/* Empty (the code has no RightColumn yet) it takes no room: it split the column with the empty region below and
          left the top half blank above "drop here" (2026-12-10). The tray's room is the column's, for both of them */}
      <div ref={(el) => setRegionSlot("right", el)} className="peer flex min-h-0 flex-1 flex-col empty:hidden" />
      {/* Edit mode on a screen whose code has no right column yet: a place to drop one in, kept to show what was
          dropped there until it is sent */}
      {empty && <EmptyRegion name="RightColumn" host={host} />}
    </div>
  );
}

const TRAY_ROOM = { paddingBottom: "var(--compose-tray-h, 0px)" };

/**
 * Edit mode, where the screen's code has no such region yet (Gerdr's slot for it is empty): the region, empty, to drop
 * something into. What is dropped tells the agent to add the region with it.
 */
export function EmptyRegion({ name, host }: { name: string; host: string }) {
  return (
    <PanelKeyContext.Provider value={host}>
      <div className="hidden min-h-0 flex-1 flex-col peer-empty:flex">
        <Region name={name} fill>
          {null}
        </Region>
      </div>
    </PanelKeyContext.Provider>
  );
}

function hostOf(u: string) {
  try {
    return new URL(u).host || u;
  } catch {
    return u;
  }
}
