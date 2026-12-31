import { usePanelInfo } from "@/lib/panels";
import { PanelIcon } from "./PanelIcon";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  BellOff,
  ChevronRight,
  CircleX,
  CornerDownRight,
  Columns2,
  Ellipsis,
  Eraser,
  ListPlus,
  FileText,
  FolderOpen,
  GalleryHorizontalEnd,
  MailCheck,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  SquareDashed,
  Globe,
  SquareTerminal,
  SquareSplitHorizontal,
  X,
  ArrowDownWideNarrow,
  ArrowUpToLine,
  Orbit,
} from "lucide-react";
import { createContext, Fragment, memo, type Ref, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  addTab,
  basename,
  closeAt,
  closeWorkspace,
  focusPane,
  mergeTab,
  movePane,
  moveWorkspace,
  moveWorkspaceToSpace,
  muteWorkspace,
  openTerminal,
  paneToTab,
  pinRow,
  selectWorkspace,
  tabName,
} from "@/lib/actions";
import { hostedClosable } from "@/lib/actions/hosted";
import { applyWorkspaceLabel } from "@/lib/addons";
import {
  activeWs,
  allLeaves,
  blankLeaf,
  currentSpace,
  leaves,
  locateSession,
  sideRows,
  spaceList,
  spaceOf,
  spaceWorkspaces,
  type Layout,
  type PaneLeaf,
  type SideRow,
  type Tab,
  type Workspace,
} from "@/lib/layout";
import {
  activeAllProjects,
  addActive,
  clearActive,
  doneActiveIds,
  restoreWorking,
  workingOutIds,
  focusTile,
  MAX_TILES,
  removeActive,
  setActiveAllProjects,
  toggleOverview,
  useActiveIds,
  useOverviewIds,
} from "@/lib/overview";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LIST_OF_BLOCKS, SCROLL_GUTTER, SCROLLER_GUTTER } from "@/lib/gutter";
import { ActionKeys } from "./KeyCaps";
import { openedFromShown, useShownPieces } from "@/lib/shownPieces";
import {
  asCode,
  codeHost,
  focusedSession,
  get,
  hostOrder,
  hostTasks,
  inCodeForEvent,
  markRead,
  onScreen,
  set,
  showCodePanel,
  titleNow,
  useStore,
  type State,
} from "@/lib/store";
import { activeIds as activeIdsOf, panelOwned } from "@/lib/overviewState";
import { showInCodeView } from "@/core/CodeView";
import { ConfirmMenuItem, MenuCount } from "@/components/ConfirmMenuItem";
import { type CodeMenuItem, codeCloseFallback, codeMenuItems } from "@/lib/codeMenu";
import { whenCaughtUp } from "@/lib/catchup";
import { frozenOrder, useModFrozen, useModShown } from "@/lib/modHeld";
import { BorderFlow, useSlowCatchUp } from "./BorderFlow";
import type { SessionSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { AgentIcon, StatusDot, dotRank, dotStatus } from "./AgentIcon";
import { HostTag } from "./HostTag";
import { Elapsed } from "./Elapsed";
import { ListHeader, SidebarBottom, SidebarEdge, SidebarHeader } from "./SidebarChrome";
import { WsDot } from "./WsDot";
import { DrawerSlot, UnderListSlot } from "./LayoutEdit";
import { panelTitle } from "@/lib/panels";
import { TabDragLayer, startLooseDrag, startPaneDrag, startSessionSplitDrag, startWsDrag, useDrag } from "./TabDrag";
import { t } from "@/lib/i18n";
import { useWorkProject } from "@/lib/work";
import { usePhone } from "@/lib/phone";
import { usePanelPhoneMenu } from "@/core/phoneMenu";
import { usePanelSearches } from "@/core/search";
import { searchWorkspace } from "@/lib/workspaceSearch";
import { PanelPhoneMenu } from "./PhoneMenu";
import { when } from "@/lib/when";

/*
 * The sidebar (on a phone, the drawer). One list in place of four things that each listed the same agents:
 * the workspace switcher, the tab bar, the agents list and the to-do view.
 *
 * - Every workspace of the project is a group, all shown at once (no switching), each collapsible. A group lists one row
 *   per pane, each on its own: panes split together on screen are not tied together here. Which group a row sits in is
 *   the sidebar's own (Workspace.rows / pins, lib/layout.ts sideRows); dragging it never touches the split on screen.
 *   In a group, rows kept at the top (pins: dragged there, or the row menu) come first, the rest by latest activity.
 *   Panes shown next to the current one are tinted lightly.
 * - "Active" above the groups replaces both the to-do list and the agents list. Who's in is overviewState.activeIds,
 *   shared with the overview: what needs you or runs joins on its own, anything else can be added by
 *   hand; flat in the agents list's order. Each project chooses (the section's ⋯ menu) whether it lists every project's
 *   agents. Its grid (the overview's, lib/overview.ts) opens over the main area next to this list. The groups below still
 *   hold everything, so these rows show twice: the top is where to look, the groups are where things live.
 *
 * Kept out of SidebarChrome.tsx so the experiment can be dropped (or promoted) by touching a few lines in App.tsx.
 */

/** The slot element, kept in the store for core CodeView to portal into; cleared when the list unmounts. */
const setCodeSlot = (el: HTMLDivElement | null) => {
  if (get().codeSlot !== el) set({ codeSlot: el });
};

const FOLD_KEY = "gerdr.unified.folded";
const ACTIVE_FOLD_KEY = "gerdr.unified.activeFolded";

/** A small per-device setting kept in localStorage (like the folded groups). */
function useLocal<T>(key: string, init: T) {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? init : (JSON.parse(raw) as T);
    } catch {
      return init;
    }
  });
  const save = (next: T) => {
    setV(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  };
  return [v, save] as const;
}

function loadFolded(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Collapsed groups, per device (like the sidebar width): which ones you fold depends on the screen. */
function useFolded() {
  const [folded, setFolded] = useState<string[]>(loadFolded);
  const save = (next: string[]) => {
    setFolded(next);
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify(next));
    } catch {}
  };
  return [folded, save] as const;
}

type Item = { ws: Workspace; tab: Tab; pane: PaneLeaf; split: boolean; s?: SessionSummary };

/** Stuck on you: asking or failed. Finished-and-unread is not counted, it isn't waiting on anything. */
const needsYou = (s: SessionSummary | undefined) => !!s && (s.status === "waiting" || s.status === "error");

function hostOf(u: string) {
  try {
    return new URL(u).host || u;
  } catch {
    return u;
  }
}

/** What a row shows for a pane: an agent, a terminal, a file, a subagent, a browser, or a new conversation not started yet. */
export function paneLabel(p: PaneLeaf, s: SessionSummary | undefined): { title: string; sub: string } {
  if (s) return { title: titleNow(s) || basename(s.cwd), sub: basename(s.cwd) };
  if (p.term) return { title: t("unifiedSidebar.terminal"), sub: basename(p.term.cwd) };
  if (p.file?.folder) return { title: p.file.session ? t("folder.open") : basename(p.file.path), sub: basename(p.file.path) };
  if (p.file) return { title: basename(p.file.path), sub: t("unifiedSidebar.file") };
  if (p.sub) return { title: p.sub.title || t("unifiedSidebar.subagent"), sub: t("unifiedSidebar.subagent") };
  if (p.browser) return { title: p.browser.url ? hostOf(p.browser.url) : t("browser.tag"), sub: t("browser.tag") };
  if (p.panel) {
    const name = p.panel.title ?? panelTitle(p.panel.key) ?? p.panel.key.split("/").pop() ?? p.panel.key;
    return { title: name, sub: t("panelPane.tag") };
  }
  return { title: t("unifiedSidebar.newSession"), sub: p.draft?.cwd ? basename(p.draft.cwd) : "" };
}

/**
 * The phone drawer's rows are roomier than the desktop list's: two lines (where it is, how long ago) and at least 44px
 * tall, a finger's minimum. They took that from the phone's old flat pane list (PaneSwitcher), dropped because it listed
 * the same panes as this drawer. `now` drives the "3m" column.
 */
const Roomy = createContext<{ now: number } | null>(null);

/** When a session last moved, for the phone's narrow column (lib/when.ts, short). */
function ago(ms: number | undefined, now: number) {
  return when(ms, { short: true, now });
}

/** Go to a pane: the pin grid would cover it, so that closes first. */
function goPane(paneId: string, sessionId?: string) {
  toggleOverview(false);
  focusPane(paneId);
  if (sessionId) markRead(sessionId);
}

