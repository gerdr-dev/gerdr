import { useEffect } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bot, Pencil, Plus, RefreshCw, SlidersHorizontal, Smile, Trash2 } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { currentSpace } from "@/lib/layout";
import { codeKey, movePanel, railItems, usePanels, type Panel } from "@/lib/panels";
import { set, setComposed, setMode, setWorkPanel, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { PanelIcon } from "./PanelIcon";
import { t } from "@/lib/i18n";
import { askAgentToEditPanel, removePanel, updatePanel } from "@/lib/panelActions";
import { useBadges } from "@/lib/badges";
import { SpaceDropLine, startSpaceDrag } from "./SpaceDrag";
import { continueOpenDrag } from "./TabDrag";
import { placeLeaf } from "@/lib/actions";

/**
 * One button per panel of the project on screen, under Code: its own Work (the briefcase), then each panel installed
 * or added (its first letters, its name in the tooltip). Right-click: update it from the repository it came from,
 * remove it (to the trash). The rail stacks them (axis y); the phone drawer's header lays them in a row.
 * Dragged along the list they reorder, like the projects above them (SpaceDrag.tsx); the menu has move up / down for a
 * touch screen. The parent is the list: `data-space-list={panelList(size)}` and `relative`.
 * Code is one of them in this: drawn at its place in the order (codeAt), dragged and moved the same way (asked for: no
 * special case). Its look and click stay the caller's (`code.button`, handed the props that make it draggable).
 * A panel's button pulled sideways off the list becomes a drag into the main area: dropped on a pane, the panel's home
 * opens as a new split beside it, as a tile does (core/sections.tsx Tile; the person asked for the rail to do the same).
 */
export const panelList = (size: "rail" | "row") => `panels-${size}`;

type DragProps = { "data-space-id": string; onPointerDown: (e: React.PointerEvent<HTMLElement>) => void };

export function PanelButtons({
  className,
  size = "rail",
  code,
}: {
  className: (on: boolean) => string;
  size?: "rail" | "row";
  /** The Code button: `button` spreads the drag props onto its <button>; `tip` is its tooltip. */
  code: { button: (p: DragProps) => React.ReactElement; tip: React.ReactNode };
}) {
  const space = useStore((s) => currentSpace(s.layout));
  const { panels, codeAt, loaded } = usePanels(space);
  const mode = useStore((s) => s.mode);
  const chosen = useStore((s) => s.workPanels[space] ?? "");
  // A panel on its base's screen (lib/compose.ts) is the one lit, not its base, which is what workPanels / mode show
  const composed = useStore((s) => s.composed[space] ?? "");
  // The chosen one is gone (removed here or elsewhere, the project's own Work too): the first there is
  const cur = !loaded || panels.some((p) => p.name === chosen) ? chosen : (panels[0]?.name ?? "");
  useEffect(() => {
    if (cur !== chosen) setWorkPanel(space, cur);
  }, [cur, chosen, space]);
  return (
    <>
      {railItems(panels, codeAt).map((p, i, all) =>
        p ? (
          <PanelButton
            key={p.key}
            p={p}
            i={i}
            n={all.length}
            on={composed ? p.name === composed : mode === "work" && p.name === cur}
            className={className}
            size={size}
            space={space}
          />
        ) : (
          <CodeButton key="." code={code} i={i} n={all.length} size={size} space={space} />
        ),
      )}
      <SpaceDropLine list={panelList(size)} axis={size === "rail" ? "y" : "x"} />
      {/* Add one: install it from a repository, or a blank one to build (WorkSourceDialog). Not on a phone's row: it
          crowds the switch there, and adding a panel is a rare thing done from Settings → Panels */}
      {size === "rail" && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label={t("workSource.add")}
              className={cn(className(false), "opacity-70 hover:opacity-100")}
              onClick={() => set({ dialog: { kind: "workSource", project: space, action: "install" } })}
            >
              <Plus className={size === "rail" ? "size-3.5" : "size-3"} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{t("workSource.add")}</TooltipContent>
        </Tooltip>
      )}
    </>
  );
}

