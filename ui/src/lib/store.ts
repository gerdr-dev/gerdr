// The app's state (zustand) and the small actions on it. The rest lives in store/, one file per area so agents editing
// different parts don't collide: config.ts (the Config type, defaults), prefs.ts (per-device settings), layoutSync.ts
// (layout write-back), transcripts.ts (session logs). They are re-exported here, so importers keep using "./store".
import type { Shared } from "./share";
import { useRef } from "react";
import { create } from "zustand";
import { api, clientId, type DoctorReport, type FileStat } from "./api";
import { activeTab, currentSpace, defaultLayout, leaves, phoneRoot, type Layout } from "./layout";
import type { AppUpdateStatus } from "./native";
import { loadOverview, overviewFocus, overviewIds, phonePages, type Overview } from "./overviewState";
import { isPhone } from "./phone";
import type { BroughtProvider } from "./llmProviders";
import type { AgentInfo, HostInfo, RemoteConn, SessionSummary } from "./types";
import { DEFAULT_CONFIG, orderAgents, type Config, type SharedDraft } from "./store/config";
import { type DevicePrefs, loadDevice, loadLocalFont, loadPanelsOn, loadSidebar, loadSidebarW, loadUnread } from "./store/prefs";

export * from "./store/config";
export * from "./store/prefs";
export * from "./store/layoutSync";
export * from "./store/transcripts";
export * from "./store/begun";

type Dialog =
  | { kind: "palette" }
  | { kind: "help" }
  /** host: another computer's screen (docs/dev/MULTIHOST.md); unset = this one */
  | { kind: "screen"; host?: string }
  /** bot: Settings → Bots opens with that bot (its intake key) in front, from its group in a panel's list */
  | { kind: "settings"; tab?: string; addon?: string; bot?: string }
  | { kind: "sessions" }
  /** Files another app shared with the phone App: which conversation they are for (lib/share.ts) */
  | { kind: "share"; share: Shared }
  | { kind: "workspaces" }
  // space = a herdr-style session (layout.ts Space); newSpace reuses the rename dialog to name a new one (id unused)
  | { kind: "rename"; target: "tab" | "session" | "space" | "newSpace" | "panel"; id: string; value: string }
  | { kind: "newWorkspace" }
  | { kind: "editWorkspace"; id: string }
  | { kind: "workSource"; project: string; bundle?: { id: string; source: string }; action: "install" | "new" }
  /** back: opened from Settings → Projects & panels, which it reopens when it closes (one dialog shows at a time) */
  | { kind: "panelIcon"; key: string; title: string; icon?: string; color?: string; back?: "settings" }
  /** a project's icon on the rail (layout.ts Space icon / color); project = its space id */
  | { kind: "projectIcon"; project: string; name: string; icon?: string; color?: string; back?: "settings" }
  /** a project's skills / MCP (ProjectExtDialog); project = its space id */
  | { kind: "projectExt"; project: string; name: string; tab?: "skills" | "mcp" | "memory" | "off" }
  /** A bot's own skills / MCP and what it switches off (the same dialog as a project's, ProjectExtDialog) */
  | {
      kind: "botExt";
      bot: string;
      project: string;
      name: string;
      tab?: "skills" | "mcp" | "off";
      back?: "settings";
    }
  | { kind: "importHerdr" }
  | { kind: "importClaudeDesktop" }
  /** host: the agent's records on another computer (docs/dev/MULTIHOST.md) */
  | { kind: "importAgent"; agent: string; cwd: string; paneId: string; host?: string }
  | { kind: "resume"; sessionId: string; paneId: string }
  /** carry a conversation on on another computer (MoveSessionDialog) */
  | { kind: "moveSession"; sessionId: string; paneId: string }
  | { kind: "sessionPlugins"; sessionId: string }
  /** fork a conversation into a new one, with the same agent or another (ForkSessionDialog) */
  /** before: forked from a reply, the fork ends right before this user message (hub CreateOptions.ForkBefore) */
  | { kind: "forkSession"; sessionId: string; before?: string }
  | { kind: "file"; stat: FileStat }
  | { kind: "pickFile"; path: string; candidates: string[]; beside?: boolean; host?: string }
  | null;

