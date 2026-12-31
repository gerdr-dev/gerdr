import { useRef } from "react";
import { Check, ChevronLeft, Columns2, FileText, FolderOpen, Globe, Plus, SquareDashed, SquareTerminal, X } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { PaneLeaf } from "@/lib/layout";
import { panelViewTitle, usePanelInfo } from "@/lib/panels";
import { Button } from "@/components/ui/button";
import { addTab, closeAt, focusPane, panelBack, panelHome, tabName } from "@/lib/actions";
import { setPaneChat } from "@/lib/hostView";
import { activeWs, allLeaves, currentSpace, findLeaf, leaves, phoneRoot, spaceOf } from "@/lib/layout";
import { applyTabLabel } from "@/lib/addons";
import { set, titleNow, useStore } from "@/lib/store";
import { useSwipePages } from "@/lib/phoneSwipe";
import { basename } from "@/lib/actions/shared";
import type { Layout } from "@/lib/layout";
import type { SessionSummary } from "@/lib/types";
import { FadeText } from "./FadeText";
import { AgentIcon, StatusDot } from "./AgentIcon";
import { PanelIcon } from "./PanelIcon";
import { paneLabel } from "./UnifiedSidebar";
import { DrawerButton } from "./DrawerButton";
import { tabStatus } from "./TabBar";
import { t } from "@/lib/i18n";

/**
 * The phone's stand-in for the tab bar: ☰ (the drawer) · where you are · the inbox · new tab. (An overview button used to
 * sit here, opening a separate screen that paged through the conversations; the main view swipes itself now: PhonePager.)
 *
 * A phone shows one pane at a time and a row of small tabs can neither be hit nor fit, so switching tabs / panes is the
 * drawer's job (UnifiedSidebar, roomier rows and a search box on touch); both ☰ and the title open it. This row only
 * says where you are and how many are waiting on you — a badge on ☰, as nothing else on screen shows one waiting in
 * another tab. (There used to be a separate flat pane list here, PaneSwitcher; it listed the same panes as the drawer.)
 */
