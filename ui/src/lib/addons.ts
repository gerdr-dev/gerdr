// Add-on runtime: the backend bundles each add-on in ~/.gerdr/addons with esbuild into ESM, imported here through a
// Blob URL and handed a Gerdr API object (internal/addons/builtin/gerdr.d.ts — keep the two in step).
//
// An add-on's mistakes must not take the UI down: every hook call is wrapped in try/catch, and errors are kept under
// the add-on's name (Settings → Add-ons shows them).
import * as icons from "lucide-react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "./api";
import { playAudio, stopAudio, unlockAudio, type Clips } from "./audio";
import { beginCall, haptic } from "./android";
import { cn } from "./utils";
import { AddonIcon } from "@/components/IconPicker";
import { locale, t } from "./i18n";
import { activeTab, activeWs, currentSpace, leaves, type Layout, type PaneLeaf, type Tab, type Workspace } from "./layout";
import { codeLayout, get, set, useStore, visibleSessions } from "./store";
import { insertComposerText } from "./composerText";
import { addonFetch, addonSocket } from "./appnet";
import type { AddonBuild, AddonService, SessionSummary } from "./types";
import type { PluginConfig } from "streamdown";

type TabLabelFn = (tab: any, ctx: any) => string | void;
type PaneTitleFn = (pane: any, ctx: any) => string | void;
type WsLabelFn = (ws: any, ctx: any) => string | void;
type SessionTitleFn = (session: any, ctx: any) => string | void | Promise<string | void>;

/** The project on screen: whose value a per-project add-on setting (scope "project") reads and saves here. */
export const hereProject = () => currentSpace(codeLayout(get()));

/**
 * One setting's value as a project sees it: its own value of a per-project setting, else the one shared value (set
 * before the setting was per project, or a setting for all), else the default.
 */
export function settingValue(a: AddonBuild | undefined, key: string, project: string): unknown {
  const spec = a?.settings?.find((s) => s.key === key);
  const own = spec?.scope === "project" ? a?.projectValues?.[project]?.[key] : undefined;
  if (own !== undefined) return own;
  const v = a?.settingValues?.[key];
  return v !== undefined ? v : spec?.default;
}

// release: a held command (lib/commands.ts): run on the key's press, release on its keyup
export type AddonCommand = {
  id: string;
  title: string;
  key?: string;
  run: (ctx: any) => void | Promise<void>;
  release?: (ctx: any) => void | Promise<void>;
  addon: string;
};

type Reg<T> = { addon: string; fn: T };

// ---- what add-ons draw: slots, composer buttons, context-menu items ----

/**
 * Where an add-on can put a component: "panel" (a block of the add-on's panel: one rail button per add-on, lib/rail.ts),
 * a pane's title bar (props: pane, tab), and "overlay" — mounted once at the app's root and always there, for the
 * dialogs / drawers an add-on opens from a command.
 * "loader" replaces the working indicator (the 3×3 dots before "Pondering…", ChatHost.renderLoader; props: paused,
 * className, fallback). "sprite" is a small picture (props: state, className, width, height) that gerdr draws nowhere
 * by itself: the user picks sprites for the places that take one — the working indicator (Settings → General → Loading
 * 动画) and an agent's icon. So an add-on that only brings pictures changes nothing until the user uses them, and one
 * picture set serves every such place; which loader / sprite draws is config.loader (components/AddonSlot.tsx).
 * "settings" is the add-on's own layout of its addon.json settings (Settings → Add-ons → 设置, components/AddonSettings.tsx;
 * props: Field, values, set), drawn instead of the generated form; one per add-on, the first registered wins.
 */
export type SlotName = "panel" | "railButton" | "sprite" | "paneTitle" | "overlay" | "loader" | "settings" | "composerInput";
/**
 * key: stable across reloads — "addon:id" with the id the add-on gave, else "addon:n" (its n-th entry in that slot, the
 * same on every load since setup runs the same way): config.loader and agents' icons refer to entries by it.
 * title: how the entry is listed (a sprite in a picker, a panel's rail button). icon / open: a panel's rail button —
 * a lucide icon name or a component drawn in a box, and whether it opens on hover or click (lib/rail.ts).
 */
export type SlotReg = {
  addon: string;
  key: string;
  Component: React.ComponentType<any>;
  order: number;
  title?: string;
  icon?: string | React.ComponentType<{ width: number; height: number }>;
  open?: "hover" | "click";
  /** A panel's icon component wants a button two cells tall on the rail (a 32×72 box instead of 32×20). */
  tallIcon?: boolean;
  /** A panel's icon component wants a box this tall on the rail (px; wins over tallIcon), so the button fits what it
   * draws: one quota ring a cell, three a taller button. */
  iconHeight?: number;
  /** A click on a panel's rail button runs this instead of toggling the panel (which still opens on hover); it
   * returning false leaves the panel as it is, anything else closes it. */
  click?: () => boolean | void;
};
export const slots: Record<SlotName, SlotReg[]> = {
  panel: [],
  railButton: [],
  sprite: [],
  paneTitle: [],
  overlay: [],
  loader: [],
  settings: [],
  composerInput: [],
};
export type ComposerAction = {
  addon: string;
  id: string;
  title: string;
  icon?: React.ReactNode;
  // render: the button's content drawn with its composer's ctx, for buttons that act on more than a click (hold to
  // talk: a long press on a phone is followed by no click, so run never says which composer)
  render?: (ctx: ComposerCtx) => React.ReactNode;
  // place "start": pinned at the bar's start, outside the row that scrolls and folds (ChatHost.composerStart)
  place?: "start";
  run: (ctx: ComposerCtx) => void | Promise<void>;
};
export type ComposerCtx = {
  sessionId: string;
  text: string;
  selection: { start: number; end: number };
  insert(text: string): void;
  setText(text: string, caret?: number, pending?: { start: number; end: number; look?: "pending" | "cancel" }): void;
  send(): Promise<void>;
};
export const composerActions: ComposerAction[] = [];
/** g.slashCommand: a /name in the composer's slash menu, run by gerdr itself (never sent to the agent). */
export type SlashCommand = { addon: string; name: string; description: string; run: (ctx: ComposerCtx) => void | Promise<void> };
export const slashCommands: SlashCommand[] = [];
export type MenuItem = { addon: string; id: string; title: string; when?: (ctx: MenuCtx) => boolean; run: (ctx: MenuCtx) => void | Promise<void> };
export type MenuCtx = { selection: string; sessionId?: string };
export const menuItems: MenuItem[] = [];
/** What a message action's run() gets besides the message: stop when signal aborts (a second tap). */
export type MessageCtx = {
  signal: AbortSignal;
  locale: "zh" | "en";
  highlight(text: string | null): void;
  onPick(stretches: string[] | null, pick: (index: number) => void): void;
};
/**
 * A button on each message (g.messageAction, lib/messageActions.ts). icon: a lucide name ("Volume2") or an element.
 * when: which messages get it (default: all that have text).
 */
