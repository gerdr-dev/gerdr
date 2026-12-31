import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { SessionChat } from "./SessionChat";
import { cn } from "@/lib/utils";
import { ROW_DROP } from "@/components/TabDrag";
import { createPortal } from "react-dom";
import { addTab, addTabForSession, focusPane, splitWithSession, putSessionInPane, replaceSessionInPane, startInPagePane } from "@/lib/actions";
import { MailCheck, Pencil, SquareSplitHorizontal } from "lucide-react";
import { t } from "@/lib/i18n";
import type { ContentBlock } from "@gerdr/chat";
import type { PageStart } from "@/lib/actions/sessions";
import { fileURL } from "@/lib/chatHost";
import type { CodeMenuItem } from "@/lib/codeMenu";
import {
  activeTab,
  allLeaves,
  currentSpace,
  leaves,
  locateSession,
  newTab,
  setPane,
  sideRows,
  spaceOf,
  updateWs,
  type Layout,
  type Workspace,
} from "@/lib/layout";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { openedFromShown, useShownPieces } from "@/lib/shownPieces";
import { ownerHost, setPaneChat, showOwner, whenKnown } from "@/lib/hostView";
import {
  type CodeCloseFn,
  type CodeMenuFn,
  type CodePageFn,
  type CodePaneTagFn,
  confirmCodeCloses,
  setCodeCloseFallback,
  setCodeTasks,
  setCodeJump,
  setCodeMenu,
  setCodePage,
  setCodePaneTag,
} from "@/lib/codeMenu";
import { toggleOverview } from "@/lib/overview";
import { syncWatch } from "@/lib/sync";
import {
  type CodeDir,
  type CodeStartFn,
  codeLayout,
  focusedSession,
  get,
  layoutOf,
  panelKeyOn,
  panelsApart,
  markRead,
  set,
  CODE,
  setCodeDirs,
  setCodeNoun,
  setCodeHost,
  setLayout,
  setLayoutOf,
  setCodeOrder,
  setCodeOverview,
  setCodeStart,
  hostOrder,
  useStore,
} from "@/lib/store";
import { CodeSideContext, PanelKeyContext, PanelPaneContext } from "./visible";
import { CodeListInPane, LooseRow, PaneRow } from "@/components/UnifiedSidebar";
import { ensureDir } from "@/components/NewSession";
import { frozenOrder, useModFrozen, useModShown } from "@/lib/modHeld";

/**
 * The panel key the hooks that set up the hosted Code register under; null in a pane or a side block. A hosting
 * panel's list can be drawn in another panel's split too (CodeView in a pane), and the copy there must not register
 * a second time: its unmounting, when the split closed, would take away what the panel's own screen registered.
 */
function useHostKey(): string | null {
  const key = useContext(PanelKeyContext);
  return useContext(PanelPaneContext) ? null : key;
}

/**
 * What a conversation shows wherever it is (its menu items, its tag, how closing it is answered) is registered from
 * a pane too, as a spare (lib/codeMenu.ts Reg): the panel's own screen's comes first, the copy's is used while that
 * isn't mounted, and each removes only its own.
 */
const useSpare = () => !!useContext(PanelPaneContext);

/**
 * Code inside a panel: while the panel that renders this is the one shown, Gerdr shows Code's own layout (tabs, split
 * panes, terminals, the list beside them) in the panel's place. Code is not a special view: it is this, with Code's
 * default list. A panel makes its own Code from the same parts:
 *
 * - `sidebar` with `list="add"` (default): the panel's part above Code's own list (its workspaces);
 * - `sidebar` with `list="replace"`: the panel draws the whole list, grouping the same panes its own way (by a task's
 *   status, by person…) from useCodeRows, each row drawn with CodeRow so it looks and behaves as in Code.
 *
 * The panes are Code's own kind (Panes.tsx: the same tabs / splits / terminals), but with list="replace" they are the
 * panel's own, stored and held apart from Code mode's (store/layoutSync.ts, lib/hostView.ts): its conversations open
 * there, Code's stay in Code mode. A conversation is never in both: a panel imports one by starting a new one that
 * carries it on. list="add" shows Code's own layout.
 * docs/dev/HOSTED-CODE.md. The rest of the panel's page isn't drawn while this is mounted.
 */
