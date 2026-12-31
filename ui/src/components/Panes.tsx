import {
  Bot,
  ChevronLeft,
  Columns2,
  CopyPlus,
  ExternalLink,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  ListPlus,
  ListX,
  Maximize2,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  Check,
  Minimize2,
  Minus,
  MoreHorizontal,
  PanelRightOpen,
  PanelTopOpen,
  PanelsTopLeft,
  PanelRight,
  PictureInPicture2,
  Plus,
  Rows2,
  SquareTerminal,
  ChevronDown,
  CircleX,
  X,
} from "lucide-react";
import { flushSync } from "react-dom";
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { nativeTitleBar } from "@/lib/native";
import { Button } from "@/components/ui/button";
import { api, hostOfId, type FileStat } from "@/lib/api";
import { keyOf } from "@/lib/begun";
import { FileContent, FileMenuItems } from "./FileViewer";
import { Folder } from "./folder/Folder";
import { BrowserScreen } from "./browser/BrowserScreen";
import { BrowserOutCard, PopOutItem } from "./browser/BrowserOut";
import { NewsDot } from "./browser/NewsDot";
import { PageSound } from "./browser/PageSound";
import { usePanePages } from "./browser/panePages";
import {
  codeJump,
  codeJumpVersion,
  codeMenuItems,
  codePageInfo,
  codePaneTags,
  paneTagVersion,
  subscribeCodeJumps,
  subscribePaneTags,
  type CodeMenuItem,
} from "@/lib/codeMenu";
import { cardOf } from "@/components/chat/ToolCard";
import type { GPart } from "@gerdr/chat";
import type { CodePaneTag, PanePage } from "@/lib/codeMenu";
import { ConfirmMenuItem, MenuCount } from "@/components/ConfirmMenuItem";
import { setPaneChat } from "@/lib/hostView";
import { hostedClosable, hostedPageAlone } from "@/lib/actions/hosted";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  basename,
  closeAt,
  panelBack,
  panelHome,
  closeSession,
  duplicateFocused,
  focusPane,
  focusSession,
  openArtifacts,
  openBrowserPane,
  openTerminal,
  paneToTab,
  reopenTerminal,
  runAction,
  splitFocused,
  switchAgentInPane,
  switchAgentOf,
  replaceSessionInPane,
  toggleFloatPane,
  minimizePane,
  moveMinChip,
  pullPane,
  pullPaneEnd,
  toggleZoom,
  setBrowserFit,
  fitPaneWidth,
  useBrowserWindows,
  endAgentSize,
  useBrowserTabs,
  useBrowserNews,
} from "@/lib/actions";
import { folderId } from "@/lib/folderAt";
import { rightFolded, toggleRightColumn } from "@/lib/compose";
import {
  allLeaves,
  dockedRoot,
  FLOAT_FITS,
  fitOf,
  floatable,
  floating,
  leaves,
  phoneRoot,
  rects,
  setFloatBox,
  setFloatFit,
  FLOAT_OPERABLE,
  type FloatEdge as Edge,
  type FloatFit,
  setRatio,
  updateTab,
  type FloatBox,
  type PaneLeaf,
  type PaneNode,
  type PaneSplit,
  type Tab,
} from "@/lib/layout";
import { applyPaneTitle, paneSnapshot, tabSnapshot } from "@/lib/addons";
import { AddonSlot } from "./AddonSlot";
import { useWindowInFront } from "@/lib/front";
import { noticeSeen } from "@/lib/android";
import { asCode, codeHost, codeShown, get, hostNoun, hostTasks, inCode, markRead, panelKeyOn, setLayout, startPageOn, titleNow, useStore } from "@/lib/store";
import { panelViewTitle, usePanelInfo } from "@/lib/panels";
import { PanelIcon } from "./PanelIcon";
import { PanelPaneBody } from "./PanelPane";
import { activeIds, addToActive, removeActive } from "@/lib/overview";
import { usePhone } from "@/lib/phone";
import { useCaughtUp } from "@/lib/catchup";
import { cn } from "@/lib/utils";
import { FloatEdges } from "@/components/FloatEdges";
import { ChipGrow, type PullEdge } from "@/components/ChipGrow";
import { chipStyle, useChipDrag, type ChipSpot } from "@/lib/chipDrag";
import { FRAME_MOVE, PAST_LIMIT, useChipPull, type PullMode } from "@/lib/chipPull";
import { FadeText } from "./FadeText";
import { DirPathTrigger } from "./DirMenu";
import { ActionKeys, keyText } from "./KeyCaps";
import { MenuFold } from "./MenuFold";
import { SessionMenuItems } from "./SessionMenuItems";
import { AgentIcon, StatusDot, dotStatus } from "./AgentIcon";
import { HostTag } from "./HostTag";
import { ChatView } from "./chat/ChatView";
import { NewSession } from "./NewSession";
import { StartPage } from "./StartPage";
import { PixelLoader } from "./chat/PixelLoader";
import { startPaneDrag, useDrag, type TabGhost } from "./TabDrag";
import { TerminalView } from "./Terminal";
import { BOX_TRANSITION, useZoomAnim } from "@/lib/zoomAnim";
import { bareRect, glide, growFrom, onto, play } from "@/lib/morph";
import { t } from "@/lib/i18n";
import type { AgentInfo, SessionSummary } from "@/lib/types";
import { workProjectOf } from "@/lib/work";

/** 这个 tab 是不是正显示着的那个（藏着的 tab 里的 pane 不算有焦点，不抢光标、不标已读）。 */
export const TabActive = createContext(true);

type Box = { x: number; y: number; w: number; h: number };
const FULL: Box = { x: 0, y: 0, w: 1, h: 1 };
const pct = (v: number) => `${v * 100}%`;

/** 把分屏树摊平：每个 pane 占整个 tab 的哪一块（比例），每条缝在哪。 */
function place(n: PaneNode, b: Box, panes: { pane: PaneLeaf; box: Box }[], seams: { split: PaneSplit; box: Box }[]) {
  if (n.type === "pane") {
    panes.push({ pane: n, box: b });
    return;
  }
  seams.push({ split: n, box: b });
  const r = n.ratio;
  if (n.dir === "row") {
    place(n.a, { ...b, w: b.w * r }, panes, seams);
    place(n.b, { ...b, x: b.x + b.w * r, w: b.w * (1 - r) }, panes, seams);
  } else {
    place(n.a, { ...b, h: b.h * r }, panes, seams);
    place(n.b, { ...b, y: b.y + b.h * r, h: b.h * (1 - r) }, panes, seams);
  }
}

/**
 * 所有 pane 平铺在同一层、按 id 做 key，用绝对定位摆到各自的位置 —— 不按分屏树一层层嵌套着画。
 * 嵌套着画的话，分屏会把原来的 pane 包进一个新的 split 节点、关 pane 会把兄弟提上一层，React 认为它换了位置，
 * 整个卸载重挂：对话重新加载、滚动位置丢掉、终端重连（用户报的「新建 pane 之前的 pane 会重新加载」）。
 * 放大也一样：别的 pane 只是藏起来（invisible，大小不变），还原时不重新加载。
 */
export function TabView({ tab }: { tab: Tab }) {
  const box = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const all = leaves(tab.root);
  // 手机上：上下分屏照画，左右分屏只画焦点那一边（见 phoneRoot）。不管布局里的 zoom ——
  // 布局是存服务端、桌面那边共用的，手机上看一眼不该把电脑上的分屏变成放大。看不见的 pane 走面板一览，焦点那个标题栏上标「第几个 / 共几个」。
  // Floating panes (picture-in-picture, layout.toggleFloat) are laid out apart, over the split; not on a phone, which
  // shows one pane at a time anyway
  const docked = phone ? null : dockedRoot(tab);
  const floats = docked ? floating(tab) : [];
  // minimized ones are chips in the tab's corner (MinChips), their box not drawn: the stream closes with it
  const open = floats.filter((p) => !tab.float![p.id].min);
  // and one held by an edge (lib/chipPull.ts): its chip stays drawn while the box and the chip turn into each other
  const pull = useChipPull();
  const mins = floats.filter((p) => tab.float![p.id].min || pull[p.id]);
  const root = phone ? phoneRoot(tab) : (docked ?? tab.root);
  const panes: { pane: PaneLeaf; box: Box }[] = [];
  const seams: { split: PaneSplit; box: Box }[] = [];
  place(root, FULL, panes, seams);
  const zoom = !phone && tab.zoom && panes.some((p) => p.pane.id === tab.zoom) ? tab.zoom : undefined;
  // Split panes are flat: edge to edge, a 1px line between them, the focused one told apart only by its neighbours'
  // dimmed title bars. Asked for: rounded cards with gaps and a brand ring round the focused one were loud, looked
  // nothing like a lone pane and wasted space; a brand line along the focused pane's top was still too loud.
  const anim = useZoomAnim(zoom, phone);
  // Frames stay on while a zoom animates (the growing pane looks like a window sliding over its neighbours) and drop at the end.
  // Only the docked panes count: one docked pane under floating ones is drawn as a tab's only pane (asked for: framed,
  // it looked split while nothing was beside it). A floating box draws its own frame (FloatPane).
  const framed = panes.length > 1 && (!zoom || !!anim);
  // The animating pane's body (chat / terminal) is pinned to the full tab size (the size at the zoomed end) for the whole
  // transition, so only its clipping box moves: the chat list / xterm see one resize at the zoomed end instead of one per
  // frame (re-measuring every row or refitting the terminal each frame is what made a naive width/height transition stutter).
  // Only the body (PaneBody): the frame and title bar follow the moving box, or the right / bottom border and the title
  // bar's buttons would sit outside it, clipped, until the end.
  const pin = anim && box.current ? { width: box.current.clientWidth, height: box.current.clientHeight } : undefined;
  let count: (Count & { pane: string }) | undefined;
  if (phone && panes.length < all.length) {
    const p = panes.find((x) => x.pane.id === tab.focus)?.pane ?? panes[0].pane;
    const i = all.indexOf(p);
    count = { i: i + 1, n: all.length, next: all[(i + 1) % all.length].id, pane: p.id };
  }

  const startDrag = (e: React.PointerEvent, split: PaneSplit, b: Box) => {
    e.preventDefault();
    const el = box.current;
    if (!el) return;
    const c = el.getBoundingClientRect();
    const row = split.dir === "row";
    const r = { left: c.left + b.x * c.width, top: c.top + b.y * c.height, width: b.w * c.width, height: b.h * c.height };
    // At most one layout update a frame: each re-renders every pane of the tab, and a phone sends several moves a frame
    let ratio = NaN;
    let raf = 0;
    const apply = () => {
      raf = 0;
      setLayout((l) => updateTab(l, tab.id, (t) => setRatio(t, split.id, ratio)));
    };
    const move = (ev: PointerEvent) => {
      ratio = row ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
      raf ||= requestAnimationFrame(apply);
    };
    // Panes showing a page (a panel's iframe, Creght's editor) swallow the pointer once it crosses into them: window
    // stopped getting moves and the seam stuck mid-drag (the person, 2026-12-15, two editors side by side). The seam
    // keeps the pointer, and frames don't take it while dragging.
    const seam = e.currentTarget as HTMLElement;
    try {
      seam.setPointerCapture(e.pointerId);
    } catch {
      // Not capturable (the pointer already gone): window's listeners still follow it outside frames
    }
    const shield = document.createElement("style");
    shield.textContent = "iframe, webview { pointer-events: none !important; }";
    document.head.appendChild(shield);
    const up = () => {
      if (raf) (cancelAnimationFrame(raf), apply());
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.cursor = "";
      shield.remove();
      if (seam.hasPointerCapture?.(e.pointerId)) seam.releasePointerCapture(e.pointerId);
    };
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <div className="h-full min-h-0">
      <div ref={box} className="relative h-full w-full">
        {panes.map(({ pane, box: b }) => {
          const z = zoom === pane.id;
          const at = z ? FULL : b;
          const moving = anim === pane.id;
          return (
            <div
              key={pane.id}
              // The transition is an inline style, not a class: browser Tailwind generates a class's CSS only after it first shows up
              // in the DOM, which is one style change too late — the first zoom of a page load would jump instead of animate.
              style={{
                left: pct(at.x),
                top: pct(at.y),
                width: pct(at.w),
                height: pct(at.h),
                transition: moving ? BOX_TRANSITION : undefined,
              }}
              className={cn(
                "absolute min-h-0 min-w-0 overflow-hidden",
                // The dividers: each pane draws the line on its left / top side when something is there
                framed && !z && at.x > 0.0001 && "border-l",
                framed && !z && at.y > 0.0001 && "border-t",
                // Neighbours stay put under the moving pane and are only hidden once it covers them.
                zoom && !z && !anim && "invisible",
                moving ? "z-20" : zoom && z && "z-10",
              )}
            >
              {/* Opaque while moving: it slides over its neighbours, which panes don't otherwise need to cover */}
              <div className={cn("relative h-full w-full", moving && "bg-background")}>
                <PanePin.Provider value={moving ? pin : undefined}>
                  <PaneView pane={pane} tab={tab} framed={framed} zoomed={z || undefined} count={count?.pane === pane.id ? count : undefined} />
                </PanePin.Provider>
              </div>
            </div>
          );
        })}
        {!zoom &&
          seams.map(({ split, box: b }) => {
            const row = split.dir === "row";
            const style = row
              ? { left: pct(b.x + b.w * split.ratio), top: pct(b.y), height: pct(b.h) }
              : { top: pct(b.y + b.h * split.ratio), left: pct(b.x), width: pct(b.w) };
            return (
              <div
                key={split.id}
                onPointerDown={(e) => startDrag(e, split, b)}
                style={style}
                className={cn(
                  // Transparent (the 1px divider is the panes' own border), lit on hover to show it can be dragged
                  "absolute z-10 bg-transparent bg-clip-content transition-colors hover:bg-brand/50",
                  row ? "w-1.5 -translate-x-1/2 cursor-col-resize px-[2px]" : "h-1.5 -translate-y-1/2 cursor-row-resize py-[2px]",
                  // touch-none: a fast touch drag otherwise turns into a page pan (pointercancel) and the seam stops following.
                  // Fingers can't hit 6px: wider for touch, and taller on a phone (only top / bottom splits are drawn there)
                  "touch-none",
                  row && "pointer-coarse:w-5 pointer-coarse:px-[9px]",
                  phone && "h-3 py-[5px]",
                )}
              />
            );
          })}
        {open.map((pane) => (
          <FloatPane key={pane.id} pane={pane} tab={tab} box={tab.float![pane.id]} area={box} />
        ))}
        {mins.length > 0 && <MinChips panes={mins} tab={tab} />}
        {floats.map((p) => (
          <DockPreview key={`dock-${p.id}`} pane={p.id} tab={tab} on={pull[p.id] === "dock"} area={box} />
        ))}
      </div>
    </div>
  );
}

