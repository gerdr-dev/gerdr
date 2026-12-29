// 服务端对象的形状（和 internal/hub 一一对应）。

/** options：这种 agent 上次报的模式 / 配置项（后端 optCache），编辑「新会话默认」时画下拉框用；没开过会话的没有。 */
export type AgentInfo = {
  id: string;
  name: string;
  available: boolean;
  error?: string;
  /** Not on that computer: the command that installs it there (sysenv.NotFoundError). */
  install?: string;
  base?: string;
  /** the built-in glyph the role picked (components/AgentGlyph.tsx); none = vendor logo / automatic */
  icon?: string;
  /** a PALETTE key for the icon; none = its own colours */
  color?: string;
  options?: { modes?: { availableModes: SessionMode[]; currentModeId: string }; config?: ConfigOption[] };
  /** The role's extra instructions. */
  prompt?: string;
  /** The add-on that brings this agent (addon.json agents): not in config.json until it is edited or taken off the list. */
  addon?: string;
  /** With addon: the model providers it runs on. */
  providers?: string[];
};

// The chat's types (event log, content blocks, requests…) live in the chat package; re-exported here for the rest of gerdr.
export * from "@gerdr/chat/types";
import type { AgentTask, AvailableCommand, ChatSession, ConfigOption, SessionMode, SessionStatus } from "@gerdr/chat/types";

/** A session's wait for a state (`gerdr wait`; GET /api/waits), with how it stands. */
export type WaitView = {
  id: string;
  source: string;
  key: string;
  until: string;
  session: string;
  note?: string;
  created: number;
  /** How asking the source goes: serving / waiting / retrying / refused / stopped */
  reporter?: { addon?: string; state: string; reason?: string; checked?: number };
  now?: Record<string, unknown>;
  at?: number;
  holds?: boolean;
  /** The condition can't be evaluated on the state */
  error?: string;
  /** It can't wake as it is (no source, refused, broken condition) */
  warning?: string;
};

export type SessionSummary = ChatSession & {
  id: string;
  agent: string;
  /** Labels (gerdr session --tag, ctx.sessions.start tags). `panel`: the panel (Work key) that started it, its owner. */
  tags?: Record<string, string>;
  /** Loaded plugin IDs only when different from the selection. Empty means none loaded. */
  activePlugins?: string;
  /** Another computer this one drives (docs/dev/MULTIHOST.md): the session runs there, its id is "<host>:<id>". Unset = here. */
  host?: { id: string; name: string };
  /** agent 实际是哪一种（变体的底子：claude / codex） */
  base?: string;
  /** The git branch checked out where the agent works (workdir, else cwd) */
  branch?: string;
  /** The artifacts folder a panel gave the task this session works on (ctx.sessions.start artifactsDir); none for Code's own. */
  artifactsDir?: string;
  /** The session that started it (`gerdr session new`): Code lists a child with no pane under its parent's row while it works */
  parent?: string;
  /** The session told each time this one stops (`--report-to`) */
  reportTo?: string;
  agentSessionId: string;
  /** Where the session was started: what it is grouped by, and where a new session "like this one" starts */
  cwd: string;
  /** Where the agent works now, when it moved itself away from cwd (Claude's EnterWorktree) */
  workdir?: string;
  title?: string;
  customTitle?: boolean;
  createdAt: number;
  updatedAt: number;
  mode?: string;
  config?: Record<string, string>;
  status: SessionStatus;
  error?: string;
  /** error is the agent's sign-in failing: the shell command that signs it in again (hub Summary.Login) */
  login?: string;
  /** Inline only from a host on an older Gerdr: the server now sends optsKey + modeId + optValues (useSessionOptions) */
  modes?: { availableModes: SessionMode[]; currentModeId: string };
  configOptions?: ConfigOption[];
  /** The mode / option lists, fetched by this key from /api/options/<key> (lib/optionSets.ts) */
  optsKey?: string;
  /** The current mode */
  modeId?: string;
  /** Each option's current value, by option id */
  optValues?: Record<string, string | boolean>;
  commands?: AvailableCommand[];
  /** The server sends the list as this key (fetched on demand from /api/commands/<key>, see useCommandSet), not inline */
  commandsKey?: string;
  /** commands 是借的缓存（这个会话的 agent 进程还没起，用这个 agent 上次报的；可能是旧版写的） */
  commandsCached?: boolean;
  pending: number;
  /** The last turn ended with nothing to read (only a /clear) or a person stopped it: not announced as done (hub Summary.Quiet) */
  quiet?: boolean;
  /** Do not disturb for this one conversation (hub Record.Muted): no notifications about it, it still turns unread */
  muted?: boolean;
  lastSeq: number;
  tasks?: AgentTask[];
  turn?: { startedAt: number; outputTokens: number }; // 在跑的这一轮
  context?: { tokens: number; window: number; cached?: number; tps?: number; ttftMs?: number; tpsTurn?: boolean; ttftTurn?: boolean }; // context usage (hub.ContextInfo)
};

