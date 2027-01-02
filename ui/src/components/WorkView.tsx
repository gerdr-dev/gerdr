import { ArrowDownRight, Check, ChevronDown, Code2, History, MessageSquarePlus, RotateCw, Settings, X } from "lucide-react";
import { DrawerButton } from "./DrawerButton";
import { nativeTitleBar } from "@/lib/native";
import { createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { PortalContext } from "@/core/portal";
import { PanelKeyContext, PanelPaneContext, setPanelShown, type PanelPlace } from "@/core/visible";
import { setPhoneBarSlot, usePhoneBarFilled } from "@/core/phoneBar";
import { useClearBadge } from "@/lib/badges";
import { peekUnlessBeside } from "@/lib/compose";
import { AgentIcon, StatusDot, dotStatus } from "@/components/AgentIcon";
import { COL_EDGE, startColResize } from "@/components/SidebarChrome";
import { ChatView } from "@/components/chat/ChatView";
import { PanelBrowser, PanelBrowserButton, usePanelBrowserClosed } from "@/core/SessionBrowser";
import { focusPane, useBrowserTabs } from "@/lib/actions";
import { cardOf } from "@/components/chat/ToolCard";
import type { GPart } from "@gerdr/chat";
import { PixelLoader } from "@/components/chat/PixelLoader";
import { LoadingScreen } from "@/components/LoadingScreen";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { locateSession, spaceList, type Layout } from "@/lib/layout";
import { usePhone } from "@/lib/phone";
import { inSight, useChatInHand } from "@/lib/chatInHand";
import { useWindowInFront } from "@/lib/front";
import { CODE, codeLayout, dropGuessedHost, get, markRead, set, useStore } from "@/lib/store";
import { syncWatch } from "@/lib/sync";
import { cn } from "@/lib/utils";
import { openInCode, useSessions } from "@/core/sessions";
import { SessionChat } from "@/core/SessionChat";
import { useDark } from "@/core/theme";
import { MOUNT_DRAWN, mountName, registerMount, useMount } from "@/lib/mounts";
import { dropPage, keepPage, pageBoxes, restorePage, takePage, type KeptPage } from "@/lib/keptPages";
import { askSecret, secretAsks } from "@/lib/workSecrets";
import { panelMessagePane } from "@/lib/panelMessages";
import { mountInfo } from "@/lib/mounts";
import { PanelButtons, panelList } from "@/components/PanelButtons";
import { panelOfKey, spaceOfKey } from "@/lib/work";
import { panelsChanged, usePanels } from "@/lib/panels";
import { askWorkAgent, ensureWorkSession, isEmptyChat, newWorkChat, openWorkChat, useWorkChats, useWorkProject, useWorkSession, workAgent } from "@/lib/work";
import { t } from "@/lib/i18n";
import { when } from "@/lib/when";

// Work mode: the user's own Work project on the left, one agent on the right.
//
// The left side is a whole React site of its own — <GERDR_DIR>/work/ui, served by gerdr under /work/ with
// no build step, exactly like gerdr's UI — so its menu, pages and styling are entirely the user's (or the
// Work agent's) to write. It runs in a same-origin frame: a broken page can't take gerdr down, and it
// talks to gerdr through postMessage (ask the agent, open settings) and /api/work/run (local functions).
// The Code / Work switch is gerdr's, outside the frame.

const WORK_PANE = "work"; // drafts / scroll position key prefix for the right-hand chat (it has no pane in the layout)

// The browser column's width: dragged by its left edge (asked for), kept per browser like the sidebar's
const CHAT_MIN = 320;
const CHAT_MAX = 900;
const clampChatW = (w: number) => Math.round(Math.min(CHAT_MAX, window.innerWidth * 0.7, Math.max(CHAT_MIN, w)));

// The pages this panel's agents opened (core/SessionBrowser.tsx PanelBrowser)
const BROWSER_W = 560;

function useColW(key: string, def: number) {
  const [w, setW] = useState(() => {
    try {
      const v = Number(localStorage.getItem(key));
      return v ? clampChatW(v) : def;
    } catch {
      return def;
    }
  });
  const save = (v: number) => {
    v = clampChatW(v);
    setW(v);
    try {
      localStorage.setItem(key, String(v));
    } catch {}
  };
  return [w, save] as const;
}

/** A column's left edge: drag to resize, double-click for the default. Same look as the sidebar's (SidebarEdge). */
function ColEdge({ width, onWidth, def }: { width: number; onWidth: (w: number) => void; def: number }) {
  const start = (e: React.PointerEvent) => startColResize(e, (dx) => onWidth(width - dx));
  return (
    <div
      className={cn("absolute top-0 -left-1 bottom-0 w-2 px-[3px] pointer-coarse:-left-3 pointer-coarse:w-6 pointer-coarse:px-[11px]", COL_EDGE)}
      onPointerDown={start}
      onDoubleClick={() => onWidth(def)}
      title={t("nav.dragResize")}
      style={{ WebkitAppRegion: "no-drag" } as any}
    />
  );
}

/**
 * The project's panels, Code among them, in the phone drawer's top row (SidebarChrome.tsx SidebarHeader); wider screens switch on the rail. The
 * active grid (the overview) isn't a view of its own here: the sidebar's 进行中 section opens it.
 */
export function ModeSwitch() {
  return (
    <div data-space-list={panelList("row")} className="relative flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5" style={{ WebkitAppRegion: "no-drag" } as any}>
      <PanelButtons
        size="row"
        className={(on) =>
          cn(
            "flex h-6 w-7 items-center justify-center rounded-md",
            "data-menu-open:ring-1 data-menu-open:ring-brand/60 data-menu-open:ring-inset", // whose the open long-press menu is
            // [&_svg]: a panel's line icon is muted on itself (AgentGlyph), the button's colour doesn't reach it (as in Rail.tsx SEG_ON)
            on ? "bg-background text-foreground shadow-sm [&_svg]:text-foreground" : "text-muted-foreground hover:text-foreground",
          )
        }
      />
    </div>
  );
}

// ---- the Work project (left) ----

/**
 * What sites written for the old shared left column get on load. Their menu is `w-(--gerdr-sidebar-w)` with room left
 * at its bottom for gerdr's settings row (`--gerdr-menu-bottom`), and their lib/gerdr.ts sets both from this message.
 * gerdr lays nothing over the site any more (the rail took its header and settings row), so: a fixed menu width and no
 * strip to leave free. New sites don't use either variable.
 */
const LEGACY_SIDEBAR = { type: "gerdr:sidebar", width: 224, bottom: 0 };

/**
 * Messages to the page's lib/gerdr.ts. The page used to be a frame; it is now part of this document (a mounted root),
 * where its window.parent is this window, so the bridge it was written for still works unchanged: both sides post to
 * and listen on the same window, and tell their messages apart by type. New pages call @gerdr/core instead.
 */
const toPage = (m: unknown) => window.postMessage(m, location.origin);

// Each mounted project's page, for WorkPeek to tell it what happened to the panel it asked for. They all listen on
// the one window now, and the bridge's messages name the session, so this is the same for every project.
const frameSend = new Map<string, (m: unknown) => void>();

const pathKey = (project: string) => `gerdr.workPath.${project}`;

/**
 * One project's Work UI as a React root of its own inside this page (internal/uisite/mounts.go compiles it into the
 * page's modules). Its own root, not a child of gerdr's tree: a page's render loop or crash stays in it, and it keeps
 * its router (a memory router: the address bar is gerdr's) and the path it was on (per project, in localStorage).
 * Rendered again only when its update couldn't be hot-replaced (useMount's seq).
 */
/**
 * A panel's page as a React root of its own. On its own page (WorkFrame) it remembers where it was per device; in a pane
 * or inside another page or a section (`pane`, core usePanelPane) it starts at `path` and reports moves to
 * `onNavigate`, and leaves alone what only its own page decides (whether it hosts Code, the phone bar's loading).
 * There its root outlives the place: unmounted (its tab no longer kept, its panel's panes off screen, moved), it is kept
 * out of the document and put back as it was when the place comes again (lib/keptPages).
 */
/** keep: false for a page shown only for a moment (the layout tray's preview): not kept, so it can't push out a page that is */
export function MountRoot({
  project,
  pane,
  path: at,
  onNavigate,
  keep = true,
}: {
  project: string;
  pane?: PanelPlace;
  path?: string;
  /** replace: the page replaced where it was (navigate(…, { replace: true })), not a step onward */
  onNavigate?: (path: string, replace?: boolean) => void;
  keep?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Read when the root is made, not followed: the page's own router moves it, and a new path must not remount it
  const start = useRef(at);
  start.current = at;
  const navigate = useRef(onNavigate);
  navigate.current = onNavigate;
  // The panel's overlays go in here (core usePortalContainer), so they're hidden with it when another panel or Code is shown
  const portal = useRef<HTMLDivElement>(null);
  const { info, seq } = useMount(project);
  const entry = useRef(info?.entry);
  entry.current = info?.entry;
  const [failed, setFailed] = useState("");
  // The loader stays until the page has drawn something: the module's import (seconds on a phone through the relay)
  // used to be an empty area under the bar, which looked broken (asked for)
  const [drawn, setDrawn] = useState(false);
  // ...but only once it has taken a moment: a page whose module is already loaded draws within a few frames, and the
  // loader flashing in for those made every switch between a panel's pages blink (the person, 2026-12-14: 每次切换页面
  // 都会出现「加载中」的过场，整体会闪一下)
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (drawn) return setSlow(false);
    const t = window.setTimeout(() => setSlow(true), 400);
    return () => window.clearTimeout(t);
  }, [drawn]);
  // The module didn't download (a phone on a bad network): tried again by itself a couple of times, then by the
  // person's button. Each try asks for the entry under a new address, so a failure the browser kept isn't reused.
  const [tries, setTries] = useState(0);
  const [netFail, setNetFail] = useState(false);
  const autoTries = useRef(0);
  const ok = !!info?.entry;
  // Unmounting, as opposed to the effect below running again (a new module, another try): only then is a pane's page
  // kept. Declared first, so its cleanup runs before that effect's.
  const unmounting = useRef(false);
  // Bumped to start the page again at `at` (below): a new root, the old one dropped, not kept
  const [reset, setReset] = useState(0);
  const navOf = useRef<KeptPage["nav"] | null>(null);
  // The page before a remount (a hot update that couldn't be swapped in place, e.g. ⌥ rewriting screen.tsx), left on
  // screen until the new module has loaded. Dropped first, the area was empty for the whole import and the panel's
  // blocks loaded one by one after it: the screen blinked several times for one change (the person, 2026-12-16).
  const prev = useRef<Pick<KeptPage, "root" | "off" | "el" | "portal"> | null>(null);
  const dropPrev = (now = false) => {
    const p = prev.current;
    if (!p) return;
    prev.current = null;
    if (!now) return dropPage(p);
    // At once, outside React's render: the old root's pages in blocks are kept here (lib/keptPages) for the new root,
    // rendered right after, to take back as they were instead of loading again
    p.off();
    p.root.unmount();
    p.el.remove();
    p.portal.remove();
  };
  useLayoutEffect(() => {
    unmounting.current = false;
    return () => {
      unmounting.current = true;
    };
  }, []);
  // A layout effect: a page put back (lib/keptPages) is in place, scrolled where it was, before the frame is painted
  useLayoutEffect(() => {
    const el = ref.current;
    const host = portal.current;
    const base = entry.current;
    if (!el || !host || !base) return dropPrev();
    const url = tries ? `${base}${base.includes("?") ? "&" : "?"}try=${tries}` : base;
    // A page outside its own screen is kept when its place unmounts, and put back here when the place comes again
    const key = pane && keep ? `${project}\n${pane.place}\n${pane.id}` : "";
    const back = key ? takePage(key, base) : undefined;
    const boxes = back ?? pageBoxes();
    let root: Root | null = back?.root ?? null;
    const nav: KeptPage["nav"] = back?.nav ?? {};
    navOf.current = nav;
    nav.current = (p, replace) => {
      nav.path = p;
      navigate.current?.(p, replace);
    };
    if (back) dropPrev();
    const handOver = !back && !!prev.current;
    const show = () => {
      el.appendChild(boxes.el);
      host.appendChild(boxes.portal);
    };
    if (back) restorePage(back, el, host);
    else if (!handOver) show();
    let dead = false;
    let guess = 0;
    setFailed("");
    setNetFail(false);
    // The page being replaced is still on screen: no loader over it
    setDrawn(handOver || boxes.el.childElementCount > 0);
    const seen = new MutationObserver(() => boxes.el.childElementCount > 0 && setDrawn(true));
    seen.observe(boxes.el, { childList: true });
    // A page that draws nothing at all still loses the loader, after a while
    const giveUp = setTimeout(() => setDrawn(true), 10_000);
    if (!back)
      (async () => {
        await registerMount(project);
        const app = await import(/* @vite-ignore */ url);
        if (dead) return;
        let path = "/";
        if (pane) nav.path = path = start.current || "/";
        else
          try {
            path = localStorage.getItem(pathKey(project)) || "/";
          } catch {}
        if (handOver) {
          dropPrev(true);
          show();
        }
        root = createRoot(boxes.el);
        // Loaded and drawn by now if it draws anything at once: a page that draws nothing here (an empty home page in a
        // pane) shows its empty area instead of the loader for the 10 seconds above
        window.setTimeout(() => !dead && setDrawn(true), 1500);
        // Remembered as hosting Code (store loadCodeHosts) but no CodeView once it has had time to mount: show its page.
        // Not from a pane: CodeView stays out there, so it would always look like a guess gone wrong
        if (!pane) guess = window.setTimeout(() => dropGuessedHost(project), 3000);
        const draw = () =>
          root!.render(
            createElement(
              PanelKeyContext.Provider,
              { value: project },
              createElement(
                PanelPaneContext.Provider,
                { value: pane ?? null },
                createElement(
                  PortalContext.Provider,
                  { value: boxes.portal },
                  app.createApp({
                    path,
                    // Its memory router, for sending it somewhere from outside (entries from older backends don't)
                    onRouter: (r: KeptPage["nav"]["router"]) => {
                      nav.router = r;
                    },
                    onNavigate: (p: string, replace?: boolean) => {
                      if (pane) return nav.current?.(p, replace);
                      try {
                        localStorage.setItem(pathKey(project), p);
                      } catch {}
                    },
                  }),
                ),
              ),
            ),
          );
        // Swapping pages: drawn in the same task the old one went, so no empty frame between them
        if (!handOver) draw();
        else {
          flushSync(draw);
          window.dispatchEvent(new CustomEvent(MOUNT_DRAWN, { detail: project }));
        }
      })().catch((e) => {
        if (dead) return;
        if (prev.current) {
          dropPrev();
          show();
        }
        const net = isNetFail(e);
        if (net && autoTries.current < 2) {
          autoTries.current++;
          guess = window.setTimeout(() => setTries((n) => n + 1), 1500 * autoTries.current);
          return;
        }
        setNetFail(net);
        setFailed(String(e?.stack ?? e));
        if (!pane) dropGuessedHost(project);
      });
    return () => {
      dead = true;
      seen.disconnect();
      clearTimeout(giveUp);
      clearTimeout(guess);
      if (unmounting.current) dropPrev();
      // Run again for a new module (not unmounting): this page stays on screen until the next one has loaded
      else if (root) {
        dropPrev();
        prev.current = { ...boxes, root };
        return;
      }
      if (root && key && unmounting.current)
        return keepPage(key, { ...boxes, root, project, entry: base, pane: pane?.place === "pane" ? pane.id : undefined, nav });
      if (root) dropPage({ ...boxes, root });
      else {
        boxes.off();
        boxes.el.remove();
        boxes.portal.remove();
      }
    };
  }, [project, seq, ok, tries, reset]);
  // A pane's page follows its pane's path when that changes from outside (its back button, its entry clicked again):
  // its router goes there, or, with an entry that doesn't hand its router over, the page starts again at it. A path the
  // page reported itself is where it already is.
  const inPane = !!pane;
  useEffect(() => {
    const nav = navOf.current;
    if (!inPane || !at || !nav || nav.path === undefined || nav.path === at) return;
    if (nav.router) nav.router.navigate(at);
    else setReset((n) => n + 1);
  }, [at, inPane]);
  const error = info?.error || failed;
  useEffect(() => {
    if (error && !pane) dropGuessedHost(project);
  }, [error, project, pane]);
  const loading = !error && !drawn;
  useEffect(() => {
    if (pane) return;
    setPageLoading(project, loading);
    return () => setPageLoading(project, false);
  }, [project, loading, pane]);
  const manual = useRef(0);
  const retry = useCallback(() => {
    // A second failed try by hand: the failure may be a module the entry imports, which the browser can keep for this
    // document; reloading the whole page is what surely fetches everything again
    if (manual.current++ > 0) return location.reload();
    autoTries.current = 2;
    setTries((n) => n + 1);
  }, []);
  // Back online: try again without being asked
  useEffect(() => {
    if (!netFail) return;
    const f = () => setTries((n) => n + 1);
    window.addEventListener("online", f);
    return () => window.removeEventListener("online", f);
  }, [netFail]);
  return (
    // transform: the containing block of the panel's fixed overlays (its drawers, dialogs), so they cover the panel's
    // own area and not the agent / browser columns beside it (asked for: a task's drawer hid the browser column, and
    // over the App's real page it pushed the page aside). Coordinates from pointer events need the area's offset.
    // clip, not hidden: a hidden box is still a scroll container, and with the drawers' containing block here the
    // browser scrolled it sideways to reveal one focused while still sliding in off the right edge (the board jumped
    // left and slid back as the drawer came in)
    // Not in a sidebar block (core usePanelPane place "side"): a dialog the page opens there is for the whole window, and
    // held to the block it was a few px of a form, cut off at the block's edge.
    // In a block it is on its column's colour (the list's, the right column's), as a block of the panel's own list is:
    // the page background (this class, and the panel's `body` rule, scoped to this box) laid a lighter layer over the
    // sidebar (the person, 2026-12-11: "有一层灰底"). Inline, so it wins over whatever a panel's stylesheet says
    <div
      className={cn("relative size-full overflow-clip", pane?.place !== "side" && "bg-background")}
      style={pane?.place === "side" ? { background: "transparent" } : { transform: "translateZ(0)" }}
      {...{ [MOUNT_ATTR]: mountName(project) }}
    >
      <div ref={ref} className={cn("size-full", error && "hidden")} />
      <div ref={portal} />
      {error && <MountError project={project} error={error} net={netFail && !info?.error} onRetry={retry} />}
      {!error && !drawn && slow && <LoadingScreen inline text={t("common.loading")} />}
    </div>
  );
}