export function CodeView({ sidebar, list = "add" }: { sidebar?: ReactNode; list?: "add" | "replace" }) {
  const key = useContext(PanelKeyContext);
  // The panel's page drawn in a pane or a sidebar block (core usePanelPane): Code is already around it there. Its own
  // page still hosts Code; registering from here too would unregister it when the pane closes
  const inPane = useContext(PanelPaneContext);
  // Dragged whole into another panel's split: what it opens is shown in that pane, in place of the list (paneLists)
  const paneId = inPane?.place === "pane" ? inPane.id : undefined;
  const chat = useStore((s) => (paneId ? allLeaves(s.layout).find((x) => x.pane.id === paneId)?.pane.panel?.session : undefined));
  const openHere = useCallback((id: string) => paneId && setPaneChat(paneId, id), [paneId]);
  const startHere = useCallback((ws: Workspace) => paneId && void newCodeChatInPane(ws, paneId), [paneId]);
  useEffect(() => {
    if (!key || !paneId) return;
    const me = { pane: paneId, open: (id: string) => setPaneChat(paneId, id) };
    paneLists.set(key, me);
    return () => void (paneLists.get(key) === me && paneLists.delete(key));
  }, [key, paneId]);
  useEffect(() => {
    if (!key || inPane) return;
    const host = { list };
    setCodeHost(key, host);
    // Its list (where useCodeCloseFallback usually is) comes up a moment later, through the sidebar's slot
    const confirm = setTimeout(() => confirmCodeCloses(key), 3000);
    return () => {
      clearTimeout(confirm);
      // On a panel reload its old root unmounts on a timer (dropPage) and may
      // outlive the new registration. Only remove our own, or the drawer loses the panel's list.
      if (get().codeHosts[key] === host) setCodeHost(key, null);
    };
  }, [key, list, inPane]);
  // The slot is only there while this panel is the one shown (UnifiedSidebar): another hosting panel kept mounted,
  // hidden, must not draw into it
  const slot = useStore((s) => {
    if (!key || inPane) return null;
    return panelKeyOn(s) === key ? s.codeSlot : null;
  });
  // In another panel's split (the panel dragged there whole): the list itself, in the pane, and a conversation picked
  // there in its place, with the way back to the list. It never enters the screen's layout: a conversation lives in
  // its own panel's layout only (docs/dev/HOSTED-CODE.md)
  // The list stays mounted under the conversation, only hidden, so going back finds it scrolled where it was
  // A panel adding to Code's list without a part of its own (Code itself) lists Code's conversations there
  if (paneId)
    return (
      <div className="relative h-full min-h-0">
        {/* Hidden whole, not just `invisible`: a row's button that sets its own visibility showed through (the
            Superagent's ▷ on a 待办) and took clicks. inert keeps every part of it from clicks and focus */}
        <div className={cn("absolute inset-0 overflow-y-auto overscroll-y-contain px-1.5", chat && "invisible opacity-0")} inert={!!chat || undefined}>
          {sidebar ?? (list === "add" && <CodeListInPane open={openHere} start={startHere} />)}
        </div>
        {chat && <SessionChat key={chat} id={chat} className="absolute inset-0" />}
      </div>
    );
  return slot && sidebar ? createPortal(<CodeSideContext.Provider value>{sidebar}</CodeSideContext.Provider>, slot) : null;
}

/** A row of Code's list: one pane of the current project (a conversation, a terminal, a file, a browser page…). */
export type CodeRowInfo = {
  /** The pane's id: what CodeRow and focusCodeRow take. */
  pane: string;
  kind: "session" | "terminal" | "file" | "browser" | "subagent" | "page" | "new";
  /**
   * A panel's page in a pane (kind "page"): which panel, which page, and what the page calls what it shows (core
   * usePageTitle). The 内容 panel marks the open article in its own list by it.
   */
  page?: { key: string; path: string; title?: string };
  /** Its conversation (kind "session"; a subagent's pane: the conversation it belongs to). */
  session?: string;
  /** The directory it works in, when it has one. */
  cwd?: string;
  /** The workspace its tab is in (Code's own grouping). */
  workspace: { id: string; name: string; cwd?: string };
  /** The pane in front. */
  current: boolean;
  /**
   * For a pane that isn't a conversation (a browser page, a terminal, a file): the conversation in the same tab, the
   * one it belongs to (`gerdr browser open` puts the page in its caller's tab). A list of conversations shows such a
   * pane with its conversation, not as a row of its own.
   */
  owner?: string;
  /**
   * Reached through a screen piece on screen now: one that opened it (a Section's ⋯, a Tile) or one drawing the page
   * that did (an article picked in the 内容 list, from that list on any screen). Which, as an id. The piece is its way
   * back (it lights what is in front, a click there brings the pane up), so a list leaves the row out; with no such
   * piece drawn the row is listed again (lib/shownPieces.ts).
   */
  inBlock?: string;
};