export type Hello = {
  version: string;
  /** When the running backend was installed (unix ms); missing from older backends. */
  installedAt?: number;
  agents: AgentInfo[];
  sessions: SessionSummary[];
  /** True when hello returned only recent/active/open sessions (?recent=N); older sessions load in the background. */
  sessionsPartial?: boolean;
  layout: any;
  /** The panels with panes of their own: key → their layout (server/panellayout.go); missing from older backends. */
  panelLayouts?: Record<string, unknown>;
  config: any;
  /** Sessions finished unseen, shared by every device (server/unread.go); missing from older backends. */
  unread?: Record<string, boolean>;
  home: string;
  addonsDir: string;
  remoteConns?: RemoteConn[];
  /** Other computers this one drives (server/hosts.go); missing from older backends. */
  hosts?: HostInfo[];
  /** The model providers add-ons bring (lib/llmProviders.ts); missing from older backends. */
  addonModels?: import("./llmProviders").BroughtProvider[];
  /** Through the relay: local ports show up at `<port>.<this>` (lib/portlink.ts). Missing on this computer. */
  portDomain?: string;
};

/** A paired computer (internal/peer Info). online: the last request to it went through. */
/** direct: paired through its peer port, url is then its address (host:port) */
/** An S3-compatible storage (Settings → Storage); its secret key never leaves the server. */
export type ObjectStorage = {
  id: string;
  name: string;
  endpoint: string;
  region?: string;
  bucket: string;
  prefix?: string;
  virtualHost?: boolean;
  accessKey: string;
};

/** How one sync stands (internal/syncer Status). */
export type SyncStatus = {
  id: string;
  /** The panel it is for ("<project>/<panel>"); none: set up by hand. */
  panel?: string;
  storage: string;
  name: string;
  state: "ok" | "syncing" | "offline" | "error" | "paused";
  error?: string;
  files: number;
  bytes: number;
  up: number;
  upBytes: number;
  down: number;
  downBytes: number;
  missing: string[];
  held?: Record<string, number>;
  conflicts: { path: string; copy: string; by: string }[];
  failed?: Record<string, string>;
};
export type SyncInfo = { computer: string; storages: ObjectStorage[]; syncs: SyncStatus[] };

export type HostInfo = {
  id: string;
  name: string;
  url: string;
  direct?: boolean;
  relay?: boolean;
  /** reached through Gerdr Connect right now (docs/dev/CONNECT.md) */
  connect?: boolean;
  addedAt: number;
  online: boolean;
  error?: string;
};

/** A device of this computer's Gerdr Connect account (internal/remote/connect.go) */
export type ConnectDevice = { id: string; name: string; kind: string; online: boolean; self?: boolean; created: number; lastSeen?: number };