/** Code in the panels' list: its own button (the caller's), with the drag and the move up / down the panels have. */
function CodeButton({
  code,
  i,
  n,
  size,
  space,
}: {
  code: { button: (p: DragProps) => React.ReactElement; tip: React.ReactNode };
  i: number;
  n: number;
  size: "rail" | "row";
  space: string;
}) {
  const axis = size === "rail" ? "y" : "x";
  const key = codeKey(space);
  const btn = code.button({ "data-space-id": key, onPointerDown: (e) => startSpaceDrag(e, key, axis, (k, to) => movePanel(space, k, to)) });
  return (
    <ContextMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <ContextMenuTrigger asChild>{btn}</ContextMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side={size === "rail" ? "right" : "bottom"}>{code.tip}</TooltipContent>
      </Tooltip>
      <ContextMenuContent collisionPadding={8} className="max-w-[calc(100vw-16px)]">
        <MoveItems i={i} n={n} axis={axis} move={(to) => movePanel(space, key, to)} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Move up / down (left / right in a row): dragging's stand-in on a touch screen. */
function MoveItems({ i, n, axis, move }: { i: number; n: number; axis: "x" | "y"; move: (to: number) => void }) {
  const [Back, Fwd] = axis === "y" ? [ArrowUp, ArrowDown] : [ArrowLeft, ArrowRight];
  return (
    <>
      {i > 0 && (
        <ContextMenuItem onClick={() => move(i - 1)}>
          <Back /> {axis === "y" ? t("spaceSwitcher.moveUp") : t("spaceSwitcher.moveLeft")}
        </ContextMenuItem>
      )}
      {i < n - 1 && (
        <ContextMenuItem onClick={() => move(i + 1)}>
          <Fwd /> {axis === "y" ? t("spaceSwitcher.moveDown") : t("spaceSwitcher.moveRight")}
        </ContextMenuItem>
      )}
    </>
  );
}

function PanelButton({
  p,
  i,
  n,
  on,
  className,
  size,
  space,
}: {
  p: Panel;
  i: number;
  n: number;
  on: boolean;
  className: (on: boolean) => string;
  size: "rail" | "row";
  space: string;
}) {
  const axis = size === "rail" ? "y" : "x";
  const src = p.source;
  const label = p.title;
  // A panel with a base asked for this way shows its base (lib/compose.ts); the mark of one on screen goes first, as
  // picking its base itself means the base alone
  const go = () => {
    setComposed(space, "");
    setWorkPanel(space, p.name);
    setMode("work");
  };
  const update = () => updatePanel(p.key);
  const remove = () => removePanel({ key: p.key, title: label });
  const badge = useBadges((s) => s.byPanel[p.key]);
  return (
    <ContextMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <ContextMenuTrigger asChild>
            <button
              data-space-id={p.key}
              aria-label={label}
              aria-pressed={on}
              className={cn(className(on), "relative")}
              onClick={go}
              onPointerDown={(e) =>
                startSpaceDrag(
                  e,
                  p.key,
                  axis,
                  (key, to) => movePanel(space, key, to),
                  (start) => continueOpenDrag(start, { open: (to) => placeLeaf({ panel: { key: p.key } }, to) }, { label }),
                )
              }
            >
              <PanelIcon icon={p.icon} color={p.color} title={p.title} className={size === "rail" ? "size-4" : "size-3.5"} />
              <PanelBadge panel={p.key} />
            </button>
          </ContextMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side={size === "rail" ? "right" : "bottom"}>{badge ? t("panelBadge.tooltipN", { name: label, n: badge }) : label}</TooltipContent>
      </Tooltip>
      {/* Never wider than the screen, kept off its edges: on a phone the long-pressed button sits near the right edge,
          and a menu wider than the room left of it ran off the screen */}
      <ContextMenuContent collisionPadding={8} className="max-w-[calc(100vw-16px)]">
        <ContextMenuItem onClick={() => set({ dialog: { kind: "rename", target: "panel", id: p.key, value: p.title } })}>
          <Pencil /> {t("panelSettings.rename")}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => set({ dialog: { kind: "panelIcon", key: p.key, title: label, icon: p.icon, color: p.color } })}>
          <Smile /> {t("panelIcon.menu")}
        </ContextMenuItem>
        {src?.git && src.remote && (
          <ContextMenuItem onClick={update} title={src.remote}>
            <RefreshCw /> {t("workSource.menuUpdate")}
          </ContextMenuItem>
        )}
        {p.dir && (
          <ContextMenuItem onSelect={() => askAgentToEditPanel(p)}>
            <Bot /> {t("panelSettings.askAgentShort")}
          </ContextMenuItem>
        )}
        <MoveItems i={i} n={n} axis={axis} move={(to) => movePanel(space, p.key, to)} />
        <ContextMenuItem variant="destructive" onClick={remove}>
          <Trash2 /> {t("workSource.menuRemove")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => set({ dialog: { kind: "settings", tab: "panels" } })}>
          <SlidersHorizontal /> {t("workSource.menuSettings")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * The panel's badge (ctx.badge, `gerdr panel badge`; lib/badges.ts): a dot like the inbox's, or its number in a small
 * pill over the icon's corner. Goes once the user looks at the panel (WorkView useClearBadge).
 */
function PanelBadge({ panel }: { panel: string }) {
  const n = useBadges((s) => s.byPanel[panel]);
  if (n === undefined) return null;
  if (n <= 0) return <span className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-bad" />;
  return (
    <span className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-bad px-1 text-[9px] leading-none font-semibold text-white tabular-nums">
      {n > 99 ? "99+" : n}
    </span>
  );
}