/**
 * The panes of the current project, as Code lists them (each workspace's rows, pinned first, then latest activity):
 * what a panel groups its own way under CodeView list="replace". Follow the conversations' state with useSessions.
 * A hosting panel has a layout of its own (lib/hostView.ts): by default these are its panes; `"code"` gives Code
 * mode's instead (what the person has open there: what a panel offers to import).
 */
export function useCodeRows(of: "here" | "code" = "here"): CodeRowInfo[] {
  // This panel's own panes (on screen or put aside: its list is kept up while Code mode shows), or Code's
  const key = useContext(PanelKeyContext);
  const layout = useStore((s) => (of === "code" ? codeLayout(s) : (key && layoutOf(key, s)) || (panelsApart() ? EMPTY : codeLayout(s))));
  const sessions = useStore((s) => s.sessions);
  const shown = useShownPieces();
  return useMemo(() => {
    if (layout === EMPTY) return [];
    const cur = activeTab(layout);
    const out: CodeRowInfo[] = [];
    for (const rows of sideRows(layout, undefined, sessions).values())
      for (const { ws, tab, pane } of rows) {
        const s = pane.sessionId ? sessions[pane.sessionId] : undefined;
        out.push({
          pane: pane.id,
          kind: pane.sessionId
            ? "session"
            : pane.term
              ? "terminal"
              : pane.file
                ? "file"
                : pane.browser
                  ? "browser"
                  : pane.sub
                    ? "subagent"
                    : pane.panel
                      ? "page"
                      : "new",
          ...(pane.panel ? { page: { key: pane.panel.key, path: pane.panel.path ?? "/", ...(pane.panel.title ? { title: pane.panel.title } : {}) } } : {}),
          session: pane.sessionId ?? pane.sub?.sessionId,
          cwd: s?.cwd ?? pane.term?.cwd ?? pane.draft?.cwd,
          workspace: { id: ws.id, name: ws.name, cwd: ws.cwd },
          current: tab.id === cur.id && tab.focus === pane.id,
          owner: pane.sessionId ? undefined : leaves(tab.root).find((x) => x.sessionId)?.sessionId,
          ...(openedFromShown(pane, shown) ? { inBlock: openedFromShown(pane, shown) } : {}),
        });
      }
    return out;
  }, [layout, sessions, of, shown]);
}

const EMPTY: Layout = { version: 1, workspaces: [], active: "" };

/**
 * Code's own row (icon, status dot, unread, ⌘ number, its menu), the one row every list of a hosting panel is drawn
 * with: for a pane (`pane`), for a conversation (`session`: its pane's row while it has one, else the same row with no
 * pane behind it, a click opening it), or for something of the panel's with no conversation at all (a task not handed
 * out: `label`, `icon`, `onPick`, `menu`, `drag`). Before `session`, a panel drew a look-alike of its own for each row
 * without a pane, and they drifted: no unread or status dot, so a group lit green with nothing inside showing why
 * (the Superagent panel, 2026-12-01). `where` replaces the folder shown at its end; `current` marks a row without a
 * pane as the one on screen (a pane's row knows it itself).
 */
export function CodeRow(props: CodeRowProps) {
  const { pane, session, where, below, time, timeBelow, untitled, splitDrag } = props;
  // The list drawn in another panel's split (CodeView in a pane): its own panes aren't on this screen, so a row goes by
  // its conversation, a pane of the screen's when it has one beside
  const inPane = !!useContext(PanelPaneContext);
  const found = useStore((s) => ((pane && !inPane) || !session ? undefined : locateSession(s.layout, session)?.pane.id));
  const id = inPane ? found : (pane ?? found);
  if (id)
    return (
      <PaneRow
        pane={id}
        where={where}
        below={below}
        time={time}
        timeBelow={timeBelow}
        untitled={untitled}
        icon={props.icon}
        splitDrag={splitDrag}
        aside={props.aside}
      />
    );
  if (!session && props.label == null) return null;
  return (
    <LooseRow
      {...props}
      onPick={props.onPick ?? (session ? () => showInCodeView(session) : undefined)}
      onBeside={session ? () => openBeside(session) : undefined}
    />
  );
}
/** Tells a panel this Gerdr's CodeRow takes `session` and rows with no conversation (2026-12-01). */
export const codeRowLoose = true;

