// 和桌面 App 外壳之间的桥。浏览器里跑时这些都退化成网页自己的实现。
// The desktop App (desktop/preload.js; the Lightron shells before it) puts window.gerdrNative there; the WKWebView shell
// before them used messageHandlers.gerdr, same messages, still accepted.

import { toast } from "sonner";
import { api } from "./api";
import { locale, t } from "./i18n";
import { get, set } from "./store";
import { androidCan, isAndroid, postAndroid } from "./android";

type Bridge = { postMessage(m: unknown): void };

function bridge(): Bridge | undefined {
  const w = window as any;
  return w.gerdrNative ?? w.webkit?.messageHandlers?.gerdr;
}

export const isNative = () => !!bridge();

// The App's own menus and dialogs follow this page's language (the shell's locale message); the language is fixed for the life of
// the page (lib/i18n.ts), so telling once on load is enough. Older shells ignore the message.
bridge()?.postMessage({ type: "locale", locale: locale() });

/**
 * Desktop App: where a picked / pasted / dropped File sits on this machine, so it is attached by its path (folders
 * too) instead of uploaded. undefined in a browser, in a shell too old to have it, and for files not on disk.
 */
export function nativeFilePath(f: File): string | undefined {
  const get = (window as any).gerdrNative?.getPathForFile;
  return (typeof get === "function" && get(f)) || undefined;
}

export const hasNativeFilePath = () => typeof (window as any).gerdrNative?.getPathForFile === "function";

type PickedIconImage = { bytes: ArrayBuffer; svg: boolean } | { tooLarge: true };

/** Open the system picture picker in the desktop window that owns the icon dialog. */
export function nativePickIconImage(title: string): Promise<PickedIconImage | null> | undefined {
  const shell = (window as Window & { gerdrNative?: { invoke?: (name: string, title: string) => Promise<PickedIconImage | null> } }).gerdrNative;
  return shell?.invoke?.("pick-icon-image", title);
}

/** space: the session (layout.ts Space) the conversation is in, so clicking it brings up the window showing that one. */
export function nativeNotify(title: string, body: string, sessionId?: string, space?: string, item?: string) {
  const b = bridge();
  if (b) {
    b.postMessage({ type: "notify", title, body, sessionId, space, inboxItem: item });
    return true;
  }
  return false;
}

/**
 * App 里: bring up the window showing `space` and go to the conversation there, as a notification click does (the
 * App's __noteClick, internal/desktop gerdr.go noteClick; with no such window it goes to this one). false = not
 * handled (a browser, or the Windows shell with its one window): the caller goes to it here. item: an inbox item with
 * no conversation (a panel's), opened there instead (window.gerdr.openInboxItem).
 */
export function nativeFocusSession(sessionId: string, space: string, item?: string) {
  const w = window as any;
  if (w.gerdrNative?.shell !== "chrome" && w.gerdrNative?.shell !== "electron") return false;
  w.gerdrNative.postMessage({ type: "__noteClick", sessionId, space, inboxItem: item });
  return true;
}

export function nativeBadge(count: number) {
  bridge()?.postMessage({ type: "badge", count });
}

/**
 * Desktop App: whether this shell can drag a local file out of the page as a real file (shell/main.js
 * "gerdr:drag-out"; a shell whose main.js predates it says no). Asked once; until it answers, no.
 */
let dragOut = false;
(window as any).gerdrNative
  ?.invoke?.("drag-out")
  .then((ok: unknown) => (dragOut = ok === true))
  .catch(() => {});
export const canNativeDragOut = () => dragOut;

/** Hand a drag that just started to the OS, carrying the local file at path (call from dragstart, after preventDefault). */
export function nativeStartDrag(path: string) {
  (window as any).gerdrNative?.invoke?.("start-drag", path).catch(() => {});
}

/** App 里：用系统默认程序打开本机文件（reveal = 在访达 / 资源管理器里显示）。相对路径按 cwd 算。 */
export function nativeOpenPath(path: string, cwd: string | undefined, reveal: boolean) {
  bridge()?.postMessage({ type: "openPath", path, cwd, reveal });
}

/**
 * The App shows a project's pages inside its window over the Browser pane (desktop/main.js views, Electron's
 * WebContentsView; before it the macOS Lightron shell's separate windows, tools/chromeshell/views.go). Tell it where the
 * pane's box is (CSS px from the viewport's top-left), or null to take the page off screen (the pane hidden, a menu of
 * ours over it).
 */
