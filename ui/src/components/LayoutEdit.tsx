import { Bot, Globe, LayoutGrid, MessageSquarePlus, Minus, MoreHorizontal, PanelRightOpen, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { switchAgentOf } from "@/lib/actions/sessions";
import { AgentSwitchContext, useAgentSwitch, type AgentSwitch } from "@/lib/agentSwitch";
import { Assistant, EmptyRegion, RightColumn, RightColumnFrame } from "@/core/sections";
import { SessionChat } from "@/core/SessionChat";
import { PanelKeyContext, SCREEN_MOUNT } from "@/core/visible";
import { setSlot } from "@/lib/actions";
import { api, ApiError } from "@/lib/api";
import { DEFAULT_RIGHT_WIDTH, rightFolded, setRegionSlot, toggleRightColumn, useComposition, useScreenHost } from "@/lib/compose";
import { t } from "@/lib/i18n";
import { IS_MAC } from "@/lib/keys";
import { nativeTitleBar } from "@/lib/native";
import { currentSpace } from "@/lib/layout";
import {
  clearSteps,
  closeLayoutWindow,
  layoutSteps,
  layoutWindow,
  leaveEdit,
  putLayoutWindow,
  screenUndo,
  setScreenUndo,
  startEditDrag,
  takeSteps,
  useLayoutEdit,
  type Addition,
  type Gesture,
  type LayoutWindow,
  type ScreenUndo,
  type Target,
} from "@/lib/layoutEdit";
import { usePanels, usePanelInfo } from "@/lib/panels";
import { applySteps, slug, starter } from "@/lib/screenEdit";
import { MOUNT_DRAWN, mountInfo, mountName, useMount, type UIUpdate } from "@/lib/mounts";
import { usePhone } from "@/lib/phone";
import { useWindowInFront } from "@/lib/front";
import { get, hostsCode, markRead, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { setComposerText } from "@/lib/composerText";
import { startWorkChat, useWorkSession } from "@/lib/work";
import { PixelLoader } from "./chat/PixelLoader";
import { MountRoot, usePageLoading } from "./WorkView";
import { PanelIcon } from "./PanelIcon";
import { StatusDot, dotRank, dotStatus } from "./AgentIcon";
import { PanelPage } from "./PanelPane";
import { AgentSwitchItems, SessionMenuItems } from "./SessionMenuItems";

// Gerdr's side of a screen laid out by a panel's code (core/sections.tsx): where its regions are drawn, the hidden
// mount of a panel whose screen is another's, and edit mode (lib/layoutEdit.ts): the tray of what can be added, the
// steps made on the panel's screen.tsx once Alt is let go (lib/screenEdit.ts) and those handed to its agent.

const ALT = IS_MAC ? "⌃⌥" : "Ctrl+Alt";
const TRAY_ROOM = { paddingBottom: "var(--compose-tray-h, 0px)" };
const PAGE_RIGHT_WIDTH = 440;

/**
 * The code of the panel marked as on screen with a base (lib/compose.ts): its root, mounted out of sight, draws into
 * the regions (core UnderList / RightColumn) while its base is what shows.
 */
export function ScreenAdditions() {
  const p = useComposition();
  if (!p) return null;
  return (
    <div className="hidden" aria-hidden>
      <MountRoot key={p.key} project={p.key} pane={{ place: "side", id: SCREEN_MOUNT }} />
    </div>
  );
}

/**
 * A panel of pages (core PagesView, or drawing them itself), on screen itself (not a base's screen), with an agent:
 * while it has no screen.tsx, the right column holds its assistant.
 */
function hasDefaultAssistant(host: string) {
  const s = get();
  return !s.composed[currentSpace(s.layout)] && defaultChat(mountInfo(host)?.config?.chat, hostsCode(s));
}

/** One with panes asks for it ("chat": true, the template's): the Superagent, Code and 内容 have their own chats. */
const defaultChat = (chat: unknown, panes: boolean) => (panes ? chat === true : chat !== false);

/**
 * The assistant of a panel drawing its own pages, as a piece of the right column like any other, movable and removable
 * (the person, 2026-12-22: "应该是整个积木面板都支持的右侧固定积木位置"). It was a column of WorkView's own, outside
 * the pieces. Drawn by Gerdr rather than written into a screen.tsx when the panel is made: that file is the person's
 * and never published with a panel, so an installed one would have had no assistant. The first ⌃⌥ change writes it
 * there (lib/screenEdit.ts starter), and from then the file is all there is. A page that doesn't build draws nothing of
 * its screen.tsx either: this again, as the assistant is how it gets fixed.
 */
export function DefaultAssistant() {
  const host = useScreenHost() ?? "";
  const phone = usePhone();
  const panes = useStore((s) => hostsCode(s));
  const based = useStore((s) => !!s.composed[currentSpace(s.layout)]);
  const { info } = useMount(host);
  // Till the page has drawn, a panel that shows Code's panes can't be told from one that doesn't
  const loading = usePageLoading(host);
  const file = useScreenFile(host);
  // A phone has it in the 页面 / 助手 switch, which only a panel without panes has; else as a chip in the drawer
  if ((phone && !panes) || !host || based || !info || !defaultChat(info.config?.chat, panes)) return null;
  if (!info.error && (loading || file !== false)) return null;
  return (
    <PanelKeyContext.Provider value={host}>
      <RightColumn>
        <Assistant />
      </RightColumn>
    </PanelKeyContext.Provider>
  );
}

/** Whether panel `host` has a screen.tsx; undefined until known. Read again as the screen shows a change to it. */
function useScreenFile(host: string) {
  const [at, setAt] = useState<{ host: string; exists: boolean }>();
  useEffect(() => {
    if (!host) return;
    let live = true;
    const read = () =>
      api.panelScreen(host).then(
        (r) => live && setAt({ host, exists: r.exists }),
        () => live && setAt({ host, exists: false }),
      );
    void read();
    const name = mountName(host);
    // A remount keeps the old page up until the new one has drawn (WorkView MountRoot): wait for that, else the column
    // blinked away before the new screen drew its own
    const changed = (e: Event) => {
      if (!(e as CustomEvent<UIUpdate>).detail?.remount?.includes(name)) void read();
    };
    const drawn = (e: Event) => {
      if ((e as CustomEvent<string>).detail === host) void read();
    };
    window.addEventListener("gerdr:ui", changed);
    window.addEventListener(MOUNT_DRAWN, drawn);
    return () => {
      live = false;
      window.removeEventListener("gerdr:ui", changed);
      window.removeEventListener(MOUNT_DRAWN, drawn);
    };
  }, [host]);
  return at?.host === host ? at.exists : undefined;
}

/** Under the sidebar's list (UnifiedSidebar): where core UnderList draws, at most 70% of the sidebar. */
export function UnderListSlot() {
  const host = useScreenHost();
  const { on } = useLayoutEdit();
  const pending = usePendingInto(host, "UnderList");
  return (
    <div className="flex max-h-[70%] min-h-0 shrink-0 flex-col" style={on ? TRAY_ROOM : undefined}>
      <div ref={(el) => setRegionSlot("under", el)} className="peer flex min-h-0 flex-col" />
      {(on || pending) && host && <EmptyRegion name="UnderList" host={host} />}
    </div>
  );
}

/**
 * Steps written into a window and not sent yet that put something into `region` of `host`'s screen. Where the code has
 * no such region yet (a panel's first ⌥, its screen.tsx not written), its empty one stays to show them dashed: else
 * what was dropped vanished once Alt was let go.
 */
function usePendingInto(host: string | null | undefined, region: string) {
  const { steps, on, review } = useLayoutEdit();
  return !on && review && !!host && steps.some((g) => "to" in g && g.to.host === host && g.to.region === region);
}

/**
 * The phone drawer's row of chips, under the list: what a screen's regions hold, each opening full screen. It scrolls
 * sideways without a bar: Android's WebView ignores scrollbar-width, so the ::-webkit-scrollbar rule hides it there.
 */
export function DrawerSlot() {
  return (
    <div
      ref={(el) => setRegionSlot("drawer", el)}
      className="flex shrink-0 gap-1.5 overflow-x-auto overflow-y-hidden border-t px-1.5 py-1.5 [scrollbar-width:none] empty:hidden [&::-webkit-scrollbar]:hidden"
    />
  );
}

/** Right of the main area (App.tsx): the right column, when the screen's code puts one there (or in edit mode, to drop into). */
export function RightColumnArea() {
  const host = useScreenHost();
  const has = useStore((s) => !!host && !!s.rightCols[host]);
  const width = useStore((s) => (host ? s.layout.slots?.[`${host}#right`]?.width : undefined));
  const folded = useStore(rightFolded);
  const { on } = useLayoutEdit();
  const pending = usePendingInto(host, "RightColumn");
  const panes = useStore((s) => hostsCode(s));
  // Hidden by the person, it takes no room; edit mode shows it, as a place to drop into
  if (!host || ((!has || folded) && !on && !pending)) {
    // Its slot goes with it: a RightColumn of the next screen mustn't draw into a frame that is gone. With no panes
    // there is no title bar to carry the way back (Panes ShowRight): a strip of its own does
    return (
      <>
        <ClearRight />
        {folded && !panes && <RightStrip host={host!} />}
      </>
    );
  }
  // Beside a panel's own pages it is as wide as the agent column that stood there was
  return <RightColumnFrame host={host} width={width ?? (panes ? DEFAULT_RIGHT_WIDTH : PAGE_RIGHT_WIDTH)} editing={on} empty={on || pending} />;
}

function ClearRight() {
  useEffect(() => setRegionSlot("right", null), []);
  return null;
}

/** The hidden right column's way back beside a panel's own pages. */
function RightStrip({ host }: { host: string }) {
  // Its agent working or waiting shows on the button, as on the folded agent column's
  const id = useWorkSession(host);
  const session = useStore((s) => (id ? s.sessions[id] : undefined));
  const dot = session && dotRank(dotStatus(session), false) < 9;
  return (
    <div className="flex w-10 shrink-0 flex-col items-center border-l bg-background">
      <div className="flex h-10 shrink-0 items-center">
        <Button variant="ghost" size="icon" className="relative size-7" title={t("panes.showRight")} onClick={() => toggleRightColumn()}>
          <PanelRightOpen className="size-3.5" />
          {dot && (
            <span className="absolute -top-0.5 -right-0.5 flex">
              <StatusDot status={dotStatus(session)} />
            </span>
          )}
        </Button>
      </div>
    </div>
  );
}

/** Whether the right column shows (App: the splits keep MAIN_MIN beside it). */
export const useRightColumn = () => {
  const host = useScreenHost();
  const has = useStore((s) => !!host && !!s.rightCols[host]);
  const folded = useStore(rightFolded);
  const { on } = useLayoutEdit();
  const pending = usePendingInto(host, "RightColumn");
  return (has && !folded) || ((on || pending) && !!host);
};

/**
 * Everything that can be added: each panel's home as an entry, its parts (a whole page as an entry, Tile; a list as a
 * block, Section), its assistant pinned to it; the assistant and the browser that follow the main area, a browser of
 * its own. Not a panel whose screen is another's (it has no page of its own).
 */
/** preview: the panel page it shows (a block) or opens (an entry: page), drawn when the pointer rests on it */
type TrayItem = Addition & { icon: React.ReactNode; desc?: string; preview?: { panel: string; path: string; page: boolean } };
type TrayGroup = { key: string; title: string; icon: React.ReactNode; items: TrayItem[] };

/**
 * What the tray offers, by where it comes from: Gerdr's own, then each panel's. Each with a line saying what it is: a
 * title and a word ("Entry", the panel's name) didn't tell the person what they were looking at (2026-12-11: "我感觉
 * 这些信息不足够让我看清是什么东西"). A part's line is its ui.json description; none rather than one made from its
 * kind, which the card's tag already says (block / entry). What a part looks like is its preview (TrayPeek).
 */
function useTrayGroups(): TrayGroup[] {
  const space = useStore((s) => currentSpace(s.layout));
  const { panels } = usePanels(space);
  const own = panels.filter((x) => x.base === undefined && x.name);
  const ic = (icon?: string, color?: string) => <PanelIcon icon={icon} color={color} className="size-4" />;
  const common: TrayGroup = {
    key: "common",
    title: t("layoutEdit.group.common"),
    icon: <LayoutGrid className="size-3.5" />,
    items: [
      {
        key: "agent",
        title: t("layoutEdit.assistant"),
        desc: t("layoutEdit.desc.assistant"),
        code: "<Assistant />",
        tile: false,
        icon: <Bot className="size-4" />,
      },
      {
        key: "browser-follow",
        title: t("layoutEdit.browserFollow"),
        desc: t("layoutEdit.desc.browserFollow"),
        code: `<Browser id="browser" follow />`,
        tile: false,
        icon: <Globe className="size-4" />,
      },
      {
        key: "browser",
        title: t("layoutEdit.browserOwn"),
        desc: t("layoutEdit.desc.browserOwn"),
        code: `<Browser id="web" />`,
        tile: false,
        icon: <Globe className="size-4" />,
      },
    ],
  };
  const groups = own.map((x): TrayGroup => {
    const items: TrayItem[] = [];
    const page = x.assistant && "path" in x.assistant ? x.assistant.path : "";
    const asAssistant = page ? x.parts?.find((part) => part.path === page) : undefined;
    // One card per page: a block and an entry of a page turn into each other in edit mode, so offering both listed it
    // twice (内容 and 内容列表 are both its home; the person, 2026-12-11: "既然都可以互相转换，那么可选的块就不要重复出现了").
    // The home page is an entry of its own only for a panel listing no parts: one that does lists its home among them,
    // or doesn't offer it (the Superagent's home is empty outside its own screen; its entry opened a pane stuck on
    // "Loading…", 2026-12-10). The part that is its assistant's page is offered once, as its assistant.
    if (!x.parts)
      items.push({
        key: `${x.key}#entry`,
        title: x.title,
        sub: x.title,
        code: `<Tile panel="${x.name}" />`,
        tile: true,
        icon: ic(x.icon, x.color),
        preview: { panel: x.key, path: "/", page: true },
      });
    for (const part of x.parts ?? []) {
      if (part === asAssistant) continue;
      const title = part.title || x.title;
      items.push({
        key: `${x.key}${part.path}`,
        title,
        sub: x.title,
        desc: part.description,
        code: part.page
          ? `<Tile panel="${x.name}"${part.path !== "/" ? ` path="${part.path}"` : ""} />`
          : `<Section id="${slug(x.name, part.path)}" panel="${x.name}"${part.path !== "/" ? ` path="${part.path}"` : ""} />`,
        tile: !!part.page,
        icon: ic(part.icon ?? x.icon, x.color),
        preview: { panel: x.key, path: part.path, page: !!part.page },
      });
    }
    if (x.assistant) {
      items.push({
        key: `${x.key}#agent`,
        title: asAssistant?.title || t("layoutEdit.assistant"),
        sub: x.title,
        desc: asAssistant?.description ?? t("layoutEdit.desc.pinnedAssistant", { panel: x.title }),
        code: `<Assistant id="assistant-${slug(x.name)}" panel="${x.name}" />`,
        tile: false,
        icon: ic(asAssistant?.icon ?? x.icon, x.color),
        ...(page ? { preview: { panel: x.key, path: page, page: false } } : {}),
      });
    }
    return { key: x.key, title: x.title, icon: <PanelIcon icon={x.icon} color={x.color} className="size-3.5" />, items };
  });
  return [common, ...groups.filter((g) => g.items.length)];
}

/** One thing in the tray: its icon, title, whether it is a block or an entry, and a line saying what it is. */
function TrayCard({ x, onPeek }: { x: TrayItem; onPeek: (el: HTMLElement | null) => void }) {
  return (
    <div
      className="flex h-14 w-56 shrink-0 cursor-grab touch-none items-center gap-2.5 rounded-xl border bg-card px-3 select-none hover:border-foreground/30 active:cursor-grabbing"
      onPointerEnter={(e) => e.pointerType === "mouse" && onPeek(e.currentTarget)}
      onPointerLeave={() => onPeek(null)}
      onPointerDown={(e) => (onPeek(null), startEditDrag(e, { add: x }))}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">{x.icon}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[13px] leading-[18px] font-medium">{x.title}</span>
          <span className="shrink-0 rounded-sm border px-1 text-[10px] leading-4 text-muted-foreground">
            {t(x.tile ? "layoutEdit.kind.entry" : "layoutEdit.kind.block")}
          </span>
        </span>
        {x.desc && <span className="truncate text-[11px] leading-[15px] text-muted-foreground">{x.desc}</span>}
      </span>
    </div>
  );
}

const PEEK_W = 380;
const PEEK_H = 300;

/**
 * The page a tray item shows, live, above the tray while the pointer rests on its card: its title and a line weren't
 * enough to tell what a part is (2026-12-11). A block's page at the width it gets in a column; an entry's page (made
 * for the main area) laid out twice as wide and drawn at half size. Not clickable: it is a look, the card is dragged.
 */
function TrayPeek({ x, left }: { x: TrayItem & { preview: NonNullable<TrayItem["preview"]> }; left: number }) {
  const k = x.preview.page ? 2 : 1;
  return (
    <div
      data-over-page
      className="pointer-events-none absolute bottom-full mb-2 overflow-hidden rounded-xl border bg-background shadow-[0_8px_24px_rgba(0,0,0,0.3)]"
      style={{ left, width: PEEK_W }}
    >
      <div className="border-b px-3 py-2">
        <div className="truncate text-[13px] font-medium">{x.title}</div>
        {x.desc && <div className="line-clamp-2 text-[11px] text-muted-foreground">{x.desc}</div>}
      </div>
      <div className="relative overflow-hidden" style={{ width: PEEK_W, height: PEEK_H }}>
        <div className="absolute top-0 left-0 origin-top-left" style={{ width: PEEK_W * k, height: PEEK_H * k, transform: `scale(${1 / k})` }}>
          <PanelPage
            panel={x.preview.panel}
            id={`peek:${x.key}`}
            place="side"
            path={x.preview.path}
            onScreen={false}
            onChat={() => {}}
            onPath={() => {}}
            keep={false}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Edit mode's tray, along the bottom of the window: everything that can be added, dragged from here to where it
 * goes; a piece dragged back here is taken out. Like the widget sheet of a phone's home screen. It covers the bottom of
 * the window rather than pushing it up (that resized every terminal and chat for the length of an Alt); the regions
 * make room for it (--compose-tray-h). data-over-page: a Browser pane's page is a window above the UI in the App, and
 * covered the tray where they met (2026-12-11); it steps aside for the tray, a still of it shown meanwhile.
 */
export function LayoutTray() {
  const { on, sticky, drop, undo } = useLayoutEdit();
  const screen = useScreenHost();
  const groups = useTrayGroups();
  // The card the pointer rests on, shown above the tray after a moment (TrayPeek); not while dragging
  const [peek, setPeek] = useState<{ x: TrayItem; left: number } | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onPeek = (x: TrayItem, el: HTMLElement | null) => {
    clearTimeout(peekTimer.current);
    if (!el || !x.preview) return setPeek(null);
    peekTimer.current = setTimeout(() => {
      const r = el.getBoundingClientRect();
      setPeek({ x, left: Math.max(8, Math.min(r.left, window.innerWidth - PEEK_W - 8)) });
    }, 350);
  };
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    const root = document.documentElement.style;
    const ro = new ResizeObserver(() => root.setProperty("--compose-tray-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.removeProperty("--compose-tray-h");
    };
  }, [on]);
  if (!on) return null;
  const removing = !!drop && "remove" in drop;
  return (
    <div
      ref={box}
      data-layout-tray
      data-over-page
      className={cn(
        "fixed inset-x-0 bottom-0 z-50 border-t bg-popover shadow-[0_-8px_24px_rgba(0,0,0,0.25)]",
        removing && "border-bad [background:color-mix(in_oklab,var(--bad)_12%,var(--popover))]",
      )}
    >
      <div className="flex items-center gap-2 px-4 pt-2 text-[12px] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {t(removing ? "layoutEdit.dropToRemove" : sticky ? "layoutEdit.trayHintTouch" : "layoutEdit.trayHint", { alt: ALT })}
        </span>
        {/* The last change made to this screen's code, until taken back or followed by another */}
        {undo && undo.host === screen && (
          <Button size="sm" variant="ghost" className="h-7 gap-1.5" onClick={() => void undoScreen(undo)}>
            <Undo2 className="size-3.5" />
            {t("layoutEdit.undoLast")}
          </Button>
        )}
        {sticky && (
          <Button size="sm" className="h-7" onClick={() => leaveEdit()}>
            {t("layoutEdit.done")}
          </Button>
        )}
      </div>
      {peek?.x.preview && !drop && <TrayPeek x={{ ...peek.x, preview: peek.x.preview }} left={peek.left} />}
      {/* Wrapped, not a row scrolled sideways: a mouse can't reach what is past the edge of a hidden scroll */}
      <div className="flex max-h-[40vh] flex-col gap-2 overflow-y-auto px-4 pt-2 pb-3">
        {groups.map((g) => (
          <div key={g.key} className="flex items-start gap-3">
            <div className="flex h-14 w-24 shrink-0 items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
              {g.icon}
              <span className="min-w-0 truncate">{g.title}</span>
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap gap-2">
              {g.items.map((x) => (
                <TrayCard key={x.key} x={x} onPeek={(el) => onPeek(x, el)} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Code in the instruction: it shows as Markdown in the agent's chat, where bare JSX is taken for HTML and vanishes. */
const code = (s: string) => "`" + s + "`";

/** Where a step puts something, for the agent: the region as the code calls it, the piece it goes before by id. */
function promptWhere(to: Target) {
  const where =
    to.before !== null && to.beforeDock
      ? t("layoutEdit.prompt.where.beforeDock", { region: code(`<${to.region}>`), titles: to.beforeDock.join("、") })
      : to.before !== null
        ? t("layoutEdit.prompt.where.before", { region: code(`<${to.region}>`), title: to.beforeTitle ?? to.before, id: to.before })
        : to.dock
          ? t("layoutEdit.prompt.where.dockEnd", { region: code(`<${to.region}>`), titles: (to.dockTitles ?? []).join("、") })
          : t("layoutEdit.prompt.where.end", { region: code(`<${to.region}>`) });
  return where + (to.tile && !to.dock ? t("layoutEdit.prompt.where.newDock") : "");
}

/**
 * The instruction for a panel's agent: one line saying what it is, then the steps with the code they touch; the person
 * adds their own words in the box. Only that, and where the components come from (docs/dev/COMPOSE.md: an agent with an
 * old gerdr-core.d.ts searched the disk for them): how to write screen.tsx (theirs, created when missing, ask before
 * another file, hot reload, heights are state) is the panel's AGENTS.md, which its agent has read. Saying it all again
 * made a paragraph for one block added (the person, 2026-12-11: "这段字太多了，明明我只是添加了一个东西").
 */
export function promptFor(steps: Gesture[], regions: Set<string>) {
  const lines = steps.map((g, i) => {
    const n = steps.length > 1 ? `${i + 1}. ` : "";
    if (g.kind === "add") return n + t("layoutEdit.prompt.add", { title: g.add.title, code: code(g.add.code), where: promptWhere(g.to) });
    if (g.kind === "move") return n + t("layoutEdit.prompt.move", { title: g.piece.title, code: code(g.piece.code), where: promptWhere(g.to) });
    if (g.kind === "remove") return n + t("layoutEdit.prompt.remove", { title: g.piece.title, code: code(g.piece.code) });
    const p = g.piece;
    const tile = `<Tile panel="${p.panel}"${p.path ? ` path="${p.path}"` : ""} />`;
    const section = `<Section id="${p.id.replace(/[^a-zA-Z0-9-]/g, "") || "part"}" panel="${p.panel}"${p.path ? ` path="${p.path}"` : ""} />`;
    return n + t(`layoutEdit.prompt.${g.kind}`, { title: p.title, code: code(p.code), tile: code(tile), section: code(section) });
  });
  // A region the code may not have yet (dropped into the empty one edit mode shows)
  const missing = [...new Set(steps.flatMap((g) => ("to" in g ? [g.to.region] : [])))].filter((r) => !regions.has(r));
  return [t("layoutEdit.prompt.head"), ...lines, ...missing.map((r) => t("layoutEdit.prompt.noRegion", { region: code(`<${r}>`) }).trim())].join("\n");
}

/** The host of a step: whose code draws the piece, or the region it goes to. */
const hostOf = (g: Gesture) => ("to" in g ? g.to.host : g.piece.sid.split("#")[0]);

/** The composer of window conversation `id` (SessionChat's pane). */
const composerOf = (id: string) => `mount:${id}`;

// A panel's window being opened: its conversation is made once, however often the steps change meanwhile
const opening = new Map<string, Promise<string>>();

// Steps tried on their panel's screen.tsx already: what is left of them is the agent's
const tried = new WeakSet<Gesture>();
// Panels whose screen.tsx is being changed now
const applying = new Set<string>();

/**
 * The next hot update of panel `host` drawn (the screen from the new code), or two seconds, whichever is first. An
 * update that remounts the panel keeps the old page up until the new module has loaded (WorkView MountRoot), so the
 * pending pieces wait for that page's MOUNT_DRAWN: going at the update itself, they blinked out over the old page.
 */
function screenUpdated(host: string) {
  return new Promise<void>((done) => {
    const name = mountName(host);
    const end = () => (clearTimeout(timer), window.removeEventListener("gerdr:ui", f), window.removeEventListener(MOUNT_DRAWN, drawn), done());
    const f = (e: Event) => {
      window.removeEventListener("gerdr:ui", f);
      if (!(e as CustomEvent<UIUpdate>).detail?.remount?.includes(name)) setTimeout(end, 50);
    };
    const drawn = (e: Event) => (e as CustomEvent<string>).detail === host && end();
    const timer = setTimeout(end, 2000);
    window.addEventListener("gerdr:ui", f);
    window.addEventListener(MOUNT_DRAWN, drawn);
  });
}

/**
 * Panel `host`'s steps made on its screen.tsx by Gerdr (lib/screenEdit.ts), written over the text they were made on:
 * the steps made, once the screen shows them (till then they stay drawn as pending). Read again and made again when
 * the file changed in between (its agent at work on it). Any failure leaves them all to the agent, as before Gerdr
 * made any: a backend older than this UI has no endpoint for it.
 */
async function applyToScreen(host: string, list: Gesture[]): Promise<Gesture[]> {
  try {
    for (let attempt = 0; ; attempt++) {
      const { text, exists } = await api.panelScreen(host);
      const assistant = hasDefaultAssistant(host);
      const r = applySteps(text, exists, list, assistant);
      // Nothing to write (placed nowhere, or already where they go)
      if (!r.done.length || r.text === text) return r.done;
      const slots = Object.fromEntries(r.done.flatMap((g) => (g.kind === "remove" ? [[g.piece.sid, get().layout.slots?.[g.piece.sid]]] : [])));
      try {
        await api.setPanelScreen(host, r.text, text);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && attempt < 2) continue;
        throw e;
      }
      // What is taken out takes its state with it (a browser's page closes: server/browserpanes.go); undo puts it back
      for (const sid of Object.keys(slots)) setSlot(sid, null);
      // Taking back the first change writes out what showed without a file: an empty screen.tsx has no default export
      const undo: ScreenUndo = { host, before: exists ? text : starter(assistant), after: r.text, slots };
      setScreenUndo(undo);
      toast(r.left.length ? t("layoutEdit.appliedSome", { left: r.left.length }) : t("layoutEdit.applied"), {
        action: { label: t("layoutEdit.undo"), onClick: () => void undoScreen(undo) },
      });
      await screenUpdated(host);
      return r.done;
    }
  } catch (e) {
    console.warn("layout: screen.tsx not changed, the steps go to the agent", e);
    return [];
  }
}

/** Take a change of Gerdr's to a screen.tsx back: not over one made since (someone else's would be lost). */
export async function undoScreen(u: ScreenUndo) {
  if (screenUndo() === u) setScreenUndo(null);
  try {
    await api.setPanelScreen(u.host, u.before, u.after);
    for (const [sid, st] of Object.entries(u.slots)) if (st) setSlot(sid, st);
    toast(t("layoutEdit.undone"));
  } catch (e) {
    toast.error(e instanceof ApiError && e.status === 409 ? t("layoutEdit.undoChanged") : String((e as Error)?.message ?? e));
  }
}

/**
 * Once Alt is let go: each panel's steps made on its screen.tsx (applyToScreen), and the panels' windows for changing
 * them (lib/layoutEdit.ts LayoutWindow), which get what is left: written into the window's input box (opened, with a
 * conversation of its own, when it has none), replaced whenever they change until they are sent.
 */
export function LayoutWindows() {
  const { windows, steps, on, review } = useLayoutEdit();
  useEffect(() => {
    if (on || !review || !steps.length) return;
    // The regions the code draws now (edit mode is over: its empty ones are gone)
    const regions = new Set([...document.querySelectorAll<HTMLElement>("[data-region]")].map((x) => x.dataset.region ?? ""));
    const byHost = new Map<string, Gesture[]>();
    for (const g of steps) byHost.set(hostOf(g), [...(byHost.get(hostOf(g)) ?? []), g]);
    for (const [h, list] of byHost) {
      // New steps go to the code first; this runs again once they are made (takeSteps), with what is left
      const fresh = list.filter((g) => !tried.has(g));
      if (fresh.length) {
        if (applying.has(h)) continue;
        applying.add(h);
        for (const g of fresh) tried.add(g);
        void applyToScreen(h, fresh).then((done) => {
          applying.delete(h);
          takeSteps(done);
        });
        continue;
      }
      const text = promptFor(list, regions);
      const known = layoutWindow(h)?.id;
      const id = known ? Promise.resolve(known) : (opening.get(h) ?? startWorkChat(h));
      if (!known) opening.set(h, id);
      id.then(
        (id) => {
          opening.delete(h);
          setComposerText(composerOf(id), text, text.length);
          putLayoutWindow(h, { id, folded: false, drafted: true, seq: get().sessions[id]?.lastSeq ?? 0 });
        },
        (e) => (opening.delete(h), toast.error(String((e as Error)?.message ?? e))),
      );
    }
  }, [on, review, steps]);
  return (
    <>
      {windows.map((w) => (
        <LayoutWindowView key={w.host} w={w} />
      ))}
    </>
  );
}

// Where the window is: its top-left corner, kept while the page lives, so it comes back where the person dragged it (one
// shows at a time: its panel's). Unset: the bottom-right corner. Folded, the pill sits where the window's title bar is,
// its icon and title where the bar's were (the person, 2026-12-14: 缩小之后的位置应该就是放大的标题栏的位置), and both
// drag the same place, as the Browser pane's floating window does.
const windowAt: { left?: number; top?: number } = {};
const WINDOW_W = 420;
const WINDOW_H = 560;
const MARGIN = 16;
// The pill is shorter than the bar (h-10): this puts its middle on the bar's
const PILL_DROP = 3;
// The App's top row drags the whole window (no system title bar, lib/native.ts): the window and its pill stay below it,
// or the person couldn't move the App by its top any more there (the person, 2026-12-14). None in a browser
const topEdge = () => nativeTitleBar()?.height ?? 0;

/** The window's top-left corner now, kept on screen (the screen may have shrunk since). */
function windowSpot() {
  const w = Math.min(WINDOW_W, window.innerWidth - 2 * MARGIN);
  const h = Math.min(WINDOW_H, window.innerHeight - 2 * MARGIN);
  const left = windowAt.left ?? window.innerWidth - MARGIN - w;
  const top = windowAt.top ?? window.innerHeight - MARGIN - h;
  return { left: Math.min(Math.max(left, 0), window.innerWidth - 80), top: Math.min(Math.max(top, topEdge()), window.innerHeight - 40) };
}

/** The window's message box (SessionChat's composer, `mount:<id>`), once it is drawn: a window just opened mounts a
 * frame or a few later, a fresh conversation's chat later still */
function focusBox(id: string, tries = 60) {
  const box = document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(`mount:${id}`)}"]`);
  if (box && box.offsetParent) {
    const put = () => (box.focus(), box.setSelectionRange(box.value.length, box.value.length));
    put();
    // The menu it was called up from (the rail's right-click menu, Settings) gives the focus back to what opened it as it
    // closes, after its animation, and a screen just switched to focuses its pane: for a moment, focus taken away by the
    // page (not by the person pressing or typing) comes back here
    let person = false;
    const mark = () => (person = true);
    // Wherever it went: a pane's own composer taking it back as the screen settles was let through at first (the person,
    // 2026-12-14: 依然没有自动激活)
    const back = (e: FocusEvent) => {
      if (person || !box.isConnected) return done();
      if (e.target !== box) put();
    };
    // Dropped to nothing (focus left for the page itself, the box drawn again): no focusin for that
    const lost = (e: FocusEvent) => {
      if (!e.relatedTarget) requestAnimationFrame(() => !person && document.activeElement === document.body && box.isConnected && put());
    };
    const done = () => {
      window.removeEventListener("pointerdown", mark, true);
      window.removeEventListener("keydown", mark, true);
      document.removeEventListener("focusin", back);
      box.removeEventListener("focusout", lost);
    };
    window.addEventListener("pointerdown", mark, true);
    window.addEventListener("keydown", mark, true);
    document.addEventListener("focusin", back);
    box.addEventListener("focusout", lost);
    setTimeout(done, 1000);
  } else if (tries > 0) requestAnimationFrame(() => focusBox(id, tries - 1));
}

/**
 * Drag the window (or its pill) by `e`'s press: `el` moves in place while the pointer moves (the chat isn't drawn
 * again), the spot is kept once let go. `drop`: how far below the window's top `el` sits. Calls `tap` when the press
 * didn't move (the pill unfolds then: with the pointer captured for the drag, its button never gets a click).
 */
function dragWindow(e: React.PointerEvent, el: HTMLElement, drop: number, tap?: () => void) {
  e.preventDefault();
  const r = el.getBoundingClientRect();
  // From where it is drawn: the window may sit higher than the kept spot (moved up to fit)
  const from = { left: r.left, top: r.top - drop };
  const start = { x: e.clientX, y: e.clientY };
  let moved = false;
  const grip = e.currentTarget as HTMLElement;
  grip.setPointerCapture(e.pointerId);
  const move = (m: PointerEvent) => {
    const dx = m.clientX - start.x;
    const dy = m.clientY - start.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    // Its grip stays reachable: never past the window's edges
    windowAt.left = Math.min(Math.max(from.left + dx, 0), window.innerWidth - r.width);
    windowAt.top = Math.min(Math.max(from.top + drop + dy, topEdge() + drop), window.innerHeight - r.height) - drop;
    el.style.left = `${windowAt.left}px`;
    el.style.top = `${windowAt.top + drop}px`;
  };
  const up = () => {
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", up);
    grip.removeEventListener("pointercancel", up);
    if (!moved) tap?.();
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", up);
  grip.addEventListener("pointercancel", up);
}

/**
 * Panel `w.host`'s window: the conversation with the agent changing it, the whole chat with its input box, floating
 * over the bottom-right of the screen. Only on that panel's screen: elsewhere it is hidden, kept as it was (its
 * scroll, the draft), and out of the way while edit mode is on. Its header drags it; it folds to a pill that says
 * whether the agent is at it; closing it with the steps unsent throws them away.
 */
function LayoutWindowView({ w }: { w: LayoutWindow }) {
  const { on } = useLayoutEdit();
  const screen = useScreenHost();
  const info = usePanelInfo(w.host);
  const session = useStore((s) => s.sessions[w.id]);
  const draft = useStore((s) => s.drafts[composerOf(w.id)] ?? "");
  const box = useRef<HTMLDivElement>(null);
  // Sent: the box emptied and the conversation moved on. The box alone isn't proof: the draft shared with other devices
  // can stand in for it for a moment (seen on switching panels), and that threw the steps away. A piece taken out
  // takes its state with it (a browser's page closes: server/browserpanes.go)
  const seq = session?.lastSeq ?? 0;
  useEffect(() => {
    if (!w.drafted || draft.trim() || seq <= (w.seq ?? 0)) return;
    for (const g of layoutSteps()) if (g.kind === "remove" && hostOf(g) === w.host) setSlot(g.piece.sid, null);
    clearSteps(w.host);
    putLayoutWindow(w.host, { drafted: false });
  }, [w.drafted, draft, w.host, seq, w.seq]);
  const unread = useStore((s) => !!s.unread[w.id]);
  const front = useWindowInFront();
  const shown = !!w.id && !on && screen === w.host && !w.folded;
  // Read once it is open in front of the person, as a focused pane is (lib/front.ts: unread is shared by every device)
  useEffect(() => {
    if (front && shown && unread) markRead(w.id);
  }, [front, shown, unread, w.id]);
  // Called up, unfolded or switched to another conversation: the cursor goes in its box, to type at once (the person,
  // 2026-12-14: 呼出来弹出就应该自动激活 agent 的输入框). Not for steps written into it: those focus it themselves
  useEffect(() => {
    if (shown) focusBox(w.id);
  }, [shown, w.id, w.called]);
  // The window then shows the new conversation in place of this one (the original stays, as in a pane)
  const agentSwitch = useAgentSwitch(async (agent) => {
    const next = await switchAgentOf(w.id, agent);
    if (next) putLayoutWindow(w.host, { id: next.id, drafted: false, seq: 0 });
  });
  if (!w.id) return null;
  const hidden = on || screen !== w.host;
  const running = session?.status === "running";
  const title = t("layoutEdit.agentTitle", { name: info?.title ?? w.host });
  // Where the agent is, the dot Code's rows and a task's have (the person, 2026-12-14: 不要勾，就做成和 code、task 一样的黄点、绿点):
  // yellow while it runs, green when it ended and the person hasn't looked yet. A ✔ lit on anything in the log, a
  // switch of agents' note included
  const state = <StatusDot status={dotStatus(session)} unread={unread} />;
  const at = windowSpot();
  // Dragged by its header. Only presses on the header itself: its ⋯ menu is portalled out but still its child in React,
  // whose events bubble here, and capturing the pointer for a drag kept the menu's items from ever getting their click
  const drag = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest("button") || !box.current) return;
    dragWindow(e, box.current, 0);
  };
  const unfold = () => putLayoutWindow(w.host, { folded: false });
  // The pill drags too; a press that doesn't move unfolds it
  const dragPill = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-pill-close]")) return;
    dragWindow(e, e.currentTarget as HTMLElement, PILL_DROP, unfold);
  };
  const tool = "flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";
  const close = (
    <button
      type="button"
      data-pill-close
      className={w.folded ? "flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground" : tool}
      title={t("layoutEdit.agentClose")}
      onClick={() => closeLayoutWindow(w.host)}
    >
      <X className={w.folded ? "size-3.5" : "size-4"} />
    </button>
  );
  return (
    <>
      {w.folded && !hidden && (
        <div
          data-over-page
          className="fixed z-40 flex cursor-grab touch-none items-center gap-1 rounded-full border bg-popover py-1 pr-1 pl-3 shadow-[0_8px_32px_rgba(0,0,0,0.35)] select-none active:cursor-grabbing"
          style={{ left: at.left, top: at.top + PILL_DROP }}
          onPointerDown={dragPill}
        >
          {/* A pointer's press is the pill's (dragPill); the button is for the keyboard (detail 0: Enter / Space) */}
          <button type="button" className="flex items-center gap-2 text-[13px]" onClick={(e) => e.detail === 0 && unfold()}>
            <PanelIcon icon={info?.icon} color={info?.color} className="size-3.5" />
            <span>{title}</span>
            {state}
            {(w.drafted || running || unread) && (
              <span className="text-muted-foreground">
                {t(w.drafted ? "layoutEdit.agentDraft" : running ? "layoutEdit.agentWorking" : "layoutEdit.agentDone")}
              </span>
            )}
          </button>
          {close}
        </div>
      )}
      {/* Kept mounted while folded or away from its panel: the chat keeps its scroll and its draft. Over a Browser pane
          the page steps aside for it while it shows (data-over-page) */}
      <div
        ref={box}
        data-over-page={!(hidden || w.folded) || undefined}
        className={cn(
          "fixed z-40 flex h-[min(560px,calc(100vh-2rem))] w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border bg-background shadow-[0_8px_32px_rgba(0,0,0,0.35)]",
          (hidden || w.folded) && "hidden",
        )}
        // Unfolded near the bottom (the pill dragged down there), it moves up as far as it needs to fit
        style={{ left: at.left, top: Math.max(topEdge(), Math.min(at.top, window.innerHeight - MARGIN - Math.min(WINDOW_H, window.innerHeight - 2 * MARGIN))) }}
      >
        <div
          className="flex h-10 shrink-0 cursor-grab touch-none items-center gap-2 border-b pr-1.5 pl-3 select-none active:cursor-grabbing"
          onPointerDown={drag}
        >
          <PanelIcon icon={info?.icon} color={info?.color} className="size-4" />
          <span className="min-w-0 truncate text-[13px] font-medium">{title}</span>
          {state}
          <span className="flex-1" />
          <WindowMenu w={w} className={tool} agentSwitch={agentSwitch} />
          <button type="button" className={tool} title={t("layoutEdit.agentFold")} onClick={() => putLayoutWindow(w.host, { folded: true })}>
            <Minus className="size-4" />
          </button>
          {close}
        </div>
        <AgentSwitchContext value={agentSwitch}>
          <SessionChat id={w.id} focused={!hidden && !w.folded} className="flex-1" />
        </AgentSwitchContext>
      </div>
    </>
  );
}

/**
 * The window's ⋯: what a conversation pane's ⋯ has about the conversation (SessionMenuItems), plus switching the
 * window to a new conversation or to another agent, which the window then shows in place of this one (the original
 * stays, as in a pane). A panel's window is an agent conversation like any other (the person, 2026-12-14).
 */
function WindowMenu({ w, className, agentSwitch }: { w: LayoutWindow; className: string; agentSwitch: AgentSwitch }) {
  const session = useStore((s) => s.sessions[w.id]);
  const [starting, setBusy] = useState(false);
  const busy = starting || !!agentSwitch.to;
  const run = (p: Promise<string | undefined>) => {
    setBusy(true);
    p.then(
      (id) => id && putLayoutWindow(w.host, { id, drafted: false, seq: 0 }),
      (e) => toast.error(String((e as Error)?.message ?? e)),
    ).finally(() => setBusy(false));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={className} title={t("common.more")} disabled={busy}>
          {busy ? <PixelLoader className="size-3.5" /> : <MoreHorizontal className="size-4" />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
        <DropdownMenuItem onClick={() => run(startWorkChat(w.host))}>
          <MessageSquarePlus /> {t("workView.newChat")}
        </DropdownMenuItem>
        {session && (
          <>
            <DropdownMenuSeparator />
            <SessionMenuItems session={session} agent={<AgentSwitchItems session={session} switching={busy} onPick={agentSwitch.pick} />} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