export type State = {
  ready: boolean;
  authError: boolean;
  connected: boolean;
  /**
   * What the connection is doing while not connected (sync.ts), so the UI can say "reconnecting" instead of a bare "offline":
   * connecting = an attempt is in flight; waiting = backing off, next attempt at `at` (ms). Meaningless while connected.
   */
  conn: { state: "connecting" } | { state: "waiting"; at: number };
  /**
   * Since when (ms) the page can't say it shows the latest, 0 = it can (sync.ts judge). Also set while `connected`: on
   * a bad network the connection stays open and nothing, or old news, comes through it.
   */
  behind: number;
  /**
   * The WebSocket has opened at least once since the page loaded. Before that the status says "connecting", not
   * "reconnecting", and the very first attempt shows nothing (the page is already showing its own loading state).
   */
  everConnected: boolean;
  /** Some connection attempt has failed or dropped since the page loaded: we're past the first try. */
  connRetrying: boolean;
  /**
   * The backend said it is about to restart on purpose ("restarting": an update the App applies, or Settings →
   * Restart), with the version going away. Until the connection is back the status says so instead of "connection
   * lost"; see restartingNow.
   */
  restarting: { reason: "update" | "restart"; version: string; at: number } | null;
  keptTabs: string[]; // 现在挂在页面里的 tab（当前那个排第一），App 维护
  version: string;
  /** When the running backend was installed (unix ms; 0 = unknown): the version string alone doesn't say how old it is. */
  installedAt: number;
  /** The desktop App's update status (desktop/main.js updateStatus); null in a browser / before the shell answered. */
  appUpdate: AppUpdateStatus | null;
  home: string;
  addonsDir: string;
  agents: AgentInfo[];
  /** 正在连着的远程界面：设置里「远程访问」tab 上的红点和「正在连接」列表。 */
  remoteConns: RemoteConn[];
  /** The model providers add-ons bring (lib/llmProviders.ts). */
  addonModels: BroughtProvider[];
  /** Other computers this one drives (Settings → Computers, docs/dev/MULTIHOST.md). */
  hosts: HostInfo[];
  /** Goes up when a folder sync changed (docs/dev/SYNC.md): Settings → Storage reads them again. */
  syncRev: number;
  /** Latest diagnosis (Labs → Diagnosis); a "bad" one puts a red dot by Settings in the sidebar. */
  doctor: DoctorReport | null;
  sessions: Record<string, SessionSummary>;
  /** 每个会话的对话（只有订阅着的会话有）；tv 是它的版本号，变了就重画。 */
  tv: Record<string, number>;
  /**
   * Sessions just subscribed to whose log has more than we hold (nothing cached, or the cache is behind), waiting for
   * the server's catch-up frame (sync.ts syncWatch). Switching to one keeps the old view up until it's in (useCaughtUp).
   */
  catchingUp: Record<string, true>;
  /** 会话日志前面还有没拉的（打开时服务端只推最近一段）：more = 还有，loading = 正在拉。没有这一项 = 已经到头了。 */
  older: Record<string, "more" | "loading">;
  /** The layout on screen: Code mode's, or a panel's own (layoutOwner). store/layoutSync.ts */
  layout: Layout;
  /** Whose `layout` is: "" = Code mode's, else the key of the panel whose own panes they are. */
  layoutOwner: string;
  /** The layouts not on screen, by owner ("" = Code's while a panel's is shown). */
  stashed: Record<string, Layout>;
  config: Config;
  prefixActive: boolean;
  dialog: Dialog;
  sidebar: boolean;
  /** Sidebar width in px (drag its right edge; the overview's list follows). Per device, in localStorage. */
  sidebarW: number;
  /**
   * A conversation the Work page asked to show over itself (showSession in the site's gerdr.ts), e.g. a worker it
   * started: the real chat with the real composer (images, files), without making it the project's Work agent.
   */
  workPeek: WorkPeek | null;
  /**
   * Conversations a mounted UI draws itself (core SessionChat in a project's Work page), with how many of its chats
   * show each: they're streamed like a pane on screen while any is mounted.
   */
  mountWatch: Record<string, number>;
  /**
   * Which panel each project shows: CODE (Code, a panel like the others: what a project not in here shows), "" its own
   * Work, else a panel's name (a project can have several, work.Runner panels). Per device, in localStorage. Read it
   * through panelOn.
   */
  workPanels: Record<string, string>;
  /**
   * The panel on screen in each project whose screen is another panel's (its ui.json "base", lib/compose.ts), by
   * name: its base is what workPanels / mode show, this says its code's additions are drawn and its button is the one
   * lit. Per device, like workPanels.
   */
  composed: Record<string, string>;
  /**
   * Where Gerdr draws what a panel's code puts in the screen's regions (core UnderList / RightColumn): an element
   * under the sidebar's list, the right column beside the panes, and the phone drawer's row of chips. Set while they
   * are drawn.
   */
  regionSlots: { under: HTMLElement | null; right: HTMLElement | null; drawer: HTMLElement | null };
  /** Panels whose code puts a right column on the screen (core RightColumn), by key: the column is drawn for them. */
  rightCols: Record<string, true>;
  /**
   * The assistant blocks (slot ids) in the right column, open or folded, by whose ("" = the panel looked at; else a
   * panel key): what a page of that panel in a pane opens goes there (lib/compose.ts useAssistantBeside).
   */
  besideAssistants: Record<string, string[]>;
  /**
   * Panels whose page hosts Code (core CodeView), by key. While one of them is the panel shown, what the person sees
   * is Code's own layout (sidebar, tabs, panes) with the panel's part in it, not the panel's page over Code: codeShown.
   */
  codeHosts: Record<string, CodeHost>;
  /**
   * The hosting panels that answer closing a conversation alone on screen themselves (core useCodeCloseFallback), by
   * key, with the conversations that are their tasks (true: all of them, as the panel gave none yet): a task shows no
   * × and closing it asks the panel; any other conversation closes (actions/hosted.ts hostedClosable).
   */
  codeCloses: Record<string, true | string[]>;
  /**
   * The folders a hosting panel offers as quick picks on the new-conversation page (core useCodeDirs), by panel key,
   * in place of Code's own (the project's workspaces): a panel that doesn't group by workspace has its own idea of
   * where work goes (the repositories in its settings).
   */
  codeDirs: Record<string, CodeDir[]>;
  /**
   * What a hosting panel calls a new one (core useCodeNoun), by panel key: the new-conversation page's title and an
   * empty pane's tab say it instead of "新会话" (Superagent: everything opened there is a task, 新任务).
   */
  codeNouns: Record<string, string>;
  /**
   * The conversations a hosting panel wants as the phone overview's tiles, in its order (core useCodeOverview), by
   * panel key: while it shows, the overview is these instead of Code's "active", which the panel's list doesn't show.
   * In the store, not a plain map like the keys' order: the overview's tiles are drawn from it and must follow it.
   */
  codeOverviews: Record<string, string[]>;
  /** How many installed panels (every project) have an update waiting (lib/panels.ts refreshPanelUpdates): the settings dot. */
  panelUpdates: number;
  /** Where a hosting panel's sidebar part is drawn: an element at the top of Code's list (UnifiedSidebar), while it shows. */
  codeSlot: HTMLElement | null;
  /** The all-agents overview (lib/overview.ts): covers the sidebar and the tabs while on. Per device, in localStorage. */
  overview: Overview;
  /**
   * 字号（px）：每台设备各一份，存本机（localStorage），不进 config —— config 存服务端、所有设备共用，
   * 手机上调大了字，电脑上不该跟着变大。0 = 这台还没设过，用 config.fontSize（以前存在那儿的，老用户设过的照旧生效）。
   */
  localFont: number;
  /** This device's own values for the settings in DEVICE_KEYS (localStorage); read them with prefOf. */
  device: DevicePrefs;
  /** 手机上：侧栏抽屉开着没有（不存盘 —— 每次打开页面都该先看见对话）。 */
  drawer: boolean;
  unread: Record<string, true>;
  /** 每个 pane 输入框里还没发的字（切 tab 不丢）。 */
  drafts: Record<string, string>;
  /** 每个 pane 输入框里贴了还没发的图：和字一样，tab 不保留时切走输入框会卸载，放组件里就丢了（用户报的）。 */
  draftImgs: Record<string, { data: string; mimeType: string; url: string; path?: string; name?: string; blob?: string }[]>;
  /**
   * Session id → the composer content every device agrees on (sync.ts pushDraft / the server's "draft" frames). The
   * composer copies it into its pane's draft when it changes, and pushes its own edits here.
   */
  sharedDrafts: Record<string, SharedDraft>;
  /**
   * The one message put aside with ⌘S (actions.stashDraft): text and images, not tied to a pane, so it can be taken back
   * out in any other session or agent. Memory only, like drafts.
   */
  stash: { text: string; imgs: State["draftImgs"][string] } | null;
  /** Bumped when add-ons load / unload or their state changes: what reads them re-renders. */
  addonVersion: number;
  /** Bumped on "addon_stores": the store tab fetches again. */
  addonStoresVersion: number;
  /** Bumped on "ext" (gerdr's skills / MCP changed outside the Settings page): what lists them fetches again. */
  extVersion: number;
  /** 正在直接开会话的 pane（⌘D 复制）：开好之前别画空面板（挑 agent 那一屏闪一下再变成对话，用户不想看见）。不存盘。 */
  starting: Record<string, true>;
  /** The conversation being started in a pane, by pane id: what it draws until there is one (store/begun.ts). */
  begun: Record<string, SessionSummary>;
};