/**
 * Drop the click the browser synthesizes after a tap we already handled on `pointerup`. That click is hit-tested
 * after pointerup, and by then the pick may have closed the drawer (tapping the row you're already on closes it at
 * once), so it landed on whatever was under the finger behind it: an image in the chat opened the lightbox. It follows
 * touchend within a few ms; the timeout only stops a tap that never produces a click from eating a later, real one.
 */
function eatNextClick() {
  const eat = (e: MouseEvent) => (e.preventDefault(), e.stopPropagation(), off());
  const off = () => (window.removeEventListener("click", eat, true), clearTimeout(t));
  window.addEventListener("click", eat, true);
  const t = setTimeout(off, 500);
}

// pr-[7px]: a row ends where its group's count and + do, and the header's icon (NewChatRow)
const ROW_LAYOUT = "flex items-center gap-2 pr-[7px] pl-1.5";

/**
 * A row's content. Alone it is laid out by the row's own box; with a line under it (`below`), in a box of its own
 * over that line, which starts where the title does (the icon's width and the gap in) and belongs to the same row.
 */
function RowBox({
  below,
  after,
  roomy,
  oneLine,
  children,
}: {
  below?: React.ReactNode;
  after?: React.ReactNode;
  roomy: boolean;
  oneLine: boolean;
  children: React.ReactNode;
}) {
  if (!below) return children;
  return (
    <>
      <div className={cn(ROW_LAYOUT, roomy ? ["pt-1.5", oneLine ? "min-h-6" : "min-h-10"] : "h-7")}>{children}</div>
      {after ? (
        // The row's time at the end of the line under it (CodeRow timeBelow)
        <div className={cn("flex items-center gap-1.5 pr-[7px] leading-4", roomy ? "pb-1.5 pl-[30px]" : "pb-1 pl-7")}>
          <div className="min-w-0 flex-1">{below}</div>
          {after}
        </div>
      ) : (
        <div className={cn("pr-[7px] leading-4", roomy ? "pb-1.5 pl-[30px]" : "pb-1 pl-7")}>{below}</div>
      )}
    </>
  );
}