/**
 * The App's window has no system title bar (desktop/main.js: macOS draws only the traffic lights over the page, their
 * row `height` px tall, reaching `right` px from the left edge). The rail keeps that row at its top (Rail.tsx), and the
 * header right of the rail at the top (the list's, else the tab bar) starts after the lights (--titlebar-inset, from
 * the rail's edge). A Work panel is given a strip above it unless its ui.json says "titleBar": true (WorkView.tsx); then
 * it lays out its own header with --titlebar-h / --titlebar-inset. null in a browser and in the older shells.
 */
export const nativeTitleBar = (): { height: number; right: number } | null => (window as any).gerdrNative?.titleBar ?? null;
{
  const tb = nativeTitleBar();
  if (tb) {
    const root = document.documentElement;
    root.classList.add("native-titlebar");
    root.style.setProperty("--titlebar-h", `${tb.height}px`);
    // the rail is w-12; an App from before `right` said `left` (how wide it wanted the rail): same reach
    const right = Number((tb as any).right ?? (tb as any).left) || 72;
    root.style.setProperty("--titlebar-inset", `${Math.max(0, right - 48)}px`);
    // from the window's left edge: the phone layout (a window under PHONE_MAX wide) has no rail, its top bar starts there
    root.style.setProperty("--titlebar-right", `${right}px`);
    // While a Radix modal is open (it puts pointer-events: none on body's inline style) nothing drags the window
    // (index.css, .titlebar-modal). A class here, not a CSS selector on body's style attribute: a rule like
    // `body[style*=…] *` makes Chrome restyle the whole subtree of ANY element whose inline style changes, and the
    // phone's swipe pager writes a transform every frame (40–70ms of style recalc per frame on the phone, measured).
    const modal = () => root.classList.toggle("titlebar-modal", document.body?.style.pointerEvents === "none");
    if (document.body) new MutationObserver(modal).observe(document.body, { attributes: true, attributeFilter: ["style"] });
  }
}

export const canNativeBrowser = () => {
  const n = (window as any).gerdrNative;
  return n?.shell === "electron" || (n?.shell === "chrome" && n?.platform === "darwin");
};

/** The App's real page over the box (rect, CSS px of this page) or off screen (null); radius: its corners' (the pane's
 * inside), since the page is drawn over ours and its square corners covered the pane's rounded ones. */
export function nativeBrowserView(tab: number, rect: { x: number; y: number; width: number; height: number } | null, radius = 0, release = false) {
  const b = bridge();
  if (!b) return;
  if (!rect) b.postMessage({ type: "browserView", tab, hide: true, ...(release ? { release: true } : {}) });
  else b.postMessage({ type: "browserView", tab, rect: [rect.x, rect.y, rect.width, rect.height], dpr: window.devicePixelRatio || 1, radius });
}

export function nativeOpenURL(url: string) {
  const b = bridge();
  if (b) b.postMessage({ type: "open", url });
  else window.open(url, "_blank", "noopener");
}

/** App 里界面所在的渲染进程号（量内存用）。浏览器里没有。 */
export async function nativeWebPid(): Promise<number | undefined> {
  const b = bridge();
  if (!b) return undefined;
  const w = window as any;
  if (!w.__GERDR_WEB_PID__) {
    b.postMessage({ type: "webPid" });
    for (let i = 0; i < 10 && !w.__GERDR_WEB_PID__; i++) await new Promise((r) => setTimeout(r, 50));
  }
  return w.__GERDR_WEB_PID__ || undefined;
}

/** The shell can open more windows: the desktop App, or an Android App that says so in its hello reply. */
export const canNewWindow = () => isNative() || androidCan("windows");

/**
 * App 里：open a window of its own for a (herdr-style) session. On Android it is a task of its own in the recents
 * list (WindowActivity).
 */
export function nativeNewWindow(space: string) {
  if (androidCan("windows")) postAndroid({ t: "newWindow", space });
  else bridge()?.postMessage({ type: "newWindow", space });
}

/**
 * App 里：a window of its own for one page of a project's browser (core/SessionBrowser.tsx BrowserWindow): Gerdr on
 * path (/<project>?browser=<tab>). An App older than that ignores path and opens the project's usual window.
 */
export function nativeNewPathWindow(space: string, path: string) {
  bridge()?.postMessage({ type: "newWindow", space, path });
}

/**
 * The App's windows showing one page of a project's browser each (core/SessionBrowser.tsx, internal/desktop
 * browserwin.go): show page tab in its own window (the one it is in, else a new one); put it back (its window closes);
 * say which page this window shows (0 = none); ask which pages are out. The answer and every change come as the
 * gerdr:browserwindows event (detail: page numbers).
 */