/**
 * The panels that hosted Code last time, remembered on this device: after a reload they show Code at once, while their
 * module is still loading, instead of an empty page (asked for: on a phone through the relay the Superagent panel was
 * a blank screen for seconds before its CodeView mounted). Taken as a guess until the panel's own CodeView confirms it:
 * MountRoot drops a guess the panel didn't confirm (dropGuessedHost), so a panel that stopped hosting Code, or broke,
 * still gets its page back.
 */
const HOSTS_KEY = "gerdr.codeHosts";
const guessedHosts = new Set<string>();
function loadCodeHosts(): Record<string, CodeHost> {
  try {
    const saved = JSON.parse(localStorage.getItem(HOSTS_KEY) || "{}") ?? {};
    const out: Record<string, CodeHost> = {};
    for (const [k, v] of Object.entries(saved))
      if (v === "add" || v === "replace") {
        out[k] = { list: v };
        guessedHosts.add(k);
      }
    return out;
  } catch {
    return {};
  }
}
/**
 * The overview tiles a hosting panel last gave (core useCodeOverview), remembered with the hosts and for the same
 * reason: until the panel has loaded and read its own list again, the phone's overview shows these instead of falling
 * back to Code's "active", which a panel's list doesn't show (asked for: after a reload it flashed 进行中是空的, then
 * the panel's tasks).
 */