export type MessageAction = {
  addon: string;
  id: string;
  title: string;
  icon?: string | React.ReactNode;
  order: number;
  when?: (msg: any) => boolean;
  run: (msg: any, ctx: MessageCtx) => unknown;
};
export const messageActions: MessageAction[] = [];
/** g.settings.onAction: what an "action" setting's button runs (Settings → Add-ons), by add-on and key. */
export type SettingAction = { addon: string; key: string; run: (ctx: { signal: AbortSignal }) => unknown };
export const settingActions: SettingAction[] = [];
// g.settings.onChange: told when what g.settings.get returns may differ — the stored values changed (a reload of the
// add-on list that keeps the code: values aren't in the hash), or the project on screen did and the add-on has
// per-project settings
const settingWatchers: Reg<() => void>[] = [];
const valuesKey = (b: AddonBuild | undefined) => JSON.stringify([b?.settingValues ?? {}, b?.projectValues ?? {}]);
const fireSettings = (ids: Set<string>) => {
  for (const r of [...settingWatchers]) {
    if (!ids.has(r.addon)) continue;
    try {
      r.fn();
    } catch (e) {
      console.error(`[gerdr addon ${r.addon}]`, e);
    }
  }
};
let watchingProject: (() => void) | null = null;
function watchProject() {
  if (watchingProject) return;
  let last = hereProject();
  watchingProject = useStore.subscribe(() => {
    const now = hereProject();
    if (now === last) return;
    last = now;
    const ids = new Set<string>();
    for (const r of settingWatchers) if (latestBuild.get(r.addon)?.settings?.some((x) => x.scope === "project")) ids.add(r.addon);
    if (ids.size) fireSettings(ids);
  });
}
type TurnStatFn = (info: any) => { className?: string; title?: string; after?: React.ReactNode } | void;
const turnStats: Reg<TurnStatFn>[] = [];

/**
 * ChatHost.useTurnStat: what add-ons make of a turn's metadata line (g.turnStat). Re-renders every 30s while any
 * add-on decorates, so an answer that depends on the time (a prompt cache running out) follows it.
 */
export function useAddonTurnStat(info: { sessionId: string; ts?: number; ms: number; tokens: number; latest: boolean }) {
  useStore((s) => s.addonVersion);
  const agent = useStore((s) => s.sessions[info.sessionId]?.agent ?? "");
  const base = useStore((s) => s.sessions[info.sessionId]?.base) || agent;
  const [now, setNow] = React.useState(Date.now);
  const on = turnStats.length > 0;
  React.useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [on]);
  if (!on) return undefined;
  const classes: string[] = [];
  const after: React.ReactNode[] = [];
  let title: string | undefined;
  for (const r of turnStats) {
    try {
      const d = r.fn({ ...info, agent, base, now });
      if (!d) continue;
      if (d.className) classes.push(d.className);
      if (d.title) title = d.title;
      if (d.after != null) after.push(React.createElement(React.Fragment, { key: r.addon }, d.after));
    } catch (e) {
      fail(r.addon, e);
    }
  }
  return { timeClassName: classes.join(" ") || undefined, title, after: after.length ? after : undefined };
}

// ---- g.codeBlock / g.markdownPlugins: how Markdown is drawn, in replies and in .md files the viewer opens ----

/** g.codeBlock: fenced code blocks of these languages drawn by an add-on's component (components/AddonSlot.tsx AddonCodeBlock). */
export type CodeBlockReg = { addon: string; langs: string[]; Component: React.ComponentType<{ code: string; lang: string }> };
export const codeBlockRegs: CodeBlockReg[] = [];
type MarkdownPluginsFn = (markdown: string) => PluginConfig | void;
const markdownPluginFns: Reg<MarkdownPluginsFn>[] = [];

// Code blocks get their own version rather than addonVersion: ChatHost.codeBlocks is rebuilt on it, and a new host
// redraws everything in every chat, which other add-on changes (a tab label) shouldn't cost.
let codeBlockVersion = 0;
const codeBlockSubs = new Set<() => void>();
function codeBlocksChanged() {
  codeBlockVersion++;
  codeBlockSubs.forEach((f) => f());
}
export const useCodeBlockVersion = () =>
  React.useSyncExternalStore(
    (f) => (codeBlockSubs.add(f), () => void codeBlockSubs.delete(f)),
    () => codeBlockVersion,
  );