/** The person's own relay for Gerdr Connect (internal/remote/connectrelay.go); the token / password never comes back */
export type ConnectRelay = { kind: "cloudflare" | "turn"; keyId?: string; url?: string; username?: string; error?: string };
/** receives: test data sent to the relay address came back */
export type ConnectRelayTest = { relay: string; ms: number; receives: boolean };

export type ConnectStatus = {
  server: string;
  signedIn: boolean;
  email?: string;
  device?: string;
  connected: boolean;
  error?: string;
  devices: ConnectDevice[];
  /** device id → "direct" / "relay:server|cloudflare|turn" (or "relay", not known which), for devices with a live session */
  paths?: Record<string, string>;
  loggingIn?: boolean;
  loginURL?: string;
  loginErr?: string;
  code?: string;
  codeExpires?: string;
  relay?: ConnectRelay;
  /** those entered, in use or not */
  savedRelays?: Partial<Record<ConnectRelay["kind"], ConnectRelay>>;
};
/** The peer port through a dialhome relay (GET /api/remote/status peerRelay) */
export type PeerRelayStatus = { url?: string; host?: string; addr?: string; state?: string; err?: string };
/** A computer on the local network waiting to be paired (GET /api/hosts/nearby); paired: the id it already has here */
export type NearbyHost = { name: string; fp: string; addr: string; remote?: string; paired?: string };

/** 正在连着的远程界面（一条远程 /ws 一条；internal/server/remoteconns.go）。since 是 unix 毫秒。 */
export type RemoteConn = { id: number; device: string; label: string; ip: string; client: string; since: number };

/** An installed add-on (internal/addons Addon): its manifest, where it came from, and its UI half built. */
export type AddonBuild = {
  id: string;
  dir: string;
  path?: string;
  name: string;
  version?: string;
  description?: string;
  icon?: string;
  hasService?: boolean;
  /** addon.json "settings", and the values set (only those changed from the default). */
  settings?: AddonSetting[];
  settingValues?: Record<string, unknown>;
  /** The per-project settings' values (scope "project"): project → key → value, only what each project set. */
  projectValues?: Record<string, Record<string, unknown>>;
  /** addon.json "i18n": its texts in other languages, by locale. Already applied by api.ts (lib/i18n.ts localizeAddon). */
  i18n?: Record<string, AddonText>;
  disabled?: boolean;
  /** Installed from a store; modified: its files changed since (an update asks before overwriting). */
  source?: { store: string; version?: string; hash: string; at: number };
  modified?: boolean;
  /** Why its store's newer copy didn't go in by itself (AddonStore.autoUpdate). */
  updateError?: string;
  code?: string;
  /** True when the server omitted inline code (?code=0); load from /api/addons/<id>/code.js?v=<hash>. */
  hasCode?: boolean;
  error?: string;
  hash: string;
  mtime: number;
  service?: AddonService;
};
/** One entry of addon.json "settings" (internal/addons SettingSpec). */
export type AddonSetting = {
  key: string;
  title?: string;
  description?: string;
  type: "number" | "string" | "text" | "boolean" | "select" | "color" | "secret" | "link" | "action" | "icon";
  default?: unknown;
  /**
   * "link": the page its button opens (the service's status "links"[key] wins). "action": a button running the add-on's
   * g.settings.onAction(key) handler (preview, test). label: the button's text.
   */
  url?: string;
  label?: string;
  min?: number;
  max?: number;
  unit?: string;
  /** "project": one value per Gerdr project (settingValue). */
  scope?: "project";
  /** select: its choices. With optionsFrom the backend works them out from what is installed (internal/addons resolve). */
  options?: { value: unknown; label?: string }[];
  optionsFrom?: { events?: string; reply?: boolean };
  /** select: never empty; the backend already falls back to the first option when nothing (valid) is picked. */
  required?: boolean;
};
/** One add-on a store offers (internal/addons StoreAddon). */
export type StoreAddon = {
  panels?: { id: string; title: string; default?: boolean }[];
  id: string;
  path: string;
  name: string;
  version?: string;
  description?: string;
  icon?: string;
  readme?: string;
  screenshots?: string[];
  hasService?: boolean;
  hash: string;
  /** addon.json "i18n", and README.<locale>.md files by locale. Already applied by api.ts. */
  i18n?: Record<string, AddonText>;
  readmes?: Record<string, string>;
};
/** addon.json's texts in one language (internal/addons ManifestText): what's left out keeps the base text. */
export type AddonText = {
  name?: string;
  description?: string;
  settings?: Record<string, { title?: string; description?: string; unit?: string; label?: string; options?: Record<string, string> }>;
  /** By emitted kind: its title / description where panels list event sources (server-side, ctx.events.catalog). */
  emits?: Record<string, { title?: string; description?: string }>;
};
/** A store (internal/addons StoreView): a repository, a list on a website (its address ends in .json), or a local folder while writing one. */
export type AddonStore = {
  source: string;
  local?: boolean;
  default?: boolean;
  /** What was installed from it is updated without a click. */
  autoUpdate?: boolean;
  fetchedAt?: number;
  error?: string;
  addons: StoreAddon[];
  /** The store's store.json groups, in order (addons already follow it); name already localized by api.ts. */
  categories?: StoreCategory[];
};
/** One group of a store's store.json (internal/addons StoreCategory). */
export type StoreCategory = { id: string; name: string; i18n?: Record<string, { name?: string }>; addons: string[] };
/** An add-on's backend process (addon.json "service"; internal/addons/service.go). */
export type AddonService = {
  /** idle: an "onDemand" service, not running until the add-on sends it something. */
  state: "starting" | "running" | "exited" | "idle" | "stopped";
  pid?: number;
  text?: string;
  /** "link" settings' addresses by key ({"type":"status","links"}): pages on a port only the service knows. */
  links?: Record<string, string>;
  error?: string;
  restarts?: number;
  since: number;
};