const OVERVIEWS_KEY = "gerdr.codeOverviews";
function loadCodeOverviews(): Record<string, string[]> {
  try {
    const saved = JSON.parse(localStorage.getItem(OVERVIEWS_KEY) || "{}") ?? {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(saved)) if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = v;
    return out;
  } catch {
    return {};
  }
}
function saveCodeOverviews(o: Record<string, string[]>) {
  try {
    localStorage.setItem(OVERVIEWS_KEY, JSON.stringify(o));
  } catch {}
}
/**
 * The panels that answered closing themselves last time (codeCloses), remembered with the hosts and for the same reason:
 * while the panel loads, a task alone on screen shows no × that comes and goes. Dropped when the panel's Code is up and
 * no close came with it (core CodeView: a panel that stopped answering it).
 */
const CLOSES_KEY = "gerdr.codeCloses";
function loadCodeCloses(): Record<string, true | string[]> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CLOSES_KEY) || "[]");
    return Array.isArray(saved) ? Object.fromEntries(saved.filter((k) => typeof k === "string").map((k) => [k, true as const])) : {};
  } catch {
    return {};
  }
}
/** core useCodeCloseFallback taking panel `key`'s close (with its tasks, true: all) or dropping it (null). */
export function setCodeCloses(key: string, tasks: true | string[] | null) {
  const cur = get().codeCloses;
  const was = cur[key];
  if (was === tasks || (Array.isArray(was) && Array.isArray(tasks) && was.join("\n") === tasks.join("\n"))) return;
  if (!was && !tasks) return;
  const next = { ...cur };
  if (tasks) next[key] = tasks;
  else delete next[key];
  set({ codeCloses: next });
  try {
    localStorage.setItem(CLOSES_KEY, JSON.stringify(Object.keys(next)));
  } catch {}
}
function saveCodeHosts(hosts: Record<string, CodeHost>) {
  try {
    localStorage.setItem(HOSTS_KEY, JSON.stringify(Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k, v.list]))));
  } catch {}
}

export const useStore = create<State>(() => ({
  ready: false,
  authError: false,
  connected: false,
  conn: { state: "connecting" },
  behind: 0,
  everConnected: false,
  connRetrying: false,
  restarting: null,
  keptTabs: [],
  version: "",
  installedAt: 0,
  appUpdate: null,
  home: "",
  addonsDir: "",
  agents: [],
  remoteConns: [],
  addonModels: [],
  hosts: [],
  syncRev: 0,
  doctor: null,
  sessions: {},
  tv: {},
  catchingUp: {},
  older: {},
  layout: defaultLayout(),
  layoutOwner: "",
  stashed: {},
  config: DEFAULT_CONFIG,
  device: loadDevice(),
  prefixActive: false,
  dialog: null,
  sidebar: loadSidebar(),
  sidebarW: loadSidebarW(),
  workPeek: null,
  mountWatch: {},
  workPanels: loadPanelsOn(),
  composed: loadComposed(),
  regionSlots: { under: null, right: null, drawer: null },
  rightCols: {},
  besideAssistants: {},
  codeHosts: loadCodeHosts(),
  codeCloses: loadCodeCloses(),
  codeDirs: {},
  codeNouns: {},
  codeOverviews: loadCodeOverviews(),
  panelUpdates: 0,
  codeSlot: null,
  overview: loadOverview(),
  localFont: loadLocalFont(),
  drawer: false,
  unread: loadUnread(),
  drafts: {},
  draftImgs: {},
  sharedDrafts: {},
  stash: null,
  addonVersion: 0,
  addonStoresVersion: 0,
  extVersion: 0,
  starting: {},
  begun: {},
}));

/** The store as it is, whatever asCode says (store/layoutSync.ts, which writes the layouts themselves). */
export const rawGet = useStore.getState;

/**
 * The store as Code on screen would see it: Code's layout in `layout`, Code as the panel shown. Code's own list drawn
 * in another panel's split (core CodeView in a pane) acts on Code's panes, not the ones on screen, through the same
 * actions Code mode uses: they read `get()` and write `setLayout`, and inside inCode both say Code's. So that list is
 * Code's one list (UnifiedSidebar CodeList), not a copy of it that drifts (docs/dev/OWNERSHIP.md rule 4).
 */