export type CodeRowProps = {
  pane?: string;
  session?: string;
  where?: ReactNode;
  below?: ReactNode;
  /** Fallback timestamp (ms) when the row has no conversation (e.g. a task not handed out yet). */
  time?: number;
  /**
   * The time it last moved ends the `below` line (on a phone instead of the second line, which then holds `where`
   * alone; on desktop, at the end of `below` when idle). For a panel whose `below` is the line people read.
   */
  timeBelow?: boolean;
  untitled?: string;
  current?: boolean;
  /** A pane's row: something outside the panes is in hand (the right column's chat), so the pane in front is only on screen. */
  aside?: boolean;
  label?: string;
  /**
   * Instead of the row's own icon, unless it is a conversation's (the agent's). On a page's pane too, which is then
   * drawn like the same item's row without one: a list of the panel's items looks the same whether one is open or not.
   */
  icon?: ReactNode;
  onPick?: () => void;
  menu?: () => CodeMenuItem[];
  drag?: { type: string; data: string };
  /** A conversation's row can be dragged onto a split, including before opening it. Sidebar groups don't take it. */
  splitDrag?: boolean;
};

/**
 * Code's default list, the very part Code mode puts beside its panes: "active" and the project's workspaces. For a
 * panel that draws the list itself (list="replace") and wants it somewhere in its own: `<><Mine /><CodeList /></>`
 * is what list="add" does.
 */
export { CodeList } from "@/components/UnifiedSidebar";

/**
 * A new tab in Code (the "new conversation" page, where the agent and folder are picked), in `cwd` when given.
 * `panel` (its key): whose conversation it will be, so its tab goes in that panel's own panes, brought on screen when
 * another's are. A new conversation is started by the panel shown (hostStart), so without it a + in a panel's list
 * drawn on another's screen made that one's: 内容's + on the Superagent's screen made a task (the person, 2026-12-27).
 */
export function newCodeTab(opts?: { cwd?: string; panel?: string }) {
  // Panels without panes of their own (an older backend) all share Code's: nothing to switch to
  if (opts?.panel && panelsApart()) showOwner(opts.panel);
  toggleOverview(false);
  addTab(opts?.cwd ? { cwd: opts.cwd } : undefined);
  askedBlank = activeTab(get().layout).focus;
}
/** The new-conversation page last asked for here: bringing the panel up with it is no reason to put its home there (useCodeHome). */
let askedBlank = "";

/**
 * Show a conversation as a pane of the hosted Code: its pane when it has one, else a new tab in the workspace for its
 * directory. For the hosting panel's own conversations, which Gerdr otherwise hands back to the panel to show
 * (onShowSession): here "showing it" is a pane like any other. `beside`: on the right of the tab in front instead (a
 * page in a pane handing its item to an agent keeps the item in sight: the 内容 panel's article and its conversation).
 * `inPane`: in that pane, in place of whatever it shows (a page in a pane that becomes the conversation it started:
 * the Superagent's 待办 turning into its worker's chat where the person was reading it); shown as usual when that pane
 * is gone or the conversation already has a pane of its own. `from` with `beside`: the asking page's pane
 * (usePanelPane().id), so the conversation opens on its right wherever that pane is on screen, in place of the one the
 * same page pane opened there before (a page that moved on to another item: its old item's chat isn't left beside it).
 * A page drawn in a block passes its id too: the conversation opens beside the tab in front, on the screen shown.
 */
export function showInCodeView(id: string, replace?: string, opts?: { beside?: boolean; inPane?: string; from?: string }) {
  whenKnown(id, () =>
    opts?.inPane && putSessionInPane(opts.inPane, id) ? markRead(id) : opts?.beside && !replace ? openBeside(id, opts.from) : showKnown(id, replace),
  );
}
/**
 * Your page in pane `pane` (usePanelPane().id) becomes the conversation it starts, from the moment it is asked to: the
 * pane shows the chat with `text` said in it while `start` starts the conversation, sends it that message and gives its
 * id. Resolves true when it is there. Nothing (`start` gives nothing, e.g. it has to be decided by someone else first):
 * the page is back, false; the same when `start` throws, which is thrown on. The page unmounts meanwhile, so what it
 * needs then is kept outside its state (the words in a DraftComposer: setDraftText).
 */
export function startInPane(
  pane: string,
  o: Omit<PageStart, "content"> & { text: string; files?: { path: string; name: string; mime?: string }[] },
  start: () => Promise<string | undefined>,
): Promise<boolean> {
  const { text, files = [], ...look } = o;
  // As the backend sends them (workhost.go withAttachments): before the words, a picture as itself
  const content: ContentBlock[] = files.map((f) =>
    /^image\/(png|jpeg|gif|webp)$/.test(f.mime ?? "")
      ? { type: "image", data: "", mimeType: f.mime!, blob: fileURL(f.path) }
      : { type: "resource_link", uri: `file://${f.path}`, name: f.name },
  );
  if (text) content.push({ type: "text", text });
  return startInPagePane(pane, { ...look, content }, start);
}

