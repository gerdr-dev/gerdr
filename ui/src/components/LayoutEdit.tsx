import { Bot, Check, Globe, Minus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyRegion, RightColumnFrame } from "@/core/sections";
import { SessionChat } from "@/core/SessionChat";
import { SCREEN_MOUNT } from "@/core/visible";
import { setSlot } from "@/lib/actions";
import { DEFAULT_RIGHT_WIDTH, rightFolded, setRegionSlot, useComposition, useScreenHost } from "@/lib/compose";
import { t } from "@/lib/i18n";
import { IS_MAC } from "@/lib/keys";
import { currentSpace } from "@/lib/layout";
import {
  clearSteps,
  closeLayoutWindow,
  layoutSteps,
  layoutWindow,
  leaveEdit,
  putLayoutWindow,
  startEditDrag,
  useLayoutEdit,
  type Addition,
  type Gesture,
  type LayoutWindow,
  type Target,
} from "@/lib/layoutEdit";
import { usePanels, usePanelInfo } from "@/lib/panels";
import { get, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { setComposerText } from "@/lib/composerText";
import { startWorkChat } from "@/lib/work";
import { PixelLoader } from "./chat/PixelLoader";
import { MountRoot } from "./WorkView";
import { PanelIcon } from "./PanelIcon";

// Gerdr's side of a screen laid out by a panel's code (core/sections.tsx): where its regions are drawn, the hidden
// mount of a panel whose screen is another's, and edit mode (lib/layoutEdit.ts): the tray of what can be added and the
// steps handed to the panel's agent once Alt is let go.

const ALT = IS_MAC ? "⌥" : "Alt";
const TRAY_ROOM = { paddingBottom: "var(--compose-tray-h, 0px)" };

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

/** The phone drawer's row of chips, under the list: what a screen's regions hold, each opening full screen. */
export function DrawerSlot() {
  return (
    <div ref={(el) => setRegionSlot("drawer", el)} className="flex shrink-0 gap-1.5 overflow-x-auto border-t px-3 py-2 [scrollbar-width:none] empty:hidden" />
  );
}

/** Right of the panes (App.tsx): the right column, when the screen's code puts one there (or in edit mode, to drop into). */
export function RightColumnArea() {
  const host = useScreenHost();
  const has = useStore((s) => !!host && !!s.rightCols[host]);
  const width = useStore((s) => (host ? s.layout.slots?.[`${host}#right`]?.width : undefined));
  const folded = useStore(rightFolded);
  const { on } = useLayoutEdit();
  const pending = usePendingInto(host, "RightColumn");
  // Hidden by the person, it takes no room; edit mode shows it, as a place to drop into
  if (!host || ((!has || folded) && !on && !pending)) {
    // Its slot goes with it: a RightColumn of the next screen mustn't draw into a frame that is gone
    return <ClearRight />;
  }
  return <RightColumnFrame host={host} width={width ?? DEFAULT_RIGHT_WIDTH} editing={on} empty={on || pending} />;
}

function ClearRight() {
  useEffect(() => setRegionSlot("right", null), []);
  return null;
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

/** A short id for a piece the tray adds, from what it shows (its path's last part, else the panel). */
const slug = (panel: string, path?: string) => (path && path !== "/" ? path.split("/").filter(Boolean).at(-1)! : panel).replace(/[^a-zA-Z0-9-]/g, "") || panel;

/**
 * Everything that can be added: each panel's home as an entry, its parts (a whole page as an entry, Tile; a list as a
 * block, Section), its assistant pinned to it; the assistant and the browser that follow the main area, a browser of
 * its own. Not a panel whose screen is another's (it has no page of its own).
 */
function useTrayItems(): (Addition & { icon: React.ReactNode })[] {
  const space = useStore((s) => currentSpace(s.layout));
  const { panels } = usePanels(space);
  const own = panels.filter((x) => x.base === undefined && x.name);
  const ic = (icon?: string, color?: string) => <PanelIcon icon={icon} color={color} className="size-4" />;
  return [
    { key: "agent", title: t("layoutEdit.assistant"), sub: t("layoutEdit.followsMain"), code: "<Assistant />", tile: false, icon: <Bot className="size-4" /> },
    {
      key: "browser-follow",
      title: t("layoutEdit.browser"),
      sub: t("layoutEdit.followsMain"),
      code: `<Browser id="browser" follow />`,
      tile: false,
      icon: <Globe className="size-4" />,
    },
    // An entry opens the panel's home page: only a panel that offers it (the Superagent's home is empty outside its
    // own screen, its screen being Code; its entry opened a pane stuck on "Loading…", 2026-12-10)
    ...own
      .filter((x) => !x.parts || x.parts.some((part) => part.path === "/"))
      .map((x) => ({
        key: `${x.key}#entry`,
        title: x.title,
        sub: t("layoutEdit.entry"),
        code: `<Tile panel="${x.name}" />`,
        tile: true,
        icon: ic(x.icon, x.color),
      })),
    ...own.flatMap((x) =>
      (x.parts ?? []).map((part) => ({
        key: `${x.key}${part.path}`,
        title: part.title || x.title,
        sub: part.page ? `${x.title} · ${t("layoutEdit.entry")}` : x.title,
        code: part.page
          ? `<Tile panel="${x.name}"${part.path !== "/" ? ` path="${part.path}"` : ""} />`
          : `<Section id="${slug(x.name, part.path)}" panel="${x.name}"${part.path !== "/" ? ` path="${part.path}"` : ""} />`,
        tile: !!part.page,
        icon: ic(part.icon ?? x.icon, x.color),
      })),
    ),
    ...own
      .filter((x) => x.assistant)
      .map((x) => ({
        key: `${x.key}#agent`,
        title: t("layoutEdit.assistant"),
        sub: x.title,
        code: `<Assistant id="assistant-${slug(x.name)}" panel="${x.name}" />`,
        tile: false,
        icon: ic(x.icon, x.color),
      })),
    {
      key: "browser",
      title: t("layoutEdit.browser"),
      sub: t("layoutEdit.ownPage"),
      code: `<Browser id="web" />`,
      tile: false,
      icon: <Globe className="size-4" />,
    },
  ];
}

/**
 * Edit mode's tray, along the bottom of the window: everything that can be added, dragged from here to where it
 * goes; a piece dragged back here is taken out. Like the widget sheet of a phone's home screen. It covers the bottom of
 * the window rather than pushing it up (that resized every terminal and chat for the length of an Alt); the regions
 * make room for it (--compose-tray-h). data-over-page: a Browser pane's page is a window above the UI in the App, and
 * covered the tray where they met (2026-12-11); it steps aside for the tray, a still of it shown meanwhile.
 */
export function LayoutTray() {
  const { on, sticky, drop } = useLayoutEdit();
  const items = useTrayItems();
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
        {sticky && (
          <Button size="sm" className="h-7" onClick={() => leaveEdit()}>
            {t("layoutEdit.done")}
          </Button>
        )}
      </div>
      {/* Wrapped, not a row scrolled sideways: a mouse can't reach what is past the edge of a hidden scroll */}
      <div className="flex max-h-[40vh] flex-wrap gap-2 overflow-y-auto px-4 pt-2 pb-3">
        {items.map((x) => (
          <div
            key={x.key}
            className="flex h-14 w-40 shrink-0 cursor-grab touch-none items-center gap-2.5 rounded-xl border bg-card px-3 select-none hover:border-foreground/30 active:cursor-grabbing"
            onPointerDown={(e) => startEditDrag(e, { add: x })}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">{x.icon}</span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[13px] font-medium">{x.title}</span>
              {x.sub && <span className="truncate text-[11px] text-muted-foreground">{x.sub}</span>}
            </span>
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

/**
 * The panels' windows for changing them (lib/layoutEdit.ts LayoutWindow), and what puts the steps into them: once Alt
 * is let go, the steps of each panel are written into its window's input box (its window opened, with a conversation
 * of its own, when it has none), replaced whenever they change until they are sent. Nothing on screen changes before
 * that: the screen is the agent's code.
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

// Where the window is, from the window's bottom-right corner: kept while the page lives, so it comes back where the
// person dragged it (one shows at a time: its panel's)
const windowAt = { right: 16, bottom: 16 };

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
  if (!w.id) return null;
  const hidden = on || screen !== w.host;
  const running = session?.status === "running";
  const ran = !!session?.lastSeq;
  const title = t("layoutEdit.agentTitle", { name: info?.title ?? w.host });
  const state = running ? <PixelLoader className="size-3.5" /> : ran && !w.drafted ? <Check className="size-3.5 text-ok" /> : null;
  const place = { right: windowAt.right, bottom: windowAt.bottom };
  // Dragged by its header: moved in place while the pointer moves (the chat isn't drawn again), kept once let go
  const drag = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button") || !box.current) return;
    e.preventDefault();
    const el = box.current;
    const r = el.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, right: windowAt.right, bottom: windowAt.bottom };
    const head = e.currentTarget as HTMLElement;
    head.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      // Its header stays reachable: never past the window's edges
      windowAt.right = Math.min(Math.max(start.right - (m.clientX - start.x), 0), window.innerWidth - r.width);
      windowAt.bottom = Math.min(Math.max(start.bottom - (m.clientY - start.y), 0), window.innerHeight - r.height);
      el.style.right = `${windowAt.right}px`;
      el.style.bottom = `${windowAt.bottom}px`;
    };
    const up = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  };
  const tool = "flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";
  const close = (
    <button
      type="button"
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
          className="fixed z-40 flex items-center gap-1 rounded-full border bg-popover py-1 pr-1 pl-3 shadow-[0_8px_32px_rgba(0,0,0,0.35)]"
          style={place}
        >
          <button type="button" className="flex items-center gap-2 text-[13px]" onClick={() => putLayoutWindow(w.host, { folded: false })}>
            <PanelIcon icon={info?.icon} color={info?.color} className="size-3.5" />
            <span>{title}</span>
            {state}
            <span className="text-muted-foreground">
              {t(w.drafted ? "layoutEdit.agentDraft" : running ? "layoutEdit.agentWorking" : "layoutEdit.agentDone")}
            </span>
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
        style={place}
      >
        <div
          className="flex h-10 shrink-0 cursor-grab touch-none items-center gap-2 border-b pr-1.5 pl-3 select-none active:cursor-grabbing"
          onPointerDown={drag}
        >
          <PanelIcon icon={info?.icon} color={info?.color} className="size-4" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{title}</span>
          {state}
          <button type="button" className={tool} title={t("layoutEdit.agentFold")} onClick={() => putLayoutWindow(w.host, { folded: true })}>
            <Minus className="size-4" />
          </button>
          {close}
        </div>
        <SessionChat id={w.id} focused={!hidden && !w.folded} className="flex-1" />
      </div>
    </>
  );
}