let tickNow = Date.now();
const tickListeners = new Set<() => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
function subscribeNow(cb: () => void) {
  tickListeners.add(cb);
  if (!tickTimer) {
    tickNow = Date.now();
    tickTimer = setInterval(() => {
      tickNow = Date.now();
      for (const l of tickListeners) l();
    }, 15000);
  }
  return () => {
    tickListeners.delete(cb);
    if (!tickListeners.size && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };
}
const noopSubscribe = () => () => {};
/** The clock the rows' "3m" column goes by, ticking every 15s while `on` (minutes are its smallest step), shared across rows. */
function useNow(on: boolean) {
  return useSyncExternalStore(on ? subscribeNow : noopSubscribe, () => tickNow);
}

/**
 * Code's row for one pane, on its own (core CodeRow): the part every list is made of — the frame's search results, a
 * panel's own grouping (CodeView list="replace"). The same Row CodeList draws in its groups — icon, status, unread,
 * the menu, dragging it onto a pane — minus what belongs to a workspace group (pinning, its place in the group).
 * `where`: shown at its end instead of the folder.
 */
/**
 * untitled: what the row reads while its conversation has no title yet (a hosting panel's: 新的聊天), instead of the
 * folder's name — every new conversation a panel starts in its own folder read the same
 */
export function PaneRow({
  pane: id,
  where,
  below,
  time,
  timeBelow,
  untitled,
  icon,
  splitDrag,
  aside,
}: {
  pane: string;
  where?: React.ReactNode;
  below?: React.ReactNode;
  time?: number;
  timeBelow?: boolean;
  untitled?: string;
  icon?: React.ReactNode;
  splitDrag?: boolean;
  aside?: boolean;
}) {
  const layout = useStore((s) => s.layout);
  const loc = allLeaves(layout).find((x) => x.pane.id === id);
  const sid = loc?.pane.sessionId;
  const s = useStore((st) => (sid ? st.sessions[sid] : undefined));
  const unread = useStore((st) => !!(sid && st.unread[sid]));
  const inActive = useInActive(sid);
  // The phone's grid covers the panes: no row is "the one in front" then (as in CodeList)
  const phone = usePhone();
  const gridOn = useStore((st) => st.overview.on) && phone;
  const { own, num } = useLoneRow(sid);
  if (!loc) return null;
  const cur = activeWs(layout);
  const here = !gridOn && loc.ws.id === cur.id && loc.tab.id === cur.activeTab;
  const inSplit = leaves(loc.tab.root).length > 1;
  const row = (
    <Row
      tab={loc.tab}
      pane={loc.pane}
      s={s}
      inSplit={inSplit}
      unread={unread}
      inActive={inActive}
      current={here && !aside && (!inSplit || loc.tab.focus === id)}
      visible={here && (inSplit || !!aside)}
      inActiveTab={loc.tab.id === cur.activeTab}
      where={where}
      below={below}
      time={time}
      timeBelow={timeBelow}
      untitled={untitled}
      icon={icon}
      splitDrag={splitDrag}
      num={num}
    />
  );
  return own ? <Roomy.Provider value={own}>{row}</Roomy.Provider> : row;
}

function useInActive(sid: string | undefined) {
  return useActiveIds()
    .split(",")
    .includes(sid ?? "\0");
}

/** What a row drawn on its own (outside CodeList) works out for itself: its size on a phone and its ⌘1–9 number. */
function useLoneRow(sid: string | undefined) {
  // A phone's drawer has roomier rows (Roomy), said by the frame through context. A panel's part of the list is
  // another React root portaled in, which that context doesn't reach: its rows came out in the desktop's size, 28px
  // tall under a finger and without the "3m" column. So a row not told says it itself on a phone.
  const phone = usePhone();
  const told = useContext(Roomy);
  const now = useNow(!told && phone);
  // ⌘1–9 by the hosting panel's order (useCodeOrder), numbered while ⌘ is held
  const numbers = useModShown();
  useModFrozen();
  const nth = numbers && sid ? frozenOrder(hostOrder() ?? []).indexOf(sid) : -1;
  return { own: !told && phone ? { now } : null, num: nth >= 0 && nth < 9 ? nth + 1 : undefined };
}

/**
 * Code's row with no pane behind it (core CodeRow without one): a hosting panel's conversation whose tab is closed, or
 * a row of the panel's that has no conversation yet (a task not handed out: `label`, `icon`, `menu`, `drag`). The same
 * Row as a pane's — status dot, unread, ⌘ number, menu, size on a phone — so a panel never draws a look-alike of its
 * own that drifts from it (the Superagent panel's did: no unread dot, no status dot, 2026-12-01). With splitDrag,
 * a drop onto a pane opens the conversation in that split.
 */
export function LooseRow({
  session,
  current,
  onPick,
  ...rest
}: {
  session?: string;
  current?: boolean;
  onPick?: () => void;
  where?: React.ReactNode;
  below?: React.ReactNode;
  time?: number;
  timeBelow?: boolean;
  untitled?: string;
  label?: string;
  icon?: React.ReactNode;
  onBeside?: () => void;
  menu?: () => CodeMenuItem[];
  drag?: { type: string; data: string };
  splitDrag?: boolean;
}) {
  const s = useStore((st) => (session ? st.sessions[session] : undefined));
  const unread = useStore((st) => !!(session && st.unread[session]));
  const inActive = useInActive(session);
  const { own, num } = useLoneRow(session);
  const row = (
    <Row
      s={s}
      inSplit={false}
      unread={unread}
      inActive={inActive}
      current={!!current}
      visible={false}
      inActiveTab={false}
      onPick={onPick}
      num={num}
      {...rest}
    />
  );
  return own ? <Roomy.Provider value={own}>{row}</Roomy.Provider> : row;
}

/** A workspace's name as a row says it out of its group: with its project's when that isn't the one on screen. */
function wsLabelOf(layout: Layout, ws: Workspace) {
  const here = currentSpace(layout);
  const i = spaceWorkspaces(layout).indexOf(ws);
  const label = i >= 0 ? applyWorkspaceLabel(ws, i, ws.name) : ws.name;
  return spaceOf(ws) === here ? label : `${spaceList(layout).find((sp) => sp.id === spaceOf(ws))?.name ?? spaceOf(ws)} · ${label}`;
}

export type DrawerList = { reveal(): void; resetSearch(): void };

/**
 * The list beside Code's panes, as a frame: the header, the phone drawer's search, the scrolling area and the buttons
 * under it. What is listed is a part put into it, and Code has no special place there: Code mode puts in CodeList
 * (Code's default: "active" and the workspaces); a panel that hosts Code (core CodeView) puts in its own part, above
 * CodeList (list="add") or instead of it (list="replace": its own grouping of the same panes, drawn with PaneRow).
 *
 * `className`: the phone drawer, which sets its own width (no resize edge there).
 */
export function UnifiedSidebar({ className, ref }: { className?: string; ref?: Ref<DrawerList> }) {
  const layout = useStore((s) => s.layout);
  const sessions = useStore((s) => s.sessions);
  const sidebarW = useStore((s) => s.sidebarW);
  const phone = usePhone();
  // Unconditional for the same reason as App's overviewOn: a skipped hook crashes when `phone` flips.
  const overviewOn = useStore((s) => s.overview.on);
  const gridOn = phone && overviewOn;
  const roomy = !!className;
  // A panel on screen in the phone drawer: its own items (core/phoneMenu.ts) instead of Code's tabs, when it gives any
  const workKey = useWorkProject();
  const host = useStore((s) => codeHost(s));
  const hosted = !!host;
  // The hosting panel draws the whole list (core CodeView list="replace"): Code's default list isn't put in
  const replaced = host?.list === "replace";
  const panelMenu = usePanelPhoneMenu(roomy && !hosted ? workKey : null);
  // The drawer's search: not kept, it's "what am I looking for right now"
  const [q, setQ] = useState("");
  const panelSearch = usePanelSearches(roomy && hosted).filter(([key]) => key === workKey);
  // The "3m" column's clock: minutes are its smallest step, a tick every 15s is plenty (statuses come over the socket)
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!roomy) return;
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, [roomy]);
  const cur = activeWs(layout);
  const curTab = cur.tabs.find((t) => t.id === cur.activeTab);
  const scroller = useRef<HTMLDivElement>(null);

  // Keep the row you're on in sight when it changes from elsewhere (⌘1–9, next-needs-you). A running tab is drawn twice
  // (under "active" and in its group): if either copy is already in view, stay put, or clicking the group's copy jumped
  // the list up to the "active" one. Only when none is visible, scroll to the copy closest to where the list is.
  // Whatever part drew the rows: it goes by data-row-current, which every row (Row) carries.
  // A frame later, not in the effect: a hosting panel (CodeView list="replace") draws its rows in its own React root,
  // which may not have re-rendered yet when this one commits. Its rows then still mark the old conversation as current.
  // The person moved a task to 已完成 and the conversation beside it came up; the list scrolled to the moved task's new
  // place at the bottom (still marked current), and the row that really came up was left out of sight (2026-12-02).
  const reveal = () => {
    const box = scroller.current;
    if (!box?.isConnected) return;
    const rows = [...box.querySelectorAll<HTMLElement>("[data-row-current]")];
    if (!rows.length) return;
    const view = box.getBoundingClientRect();
    const dist = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return r.top < view.top ? view.top - r.top : r.bottom > view.bottom ? r.bottom - view.bottom : 0;
    };
    if (rows.some((el) => dist(el) === 0)) return;
    rows.reduce((a, b) => (dist(b) < dist(a) ? b : a)).scrollIntoView({ block: "nearest" });
  };
  useEffect(() => {
    if (roomy && !get().drawer) return;
    const raf = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(raf);
  }, [curTab?.id, curTab?.focus, gridOn, roomy]);
  // The drawer stays mounted. Clear the filter only once the exit animation is over.
  useImperativeHandle(ref, () => ({ reveal, resetSearch: () => setQ("") }), []);

  const here = currentSpace(layout);
  const searching = q.trim() !== "";
  const { panels, panes: hits } = searchWorkspace(
    q,
    searching ? panelSearch : [],
    searching ? allLeaves(layout).filter((x) => spaceOf(x.ws) === here) : [],
    ({ ws, tab, pane }) => {
      const s = pane.sessionId ? sessions[pane.sessionId] : undefined;
      return {
        sessionId: pane.sessionId,
        text: [
          s?.title,
          s?.agent,
          s?.cwd,
          wsLabelOf(layout, ws),
          tabName(tab),
          pane.sub?.title,
          pane.term ? `${t("unifiedSidebar.terminal")} ${pane.term.cwd}` : "",
          pane.file?.path,
          pane.browser?.url,
          pane.sessionId,
        ].join(" "),
      };
    },
  );
  const panelHits = panels[0]?.[1].items ?? [];

  return (
    <Roomy.Provider value={roomy ? { now } : null}>
      <div className={cn("relative flex h-full shrink-0 flex-col border-r bg-sidebar", className)} style={className ? undefined : { width: sidebarW }}>
        {!className && <SidebarEdge />}
        {/* Beside the rail the project switcher, mode switch, add-ons and settings are on the rail (Rail.tsx); the phone's
          drawer has no rail and keeps them in its own top and bottom rows */}
        {className ? <SidebarHeader /> : <ListHeader />}
        {panelMenu?.length ? (
          <PanelPhoneMenu items={panelMenu} />
        ) : (
          <>
            {!replaced && <NewChatRow roomy={roomy} />}
            {/* scroll-pt: a row scrolled into view stops under the search box, not behind it */}
            {/* A panel whose part is the whole list gets the list's height (a flex column, its slot growing into it), so
                its own layout can split it (内容: contents above, conversations below, half each). As a plain block the
                slot was only as tall as its content, and a part laid out by its parent's height collapsed to nothing. No
                min-h-0 on the slot: a list taller than it (the Superagent's) then grows it and keeps the bottom padding */}
            <div
              ref={scroller}
              data-drawer-list={roomy && replaced && !searching ? "" : undefined}
              className={cn(
                "min-h-0 flex-1 overflow-y-auto px-1.5 pb-2",
                SCROLLER_GUTTER,
                roomy && "scroll-pt-12",
                replaced && cn("flex flex-col", LIST_OF_BLOCKS),
              )}
            >
              {/* The drawer's search, inside the scrolling area and stuck to its top, so it is exactly as wide as the
                  rows under it: beside the area it had its own padding and ignored the scrollbar's width, and a row's
                  highlight stood a few px left of the box above it (reported on the row right under it) */}
              {roomy && (
                <div className="sticky top-0 z-10 bg-sidebar pt-2 pb-0.5">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 mt-[3px] size-3.5 -translate-y-1/2 text-muted-foreground" />
                  {/* iOS gets 16px: a smaller input makes iOS zoom the page on focus. Not focused on open: the keyboard would cover the list */}
                  <input
                    className="h-8 w-full rounded-lg bg-muted/60 pr-2 pl-8 text-[13px] outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring/40 supports-[-webkit-touch-callout:none]:text-[16px]"
                    placeholder={t(panelSearch.length ? "unifiedSidebar.panelFilterPlaceholder" : "unifiedSidebar.filterPlaceholder")}
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                  />
                </div>
              )}
              {searching && (
                <div className="flex flex-col pt-1.5">
                  {panelHits.map((x) => (
                    <button
                      key={x.id ?? x.label}
                      type="button"
                      className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] hover:bg-accent/60 focus-visible:bg-accent"
                      // Keep a tap from moving focus and shifting the list as the keyboard closes before click.
                      onPointerDown={(e) => e.button === 0 && e.preventDefault()}
                      onClick={() => {
                        const before = focusedSession(get().layout);
                        x.onSelect();
                        // App closes the drawer after a new conversation catches up. A pick that stays in place needs its own close.
                        if (get().drawer && before === focusedSession(get().layout)) set({ drawer: false });
                      }}
                    >
                      {x.content ?? (
                        <>
                          {x.icon}
                          <span className="min-w-0 flex-1 truncate">{x.label}</span>
                          {x.detail && <span className="shrink-0 text-[11px] text-muted-foreground">{x.detail}</span>}
                        </>
                      )}
                    </button>
                  ))}
                  {hits.map((x) => (
                    <PaneRow key={x.pane.id} pane={x.pane.id} where={wsLabelOf(layout, x.ws)} />
                  ))}
                  {!panelHits.length && !hits.length && (
                    <p className="px-1 py-6 text-center text-[12px] text-muted-foreground">
                      {t(panelSearch.length ? "unifiedSidebar.noPanelMatch" : "unifiedSidebar.noMatch")}
                    </p>
                  )}
                </div>
              )}
              {/* Keep the panel's portal target across searches too, so clearing the filter doesn't rebuild its list. */}
              {hosted && (
                <div ref={setCodeSlot} data-code-slot className={searching ? "hidden" : replaced ? "flex flex-1 flex-col" : roomy ? undefined : "peer/slot"} />
              )}
              {!searching && (
                <>
                  {/* Code's default list: all there is in Code mode; under the panel's part, or left out, when hosted */}
                  {/* Up by its own top padding: NewChatRow is right above and already leaves the gap the groups have between them.
                      Hosted, only while the panel's slot is empty (Code itself is a host with nothing in it) */}
                  {!replaced && (
                    <div className={cn(!roomy && (hosted ? "peer-empty/slot:-mt-1.5" : "-mt-1.5"))}>
                      <CodeList />
                    </div>
                  )}
                  {/* Code's footer (terminal, new workspace; a new conversation is NewChatRow, above). Not under a panel that draws the whole list: its rows are
                      tasks, not tabs, and it has its own + to start one (the person, 2026-11-25: 去掉新 tab，终端也去掉) */}
                  {!replaced && (
                    <div className="mt-1 flex gap-1 px-0.5">
                      <FootButton onClick={() => (toggleOverview(false), openTerminal("tab"))} title={t("unifiedSidebar.terminalHint")}>
                        <SquareTerminal className="size-3.5" /> {t("unifiedSidebar.terminal")}
                      </FootButton>
                      <FootButton onClick={() => set({ dialog: { kind: "newWorkspace" } })} title={t("unifiedSidebar.newGroupHint")}>
                        <Plus className="size-3.5" /> {t("unifiedSidebar.newGroup")}
                      </FootButton>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
        {/* What a panel's code puts under the list (core UnderList): other panels' pages, a browser */}
        {!searching && !panelMenu?.length && !roomy && <UnderListSlot />}
        {/* The phone's drawer: a chip per piece instead, each opening it full screen */}
        {!searching && roomy && <DrawerSlot />}
        {className && <SidebarBottom sidebarToggle />}
        <TabDragLayer />
      </div>
    </Roomy.Provider>
  );
}

/**
 * Code's default list, a part like any a panel puts into the frame (core CodeList): "active" on top (the agents at
 * work, across workspaces), then the project's workspaces as groups, each row a pane. In Code mode it is the whole
 * list; a panel hosting Code gets it under its own part (list="add"), or leaves it out and groups the same panes its
 * own way (list="replace").
 */
/**
 * Code's list drawn in another panel's split (core CodeView in a pane): what changes there, and nothing else. It reads
 * and acts on Code's own layout (store asCode / inCode), opens a conversation in that pane instead of going to its tab
 * (open), and starts one there (start). What would put Code's panes into the screen around it isn't offered: dragging
 * a row or a group, opening beside, a new terminal. docs/dev/OWNERSHIP.md rule 3.
 */
type InPane = { open: (session: string) => void; start: (ws: Workspace) => void };
const InPaneList = createContext<InPane | null>(null);

/** useStore as the list sees it: Code's own state when drawn in another panel's split. */
function useListStore<T>(pick: (s: State) => T): T {
  const inPane = useContext(InPaneList);
  return useStore((s) => pick(inPane ? asCode(s) : s));
}

/** Code's list in another panel's split (core CodeView in a pane): the same CodeList, acting on Code's layout. */
export function CodeListInPane({ open, start }: InPane) {
  const value = useMemo(() => ({ open, start }), [open, start]);
  // Every handler of the list, its menus included (portaled, but React events bubble through portals), runs in an
  // inCode scope, so the actions it calls (get, setLayout) act on Code's panes
  const scope = (e: { type: string }) => inCodeForEvent(e.type);
  // On a phone its rows are a finger's size, as in the drawer (Roomy): the frame that says so isn't around it here
  const phone = usePhone();
  const now = useNow(phone);
  const roomy = useMemo(() => (phone ? { now } : null), [phone, now]);
  return (
    <InPaneList.Provider value={value}>
      <Roomy.Provider value={roomy}>
        <div onClickCapture={scope} onKeyDownCapture={scope} onPointerUpCapture={scope} onAuxClickCapture={scope}>
          <CodeList />
        </div>
      </Roomy.Provider>
    </InPaneList.Provider>
  );
}

export function CodeList() {
  const inPane = useContext(InPaneList);
  const layout = useListStore((s) => s.layout);
  const sessions = useStore((s) => s.sessions);
  const unread = useStore((s) => s.unread);
  const phone = usePhone();
  // Unconditional for the same reason as App's overviewOn: a skipped hook crashes when `phone` flips.
  const overviewOn = useStore((s) => s.overview.on);
  const gridOn = phone && overviewOn;
  const gridFocus = useStore((s) => s.overview.focus);
  useStore((s) => s.addonVersion);
  const tiles = useOverviewIds().split(",").filter(Boolean);
  // Held still while ⌘ is down, so the numbers don't move under ⌘1–9 (lib/modHeld.ts)
  // Read as the list sees it: in another panel's split, Code's panes are what "active" is found among
  const frozen = useModFrozen();
  const activeIds = frozenOrder(
    useListStore((s) => activeIdsOf(s).join(","))
      .split(",")
      .filter(Boolean),
    frozen,
  );
  const numbers = useModShown();
  // Counts for the ⋯ menu; recomputed on every render of the list, which already follows sessions and the overview
  const doneN = useListStore((s) => doneActiveIds(s).length);
  const outN = useListStore((s) => workingOutIds(s).length);
  const allProjects = useListStore((s) => activeAllProjects(s));
  const [folded, setFolded] = useFolded();
  const [activeFolded, setActiveFolded] = useLocal(ACTIVE_FOLD_KEY, false);
  // In the phone drawer (the frame says so): roomier rows and titles
  const roomy = !!useContext(Roomy);
  const workKey = useWorkProject();
  const hosted = useListStore((s) => !!codeHost(s));
  const list = spaceWorkspaces(layout);
  // A hosting panel lists its own conversations in its part above (the secretary's workers): not again in the
  // workspace their pane sits in, nor under "active". The workspace's title says how many of them work in its folder.
  // In Code mode too, any panel's (overviewState.panelOwned): Code and the panels are kept apart both ways.
  const theirs = (id?: string) => !!id && panelOwned(sessions[id]);
  const groups = sideRows(layout, undefined, sessions);
  // A pane opened from a screen piece on screen (a block under this list) is that piece's, not a row (lib/shownPieces.ts)
  const shownPieces = useShownPieces();
  // A workspace holding nothing but the panel's conversations (made for a worker's directory, where the person has
  // nothing open) isn't listed at all: it would be a title over "empty" for every repository a worker touched
  const onlyTheirs = new Set<string>();
  for (const [id, rows] of groups) {
    const rest = rows.filter((r) => !theirs(r.pane.sessionId) && !openedFromShown(r.pane, shownPieces));
    if (rows.length && !rest.length) onlyTheirs.add(id);
    // Not the new-conversation page either: it is gone as soon as it's left (layout.dropIdleBlanks), and its row was
    // that empty state shown a second time (the person, 2026-12-07: 这行都不显示). The workspace's title stays.
    groups.set(
      id,
      rest.filter((r) => !blankLeaf(r.pane)),
    );
  }
  const panelLive = hosted ? Object.values(sessions).filter((s) => s.tags?.panel === workKey && (s.status === "running" || needsYou(s))) : [];
  const liveIn = (ws: Workspace) => {
    const dir = ws.cwd?.replace(/[\\/]+$/, "");
    return dir ? panelLive.filter((s) => s.cwd === dir || s.cwd?.startsWith(dir + "/")).map((s) => s.id) : [];
  };
  const cur = activeWs(layout);
  // An agent being dragged: "active" turns into a drop target, shown even when empty
  const dragAgent = useDrag()?.session;

  // Switching into a folded group by keyboard (⌃⌘1–9, a notification) unfolds it: otherwise you can't see where you are
  useEffect(() => {
    if (folded.includes(cur.id)) setFolded(folded.filter((x) => x !== cur.id));
  }, [cur.id]);

  const toggleFold = (id: string) => setFolded(folded.includes(id) ? folded.filter((x) => x !== id) : [...folded, id]);

  // "active" can reach other projects (allProjects): find each one's place
  const active = activeIds.flatMap((id) => {
    const loc = locateSession(layout, id);
    if (!loc || theirs(id)) return [];
    const item: Item = { ws: loc.ws, tab: loc.tab, pane: loc.pane, split: leaves(loc.tab.root).length > 1, s: sessions[id] };
    return [item];
  });
  const gridFocusId = gridFocus && tiles.includes(gridFocus) ? gridFocus : tiles[0];

  // Each conversation's children with no pane (helpers an agent started with `gerdr session new`), listed under its
  // row while they work or wait on someone, as Claude Code shows its subagents: one that finished is gone from the
  // list and comes back when its parent sends it more (ui openSessionNear gives them no pane). Once one has a pane it
  // is a row of its own like any other.
  const childrenOf = new Map<string, SessionSummary[]>();
  for (const c of Object.values(sessions)) {
    if (!c.parent || theirs(c.id) || !(c.status === "running" || c.status === "starting" || c.status === "waiting")) continue;
    if (locateSession(layout, c.id)) continue;
    childrenOf.set(c.parent, [...(childrenOf.get(c.parent) ?? []), c]);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => a.createdAt - b.createdAt);
  const childRows = (parent?: string) =>
    parent
      ? childrenOf.get(parent)?.map((c) => (
          <div key={c.id} className="relative pl-5 max-md:pl-6" title={c.cwd}>
            <CornerDownRight className="pointer-events-none absolute top-2 left-2 size-3 text-muted-foreground/60 max-md:top-3.5" />
            <LooseRow session={c.id} onPick={() => showInCodeView(c.id)} />
          </div>
        ))
      : null;

  const flatRow = (x: Item, top = false, num?: number) => {
    const p = rowProps(x.ws, x.tab, x.pane, x.split);
    const id = x.s?.id;
    return (
      <Fragment key={x.pane.id}>
        <Row
          {...p}
          where={wsLabelOf(layout, x.ws)}
          top={top}
          num={num}
          // In the grid, a row of "active" picks its tile instead of leaving the grid
          current={top && gridOn ? id === gridFocusId : p.current}
          // The drawer closes once the tile has loaded: closing at once showed the tile we came from first (lib/catchup)
          onPick={top && gridOn && id && tiles.includes(id) ? () => (focusTile(id), markRead(id), whenCaughtUp(id, () => set({ drawer: false }))) : undefined}
        />
        {childRows(id)}
      </Fragment>
    );
  };

  const rowProps = (ws: Workspace, tab: Tab, pane: PaneLeaf, inSplit: boolean) => {
    const s = pane.sessionId ? sessions[pane.sessionId] : undefined;
    const here = !gridOn && ws.id === cur.id && tab.id === cur.activeTab;
    return {
      tab,
      pane,
      s,
      inSplit,
      unread: !!(s && unread[s.id]),
      inActive: !!(s && activeIds.includes(s.id)),
      // In a split, the focused pane is the current one; its neighbours get a lighter tint (they're on screen too)
      current: here && (!inSplit || tab.focus === pane.id),
      visible: here && inSplit,
      inActiveTab: tab.id === cur.activeTab,
      groupDir: ws.cwd ? basename(ws.cwd) : undefined,
    };
  };

  return (
    // data-ws-groups: the groups a dragged group title reorders among (TabDrag.tsx startWsDrag)
    <div className="pt-1.5" data-ws-groups>
      {(active.length > 0 || gridOn || allProjects || dragAgent) && (
        // data-active-drop: drop an agent here to put it in (TabDrag.tsx)
        <div data-active-drop className="mb-1 border-b pb-1.5">
          <div
            role="button"
            className="group/act flex h-7 w-full cursor-default items-center gap-1 rounded-md pr-1 pl-1.5 text-[11px] font-medium text-muted-foreground select-none hover:bg-accent/60 hover:text-foreground"
            title={t("unifiedSidebar.activeHint")}
            onClick={() => setActiveFolded(!activeFolded)}
          >
            {/* The margin lines the title up with the rows' titles below (row icon + gap-2 vs chevron + gap-1) */}
            <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", roomy ? "mr-1.5" : "mr-1", !activeFolded && "rotate-90")} />
            <span className="flex-1 truncate text-left">
              {t("unifiedSidebar.active")}
              {allProjects && <span className="font-normal">{t("unifiedSidebar.allProjects")}</span>}
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="flex size-5 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
                  title={t("unifiedSidebar.activeSettings")}
                  onClick={(e) => e.stopPropagation()}
                >
                  <Ellipsis className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                <DropdownMenuCheckboxItem checked={allProjects} onCheckedChange={(v) => setActiveAllProjects(!!v)}>
                  {t("unifiedSidebar.showAllProjects")}
                </DropdownMenuCheckboxItem>
                <div className="px-2 pb-1 text-[11px] text-muted-foreground">{t("unifiedSidebar.perProject")}</div>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!outN} onClick={restoreWorking}>
                  <ListPlus /> {outN ? t("unifiedSidebar.restoreWorkingN", { n: outN }) : t("unifiedSidebar.restoreWorking")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!doneN} onClick={clearActive}>
                  <Eraser /> {doneN ? t("unifiedSidebar.clearDoneN", { n: doneN }) : t("unifiedSidebar.clearDone")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* The grid covers the whole screen: not from Code's list in another panel's split */}
            {phone && !inPane && (
              <button
                className={cn("flex h-5 items-center gap-1 rounded-sm px-1", gridOn ? "bg-brand/15 text-foreground" : "hover:bg-muted hover:text-foreground")}
                title={gridOn ? t("unifiedSidebar.gridOff") : t("unifiedSidebar.gridOn", { n: MAX_TILES })}
                // On a phone the overview sits behind the drawer: close it
                onClick={(e) => (e.stopPropagation(), toggleOverview(!gridOn), set({ drawer: false }))}
              >
                <GalleryHorizontalEnd className={cn("size-3", gridOn && "text-brand")} />
                {t("unifiedSidebar.grid")}
              </button>
            )}
          </div>
          {!activeFolded && <div>{active.map((item, i) => flatRow(item, true, numbers && i < 9 ? i + 1 : undefined))}</div>}
          {/* Only when empty: a row appearing mid-drag would push the rows under the pointer */}
          {dragAgent && !active.length && !activeFolded && (
            <div className="py-1 pl-[26px] text-[12px] text-muted-foreground">{t("unifiedSidebar.dropToActive")}</div>
          )}
        </div>
      )}
      {list.map((ws, wi) =>
        onlyTheirs.has(ws.id) ? null : (
          <Group
            key={ws.id}
            ws={ws}
            index={wi}
            last={wi === list.length - 1}
            folded={folded.includes(ws.id)}
            onFold={() => toggleFold(ws.id)}
            sessions={sessions}
            unread={unread}
            current={ws.id === cur.id}
            rows={groups.get(ws.id) ?? []}
            panelLive={liveIn(ws)}
          >
            {/* One row per pane, wherever it was dragged to (layout.sideRows): the panes of a split aren't tied together here,
                  the ones on screen just light up. data-side-row(s) / data-pinned: drag a row among the pinned ones to pin it there (TabDrag.tsx) */}
            {groups.get(ws.id)?.map((r) => (
              <Fragment key={r.pane.id}>
                <div data-side-row={r.pane.id} data-pinned={r.pinned || undefined}>
                  <Row {...rowProps(r.ws, r.tab, r.pane, leaves(r.tab.root).length > 1)} groupId={ws.id} pinned={!!r.pinned} />
                </div>
                {childRows(r.pane.sessionId)}
              </Fragment>
            ))}
            {!groups.get(ws.id)?.length && <div className="py-1 pl-[26px] text-[12px] text-muted-foreground">{t("unifiedSidebar.emptyGroup")}</div>}
          </Group>
        ),
      )}
    </div>
  );
}

/**
 * Starts a conversation, first thing in Code's list and outside its scrolling area, so it is there however long the list
 * is, with "active" empty or the groups folded. A row of its own, not a + on "active"'s title: that section isn't drawn
 * while empty, and a + there reads as "add to active". It was a button under the last group, where it wasn't found (the person,
 * 2026-12-24). Not above a panel's own list (list="replace"): that has its own + (see the footer).
 */
function NewChatRow({ roomy }: { roomy: boolean }) {
  return (
    // The list's padding and gutter, so the row is as wide as the ones under it and its icon sits over their chevrons.
    // pr-[7px]: the keys end where the icons in the 20px buttons below (+, ⋯) and in the header above do
    <div className={cn("shrink-0 px-1.5 pt-1.5", !roomy && "pb-1", SCROLL_GUTTER)}>
      <button
        type="button"
        className={cn(
          "flex w-full items-center gap-1 rounded-md pr-[7px] pl-1.5 text-[12px] font-medium text-foreground/80 hover:bg-accent/60 hover:text-foreground",
          roomy ? "h-9" : "h-7",
        )}
        title={t("unifiedSidebar.newTabHint")}
        onClick={() => (toggleOverview(false), addTab())}
      >
        <Plus className={cn("size-3.5 shrink-0", roomy ? "mr-1.5" : "mr-1")} />
        <span className="min-w-0 flex-1 truncate text-left">{t("unifiedSidebar.newChat")}</span>
        <ActionKeys action="newTab" />
      </button>
    </div>
  );
}

function FootButton({ onClick, title, children }: { onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      title={title}
      className="flex h-7 flex-1 items-center justify-center gap-1 rounded-md text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * A row's icon, with its ⌘1–9 number laid over it while ⌘ is held: the number fills the icon's own box, so it lines up
 * whatever the row's padding or the icon's size, and nothing on the row moves. See-through, so the icon still shows.
 */
/**
 * A row's icon, with what is laid over it: its ⌘ number, or a small corner mark when the row is kept at the top of its
 * group. On the icon rather than beside it so it costs the title no width (asked for); a line between the kept rows and
 * the rest read as a level the groups themselves don't have.
 */
function IconSlot({ n, pinned, children }: { n?: number; pinned?: boolean; children: React.ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      {children}
      {pinned && !n && (
        <span className="absolute -right-1 -bottom-1 flex size-2.5 items-center justify-center rounded-full bg-sidebar text-muted-foreground">
          <ArrowUpToLine className="size-2" strokeWidth={3} />
        </span>
      )}
      {!!n && (
        <span className="absolute inset-0 flex items-center justify-center rounded-[3px] bg-background/70 text-[10px] leading-none font-semibold text-foreground tabular-nums ring-1 ring-border/70">
          {n}
        </span>
      )}
    </span>
  );
}

function Group({
  ws,
  index,
  last,
  folded,
  onFold,
  sessions,
  unread,
  current,
  rows,
  panelLive,
  children,
}: {
  ws: Workspace;
  index: number;
  last: boolean;
  folded: boolean;
  onFold: () => void;
  sessions: Record<string, SessionSummary>;
  unread: Record<string, true>;
  current: boolean;
  rows: SideRow[];
  /** Conversations of the hosting panel at work in this workspace's folder (listed in the panel's part, not here). */
  panelLive: string[];
  children: React.ReactNode;
}) {
  const layout = useListStore((s) => s.layout);
  const inPane = useContext(InPaneList);
  // In another panel's split a new tab is a new conversation shown in that pane (a blank tab of Code's would be out of sight)
  const newTab = () => (inPane ? onScreen(() => inPane.start(ws)) : (toggleOverview(false), addTab({ workspaceId: ws.id, cwd: ws.cwd })));
  const others = spaceList(layout).filter((sp) => sp.id !== spaceOf(ws));
  const label = applyWorkspaceLabel(ws, index, ws.name);
  const n = rows.length;
  // Muted (do not disturb): the rows keep their own dots, but the title says nothing about them
  const muted = !!ws.muted;
  const waiting = muted ? 0 : rows.filter((r) => needsYou(r.pane.sessionId ? sessions[r.pane.sessionId] : undefined)).length;
  const edit = () => set({ dialog: { kind: "editWorkspace", id: ws.id } });
  const roomy = !!useContext(Roomy);
  return (
    <div className="mt-1 first:mt-0" data-ws-group={ws.id}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {/* data-ws-id: dropping a sidebar row here lists it at the end of this group; a tab from the tab bar moves here.
              Dragging the title itself reorders the groups (TabDrag.tsx) */}
          <div
            data-ws-id={ws.id}
            onPointerDown={(e) => !inPane && startWsDrag(e, ws.id, label)}
            role="button"
            className={cn(
              "group/ws flex cursor-default items-center gap-1 rounded-md pr-1 pl-1.5 text-[12px] select-none hover:bg-accent/60",
              roomy ? "h-9" : "h-7",
              "data-[state=open]:ring-1 data-[state=open]:ring-brand/60 data-[state=open]:ring-inset",
            )}
            onClick={onFold}
            title={ws.cwd ? ws.cwd : undefined}
          >
            {/* The margin lines the group name up with its rows' titles (row icon + gap-2 vs chevron + gap-1) */}
            <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", roomy ? "mr-1.5" : "mr-1", !folded && "rotate-90")} />
            <span className={cn("min-w-0 truncate font-semibold", current ? "text-foreground" : "text-foreground/80")}>{label}</span>
            {ws.cwd && basename(ws.cwd) !== label && <span className="min-w-0 truncate text-[11px] text-muted-foreground">{basename(ws.cwd)}</span>}
            {muted && (
              <span title={t("unifiedSidebar.mutedHint")} className="flex shrink-0">
                <BellOff className="size-3 text-muted-foreground" />
              </span>
            )}
            <span className="flex-1" />
            {panelLive.length > 0 && (
              <button
                className="flex h-4 shrink-0 items-center gap-1 rounded-full bg-brand/15 px-1.5 text-[10px] font-medium text-brand hover:bg-brand/25"
                title={t("unifiedSidebar.panelLiveHint", { n: panelLive.length })}
                onClick={(e) => {
                  e.stopPropagation();
                  showInCodeView(panelLive[0]);
                }}
              >
                <Orbit className="size-2.5" />
                {panelLive.length}
              </button>
            )}
            {folded && waiting > 0 ? (
              <span className="mr-[3px] shrink-0 rounded-full bg-bad px-1.5 text-[10px] leading-4 font-semibold text-white">
                {t("unifiedSidebar.waitingN", { n: waiting })}
              </span>
            ) : (
              // mr: ends where the + that takes its place on hover does (its icon is 3px in from the button's edge)
              <span className="mr-[3px] flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums group-hover/ws:hidden">
                {folded && !muted && <WsDot w={ws} sessions={sessions} unread={unread} hideIdle />}
                {n}
              </span>
            )}
            <button
              className="hidden size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground group-hover/ws:flex hover:bg-muted hover:text-foreground"
              title={t("unifiedSidebar.newTabInGroup")}
              onClick={(e) => {
                e.stopPropagation();
                newTab();
              }}
            >
              <Plus className="size-3.5" />
            </button>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={newTab}>
            <Plus /> {t("unifiedSidebar.newTab")}
          </ContextMenuItem>
          {!inPane && (
            <ContextMenuItem
              onClick={() => {
                toggleOverview(false);
                selectWorkspace(ws.id);
                openTerminal("tab");
              }}
            >
              <SquareTerminal /> {t("unifiedSidebar.newTerminal")}
            </ContextMenuItem>
          )}
          {/* The dialog acts once it's closed, outside the click's inCode scope: on the panes on screen */}
          {!inPane && (
            <ContextMenuItem onClick={edit}>
              <Pencil /> {t("unifiedSidebar.editEllipsis")}
            </ContextMenuItem>
          )}
          <ContextMenuItem onClick={() => muteWorkspace(ws.id, !muted)} title={t("unifiedSidebar.muteHint")}>
            {muted ? (
              <>
                <Bell /> {t("unifiedSidebar.unmute")}
              </>
            ) : (
              <>
                <BellOff /> {t("unifiedSidebar.mute")}
              </>
            )}
          </ContextMenuItem>
          {/* Reordering on a touch screen, where the title can't be dragged (scrolling and this long-press menu own the finger) */}
          {index > 0 && (
            <ContextMenuItem onClick={() => moveWorkspace(ws.id, index - 1)}>
              <ArrowUp /> {t("unifiedSidebar.moveUp")}
            </ContextMenuItem>
          )}
          {!last && (
            <ContextMenuItem onClick={() => moveWorkspace(ws.id, index + 1)}>
              <ArrowDown /> {t("unifiedSidebar.moveDown")}
            </ContextMenuItem>
          )}
          {others.length > 0 && (
            <ContextMenuSub>
              <ContextMenuSubTrigger>{t("unifiedSidebar.moveToProject")}</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                {others.map((sp) => (
                  <ContextMenuItem key={sp.id} onClick={() => moveWorkspaceToSpace(ws.id, sp.id)}>
                    {sp.name}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onClick={() => closeWorkspace(ws.id)}>
            <CircleX /> {t("unifiedSidebar.closeGroup")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {!folded && (
        // Not indented: a row's icon (pl-1) sits under the title's chevron (px-1), as in 进行中; the bold titles show the levels
        <div data-side-rows={ws.id}>{children}</div>
      )}
    </div>
  );
}

// Memoised, and every prop is either stable or changes only for the rows it concerns: switching tabs re-renders the
// sidebar (it shows which row is current), and every row with its menu re-rendered with it (tools/scrolltest/tabrenders.mjs).
// So no callbacks made per render and no "which tab is active" handed to every row: it's read when the menu acts.
const Row = memo(function Row({
  tab,
  pane,
  s,
  inSplit,
  unread,
  inActive,
  top,
  onPick,
  current,
  visible,
  inActiveTab,
  where,
  below,
  time: rowTime,
  timeBelow,
  num,
  groupDir,
  groupId,
  pinned,
  untitled,
  label: ownLabel,
  icon,
  onBeside,
  menu,
  drag,
  splitDrag,
}: {
  /** Unset for a row with no pane (LooseRow): a conversation whose tab is closed, or a panel's row with none at all. */
  tab?: Tab;
  pane?: PaneLeaf;
  s?: SessionSummary;
  inSplit: boolean;
  unread: boolean;
  inActive: boolean;
  /** A row of the "active" section: its ✕ and middle click take it off the section instead of closing the tab. */
  top?: boolean;
  /** Replaces going to the pane (the grid picks a tile). */
  onPick?: () => void;
  current: boolean;
  visible: boolean;
  /** This row's tab is the one on screen. */
  inActiveTab: boolean;
  /** Shown instead of the directory (rows of "active", out of their group; a panel's own label, e.g. a coloured repository). */
  where?: React.ReactNode;
  /** A line of the caller's under the row, part of it (core CodeRow `below`). */
  below?: React.ReactNode;
  /** Fallback timestamp (ms) when the row has no conversation (core CodeRow `time`). */
  time?: number;
  /** The row's time ends `below` instead of the second line, on both phone and desktop (core CodeRow `timeBelow`). */
  timeBelow?: boolean;
  /** Its ⌘1–9 number, while ⌘ is held (rows of "active"). */
  num?: number;
  /** The folder of the row's workspace: its group's header already says it, so a row there in the same folder doesn't. */
  groupDir?: string;
  /** The group (workspace) listing this row, for keeping it at the top there; unset in "active". */
  groupId?: string;
  /** Kept at the top of its group (layout.sideRows pins) instead of sorting by activity. */
  pinned?: boolean;
  /** The title while its conversation has none (PaneRow). */
  untitled?: string;
  /** LooseRow: the title when there is no conversation to take it from. */
  label?: string;
  /**
   * Drawn instead of the kind's icon when there is no conversation (core CodeRow `icon`). A pane's row given one is an
   * item of the panel's list, so its title isn't dimmed either: open sites read as the disabled ones beside closed ones.
   */
  icon?: React.ReactNode;
  /** LooseRow: 在右侧分屏打开 for a conversation that has no pane to move. */
  onBeside?: () => void;
  /** LooseRow: the menu's own items when there is no conversation for the hosting panel's useCodeRowMenu to go by. */
  menu?: () => CodeMenuItem[];
  /** LooseRow: what it carries to a panel's group (useCodeRowDrop's `drag`); a pane's row is dragged as a pane instead. */
  drag?: { type: string; data: string };
  splitDrag?: boolean;
}) {
  // "Active" is a section of Code's own list. Where a panel draws the whole list (CodeView list="replace") there is
  // no such section to join or leave, and the panel's own groups may well be called the same: a task's menu read
  // 移出进行中 (ours) right above 移到进行中 (the panel's status)
  const inPane = useContext(InPaneList);
  const noActive = useListStore((st) => codeHost(st)?.list === "replace");
  // Read so the × follows a panel taking close (hostedClosable below)
  useListStore((st) => hostTasks(st));
  const label = pane ? paneLabel(pane, s) : { title: s ? titleNow(s) || basename(s.cwd) : (ownLabel ?? ""), sub: s ? basename(s.cwd) : "" };
  const title = s && !titleNow(s) && untitled ? untitled : label.title;
  const sub = label.sub === groupDir ? "" : label.sub;
  // A row is named by what is in its pane, the conversation's title. Tabs had names of their own too, shown before
  // the title and renamed from this row (double click, 重命名 Tab right above 重命名会话): two names for one row, and
  // nobody could say what the tab's was for (the person, 2026-11-25). The row no longer shows or edits it.
  // The view's own close, as ⌘W (actions/close.ts): where a panel draws the list, closing means its thing, not Code's
  const close = () => pane && closeAt(pane.id, !inSplit);
  const onActive = (on: boolean) => s && (on ? addActive([s.id]) : removeActive(s.id));
  const dismiss = top && s ? () => onActive(false) : close;
  // Where a panel draws the whole list its rows are tasks, not tabs: there's nothing to close on one (the person,
  // 2026-11-25: the × on a task's row, as ⌘W, closed a "window" the list never shows). A part of a split and a new
  // conversation not spoken to yet still close, the same ones ⌘W closes there (hostedClosable)
  const noClose = !pane || (noActive && !hostedClosable(pane.id));
  // A middle click is ⌘W on this row (the person, 2026-12-07), so on a panel's task, which shows no ×, it still goes
  // to the panel's own close (a task board asks where the task goes now); a row with no pane hands it the conversation
  const middle = () => {
    if (!noClose) return dismiss();
    if (!noActive || !s) return;
    if (pane) closeAt(pane.id, !inSplit);
    else codeCloseFallback("", s.id);
  };
  // Already in the tab on screen (alone or in its split): nothing to put beside it
  const canBeside = !inPane && (pane ? !inActiveTab : !!onBeside);
  const openBeside = () => {
    if (!pane || !tab) return onBeside?.();
    // Into the tab on screen, on its right: a lone tab moves over whole, a pane of a split moves on its own
    const activeTabId = activeWs(get().layout).activeTab;
    toggleOverview(false);
    if (inSplit) movePane(pane.id, { tabId: activeTabId, side: "right" });
    else mergeTab(tab.id, activeTabId, undefined, "right");
  };
  const Icon = pane?.term
    ? SquareTerminal
    : pane?.file?.folder
      ? FolderOpen
      : pane?.file
        ? FileText
        : pane?.sub
          ? Columns2
          : pane?.browser
            ? Globe
            : SquareDashed;
  // Picked and still loading after a moment (the drawer stays open till then, App.tsx): say so on the row itself
  const loading = useSlowCatchUp(current ? s?.id : undefined);
  const roomy = useContext(Roomy);
  const place = where ?? sub;
  const oneLine = !!roomy && !place && !s?.host;
  // Only a dot that shows takes room: an idle row kept an empty column for it, and its folder name stood 16px left of
  // the group's count (the person, 2026-12-24: flush right, as the Superagent panel's rows)
  const status = dotStatus(s);
  const dot = (dotRank(status, !!unread) < 9 || status === "starting") && <StatusDot status={status} unread={unread} />;
  // In a phone task the dot belongs to the title, leaving the time under it flush with the summary's right edge.
  const dotInTitle = !!roomy && !!below && !oneLine;
  // The time ends the caller's line under the row instead (CodeRow timeBelow): on a phone (two lines of its own) and on desktop
  const timeLow = !!timeBelow && !!below && (!roomy || !oneLine);
  const desktopNow = useNow(!roomy && timeLow);
  const now = roomy ? roomy.now : desktopNow;
  const term = !!pane?.term;
  const splitSession = splitDrag ? s?.id : undefined;
  // Nothing said in a conversation yet: no time (it hasn't moved). Without a conversation (e.g. a To do row), fall back to `time`.
  const at = s ? (s.lastSeq ? s.updatedAt : undefined) : rowTime;
  const runningNow = s?.status === "running" && !!s.turn;
  // On desktop a running conversation already shows <Elapsed> on the title line; don't repeat it under the row
  const timeText = runningNow ? roomy ? <Elapsed since={s.turn!.startedAt} /> : null : at ? ago(at, now) : null;
  const time = (roomy || timeLow) && timeText && (
    <span
      className="shrink-0 text-[11px] font-normal text-muted-foreground tabular-nums"
      title={at ? new Date(at).toLocaleString() : s ? new Date(s.updatedAt).toLocaleString() : ""}
    >
      {timeText}
    </span>
  );
  const pick = () => {
    // In another panel's split a pick shows the conversation in that pane, on screen: out of the inCode scope
    if (inPane && (s || onPick)) return onScreen(() => (onPick ? onPick() : s && (inPane.open(s.id), markRead(s.id))));
    // A terminal / browser / file can only show in Code: focus it in Code's layout (still in the click's inCode
    // scope), then show Code. A click that did nothing read as broken
    if (inPane && pane) return (goPane(pane.id), onScreen(showCodePanel));
    if (onPick) return onPick();
    if (pane) goPane(pane.id, s?.id);
    // The drawer closes when the pane in front changes (App.tsx); tapping the one you're already on changes nothing
    if (current) set({ drawer: false });
  };
  /*
   * In the drawer a finger's tap goes on `pointerup`, not `click` (measured on the old phone pane list): with the
   * keyboard up from the search box, the same tap first drops the keyboard, the page's height changes, the list reflows and the
   * browser sends the click elsewhere or not at all — "the first tap only closes the keyboard". Touch pointers are
   * implicitly captured, so pointerup lands on the row pointerdown did. A hold is the long-press menu, not a tap.
   */
  const down = useRef<{ x: number; y: number; t: number } | null>(null);
  const took = useRef(0);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="button"
          data-row-current={current || undefined}
          // Drag onto a pane (split beside it) or onto another group (move the tab there): TabDrag.tsx
          onPointerDown={(e) => {
            down.current = roomy && e.pointerType !== "mouse" ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
            if (inPane) return;
            if (splitSession) startSessionSplitDrag(e, splitSession, { label: title, agent: s?.agent }, pane ? undefined : drag);
            else if (pane) startPaneDrag(e, pane.id, { label: title, agent: s?.agent, term });
            else if (drag) startLooseDrag(e, drag, { label: title, agent: s?.agent });
          }}
          onPointerCancel={() => (down.current = null)}
          onPointerUp={(e) => {
            const d = down.current;
            down.current = null;
            // Moved more than 10px = scrolling the list (pointercancel doesn't always come)
            if (!d || e.timeStamp - d.t > 450 || Math.abs(e.clientX - d.x) > 10 || Math.abs(e.clientY - d.y) > 10) return;
            took.current = e.timeStamp;
            pick();
            eatNextClick();
          }}
          onClick={(e) => e.timeStamp - took.current > 800 && pick()}
          onDoubleClick={() => s && set({ dialog: { kind: "rename", target: "session", id: s.id, value: s.title ?? "" } })}
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
          onAuxClick={(e) => e.button === 1 && (e.preventDefault(), middle())}
          className={cn(
            "group relative cursor-default rounded-md text-[12px] select-none",
            // With a line under it (`below`) the row is this box and the line together: one thing to hover, click,
            // right-click and drag. The row's own layout then moves to the inner box
            !below && ROW_LAYOUT,
            !below && (roomy ? "min-h-11 py-1.5" : "h-7"),
            current ? "bg-accent" : visible ? "bg-accent/40" : "hover:bg-accent/60",
            "data-[state=open]:ring-1 data-[state=open]:ring-brand/60 data-[state=open]:ring-inset",
          )}
        >
          {loading && <BorderFlow />}
          <RowBox below={below} after={timeLow ? time : undefined} roomy={!!roomy} oneLine={oneLine}>
            <IconSlot n={num} pinned={pinned}>
              {s ? (
                <AgentIcon agent={s.agent} className={cn("shrink-0", roomy ? "size-4" : "size-3.5")} />
              ) : icon ? (
                <span className={cn("flex shrink-0 items-center justify-center", roomy ? "size-4" : "size-3.5")}>{icon}</span>
              ) : pane?.panel ? (
                // A panel's page: its panel's own icon, as the phone's drawer shows it (PhoneBar PaneGlyph). The kind's
                // dashed square made an open page look like another kind of thing than the panel's own unopened rows
                <PanelGlyph panelKey={pane.panel.key} className={cn("shrink-0 text-muted-foreground", roomy ? "size-4" : "size-3.5")} />
              ) : (
                <Icon className={cn("shrink-0 text-muted-foreground", roomy ? "size-4" : "size-3.5")} />
              )}
            </IconSlot>
            {roomy ? (
              // Two lines: what it is, then where it is and how long ago it last moved (running: for how long). With nothing
              // to say where (its group's header already does), one line: a second line holding only the
              // time left the title and time on different lines with the icon between them (reported)
              <span className="min-w-0 flex-1 leading-tight">
                <span className="flex items-center gap-1.5">
                  <span className={cn("min-w-0 flex-1 truncate", term && "font-mono text-[11.5px]", !s && pane && !term && !icon && "text-muted-foreground")}>
                    {title}
                  </span>
                  {oneLine && time}
                  {dotInTitle && dot}
                </span>
                {!oneLine && (
                  <span className="mt-0.5 flex items-center gap-1.5 text-[11px] font-normal text-muted-foreground">
                    <HostTag session={s} />
                    <span className="min-w-0 flex-1 truncate">{place}</span>
                    {!timeLow && time}
                  </span>
                )}
              </span>
            ) : (
              <>
                <span className={cn("min-w-0 flex-1 truncate", term && "font-mono text-[11.5px]", !s && pane && !term && !icon && "text-muted-foreground")}>
                  {title}
                </span>
                <HostTag session={s} className={cn("py-0.5", !noClose && "group-hover:hidden")} iconOnly />
                <span className={cn("flex max-w-[40%] shrink-0 items-center text-[11px] text-muted-foreground", !noClose && "group-hover:hidden")}>
                  {s?.status === "running" && s.turn ? <Elapsed since={s.turn.startedAt} /> : <span className="truncate">{where ?? sub}</span>}
                </span>
              </>
            )}
            {!noClose && (
              <button
                className="-mr-0.5 hidden size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground group-hover:flex hover:text-foreground"
                title={top && s ? t("nav.removeActive") : inSplit ? t("unifiedSidebar.closeCell") : t("unifiedSidebar.closeTab")}
                onClick={(e) => (e.stopPropagation(), dismiss())}
              >
                <X className="size-3" />
              </button>
            )}
            {!dotInTitle && dot}
          </RowBox>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {s &&
          !noActive &&
          (inActive ? (
            <ContextMenuItem onClick={() => onActive(false)}>
              <PinOff /> {t("nav.removeActive")}
            </ContextMenuItem>
          ) : (
            <ContextMenuItem onClick={() => onActive(true)}>
              <Pin /> {t("unifiedSidebar.addActive")}
            </ContextMenuItem>
          ))}
        {s && unread && (
          <ContextMenuItem onClick={() => markRead(s.id)}>
            <MailCheck /> {t("unifiedSidebar.markRead")}
          </ContextMenuItem>
        )}
        {groupId && pane && (
          <ContextMenuItem onClick={() => pinRow(pane.id, groupId, !pinned)} title={t("unifiedSidebar.pinTopHint")}>
            {pinned ? <ArrowDownWideNarrow /> : <ArrowUpToLine />} {pinned ? t("unifiedSidebar.unpinTop") : t("unifiedSidebar.pinTop")}
          </ContextMenuItem>
        )}
        {canBeside && (
          <ContextMenuItem onClick={openBeside}>
            <SquareSplitHorizontal /> {t("unifiedSidebar.openBeside")}
          </ContextMenuItem>
        )}
        {inSplit && pane && !inPane && (
          <ContextMenuItem onClick={() => (toggleOverview(false), paneToTab(pane.id))}>
            <Columns2 /> {t("unifiedSidebar.splitToTab")}
          </ContextMenuItem>
        )}
        {s && (
          <ContextMenuItem onClick={() => set({ dialog: { kind: "rename", target: "session", id: s.id, value: s.title ?? "" } })}>
            <Pencil /> {t("unifiedSidebar.renameSession")}
          </ContextMenuItem>
        )}
        <RowPanelItems pane={pane?.id ?? ""} session={s?.id} menu={menu} />
        {!noClose && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onClick={close}>
              <CircleX /> {inSplit ? t("unifiedSidebar.closeCell") : t("unifiedSidebar.closeTab")}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
});

/** The hosting panel's items in a row's right-click menu: asked when the menu opens (see Panes.tsx PanelMenuItems). */
function RowPanelItems({ pane, session, menu }: { pane: string; session?: string; menu?: () => CodeMenuItem[] }) {
  // Second levels the person folded or unfolded, over the item's own `open`; each apart, so unfolding one doesn't move
  // the rows under the pointer by folding another above it
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const isOpen = (it: CodeMenuItem) => folds[it.id] ?? !!it.open;
  const items = menu ? menu() : codeMenuItems(pane, session);
  // What gives it up is last, apart from the rest, as in the pane's ⋯
  const end = items.filter((it) => it.place === "end");
  const draw = (it: CodeMenuItem) =>
    it.children?.length ? (
      <Fragment key={it.id}>
        <ContextMenuItem disabled={it.disabled} onSelect={(e) => (e.preventDefault(), setFolds((v) => ({ ...v, [it.id]: !isOpen(it) })))}>
          {it.icon} {it.label}
          <MenuCount n={it.count} />
          <ChevronRight className={cn("ml-auto transition-transform", isOpen(it) && "rotate-90")} />
        </ContextMenuItem>
        {isOpen(it) && (
          <div className="ml-3 border-l pl-1">
            {it.children.map((c) => (
              <ConfirmMenuItem key={c.id} as={ContextMenuItem} item={c} />
            ))}
          </div>
        )}
      </Fragment>
    ) : (
      <ConfirmMenuItem key={it.id} as={ContextMenuItem} item={it} />
    );
  return (
    <>
      {items.filter((it) => it.place !== "end").map(draw)}
      {end.length > 0 && end.length < items.length && <ContextMenuSeparator />}
      {end.map(draw)}
    </>
  );
}

function PanelGlyph({ panelKey, className }: { panelKey: string; className?: string }) {
  const info = usePanelInfo(panelKey);
  return <PanelIcon icon={info?.icon} color={info?.color} className={className} />;
}