/**
 * Where a floating Browser pane held by an edge goes if let go as the split (lib/chipPull.ts): an empty frame that
 * grows from the box (or chip) to its place in the split while that is what it is, and shrinks back into it when
 * pulled back within its largest size. The box only fades where it is: scaled onto the column it stretched the page (asked for).
 * The layout docks only when let go, so the chat doesn't move before then.
 */
function DockPreview({ pane, tab, on, area }: { pane: string; tab: Tab; on: boolean; area: React.RefObject<HTMLDivElement | null> }) {
  const el = useRef<HTMLDivElement>(null);
  const r = rects(tab.root).get(pane);
  const shown = useRef(false);
  useLayoutEffect(() => {
    const d = el.current,
      a = area.current;
    if (!d || !a || !r) return;
    const A = a.getBoundingClientRect();
    const src = a.querySelector<HTMLElement>(`[data-float-box="${pane}"]`) ?? a.querySelector<HTMLElement>(`[data-chip="${pane}"]`);
    const at = (x: HTMLElement) => {
      const b = bareRect(x);
      return { left: b.left - A.left, top: b.top - A.top, width: b.width, height: b.height };
    };
    const set = (p: { left: number; top: number; width: number; height: number }, opacity: string) =>
      Object.assign(d.style, { left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, height: `${p.height}px`, opacity });
    if (on) {
      shown.current = true;
      if (src) {
        d.style.transition = "none";
        set(at(src), "0");
        void d.offsetWidth;
      }
      d.style.transition = FRAME_MOVE;
      set({ left: r.x * A.width, top: r.y * A.height, width: r.w * A.width, height: r.h * A.height }, "1");
    } else if (shown.current) {
      shown.current = false;
      d.style.transition = FRAME_MOVE;
      if (src) set(at(src), "0");
      else d.style.opacity = "0";
    }
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!r) return null;
  return (
    <div
      ref={el}
      aria-hidden
      data-dock-preview={pane}
      style={{ opacity: 0 }}
      className="pointer-events-none absolute z-30 rounded-md border-2 border-brand bg-brand/10 shadow-2xl"
    />
  );
}

/**
 * Minimized Browser panes (layout.minimizeFloat): a chip each at the tab's top right, just under the panes' title bars
 * (at the bottom it covered the composer's send button); a click puts it back where it was (layout.restoreFloat).
 * A chip can be dragged anywhere in the tab (it covered buttons there, asked for) and stays where it was dropped
 * (FloatBox.chip); the others keep to the corner.
 */
function MinChips({ panes, tab }: { panes: PaneLeaf[]; tab: Tab }) {
  // a chip whose box is out (being shrunk into it, or pulled out of it): only drawn for the two to turn into each other
  const ghost = (id: string) => !tab.float?.[id]?.min;
  const placed = panes.filter((p) => tab.float?.[p.id]?.chip);
  const corner = panes.filter((p) => !tab.float?.[p.id]?.chip);
  return (
    <>
      {corner.length > 0 && (
        <div data-chip-row className="pointer-events-none absolute top-12 right-3 z-30 flex max-w-[60%] flex-wrap justify-end gap-1.5">
          {corner.map((p) => (
            <MinChip key={p.id} pane={p} ghost={ghost(p.id)} />
          ))}
        </div>
      )}
      {placed.map((p) => (
        <MinChip key={p.id} pane={p} ghost={ghost(p.id)} spot={tab.float![p.id].chip} />
      ))}
    </>
  );
}

// How near the tab's edges (px) a chip may be dragged: top-12, under the panes' title bars; 8px off the others
const CHIP_MARGIN = { top: 48, right: 8, bottom: 8, left: 8 };

/** ghost: the chip a floating pane is turning into (FloatPane), not clickable yet; FloatPane animates it.
 *  spot: where it was dragged to, drawn on its own over the tab (MinChips). */
function MinChip({ pane, ghost, spot }: { pane: PaneLeaf; ghost?: boolean; spot?: ChipSpot }) {
  const b = pane.browser!;
  const url = useBrowserTabs((s) => s.tabs.find((x) => x.tab === b.tab)?.url) ?? b.url;
  // its page opened or went elsewhere since the user last looked (lib/actions/browser.ts useBrowserNews)
  const news = useBrowserNews((s) => !!s[pane.id]);
  const pages = usePanePages(pane.id, b.project, b.tab);
  const drag = useChipDrag((s) => moveMinChip(pane.id, s), CHIP_MARGIN);
  // pulled past its largest size, as the split: the chip fades where it is while the split's preview grows out of it (DockPreview)
  const btn = useRef<HTMLButtonElement>(null);
  const docking = useChipPull((p) => p[pane.id] === "dock");
  const turned = useRef(false);
  useLayoutEffect(() => {
    const c = btn.current;
    if (!c || ghost) return;
    if (docking) {
      turned.current = true;
      glide(c, { transform: "", opacity: "0" });
    } else if (turned.current) {
      turned.current = false;
      glide(c, { transform: "", opacity: "1" });
    }
  }, [docking]); // eslint-disable-line react-hooks/exhaustive-deps
  let name = t("browser.tag"); // no page yet: the short word, as the sidebar tag (asked for)
  try {
    if (url) name = new URL(url).host || url;
  } catch {
    name = url!;
  }
  return (
    <button
      type="button"
      title={t("panes.restoreMin", { name })}
      data-chip={pane.id}
      aria-hidden={ghost || undefined}
      tabIndex={ghost ? -1 : undefined}
      onPointerDown={drag.onPointerDown}
      onClickCapture={drag.onClickCapture}
      onClick={(e) => {
        // the box grows back out of the chip (FloatPane)
        growFrom.set(pane.id, e.currentTarget.getBoundingClientRect());
        minimizePane(pane.id, false);
      }}
      ref={btn}
      // a box's chip is drawn only to turn into: unseen until it does (FloatPane)
      style={{ ...(spot && chipStyle(spot, CHIP_MARGIN)), ...drag.style, ...(ghost && { opacity: 0 }) }}
      className={cn(
        "flex h-8 max-w-56 touch-none items-center gap-1.5 rounded-full border bg-background px-3 text-xs shadow-lg hover:bg-accent",
        spot ? "absolute z-30" : "relative",
        ghost ? "pointer-events-none" : "pointer-events-auto",
      )}
    >
      <Globe className="size-3.5 shrink-0 text-brand" />
      <span className="truncate">{name}</span>
      <PageSound pages={pages} className="-mr-1.5" />
      {news && <NewsDot />}
      {/* pulled out by an edge: the box grows out of the outline it was pulled to (FloatPane) */}
      {!ghost && (
        <ChipGrow
          onMove={(r, room, edge, out, chip) => {
            const b0 = allLeaves(get().layout).find((x) => x.pane.id === pane.id)?.tab.float?.[pane.id];
            const to = b0 && pulledBox(b0, r, room, edge);
            const m: PullMode = !out ? "chip" : to && to.over >= PAST_LIMIT ? "dock" : "float";
            pullPane(pane.id, m, chip);
            if (m === "float")
              setLayout((l) => {
                const hit = allLeaves(l).find((x) => x.pane.id === pane.id);
                const b = hit?.tab.float?.[pane.id];
                return hit && b && !b.min ? updateTab(l, hit.tab.id, (t) => setFloatBox(t, pane.id, pulledBox(b, r, room, edge).box)) : l;
              });
          }}
          onEnd={() => pullPaneEnd(pane.id)}
        />
      )}
    </button>
  );
}

/**
 * The floating box a chip pulled out to `pulled` (ChipGrow onMove, viewport px) gets: its page's shape, as big as the
 * pulled rect is wide or tall, within its fit's sizes and the room on the sides pulled, its sides across from the edge
 * pulled where the chip's were; and how far (px) the pulled rect is past that box, which past PAST_LIMIT docks it.
 */
function pulledBox(fb: FloatBox, pulled: DOMRect, room: DOMRect, edge: PullEdge): { box: FloatBox; over: number } {
  const fit = FLOAT_FITS[fitOf(fb)];
  const ratio = fit.w / fit.h;
  const roomW = edge.l ? pulled.right - room.left : room.right - pulled.left;
  const roomH = edge.t ? pulled.bottom - room.top : room.bottom - pulled.top;
  const want = Math.max(pulled.width, (pulled.height - FLOAT_CHROME_H) * ratio + FLOAT_CHROME_W, fit.pw[0] + FLOAT_CHROME_W);
  const w = Math.min(want, fit.pw[2] + FLOAT_CHROME_W, roomW, (roomH - FLOAT_CHROME_H) * ratio + FLOAT_CHROME_W);
  const h = (w - FLOAT_CHROME_W) / ratio + FLOAT_CHROME_H;
  const left = (edge.l ? pulled.right - w : pulled.left) - room.left;
  const top = (edge.t ? pulled.bottom - h : pulled.top) - room.top;
  const box = { ...fb, x: left / room.width, y: top / room.height, w: w / room.width, h: h / room.height, pw: w - FLOAT_CHROME_W };
  return { box, over: Math.max(pulled.width - w, pulled.height - h) };
}

/** A floating Browser pane's picture reached its fit's shape (BrowserScreen onFitDrawn): FloatPane switches its box then. */
const FloatFitDrawn = createContext<((fit: FloatFit) => void) | undefined>(undefined);
/** A floating Browser pane shrunk below FLOAT_OPERABLE of its fit's largest size: its page is only looked at. */
const FloatViewOnly = createContext(false);

/** The title bar's drag of a floating pane: it moves the pane inside its tab instead of moving it elsewhere (usePaneDrag). */
const FloatMove = createContext<((e: React.PointerEvent<HTMLElement>) => void) | undefined>(undefined);

/**
 * A pane floating over the split of its tab (picture-in-picture): dragged by its title bar, resized from its edges,
 * kept inside the tab. Its box is stored as fractions of the tab (Tab.float), so it follows the window's size.
 */
function FloatPane({ pane, tab, box: fb, area }: { pane: PaneLeaf; tab: Tab; box: FloatBox; area: React.RefObject<HTMLDivElement | null> }) {
  const focused = tab.focus === pane.id;
  // The tab's size in pixels: the box keeps its page's shape (layout.FLOAT_FITS), so its height comes from its width.
  // Measured on a layer of its own over the tab, not on `area`: mounted with its tab (a tab switched back to after it
  // was unmounted), this effect runs before the parent's ref is set, area.current was null, nothing was measured and
  // the box never showed again (user report)
  const meter = useRef<HTMLDivElement>(null);
  // top: the docked panes' title bars along the tab's top, which the box stays below (it covered them, user report)
  const [size, setSize] = useState<{ w: number; h: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = meter.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      // the first pane in the tab's DOM is a docked one (floating ones come after the split)
      const head = el.parentElement?.querySelector("[data-pane-id]")?.firstElementChild?.getBoundingClientRect();
      const top = head && head.top - r.top < 8 && head.height < 80 ? Math.max(0, Math.round(head.bottom - r.top)) : 0;
      setSize({ w: el.clientWidth, h: el.clientHeight, top });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Another size picked: the box keeps the old one's shape until the page's first picture at the new one is drawn
  // (or a moment has passed), then both change together; switched at once, the old picture showed in the new box
  // for a few frames (user report)
  const cur = fitOf(fb);
  const [drawn, setDrawn] = useState(cur);
  useEffect(() => {
    if (drawn === cur) return;
    const id = setTimeout(() => setDrawn(cur), 1500);
    return () => clearTimeout(id);
  }, [cur, drawn]);
  const onFitDrawn = (f: FloatFit) => f === cur && setDrawn(f);
  const fit = FLOAT_FITS[cur];
  const ratio = fit.w / fit.h;
  const [pwMin, pwDef, pwMax] = fit.pw;
  const span = { min: pwMin + FLOAT_CHROME_W, max: pwMax + FLOAT_CHROME_W };
  const fresh = size && floatGeom(fb.x * size.w, fb.y * size.h - size.top, (fb.pw ?? pwDef) + FLOAT_CHROME_W, ratio, { w: size.w, h: size.h - size.top }, span);
  if (fresh && size) fresh.top += size.top;
  const lastGeom = useRef(fresh);
  const geom = drawn === cur || !lastGeom.current ? fresh : lastGeom.current;
  if (drawn === cur) lastGeom.current = fresh;
  // One gesture: pointer moves turn into box changes, at most one layout update a frame (as the seams do)
  const gesture = (e: React.PointerEvent, cursor: string, next: (dx: number, dy: number) => FloatBox, end?: () => void) => {
    const el = area.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const c = el.getBoundingClientRect();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let to: FloatBox | null = null;
    let raf = 0;
    const apply = () => {
      raf = 0;
      if (to) setLayout((l) => updateTab(l, tab.id, (t) => setFloatBox(t, pane.id, to!)));
    };
    const move = (ev: PointerEvent) => {
      to = next((ev.clientX - x0) / c.width, (ev.clientY - y0) / c.height);
      raf ||= requestAnimationFrame(apply);
    };
    const up = () => {
      if (raf) (cancelAnimationFrame(raf), apply());
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      end?.();
    };
    document.body.style.cursor = cursor;
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const onMove = (e: React.PointerEvent<HTMLElement>) => {
    // The title bar's own buttons (⋯, close…) keep their click
    if ((e.target as Element).closest("button, a, input, [role=menuitem]")) return;
    if (!focused) focusPane(pane.id);
    // from where it is drawn (kept inside the tab), with its drawn height stored too (the backend's pane rect reads it)
    if (!size || !geom) return;
    const x = geom.left / size.w,
      y = geom.top / size.h;
    gesture(e, "grabbing", (dx, dy) => ({ ...fb, x: x + dx, y: y + dy, w: geom.w / size.w, h: geom.h / size.h, pw: geom.w - FLOAT_CHROME_W }));
  };
  // Any edge resizes the box at its shape: a side's move is the width's, a top / bottom's turns into the width that
  // gives that height. The edges across from the one held stay put.
  // Held as its chip (lib/chipPull.ts, shrunk past its smallest size or a chip pulled back in): the box already turns
  // into the chip, and back when pulled out again; letting go folds it (asked for: a "release to minimize" hint over
  // the box, then a jump to the chip, read as two steps; this shows what letting go does)
  const toMin = useChipPull((p) => p[pane.id] === "in");
  const wrap = useRef<HTMLDivElement>(null);
  const morphed = useRef<{ chipFrom: string } | null>(null);
  useLayoutEffect(() => {
    const w = wrap.current,
      c = area.current?.querySelector<HTMLElement>(`[data-chip="${pane.id}"]`);
    if (toMin) {
      if (!w || !c) return;
      const b = bareRect(w),
        r = bareRect(c);
      morphed.current = { chipFrom: onto(r, b) };
      glide(w, { transform: onto(b, r), opacity: "0" });
      // from the box, or from where it is mid-way back out
      play(c, { transform: c.style.transform || onto(r, b), opacity: c.style.opacity || "0" }, { transform: "", opacity: "1" });
      w.style.pointerEvents = "none";
      return;
    }
    if (!morphed.current) return;
    // pulled back out: the box comes back and the chip goes back into it, then leaves the row
    if (w) (glide(w, { transform: "", opacity: "" }), (w.style.pointerEvents = ""));
    if (c) glide(c, { transform: morphed.current.chipFrom, opacity: "0" });
    morphed.current = null;
  }, [toMin]); // eslint-disable-line react-hooks/exhaustive-deps
  // back from its chip by a click or a pull: grows out of it, and a chip still drawn (a pull's) goes into the box
  const hasGeom = !!geom;
  useLayoutEffect(() => {
    const from = growFrom.get(pane.id),
      w = wrap.current;
    if (!hasGeom || !from || !w) return;
    growFrom.delete(pane.id);
    const b = bareRect(w);
    play(w, { transform: onto(b, from), opacity: "0" }, { transform: "", opacity: "" });
    const c = area.current?.querySelector<HTMLElement>(`[data-chip="${pane.id}"]`);
    if (c) {
      const r = bareRect(c);
      morphed.current = { chipFrom: onto(r, b) };
      play(c, { transform: "", opacity: "1" }, { transform: onto(r, b), opacity: "0" });
    }
  }, [hasGeom]); // eslint-disable-line react-hooks/exhaustive-deps
  // held as the split (lib/chipPull.ts): the box fades where it is, a little smaller, while the split's preview grows
  // out of it (TabView DockPreview); and back
  const toDock = useChipPull((p) => p[pane.id] === "dock");
  const docking = useRef(false);
  useLayoutEffect(() => {
    const w = wrap.current;
    if (!w) return;
    if (toDock) {
      docking.current = true;
      const b = bareRect(w);
      glide(w, { transform: `translate(${b.width * 0.03}px, ${b.height * 0.03}px) scale(0.94)`, opacity: "0" });
      w.style.pointerEvents = "none";
    } else if (!toDock && docking.current) {
      docking.current = false;
      // straight on into its chip: the turn into the chip (the effect above, same commit) is where it goes instead
      if (toMin) return;
      glide(w, { transform: "", opacity: "" });
      w.style.pointerEvents = "";
    }
  }, [toDock]); // eslint-disable-line react-hooks/exhaustive-deps
  const onResize = (e: React.PointerEvent, g: Edge, cursor: string) => {
    if (!size || !geom) return;
    // what it is now (lib/chipPull.ts); the gesture goes on when it docks and this box unmounts
    let mode: PullMode = "float";
    // the box as it was when it turned into the split's preview: it stays so meanwhile, so it comes back from there
    let held: FloatBox | undefined;
    gesture(
      e,
      cursor,
      (dx, dy) => {
        const px = dx * size.w,
          py = dy * size.h;
        // how far the pointer pulls each side it holds (a corner both): the box is as big as the larger asks for
        const hx = g.l ? -px : g.r ? px : undefined;
        const vy = g.t ? -py : g.b ? py : undefined;
        const want = Math.max(hx === undefined ? -Infinity : geom.w + hx, vy === undefined ? -Infinity : geom.w + vy * ratio);
        const right = geom.left + geom.w,
          bottom = geom.top + geom.h;
        // the room on the side that moves
        const roomW = g.l ? right : size.w - geom.left;
        const roomH = g.t ? bottom - size.top : size.h - geom.top;
        const next = floatGeom(0, 0, want, ratio, { w: roomW, h: roomH }, span);
        // past the largest box there is (its page size's, or the room's): how far the pointer is beyond its edge
        const over = Math.max(hx === undefined ? -Infinity : geom.w + hx - next.w, vy === undefined ? -Infinity : geom.h + vy - next.h);
        const m: PullMode = over >= PAST_LIMIT ? "dock" : want < span.min - PAST_LIMIT ? "chip" : "float";
        if (m !== mode) pullPane(pane.id, (mode = m));
        if (m === "dock")
          return (held ??=
            get()
              .layout.workspaces.flatMap((w) => w.tabs)
              .find((t) => t.id === tab.id)?.float?.[pane.id] ?? fb);
        held = undefined;
        const left = g.l ? right - next.w : geom.left;
        const top = g.t ? bottom - next.h : geom.top;
        return { ...fb, x: left / size.w, y: top / size.h, w: next.w / size.w, h: next.h / size.h, pw: next.w - FLOAT_CHROME_W };
      },
      () => pullPaneEnd(pane.id),
    );
  };
  const meterEl = <div ref={meter} aria-hidden className="pointer-events-none invisible absolute inset-0" />;
  if (!geom) return meterEl;
  const viewOnly = (geom.w - FLOAT_CHROME_W) / pwMax < FLOAT_OPERABLE;
  return (
    <>
      {meterEl}
      <div
        ref={wrap}
        data-float-box={pane.id}
        style={{ left: geom.left, top: geom.top, width: geom.w, height: geom.h }}
        className={cn("absolute min-h-0 min-w-0 p-[3px]", focused ? "z-40" : "z-30")}
      >
        <div
          className={cn(
            "h-full w-full overflow-hidden rounded-md border bg-background shadow-2xl",
            focused ? "border-brand" : "border-border",
            // too small to use, only looked at: a dashed border says so (as a panel's floating browser)
            viewOnly && "border-dashed",
          )}
        >
          <FloatMove.Provider value={onMove}>
            <FloatFitDrawn.Provider value={onFitDrawn}>
              <FloatViewOnly.Provider value={viewOnly}>
                <PaneView pane={pane} tab={tab} framed />
              </FloatViewOnly.Provider>
            </FloatFitDrawn.Provider>
          </FloatMove.Provider>
        </div>
        {/* on the box's border, inside the wrapper's 3px padding */}
        <FloatEdges onDown={onResize} outline="inset-[3px] ring-2" />
      </div>
    </>
  );
}

// Around a floating pane's page: its wrapper's 3px padding and the pane's 1px border each side, and the title bar
// (h-8) above. The page's own box is what has the shape.
const FLOAT_CHROME_W = 8;
const FLOAT_CHROME_H = 40;

/** A floating box at width w and the page's shape (ratio = width / height), fitted into room and placed inside it. */
function floatGeom(x: number, y: number, w: number, ratio: number, room: { w: number; h: number }, span: { min: number; max: number }) {
  const hOf = (w: number) => (w - FLOAT_CHROME_W) / ratio + FLOAT_CHROME_H;
  const wOf = (h: number) => (h - FLOAT_CHROME_H) * ratio + FLOAT_CHROME_W;
  // the fit's range first, then the room there is (a small window wins over the smallest size)
  w = Math.min(Math.max(span.min, Math.min(w, span.max)), room.w, wOf(room.h));
  const h = Math.min(hOf(w), room.h);
  return { left: Math.min(Math.max(0, x), room.w - w), top: Math.min(Math.max(0, y), room.h - h), w, h };
}

const FIT_ICONS: Record<FloatFit, typeof Monitor> = { pc: Monitor, pad: Tablet, mobile: Smartphone };

/**
 * The pane floats as it is drawn here. The layout's float entry is the desktop's: a phone shows one pane at a time and
 * draws a floating one like any other (TabView), so there it gets a docked pane's menu and page size. Read from the
 * layout alone, a floated Browser pane on the phone offered only the floating sizes, which a phone's own layout wins
 * over (chromeext phone.go): picking one never showed, the page stayed at the phone's size (user report).
 */
function useFloats(tab: Tab, paneId: string) {
  return !usePhone() && !!tab.float?.[paneId];
}

/** A floating Browser pane's page size: a desktop, a tablet or a phone (layout.FLOAT_FITS). */
function FitItems({ pane, tab }: { pane: PaneLeaf; tab: Tab }) {
  const b = tab.float?.[pane.id];
  if (!useFloats(tab, pane.id) || !b || !pane.browser) return null;
  const cur = fitOf(b);
  return (
    <>
      <DropdownMenuSeparator />
      {(Object.keys(FLOAT_FITS) as FloatFit[]).map((f) => {
        const Icon = FIT_ICONS[f];
        return (
          <DropdownMenuItem
            key={f}
            onClick={() => {
              if (pane.browser?.tab) void endAgentSize(pane.browser.tab);
              setLayout((l) => updateTab(l, tab.id, (x) => setFloatFit(x, pane.id, f)));
            }}
          >
            <Icon /> {t(`panes.fit.${f}`)}
            <span className="ml-auto text-[11px] text-muted-foreground">
              {FLOAT_FITS[f].w}×{FLOAT_FITS[f].h}
            </span>
            {f === cur ? <Check /> : <span className="size-4" />}
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
    </>
  );
}

/** `next`: the pane a tap on the counter switches to (the following one, wrapping round to the first). */
type Count = { i: number; n: number; next: string };

/**
 * 标题栏按住拖：把这个 pane 挪到别处（见 TabDrag.tsx 的 startPaneDrag）。手机上一次只看一个 pane，不给拖。
 * 被拖着的那个 pane 淡下去，和 tab 栏里被拖的 tab 一样。
 */
/**
 * The title bars sit right beside the desktop sidebar's header, so they take that header's height and the bottom
 * borders line up. Split panes too, now that they are flat and start at the very top (no inset frame). The right
 * column (core RightColumn) takes it for its first section's header too, for the same reason.
 */
export function usePaneHeadHeight(_framed?: boolean) {
  const phone = usePhone();
  const besideSidebar = useStore((s) => s.sidebar);
  return besideSidebar && !phone ? "h-10" : "h-8";
}

/**
 * A split pane that isn't focused: its title bar fades and its icons (the agent's mark, folder, branch…) go grey, so the
 * focused one is the only coloured bar. Only svg / img: the status dots are spans and keep their colour (waiting, running).
 */
const DIM_HEAD = "opacity-70 [&_svg]:grayscale [&_img]:grayscale";

/**
 * A middle click on a pane's title bar closes the pane, as on a browser tab (asked for): the same close as ⌘W and the
 * pane's ×, through closeAt, so a panel hosting Code gives it its own meaning too. The bar's buttons keep their click.
 */
function middleClose(e: React.MouseEvent<HTMLElement>, paneId: string) {
  if (e.button !== 1 || (e.target as Element).closest("button, a, input, [role=menuitem]")) return;
  e.preventDefault();
  closeAt(paneId);
}

/**
 * A pane's ×, last on its title bar: the same close as ⌘W, its ⋯ menu's and a middle click (closeAt). Every pane has
 * one, a conversation, a terminal and a Browser pane too, which once had theirs only in the ⋯ menu while the file and
 * panel-page panes beside them showed one (the person, 2026-12-10: 只有 task 是特殊逻辑, 其他的 pane 都有 ×).
 */
function PaneClose({ paneId, title }: { paneId: string; title?: string }) {
  return (
    <Button variant="ghost" size="icon" className="size-6 shrink-0" title={title ?? t("common.close")} onClick={() => closeAt(paneId)}>
      <X className="size-3.5" />
    </Button>
  );
}

function usePaneDrag(paneId: string, ghost: TabGhost, tab: Tab) {
  const phone = usePhone();
  const dragging = useDrag()?.paneId === paneId;
  const floatMove = useContext(FloatMove);
  const atTop = usePaneHeadAtTop(!phone && !floatMove, tab);
  const showRight = useTopRight(atTop.ref, useStore(rightFolded) && !phone && !floatMove, tab);
  const onAuxClick = (e: React.MouseEvent<HTMLElement>) => middleClose(e, paneId);
  const tail = showRight ? <ShowRight /> : null;
  if (floatMove) return { dragging: false, onPointerDown: floatMove, onAuxClick, head: atTop.ref, win: undefined, tail };
  return {
    dragging,
    onAuxClick,
    onPointerDown: phone ? undefined : (e: React.PointerEvent<HTMLElement>) => startPaneDrag(e, paneId, ghost),
    head: atTop.ref,
    win: atTop.win,
    tail,
  };
}

/**
 * Whether this title bar is the top-right one, where the button bringing a hidden right column back goes (the right
 * end of the window's top row, where the column's own top row ends; TabBar puts the list's at the left end the same
 * way). Measured like usePaneHeadAtTop: the splits' shape and what is above them depend on the screen. Its width
 * changes as the column hides and as the splits are dragged, so a resize of the bar measures it again.
 */
function useTopRight(ref: React.RefObject<HTMLDivElement | null>, on: boolean, tab: Tab) {
  const [at, setAt] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return setAt(false);
    const check = () => {
      const r = el.getBoundingClientRect();
      setAt(r.width > 0 && r.top < 64 && r.right >= document.documentElement.clientWidth - 2);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    window.addEventListener("resize", check);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [on, tab, ref]);
  return at;
}

/** The hidden right column's way back, last on the top-right pane's bar. */
function ShowRight() {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-6 shrink-0"
      title={t("panes.showRight")}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => toggleRightColumn()}
    >
      <PanelRightOpen className="size-3.5" />
    </Button>
  );
}

const WIN_DRAG = { WebkitAppRegion: "drag" } as React.CSSProperties;

/**
 * A pane title bar at the window's top in the desktop App (no tab bar above it: the unified list, or a panel's own
 * Code view) is all the title bar there is beside the list, and with nothing else up there the window couldn't be
 * moved (asked for). So its quiet stretch (the path / branch, the gap before the buttons, the gaps between its pieces:
 * `win`) drags the window; only the icon and title keep dragging the pane (startPaneDrag), the buttons stay clickable. Measured, not guessed from
 * the layout: whether a tab bar is above depends on App / the hosting panel. Re-measured when the tab's layout or
 * the window changes; a pane lower down or floating never drags the window.
 */
function usePaneHeadAtTop(on: boolean, tab: Tab) {
  return useWindowDragAtTop(on, tab);
}

/**
 * A bar's quiet stretch drags the window while the bar is in the window's top row in the desktop App (`win`, the style
 * for that stretch; `ref` on the bar): a pane's title bar (usePaneHeadAtTop), the right column's top header (core
 * sections Shell). One rule for every bar up there: its title and icon drag the bar's thing, its empty part the window
 * (the person, 2026-12-11, when the right column's header was a third way: all of it dragged the block and the window
 * couldn't be moved from the top-right). `dep`: what moves the bar when it changes (the tab's layout), measured again.
 */
export function useWindowDragAtTop(on: boolean, dep?: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(false);
  const sidebar = useStore((s) => s.sidebar);
  const bar = on ? nativeTitleBar() : null;
  useLayoutEffect(() => {
    if (!bar) return setTop(false);
    const check = () => setTop(!!ref.current && ref.current.getBoundingClientRect().top < bar.height / 2);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [bar, dep, sidebar]);
  return { ref, win: top ? WIN_DRAG : undefined };
}

/** What a pane's frame hands its title bar (PaneBar) and the pieces on it (PaneGap, PanePath). */
type PaneFrameInfo = {
  pane: PaneLeaf;
  tab: Tab;
  zoomed?: boolean;
  count?: Count;
  /** a split pane that isn't focused: its bar fades (DIM_HEAD) */
  dim: boolean;
  headH: string;
  drag: ReturnType<typeof usePaneDrag>;
};
const PaneFrameContext = createContext<PaneFrameInfo | null>(null);

/**
 * Every pane's box, and the one place what all panes share is wired: a press focuses it, it fades while dragged, and
 * its title bar (PaneBar, inside) moves the pane, closes it on a middle click, drags the window from its quiet stretch,
 * takes the row's height, fades when not focused and ends the same way everywhere. Each kind of pane drew its own bar
 * before and wired these by hand, and one was always missing somewhere: a terminal and a Browser pane had no ×, a
 * Browser pane no middle click, no way back for a hidden right column, a subagent's no window drag (the person,
 * 2026-12-11, chose to unify them). `children` may be a function, for what a pane passes on needing the frame (the
 * Browser pane's pointer-down for a page too small to use).
 */
function PaneFrame({
  pane,
  tab,
  framed,
  zoomed,
  count,
  ghost,
  className,
  children,
  ...rest
}: {
  pane: PaneLeaf;
  tab: Tab;
  framed: boolean;
  zoomed?: boolean;
  count?: Count;
  /** what the pane's drag shows under the pointer */
  ghost: TabGhost;
  className?: string;
  children: React.ReactNode | ((f: PaneFrameInfo) => React.ReactNode);
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children">) {
  const focused = useContext(TabActive) && tab.focus === pane.id;
  const headH = usePaneHeadHeight(framed);
  const drag = usePaneDrag(pane.id, ghost, tab);
  const info: PaneFrameInfo = { pane, tab, zoomed, count, dim: !focused && (framed || !!zoomed), headH, drag };
  return (
    <PaneFrameContext.Provider value={info}>
      <div
        data-pane-id={pane.id}
        className={cn("flex h-full min-h-0 flex-col", framed && "overflow-hidden", drag.dragging && "opacity-40", className)}
        onMouseDown={() => !focused && focusPane(pane.id)}
        {...rest}
      >
        {typeof children === "function" ? children(info) : children}
      </div>
    </PaneFrameContext.Provider>
  );
}

// On a phone both ends line up with the top bar: 16px on the left puts a 16px icon's middle at 24px (= ☰: px-1.5 + a
// 36px button), 12px on the right puts the 24px ⋯'s middle at 24px too (= the + in the top right corner)
const PANE_BAR = "flex shrink-0 items-center gap-2 border-b px-3 text-[12px] max-md:pl-4";

/**
 * A pane's title bar (inside PaneFrame). `children` is what is the pane's own: its icon and title, its stretch
 * (PanePath / PaneGap, else nothing pushes the buttons right and nothing drags the window), its own buttons. The end
 * is every pane's, in one order: zoom's restore, the phone's n/m, the ⋯ (the pane's own `more`, or one with its
 * `items` above the moves every pane has), the × (not on a task alone on screen: `noClose`, hostedClosable), and last,
 * on the top-right pane, the way back for a hidden right column. `hidden`: the phone's top bar says it all instead.
 * Also the bar of BrowserScreen / BrowserOutCard when they are a pane (their `Bar`).
 */
function PaneBar({
  children,
  more,
  items,
  closeTitle,
  noClose,
  hidden,
  className,
}: {
  children: React.ReactNode;
  more?: React.ReactNode;
  items?: React.ReactNode;
  closeTitle?: string;
  noClose?: boolean;
  hidden?: boolean;
  className?: string;
}) {
  const f = useContext(PaneFrameContext)!;
  const { pane, tab, zoomed, count, drag } = f;
  // Alone on a phone's screen, every kind of pane has its n/m and × in the top bar (PhoneBar), in one spot and at one
  // size: each pane kind drawing its own put them in two places at two sizes, and a crowded conversation bar pushed its
  // × off the edge (the person, 2026-12-14). With two panes on screen (a top / bottom split) each keeps its own.
  const alone = usePhone() && phoneRoot(tab).type === "pane";
  return (
    <div
      ref={drag.head}
      data-pane-bar
      // At the window's top the bar drags the window from all of it but what's on it (index.css): the gaps around a tag
      // or between the title and the path looked empty and moved the pane instead (the person, 2026-12-16)
      style={drag.win}
      onPointerDown={drag.onPointerDown}
      onAuxClick={drag.onAuxClick}
      className={cn(PANE_BAR, f.headH, f.dim && DIM_HEAD, hidden && "hidden", className)}
    >
      {children}
      {zoomed && <ZoomRestore />}
      {!alone && <PaneCount count={count} />}
      {more ?? <PaneMore items={items} />}
      {!noClose && !alone && <PaneClose paneId={pane.id} title={closeTitle} />}
      {drag.tail}
    </div>
  );
}

/** The bar's quiet stretch: pushes the buttons right and, at the window's top in the App, drags the window (`win`). */
function PaneGap({ className }: { className?: string }) {
  const f = useContext(PaneFrameContext);
  return <div className={cn("flex-1 self-stretch", className)} style={f?.drag.win} />;
}

/** Below this much room for the path beside what never shrinks (the branch), the bar shows neither. */
const PATH_MIN = 48;

/**
 * Where the pane's thing is (a path, a branch): the stretch on a desktop, hidden on a phone; drags the window too.
 * Its width is only what the bar leaves (flex-1, min-w-0), never its content's, so it can measure itself: on a crowded
 * bar, with too little room for the branch and a few letters of the path, its content goes and the stretch stays (it
 * still drags). Shown anyway, the path faded to nothing and the branch's own icon stood alone, read as a button
 * (the person, 2026-12-14); the composer's options row hides its parts on a narrow box the same way.
 * The content goes with display: none, not just out of sight: the branch (shrink-0) stuck out past this box's right
 * edge, unseen (overflow-hidden) but still a drag region (descendants take app-region, clipping doesn't cut it), over
 * the button after it, and the artifacts folder was dead that way. The bar's buttons are no-drag too (index.css
 * [data-pane-bar]).
 */
function PanePath({ title, children }: { title?: string; children: React.ReactNode }) {
  const f = useContext(PaneFrameContext);
  const box = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(true);
  const [, redo] = useState(0);
  // What it needs, measured while the content shows; for the text it was measured with (a new branch: shown again,
  // measured before paint, so a content that doesn't fit never draws)
  const need = useRef({ w: 0, text: "" });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // flushSync: decided before paint, so the content that doesn't fit isn't drawn for a frame
    const ro = new ResizeObserver(() => flushSync(() => redo((n) => n + 1)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    // Not drawn (a phone hides it): nothing to measure. Squeezed to 0 wide is drawn, and is the case to catch
    if (!el || !el.getClientRects().length) return;
    const text = el.textContent ?? "";
    if (!fit) {
      if (text !== need.current.text || el.clientWidth >= need.current.w) setFit(true);
      return;
    }
    const kids = [...el.children] as HTMLElement[];
    const fixed = kids.reduce((w, k) => w + (getComputedStyle(k).flexShrink === "0" ? k.offsetWidth : 0), 0);
    const gaps = Math.max(kids.length - 1, 0) * parseFloat(getComputedStyle(el).columnGap || "0");
    need.current = { w: fixed + gaps + PATH_MIN, text };
    if (el.clientWidth < need.current.w) setFit(false);
  });
  return (
    <span
      ref={box}
      className={cn(
        "hidden min-w-0 flex-1 items-center gap-2 self-stretch overflow-hidden font-mono text-[11px] text-muted-foreground md:flex",
        !fit && "[&>*]:hidden",
      )}
      title={title}
      style={f?.drag.win}
    >
      {children}
    </span>
  );
}

/** A zoomed pane's way back to the split, on its bar. */
function ZoomRestore() {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-6 shrink-0"
      onClick={toggleZoom}
      title={keyText("zoom") ? t("panes.restoreKey", { key: keyText("zoom") }) : t("panes.restore")}
    >
      <Minimize2 className="size-3.5" />
    </Button>
  );
}

/**
 * The ⋯ of a pane with no menu of its own: its `items` above the moves every pane has. `page`: a panel's page, whose
 * panel may have items for it (a to-do), placed as in a conversation's menu.
 */
function PaneMore({ items, page, noClose }: { items?: React.ReactNode; page?: PanePage; noClose?: boolean }) {
  const { pane, tab, zoomed, count } = useContext(PaneFrameContext)!;
  const moves = { pane, tab, zoomed, count };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-6 shrink-0" title={t("common.more")}>
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items && (
          <>
            {items}
            <DropdownMenuSeparator />
          </>
        )}
        {page ? (
          <PanelMenu pane={pane.id} page={page}>
            {(own) => (
              <>
                {own.main}
                {own.main && <DropdownMenuSeparator />}
                <PaneMoveItems {...moves} low={own.low} end={own.end} noClose={noClose} />
              </>
            )}
          </PanelMenu>
        ) : (
          <PaneMoveItems {...moves} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * What a pane draws, which is what it holds but for two moments of a panel's page becoming a conversation. One the page
 * is starting is drawn from the start (store/begun.ts), the pane still holding the page. One put in its place (core
 * showInCodeView inPane) is drawn once its log is here, the page staying until then: HeldSessionPane, for a pane that
 * showed no conversation before. An empty "loading" chat stood between the two for a moment (the person, 2026-12-30).
 */
function usePaneDrawn(pane: PaneLeaf): PaneLeaf {
  const begun = useStore((s) => !!s.begun[pane.id]);
  const page = useRef<PaneLeaf>(undefined);
  const want = pane.sessionId ?? (begun ? "begun" : "");
  const key = useCaughtUp(want, pane.sessionId ? [pane.sessionId] : [], (k) => !k && !!page.current);
  const drawn = key === want || !page.current ? pane : page.current;
  useEffect(() => {
    page.current = drawn.panel && !begun ? drawn : undefined;
  });
  return useMemo(() => (begun && drawn.panel ? { ...drawn, panel: undefined } : drawn), [begun, drawn]);
}

function PaneView({ pane: held, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const pane = usePaneDrawn(held);
  if (pane.sub) return <SubPaneView pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} />;
  if (pane.term) return <TermPaneView pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} />;
  if (pane.file?.folder) return <FolderPaneView pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} />;
  if (pane.file) return <FilePaneView pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} />;
  if (pane.browser) return <BrowserPaneView pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} />;
  if (pane.panel) return <PanelPaneView pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} />;
  return <HeldSessionPane pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} />;
}

/** Size of the whole pane at the end of a zoom animation in progress (TabView), for PaneBody. */
const PanePin = createContext<{ width: number; height: number } | undefined>(undefined);

/**
 * A pane's content under its title bar. While the pane zooms it's laid out at its final size (clipped by the moving box),
 * so the chat / terminal re-lays out once instead of every frame: minus the 1px frame on each side and the 32px + 1px title bar.
 */
function PaneBody({ children }: { children: React.ReactNode }) {
  const pin = useContext(PanePin);
  return (
    <div className="min-h-0 flex-1 overflow-clip">
      <div className="h-full w-full" style={pin && { width: pin.width - 2, height: pin.height - 35 }}>
        {children}
      </div>
    </div>
  );
}

/** On a phone, how many panes this tab has and which one you're on: the others are off screen, something has to say
 * they're there. A tap cycles to the next one (asked for: one tap beats opening the drawer and picking). It sits
 * right before the ⋯ (or the close button where there is no ⋯) in every kind of pane, so repeated taps cycling through mixed
 * panes stay on one spot. */
function PaneCount({ count }: { count?: Count }) {
  if (!count) return null;
  return (
    <button
      className="shrink-0 rounded-sm border px-1.5 py-px font-mono text-[10px] text-muted-foreground"
      title={t("panes.count")}
      onClick={() => focusPane(count.next)}
    >
      {count.i}/{count.n}
    </button>
  );
}

/** The phone's single-pane title bar: the agent's directory, cut from the front when it doesn't fit (its last segments
 * are the ones that say where), and its branch, which gives way only past half the bar. */
function PhonePath({ path, branch, home, agent }: { path: string; branch?: string; home: string; agent: string }) {
  const shown = home && (path === home || path.startsWith(home + "/")) ? "~" + path.slice(home.length) : path;
  return (
    <>
      {/* The agent icon stays: under ☰, so the path lines up with the top bar's title as the pane title used to.
          Plain 12px text in the body text colour, not the desktop's small grey mono: alone in the bar that read like a
          footnote (asked for) */}
      <AgentIcon agent={agent} className="size-4" />
      {/* Too little room: the path gives way first, all of it, then the branch. The branch held its 45% before, and with
          the tags, the folder and ⋯ beside it the ⋯ went off the screen */}
      <FadeText start className="min-w-0 shrink-[9999] text-foreground" title={path}>
        {shown}
      </FadeText>
      {branch && (
        <span className="flex max-w-[45%] min-w-0 shrink items-center gap-1 text-foreground" title={branch}>
          <GitBranch className="size-3.5 shrink-0" />
          <FadeText className="min-w-0">{branch}</FadeText>
        </span>
      )}
    </>
  );
}

/** 子 agent 的只读面板：标题栏 + 只读的对话。 */
function SubPaneView({ pane, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const sub = pane.sub!;
  const session = useStore((s) => s.sessions[sub.sessionId]);
  const focused = useContext(TabActive) && tab.focus === pane.id;
  const task = session?.tasks?.find((t) => t.toolCallId === sub.toolCallId);
  const title = task?.description || sub.title || t("panes.subAgent");
  return (
    <PaneFrame pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} ghost={{ label: title }}>
      <PaneBar>
        <Bot className="size-4 shrink-0 text-muted-foreground" />
        <FadeText className="min-w-0 shrink-[2] text-muted-foreground">{task?.subagent || t("panes.subAgent")}</FadeText>
        <FadeText className="min-w-0 shrink font-medium">{title}</FadeText>
        {task?.status === "running" && <StatusDot status="running" />}
        <PaneGap />
        {/* Shrinks too (truncated), so in a narrow pane the close button still fits */}
        {session && (
          <button className="min-w-0 max-w-[40%] truncate text-[11px] text-muted-foreground hover:text-foreground" onClick={() => focusSession(session.id)}>
            ← {session.title || basename(session.cwd)}
          </button>
        )}
      </PaneBar>
      <PaneBody>
        {session ? (
          <ChatView key={pane.id} session={session} paneId={pane.id} focused={focused} sub={sub.toolCallId} />
        ) : (
          <div className="py-16 text-center text-[13px] text-muted-foreground">{t("panes.sessionGone")}</div>
        )}
      </PaneBody>
    </PaneFrame>
  );
}

/**
 * A file opened beside the chat (⌥-click on a path): title bar + the same view as the file viewer dialog. Stats the
 * path when it shows and on ↻, so a file the agent rewrote since is read again.
 */
function FilePaneView({ pane, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const path = pane.file!.path;
  const [stat, setStat] = useState<FileStat | null>(null);
  const [err, setErr] = useState("");
  const [rev, setRev] = useState(0);
  useEffect(() => {
    let live = true;
    setErr("");
    api
      .fileStat(path, undefined, pane.file!.host)
      .then((s) => live && setStat(s))
      .catch((e) => live && (setStat(null), setErr(e.message ?? String(e))));
    return () => {
      live = false;
    };
  }, [path, pane.file!.host, rev]);
  return (
    <PaneFrame pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} ghost={{ label: basename(path) }}>
      <PaneBar items={stat && <FileMenuItems stat={stat} />}>
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <FadeText className="min-w-[3em] max-w-[60%] shrink font-medium max-md:max-w-none">{basename(path)}</FadeText>
        <PanePath title={path}>
          <FadeText start className="min-w-0">
            {path}
          </FadeText>
        </PanePath>
        <PaneGap className="md:hidden" />
        <Button variant="ghost" size="icon" className="size-6 shrink-0" title={t("panes.reread")} onClick={() => setRev((r) => r + 1)}>
          <RefreshCw className="size-3.5" />
        </Button>
      </PaneBar>
      <PaneBody>
        <div className="h-full overflow-auto overscroll-contain">
          {stat ? (
            <FileContent key={`${stat.mtime}-${stat.size}`} stat={stat} fill />
          ) : (
            <div className="py-16 text-center text-[13px] text-muted-foreground">{err || t("panes.reading")}</div>
          )}
        </div>
      </PaneBody>
    </PaneFrame>
  );
}

/** A page of the project's own browser beside the chat (components/browser/, docs/dev/BROWSER-PANE.md). */
function BrowserPaneView({ pane, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const b = pane.browser!;
  const focused = useContext(TabActive) && tab.focus === pane.id;
  const fitDrawn = useContext(FloatFitDrawn);
  const viewOnly = useContext(FloatViewOnly);
  // the page moved to a window of its own (BrowserOut): this pane holds its card meanwhile, and stays, since a Browser
  // pane closed closes its page (server/browserpanes.go)
  const out = useBrowserWindows((w) => !!b.tab && w.tabs.includes(b.tab));
  const canPopOut = useBrowserWindows((w) => w.known);
  const url = useBrowserTabs((s) => s.tabs.find((x) => x.tab === b.tab)?.url) ?? b.url;
  const floats = useFloats(tab, pane.id);
  return (
    <PaneFrame
      pane={pane}
      tab={tab}
      framed={framed}
      zoomed={zoomed}
      count={count}
      ghost={{ label: t("browser.empty") }}
      // floating too small to use: the page only shows (FloatViewOnly), and the border says so
      className={cn(viewOnly && "border-dashed")}
    >
      {(f) =>
        out && b.tab ? (
          <BrowserOutCard project={b.project} tab={b.tab} url={url} Bar={PaneBar} Body={PaneBody} />
        ) : (
          <BrowserScreen
            project={b.project}
            tab={b.tab}
            lastURL={b.url}
            paneId={pane.id}
            focused={focused}
            fit={floats ? fitOf(tab.float![pane.id]) : undefined}
            size={b.fit}
            onSize={(fit) => {
              setBrowserFit(pane.id, fit);
              fitPaneWidth(pane.id, fit);
            }}
            onFitDrawn={fitDrawn}
            viewOnly={viewOnly}
            onHeadPointerDown={f.drag.onPointerDown}
            Bar={PaneBar}
            extra={<FloatButton pane={pane} tab={tab} />}
            paneItems={
              <>
                {/* to a window of its own (the App only: it tracks them; not while floating, already out of the way).
                    In the menu with the pane moves, not on the bar: the bar's ↗ read as the same thing as "open in your
                    browser" beside it (user report) */}
                {b.tab && canPopOut && !floats && <PopOutItem project={b.project} tab={b.tab} />}
                <PaneMoveItems pane={pane} tab={tab} zoomed={zoomed} count={count} />
              </>
            }
            Body={PaneBody}
          />
        )
      }
    </PaneFrame>
  );
}

/** Float this pane over the others in the tab (picture-in-picture), or dock it back. Only with another pane to stay docked. */
function FloatItem({ pane, tab }: { pane: PaneLeaf; tab: Tab; count?: Count }) {
  if (usePhone()) return null; // a phone shows one pane at a time: nothing to float over
  const on = !!tab.float?.[pane.id];
  if (!on && !floatable(tab, pane.id)) return null;
  return (
    <DropdownMenuItem onClick={() => toggleFloatPane(pane.id)}>
      {on ? <PanelRight /> : <PictureInPicture2 />} {t(on ? "panes.dock" : "panes.float")}
      <ActionKeys action="float" />
    </DropdownMenuItem>
  );
}

/** Fold this Browser pane to a chip in the tab's corner (floated first when docked); same rules as floating. */
function MinimizeItem({ pane, tab }: { pane: PaneLeaf; tab: Tab }) {
  if (usePhone()) return null;
  if (!tab.float?.[pane.id] && !floatable(tab, pane.id)) return null;
  return (
    <DropdownMenuItem onClick={() => minimizePane(pane.id)}>
      <Minus /> {t("panes.minimize")}
    </DropdownMenuItem>
  );
}

/**
 * The way in and out of floating as a button on the Browser pane's bar. On a floating box it goes back to what the box
 * came from (asked for): opened from its chip it minimizes, lifted out of the split it docks. The other one is in ⋯.
 */
function FloatButton({ pane, tab }: { pane: PaneLeaf; tab: Tab }) {
  if (usePhone()) return null;
  const box = tab.float?.[pane.id];
  if (!box && !floatable(tab, pane.id)) return null;
  const toChip = !!box?.unchipped;
  const label = t(toChip ? "panes.minimize" : box ? "panes.dock" : "panes.float");
  const key = toChip ? "" : keyText("float"); // the shortcut always docks
  const Icon = toChip ? Minus : box ? PanelRight : PictureInPicture2;
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-6 shrink-0"
      title={key ? `${label} (${key})` : label}
      onClick={() => (toChip ? minimizePane(pane.id) : toggleFloatPane(pane.id))}
    >
      <Icon className="size-3.5" />
    </Button>
  );
}

/**
 * The ⋯ menu's part every pane has, in the session pane's order and words: split, terminal, new tab, zoom, to its own tab, close.
 * A pane's own items go above it (the Browser pane's pages). `low`, `end`: a panel's, before the close's line and after
 * it (codeMenu.ts `place`).
 */
function PaneMoveItems({
  pane,
  tab,
  zoomed,
  count,
  low,
  end,
  noClose,
}: {
  pane: PaneLeaf;
  tab: Tab;
  zoomed?: boolean;
  count?: Count;
  low?: React.ReactNode;
  end?: React.ReactNode;
  noClose?: boolean;
}) {
  // A floating pane isn't in the split: splitting it or opening a tab from it means nothing there (asked to drop them)
  // the layout's own: a floated pane isn't in the split on any device, a phone included
  const floating = !!tab.float?.[pane.id];
  return (
    <>
      {!floating && (
        <>
          <DropdownMenuItem onClick={() => (focusPane(pane.id), splitFocused("right"))}>
            <Columns2 /> {t("panes.splitRight")}
            <ActionKeys action="splitRight" />
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => (focusPane(pane.id), splitFocused("down"))}>
            <Rows2 /> {t("panes.splitDown")}
            <ActionKeys action="splitDown" />
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => (focusPane(pane.id), openTerminal("right"))}>
            <SquareTerminal /> {t("keys.splitTerminal")}
            <ActionKeys action="splitTerminal" />
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => runAction("newTab")}>
            <Plus /> {t("panes.newTab")}
            <ActionKeys action="newTab" />
          </DropdownMenuItem>
        </>
      )}
      <FloatItem pane={pane} tab={tab} count={count} />
      {pane.browser && <MinimizeItem pane={pane} tab={tab} />}
      <FitItems pane={pane} tab={tab} />
      {!zoomed && !count && !tab.float?.[pane.id] && leaves(dockedRoot(tab) ?? tab.root).length > 1 && (
        <DropdownMenuItem onClick={() => (focusPane(pane.id), toggleZoom())}>
          <Maximize2 /> {t("panes.zoom")}
          <ActionKeys action="zoom" />
        </DropdownMenuItem>
      )}
      {leaves(tab.root).length > 1 && (
        <DropdownMenuItem onClick={() => paneToTab(pane.id)}>
          <ExternalLink /> {t("panes.toNewTab")}
        </DropdownMenuItem>
      )}
      {low}
      {(end || !noClose) && <DropdownMenuSeparator />}
      {end}
      {!noClose && (
        <DropdownMenuItem onClick={() => closeAt(pane.id)}>
          <X /> {t("panes.closePane")}
          <ActionKeys action="closePane" />
        </DropdownMenuItem>
      )}
    </>
  );
}