/** The add-on drawing ```lang, the later one in load order when several do. */
export function addonCodeBlock(lang: string): CodeBlockReg | undefined {
  for (let i = codeBlockRegs.length - 1; i >= 0; i--) if (codeBlockRegs[i].langs.includes(lang)) return codeBlockRegs[i];
}

/**
 * Add-ons' streamdown plugins for this Markdown (g.markdownPlugins), merged over each other in load order; undefined
 * when none has any. A hook: the Markdown asks again when add-ons change. Values keep their identity (the Markdown
 * remounts when they change: lib/markdownPlugins.ts pluginsKey), so an add-on returning the same objects costs nothing.
 */
export function useAddonMarkdownPlugins(md: string): PluginConfig | undefined {
  useStore((s) => s.addonVersion);
  let out: PluginConfig | undefined;
  for (const r of markdownPluginFns) {
    try {
      const p = r.fn(md);
      if (p) out = { ...out, ...p };
    } catch (e) {
      fail(r.addon, e);
    }
  }
  return out;
}

// ---- g.theme: color tokens of index.css overridden by add-ons ----

type ThemeVars = Record<string, string | undefined | null | false>;
type ThemeSpec = { light?: ThemeVars; dark?: ThemeVars };
type ThemeFn = ThemeSpec | (() => ThemeSpec | void);
const themes: Reg<ThemeFn>[] = [];
// Token names only (index.css's custom properties without "--"): an add-on can't slip a "}" into the sheet.
const TOKEN = /^[a-z][a-z0-9-]*$/;

/**
 * Rewrites the add-on theme <style> from every g.theme registration (folder order, later wins). Called on register /
 * dispose and after every add-on reload, which is also how a changed setting arrives: a function spec is evaluated
 * again then. Selectors beat index.css's :root / .dark on specificity, and each one only matches its own mode, so a
 * light-only override never leaks into dark.
 */
function applyThemes() {
  const sides: Record<"light" | "dark", Map<string, string>> = { light: new Map(), dark: new Map() };
  for (const r of [...themes].sort((a, b) => a.addon.localeCompare(b.addon))) {
    try {
      const spec = typeof r.fn === "function" ? r.fn() : r.fn;
      if (!spec) continue;
      for (const side of ["light", "dark"] as const) {
        for (const [k, v] of Object.entries(spec[side] ?? {})) {
          if (!TOKEN.test(k)) throw new Error(`g.theme: not a token name: ${k}`);
          if (typeof v === "string" && v.trim() && !/[;{}]/.test(v)) sides[side].set(k, v.trim());
        }
      }
    } catch (e) {
      fail(r.addon, e);
    }
  }
  let el = document.getElementById("gerdr-addon-theme");
  if (!sides.light.size && !sides.dark.size) return el?.remove();
  if (!el) {
    el = document.createElement("style");
    el.id = "gerdr-addon-theme";
    document.head.appendChild(el);
  }
  const block = (sel: string, m: Map<string, string>) => (m.size ? `${sel} {\n${[...m].map(([k, v]) => `  --${k}: ${v};`).join("\n")}\n}\n` : "");
  el.textContent = block("html:root:not(.dark)", sides.light) + block("html:root.dark", sides.dark);
}

// JSX in add-ons compiles to these two (internal/addons build: JSXFactory / JSXFragment). Not gerdr.h: the desktop
// shell owns window.gerdr.
(globalThis as any).__gerdrH = React.createElement;
(globalThis as any).__gerdrFragment = React.Fragment;

const tabLabels: Reg<TabLabelFn>[] = [];
const paneTitles: Reg<PaneTitleFn>[] = [];
const wsLabels: Reg<WsLabelFn>[] = [];
const sessionTitles: Reg<SessionTitleFn>[] = [];
export const addonCommands: AddonCommand[] = [];

/** g.ui.Shortcut: the Settings → Shortcuts row of one of the add-on's commands (components/KeySettings.tsx). */
function LazyShortcut(p: { addon: string; command: string; title?: string; description?: string }) {
  const [C, setC] = React.useState<React.ComponentType<any> | null>(null);
  React.useEffect(() => {
    import("@/components/KeySettings").then((m) => setC(() => m.AddonShortcut));
  }, []);
  return C ? React.createElement(C, p) : null;
}
const listeners: { addon: string; event: string; fn: (e: any) => void }[] = [];
// g.service.on: messages / status changes from an add-on's own backend process
const serviceListeners: { addon: string; event: "message" | "status"; fn: (e: any) => void }[] = [];
const serviceStates = new Map<string, AddonService>();

/** An installed add-on as the backend lists it, plus whether its UI half loaded in this window. */
export type AddonStatus = AddonBuild & { loaded: boolean };
export let addonStatus: AddonStatus[] = [];

const disposers = new Map<string, () => void>();

(globalThis as any).defineAddon = (p: unknown) => p;
(globalThis as any).definePlugin = (p: unknown) => p; // the old name, still in add-ons migrated from plugins

function bump() {
  set((s) => ({ addonVersion: s.addonVersion + 1 }));
}

function remove<T extends { addon: string }>(arr: T[], addon: string) {
  for (let i = arr.length - 1; i >= 0; i--) if (arr[i].addon === addon) arr.splice(i, 1);
}

export function fail(id: string, err: unknown) {
  const msg = err instanceof Error ? `${err.message}` : String(err);
  console.error(`[gerdr addon ${id}]`, err);
  const st = addonStatus.find((p) => p.id === id);
  if (st) st.error = msg;
}