/**
 * The panel pages still loading (MountRoot's loader up), for the phone's bar to stay out of the way meanwhile: its
 * 页面 / 助手 switch is gone the moment a panel that hosts Code has loaded, so showing it first only made the screen
 * change twice (asked for).
 */
const loadingPages = new Set<string>();
const loadingSubs = new Set<() => void>();
function setPageLoading(project: string, on: boolean) {
  if (on === loadingPages.has(project)) return;
  if (on) loadingPages.add(project);
  else loadingPages.delete(project);
  for (const f of loadingSubs) f();
}
export function usePageLoading(project: string): boolean {
  return useSyncExternalStore(
    (f) => (loadingSubs.add(f), () => void loadingSubs.delete(f)),
    () => loadingPages.has(project),
  );
}

const MOUNT_ATTR = "data-gerdr-mount"; // uisite.MountAttr: the page's scoped CSS matches it

/** A dynamic import that failed to download, as Chrome / Firefox / Safari word it: the network, not the page's code. */
const isNetFail = (e: unknown) =>
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Load failed/i.test(
    String((e as Error)?.message ?? e),
  );

/**
 * The page doesn't build (or threw while starting): the error in its own area, with the agent a click away. Didn't
 * download (net): no agent to ask, the way out is loading it again.
 */