/** An artifacts folder beside the chat (components/folder/, docs/dev/ARTIFACTS.md): title bar + the folder view. */
function FolderPaneView({ pane, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const f = pane.file!;
  return (
    <PaneFrame pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} ghost={{ label: basename(f.path) }}>
      <PaneBar>
        <FolderOpen className="size-4 shrink-0 text-brand" />
        <FadeText className="min-w-[3em] max-w-[60%] shrink font-medium max-md:max-w-none">{f.session ? t("folder.open") : basename(f.path)}</FadeText>
        <PaneGap />
      </PaneBar>
      <PaneBody>
        <Folder by={f.session ? { session: f.session } : { dir: f.path }} host={f.host} pane={{ id: pane.id, of: folderId(f) }} />
      </PaneBody>
    </PaneFrame>
  );
}

/** Another panel's page (PaneLeaf.panel, components/PanelPane.tsx): its icon and name, and the page. */
function PanelPaneView({ pane, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const v = pane.panel!;
  const active = useContext(TabActive);
  const onScreen = useStore((s) => codeShown(s)) && active;
  const info = usePanelInfo(v.key);
  const title = panelViewTitle(v.key, v.path, info, v.title);
  // Alone on a phone's screen the top bar (PhoneBar) says its title and has its × and the n/m to its tab's other panes:
  // a bar here only said it again, over the page's own header (three rows of title, the person, 2026-12-09). Alone on
  // the screen, not in the tab: a phone draws a side-by-side split's focused pane only, and an article with a
  // conversation dragged beside it showed the three rows again (2026-12-10: 手机上竟然出现了三个标题)
  const alone = usePhone() && phoneRoot(tab).type === "pane";
  // The screen's right column shows this panel's agent: no button for a second one here
  const away = panelBack(v, info);
  // A conversation the panel's list shows in this pane, in place of the list (core CodeView in another panel's split):
  // the bar is that conversation's, as a conversation's pane has it — its title, status, the panel's tag and menu
  // (docs/dev/OWNERSHIP.md rule 3) — with the way back to the list first
  const chatId = v.session;
  const chat = useStore((s) => (chatId ? s.sessions[chatId] : undefined));
  const chatUnread = useStore((s) => (chatId ? !!s.unread[chatId] : false));
  // Code's "active", as Code sees it (store asCode): the conversation's tab is in Code's layout, not the one on screen
  const chatActive = useStore((s) => (chatId ? activeIds(asCode(s)).includes(chatId) : false));
  const [chatSwitching, setChatSwitching] = useState(false);
  const home = useStore((s) => s.home);
  // What the panel says of the page it shows (core useCodePaneTag / useCodeRowMenu with `page`): an item that isn't a
  // conversation yet has the title bar it will have as one, instead of drawing a second bar under this one (the person,
  // 2026-12-31: 待办的头，和 task 的头不一致)
  const page = useMemo(() => ({ key: v.key, path: v.path ?? "/" }), [v.key, v.path]);
  const tagged = usePaneTags(pane.id, undefined, page).length > 0;
  // Drawn again with the tags (one version for both)
  const { dir, task } = codePageInfo(page);
  // A task alone on its panel's own screen has no ×, whether it is a conversation yet or not (the person, 2026-12-31)
  const ownScreen = useStore((s) => codeHost(s)?.list === "replace" && panelKeyOn(s) === v.key);
  const noClose = !!task && ownScreen && hostedPageAlone(pane.id);
  if (chatId) {
    // Named as the list names it: its title, else its folder (a new one has no title yet)
    const chatTitle = chat ? chat.title || basename(chat.cwd) : "";
    // Another agent carries it on: the new conversation takes its place in its owner's layout (Code's, inCode) and here
    const pickChatAgent = async (agent: string) => {
      if (chatSwitching) return;
      setChatSwitching(true);
      try {
        const next = await switchAgentOf(chatId, agent);
        if (!next) return;
        inCode(() => replaceSessionInPane(chatId, next.id));
        setPaneChat(pane.id, next.id);
      } catch {
        // continueSession reports the error.
      } finally {
        setChatSwitching(false);
      }
    };
    const more = (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-6">
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
          <DropdownMenuItem onClick={() => setPaneChat(pane.id, undefined)}>
            <ChevronLeft /> {t("codeView.back")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <PanelMenu key={chat?.id} pane={pane.id} session={chat} switching={chatSwitching} pickAgent={(a) => void pickChatAgent(a)}>
            {(own) => (
              <>
                {own.main}
                {own.main && chat && <DropdownMenuSeparator />}
                {chat && (
                  <>
                    <ActiveItem session={chat.id} on={chatActive} />
                    <SessionMenuItems session={chat} agent={own.agent} low={own.low} />
                  </>
                )}
                {own.end && <DropdownMenuSeparator />}
                {own.end}
              </>
            )}
          </PanelMenu>
        </DropdownMenuContent>
      </DropdownMenu>
    );
    return (
      <PaneFrame pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} ghost={{ label: chatTitle, agent: chat?.agent }} data-panel-pane={pane.id}>
        {/* Alone on a phone, as a conversation's own pane: the top bar (PhoneBar) has its title and ‹ back, this row
            its path, tag and ⋯ — hidden, the ⋯ (rename, fork, another agent…) had no way in there */}
        <PaneBar more={more}>
          {alone && chat ? (
            <PhonePath path={chat.workdir ?? chat.cwd} branch={chat.branch} home={home} agent={chat.agent} />
          ) : (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="-ml-1.5 size-6 shrink-0"
                title={t("codeView.back")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setPaneChat(pane.id, undefined)}
              >
                <ChevronLeft className="size-4" />
              </Button>
              {chat && <AgentIcon agent={chat.agent} className="size-4" />}
              <FadeText className="min-w-[3em] max-w-[60%] shrink font-medium max-md:max-w-none">{chatTitle}</FadeText>
              {chat && <StatusDot status={dotStatus(chat)} unread={chatUnread} />}
            </>
          )}
          <PaneTag pane={pane.id} session={chatId} />
          <PaneGap />
        </PaneBar>
        <PaneBody>
          <PanelPaneBody pane={pane} onScreen={onScreen} focused={onScreen && tab.focus === pane.id} />
        </PaneBody>
      </PaneFrame>
    );
  }
  return (
    <PaneFrame pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} ghost={{ label: title }} data-panel-pane={pane.id}>
      {/* With tags the bar stays on a phone, as a conversation's does, for them and the ⋯; the title is the top bar's */}
      <PaneBar hidden={alone && !tagged} more={<PaneMore page={page} noClose={noClose} />} noClose={noClose}>
        {/* Its page moved on from where it was opened (an article from a list): the way back, as the list beside it on
            its own screen would be */}
        {alone ? null : away ? (
          <Button
            variant="ghost"
            size="icon"
            className="-ml-1.5 size-6 shrink-0"
            title={t("panelPane.back", { name: panelViewTitle(v.key, v.home, info) })}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => panelHome(pane.id)}
          >
            <ChevronLeft className="size-4" />
          </Button>
        ) : (
          <PanelIcon icon={info?.icon} color={info?.color} className="size-4 shrink-0" />
        )}
        {!alone && <FadeText className="min-w-[3em] max-w-[60%] shrink font-medium max-md:max-w-none">{title}</FadeText>}
        <PaneTag pane={pane.id} page={page} />
        {dir && (
          <PanePath>
            <DirPathTrigger dir={dir} paneId={pane.id} />
          </PanePath>
        )}
        <PaneGap className={dir ? "md:hidden" : undefined} />
      </PaneBar>
      <PaneBody>
        <PanelPaneBody pane={pane} onScreen={onScreen} focused={onScreen && tab.focus === pane.id} />
      </PaneBody>
    </PaneFrame>
  );
}