/**
 * A new Code conversation started from Code's list in another panel's split: it is Code's (Code's project, a tab of
 * its own in Code's layout, so it stays in Code's list), and it shows in that pane, as any conversation picked there
 * does (docs/dev/OWNERSHIP.md rule 3). Not createInPane: that would turn the pane itself into the chat and start it as
 * the shown panel's (hostStart).
 */
async function newCodeChatInPane(ws: Workspace, pane: string) {
  const s0 = get();
  // A workspace without a directory starts at home: the backend takes a real path, not "~"
  const cwd = ws.cwd || s0.home;
  // Said at once: starting one takes a moment, and a + that seemed to do nothing read as broken
  const opening = toast.loading(t("actionsPanes.openingAgent"));
  try {
    // A workspace's folder that is gone is made again, as the new-conversation page does (ensureDir)
    await ensureDir(cwd);
    const s = await api.createSession({ agent: s0.config.defaultAgent || "claude", cwd, project: spaceOf(ws) });
    set((st) => ({ sessions: { ...st.sessions, [s.id]: s } }));
    setLayoutOf("", (l) => updateWs(l, ws.id, (w) => ({ ...w, tabs: [...w.tabs, newTab(undefined, s.id)] })));
    setPaneChat(pane, s.id);
  } catch (e: any) {
    toast.error(t("actionsSessions.openFailed", { error: e?.message ?? e }));
  } finally {
    toast.dismiss(opening);
  }
}

/**
 * Hosting panels' lists drawn in another panel's split (CodeView in a pane), by panel key: the pane and how to show a
 * conversation there. A conversation of that panel opened while its list is in the active tab of another panel's
 * screen shows in that pane, in place of the list, rather than switching screens (the person, 2026-12-16: stay on the
 * screen I dragged it into) or opening beside it (which put the conversation in another panel's layout too).
 */
const paneLists = new Map<string, { pane: string; open: (id: string) => void }>();
function paneListOnScreen(owner: string) {
  const s = get();
  // Code's own conversations ("") are listed by the project's Code panel (key <project>/.)
  const at = s.layoutOwner !== owner ? paneLists.get(owner || `${currentSpace(codeLayout(s))}/${CODE}`) : undefined;
  const tab = at && activeTab(s.layout);
  return at && tab && leaves(tab.root).some((p) => p.id === at.pane) ? at : undefined;
}

function showKnown(id: string, replace?: string) {
  const owner = ownerHost(id);
  // A panel's conversation whose list is in a split on screen opens there, even before that panel has panes of its
  // own (ownerHost then says Code's): a Superagent never shown on its own screen put its secretary's chat in the
  // Code pane beside it
  const tagged = get().sessions[id]?.tags?.panel;
  const list = replace ? undefined : (tagged && tagged !== owner && paneListOnScreen(tagged)) || paneListOnScreen(owner);
  if (list) return (list.open(id), focusPane(list.pane), markRead(id));
  // Taking the place of a conversation on screen: in that very pane, whichever side's layout it is. A panel's
  // conversation can sit in Code's panes (a bot's, opened from Code's list); going to its owner first switched to the
  // panel's own panes, where `replace` isn't, so nothing was replaced and the panel's last chat showed instead
  // (switching a bot chat's agent, 2026-12-12)
  if (replace && replace !== id && locateSession(get().layout, replace)) return replaceSessionInPane(replace, id);
  // In its own side's panes: this panel's own for its conversations (lib/hostView.ts), on screen first
  showOwner(owner);
  if (replace && replace !== id) return replaceSessionInPane(replace, id);
  toggleOverview(false);
  const loc = locateSession(get().layout, id);
  if (loc) focusPane(loc.pane.id);
  else addTabForSession(id);
  markRead(id);
}

/**
 * Show a conversation in the hosted Code and scroll it to the card with `ref` (a panel tool's gerdrCard.ref), flashing
 * it: from a list of what waits on the person straight to the question. Older parts of a long chat are loaded until it
 * is found.
 */
export function jumpInCode(session: string, ref: string) {
  showInCodeView(session);
  setCodeJump(session, ref);
}

/** The conversation in the focused pane of Code's layout, for the panel's part to mark its row. */
export function useCodeSession(): string | undefined {
  return useStore((s) => focusedSession(s.layout));
}