function MountError({ project, error, net, onRetry }: { project: string; error: string; net: boolean; onRetry: () => void }) {
  return (
    <div className="size-full overflow-auto p-6">
      <div className="mb-3 text-[13px] text-muted-foreground">{t(net ? "workView.pageNetFail" : "workView.pageBroken")}</div>
      <pre className="font-mono text-[12px] leading-relaxed break-all whitespace-pre-wrap text-bad">{error}</pre>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" variant={net ? "default" : "outline"} onClick={onRetry}>
          <RotateCw className="size-3.5" />
          {t("workView.reload")}
        </Button>
        {!net && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              askWorkAgent(t("workView.fixPagePrompt", { error: error.slice(0, 4000) }), project).then(
                (session) => (peekUnlessBeside(project, session), toast.success(t("workView.handedOff"))),
                (e) => toast.error(e.message),
              )
            }
          >
            {t("workView.askFix")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** One project's Work UI, the whole space between the rail and the chat (WorkFrames keeps one per opened project). */
function WorkFrame({ project, active, onShowChat }: { project: string; active: boolean; onShowChat?: () => void }) {
  const dark = useDark();
  useEffect(() => {
    frameSend.set(project, toPage);
    return () => void frameSend.delete(project);
  }, [project]);
  useEffect(() => toPage({ type: "gerdr:theme", dark }), [dark]);
  // core usePanelVisible: the page knows when it's off screen (and can stop polling)
  useEffect(() => setPanelShown(project, active), [project, active]);
  useClearBadge(project, active); // the user is looking at it: its rail badge has done its job
  useEffect(() => {
    // Every mounted page posts on this window: only the one on screen is the one the user is using
    if (!active) return;
    const f = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== window) return;
      const m = e.data ?? {};
      // Another panel's (its page in a pane beside this one's list), or this panel's own page in a pane: not this page's
      if ((typeof m.project === "string" && m.project !== project) || panelMessagePane(m)) return;
      if (m.type === "gerdr:ready") {
        toPage({ type: "gerdr:theme", dark: document.documentElement.classList.contains("dark") });
        toPage(LEGACY_SIDEBAR);
      } else if (m.type === "gerdr:ask" && typeof m.text === "string") {
        // With a request id the page shows its own notice: answer it with the conversation (or the error) instead of a toast
        const rid = m.id;
        askWorkAgent(m.text, project).then(
          (session) => (
            peekUnlessBeside(project, session),
            rid != null ? toPage({ type: "gerdr:asked", id: rid, session }) : toast.success(t("workView.handedOff"))
          ),
          (err) => {
            const error = err.message ?? String(err);
            if (rid != null) toPage({ type: "gerdr:asked", id: rid, error });
            else toast.error(error);
          },
        );
      } else if (m.type === "gerdr:openChat" && typeof m.session === "string") {
        openWorkChat(m.session);
        peekUnlessBeside(project, m.session);
        onShowChat?.();
      } else if (m.type === "gerdr:showSession" && typeof m.session === "string") {
        // Over the page, not in Code: the user answers a worker (with images / files) without leaving the board.
        // Asked again for the one already shown: the page updating its line / buttons (the task moved on).
        const actions = Array.isArray(m.actions)
          ? m.actions
              .filter((a: any) => a && typeof a.id === "string" && typeof a.label === "string")
              .map((a: any) => ({
                id: a.id,
                label: a.label,
                kind: a.kind === "primary" || a.kind === "danger" ? a.kind : undefined,
                confirm: typeof a.confirm === "string" ? a.confirm : undefined,
                jump: typeof a.jump === "string" ? a.jump : undefined,
              }))
          : undefined;
        const items = Array.isArray(m.items)
          ? m.items
              .filter((x: any) => x && typeof x.text === "string")
              .map((x: any) => ({
                text: x.text,
                jump: typeof x.jump === "string" ? x.jump : undefined,
                action: typeof x.action === "string" ? x.action : undefined,
              }))
          : undefined;
        set({ workPeek: { id: m.session, project, label: typeof m.label === "string" ? m.label : undefined, actions, items } });
      } else if (m.type === "gerdr:escape") {
        // An Esc the page didn't use (its bridge forwards them): closes the panel over it, like a drawer
        if (useStore.getState().workPeek?.project === project) set({ workPeek: null });
      } else if (m.type === "gerdr:hideSession") {
        if (useStore.getState().workPeek?.project === project) set({ workPeek: null });
      } else if (m.type === "gerdr:openSession" && typeof m.session === "string") {
        // A conversation a local function started (ctx.sessions) lives in Code, not in this chat: go to its pane
        openInCode(m.session);
      } else if (m.type === "gerdr:settings") set({ dialog: { kind: "settings", tab: typeof m.tab === "string" ? m.tab : undefined } });
      else if (m.type === "gerdr:secret" && typeof m.name === "string") {
        // Typed into gerdr's own dialog: the value goes straight to secrets.json and never passes through the page
        const id = m.id;
        askSecret(m.name, { label: typeof m.label === "string" ? m.label : "", note: typeof m.note === "string" ? m.note : "" }).then(
          (saved) => toPage({ type: "gerdr:secretDone", id, saved }),
          (e) => toPage({ type: "gerdr:secretDone", id, saved: false, error: e.message }),
        );
      }
    };
    window.addEventListener("message", f);
    return () => window.removeEventListener("message", f);
  }, [project, active, onShowChat]);
  return <MountRoot project={project} />;
}

/** The secret a page asked for (lib/workSecrets.ts): one password field, saved as a ctx.secrets key. */
function SecretPrompt() {
  const ask = useSyncExternalStore(secretAsks.subscribe, secretAsks.current);
  const [value, setValue] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setValue("");
    setErr("");
  }, [ask]);
  const bad = !!ask && (!ask.name || /[\s/]/.test(ask.name));
  const save = async () => {
    if (!ask || !value || bad) return;
    setBusy(true);
    try {
      await api.setWorkSecret(ask.name, value);
      ask.done(true);
    } catch (e: any) {
      setErr(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && ask?.done(false)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ask?.label || t("workView.secretTitle")}</DialogTitle>
          <DialogDescription>{t("workView.secretDesc", { name: ask?.name ?? "" })}</DialogDescription>
        </DialogHeader>
        {ask?.note && <div className="whitespace-pre-wrap text-[12px] text-muted-foreground">{ask.note}</div>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Input type="password" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} disabled={bad} />
        </form>
        {(err || bad) && <div className="text-[12px] text-bad">{bad ? t("workView.secretBadName", { name: ask?.name ?? "" }) : err}</div>}
        <DialogFooter>
          <Button variant="outline" onClick={() => ask?.done(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={!value || busy || bad}>
            {t("workView.secretSave")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Every project's Work UI opened in this page, the current one shown: switching projects only hides it, so coming back
 * finds the page as it was. A panel's UI is first rendered when it's picked (Code is one: its page draws Code's own),
 * and dropped when the project is closed.
 */
function WorkFrames({ onShowChat }: { onShowChat?: () => void }) {
  const project = useWorkProject();
  // The projects from Code's layout, not s.layout: on screen that is the hosting panel's own (lib/hostView.ts), which
  // holds only its project's workspaces, so every other project looked closed and its page was dropped — switching back
  // to it then loaded it again, a blank frame with a loader before its CodeView took over (reported: my → lb)
  const spaces = useStore((s) => codeLayout(s).spaces);
  const workspaces = useStore((s) => codeLayout(s).workspaces);
  const [kept, setKept] = useState<string[]>([]);
  const live = new Set(spaceList({ spaces, workspaces } as Layout).map((s) => s.id));
  const list = kept.filter((p) => live.has(spaceOfKey(p)) && (!panelOfKey(p) || mountInfo(p)));
  if (!list.includes(project)) list.push(project);
  const key = list.join("\n");
  useEffect(() => {
    setKept((k) => (k.join("\n") === key ? k : key.split("\n").filter(Boolean)));
  }, [key]);
  return (
    <div className="relative size-full">
      {list.map((p) => (
        <div key={p} className={cn("absolute inset-0", p !== project && "pointer-events-none invisible")} aria-hidden={p !== project}>
          <WorkFrame project={p} active={p === project} onShowChat={onShowChat} />
        </div>
      ))}
      <WorkPeek />
      <SecretPrompt />
    </div>
  );
}

/**
 * The conversation the page asked to show (showSession): a panel over the right of the site with the whole chat, so
 * answering a worker takes images and files like anywhere else. Its own pane id: the draft is separate from the one in
 * the session's real pane.
 */
function WorkPeek() {
  const peek = useStore((s) => s.workPeek);
  const id = peek?.id;
  const session = useStore((s) => (s.workPeek ? s.sessions[s.workPeek.id] : undefined));
  const ready = useStore((s) => s.ready);
  const [armed, setArmed] = useState("");
  // A button with jump scrolls the chat to that card (ToolCard ref) instead of telling the page
  const [focus, setFocus] = useState<{ match: (p: GPart) => boolean; seq: number }>();
  const project = peek?.project;
  useEffect(() => {
    syncWatch();
    setArmed("");
    // However it goes away (the close button, ⌘W in runAction, the page showing another one): tell the page
    if (id && project) return () => frameSend.get(project)?.({ type: "gerdr:sessionHidden", session: id });
  }, [id, project]);
  if (!peek || !id) return null;
  const tell = (m: Record<string, unknown>) => frameSend.get(peek.project)?.({ ...m, session: id });
  const close = () => set({ workPeek: null });
  return (
    <>
      {/* A drawer: a click anywhere outside it closes it. */}
      <div className="absolute inset-0 z-20 bg-black/20" onClick={close} aria-hidden />
      <PeekEsc onEsc={close} />
      <aside className="absolute inset-y-0 right-0 z-30 flex w-[min(640px,100%)] flex-col border-l bg-background shadow-xl" aria-label={session?.title || id}>
        <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
          {session && <StatusDot status={dotStatus(session)} />}
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{session?.title || id}</span>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            title={t("workView.peekInCode")}
            onClick={() => {
              close();
              openInCode(id);
            }}
          >
            <Code2 className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" className="size-7" title={t("common.close")} onClick={close}>
            <X className="size-4" />
          </Button>
        </div>
        {(peek.label || peek.actions?.length || peek.items?.length) && (
          <div className="shrink-0 space-y-1 border-b bg-muted/40 px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {/* Wraps (up to 4 lines): a short line about the conversation; what's waiting goes in items below */}
              {peek.label && (
                <span className="line-clamp-4 min-w-0 flex-1 text-[12px] whitespace-pre-wrap text-muted-foreground" title={peek.label}>
                  {peek.label}
                </span>
              )}
              <div className="ml-auto flex max-w-full flex-wrap justify-end gap-1.5">
                {peek.actions?.map((a) => (
                  <Button
                    key={a.id}
                    size="sm"
                    variant={a.kind === "primary" ? "default" : "ghost"}
                    title={a.label}
                    // A page may name what a button does in full ("决定 t21：…"): capped, the end fades (index.css truncate)
                    className={cn("h-7 max-w-[20rem] min-w-0 text-[12px]", (a.kind === "danger" || armed === a.id) && "text-bad hover:text-bad")}
                    onClick={() => {
                      if (a.jump) {
                        const ref = a.jump;
                        return setFocus((f) => ({ match: (p) => cardOf(p)?.ref === ref, seq: (f?.seq ?? 0) + 1 }));
                      }
                      // A confirm text: first click arms it (the label becomes the question), the second does it
                      if (a.confirm && armed !== a.id) return setArmed(a.id);
                      setArmed("");
                      tell({ type: "gerdr:sessionAction", action: a.id });
                    }}
                  >
                    <span className="min-w-0 truncate">{armed === a.id ? a.confirm : a.label}</span>
                  </Button>
                ))}
              </div>
            </div>
            {/* One line per thing waiting on the user: text that fades at the end, a jump icon; the whole row is the target */}
            {peek.items?.map((it, n) => (
              <button
                key={n}
                title={it.text}
                onClick={() => {
                  if (it.jump) {
                    const ref = it.jump;
                    return setFocus((f) => ({ match: (p) => cardOf(p)?.ref === ref, seq: (f?.seq ?? 0) + 1 }));
                  }
                  if (it.action) tell({ type: "gerdr:sessionAction", action: it.action });
                }}
                className="flex w-full items-center gap-2 rounded-md border-l-2 border-l-warn bg-warn/5 py-1.5 pr-1.5 pl-2 text-left text-[12px] hover:bg-warn/10"
              >
                <span className="min-w-0 flex-1 truncate">{it.text}</span>
                <ArrowDownRight className="size-3.5 shrink-0 text-warn" />
              </button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1" data-composer-scope>
          {session ? (
            <ChatView key={id} session={session} paneId={`work-peek:${id}`} focused focus={focus} />
          ) : (
            <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">
              {ready ? t("workView.peekGone") : <PixelLoader className="size-4" />}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}

/**
 * Esc closes the panel, unless something in it took the key first: the composer stopping a running agent, its @ menu,
 * a focused image, a dialog (they preventDefault / stopPropagation). Esc pressed in the page comes as gerdr:escape.
 */
function PeekEsc({ onEsc }: { onEsc: () => void }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || useStore.getState().dialog) return;
      onEsc();
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [onEsc]);
  return null;
}

// ---- the agent on the right ----

function WorkChat() {
  const project = useWorkProject();
  const id = useWorkSession();
  const session = useStore((s) => (id ? s.sessions[id] : undefined));
  const ready = useStore((s) => s.ready);
  const [err, setErr] = useState("");
  useEffect(() => {
    syncWatch();
  }, [id]);
  useEffect(() => {
    if (ready && !session) ensureWorkSession().catch((e) => setErr(e.message ?? String(e)));
  }, [ready, session]);
  const box = useRef<HTMLDivElement>(null);
  const inHand = useChatInHand(box);
  const front = useWindowInFront();
  const unread = useStore((s) => !!(id && s.unread[id]));
  useEffect(() => {
    if (id && inHand && front && unread && inSight(box.current)) markRead(id);
  }, [id, inHand, front, unread]);
  if (session)
    return (
      <div ref={box} className="h-full min-h-0">
        <ChatView key={session.id} session={session} paneId={`${WORK_PANE}:${project}`} focused={false} />
      </div>
    );
  return (
    <div className="flex h-full items-center justify-center gap-2 p-6 text-center text-[12px] text-muted-foreground">
      {err ? (
        <div className="space-y-2">
          <div className="text-bad">{t("workView.openFailed", { error: err })}</div>
          <Button size="sm" variant="outline" onClick={() => (setErr(""), ensureWorkSession().catch((e) => setErr(e.message)))}>
            {t("common.retry")}
          </Button>
        </div>
      ) : (
        <>
          <PixelLoader className="size-4" /> {t("workView.opening")}
        </>
      )}
    </div>
  );
}

/**
 * A panel's assistant (its Work agent, the column beside its page on its own screen) shown somewhere else: beside its
 * page in a pane (PanelView.assistant), or as an Assistant section (core sections.tsx). The same conversations and header (history,
 * new chat, which agent), of panel `project` rather than the one on screen. Why: a screen of several panels shows other
 * panels' pages, and their agents were out of reach without switching to the panel (the person, 2026-12-09: asking the
 * 内容 agent to change something from the Superagent's screen).
 */
export function PanelAssistant({ project, onHide, bare }: { project: string; onHide?: () => void; bare?: boolean }) {
  const id = useWorkSession(project);
  const has = useStore((s) => !!id && !!s.sessions[id]);
  const ready = useStore((s) => s.ready);
  const [err, setErr] = useState("");
  const open = useCallback(() => {
    setErr("");
    ensureWorkSession(project).catch((e) => setErr(e.message ?? String(e)));
  }, [project]);
  useEffect(() => {
    if (ready && !has) open();
  }, [ready, has, open]);
  return (
    <div className="flex size-full min-h-0 flex-col">
      {!bare && <ChatHeader project={project} onHide={onHide} inPage />}
      <div className="min-h-0 flex-1" data-composer-scope>
        {has ? (
          <SessionChat id={id!} />
        ) : (
          <div className="flex h-full items-center justify-center gap-2 p-6 text-center text-[12px] text-muted-foreground">
            {err ? (
              <div className="space-y-2">
                <div className="text-bad">{t("workView.openFailed", { error: err })}</div>
                <Button size="sm" variant="outline" onClick={open}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : (
              <>
                <PixelLoader className="size-4" /> {t("workView.opening")}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// The one way every list writes when (lib/when.ts)
function ago(iso: string) {
  return when(iso);
}

/** A project with no panel at all: add one, or bring its own Work back. */
function NoPanels({ space, ownRemoved }: { space: string; ownRemoved: boolean }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-6 text-center">
      <div className="text-[13px] text-muted-foreground">{t("workView.noPanels")}</div>
      <div className="flex gap-2">
        {ownRemoved && (
          <Button variant="outline" size="sm" onClick={() => api.restoreWork(space).then(panelsChanged, (e) => toast.error(e.message))}>
            {t("panelSettings.restore")}
          </Button>
        )}
        <Button size="sm" onClick={() => set({ dialog: { kind: "workSource", project: space, action: "install" } })}>
          {t("workSource.add")}
        </Button>
      </div>
    </div>
  );
}

const chatTitle = (s?: string) => (s && s !== "Work" ? s : t("workView.newChat"));

/** The history of a panel's agent conversations, as a menu on the current one's title. */
function ChatHistory({ project }: { project: string }) {
  const current = useWorkSession(project);
  const cur = useWorkChats(project).find((c) => c.id === current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 min-w-0 gap-1.5 px-2 text-[12px]"
          title={t("workView.history")}
          style={{ WebkitAppRegion: "no-drag" } as any}
        >
          {cur ? <AgentIcon agent={cur.agent} className="size-3.5 shrink-0" /> : <History className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate">{chatTitle(cur?.title)}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 w-72 overflow-y-auto">
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">{t("workView.history")}</DropdownMenuLabel>
        <HistoryItems project={project} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function HistoryItems({ project }: { project: string }) {
  const all = useWorkChats(project);
  const current = useWorkSession(project);
  const unread = useStore((s) => s.unread);
  // Untouched conversations would all read "新对话" with nothing to tell them apart; the current one stays so it's marked
  const chats = all.filter((c) => c.id === current || !isEmptyChat(c));
  // Open in a pane already: there, not a second copy beside it
  const pick = (id: string) => {
    const at = locateSession(get().layout, id);
    if (at) focusPane(at.pane.id);
    else openWorkChat(id, project);
  };
  if (!chats.length) return <DropdownMenuItem disabled>{t("workView.noChats")}</DropdownMenuItem>;
  return chats.map((c) => (
    <DropdownMenuItem key={c.id} onClick={() => pick(c.id)}>
      <AgentIcon agent={c.agent} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{chatTitle(c.title)}</span>
      <span className="shrink-0 text-[11px] text-muted-foreground">{ago(new Date(c.updatedAt).toISOString())}</span>
      {/* the current one is the chat below, its status is in plain sight: the slot marks it instead */}
      {c.id === current ? <Check className="size-3.5 shrink-0 text-muted-foreground" /> : <StatusDot status={c.status} unread={!!unread[c.id]} />}
    </DropdownMenuItem>
  ));
}

/** Start a conversation with panel `project`'s agent: with `agent` (then the default), else the default one. */
function useFreshChat(project: string) {
  const current = useWorkSession(project);
  const agents = useStore((s) => s.agents);
  useStore((s) => s.config.workAgents); // re-render when the default changes
  const defaultId = workAgent(project);
  return {
    agents,
    defaultId,
    defaultName: agents.find((a) => a.id === defaultId)?.name ?? defaultId,
    // Kept the current, still-empty chat (newWorkChat): say so, or the button looks like it did nothing
    fresh: (agent?: string) =>
      newWorkChat(agent, project).then(
        (id) => id === current && toast.message(t("workView.alreadyNew")),
        (e) => toast.error(e.message),
      ),
  };
}

function AgentItems({ project }: { project: string }) {
  const { agents, defaultId, fresh } = useFreshChat(project);
  return (
    <>
      {agents.map((a) => (
        <DropdownMenuItem key={a.id} disabled={!a.available} title={a.available ? undefined : a.error} onClick={() => fresh(a.id)}>
          <AgentIcon agent={a.id} className="size-3.5" />
          <span className="flex-1">{a.name}</span>
          {!a.available ? (
            <span className="text-[11px] text-muted-foreground">{t("workView.unavailable")}</span>
          ) : (
            a.id === defaultId && <span className="text-[11px] text-muted-foreground">{t("common.default")}</span>
          )}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => set({ dialog: { kind: "settings", tab: "agents" } })}>
        <Settings /> {t("workView.configureAgents")}
      </DropdownMenuItem>
    </>
  );
}

/** A new conversation: the main half with the agent it names, the arrow with another (then the default). */
function NewChat({ project }: { project: string }) {
  const { defaultName, fresh } = useFreshChat(project);
  return (
    <div className="flex items-center" style={{ WebkitAppRegion: "no-drag" } as any}>
      {/* Touch: bigger targets (the header is h-10, so up to 36px fits) */}
      <Button
        variant="ghost"
        size="icon"
        className="size-7 rounded-r-none pointer-coarse:size-9"
        title={t("workView.newChatWith", { name: defaultName })}
        aria-label={t("workView.newChat")}
        onClick={() => fresh()}
      >
        <MessageSquarePlus className="size-3.5 pointer-coarse:size-4" />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-4 rounded-l-none text-muted-foreground pointer-coarse:h-9 pointer-coarse:w-6"
            title={t("workView.newChatOtherAgent")}
          >
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">{t("workView.startNewChat")}</DropdownMenuLabel>
          <AgentItems project={project} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * What an Assistant piece's header has for a panel's Work agent (core sections.tsx): a new conversation as a button, the
 * rest under the header's ⋯, where the Superagent's secretary (a page) has its own. One row of buttons whoever the
 * assistant is: with four of them here, it read as another kind of thing beside the secretary's ⋯, and as one lump
 * (the person, 2026-12-22: "我们需要统一下面板助手的操作").
 */
export function AssistantNewChat({ project, className }: { project: string; className?: string }) {
  const { defaultName, fresh } = useFreshChat(project);
  return (
    <button
      type="button"
      className={className}
      title={t("workView.newChatWith", { name: defaultName })}
      aria-label={t("workView.newChat")}
      onClick={() => fresh()}
    >
      <MessageSquarePlus className="size-3.5" />
    </button>
  );
}

export function AssistantMenu({ project }: { project: string }) {
  return (
    <>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <History /> {t("workView.history")}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="max-h-96 w-72 overflow-y-auto">
          <HistoryItems project={project} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <MessageSquarePlus /> {t("workView.newChatOtherAgent")}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-64">
          <AgentItems project={project} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  );
}

/**
 * The chat column's header. Two separate jobs, kept apart so neither looks like the other: the title is the history
 * (switch to an earlier conversation), the split button on the right starts a new one — its main half with the
 * agent it names, its arrow with another (which then becomes the default for this project's next ones).
 */
function ChatHeader({
  onHide,
  project: of,
  inPage = false,
}: {
  onHide?: () => void;
  /** whose assistant (PanelAssistant); unset, the panel on screen */
  project?: string;
  /** drawn inside a pane (PanelAssistant): lower, and not a handle that drags the window */
  inPage?: boolean;
}) {
  const shown = useWorkProject();
  const project = of ?? shown;
  const noDrag = { WebkitAppRegion: "no-drag" } as any;
  return (
    <div
      className={cn("flex shrink-0 items-center gap-1 border-b px-2", inPage ? "h-8" : "h-10")}
      style={inPage ? undefined : ({ WebkitAppRegion: "drag" } as any)}
    >
      <ChatHistory project={project} />
      <div className="flex-1" />
      <NewChat project={project} />
      {onHide && (
        <Button
          variant="ghost"
          size="icon"
          className="size-7 pointer-coarse:size-9"
          title={t("workView.hideChat")}
          aria-label={t("workView.hideChat")}
          onClick={onHide}
          style={noDrag}
        >
          <X className="size-3.5 pointer-coarse:size-4" />
        </Button>
      )}
    </div>
  );
}

/** A folded browser column beside a panel: its button in a strip of its own. */
function BrowserStrip({ panel, sessions }: { panel: string; sessions: Set<string> }) {
  if (!usePanelBrowserClosed(panel, sessions)) return null;
  return (
    <div className="flex w-10 shrink-0 flex-col items-center border-l">
      <div className="flex h-10 shrink-0 items-center">
        <PanelBrowserButton panel={panel} sessions={sessions} />
      </div>
    </div>
  );
}

/**
 * The desktop App has no system title bar, and its traffic lights reach past the rail over the panel's top-left
 * (lib/native.ts nativeTitleBar). A panel's page is its own, so by default it gets a strip of their height above it
 * and nothing of it changes. A panel that lays out its own header for them says "titleBar": true in its ui.json; it
 * then reaches the window's top and uses --titlebar-h / --titlebar-inset and -webkit-app-region: drag itself
 * (no-drag on what it draws there, sheets included: a drag region takes the clicks over anything above it).
 */
export function WorkView() {
  const project = useWorkProject();
  const { info } = useMount(project);
  const phone = usePhone();
  const strip = !!nativeTitleBar() && !phone && info?.config?.titleBar !== true;
  if (!strip) return <WorkViewBody />;
  return (
    <div className="flex h-full flex-col">
      {/* Drags the window (double click zooms). Electron's drag regions win over whatever is drawn above them, so the
          panel's own overlays must stay off it: they start below it (the transform below). */}
      <div className="h-(--titlebar-h) shrink-0 border-b bg-sidebar" style={{ WebkitAppRegion: "drag" } as React.CSSProperties} />
      {/* transform: the containing block of the panel's fixed overlays (sheets, drawers), so they start below the
          strip instead of at the window's top */}
      <div className="relative min-h-0 flex-1" style={{ transform: "translateZ(0)" }}>
        <WorkViewBody />
      </div>
    </div>
  );
}

function WorkViewBody() {
  const phone = usePhone();
  // A page that draws its own chats (ui.json "chat": false) gets the whole width; the Work agent is still one call away
  const project = useWorkProject();
  const { info } = useMount(project);
  const ownChat = info?.config?.chat === false;
  const space = spaceOfKey(project);
  const { panels, loaded, ownRemoved } = usePanels(space);
  const [browserW, setBrowserW] = useColW("gerdr.workBrowserW", BROWSER_W);
  const sessions = usePanelSessions(project);
  // the pages this panel's agents opened: a column right of the page (asked for), a third tab on a phone
  const browser = (full?: boolean) => (
    <PanelBrowser
      panel={project}
      sessions={sessions}
      width={full ? undefined : browserW}
      edge={full ? undefined : <ColEdge width={browserW} onWidth={setBrowserW} def={BROWSER_W} />}
      onWidth={full ? undefined : setBrowserW}
    />
  );
  const hasPages = useBrowserTabs((s) => s.tabs.some((x) => !x.gone && !!x.session && sessions.has(x.session)));
  const [side, setSide] = useState<"page" | "chat" | "browser">("page");
  const sides = [...(["page"] as const), ...(ownChat ? [] : (["chat"] as const)), ...(hasPages ? (["browser"] as const) : [])];
  const at = side === "browser" && !hasPages ? "page" : side;
  const showChat = useCallback(() => setSide("chat"), []);
  const barFilled = usePhoneBarFilled(phone ? project : null);
  const barSlot = useCallback((el: HTMLDivElement | null) => setPhoneBarSlot(project, el), [project]);
  const pageLoading = usePageLoading(project);
  // Every panel of the project removed, its own Work too: nothing to show but the way to add one (Code, a panel too,
  // shows its panes over this view)
  if (loaded && !panels.length && panelOfKey(project) !== CODE) return <NoPanels space={space} ownRemoved={ownRemoved} />;
  // The panel owns a separate React root. Keep its slot and the chat's at the same
  // position across rotation: remounting WorkFrames briefly drops CodeView and
  // shows the page loader over an already open conversation.
  return (
    <div className={cn("flex h-full bg-background", phone && "flex-col")}>
      {phone && (
        <div data-phone-titlebar className={cn("flex h-11 shrink-0 items-center gap-1 border-b bg-sidebar px-1.5", pageLoading && at === "page" && "hidden")}>
          {/* The drawer, as in Code (PhoneBar): projects, the Code / panel switch, settings, and the panel's own items
              (core/phoneMenu.ts). It used to be a Code button, which left a phone no way to anything else */}
          <DrawerButton />
          {/* The panel's own header, if it gives one (core/phoneBar.tsx): one strip on top instead of two */}
          <div ref={barSlot} className={cn("flex h-full min-w-0 items-center", barFilled ? "flex-1" : "hidden")} />
          <div className={cn("flex justify-center", !barFilled && "flex-1", sides.length < 2 && (barFilled ? "hidden" : "invisible"))}>
            <div className="flex gap-0.5 rounded-lg bg-muted p-0.5">
              {sides.map((v) => (
                <button
                  key={v}
                  className={cn("h-7 rounded-md px-3 text-[12px]", at === v ? "bg-background shadow-sm" : "text-muted-foreground")}
                  onClick={() => setSide(v)}
                >
                  {v === "page" ? t("workView.page") : v === "chat" ? t("workView.assistant") : t("workView.browser")}
                </button>
              ))}
            </div>
          </div>
          {!barFilled && <div className="size-9" />}
        </div>
      )}
      <div className={phone ? cn("min-h-0 flex-1", (at === "browser" || (at !== "page" && !ownChat)) && "hidden") : "min-w-0 flex-1"}>
        <WorkFrames onShowChat={phone ? showChat : undefined} />
      </div>
      {/* A phone only: elsewhere the assistant is a piece of the screen's right column (LayoutEdit DefaultAssistant) */}
      {phone && !ownChat && (
        <div className={cn("flex min-h-0 flex-1 flex-col", at !== "chat" && "hidden")}>
          <ChatHeader />
          <div className="min-h-0 flex-1" data-composer-scope>
            <WorkChat />
          </div>
        </div>
      )}
      {(!phone || at === "browser") && browser(phone)}
      {!phone && <BrowserStrip panel={project} sessions={sessions} />}
    </div>
  );
}

/** The conversations of panel project: its assistant's (useWorkChats) and the workers it started (tags.panel). */
function usePanelSessions(project: string): Set<string> {
  const own = useWorkChats();
  const workers = useSessions((s) => s.tags?.panel === project);
  // and the pages its functions opened with no conversation calling them (ctx.browser: server/workbrowser.go panelPages)
  const ids = [...own.map((c) => c.id), ...workers.map((s) => s.id), "panel:" + project].join("\n");
  return useMemo(() => new Set(ids.split("\n").filter(Boolean)), [ids]);
}