/** 终端：标题栏 + xterm。标题是 shell 设的窗口标题（OSC 0/2，多数 zsh 主题会设成「用户@机器: 目录」或正在跑的命令），没设就是目录名。 */
function TermPaneView({ pane, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const term = pane.term!;
  const home = useStore((s) => s.home);
  // 坏数据兜底（旧后端配新界面时写进布局的空终端）：没 id 就显示「重开」
  const cwd = term.cwd || home;
  const focused = useContext(TabActive) && tab.focus === pane.id;
  const [osc, setOsc] = useState("");
  useStore((s) => s.addonVersion);
  const title = applyPaneTitle(pane, tab, osc || basename(cwd));
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-6">
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
        <DropdownMenuItem onClick={() => (focusPane(pane.id), openTerminal("right"))}>
          <SquareTerminal /> {t("panes.termRight")}
          {/* ⌘D on a terminal is exactly this (duplicateFocused opens a terminal in the same directory) */}
          <ActionKeys action="duplicateRight" />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => (focusPane(pane.id), openTerminal("down"))}>
          <SquareTerminal /> {t("panes.termDown")}
          <ActionKeys action="duplicateDown" />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => (focusPane(pane.id), openBrowserPane("right"))}>
          <Globe /> {t("keys.splitBrowser")}
          <ActionKeys action="splitBrowser" />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => (focusPane(pane.id), splitFocused("right"))}>
          <Columns2 /> {t("panes.sessionRight")}
          <ActionKeys action="splitRight" />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => (focusPane(pane.id), splitFocused("down"))}>
          <Rows2 /> {t("panes.sessionDown")}
          <ActionKeys action="splitDown" />
        </DropdownMenuItem>
        {/* Through runAction like ⌘T itself: with the overview up that opens a new agent there instead of a tab */}
        <DropdownMenuItem onClick={() => runAction("newTab")}>
          <Plus /> {t("panes.newTab")}
          <ActionKeys action="newTab" />
        </DropdownMenuItem>
        {!zoomed && !count && !tab.float?.[pane.id] && leaves(dockedRoot(tab) ?? tab.root).length > 1 && (
          <DropdownMenuItem onClick={() => (focusPane(pane.id), toggleZoom())}>
            <Maximize2 /> {t("panes.zoom")}
            <ActionKeys action="zoom" />
          </DropdownMenuItem>
        )}
        {leaves(tab.root).length > 1 && (
          // 合并 tab（把 tab 拖进别的 tab）的反操作
          <DropdownMenuItem onClick={() => paneToTab(pane.id)}>
            <ExternalLink /> {t("panes.toNewTab")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => closeAt(pane.id)}>
          <X /> {t("panes.closeTerminal")}
          <ActionKeys action="closePane" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <PaneFrame pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} ghost={{ label: title, term: true }}>
      <PaneBar more={more} closeTitle={t("panes.closeTerminal")}>
        <SquareTerminal className="size-4 shrink-0 text-muted-foreground" />
        {/* The 60% cap leaves room for the path, which a phone hides: there it only left a gap before the ⋯ */}
        <FadeText className="min-w-[3em] max-w-[60%] shrink font-medium max-md:max-w-none">{title}</FadeText>
        <PanePath title={cwd}>
          <DirPathTrigger dir={cwd} host={hostOfId(term.id)} paneId={pane.id} />
        </PanePath>
        <PaneGap className="md:hidden" />
        <AddonSlot name="paneTitle" props={{ pane: paneSnapshot(pane), tab: tabSnapshot(tab) }} />
      </PaneBar>
      <PaneBody>
        {term.id ? (
          <TerminalView key={term.id} paneId={pane.id} termId={term.id} cwd={cwd} focused={focused} onTitle={setOsc} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-muted-foreground">
            {t("panes.termFailed")}
            <Button size="sm" variant="outline" onClick={() => reopenTerminal(pane.id, cwd, term.id)}>
              <SquareTerminal className="size-3.5" />
              {t("panes.reopenIn", { dir: basename(cwd) })}
            </Button>
          </div>
        )}
      </PaneBody>
    </PaneFrame>
  );
}