export function PhoneBar() {
  const layout = useStore((s) => s.layout);
  const sessions = useStore((s) => s.sessions);
  const unread = useStore((s) => s.unread);
  useStore((s) => s.addonVersion);
  const ws = activeWs(layout);
  const tab = ws.tabs.find((t) => t.id === ws.activeTab) ?? ws.tabs[0];
  // The title is the page drawn (PhonePager: the tab held on screen while a switched-to one catches up), so it changes
  // with the page, and the neighbours' titles wait beside it to fade in as a swipe drags their page in (followSwipe)
  const swipe = useSwipePages();
  // The phone shows the focused pane only. When that is already an empty one (the new-session screen), + would only
  // stack another identical tab on top of it, so it's off.
  const drawn = layout.workspaces.flatMap((w) => w.tabs).find((x) => x.id === (swipe.shown ?? tab.id));
  const shown = drawn && findLeaf(drawn.root, drawn.zoom ?? drawn.focus);
  const starting = useStore((s) => !!shown && (!!s.starting[shown.id] || !!s.begun[shown.id]));
  const onNewPage = !!shown && !shown.sessionId && !shown.sub && !shown.term && !shown.file && !shown.browser && !shown.panel && !starting;
  // A pane alone on the screen (its tab's only pane, or the side of a split a phone draws), of any kind: its × is here,
  // and with other panes in its tab the n/m that steps to them, in one spot and at one size whatever kind of pane is
  // shown (Panes.tsx PaneBar leaves them out then). They used to be here for a panel's page only, and in each pane's
  // own bar otherwise: two spots, two sizes, and a crowded conversation bar pushed its × off the edge (2026-12-14)
  const lone = drawn ? phoneRoot(drawn) : undefined;
  const lonePane = lone?.type === "pane" ? lone : undefined;
  const all = lonePane && drawn ? leaves(drawn.root) : [];
  const at = all.findIndex((p) => p.id === lonePane?.id);
  // Every pane alone on screen has its ×, a task's conversation too: it does what ⌘W does there (closeAt: the panel's
  // own close, which asks where the task goes). Without it the bar's buttons moved as the × came and went while
  // stepping through a tab's panes, and an empty slot in its place looked broken (the person, 2026-12-15)
  const closable = !!lonePane;
  // A panel's page alone on screen: its pane bar is left out for this one (Panes.tsx PanelPaneView), so what that bar
  // says goes here — a conversation its list opened in the pane (PanelView.session) or another page of it, with the
  // ‹ back to its list. Without it a phone had no way back, under the panel's bare name (docs/dev/OWNERSHIP.md rule 3).
  // Not over a page that has a way back of its own (panelBack): two ‹ one above the other, going to different places
  const view = lonePane?.panel;
  const viewInfo = usePanelInfo(view?.key ?? "");
  const back = !view
    ? undefined
    : view.session
      ? () => setPaneChat(lonePane!.id, undefined)
      : panelBack(view, viewInfo)
        ? () => panelHome(lonePane!.id)
        : undefined;
  const begun = useStore((s) => (shown && !shown.sessionId ? s.begun[shown.id]?.title : undefined));
  const cur = (begun ? { title: begun, status: "running", unread: false } : undefined) ??
    pageTitle(layout, sessions, unread, swipe.shown ?? tab.id, viewInfo) ?? { title: tabName(tab), ...tabStatus(tab, sessions, unread) };
  const side = ([-1, 1] as const).map((at) => ({ at, p: pageTitle(layout, sessions, unread, at < 0 ? swipe.prev : swipe.next) }));
  // Waiting in this project (the drawer lists this project's panes); other projects' show on the drawer's project switcher
  const space = currentSpace(layout);
  const waiting = new Set(
    allLeaves(layout)
      .filter((x) => spaceOf(x.ws) === space && !x.ws.muted && x.pane.sessionId && sessions[x.pane.sessionId]?.status === "waiting")
      .map((x) => x.pane.sessionId),
  ).size;
  const openDrawer = () => {
    // Drop the keyboard first: with it up, the first tap in the drawer would only close the keyboard
    (document.activeElement as HTMLElement | null)?.blur?.();
    set({ drawer: true });
  };
  return (
    <div data-phone-titlebar className="flex h-11 shrink-0 items-center gap-1 border-b bg-sidebar px-1.5">
      <DrawerButton>
        {waiting > 0 && (
          <span className="absolute top-1 right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-bad px-0.5 text-[9px] leading-none font-semibold text-white tabular-nums">
            {waiting}
          </span>
        )}
      </DrawerButton>
      {back && (
        <Button variant="ghost" size="icon" className="-ml-1 size-9 shrink-0" aria-label={t("codeView.back")} onClick={back}>
          <ChevronLeft className="size-[18px]" />
        </Button>
      )}
      {/* data-titlebar-drag: in a narrow App window the title drags the window instead (index.css); ☰ opens the drawer */}
      <button
        data-titlebar-drag
        className="relative -ml-1.5 flex h-9 min-w-0 flex-1 items-center overflow-hidden rounded-md pr-1.5 pl-0 text-left"
        onClick={openDrawer}
      >
        {/* With a single pane its title bar shows the path instead of the title and dot (Panes.tsx PhonePath), so the dot
            is this session's; with several it sums up the tab */}
        <span data-swipe-title="0" className="flex min-w-0 items-center gap-1.5">
          <FadeText className="min-w-0 text-[13px] font-medium">{cur.title}</FadeText>
          <StatusDot status={cur.status} unread={cur.unread} />
        </span>
        {side.map(
          ({ at, p }) =>
            p && (
              <span
                key={at}
                data-swipe-title={at}
                aria-hidden
                className="pointer-events-none absolute inset-y-0 right-1.5 left-0 flex items-center gap-1.5 opacity-0"
              >
                <FadeText className="min-w-0 text-[13px] font-medium">{p.title}</FadeText>
                <StatusDot status={p.status} unread={p.unread} />
              </span>
            ),
        )}
      </button>
      {/* Square 36px buttons with no gap between them (narrower boxes were tried and felt cramped) */}
      <div className="flex shrink-0 items-center">
        {all.length > 1 && at >= 0 && <PaneStep all={all} at={at} />}
        {closable && (
          <Button variant="ghost" size="icon" className="size-9" aria-label={t("common.close")} onClick={() => closeAt(lonePane!.id)}>
            <X className="size-[18px]" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="size-9"
          aria-label={t("phoneBar.newTab")}
          disabled={onNewPage}
          onClick={() => {
            swipe.commitPick?.();
            addTab();
          }}
        >
          <Plus className="size-[18px]" />
        </Button>
      </div>
    </div>
  );
}

/**
 * A page's title and status dot (PhonePager's keys), matching what the phone draws on screen for that page: a panel's
 * page or chat, the focused pane of a multi-pane tab, else the tab's label (or the conversation's for one with no tab).
 * Used for both the current page and the neighbours fading in during a swipe, so the title never jumps when a swipe lands.
 */
function pageTitle(
  layout: Layout,
  sessions: Record<string, SessionSummary>,
  unread: Record<string, true>,
  key: string | undefined,
  panelInfo?: ReturnType<typeof usePanelInfo>,
) {
  if (!key) return undefined;
  if (key.startsWith("s:")) {
    const ss = sessions[key.slice(2)];
    return ss && { title: titleNow(ss) || basename(ss.cwd), status: ss.status as string | undefined, unread: !!unread[ss.id] };
  }
  for (const ws of layout.workspaces) {
    const i = ws.tabs.findIndex((t) => t.id === key);
    if (i < 0) continue;
    const t = ws.tabs[i];
    const lone = phoneRoot(t);
    const lonePane = lone?.type === "pane" ? lone : undefined;
    const view = lonePane?.panel;
    if (view?.session) {
      const chat = sessions[view.session];
      return { title: chat ? titleNow(chat) || basename(chat.cwd) : "", status: chat?.status as string | undefined, unread: !!unread[view.session] };
    }
    if (view) return { title: panelViewTitle(view.key, view.path, panelInfo, view.title), status: undefined, unread: false };
    // With several panes in the tab the title is the one on screen's, not the tab's: the tab is named after one of them
    // and the screen showed another pane under that tab's title (the person, 2026-12-15)
    if (lonePane && leaves(t.root).length > 1) {
      const ps = lonePane.sessionId ? sessions[lonePane.sessionId] : undefined;
      return { title: paneLabel(lonePane, ps).title, status: ps?.status as string | undefined, unread: !!(ps && unread[ps.id]) };
    }
    return { title: applyTabLabel(t, i, ws, tabName(t)), ...tabStatus(t, sessions, unread) };
  }
  return undefined;
}

/**
 * The step to the tab's other panes, when one fills the screen: the icon of the one a tap goes to (an agent, the
 * browser, a panel…) with how many there are on it. A long press (a right click) lists them all to pick from. It
 * used to read "2/2": that there were others, not what they were (the person, 2026-12-15).
 */
function PaneStep({ all, at }: { all: PaneLeaf[]; at: number }) {
  const next = all[(at + 1) % all.length];
  // The tap that ends a long press isn't a step too
  const menuAt = useRef(0);
  return (
    <ContextMenu onOpenChange={(o) => o && (menuAt.current = Date.now())}>
      <ContextMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative size-9"
          aria-label={t("panes.count")}
          onClick={() => Date.now() - menuAt.current > 800 && focusPane(next.id)}
        >
          <PaneGlyph pane={next} className="size-[18px]" />
          <span className="absolute top-1 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-muted-foreground px-0.5 text-[9px] leading-none font-semibold text-background tabular-nums">
            {all.length}
          </span>
        </Button>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-48">
        {all.map((p, i) => (
          <PaneItem key={p.id} pane={p} on={i === at} />
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function PaneItem({ pane, on }: { pane: PaneLeaf; on: boolean }) {
  const s = useStore((st) => (pane.sessionId ? st.sessions[pane.sessionId] : undefined));
  return (
    <ContextMenuItem onSelect={() => focusPane(pane.id)} className="gap-2 py-2 text-[14px]">
      <PaneGlyph pane={pane} className="size-4" />
      <span className="min-w-0 flex-1 truncate">{paneLabel(pane, s).title}</span>
      <Check className={on ? "size-4" : "invisible size-4"} />
    </ContextMenuItem>
  );
}

/** What kind of pane it is, as the drawer's rows show it: its agent, a panel's own icon, or the kind's. */
function PaneGlyph({ pane, className }: { pane: PaneLeaf; className?: string }) {
  const agent = useStore((st) => (pane.sessionId ? st.sessions[pane.sessionId]?.agent : undefined));
  if (agent) return <AgentIcon agent={agent} className={className} />;
  if (pane.panel) return <PanelGlyph panelKey={pane.panel.key} className={className} />;
  const Icon = pane.term ? SquareTerminal : pane.file?.folder ? FolderOpen : pane.file ? FileText : pane.sub ? Columns2 : pane.browser ? Globe : SquareDashed;
  return <Icon className={`${className ?? ""} text-muted-foreground`} />;
}

function PanelGlyph({ panelKey, className }: { panelKey: string; className?: string }) {
  const info = usePanelInfo(panelKey);
  return <PanelIcon icon={info?.icon} color={info?.color} className={className} />;
}