const projected = new WeakMap<State, State>();
export function asCode(s: State): State {
  if (s.layoutOwner === "" && panelOn(s) === CODE) return s;
  let p = projected.get(s);
  if (!p) {
    const layout = s.layoutOwner === "" ? s.layout : (s.stashed[""] ?? s.layout);
    const workPanels = { ...s.workPanels };
    delete workPanels[currentSpace(layout)];
    p = { ...s, layout, layoutOwner: "", workPanels };
    projected.set(s, p);
  }
  return p;
}

let codeScope = 0;
/** Run `fn` with get() and setLayout acting on Code's layout (asCode). Synchronous: what runs after an await is outside. */
export function inCode<T>(fn: () => T): T {
  codeScope++;
  try {
    return fn();
  } finally {
    codeScope--;
  }
}
/**
 * Run `fn` outside any inCode scope: what Code's list in a split does to the screen around it (show a conversation
 * in its pane), not to Code's panes. That pane is in the layout on screen, which inCode hides.
 */
export function onScreen<T>(fn: () => T): T {
  const was = codeScope;
  codeScope = 0;
  try {
    return fn();
  } finally {
    codeScope += was;
  }
}

/**
 * Start an inCode scope that ends once the event of type `type` has run every handler (capture at a React element):
 * when it reaches window, or on the next task if a handler stopped it. Not a microtask: those run between React's
 * capture and bubble listeners, before the onClick it is for.
 */
export function inCodeForEvent(type: string) {
  codeScope++;
  let open = true;
  const end = () => {
    if (!open) return;
    open = false;
    codeScope--;
    window.removeEventListener(type, end);
    clearTimeout(timer);
  };
  window.addEventListener(type, end, { once: true });
  const timer = setTimeout(end, 0);
}

export const get = (): State => (codeScope ? asCode(useStore.getState()) : useStore.getState());

/**
 * useStore for something that is only drawn while `live` (a dialog that stays mounted while closed): when not live it
 * keeps returning what it last had, so store changes don't re-render it. The session pickers built a row for every
 * session (500+) on each summary pushed while a turn streams, closed and drawing nothing: ~40% of a phone's main
 * thread on the overview, which made swiping and scrolling stutter. Holding the last value, not dropping it, keeps
 * the list as it was through the dialog's closing fade.
 */
export function useStoreWhile<T>(live: boolean, pick: (s: State) => T): T {
  const last = useRef<{ v: T } | null>(null);
  const v = useStore((s) => (live || !last.current ? pick(s) : last.current.v));
  last.current = { v };
  return v;
}

/** 给 streamdown 的 linkSafety：在组件里调（订阅了 config，切开关后已渲染的消息也跟着变）。 */
export const useLinkSafety = () => ({ enabled: useStore((s) => s.config.confirmLinks !== false) });
export const set = useStore.setState;

/**
 * A restart the backend announced, still within the time one takes: past a minute it didn't come back as planned and
 * the status goes back to the plain "connection lost" with its retry countdown.
 */
export const restartingNow = (s: Pick<State, "restarting">) => (s.restarting && Date.now() - s.restarting.at < 60_000 ? s.restarting : null);

/**
 * The store.dialog of one of these kinds, for the dialog that draws it: `open` is whether it is the one open now, `d`
 * is it, or after it closed the one it last was. closeDialog() sets store.dialog to null at once, while the Dialog
 * plays its closing fade for ~200ms more: a dialog that read store.dialog directly drew that fade empty (title, text
 * and buttons gone) or returned null and was cut off with no animation at all. So draw from `d` and gate on `open`.
 */
export function useDialogOf<K extends NonNullable<Dialog>["kind"]>(...kinds: K[]): { open: boolean; d: Extract<NonNullable<Dialog>, { kind: K }> | null } {
  const cur = useStore((s) => (s.dialog && (kinds as string[]).includes(s.dialog.kind) ? (s.dialog as Extract<NonNullable<Dialog>, { kind: K }>) : null));
  const last = useRef(cur);
  if (cur) last.current = cur;
  return { open: !!cur, d: cur ?? last.current };
}

/** Close whatever store.dialog overlay is open (the dialogs rendered by components/Dialogs.tsx). */
export const closeDialog = () => set({ dialog: null });

export function setConfig(patch: Partial<Config>) {
  const next = { ...get().config, ...patch };
  set({
    config: next,
    ...("agentOrder" in patch ? { agents: orderAgents(get().agents, next.agentOrder) } : {}),
  });
  const put = api.putConfig(next, clientId);
  put.catch(() => {});
  // The agent list normally arrives as an "agents" frame right after the save; if that frame is lost (the socket
  // reconnecting at that moment), Settings → Agent kept showing the old list although the agent was saved. The
  // backend applies the new agents before it answers the PUT, so fetching the list then always gets the new one.
  if ("agents" in patch || "agentOrder" in patch) put.then(refreshAgents, () => {});
}