/**
 * The pane switched to another session (picked from the sidebar) that hasn't loaded yet, or whose cache is behind: keep
 * drawing the session it showed until the new one's first frame is in (lib/catchup). Drawing it right away showed a
 * frame or two of the empty "loading" state, or the stale cache, before the content (reported on a phone).
 */
function HeldSessionPane(props: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const sid = props.pane.sessionId;
  const shown = useCaughtUp(sid, sid ? [sid] : [], (id) => !!get().sessions[id]);
  return <SessionPaneView {...props} pane={shown === sid ? props.pane : { ...props.pane, sessionId: shown }} />;
}

function SessionPaneView({ pane, tab, framed, zoomed, count }: { pane: PaneLeaf; tab: Tab; framed: boolean; zoomed?: boolean; count?: Count }) {
  const session = useStore((s) => (pane.sessionId ? s.sessions[pane.sessionId] : undefined));
  // What it draws: the conversation being started in it already, before there is one to do anything with (store/begun.ts)
  const begun = useStore((s) => s.begun[pane.id]);
  const chat = session ?? begun;
  const unread = useStore((s) => (pane.sessionId ? !!s.unread[pane.sessionId] : false));
  const starting = useStore((s) => !!s.starting[pane.id]);
  const startPage = useStore(startPageOn);
  const inTodo = useStore((s) => !!pane.sessionId && activeIds(s).includes(pane.sessionId));
  const noActive = useStore((s) => codeHost(s)?.list === "replace");
  // Read so the bar follows a panel taking close (it does once its list is up)
  useStore((s) => hostTasks(s));
  // A task alone on screen, which the panel's close doesn't close (hostedClosable: the same rule as ⌘W and the list's ×)
  const taskOnly = noActive && !!session && !hostedClosable(pane.id);
  const agents = useStore((s) => s.agents);
  const home = useStore((s) => s.home);
  // The tab's only pane on a phone: the top bar (PhoneBar) already says its title and status, so this bar says where
  // the agent works instead (asked for: one title per screen, the path the desktop bar has had all along)
  const alone = usePhone() && leaves(tab.root).length === 1;
  const [switchingAgent, setSwitchingAgent] = useState(false);
  useStore((s) => s.addonVersion);
  const focused = useContext(TabActive) && tab.focus === pane.id;
  const front = useWindowInFront();

  // Only while the window is in front: unread is shared, and a pane left focused behind other windows would clear it
  // for every device (lib/front.ts)
  useEffect(() => {
    if (front && focused && pane.sessionId && unread) markRead(pane.sessionId);
  }, [front, focused, pane.sessionId, unread]);
  useEffect(() => {
    if (front && focused && pane.sessionId) noticeSeen(pane.sessionId);
  }, [front, focused, pane.sessionId]);

  const noun = useStore((s) => hostNoun(s)); // a hosting panel's word for a new one (core useCodeNoun)
  const base = chat ? titleNow(chat) || basename(chat.cwd) : starting && pane.draft?.cwd ? basename(pane.draft.cwd) : noun || t("panes.newSession");
  const title = applyPaneTitle(pane, tab, base);
  const pickAgent = async (agent: string) => {
    if (!session || switchingAgent) return;
    setSwitchingAgent(true);
    try {
      await switchAgentInPane(pane.id, session.id, agent);
    } catch {
      // continueSession reports the error.
    } finally {
      setSwitchingAgent(false);
    }
  };

  // The two splits at hand, the rest folded: all of it has a shortcut, or is there by dragging
  const windowItems = (
    <>
      <DropdownMenuItem onClick={() => (focusPane(pane.id), splitFocused("right"))}>
        <Columns2 /> {t("panes.splitRight")}
        <ActionKeys action="splitRight" />
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => (focusPane(pane.id), splitFocused("down"))}>
        <Rows2 /> {t("panes.splitDown")}
        <ActionKeys action="splitDown" />
      </DropdownMenuItem>
      {/* Through runAction like ⌘T itself: with the overview up that opens a new agent there instead of a tab */}
      <DropdownMenuItem onClick={() => runAction("newTab")}>
        <Plus /> {t("panes.newTab")}
        <ActionKeys action="newTab" />
      </DropdownMenuItem>
      <MenuFold icon={<PanelsTopLeft />} label={t("panes.moreWindow")}>
        {session && (
          // ⌘D / ⌘⇧D: a new session like this one (same agent, directory, mode) beside it, the way iTerm duplicates
          <>
            <DropdownMenuItem onClick={() => (focusPane(pane.id), duplicateFocused("right"))}>
              <CopyPlus /> {t("panes.duplicateRight")}
              <ActionKeys action="duplicateRight" />
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => (focusPane(pane.id), duplicateFocused("down"))}>
              <CopyPlus /> {t("panes.duplicateDown")}
              <ActionKeys action="duplicateDown" />
            </DropdownMenuItem>
          </>
        )}
        {/* The project's browser beside this pane (components/browser/) */}
        <DropdownMenuItem onClick={() => (focusPane(pane.id), openBrowserPane("right"))}>
          <Globe /> {t("keys.splitBrowser")}
          <ActionKeys action="splitBrowser" />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => (focusPane(pane.id), openTerminal("right"))}>
          <SquareTerminal /> {t("keys.splitTerminal")}
          <ActionKeys action="splitTerminal" />
        </DropdownMenuItem>
        {!zoomed && !count && !tab.float?.[pane.id] && leaves(dockedRoot(tab) ?? tab.root).length > 1 && (
          <DropdownMenuItem onClick={() => (focusPane(pane.id), toggleZoom())}>
            <Maximize2 /> {t("panes.zoom")}
            <ActionKeys action="zoom" />
          </DropdownMenuItem>
        )}
        {leaves(tab.root).length > 1 && (
          // 合并 tab（把 tab 拖进别的 tab）的反操作
          <DropdownMenuItem onClick={() => paneToTab(pane.id)}>
            <ExternalLink /> {t("panes.toNewTab")}
          </DropdownMenuItem>
        )}
      </MenuFold>
    </>
  );
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-6" title={switchingAgent ? t("panes.switchingAgent") : undefined}>
          {switchingAgent ? <PixelLoader className="size-3.5" /> : <MoreHorizontal className="size-3.5" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
        {/* In parts (the person, 2026-12-31: the one long list was a mess): the panel's own (a task's status and the
            like, lib/codeMenu.ts), the conversation, the window, and last what ends it */}
        <PanelMenu key={session?.id} pane={pane.id} session={session} switching={switchingAgent} pickAgent={pickAgent}>
          {(own) => (
            <>
              {own.main}
              {own.main && <DropdownMenuSeparator />}
              {session ? (
                <>
                  {/* Not where a panel draws the whole list: Code's "active" section isn't there (UnifiedSidebar Row) */}
                  {!noActive && <ActiveItem session={session.id} on={inTodo} />}
                  <SessionMenuItems session={session} paneId={pane.id} agent={own.agent} window={windowItems} low={own.low} />
                </>
              ) : (
                <>
                  {windowItems}
                  {own.low}
                </>
              )}
              {(own.end || !taskOnly) && <DropdownMenuSeparator />}
              {own.end}
              {session && !taskOnly && (
                <DropdownMenuItem onClick={() => closeSession(session.id)}>
                  <CircleX /> {t("panes.closeSession")}
                </DropdownMenuItem>
              )}
              {/* A panel's list of tasks (list="replace") has no tabs to close: a task alone on screen has no close here, as
                  ⌘W does nothing on it (actions/hosted.ts), also beside a Browser pane or a terminal; a task beside another task still closes */}
              {!taskOnly && (
                <DropdownMenuItem onClick={() => closeAt(pane.id)}>
                  <X /> {t("panes.closePane")}
                  <ActionKeys action="closePane" />
                </DropdownMenuItem>
              )}
            </>
          )}
        </PanelMenu>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <PaneFrame pane={pane} tab={tab} framed={framed} zoomed={zoomed} count={count} ghost={{ label: title, agent: chat?.agent }}>
      <PaneBar more={menu} noClose={taskOnly}>
        {alone && chat ? (
          <PhonePath path={chat.workdir ?? chat.cwd} branch={chat.branch} home={home} agent={chat.agent} />
        ) : (
          <>
            {chat || (starting && pane.draft?.agent) ? (
              <AgentIcon agent={chat?.agent ?? pane.draft!.agent!} className="size-4" />
            ) : (
              <PanelTopOpen className="size-3.5 text-muted-foreground" />
            )}
            {/* The 60% cap leaves room for the path, which a phone hides: there it only left a gap before the ⋯ */}
            <FadeText className="min-w-[3em] max-w-[60%] shrink font-medium max-md:max-w-none">{title}</FadeText>
            {/* Said to already, there or not: at work, as it is a moment later */}
            <StatusDot status={begun?.title ? "running" : dotStatus(session)} unread={unread} />
          </>
        )}
        <HostTag session={chat} />
        <PaneTag pane={pane.id} session={pane.sessionId} />
        {session?.pending ? <span className="shrink-0 whitespace-nowrap rounded-sm bg-bad/15 px-1.5 text-[11px] text-bad">{t("panes.waiting")}</span> : null}
        {chat ? (
          <PanePath>
            {/* Where the agent works now (it can move itself, e.g. Claude's EnterWorktree); the branch below is that place's */}
            <DirPathTrigger
              dir={chat.workdir ?? chat.cwd}
              host={chat.host?.id}
              paneId={pane.id}
              title={chat.workdir ? t("panes.workdir", { cwd: chat.cwd }) : chat.cwd}
            />
            {/* 分支不许被截：窄的时候宁可截路径（路径的末段在标题里多半已经看得出来） */}
            {chat.branch && (
              <span className="flex shrink-0 items-center gap-1" title={t("panes.branch", { branch: chat.branch })}>
                <GitBranch className="size-3" />
                <span className="max-w-[16em] truncate">{chat.branch}</span>
              </span>
            )}
          </PanePath>
        ) : null}
        {/* The path is hidden on a phone: without it the ⋯ would follow the title, so a gap there, as in the terminal pane */}
        <PaneGap className={chat ? "md:hidden" : undefined} />
        <AddonSlot name="paneTitle" props={{ pane: paneSnapshot(pane), tab: tabSnapshot(tab) }} />
        {/* Only a panel's task has an artifacts folder; Code's own sessions have none (docs/dev/ARTIFACTS.md) */}
        {session?.artifactsDir && (
          <Button variant="ghost" size="icon" className="size-6 shrink-0" title={t("folder.openHint")} onClick={() => openArtifacts(session.id)}>
            <FolderOpen className="size-3.5" />
          </Button>
        )}
      </PaneBar>
      <PaneBody>
        {chat ? (
          <PaneChat session={chat} paneId={pane.id} focused={focused} />
        ) : starting ? (
          <div className="flex h-full items-center justify-center gap-2 text-[12px] text-muted-foreground">
            <PixelLoader className="size-4" />
            {t("panes.starting", { agent: agents.find((a) => a.id === pane.draft?.agent)?.name ?? pane.draft?.agent ?? "" })}
          </div>
        ) : startPage ? (
          <StartPage key={pane.id + (pane.draft?.cwd ?? "")} pane={pane} focused={focused} />
        ) : (
          <NewSession key={pane.id + (pane.draft?.cwd ?? "")} pane={pane} focused={focused} />
        )}
      </PaneBody>
    </PaneFrame>
  );
}