/**
 * A place in the panel's list that takes rows dropped on it (a group: a status, a person): put the returned ref on
 * its element. While a row of Code (CodeRow, a pane's title bar) is dragged over it, it lights up as Code's own
 * groups do; dropped, `fn` gets the pane and its conversation. A CodeRow with no pane gives its `drag` instead
 * (pane "", the conversation when it has one). Nothing moves in Code's layout: what landing there
 * means is the panel's (a task changes status).
 */
export function useCodeRowDrop(fn: (row: { pane: string; session?: string; drag?: { type: string; data: string } }) => void): (el: HTMLElement | null) => void {
  const f = useRef(fn);
  f.current = fn;
  const at = useRef<HTMLElement | null>(null);
  const on = useRef((e: Event) => f.current((e as CustomEvent).detail)).current;
  return useRef((el: HTMLElement | null) => {
    at.current?.removeEventListener(ROW_DROP, on);
    at.current = el;
    if (!el) return;
    el.dataset.rowDrop = "";
    el.addEventListener(ROW_DROP, on);
  }).current;
}

/**
 * The panel's own items for a pane's menus: its ⋯ menu and its row's right-click menu (a task's status: 移到待验收).
 * `fn` is asked each time a menu is drawn, with the pane and its conversation; return [] for none. On a phone the ⋯
 * menu is the only place for such a thing: give there whatever your list does by hover, drag or right click.
 */
export function useCodeRowMenu(fn: CodeMenuFn) {
  const key = useContext(PanelKeyContext);
  const spare = useSpare();
  const f = useRef(fn);
  f.current = fn;
  useEffect(() => {
    if (!key) return;
    setCodeMenu(key, (row) => f.current(row), spare);
    return () => setCodeMenu(key, null, spare);
  }, [key, spare]);
}

export type { CodeMenuItem } from "@/lib/codeMenu";

/**
 * Gerdr's own menu items for a hosting panel's conversation that has no pane (its tab was closed): what a CodeRow's
 * right-click menu has for it apart from the panel's items (标为已读 when unread, 在右侧分屏打开, 重命名会话), so the
 * panel's own row for it can offer the same menu as its rows that have a pane. A task's row in the Superagent panel
 * had only the panel's 移到… / 放弃任务 once its conversation was closed, its neighbours Gerdr's items too (the
 * person, 2026-11-26: "做成和普通的一模一样"). Asked each time the menu opens: it reads the state then.
 */
export function codeSessionMenu(session: string): CodeMenuItem[] {
  const st = get();
  const s = st.sessions[session];
  if (!s) return [];
  const out: CodeMenuItem[] = [];
  if (st.unread[session]) out.push({ id: "read", label: t("unifiedSidebar.markRead"), icon: <MailCheck />, onSelect: () => markRead(session) });
  out.push({
    id: "beside",
    label: t("unifiedSidebar.openBeside"),
    icon: <SquareSplitHorizontal />,
    onSelect: () => openBeside(session),
  });
  out.push({
    id: "rename",
    label: t("unifiedSidebar.renameSession"),
    icon: <Pencil />,
    onSelect: () => set({ dialog: { kind: "rename", target: "session", id: session, value: s.title ?? "" } }),
  });
  return out;
}

/** By asking page's pane: the pane its last conversation opened in. Not kept over a reload: a new split then. */
const besidePage = new Map<string, string>();

/**
 * Split directly into the active tab. Creating an intermediate tab can drop
 * the source page (keepTabs=1), destroying embedded frames and unsaved edits.
 * Reuse an existing pane rather than mounting a second copy of its chat.
 */
function openBeside(session: string, from?: string) {
  // The asking page is in a pane of the layout on screen: the conversation opens beside it, here. A panel's page split
  // into another panel's panes (a Creght editor in the Superagent's) went to its owner's layout first, which took the
  // person away from where they asked, or showed nothing they could see (the person, 2026-12-15).
  const layout0 = get().layout;
  // From a block (not a pane): beside what is in front on this screen, which is the page the block just opened
  const front = from ? activeTab(layout0) : undefined;
  const here = from ? (allLeaves(layout0).find((x) => x.pane.id === from) ?? (front && allLeaves(layout0).find((x) => x.pane.id === front.focus))) : undefined;
  if (here) {
    toggleOverview(false);
    const source = locateSession(layout0, session);
    const last = besidePage.get(here.pane.id);
    const lastHere = last && leaves(here.tab.root).some((p) => p.id === last && p.sessionId) ? last : undefined;
    if (source && source.tab.id === here.tab.id) focusPane(source.pane.id);
    // The page moved on to another item since: its conversation takes the old one's place, not a third column
    else if (!lastHere || !putSessionInPane(lastHere, session, true)) splitWithSession(session, { tabId: here.tab.id, paneId: here.pane.id, side: "right" });
    const now = locateSession(get().layout, session);
    if (now) besidePage.set(here.pane.id, now.pane.id);
    markRead(session);
    return;
  }
  showOwner(ownerHost(session));
  toggleOverview(false);
  const layout = get().layout;
  const tab = activeTab(layout);
  const source = locateSession(layout, session);
  if (source && source.tab.id === tab?.id) focusPane(source.pane.id);
  else if (tab) splitWithSession(session, { tabId: tab.id, paneId: tab.focus, side: "right" });
  else addTabForSession(session);
  markRead(session);
}