/** Fetch the agent list again: the fallback for a lost "agents" frame (setConfig above, Settings → Agent opening). */
export function refreshAgents() {
  return api
    .agents()
    .then((h) => {
      if (Array.isArray(h.agents)) set({ agents: orderAgents(h.agents, get().config.agentOrder) });
    })
    .catch(() => {});
}

export function upsertSession(s: SessionSummary) {
  set((st) => ({ sessions: { ...st.sessions, [s.id]: s } }));
}

/**
 * Unread is one set for every device, kept by the backend (server/unread.go): changes go there and come back to every
 * client as an "unread" frame (sync.ts). `server` is false against a backend from before that (no `unread` in hello),
 * which keeps the old per-device copy in localStorage until it restarts onto a new binary.
 */
export const unreadSync = { server: false };

/** The set as the backend sent it (hello, "unread" frames). */
export function gotUnread(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const unread: Record<string, true> = {};
  for (const [k, v] of Object.entries(raw)) if (v) unread[k] = true;
  set({ unread });
}

function saveUnread(id: string, on: boolean, unread: Record<string, true>) {
  if (unreadSync.server) return void api.setUnread(id, on, clientId).catch(() => {});
  try {
    localStorage.setItem("gerdr.unread", JSON.stringify(unread));
  } catch {}
}

export function markRead(id: string) {
  if (!get().unread[id]) return;
  set((s) => {
    const unread = { ...s.unread };
    delete unread[id];
    saveUnread(id, false, unread);
    return { unread };
  });
}

export function markUnread(id: string) {
  if (get().unread[id]) return;
  set((s) => {
    const unread = { ...s.unread, [id]: true as const };
    saveUnread(id, true, unread);
    return { unread };
  });
}

/**
 * Code's name among a project's panels (its key "<project>/."): the server's work.CodeName, a name no panel the person
 * adds can have. Code is a panel like the others (internal/work/code.go): its page is Gerdr's own Code (core CodeView).
 */
export const CODE = ".";

/** The panel project `space` shows (CODE when it was never switched to another on this device). */
export function panelOn(s: Pick<State, "workPanels" | "layout"> = get(), space = currentSpace(s.layout)): string {
  return s.workPanels[space] ?? CODE;
}

/** The key of the panel on screen ("<space>/<name>", the project's own Work: "<space>"). */
export function panelKeyOn(s: Pick<State, "workPanels" | "layout"> = get()): string {
  const space = currentSpace(s.layout);
  const panel = panelOn(s, space);
  return panel ? `${space}/${panel}` : space;
}

/** Code is the panel on screen. */
export const codeOn = (s: Pick<State, "workPanels" | "layout"> = get()) => panelOn(s) === CODE;

/** Show panel `panel` of project `space` (CODE: Code, "": its own Work). Closes the phone drawer. */
export function setWorkPanel(space: string, panel: string) {
  const workPanels = { ...get().workPanels, [space]: panel };
  if (panel === CODE) delete workPanels[space];
  set({ workPanels, drawer: false });
  try {
    localStorage.setItem("gerdr.panelOn", JSON.stringify(workPanels));
  } catch {}
}

/** Show Code in the project on screen (actions showCode: only when Code's panes aren't already what shows). */
export const showCodePanel = () => setWorkPanel(currentSpace(get().layout), CODE);

function loadComposed(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem("gerdr.composed") || "{}") ?? {};
  } catch {
    return {};
  }
}

/** Mark panel `name` (one with a base) as the one on screen in project `space` ("" = none): lib/compose.ts showComposed. */
export function setComposed(space: string, name: string) {
  if ((get().composed[space] ?? "") === name) return;
  const composed = { ...get().composed, [space]: name };
  if (!name) delete composed[space];
  set({ composed });
  try {
    localStorage.setItem("gerdr.composed", JSON.stringify(composed));
  } catch {}
}

/**
 * How a panel hosts Code (core CodeView). list: what becomes of Code's own list (its workspaces and "active") —
 * "add": it stays, the panel's part goes above it; "replace": the panel draws the whole list (its own grouping of
 * the same panes: by a task's status, by person…), Code's isn't drawn.
 */
export type CodeHost = { list: "add" | "replace" };

/** Code, the panel: its page is CodeView with Code's own list, known before its code has loaded. */
const CODE_HOST: CodeHost = { list: "add" };

/** How the panel on screen hosts Code (core CodeView), if it does; Code itself always does. */
export function codeHost(s: Pick<State, "layout" | "workPanels" | "codeHosts"> = get()): CodeHost | undefined {
  return codeOn(s) ? CODE_HOST : s.codeHosts[panelKeyOn(s)];
}

/** The tasks of the hosting panel shown when it answers closing itself (codeCloses; true: all), else undefined. */
export function hostTasks(s: Pick<State, "layout" | "workPanels" | "codeHosts" | "codeCloses"> = get()): true | string[] | undefined {
  if (!codeHost(s)) return undefined;
  return s.codeCloses[panelKeyOn(s)];
}