/** Into Code's "active" list, or out of it. */
function ActiveItem({ session, on }: { session: string; on: boolean }) {
  return (
    <DropdownMenuItem onClick={() => (on ? removeActive(session) : addToActive(session))}>
      {on ? <ListX /> : <ListPlus />} {t(on ? "panes.removeActive" : "panes.addActive")}
    </DropdownMenuItem>
  );
}

type PanelMenuParts = { main: React.ReactNode; agent: React.ReactNode; low: React.ReactNode; end: React.ReactNode };

/**
 * The hosting panel's items for a pane's ⋯ menu, by where they go in it (codeMenu.ts `place`; null: none there), with
 * the conversation's agent switch, the panel's or Gerdr's. A component of its own so the panel is asked when the menu
 * opens (its content mounts then): asked as the title bar draws, the answer was from before the panel had registered,
 * and went stale as the panel's own data moved (a task already in 待验收 still offered 移到待验收).
 */
function PanelMenu({
  pane,
  session,
  page,
  switching = false,
  pickAgent,
  children,
}: {
  pane: string;
  session?: SessionSummary;
  page?: PanePage;
  switching?: boolean;
  pickAgent?: (agent: string) => void;
  children: (own: PanelMenuParts) => React.ReactNode;
}) {
  const panelItems = codeMenuItems(pane, session?.id, page);
  // The panel switches its own secretary so its settings and tracked session move together.
  const panelSwitch = panelItems.find((it) => it.id === "agent" && it.children?.length);
  // A panel's conversation switches too: the new one keeps its tags and instructions, so it stays in the panel (hub
  // handoff.go). A panel that switches its own (the Superagent's tasks and secretary) gives the "agent" item above,
  // which takes this one's place. Not a bot's conversation: a chat has its own switch (core BotGroups' botChatMenu),
  // and its main one runs the agent its panel says, so a switch here would make a second main. Nor a panel's own
  // agent column (workProjectOf).
  const canSwitch = session && !session.tags?.bot && !workProjectOf(session.id) && !panelSwitch;
  const host = canSwitch ? session.host?.id : undefined;
  const agents = useStore((s) => s.agents);
  const [remote, setRemote] = useState<AgentInfo[]>();
  const [remoteError, setRemoteError] = useState("");
  useEffect(() => {
    if (!host) return;
    let active = true;
    api.agents(host).then(
      ({ agents }) => active && setRemote(agents),
      (error) => active && setRemoteError(String(error.message ?? error)),
    );
    return () => {
      active = false;
    };
  }, [host]);

  const items: CodeMenuItem[] = panelItems.flatMap((it) => {
    if (it !== panelSwitch) return [it];
    // The secretary's panel menu uses agent-default for inheritance and agent-<id> for explicit choices.
    const children = it
      .children!.filter((choice) => choice.id !== "agent-default")
      .map((choice) => ({ ...choice, icon: <AgentIcon agent={choice.id.slice("agent-".length)} className="size-4 shrink-0" /> }));
    return children.length ? [{ ...it, label: t("panes.changeAgent"), children }] : [];
  });
  if (canSwitch) {
    const list = host ? (remote ?? []) : agents;
    const children = list
      .filter((a) => a.id !== session.agent)
      .map((a) => ({
        id: a.id,
        label: t("panes.switchToAgent", { agent: a.name }),
        icon: <AgentIcon agent={a.id} info={host ? a : undefined} className="size-4 shrink-0" />,
        disabled: !a.available,
        onSelect: () => pickAgent?.(a.id),
      }));
    items.push({
      id: "changeAgent",
      label: t("panes.changeAgent"),
      icon: <Bot />,
      disabled: switching,
      children: children.length
        ? children
        : [{ id: "unavailable", label: remoteError || t(host && !remote ? "panes.loadingAgents" : "panes.noOtherAgents"), disabled: true }],
    });
  }
  // Second levels folded or unfolded by hand, over the item's own `open`; as it was with the next opening (this mounts
  // with the menu)
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const isOpen = (it: CodeMenuItem) => folds[it.id] ?? !!it.open;
  const draw = (list: CodeMenuItem[]) =>
    list.length ? (
      <>
        {list.map((it) =>
          it.children?.length ? (
            <Fragment key={it.id}>
              <DropdownMenuItem disabled={it.disabled} onSelect={(e) => (e.preventDefault(), setFolds((v) => ({ ...v, [it.id]: !isOpen(it) })))}>
                {it.icon} {it.label}
                <MenuCount n={it.count} />
                <ChevronDown className={cn("ml-auto transition-transform", isOpen(it) && "rotate-180")} />
              </DropdownMenuItem>
              {isOpen(it) && (
                <div className="ml-3 border-l pl-1">
                  {it.children.map((c) => (
                    <ConfirmMenuItem key={c.id} as={DropdownMenuItem} item={c} />
                  ))}
                </div>
              )}
            </Fragment>
          ) : (
            <ConfirmMenuItem key={it.id} as={DropdownMenuItem} item={it} />
          ),
        )}
      </>
    ) : null;
  const isAgent = (it: CodeMenuItem) => ["agent", "bot-agent", "changeAgent"].includes(it.id);
  const at = (place?: CodeMenuItem["place"]) => items.filter((it) => !isAgent(it) && it.place === place);
  return children({ main: draw(at()), agent: draw(items.filter(isAgent)), low: draw(at("low")), end: draw(at("end")) });
}