// ---- read-only snapshots handed to add-ons ----

function sessionInfo(s?: SessionSummary) {
  if (!s) return undefined;
  return { id: s.id, agent: s.agent, title: s.title ?? "", cwd: s.cwd, status: s.status };
}

function paneInfo(p: PaneLeaf) {
  const s = p.sessionId ? get().sessions[p.sessionId] : undefined;
  return { id: p.id, sessionId: p.sessionId, session: sessionInfo(s), terminal: p.term ? { ...p.term } : undefined };
}

function tabInfo(t: Tab, name: string) {
  return { id: t.id, name, panes: leaves(t.root).map(paneInfo) };
}

let tabNameFn: (t: Tab) => string = (t) => t.name ?? "";
export function setTabNameFn(fn: (t: Tab) => string) {
  tabNameFn = fn;
}

function wsInfo(w: Workspace) {
  return { id: w.id, name: w.name, tabs: w.tabs.map((t) => tabInfo(t, tabNameFn(t))) };
}

/** The read-only views add-ons get of a pane / tab (the paneTitle slot's props). */
export const paneSnapshot = (p: PaneLeaf) => paneInfo(p);
export const tabSnapshot = (t: Tab) => tabInfo(t, tabNameFn(t));

export function stateSnapshot(l: Layout = get().layout) {
  const ws = activeWs(l);
  const tab = activeTab(l);
  const pane = leaves(tab.root).find((p) => p.id === tab.focus);
  return {
    workspaces: l.workspaces.map(wsInfo),
    activeWorkspace: wsInfo(ws),
    activeTab: tabInfo(tab, tabNameFn(tab)),
    activePane: pane ? paneInfo(pane) : undefined,
    sessions: Object.values(get().sessions).map((s) => sessionInfo(s)!),
  };
}

// ---- 钩子的应用（界面渲染时调）----

export function applyTabLabel(tab: Tab, index: number, ws: Workspace, base: string): string {
  let label = base;
  if (!tabLabels.length) return label;
  const info = tabInfo(tab, base);
  const wsi = wsInfo(ws);
  for (const r of tabLabels) {
    try {
      const v = r.fn(info, { index, workspace: wsi, label });
      if (typeof v === "string") label = v;
    } catch (e) {
      fail(r.addon, e);
    }
  }
  return label;
}

export function applyPaneTitle(pane: PaneLeaf, tab: Tab, base: string): string {
  let label = base;
  if (!paneTitles.length) return label;
  const info = paneInfo(pane);
  const ti = tabInfo(tab, tabNameFn(tab));
  for (const r of paneTitles) {
    try {
      const v = r.fn(info, { label, tab: ti });
      if (typeof v === "string") label = v;
    } catch (e) {
      fail(r.addon, e);
    }
  }
  return label;
}

export function applyWorkspaceLabel(ws: Workspace, index: number, base: string): string {
  let label = base;
  if (!wsLabels.length) return label;
  const info = wsInfo(ws);
  for (const r of wsLabels) {
    try {
      const v = r.fn(info, { index, label });
      if (typeof v === "string") label = v;
    } catch (e) {
      fail(r.addon, e);
    }
  }
  return label;
}

export function emit(event: string, payload: any) {
  for (const l of listeners) {
    if (l.event !== event) continue;
    try {
      l.fn(payload);
    } catch (e) {
      fail(l.addon, e);
    }
  }
}

/** A session changed → add-on events (turnEnd / needsInput / sessionCreated). sync.ts calls it on every push. */
export function emitSessionChange(prev: SessionSummary | undefined, next: SessionSummary) {
  const visible = visibleSessions(get().layout).includes(next.id) && document.visibilityState === "visible";
  const info = sessionInfo(next);
  if (!prev) {
    emit("sessionCreated", { session: info, visible });
    return;
  }
  if (prev.status !== "waiting" && next.status === "waiting") emit("needsInput", { session: info, visible, kind: "permission" });
  if ((prev.status === "running" || prev.status === "waiting") && (next.status === "idle" || next.status === "error")) {
    emit("turnEnd", { session: info, visible, stopReason: next.status === "error" ? "error" : "end_turn", error: next.error });
    if (sessionTitles.length) runSessionTitle(info!);
  }
}

// A turn ended → ask add-ons for a session title. Several chain in folder-name order (ctx.title is what the previous
// gave); a name given goes to
// the backend (auto: ignored once a person renamed it; the backend's own naming steps aside for this context, see
// internal/hub/title.go). Every open window runs this: the backend runs the same summarize only once, so the name
// doesn't flip between windows.
async function runSessionTitle(info: ReturnType<typeof sessionInfo> & {}) {
  let st: { title: string; customTitle: boolean; prompts: string[] };
  try {
    st = await api.titleState(info.id);
  } catch {
    return;
  }
  if (st.customTitle) return;
  let title = st.title;
  let changed = false;
  const summarize = async (prompt: string) => (await api.complete(info.id, prompt)).text;
  for (const r of [...sessionTitles]) {
    try {
      const v = await r.fn(info, { title, prompts: st.prompts, turn: st.prompts.length, summarize });
      if (typeof v === "string" && v.trim()) {
        title = v.trim();
        changed = true;
      }
    } catch (e) {
      fail(r.addon, e);
    }
  }
  if (changed) api.rename(info.id, title, true).catch(() => {});
}

