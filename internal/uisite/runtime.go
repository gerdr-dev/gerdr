package uisite

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strconv"
	"strings"
)

// runtimeJS 是页面里的运行时（/_ui/m/@runtime.js）：
//
//  1. 先接上 React Refresh（injectIntoGlobalHook 必须在 react-dom 加载之前，所以 react-dom 用动态 import）；
//  2. import 入口，把每个已加载模块导出的组件注册给 Refresh（按「路径 导出名」），再用入口的 createApp 渲染；
//  3. 订阅 /_ui/events：
//     - 能热替换（boundaries）：重新 import 这些模块的新 URL、注册、performReactRefresh()，页面状态保留；
//     之后冒出 hooks 相关的报错（改了 hooks 的个数或顺序）就卸掉 root、新建一个重新渲染入口；
//     - 不能（boundaries 为 null）：import 新入口重新渲染（状态丢掉）；
//     - mounts (mounts.go) are other React roots: the "gerdr:ui" event tells the host which to render again. With
//     Refresh that is the server's list (update.Remount); without it (production React), every mount a module of
//     which changed;
//     - css：只换 <style id="__gerdr_css__">，Tailwind browser 自己重新生成；
//     - error：构建出错，盖一层报错，修好后刷新一次；reload：importMap 变了，整页刷新。
//
// 组件注册在运行时这边做（import 之后对导出注册），Go 不改写源码：没导出的内部组件改了会重新挂载。
var runtimeJS = `const S = window.__GERDR_UI__;
const errors = (window.__GERDR_UI_ERRORS__ = window.__GERDR_UI_ERRORS__ || []);
function report(source, e) {
  if (window.__GERDR_REPORT__) window.__GERDR_REPORT__(source, (e && e.message) || e, (e && e.stack) || "");
  else errors.push({ level: "error", source, build: S.build, message: String((e && e.message) || e), detail: (e && e.stack) || "" });
}
// 每条错记着是哪一版构建报的：换了新版就把旧版的丢掉（agent 改好了，右下角的「急救」和面板里的红框跟着消失）。
// 页面一开始就带着的那几条（html.go 塞进来的构建问题）还没有版本号，算当前这一版的。
for (const e of errors) if (!e.build) e.build = S.build;
function dropStale(b) { for (let i = errors.length - 1; i >= 0; i--) if (errors[i].build !== b) errors.splice(i, 1); }
function overlay(text) {
  let el = document.getElementById("__gerdr_overlay");
  if (!text) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement("pre");
    el.id = "__gerdr_overlay";
    el.style.cssText = "position:fixed;inset:0;z-index:2147483647;margin:0;padding:24px;overflow:auto;white-space:pre-wrap;font:12px/1.6 ui-monospace,monospace;color:#e5484d;background:rgba(10,10,10,.94)";
    document.body.appendChild(el);
  }
  // Both languages are in the module (cached for good, shared by every device); the page's lang is this device's
  // (html.go sets it per request, ui/src/lib/i18n.ts again on start)
  const zh = document.documentElement.lang.startsWith("zh");
  el.textContent = (zh ? ` + strconv.Quote("界面代码编译出错（改好之后自动恢复）：\n\n") + ` : ` + strconv.Quote("The UI code doesn't compile (recovers automatically once fixed):\n\n") + `) + text + "\n\n";
  // 急救面板是编进 gerdr 的，界面目录怎么坏都打得开（就在右边拉出来；脚本没加载到就走 /rescue 刷新一下再开）
  const a = document.createElement("a");
  a.href = "/rescue";
  a.onclick = (ev) => { if (window.__gerdrRescue) { ev.preventDefault(); window.__gerdrRescue.open(); } };
  a.textContent = zh ? ` + strconv.Quote("打开急救面板，叫 agent 来修 →") + ` : ` + strconv.Quote("Open the rescue panel and have an agent fix it →") + `;
  a.style.cssText = "font:14px system-ui,sans-serif;color:#7aa2f7";
  el.appendChild(a);
}

let R = null;
// Production React (prod.go, the default) has no Refresh: updates re-render the page from its entry
if (S.react === "development") try {
  const m = await import("react-refresh/runtime");
  R = m.default || m;
  R.injectIntoGlobalHook(window);
} catch (e) {
  console.warn("[gerdr-ui] React Refresh unavailable, updates will re-render the page", e);
}
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (t) => t;

const isComponent = (k, v) => (k === "default" || /^[A-Z]/.test(k)) && (typeof v === "function" || (v && typeof v === "object" && v.$$typeof));
async function register(path, url) {
  const ns = await import(url);
  if (R) for (const k of Object.keys(ns)) if (isComponent(k, ns[k])) R.register(ns[k], path + " " + k);
  return ns;
}

let mods = S.modules, build = S.build, broken = !!S.error, root = null, entry = S.entry;
S.mounts = S.mounts || {};
// Mounted UIs (mounts.go) are rendered by the host's own code (a second React root): it registers their components
// with Refresh through this, and hears about their updates through the "gerdr:ui" event.
window.__gerdrUIRuntime = { register, modules: () => mods };
// A module that didn't download (the connection dropped while the page loaded) isn't a code error: hand it to the
// page's boot retry (html.go bootRetryScript), which reloads once the computer answers, instead of an overlay that
// says the code doesn't compile. Chrome / WebKit / Firefox word it differently.
const fetchFailed = (e) => /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(String((e && e.message) || e));
let createRoot;
try {
  ({ createRoot } = await import("react-dom/client"));
} catch (e) {
  if (fetchFailed(e) && window.__gerdrBootFailed) window.__gerdrBootFailed();
  throw e;
}
const hooksError = (m) => /hook|Should have a queue/i.test(String(m || ""));
async function mount(e) {
  entry = e;
  const app = await import(e);
  await Promise.all(Object.entries(mods).filter(([, m]) => !m.lazy).map(([p, m]) => register(p, m.url)));
  if (window.__gerdrCSSReady) await window.__gerdrCSSReady;
  if (!root) root = createRoot(document.getElementById("root"));
  root.render(app.createApp());
  window.__GERDR_MOUNTED__ = true;
}

if (broken) overlay(S.error);
else await mount(S.entry).catch((e) => {
  if (window.__gerdrBootRetrying) return;
  if (fetchFailed(e) && window.__gerdrBootFailed) return window.__gerdrBootFailed();
  report("render", e);
  overlay(String((e && e.stack) || e));
  broken = true;
});

async function apply(u) {
  if (u.build === build) return;
  if (u.type === "hello") return location.reload();
  if (u.type === "reload") return location.reload();
  if (u.type === "error") {
    build = S.build = u.build;
    dropStale(build);
    broken = true;
    overlay(u.error);
    report("build", { message: u.error.split("\n")[0], stack: u.error });
    return;
  }
  if (broken) return location.reload();
  if ((window.__GERDR_ROUTE_ERRORS__ || 0) > 0) return location.reload();
  const prev = mods;
  mods = u.modules;
  // S.build 也要跟着换：报错脚本（html.go）拿它报给服务端，服务端只收当前这一版的错。
  // 不换的话热更新过一次之后页面报的错全被当成旧版丢掉，右下角冒了「急救」、面板里却说没报错（踩过）。
  build = S.build = u.build;
  dropStale(build);
  if (u.css != null) { const el = document.getElementById("__gerdr_css__"); if (el) el.textContent = u.css; }
  S.mounts = u.mounts || {};
  // Without React Refresh (production React, the default) nothing swaps a changed component in place, and the host's
  // re-render below doesn't reach a mount: it is another React root, drawn from its own entry. So every mount with a
  // changed module renders again here. The server's remount list only has the ones Refresh couldn't handle, and
  // leaving it at that kept an open panel on its old code until the whole page was reloaded.
  const remount = new Set(u.remount || []);
  if (!R) for (const [p, m] of Object.entries(mods)) {
    if (!p.startsWith("@m/") || (prev[p] && prev[p].url === m.url)) continue;
    const name = p.slice(3).split("/")[0];
    if (S.mounts[name]) remount.add(name);
  }
  window.dispatchEvent(new CustomEvent("gerdr:ui", { detail: { mounts: S.mounts, remount: [...remount] } }));
  // Only mounts changed (a panel's files): they were told just above and render again on their own. Re-rendering the
  // page from its entry for them remounted the whole UI (createApp makes a new router), so Code's panes, every
  // panel's root and the chats in them were dropped and loaded again: one ⌥ change to a panel's screen blinked the
  // window several times (2026-12-16).
  const hostSame = u.entry === entry && Object.keys({ ...prev, ...mods }).every((p) => p.startsWith("@m/") || (prev[p] && mods[p] && prev[p].url === mods[p].url));
  if (!R && hostSame) return;
  if (u.boundaries && R) {
    if (!u.boundaries.length) return;
    const seen = errors.length;
    for (const p of u.boundaries) {
      if (prev[p]) await register(p, prev[p].url);
      await register(p, mods[p].url);
    }
    let failed = false;
    const held = (window.__GERDR_HOLD__ = []);
    try {
      try { R.performReactRefresh(); } catch (e) { if (!hooksError(e && e.message)) throw e; failed = true; }
      await new Promise((r) => setTimeout(r, 300));
      if (failed || held.length || errors.slice(seen).some((e) => hooksError(e.message))) {
        console.warn("[gerdr-ui] hooks changed, remounting");
        if (root) { root.unmount(); root = null; }
        await mount(u.entry);
        for (let i = errors.length - 1; i >= seen; i--) if (hooksError(errors[i].message) || hooksError(errors[i].detail)) errors.splice(i, 1);
        held.length = 0;
      }
    } finally {
      window.__GERDR_HOLD__ = null;
      for (const it of held) errors.push(it);
    }
    return;
  }
  await mount(u.entry);
}

let chain = Promise.resolve();
const es = new EventSource((window.__GERDR_UI__.base || "") + "/_ui/events");
es.onmessage = (e) => {
  const u = JSON.parse(e.data);
  chain = chain.then(() => apply(u)).catch((err) => { console.error("[gerdr-ui] hot update failed, reloading", err); location.reload(); });
};
`

