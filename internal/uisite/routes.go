package uisite

import (
	"fmt"
	"path"
	"sort"
	"strconv"
	"strings"

	"github.com/evanw/esbuild/pkg/api"
)

// route 是 src/pages/ 下的一个页面：
// src/pages/index.tsx → /，src/pages/settings.tsx → /settings，src/pages/s/[id].tsx → /s/:id，末段 index 表示所在目录，
// src/pages/404.tsx 是兜底。src/layout.tsx（可选）是所有页面外面那一层（放 <Outlet />）。
type route struct {
	File string
	Path string
}

var pageExts = map[string]bool{".tsx": true, ".ts": true, ".jsx": true, ".js": true}

const pagesDir = "src/pages/"
const layoutFile = "src/layout.tsx"

// screenFile is a mounted panel's additions to its screen, the person's own file (not the panel author's): drawn out
// of sight next to its pages, so only what it puts in Gerdr's regions shows (core UnderList / RightColumn, which draw
// only from the mount that stands for the screen). The person's ⌥ arrangement is written there by Gerdr
// (work/screen.go) or, a step it can't place, by the panel's agent, and a panel's repository never ships it (work.excludeScreen), so an update of the panel can't conflict with it.
// docs/dev/COMPOSE.md.
const screenFile = "src/screen.tsx"

// coreIndex: the host's @gerdr/core, which a mount's entry imports for /_user/ pages.
const coreIndex = "src/core/index.ts"

func buildRoutes(files []string) []route {
	var out []route
	seen := map[string]bool{}
	var list []string
	for _, f := range files {
		if strings.HasPrefix(f, pagesDir) {
			list = append(list, f)
		}
	}
	sort.Strings(list)
	for _, f := range list {
		rel := strings.TrimPrefix(f, pagesDir)
		ext := path.Ext(rel)
		if !pageExts[ext] || strings.HasSuffix(rel, ".d.ts") {
			continue
		}
		rel = strings.TrimSuffix(rel, ext)
		segs := strings.Split(rel, "/")
		// 下划线开头的文件 / 目录不是页面（放页面自己用的小组件）
		skip := false
		for i, s := range segs {
			if strings.HasPrefix(s, "_") {
				skip = true
			}
			if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
				segs[i] = ":" + s[1:len(s)-1]
			}
		}
		if skip {
			continue
		}
		if strings.EqualFold(segs[len(segs)-1], "index") {
			segs = segs[:len(segs)-1]
		}
		p := "/" + strings.Join(segs, "/")
		if seen[strings.ToLower(p)] {
			continue
		}
		seen[strings.ToLower(p)] = true
		out = append(out, route{File: f, Path: p})
	}
	return out
}