// 焦点 pane 变了（点 pane、切 tab / 工作空间都算）→ focusChanged。layout 每次改动都会过这里，
// 所以只比较焦点 pane 的 id，没变就不发；没人听时连快照都不拼。
let lastFocus = "";
useStore.subscribe((s, prev) => {
  if (s.layout === prev.layout) return;
  const id = activeTab(s.layout).focus;
  if (id === lastFocus) return;
  lastFocus = id;
  if (!listeners.some((l) => l.event === "focusChanged")) return;
  const snap = stateSnapshot(s.layout);
  emit("focusChanged", { pane: snap.activePane, tab: snap.activeTab, workspace: snap.activeWorkspace });
});

// ---- loading ----

function makeApi(id: string, hash: string) {
  const own = <T>(arr: Reg<T>[], fn: T) => {
    const r = { addon: id, fn };
    arr.push(r);
    bump();
    return () => {
      const i = arr.indexOf(r);
      if (i >= 0) arr.splice(i, 1);
      bump();
    };
  };
  // Kept under the old prefix: what an add-on stored when it was a plugin is still there.
  const storeKey = (k: string) => `gerdr.plugin.${id}.${k}`;
  return {
    version: get().version,
    id,
    asset: (path: string) => assetURL(id, path, hash),
    tabLabel: (fn: TabLabelFn) => own(tabLabels, fn),
    paneTitle: (fn: PaneTitleFn) => own(paneTitles, fn),
    workspaceLabel: (fn: WsLabelFn) => own(wsLabels, fn),
    sessionTitle: (fn: SessionTitleFn) => own(sessionTitles, fn),
    command: (c: Omit<AddonCommand, "addon">) => {
      const cmd = { ...c, addon: id };
      addonCommands.push(cmd);
      bump();
      return () => {
        const i = addonCommands.indexOf(cmd);
        if (i >= 0) addonCommands.splice(i, 1);
        bump();
      };
    },
    on: (event: string, fn: (e: any) => void) => {
      const l = { addon: id, event, fn };
      listeners.push(l);
      return () => {
        const i = listeners.indexOf(l);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    notify: (text: string, opts?: any) => import("./notify").then((n) => n.notify(text, opts)),
    state: () => stateSnapshot(),
    service: {
      status: () => serviceStates.get(id),
      send: async (data: unknown) => {
        await api.addonMessage(id, data);
      },
      on: (event: "message" | "status", fn: (e: any) => void) => {
        const l = { addon: id, event, fn };
        serviceListeners.push(l);
        return () => {
          const i = serviceListeners.indexOf(l);
          if (i >= 0) serviceListeners.splice(i, 1);
        };
      },
    },
    actions: {
      newTab: async (o?: any) => (await import("./actions")).addTab(o),
      duplicateTab: async (tabId: string, where: "after" | "before") => (await import("./actions")).duplicateTab(tabId, where),
      renameTab: (tabId: string, name: string) => import("./actions").then((a) => a.renameTab(tabId, name)),
      renameWorkspace: (wid: string, name: string) => import("./actions").then((a) => a.renameWorkspace(wid, name)),
      focusPane: (pid: string) => import("./actions").then((a) => a.focusPane(pid)),
      split: async (dir: "right" | "down") => (await import("./actions")).splitFocused(dir),
      send: async (sid: string, text: string, opts?: { markSource?: boolean; fold?: string; inPlace?: boolean }) => {
        const content = opts?.markSource ? ([{ type: "text", text, _meta: { gerdr: { source: id } } }] as const) : undefined;
        await (await import("./actions")).send(sid, content ? [...content] : text, { fold: opts?.fold, inPlace: opts?.inPlace });
      },
      runCommand: async (cid: string) => runCommand(cid),
      // Drafts are per pane: write into the pane showing this session (the focused one first, usually the only one), at its caret
      insertText: (sid: string, text: string) => {
        const l = get().layout;
        const panes = l.workspaces.flatMap((w) => w.tabs.flatMap((t) => leaves(t.root))).filter((p) => p.sessionId === sid);
        const focus = activeTab(l).focus;
        const p = panes.find((x) => x.id === focus) ?? panes[0];
        if (p) insertComposerText(p.id, text);
      },
    },
    // React and gerdr's own building blocks, so an add-on's UI looks like the rest without bundling its own copy
    React,
    ui: {
      // Loaded on first draw: KeySettings imports lib/commands, which imports this file
      Shortcut: (p: { command: string; title?: string; description?: string }) => React.createElement(LazyShortcut, { ...p, addon: id }),
      Button,
      Popover,
      PopoverTrigger,
      PopoverContent,
      Tooltip,
      TooltipTrigger,
      TooltipContent,
      Switch,
      Dialog,
      DialogContent,
      DialogHeader,
      DialogTitle,
      DialogDescription,
      DialogFooter,
      DialogClose,
      Sheet,
      SheetContent,
      SheetHeader,
      SheetTitle,
      SheetDescription,
      SheetFooter,
      SheetClose,
      Icon: AddonIcon,
      cn,
    },
    icons,
    // fixed for the page's life: a language change reloads the page, which reloads the add-on too
    locale,
    slot: (
      asked: SlotName | "sidebar",
      Component: React.ComponentType<any>,
      o?: {
        order?: number;
        id?: string;
        title?: string;
        icon?: SlotReg["icon"];
        open?: SlotReg["open"];
        tallIcon?: boolean;
        iconHeight?: number;
        click?: SlotReg["click"];
      },
    ) => {
      // "sidebar": the panel slot's first name, from when blocks sat in the left column. Kept for good: add-ons in the
      // wild use it
      const name: SlotName = asked === "sidebar" ? "panel" : asked;
      if (!slots[name]) throw new Error(t("addons.noSlot", { slot: name }));
      const own = slots[name].filter((x) => x.addon === id).length;
      const key = `${id}:${o?.id ?? own}`;
      if (slots[name].some((x) => x.key === key)) throw new Error(t("addons.slotTaken", { slot: name, id: o?.id ?? own }));
      const r: SlotReg = {
        addon: id,
        key,
        Component,
        order: o?.order ?? 0,
        title: o?.title,
        icon: o?.icon,
        open: o?.open,
        tallIcon: o?.tallIcon,
        iconHeight: typeof o?.iconHeight === "number" && Number.isFinite(o.iconHeight) ? o.iconHeight : undefined,
        click: o?.click,
      };
      slots[name].push(r);
      slots[name].sort((a, b) => a.order - b.order || a.addon.localeCompare(b.addon));
      bump();
      return () => {
        const i = slots[name].indexOf(r);
        if (i >= 0) slots[name].splice(i, 1);
        bump();
      };
    },
    composerAction: (a: Omit<ComposerAction, "addon">) => {
      const r = { ...a, addon: id };
      composerActions.push(r);
      bump();
      return () => {
        const i = composerActions.indexOf(r);
        if (i >= 0) composerActions.splice(i, 1);
        bump();
      };
    },
    slashCommand: (c: Omit<SlashCommand, "addon">) => {
      const name = String(c?.name ?? "")
        .trim()
        .replace(/^\//, "");
      if (!name || /\s/.test(name) || typeof c.run !== "function") throw new Error("g.slashCommand: a name without spaces and run() are required");
      const r: SlashCommand = { ...c, name, description: c.description ?? "", addon: id };
      slashCommands.push(r);
      bump();
      return () => {
        const i = slashCommands.indexOf(r);
        if (i >= 0) slashCommands.splice(i, 1);
        bump();
      };
    },
    contextMenu: (m: Omit<MenuItem, "addon">) => {
      const r = { ...m, addon: id };
      menuItems.push(r);
      return () => {
        const i = menuItems.indexOf(r);
        if (i >= 0) menuItems.splice(i, 1);
      };
    },
    turnStat: (fn: TurnStatFn) => own(turnStats, fn),
    codeBlock: (lang: string | string[], Component: CodeBlockReg["Component"]) => {
      const langs = (Array.isArray(lang) ? lang : [lang]).map((l) => String(l).trim()).filter(Boolean);
      if (!langs.length || typeof Component !== "function") throw new Error("g.codeBlock: a language and a component are required");
      const r: CodeBlockReg = { addon: id, langs, Component };
      codeBlockRegs.push(r);
      codeBlocksChanged();
      return () => {
        const i = codeBlockRegs.indexOf(r);
        if (i >= 0) codeBlockRegs.splice(i, 1);
        codeBlocksChanged();
      };
    },
    markdownPlugins: (fn: MarkdownPluginsFn) => own(markdownPluginFns, fn),
    messageAction: (m: {
      id: string;
      title: string;
      icon?: MessageAction["icon"];
      order?: number;
      when?: MessageAction["when"];
      run: MessageAction["run"];
    }) => {
      if (!m?.id || typeof m.run !== "function") throw new Error("g.messageAction: id and run(msg, ctx) are required");
      const r: MessageAction = { addon: id, id: m.id, title: m.title || m.id, icon: m.icon, order: m.order ?? 0, when: m.when, run: m.run };
      messageActions.push(r);
      messageActions.sort((x, y) => x.order - y.order || x.addon.localeCompare(y.addon));
      bump();
      return () => {
        const i = messageActions.indexOf(r);
        if (i >= 0) messageActions.splice(i, 1);
        bump();
      };
    },
    audio: {
      play: (clips: Clips, o?: { signal?: AbortSignal; onClip?: (index: number) => void }) => playAudio(clips, o),
      stop: () => stopAudio(),
      unlock: () => unlockAudio(),
    },
    theme: (spec: ThemeFn) => {
      const r = { addon: id, fn: spec };
      themes.push(r);
      applyThemes();
      return () => {
        const i = themes.indexOf(r);
        if (i >= 0) themes.splice(i, 1);
        applyThemes();
      };
    },
    // Read on every call: a value changed in Settings → Add-ons reaches the add-on without reloading it
    settings: {
      open: () => set({ dialog: { kind: "settings", tab: "addons", addon: id } }),
      get: (key: string, opts?: { project?: string }) => settingValue(latestBuild.get(id), key, opts?.project ?? hereProject()),
      // Saved like a change in the form (stored by gerdr, every window and device); null goes back to the default.
      // A per-project setting is saved for the project on screen
      set: async (key: string | Record<string, unknown>, value?: unknown) => {
        await api.setAddonSettings(id, typeof key === "string" ? { [key]: value } : key, hereProject());
      },
      // Every setting as the project of a conversation sees it (the conversation a call goes to, not the one on screen)
      forSession: async (sessionId: string) => (await api.addonSettingsFor(id, { session: sessionId })).values,
      onChange: (fn: () => void) => {
        const r = { addon: id, fn };
        settingWatchers.push(r);
        watchProject();
        return () => {
          const i = settingWatchers.indexOf(r);
          if (i >= 0) settingWatchers.splice(i, 1);
        };
      },
      onAction: (key: string, run: SettingAction["run"]) => {
        const r = { addon: id, key, run };
        settingActions.push(r);
        bump();
        return () => {
          const i = settingActions.indexOf(r);
          if (i >= 0) settingActions.splice(i, 1);
          bump();
        };
      },
    },
    fetch: async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown; binary?: boolean }) => {
      const headers = { ...init?.headers };
      let body: string | undefined;
      let bodyBase64 = false;
      const raw = init?.body;
      if (typeof raw === "string") body = raw;
      else if (raw instanceof Blob || raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
        // Bytes (recorded audio for a speech-to-text API): the hop to the backend is JSON, so they go as base64
        const buf =
          raw instanceof Blob ? await raw.arrayBuffer() : raw instanceof ArrayBuffer ? raw : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
        body = toBase64(new Uint8Array(buf as ArrayBuffer));
        bodyBase64 = true;
      } else if (raw !== undefined) {
        body = JSON.stringify(raw);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
      }
      // Made by the backend, or in the phone App by the phone itself (lib/appnet.ts)
      const r = await addonFetch(id, { url, method: init?.method, headers, body, bodyBase64, binary: init?.binary });
      // binary: the backend sent the body as base64 (audio, images: bytes that don't survive being text)
      const bytes = () => (r.base64 ? Uint8Array.from(atob(r.body), (c) => c.charCodeAt(0)) : new TextEncoder().encode(r.body));
      const text = r.base64 ? "" : r.body;
      return {
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        statusText: r.statusText,
        headers: r.headers,
        text,
        json: () => JSON.parse(text),
        bytes,
        blob: () => new Blob([bytes()], { type: r.headers["content-type"] ?? "" }),
      };
    },
    // A WebSocket the backend opens for the add-on (internal/server/addonsocket.go), or in the phone App the
    // phone itself (lib/appnet.ts): remotely the backend's route is phone → relay → computer → service, and
    // speech-to-text lagged behind the voice
    socket: (url: string, init?: { headers?: Record<string, string>; protocols?: string[] }) => addonSocket(id, url, init),
    haptic: () => haptic(),
    call: { begin: (o?: { title?: string; onHangUp?: () => void }) => beginCall(o) },
    // Its own message action on a conversation's latest reply on screen, as a tap would (lib/messageActions.ts)
    // (imported late: messageActions.ts imports this module)
    runMessageAction: async (actionId: string, sessionId: string) => (await import("./messageActions")).runOnLatestReply(id, actionId, sessionId),
    llm: {
      complete: async (o: {
        model?: string;
        system?: string;
        prompt?: string;
        messages?: { role: "user" | "assistant"; content: string }[];
        maxTokens?: number;
        effort?: string;
      }) => {
        const messages = o.messages ?? [{ role: "user", content: o.prompt ?? "" }];
        return (await api.addonLLM(id, { model: o.model, system: o.system, messages, maxTokens: o.maxTokens, effort: o.effort })).text;
      },
      models: () => api.addonLLMModels(id),
    },
    sessions: {
      reply: (sid: string) => api.sessionReply(sid),
      read: (sid: string, o?: { last?: number }) => api.sessionConversation(sid, o?.last ?? 0),
      // partial in the answer: the backend takes partial lines (an older one answers without it)
      voiceTurn: async (sid: string, turn: { role: "user" | "assistant"; text: string; turn: string; call?: string; partial?: boolean }) => {
        const r = await api.voiceTurn(sid, turn);
        return { partial: !!r?.partial };
      },
      voiceReplies: (sid: string, receive: (reply: { text?: string; final?: boolean; kind?: "progress" | "waiting" | "done" }) => void) => {
        const source = new EventSource(`/api/sessions/${encodeURIComponent(sid)}/voice-replies`);
        source.onmessage = (event) => {
          try {
            const reply = JSON.parse(event.data);
            if (typeof reply.text === "string" || reply.kind === "waiting" || reply.kind === "done") receive(reply);
          } catch (err) {
            fail(id, err);
          }
        };
        return () => source.close();
      },
      pending: (sid?: string) => api.addonPending(id, sid),
      answer: async (a: unknown) => {
        await api.addonAnswer(id, a);
      },
    },
    usage: (force?: boolean) => api.usage(force),
    turns: (r: { since: number; until?: number }) => api.turns(r.since, r.until),
    // What the page already holds (the hub's agent list), so a settings form can draw it without waiting
    agents: () => get().agents.map((a) => ({ id: a.id, name: a.name, base: a.base ?? a.id, available: a.available })),
    // An add-on's own events go out under its id unless it names a source
    events: {
      emit: (e: Record<string, unknown>) => api.emitEvent({ source: id, ...e }),
      list: (q?: { since?: number; on?: string; key?: string; limit?: number }) => api.events(q),
    },
    storage: {
      get: (k: string) => {
        try {
          const v = localStorage.getItem(storeKey(k));
          return v == null ? undefined : JSON.parse(v);
        } catch {
          return undefined;
        }
      },
      set: (k: string, v: unknown) => {
        try {
          localStorage.setItem(storeKey(k), JSON.stringify(v));
        } catch {}
      },
    },
  };
}

/** A held command's key came up (or the window lost focus while it was down). */
export async function releaseCommand(c: AddonCommand) {
  try {
    await c.release?.({ state: stateSnapshot() });
  } catch (e) {
    fail(c.addon, e);
  }
}

export async function runCommand(id: string) {
  const { runBuiltinCommand } = await import("./commands");
  if (runBuiltinCommand(id)) return;
  const c = addonCommands.find((x) => x.id === id);
  if (!c) return;
  try {
    await c.run({ state: stateSnapshot() });
  } catch (e) {
    fail(c.addon, e);
    import("./notify").then((n) => n.notify(t("addons.failed", { addon: c.addon, error: String(e) }), { level: "error" }));
  }
}

function unload(id: string) {
  const d = disposers.get(id);
  disposers.delete(id);
  try {
    d?.();
  } catch (e) {
    console.error(e);
  }
  remove(tabLabels, id);
  remove(paneTitles, id);
  remove(wsLabels, id);
  remove(sessionTitles, id);
  remove(addonCommands, id);
  remove(listeners, id);
  remove(serviceListeners, id);
  for (const k of Object.keys(slots) as SlotName[]) remove(slots[k], id);
  remove(composerActions, id);
  remove(slashCommands, id);
  remove(turnStats, id);
  remove(markdownPluginFns, id);
  if (codeBlockRegs.some((r) => r.addon === id)) {
    remove(codeBlockRegs, id);
    codeBlocksChanged();
  }
  remove(menuItems, id);
  remove(messageActions, id);
  remove(settingActions, id);
  remove(settingWatchers, id);
  if (themes.some((r) => r.addon === id)) {
    remove(themes, id);
    applyThemes();
  }
}

function emitService(id: string, event: "message" | "status", e: unknown) {
  for (const l of serviceListeners.filter((x) => x.addon === id && x.event === event)) {
    try {
      l.fn(e);
    } catch (err) {
      fail(id, err);
    }
  }
}

export function serviceStatusChanged(id: string | undefined, st: AddonService | undefined) {
  if (!id || !st) return;
  if (st.state === "stopped") serviceStates.delete(id);
  else serviceStates.set(id, st);
  const p = addonStatus.find((x) => x.id === id);
  if (p) p.service = serviceStates.get(id);
  emitService(id, "status", st);
  bump();
}

export function serviceMessage(id: string | undefined, data: unknown) {
  if (id) emitService(id, "message", data);
}

let loadedHashes = new Map<string, string>();
let latestBuild = new Map<string, AddonBuild>();
let loading: Promise<void> | null = null;

/** The URL of a file in an add-on's folder. The hash makes a reloaded add-on fetch its files again. */
export function assetURL(id: string, path: string, hash = "") {
  const rel = path
    .replace(/^\.?\//, "")
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  return `/api/addons/${encodeURIComponent(id)}/files/${rel}${hash ? `?v=${hash}` : ""}`;
}

export function reloadAddons(): Promise<void> {
  if (loading) return loading.then(() => reloadAddons());
  loading = doReload().finally(() => (loading = null));
  return loading;
}

// The list failing to come (a phone on a relay that just dropped) used to leave the page without any add-on until it
// was reopened: add-ons load once at boot and then only on an "addons" broadcast. So a failure retries, backing off,
// and a WebSocket reconnect retries too (reloadIfFailed) — the network is back then.
let failed = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 2000;

/** On a WebSocket reconnect: load add-ons again if the last attempt never got the list. */
export function reloadIfFailed() {
  if (failed) void reloadAddons();
}

async function doReload() {
  let builds: AddonBuild[];
  try {
    builds = await api.addons();
  } catch (e) {
    console.warn("[gerdr addons] list failed, retrying", e);
    failed = true;
    if (!retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void reloadAddons();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 60000);
    }
    return;
  }
  failed = false;
  retryDelay = 2000;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const seen = new Set<string>();
  const status: AddonStatus[] = [];
  serviceStates.clear();
  for (const b of builds) if (b.service) serviceStates.set(b.id, b.service);
  // Before any setup runs: g.settings.get in setup must already see this build's values
  const before = latestBuild;
  latestBuild = new Map(builds.map((b) => [b.id, b]));
  const kept = new Set<string>(); // add-ons not loaded again whose values changed: told through onChange below
  for (const b of builds) {
    seen.add(b.id);
    const { code: _code, ...meta } = b;
    if (loadedHashes.get(b.id) === b.hash) {
      if (valuesKey(before.get(b.id)) !== valuesKey(b)) kept.add(b.id);
      const prev = addonStatus.find((p) => p.id === b.id);
      status.push({ ...meta, loaded: prev?.loaded ?? true, error: prev?.error ?? b.error });
      continue;
    }
    unload(b.id);
    loadedHashes.set(b.id, b.hash);
    // No code: switched off, broken, or only a service (addon.json) — nothing to load in the UI
    const st: AddonStatus = { ...meta, loaded: false };
    status.push(st);
    if (b.error || (!b.code && !b.hasCode)) continue;
    const blobUrl = b.code ? URL.createObjectURL(new Blob([b.code], { type: "text/javascript" })) : "";
    const url = blobUrl || `/api/addons/${encodeURIComponent(b.id)}/code.js?v=${encodeURIComponent(b.hash)}`;
    try {
      const mod = await import(/* @vite-ignore */ url);
      const addon = mod.default ?? mod.addon ?? mod.plugin;
      if (!addon || typeof addon.setup !== "function") throw new Error(t("addons.noSetup"));
      const d = addon.setup(makeApi(b.id, b.hash));
      if (typeof d === "function") disposers.set(b.id, d);
      st.loaded = true;
    } catch (e) {
      st.error = e instanceof Error ? e.message : String(e);
      console.error(`[gerdr addon ${b.id}]`, e);
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }
  for (const id of [...loadedHashes.keys()]) {
    if (!seen.has(id)) {
      unload(id);
      loadedHashes.delete(id);
    }
  }
  addonStatus = status;
  // Settings may have changed without any add-on reloading (values aren't in the hash): re-read function themes
  if (themes.length) applyThemes();
  if (kept.size) fireSettings(kept);
  bump();
}

/** Bytes as base64, in chunks: String.fromCharCode(...bytes) on a whole recording overflows the call stack. */
function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