var runtimeVersion = func() string {
	s := sha256.Sum256([]byte(runtimeJS))
	return hex.EncodeToString(s[:6])
}()

// Tailwind browser can't compile @import (except tailwindcss itself, which it bundles) or @plugin. Path @source is
// pointless (it scans the classes on the page), but @source inline(...) is kept: the browser build only generates a
// class once it shows up in the DOM, so a dialog that mounts with fresh classes renders a frame unstyled (full width,
// then snapping to size under its open animation). Listing such classes inline compiles them up front.
var cssCommentRE = regexp.MustCompile(`(?s)/\*.*?\*/`)

var cssUnsupportedRE = regexp.MustCompile(`(?m)^\s*@(import|plugin|source)\s+[^;]*;\s*\n?`)

func browserCSS(css string) (out string, dropped []string) {
	// Tailwind browser fails on the whole stylesheet — the UI loses every style, no error shown — when the text
	// "@import" shows up inside a comment (measured with 4.1.11). Comments explaining an import are natural to write.
	css = cssCommentRE.ReplaceAllStringFunc(css, func(c string) string { return strings.ReplaceAll(c, "@import", "import") })
	out = cssUnsupportedRE.ReplaceAllStringFunc(css, func(line string) string {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "@source inline(") || strings.HasPrefix(t, "@source not inline(") {
			return line
		}
		if t != `@import "tailwindcss";` && t != `@import 'tailwindcss';` && !strings.HasPrefix(t, "@source") {
			dropped = append(dropped, t)
		}
		return ""
	})
	return out, dropped
}