export function nativeBrowserWindow(space: string, tab: number) {
  bridge()?.postMessage({ type: "browserWindow", space, tab });
}
export function nativeBrowserWindowClose(tab: number) {
  bridge()?.postMessage({ type: "browserWindowClose", tab });
}
export function nativeBrowserWindowTab(tab: number) {
  bridge()?.postMessage({ type: "browserWindowTab", tab });
}
/** A page in its own window: the window grows / shrinks by dw (CSS px) so its page area takes a picked size. */
export function nativeFitWindow(dw: number) {
  bridge()?.postMessage({ type: "fitWindow", dw });
}
export function nativeAskBrowserWindows() {
  bridge()?.postMessage({ type: "browserWindows" });
}

/** App 里：tell the shell which session this window shows (its title, where a notification click goes, what ⌘N copies). */
export function nativeSpace(id: string, name: string) {
  bridge()?.postMessage({ type: "space", id, name });
  // Android: the window's name in the recents list. Sent before the hello reply too: older Apps ignore it
  if (isAndroid()) postAndroid({ t: "space", id, name });
}

/** App 里：菜单上显示 / 认的键跟着设置走（动作 id → accelerator，null = 菜单上不挂键）。 */
export function nativeMenuKeys(keys: Record<string, string | null>) {
  bridge()?.postMessage({ type: "menuKeys", keys });
}

/** The desktop App's update status, pushed by the shell (desktop/main.js updateStatus) to window.gerdr.appUpdate. */
export type AppUpdateStatus = {
  enabled: boolean; // false: this build doesn't update itself (0.1.0-dev, GERDR_BIN, GERDR_NO_UPDATE)
  auto?: boolean; // automatic updates (Settings → 版本); absent from shells before the switch existed
  app: string; // the App (shell) version
  backend: string; // the backend the App runs: the bundle's or a downloaded newer one
  running: string; // the version of the gerdr actually answering (the background service may still be older)
  busy: { turns: number; waiting: number; tasks: number; terms: number } | null; // what a restart would cut off
  pending: { kind: "backend" | "app"; version: string } | null; // downloaded, waiting to be applied
  phase: "idle" | "checking" | "downloading" | "applying";
  progress: number; // download %, while downloading
  downloading: string; // the version being downloaded
  error: string;
  checkedAt: number;
  notes?: { version: string; text: Record<string, string> }; // what that version changed, if its publisher said
};

/** What `version` changed, in the interface's language; "" when nothing was said about it. */
export function updateNotes(u: AppUpdateStatus | null, version: string | undefined): string {
  const n = u?.notes;
  if (!n || !version || n.version !== version.replace(/^v/, "")) return "";
  return n.text[locale()] ?? n.text.en ?? "";
}

/** App 里：ask the shell for the update status (it answers through window.gerdr.appUpdate); check = look for a release now. */
export function nativeAskUpdate(check = false) {
  bridge()?.postMessage({ type: "update", check });
}

/** App 里：turn automatic updates on / off (the shell keeps it, desktop/updater.js setAuto). */
export function nativeSetAutoUpdate(on: boolean) {
  bridge()?.postMessage({ type: "update", auto: on });
}

/**
 * App 里：apply the downloaded update now. The shell asks first if it would cut something off, unless force: the
 * person already agreed on another device (a phone, UpdateSetting), where the shell's dialog can't be answered.
 */
export function nativeApplyUpdate(force = false) {
  bridge()?.postMessage({ type: "update", apply: true, force });
}

/**
 * An update that waits for the person to click: a whole new App (the shell has to restart), or any update with automatic
 * updates off. The settings button carries a dot while one waits, so a toast closed with "Later" isn't the only trace.
 */
export function updateWaitsForClick(u: AppUpdateStatus | null): boolean {
  const p = u?.pending;
  return !!p && u!.phase !== "applying" && (p.kind === "app" || u!.auto === false);
}

/**
 * Keep the status for Settings, and toast an update once per version only when it needs a click. One that goes in by
 * itself (the backend, automatic updates on) says nothing until it is in ("updated to", noteUpdated); while it waits
 * for agents to finish, Settings → General → Version says on what. The text says what the click does to the person —
 * windows closing, agents cut off or not — not how the update is made: "the whole App" meant nothing to people.
 */