/**
 * Makes the panel's conversations alone on screen (or beside only a Browser pane / terminal) its own to close
 * (actions/hosted.ts): ⌘W / ⇧⌘W / a middle click / a pane's × give `fn` the pane and its conversation, to answer the
 * panel's way (ask where a task goes now, take a chat off the list); `fn` returning false hands it back and Gerdr
 * closes it as Code does. `tasks`: the conversations that show no × (closing them asks rather than closes); all of
 * them until it is given.
 */
export function useCodeCloseFallback(fn: CodeCloseFn, tasks?: string[]) {
  const panel = useContext(PanelKeyContext);
  const spare = useSpare();
  const key = useHostKey();
  const f = useRef(fn);
  f.current = fn;
  useEffect(() => {
    if (!panel) return;
    setCodeCloseFallback(panel, (row) => f.current(row), spare);
    return () => setCodeCloseFallback(panel, null, spare);
  }, [panel, spare]);
  // By its content, not identity: a list made anew on every render (most are) sets nothing while it stays the same
  const named = tasks?.join("\n");
  useEffect(() => {
    if (key && named != null) setCodeTasks(key, named ? named.split("\n") : []);
  }, [key, named]);
}

/**
 * Close the phone's drawer (Code's list over the page): after something in the panel's part of the list opened what
 * shows behind it (its settings). Code's own rows do it when picked; nothing to do on a wide screen.
 */
export function closeCodeDrawer() {
  if (get().drawer) set({ drawer: false });
}

/**
 * The folders the new-conversation page offers as quick picks while this panel hosts Code, in place of Code's own (the
 * project's workspaces): for a panel with its own idea of where work goes (the repositories in its settings). [] or
 * unmounting gives Code's back.
 */
export function useCodeDirs(dirs: CodeDir[]) {
  const key = useHostKey();
  const sig = JSON.stringify(dirs);
  useEffect(() => {
    if (!key) return;
    setCodeDirs(key, JSON.parse(sig));
    return () => setCodeDirs(key, null);
  }, [key, sig]);
}

export type { CodeDir } from "@/lib/store";

/**
 * What this panel calls a new one, while it hosts Code: the new-conversation page's title and an empty pane's tab
 * say `noun` instead of "新会话" (a panel whose every conversation is a task says 新任务).
 */
export function useCodeNoun(noun: string) {
  const key = useHostKey();
  useEffect(() => {
    if (!key) return;
    setCodeNoun(key, noun || null);
    return () => setCodeNoun(key, null);
  }, [key, noun]);
}

/**
 * The conversations this panel's list shows, in its order: while it hosts Code, the keys go by it, not by Code's tabs
 * and workspaces (which it doesn't show). ⌘1–9 / prefix+1–9 the Nth (numbered on its rows while ⌘ is held: CodeRow
 * by itself, a row of the panel's own with useCodeNumber), ⇧⌘] / ⇧⌘[ the next / previous, ⌘E the one before, ⌘W lands
 * on the neighbour; the workspace keys do nothing. Call it where the list is ordered, with every row that has a
 * conversation, opened in Code or not.
 */
export function useCodeOrder(sessions: string[]) {
  const key = useHostKey();
  const sig = sessions.join(",");
  useEffect(() => {
    if (!key) return;
    setCodeOrder(key, sig ? sig.split(",") : []);
    return () => setCodeOrder(key, null);
  }, [key, sig]);
}

/**
 * The conversations the phone overview pages through while this panel hosts Code, in this order: its strip of tabs
 * and the swipe between them. Without it the overview is Code's "active" (every agent that ran in the project), which
 * the panel's list doesn't show. Give the ones worth swiping between (at work, waiting on the person), not the whole
 * list; [] is an empty overview, unmounting gives Code's back.
 */
