import { useLayoutEffect, useRef, useState } from "react";
import { Ellipsis, Folder, Pin, Search } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useVvhStyle } from "@/lib/phone";
import { get } from "@/lib/store";
import { workProjectOf } from "@/lib/work";
import { useWorkspaceDrag } from "./useWorkspaceDrag";
import { Input } from "./ui/input";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "./ui/sheet";

type Dir = { id: string; name: string; cwd: string; color?: string };

function readPaths(key: string): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(saved)) return saved.filter((p) => typeof p === "string");
  } catch {}
  return [];
}

function savePaths(key: string, paths: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(paths));
  } catch {}
}

const draggable =
  "relative cursor-grab select-none [-webkit-touch-callout:none] data-[dragging]:z-10 data-[dragging]:cursor-grabbing data-[dragging]:bg-accent data-[dragging]:transition-none data-[insert]:before:pointer-events-none data-[insert]:before:absolute data-[insert]:before:z-20 data-[insert]:before:rounded data-[insert]:before:bg-brand";

export function PhoneWorkspacePicker({
  dirs,
  current,
  home,
  scope,
  onPick,
  onStart,
}: {
  dirs: Dir[];
  current: string;
  home: string;
  scope: string;
  onPick: (cwd: string) => void;
  onStart: (cwd: string) => void;
}) {
  const key = "gerdr.workspacePins." + scope;
  const [pins, setPins] = useState(() => readPaths(key));
  const orderKey = "gerdr.workspaceOrder." + scope;
  const [order, setOrder] = useState(() => readPaths(orderKey));
  const [open, show] = useState(false);
  const [query, search] = useState("");
  const style = useVvhStyle(open);
  // Freeze the order for this draft. Background activity must not move a shortcut between taps.
  const [recent, setRecent] = useState(() => {
    const paths = new Set(dirs.map((d) => d.cwd));
    const last = new Map<string, number>();
    for (const s of Object.values(get().sessions)) {
      if (!s.host && paths.has(s.cwd) && !workProjectOf(s.id)) last.set(s.cwd, Math.max(s.updatedAt, last.get(s.cwd) ?? 0));
    }
    return [current, ...Array.from(last.keys()).sort((a, b) => last.get(b)! - last.get(a)!)];
  });
  const byPath = new Map(dirs.map((d) => [d.cwd, d]));
  const ordered: Dir[] = [];
  for (const path of [...pins, ...order, ...recent, ...byPath.keys()]) {
    const dir = byPath.get(path);
    if (dir) {
      ordered.push(dir);
      byPath.delete(path);
    }
  }
  const save = (nextPins: string[], nextOrder: string[]) => {
    setPins(nextPins);
    setOrder(nextOrder);
    savePaths(key, nextPins);
    savePaths(orderKey, nextOrder);
  };
  const togglePin = (cwd: string) => {
    const next = pins.includes(cwd) ? pins.filter((p) => p !== cwd) : [cwd, ...pins];
    save(
      next,
      order.filter((p) => p !== cwd),
    );
  };
  const move = (from: string, to: string) => {
    const paths = ordered.map((d) => d.cwd);
    const a = paths.indexOf(from),
      b = paths.indexOf(to);
    if (a < 0 || b < 0 || a === b) return;
    paths.splice(a, 1);
    paths.splice(b, 0, from);
    // Crossing the pinned boundary changes only the moved folder. Keep the untouched tail in recency order.
    const pinned = new Set(pins);
    if (pinned.has(to)) pinned.add(from);
    else pinned.delete(from);
    const nextPins = paths.filter((p) => pinned.has(p));
    const nextOrder = paths.filter((p, i) => !pinned.has(p) && (i <= Math.max(a, b) || order.includes(p)));
    save(nextPins, nextOrder);
  };
  const drag = useWorkspaceDrag(move);
  const dragProps = (d: Dir, i: number, limit: number) => ({
    "data-dir": d.cwd,
    ...drag,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (!e.altKey || !["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(e.key)) return;
      e.stopPropagation();
      e.preventDefault();
      const target = i + (e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1);
      if (target >= 0 && target < limit) move(d.cwd, ordered[target].cwd);
    },
  });
  const q = query.trim().toLowerCase();
  const path = (d: Dir) => (home && (d.cwd.startsWith(home + "/") || d.cwd.startsWith(home + "\\")) ? "~" + d.cwd.slice(home.length) : d.cwd);
  const matches = ordered.filter((d) => !q || [d.name, d.cwd, path(d)].some((s) => s.toLowerCase().includes(q)));
  const folder = (d: Dir) => <Folder className="size-3.5 shrink-0 text-muted-foreground" style={{ color: d.color }} />;
  // The page is at most 32rem wide. Even one-letter names fit fewer than 12 per row.
  const shortcuts = ordered.slice(0, 24);
  const row = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(0);
  useLayoutEffect(() => {
    const box = row.current!;
    const labels = Array.from(box.querySelectorAll("[data-dir-label]"));
    const more = box.lastElementChild!;
    // Each line shares spare width between buttons. Measure the unexpanded labels
    // so the previous line layout cannot affect which shortcuts will fit next.
    const measure = () => {
      const width = box.getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
      const end = more.getBoundingClientRect().width + gap;
      let used = 0,
        second = false,
        count = 0;
      for (const label of labels) {
        const size = label.getBoundingClientRect().width + 2; // button borders
        if (!second && used + size > width) {
          second = true;
          used = 0;
        }
        if (second && used + size + end > width) break;
        used += size + gap;
        count++;
      }
      setVisible(count);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [box, ...labels, more]) observer.observe(el);
    return () => observer.disconnect();
  }, [dirs, pins, order, recent]);
  const chip = "flex h-7 shrink-0 items-center justify-center rounded-md border text-[12px] transition-colors";
  return (
    <div ref={row} className="relative flex flex-wrap gap-1.5 [container-type:inline-size]">
      {shortcuts.map((d, i) => (
        <button
          key={d.id}
          {...(i < visible && dragProps(d, i, visible))}
          type="button"
          className={cn(
            chip,
            draggable,
            "data-[insert]:before:inset-y-0.5 data-[insert]:before:w-0.5 data-[insert=before]:before:-left-[5px] data-[insert=after]:before:-right-[5px]",
            "w-max grow",
            // Outside the flow and tab order, but still measurable after a resize.
            i >= visible && "invisible absolute top-0 left-0",
            d.cwd === current ? "border-brand bg-brand/8" : "hover:bg-accent",
          )}
          aria-pressed={d.cwd === current}
          title={path(d)}
          onClick={() => onPick(d.cwd)}
          onDoubleClick={() => onStart(d.cwd)}
        >
          <span data-dir-label className="flex w-max max-w-[min(12rem,calc(100cqw-2.5rem))] items-center gap-1 px-2">
            {folder(d)}
            <span className="truncate">{d.name}</span>
          </span>
        </button>
      ))}
      <Sheet
        open={open}
        onOpenChange={(v) => {
          show(v);
          if (v) search("");
        }}
      >
        <SheetTrigger asChild>
          <button
            type="button"
            className={cn(chip, "ml-auto w-8 text-muted-foreground hover:bg-accent")}
            aria-label={t("newSession.pickWorkspace")}
            title={t("common.more")}
          >
            <Ellipsis className="size-4" />
          </button>
        </SheetTrigger>
        <SheetContent
          side="bottom"
          aria-describedby={undefined}
          style={style}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="max-h-[min(68dvh,calc(var(--vvh,100dvh)-1rem))] gap-2 rounded-t-xl px-3 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        >
          <SheetTitle className="px-1 text-[15px]">{t("newSession.pickWorkspace")}</SheetTitle>
          <div className="relative">
            <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              className="h-8 pl-8 placeholder:text-[13px]"
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder={t("newSession.searchWorkspace")}
            />
          </div>
          {/* Size by the original h-9 rows so filtering never moves the search field. */}
          <div data-dir-list className="min-h-0 overflow-y-auto overscroll-contain" style={{ height: `${ordered.length * 2.25}rem` }} key={q}>
            {!matches.length && <p className="p-3 text-center text-sm text-muted-foreground">{t("newSession.noWorkspace")}</p>}
            {matches.map((d, i) => {
              const pinned = pins.includes(d.cwd);
              const label = t(pinned ? "newSession.unpinWorkspace" : "newSession.pinWorkspace", { name: d.name });
              const full = path(d);
              const parent = full.endsWith("/" + d.name) ? full.slice(0, -d.name.length - 1) || "/" : full;
              return (
                <div key={d.id} className={cn("flex items-center rounded-md", d.cwd === current && "bg-brand/10 text-brand")}>
                  <button
                    type="button"
                    {...(!q && dragProps(d, i, ordered.length))}
                    className={cn(
                      "flex h-9 min-w-0 flex-1 items-center gap-2 px-2 text-[13px]",
                      !q && draggable,
                      "data-[insert]:before:inset-x-1 data-[insert]:before:h-0.5 data-[insert=before]:before:top-0 data-[insert=after]:before:bottom-0",
                    )}
                    title={full}
                    aria-pressed={d.cwd === current}
                    onClick={() => {
                      setRecent([d.cwd, ...recent.filter((p) => p !== d.cwd)]);
                      onPick(d.cwd);
                      show(false);
                    }}
                  >
                    {folder(d)}
                    <span className="max-w-[60%] shrink-0 truncate">{d.name}</span>
                    <span className="truncate text-[11px] text-muted-foreground" dir="rtl">
                      <bdi dir="ltr">{parent}</bdi>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="flex size-9 shrink-0 items-center justify-center text-muted-foreground"
                    aria-label={label}
                    title={label}
                    aria-pressed={pinned}
                    onClick={() => togglePin(d.cwd)}
                  >
                    <Pin className={cn("size-3.5", pinned ? "fill-current text-foreground/80" : "opacity-60")} />
                  </button>
                </div>
              );
            })}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