let toasted = "";
export function onAppUpdate(u: AppUpdateStatus) {
  set({ appUpdate: u });
  relayUpdate(u);
  noteUpdated(u.running);
  const p = u.pending;
  if (!updateWaitsForClick(u)) return void toast.dismiss("app-update");
  if (!p || toasted === p.version) return;
  toasted = p.version;
  void serviceOn().then((service) => {
    const app = p.kind === "app";
    const notes = updateNotes(u, p.version);
    const effect = app ? restartEffect(u, service) : t("native.updateReadyDesc");
    toast(app ? t("native.updateRestart", { version: p.version }) : t("native.updateReady", { version: p.version }), {
      id: "app-update",
      duration: Infinity,
      closeButton: true,
      description: notes ? `${notes}\n${effect}` : effect,
      action: { label: app ? t("native.restartToUpdate") : t("native.update"), onClick: () => nativeApplyUpdate() },
      cancel: { label: t("native.later"), onClick: () => {} },
      // Two buttons beside the text squeezed it into a narrow column: the text takes the row, the buttons wrap under
      // it, right-aligned by sonner's margin-left: auto, kept on "Later" only so the two stay together. Sonner's own
      // gap, flex and margins are unlayered CSS, which beats Tailwind's layered utilities: hence the `!`.
      classNames: { toast: "flex-wrap gap-y-3!", description: "whitespace-pre-line", content: "basis-full!", actionButton: "ml-0!" },
    });
  });
}

/**
 * What restarting the App does. With the background service on, agents run in the service and carry on while the
 * shell is swapped (docs/dev/SERVICE.md); without it, quitting the App ends them. null = didn't find out: say only
 * what is sure.
 */
export function restartEffect(u: AppUpdateStatus, service: boolean | null): string {
  const b = u.busy;
  const busy = !!b && b.turns + b.waiting + b.tasks + b.terms > 0;
  if (service) return t("native.restartKeepsAgents");
  if (service === false && busy) return t("native.restartCutsAgents");
  return t("native.restartWindows");
}

let service: Promise<boolean | null> | null = null;
function serviceOn(): Promise<boolean | null> {
  service ??= api
    .service()
    .then((s) => s.installed)
    .catch(() => null);
  return service;
}

/**
 * Say so once the backend answering is newer than the one this App saw last. An automatic update applies itself while
 * nobody is looking (the shell restarts the backend once idle) and used to leave no trace. Kept in localStorage: the
 * restart may reload the page, and a whole-App update relaunches it. A `make install` counts too, which is wanted.
 * Each window compares with what it saw itself first: the shell pushes the status to every window and they share
 * localStorage, so going by storage alone only the first window to hear of it said anything (often a hidden one).
 */
const LAST_RUNNING = "gerdr.lastRunning";
let seenRunning: string | null = null;
/** from: the version before, when the caller knows it (sync.ts, back from an announced update restart). */
export function noteUpdated(running: string, from?: string) {
  if (!parseVer(running)) return; // not reported yet, or a 0.1.0-dev build
  if (from && seenRunning === running) return; // the shell's status already told this window
  const last = (from && parseVer(from) ? from : null) ?? seenRunning ?? localStorage.getItem(LAST_RUNNING);
  seenRunning = running;
  if (last === running) return;
  localStorage.setItem(LAST_RUNNING, running);
  if (!last || !newer(running, last)) return; // first run: nothing to compare with
  toast.success(t("native.updated", { version: running }), {
    id: "app-updated",
    duration: 10_000,
    closeButton: true,
    description: updateNotes(get().appUpdate, running) || t("native.updatedFrom", { version: last }),
    classNames: { description: "whitespace-pre-line" },
  });
}

/** x.y.z or a local build's x.y.z-N-gabc[-dirty] as [x, y, z, N], like internal/selfupdate ParseVer. */
function parseVer(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-(\d+)-g[0-9a-f]+)?(?:-dirty)?$/.exec(v.trim());
  return m ? [1, 2, 3, 4].map((i) => Number(m[i] ?? 0)) : null;
}

function newer(a: string, b: string): boolean {
  const x = parseVer(a);
  const y = parseVer(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/**
 * Pass the status on to the backend for devices without a shell (a phone over remote access, server/appupdate.go),
 * and keep re-sending it: the backend takes a window that went quiet for 90s as closed.
 * The timer and what it sends live on window, not in this module: a hot update makes a new instance of the module and
 * the shell then calls the new onAppUpdate, so a per-instance timer kept re-sending the old instance's last status
 * forever, under its own client id, and a phone flipped between versions hours apart.
 */
function relayUpdate(u: AppUpdateStatus) {
  const w = window as any;
  const r: { send?: () => void; timer?: number } = (w.__gerdrUpdateRelay ??= {});
  r.send = () => void api.reportAppUpdate(u).catch(() => {});
  r.send();
  r.timer ||= window.setInterval(() => r.send?.(), 30_000);
}

/** A button pressed on another device ("app_update_op", addressed to this page): do it as if pressed here. */
export function runRelayedUpdateOp(op: string, on: boolean, force: boolean) {
  if (op === "check") nativeAskUpdate(true);
  else if (op === "apply") nativeApplyUpdate(force);
  else if (op === "auto") nativeSetAutoUpdate(on);
}