// ---- skill / MCP（internal/ext）----
export type ExtSource = "agent" | "both" | "gerdr";
export interface MCPServer {
  name: string;
  type?: "stdio" | "http" | "sse" | "";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled: boolean;
}
export interface ExtSettings {
  mcpSource: ExtSource;
  skillSource: ExtSource;
  mcp: MCPServer[];
  disabledSkills: string[];
}
export interface ExtSkill {
  name: string;
  description: string;
  dir: string;
  enabled: boolean;
  origin: string;
}
export interface ExtView {
  settings: ExtSettings;
  skills: ExtSkill[];
  builtin: ExtSkill[];
  agent: {
    claudeSkills: ExtSkill[];
    claudePlugins: { id: string; path: string }[];
    claudeMCP: MCPServer[];
    codexSkills: ExtSkill[];
    codexMCP: MCPServer[];
  };
}

/** 服务端的一个终端（/api/terms） */
export type TermInfo = {
  id: string;
  cwd: string;
  shell: string;
  pid: number;
  exited: boolean;
  /** a program holds the foreground (not just a shell at its prompt): only these hold an update back. Missing from older backends. */
  running?: boolean;
  code: number;
  created: number;
};

/** 设置 →「记忆」：一家 agent 的一个记忆目录（后端 internal/memstore）。 */
export type MemoryEntry = { file: string; path: string; name?: string; description?: string; type?: string; size: number; modTime: number };
export type MemoryStore = {
  id: string;
  // The layer (Gerdr's docs/dev/MEMORY.md): global (<GERDR_DIR>/memory), project (<GERDR_DIR>/projects/<id>/memory)
  // or repo (a repository's notes, one file of "- " lines: file, each line an entry)
  agent: "global" | "project" | "repo";
  scope: "global" | "project" | "repo";
  project?: string;
  file?: string;
  label: string;
  dir: string;
  index: boolean;
  entries: MemoryEntry[];
  modTime: number;
};