// entrySource 是入口模块（/_ui/m/@entry.js）：每个页面一条 react-router 路由，页面组件收到 { params }。
// 它不自己挂载，导出 createApp() 交给运行时（runtime.go）：运行时先接好 React Refresh 再渲染，
// 热更新整个换掉时也是拿新入口的 createApp 重新渲染。
//
// mount: the entry of a mounted UI (mounts.go): createApp({ path, onNavigate, onRouter }) makes a memory router (the
// address bar is the host page's; onRouter hands it to the host), and its render errors count in __GERDR_MOUNT_ERRORS__ instead of the host's, so they don't
// make the host page reload on its next hot update.
//
// screen: the mount's src/screen.tsx (screenFile), drawn hidden beside the layout with an error boundary of its own, so
// a broken one leaves the panel's pages working.
func entrySource(routes []route, layout, screen, core, base string, url func(file string) string, mount bool) string {
	var b strings.Builder
	b.WriteString(`import React from "react";
import { createBrowserRouter, createMemoryRouter, RouterProvider, Outlet, Navigate, useLocation, useNavigationType, useParams, useRouteError } from "react-router";
`)
	for i, r := range routes {
		fmt.Fprintf(&b, "import P%d from %q;\n", i, url(r.File))
	}
	if layout != "" {
		fmt.Fprintf(&b, "import Layout from %q;\n", url(layout))
	} else {
		b.WriteString("const Layout = Outlet;\n")
	}
	if screen != "" {
		fmt.Fprintf(&b, "import Screen from %q;\n", url(screen))
	} else {
		b.WriteString("const Screen = null;\n")
	}
	// A mount's /_user/<file>: a file of its panel's user/ui/ drawn as a page (core UserView), so the person's own
	// component is a part like the panel's pages (work.fileParts lists user/ui/parts/ among the parts) and goes into a
	// split or a section by ⌥ like any other.
	if core != "" {
		fmt.Fprintf(&b, "import { UserView } from %q;\n", url(core))
	}
	b.WriteString(`
const h = React.createElement;
// This device's language (the page's lang, set per request by html.go): the module itself is cached for every device
const ZH = document.documentElement.lang.startsWith("zh");
function report(e, source) {
  try { window.__GERDR_REPORT__ && window.__GERDR_REPORT__(source, (e && e.message) || e, (e && e.stack) || ""); } catch (_) {}
}
// 渲染出错：整页一个报错框（DevTools 里有 sourcemap，堆栈能点回源码）。挂着的时候记在
// __GERDR_ROUTE_ERRORS__ 里：已经出错的错误边界热替换救不回来，运行时看到它就整页刷新。
function RouteError() {
  const e = useRouteError();
  const text = String((e && (e.stack || e.message)) || e);
  React.useEffect(function () {
    window.__GERDR_ROUTE_ERRORS__ = (window.__GERDR_ROUTE_ERRORS__ || 0) + 1;
    report(e, "render");
    return function () { window.__GERDR_ROUTE_ERRORS__--; };
  }, [e]);
  return h("div", { style: { padding: 24, font: "12px/1.6 ui-monospace, monospace" } },
    h("pre", { style: { margin: 0, whiteSpace: "pre-wrap", color: "#e5484d" } }, text),
    h("p", { style: { marginTop: 16, opacity: 0.6, fontFamily: "system-ui" } }, (ZH ? ` + strconv.Quote("界面代码出错了。改好之后会自动刷新。") + ` : ` + strconv.Quote("The UI code has an error. The page reloads once it's fixed.") + `)),
    // The page only reloads by itself on the next build. An error that isn't in the code just saved (a state the
    // current build crashes in, e.g. a hook skipped on one screen width) never gets one, so give a way out by hand.
    h("button", { onClick: function () { location.reload(); }, style: { display: "block", marginBottom: 12, padding: "6px 14px", font: "14px system-ui", color: "inherit", background: "transparent", border: "1px solid currentColor", borderRadius: 6, opacity: 0.8, cursor: "pointer" } }, (ZH ? ` + strconv.Quote("刷新页面") + ` : ` + strconv.Quote("Reload page") + `)),
    h("a", { href: "/rescue", onClick: function (ev) { if (window.__gerdrRescue) { ev.preventDefault(); window.__gerdrRescue.open(); } }, style: { fontFamily: "system-ui", fontSize: 14, color: "#7aa2f7" } }, (ZH ? ` + strconv.Quote("打开急救面板，叫 agent 来修 →") + ` : ` + strconv.Quote("Open the rescue panel and have an agent fix it →") + `)));
}
// A mounted panel reopens on the path it was last on (WorkView keeps it): one it no longer has goes to its home page
// instead of a 404 the person can't leave. Its own path is shown otherwise (window.location is the host page's).
function NotFound() {
  const loc = useLocation();
  if (MOUNT) return h(Navigate, { to: "/", replace: true });
  return h("div", { style: { padding: 24, font: "14px system-ui", opacity: 0.6 } }, "404 · " + loc.pathname);
}
function page(C) {
  return function Page() { return h(C, { params: useParams() }); };
}
// src/screen.tsx: out of sight, its regions portal onto the screen. Its own error boundary: an error there is reported
// (gerdr panel status) and drops only what it adds
class ScreenBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error: error }; }
  componentDidCatch(e) { report(e, "render"); }
  render() { return this.state.error ? null : this.props.children; }
}
function WithScreen() {
  return h(React.Fragment, null, h(Layout), h("div", { hidden: true, "data-screen": "" }, h(ScreenBoundary, null, h(Screen))));
}
// Scroll kept per page. A panel scrolls inside its own boxes, not the window, and its pages often draw nothing until
// their data is in, so react-router's ScrollRestoration (window only) never helps: back on a long list the person was
// at the top again and had to find their place (2026-12-15). Every scrolled element under the page's root is noted by
// its position in the tree, per path; going back (POP) or being sent somewhere by the host (a pane's back button, the
// host's back / forward: those carry gerdrBack) puts them back, retrying while the page is still loading.
function elPath(root, el) {
  const out = [];
  for (let n = el; n && n !== root; n = n.parentElement) {
    const up = n.parentElement;
    if (!up) return "";
    out.push(Array.prototype.indexOf.call(up.children, n) + n.tagName);
  }
  return out.reverse().join("/");
}
function elAt(root, path) {
  let n = root;
  for (const step of path.split("/")) {
    const i = parseInt(step, 10);
    n = n && n.children[i];
    if (!n || step !== i + n.tagName) return null;
  }
  return n;
}
function ScrollKeep(props) {
  const loc = useLocation();
  const how = useNavigationType();
  const mark = React.useRef(null);
  const where = React.useRef("");
  const stop = React.useRef(null);
  where.current = loc.pathname + loc.search;
  React.useEffect(function () {
    const root = mark.current && mark.current.parentElement;
    if (!root) return;
    function onScroll(e) {
      const el = e.target;
      if (!el || el === root || !el.parentElement || !root.contains(el)) return;
      const p = elPath(root, el);
      if (!p) return;
      let m = props.saved.get(where.current);
      if (!m) props.saved.set(where.current, (m = new Map()));
      m.set(p, el.scrollTop);
    }
    root.addEventListener("scroll", onScroll, true);
    return function () { root.removeEventListener("scroll", onScroll, true); };
  }, []);
  React.useLayoutEffect(function () {
    if (stop.current) stop.current();
    const root = mark.current && mark.current.parentElement;
    const back = how === "POP" || (loc.state && loc.state.gerdrBack);
    const m = back && root && props.saved.get(where.current);
    if (!m || !m.size) return;
    // A copy: the page drawing from empty fires scrolls (at 0) that would overwrite what is being put back
    let left = Array.from(m.entries());
    const until = Date.now() + 2000;
    let frame = 0;
    function done() {
      cancelAnimationFrame(frame);
      root.removeEventListener("wheel", done, true);
      root.removeEventListener("touchstart", done, true);
      root.removeEventListener("keydown", done, true);
      root.removeEventListener("pointerdown", done, true);
      stop.current = null;
    }
    function tick() {
      left = left.filter(function (it) {
        const el = elAt(root, it[0]);
        if (!el) return true;
        el.scrollTop = it[1];
        return Math.abs(el.scrollTop - it[1]) > 1;
      });
      if (left.length && Date.now() < until) frame = requestAnimationFrame(tick);
      else done();
    }
    // The person scrolling or clicking meanwhile wins
    root.addEventListener("wheel", done, true);
    root.addEventListener("touchstart", done, true);
    root.addEventListener("keydown", done, true);
    root.addEventListener("pointerdown", done, true);
    stop.current = done;
    tick();
  }, [loc.key]);
  React.useEffect(function () { return function () { if (stop.current) stop.current(); }; }, []);
  return h("span", { ref: mark, hidden: true });
}
const children = [
`)
	notFound := "NotFound"
	for i, r := range routes {
		if r.Path == "/" {
			fmt.Fprintf(&b, "  { index: true, Component: page(P%d) },\n", i)
			continue
		}
		fmt.Fprintf(&b, "  { path: %q, Component: page(P%d) },\n", strings.TrimPrefix(r.Path, "/"), i)
		if r.Path == "/404" {
			notFound = fmt.Sprintf("page(P%d)", i)
		}
	}
	if core != "" {
		b.WriteString("  { path: \"_user/*\", Component: function UserPage() { return h(UserView, { file: useParams()[\"*\"] || \"\" }); } },\n")
	}
	fmt.Fprintf(&b, "  { path: \"*\", Component: %s },\n", notFound)
	b.WriteString(`];

export function createApp(opts) {
  const saved = new Map();
  const Top = Screen ? WithScreen : Layout;
  function Root() { return h(React.Fragment, null, h(Top), h(ScrollKeep, { saved: saved })); }
  const routes = [{ path: "/", Component: Root, ErrorBoundary: RouteError, children: children }];
  if (MOUNT) {
    opts = opts || {};
    const router = createMemoryRouter(routes, { initialEntries: [opts.path || "/"] });
    // historyAction: a page's navigate(…, { replace: true }) is "REPLACE", which the host's back / forward replaces
    // instead of adding a step (ui/src/lib/actions/nav.ts), as a browser's history does
    if (opts.onNavigate) router.subscribe(function (s) { opts.onNavigate(s.location.pathname + s.location.search + s.location.hash, s.historyAction === "REPLACE"); });
    // The host can send the page somewhere (a pane's back button, its entry clicked again: WorkView MountRoot)
    // Where the host sends it is a step back or forward (or home), so the page there gets its scroll back (ScrollKeep)
    if (opts.onRouter) {
      const host = Object.create(router);
      host.navigate = function (to, o) { return router.navigate(to, Object.assign({}, o, { state: { gerdrBack: true } })); };
      opts.onRouter(host);
    }
    return h(RouterProvider, { router: router });
  }
  const router = createBrowserRouter(routes, BASENAME);
  return h(RouterProvider, { router: router });
}
`)
	opts := "undefined"
	if base != "" {
		opts = fmt.Sprintf("{ basename: %q }", base)
	}
	out := strings.Replace(b.String(), "BASENAME", opts, 1)
	out = strings.ReplaceAll(out, "MOUNT", strconv.FormatBool(mount))
	if mount {
		out = strings.ReplaceAll(out, "__GERDR_ROUTE_ERRORS__", "__GERDR_MOUNT_ERRORS__")
	}
	return out
}

func formatMessage(m api.Message) string {
	if m.Location == nil {
		return m.Text
	}
	l := m.Location
	return fmt.Sprintf("%s:%d:%d: %s\n    %s", l.File, l.Line, l.Column, m.Text, strings.TrimSpace(l.LineText))
}