/**
 * The hosting panel's tag after a pane's title (lib/codeMenu.ts CodePaneTag): a task's number and where it stands,
 * and the menu to move it. Two tasks side by side looked the same in their title bars, and on a phone, with the list
 * in the drawer, an open conversation said nothing of its status at all.
 */
function PaneTag({ pane, session, page }: { pane: string; session?: string; page?: PanePage }) {
  return (
    <>
      {usePaneTags(pane, session, page).map((tag, i) => (
        <OnePaneTag key={i} tag={tag} />
      ))}
    </>
  );
}

function usePaneTags(pane: string, session?: string, page?: PanePage): CodePaneTag[] {
  useSyncExternalStore(subscribePaneTags, paneTagVersion);
  // The panel showing or not, and which one, decides whether there is a tag at all
  useStore((s) => `${Object.keys(s.codeHosts).join()}/${JSON.stringify(s.workPanels)}`);
  return codePaneTags(pane, session, page);
}

function OnePaneTag({ tag }: { tag: CodePaneTag }) {
  const chip = (
    <span
      title={tag.title}
      className={cn(
        "flex h-5 shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] whitespace-nowrap [&_svg]:size-3",
        tag.tone === "warn"
          ? "bg-warn/15 text-warn"
          : tag.tone === "ok"
            ? "bg-ok/12 text-ok"
            : tag.tone === "brand"
              ? "bg-brand/12 text-brand"
              : "bg-muted text-muted-foreground",
        tag.items?.length && "cursor-pointer hover:brightness-125",
      )}
    >
      {tag.icon}
      {tag.short == null ? (
        tag.label
      ) : (
        <>
          <span className="max-md:hidden">{tag.label}</span>
          {tag.short && <span className="md:hidden">{tag.short}</span>}
        </>
      )}
    </span>
  );
  if (!tag.items?.length) return chip;
  return (
    <DropdownMenu>
      {/* Not a drag of the pane (the title bar drags it), not a focus change: just the menu */}
      <DropdownMenuTrigger asChild onPointerDown={(e) => e.stopPropagation()}>
        <button className="shrink-0 rounded-full outline-none">{chip}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[min(28rem,90vw)]">
        {tag.items.map((it) => (
          <ConfirmMenuItem key={it.id} as={DropdownMenuItem} item={it} truncate />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A pane's conversation, scrolled to a card when the hosting panel asks (core jumpInCode: a 等你 tag's item going to
 * the question it names).
 */
function PaneChat({ session, paneId, focused }: { session: SessionSummary; paneId: string; focused: boolean }) {
  useSyncExternalStore(subscribeCodeJumps, codeJumpVersion);
  const jump = codeJump(session.id);
  const focus = useMemo(
    () => (jump ? { match: (p: GPart) => cardOf(p)?.ref === jump.ref, seq: jump.seq } : undefined),
    [jump?.ref, jump?.seq], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // The same chat before and after a conversation begun here is there (lib/begun.ts)
  return <ChatView key={keyOf(session.id)} session={session} paneId={paneId} focused={focused} focus={focus} />;
}