export function useCodeOverview(sessions: string[]) {
  const key = useHostKey();
  const sig = sessions.join(",");
  useEffect(() => {
    if (!key) return;
    setCodeOverview(key, sig ? sig.split(",") : []);
    syncWatch(); // the pages around the shown tile are streamed (overviewState.phonePages): they move with the list
    return () => (setCodeOverview(key, null), syncWatch());
  }, [key, sig]);
}

/** The number ⌘N puts on this conversation's row while ⌘ is held (1–9), for a row the panel draws itself; else undefined. */
export function useCodeNumber(session?: string): number | undefined {
  const shown = useModShown();
  useModFrozen();
  if (!shown || !session) return undefined;
  const i = frozenOrder(hostOrder() ?? []).indexOf(session);
  return i >= 0 && i < 9 ? i + 1 : undefined;
}

/**
 * While this panel hosts Code, conversations started in Code go through `fn` instead of becoming Code's (createInPane:
 * the new-conversation page, ⌘D, a new tab that starts at once; the overview's new agent; a fork): the panel starts
 * one of its own (a task's worker, with its tools and rules), sends nothing, and answers with its id. Gerdr types in
 * gerdr-core.d.ts list what isn't routed.
 */
export function useCodeStart(fn: CodeStartFn) {
  const key = useHostKey();
  const f = useRef(fn);
  f.current = fn;
  useEffect(() => {
    if (!key) return;
    setCodeStart(key, (o) => f.current(o));
    return () => setCodeStart(key, null);
  }, [key]);
}

/**
 * What this panel's Code opens with when there is nothing in it: on coming up (its first time, or with everything
 * closed) a layout that holds only one blank pane (the new-conversation page) gets one of the panel's pages there
 * instead, the path `fn` answers (null: keep the blank). Asked once each time the panel's panes come on screen, so a
 * new conversation the person opens later stays: the 内容 panel opened on the new-conversation page, where a new page
 * is what one comes for (the person, 2026-12-18: 「一进来…打开的是新建 agent…需要换成新内容」).
 */
export function useCodeHome(fn: () => string | null | Promise<string | null>) {
  const key = useHostKey();
  const f = useRef(fn);
  f.current = fn;
  const shown = useStore((s) => !!key && s.layoutOwner === key);
  useEffect(() => {
    if (!key || !shown) return;
    const blank = loneBlank(get().layout);
    if (!blank || blank === askedBlank) return;
    let off = false;
    Promise.resolve(f.current())
      .then((path) => {
        // Still that blank, still on screen: the person may have started something meanwhile
        if (off || !path || get().layoutOwner !== key || loneBlank(get().layout) !== blank) return;
        setLayout((l) => setPane(l, blank, { draft: undefined, panel: { key, ...(path !== "/" ? { path, home: path } : {}) } }));
      })
      .catch((e) => console.error("the panel's home page", e));
    return () => void (off = true);
  }, [key, shown]);
}

/** The id of the layout's only pane when it is a blank one (the new-conversation page), else undefined. */
function loneBlank(l: Layout): string | undefined {
  const all = allLeaves(l);
  if (all.length !== 1) return undefined;
  const p = all[0].pane;
  return p.sessionId || p.sub || p.term || p.file || p.browser || p.panel ? undefined : p.id;
}

/**
 * A tag after a pane's title, from the panel: what it knows about the conversation in that pane (a task's number and
 * status), and with `items` a menu on it (move it). `fn` is asked whenever this component renders, so call the hook
 * where the data it reads lives. Return null for no tag, a list for several (each its own chip and menu).
 */
export function useCodePaneTag(fn: CodePaneTagFn) {
  const key = useContext(PanelKeyContext);
  const spare = useSpare();
  const f = useRef(fn);
  f.current = fn;
  // Every render: what fn answers follows the panel's own state, which only its renders tell of
  useEffect(() => {
    if (key) setCodePaneTag(key, (row) => f.current(row), spare);
  });
  useEffect(() => () => void (key && setCodePaneTag(key, null, spare)), [key, spare]);
}

/**
 * What a page of the panel's stands for when a pane shows it (an item with no conversation yet, a to-do): where it will
 * work, and whether it is a task. As useCodePaneTag, asked again whenever this component renders.
 */
export function useCodePage(fn: CodePageFn) {
  const key = useContext(PanelKeyContext);
  const spare = useSpare();
  const f = useRef(fn);
  f.current = fn;
  useEffect(() => {
    if (key) setCodePage(key, (page) => f.current(page), spare);
  });
  useEffect(() => () => void (key && setCodePage(key, null, spare)), [key, spare]);
}

export type { CodePaneTag } from "@/lib/codeMenu";