/**
 * color: the panel's colour for it (a CSS colour the person picked), on its folder icon. default: the folder a new one
 * starts in when its pane has none yet, instead of the home folder (a board whose tasks work in their own folders).
 */
export type CodeDir = { path: string; name?: string; color?: string; default?: boolean };

/** The quick-pick folders of the hosting panel on screen, when it gave any (core useCodeDirs). */
export function hostDirs(s: Pick<State, "layout" | "workPanels" | "codeHosts" | "codeDirs"> = get()): CodeDir[] | undefined {
  if (!codeHost(s)) return undefined;
  const dirs = s.codeDirs[panelKeyOn(s)];
  return dirs?.length ? dirs : undefined;
}

/**
 * How the hosting panel starts a conversation from the new-conversation page (core useCodeStart), by panel key: it
 * answers with the id of the conversation it started, which goes in the pane. Not in the store: a function, and
 * nothing draws from it.
 */
export type CodeStartFn = (o: {
  agentPlugins?: string;
  agent: string;
  cwd: string;
  mode?: string;
  /** What the person said to start it, as its title until it is named; not given when nothing was said yet. */
  title?: string;
  continueFrom?: string;
  fork?: boolean;
  forkText?: boolean;
  forkBefore?: string;
}) => Promise<string>;
const codeStarts = new Map<string, CodeStartFn>();
export function setCodeStart(key: string, fn: CodeStartFn | null) {
  if (fn) codeStarts.set(key, fn);
  else codeStarts.delete(key);
}
/** The on-screen hosting panel's way to start a conversation, when it gave one. */
export function hostStart(s: Pick<State, "layout" | "workPanels" | "codeHosts"> = get()): CodeStartFn | undefined {
  if (!codeHost(s)) return undefined;
  return codeStarts.get(panelKeyOn(s));
}

/**
 * The hosting panel's list, as the conversations it shows in order (core useCodeOrder), by panel key: the keys that
 * mean "the Nth" or "the next" (⌘1–9, ⇧⌘] / ⇧⌘[, where ⌘W lands) follow it instead of Code's tabs and workspaces,
 * which that list doesn't show (actions/hosted.ts).
 */
const codeOrders = new Map<string, string[]>();
export function setCodeOrder(key: string, ids: string[] | null) {
  if (ids) codeOrders.set(key, ids);
  else codeOrders.delete(key);
}
/** The on-screen hosting panel's order, when it gave one. */
export function hostOrder(s: Pick<State, "layout" | "workPanels" | "codeHosts"> = get()): string[] | undefined {
  if (!codeHost(s)) return undefined;
  return codeOrders.get(panelKeyOn(s));
}

/** core useCodeDirs: panel `key`'s quick-pick folders; null takes them away. */
export function setCodeDirs(key: string, dirs: CodeDir[] | null) {
  const next = { ...get().codeDirs };
  if (dirs) next[key] = dirs;
  else delete next[key];
  set({ codeDirs: next });
}

/** core useCodeNoun: panel `key`'s word for a new one; null takes it away. */
export function setCodeNoun(key: string, noun: string | null) {
  const next = { ...get().codeNouns };
  if (noun) next[key] = noun;
  else delete next[key];
  set({ codeNouns: next });
}

/** The hosting panel on screen's word for a new one (core useCodeNoun), when it gave one. */
export function hostNoun(s: Pick<State, "layout" | "workPanels" | "codeHosts" | "codeNouns"> = get()): string | undefined {
  if (!codeHost(s)) return undefined;
  return s.codeNouns[panelKeyOn(s)] || undefined;
}

/** core useCodeOverview: panel `key`'s overview tiles; null gives the overview back to Code's "active". */
export function setCodeOverview(key: string, ids: string[] | null) {
  const cur = get().codeOverviews;
  if (ids ? cur[key]?.join(",") === ids.join(",") : !cur[key]) return;
  const next = { ...cur };
  if (ids) next[key] = ids;
  else delete next[key];
  set({ codeOverviews: next });
  saveCodeOverviews(next);
}

/** The panel on screen hosts Code (core CodeView). */
export const hostsCode = (s: Pick<State, "layout" | "workPanels" | "codeHosts"> = get()): boolean => !!codeHost(s);

/**
 * Code's panes are on screen: Code, or another panel that hosts Code. What asks "are the panes what the person sees"
 * (keys, which sessions count as shown, the overview) asks this.
 */
export const codeShown = (s: Pick<State, "layout" | "workPanels" | "codeHosts"> = get()) => hostsCode(s);

/** core CodeView mounting / unmounting in panel `key`. */
export function setCodeHost(key: string, host: CodeHost | null) {
  guessedHosts.delete(key);
  const cur = get().codeHosts;
  // CodeView uses object identity to release its own registration, even if a replacement has the same list.
  if (cur[key] === (host ?? undefined)) return;
  const next = { ...cur };
  if (host) next[key] = host;
  else delete next[key];
  set({ codeHosts: next });
  saveCodeHosts(next);
}

/**
 * Panel `key` is about to come on screen with panes of its own, before its page has ever loaded on this device: taken
 * as hosting Code until it says so itself (as a remembered host is, see loadCodeHosts). Unknown, its panes counted as
 * not on screen, and opening a tab in them switched to Code (actions showCode).
 */
export function guessCodeHost(key: string) {
  if (get().codeHosts[key]) return;
  guessedHosts.add(key);
  set({ codeHosts: { ...get().codeHosts, [key]: { list: "replace" } } });
}

/** Panel `key` has drawn (or failed) without mounting CodeView: a remembered "it hosts Code" was wrong, give its page back. */
export function dropGuessedHost(key: string) {
  if (!guessedHosts.has(key)) return;
  setCodeHost(key, null);
  setCodeOverview(key, null);
}

export function toggleSidebar() {
  // 手机上侧栏是抽屉，开合不动桌面那份记忆（gerdr.sidebar）
  if (isPhone()) {
    set({ drawer: !get().drawer });
    return;
  }
  const v = !get().sidebar;
  set({ sidebar: v });
  try {
    localStorage.setItem("gerdr.sidebar", v ? "1" : "0");
  } catch {}
}

/** 屏幕上看得见的会话（当前 tab 里的 pane；放大时只有那一个；手机上见 phoneRoot：左右分屏只看得见焦点那边）。 */
export function visibleSessions(l: Layout, phone = false): string[] {
  // The overview covers the tabs. Only the focused tile counts as looked at, the
  // others are just in view: one that finishes there still gets the unread dot (asked for). They're all watched, see below.
  if (overviewShown()) {
    const f = overviewFocus({ ...get(), layout: l });
    return f ? [f] : [];
  }
  const tab = activeTab(l);
  const ls = phone ? leaves(phoneRoot(tab)) : leaves(tab.root).filter((p) => !tab.zoom || p.id === tab.zoom);
  // 子 agent 面板看的也是它所属会话的日志。
  return [...new Set(ls.map((p) => p.sessionId ?? p.sub?.sessionId).filter((x): x is string => !!x))];
}

/** The overview is on screen (it covers everything but the Work view). */
export const overviewShown = () => get().overview.on && codeShown();

/** 要订阅日志的会话：看得见的 + 留在页面里没卸载的 tab 里的（它们切回来时不用整份重推、组件不用重建）。 */
/**
 * What a Work page asked showSession to show: the conversation, and optionally a line about it (e.g. "t11 · needs
 * you") and buttons; a click goes back to that project's page as gerdr:sessionAction. Gerdr gives them no meaning.
 */
export type WorkPeek = {
  id: string;
  project: string;
  label?: string;
  /** jump: instead of telling the page, scroll the chat to the card with that ref (ToolCard) and flash it. */
  actions?: { id: string; label: string; kind?: "primary" | "danger"; confirm?: string; jump?: string }[];
  /**
   * Things waiting on the user, one line each below the bar (a yellow edge, the text fading at the end, a jump icon):
   * `jump` scrolls the chat to that card, `action` tells the page instead.
   */
  items?: { text: string; jump?: string; action?: string }[];
};

/**
 * The Work view's conversations: its panel's own chat and the one a page opened beside it (workPeek). Not in the
 * layout, so visibleSessions doesn't know them.
 */
export function workViewSessions(l: Layout): string[] {
  const c = get().config;
  const key = panelKeyOn({ ...get(), layout: l });
  const work = c.workSessions?.[key] ?? (key === "default" ? c.workSession : undefined);
  const peek = get().workPeek;
  return [work, peek?.id].filter((x): x is string => !!x);
}

export function watchedSessions(l: Layout, kept: string[]): string[] {
  const out = new Set(visibleSessions(l));
  // The Work view's chat isn't in the layout; it's watched while the Work view is mounted (always: Code is drawn by it too).
  for (const id of workViewSessions(l)) out.add(id);
  for (const id of Object.keys(get().mountWatch)) out.add(id);
  // The tabs under the overview stay watched (kept), so closing it doesn't reload them
  // On a phone only the shown tile and the two pages either side of it are mounted (OverviewPhone.tsx): don't stream
  // the rest
  if (overviewShown()) for (const id of isPhone() ? phonePages({ ...get(), layout: l }) : overviewIds({ ...get(), layout: l })) out.add(id);
  const want = new Set(kept);
  for (const ws of l.workspaces)
    for (const t of ws.tabs)
      if (want.has(t.id)) for (const p of leaves(t.root)) if (p.sessionId ?? p.sub?.sessionId) out.add((p.sessionId ?? p.sub?.sessionId)!);
  return [...out];
}

export function focusedSession(l: Layout): string | undefined {
  const tab = activeTab(l);
  return leaves(tab.root).find((p) => p.id === tab.focus)?.sessionId;
}
