import { Check, ChevronDown, ChevronRight, Loader2, Pin, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import { useTouchMenu } from "../ui/touch-menu";
import { cn } from "../utils";
import { t } from "../i18n";

// The model's button with the agent's icon in it (ChatHost.agentIcon): a pill with a surface of its own, the one
// coloured thing in the composer's row, so who you are talking to is read at a glance. The other dropdowns stay
// plain text
const CHIP = "gap-1.5 rounded-full border border-border/60 bg-muted/50 pl-1.5 pr-2 text-foreground/90 hover:bg-muted data-[state=open]:bg-muted";

export type Opt = {
  value: string;
  name: string;
  description?: string;
  /** Before the name (an agent's) */
  icon?: ReactNode;
  /** Listed, with its description saying why, but can't be picked */
  disabled?: boolean;
};

// 输入框底下那几个小下拉（模式 / 模型 / 思考强度）。不用 Select：Select 的触发器会把选项里的
// 说明文字也一起显示出来，挤成两行；这里触发器只显示名字，说明只在展开的列表里。
// 列表底下的「设为新会话的默认」：把这一项现在的值存成这种 agent 新开会话时的默认（lib/defaults.ts）。
export function OptionMenu({
  agentName,
  label,
  value,
  options,
  onChange,
  defaultValue,
  onSetDefault,
  actual,
  icon,
  lead,
  onClosed,
}: {
  /** The agent's icon: makes the button the model's pill (CHIP) */
  icon?: ReactNode;
  /** An icon before the name, without the pill: for a menu that stands among a page's other buttons */
  lead?: ReactNode;
  /** The menu is gone, whether something was picked or not: a page puts the caret back where it was */
  onClosed?: () => void;
  /** The value really in effect, when it isn't value (OptGroup.actual) */
  actual?: string;
  agentName: string;
  label: string;
  value: string;
  options: Opt[];
  onChange: (v: string) => void;
  defaultValue?: string;
  onSetDefault?: () => void;
}) {
  const cur = options.find((o) => o.value === value);
  const act = actual !== undefined && actual !== value ? options.find((o) => o.value === actual) : undefined;
  const menu = useTouchMenu();
  return (
    <DropdownMenu {...menu.rootProps}>
      <DropdownMenuTrigger
        {...menu.triggerProps}
        className={cn(
          "flex h-7 min-w-0 max-w-44 items-center gap-1 rounded-md px-1.5 text-[12px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[state=open]:bg-muted max-md:max-w-none max-md:shrink-0",
          icon && CHIP,
        )}
      >
        {icon ?? lead}
        {/* Not in effect yet: the chosen name with a "*" (the one running is in the menu; "Default → Auto" took a
            phone's whole row) */}
        <span className={cn("truncate", act && "text-warn")}>
          {cur?.name ?? (value || label)}
          {act && "*"}
        </span>
        {/* None on a phone under the chat's box: that row is only so wide, and the name needs it */}
        <ChevronDown className={cn("size-3 shrink-0 opacity-60", !lead && "max-md:hidden")} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-96 w-72 overflow-auto rounded-xl p-1.5"
        onCloseAutoFocus={(e) => (e.preventDefault(), onClosed?.())}
        onInteractOutside={menu.onInteractOutside}
      >
        <DropdownMenuLabel className="px-2.5 text-[11px] font-normal text-muted-foreground">{label}</DropdownMenuLabel>
        {options.map((o) => (
          <DropdownMenuItem key={o.value || "__"} onClick={() => onChange(o.value)} className="gap-3 px-2.5 max-md:py-2">
            <OptLine o={o} value={value} actual={act?.value} />
          </DropdownMenuItem>
        ))}
        {onSetDefault && <SetDefaultItem agent={agentName} values={cur?.name ?? value} same={value === defaultValue} onClick={onSetDefault} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// A model's version and family from its name: "Opus 4.8" → opus [4, 8], "GPT-6.1 Terra" → gpt terra [6, 1]. A
// leading "Claude" is dropped: Claude Code names some "Claude Opus 5.5" and others "Opus 5" in the same list
const VERSION = /(?:^|[\s-])v?(\d+(?:\.\d+)*)(?=$|[\s-])/;
function versionOf(name: string): { fam: string; ver: number[] } | undefined {
  const m = VERSION.exec(name);
  if (!m) return undefined;
  const fam = (name.slice(0, m.index) + " " + name.slice(m.index + m[0].length))
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .filter((w, i) => w && !(i === 0 && w === "claude"))
    .join(" ");
  return fam ? { fam, ver: m[1].split(".").map(Number) } : undefined;
}

const newer = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
};

// Which options an agent's long model list folds away: an option named "<family> <version>" (versionOf) with a newer one of the
// same family in the list (Claude Code lists every Opus / Sonnet / Haiku / Fable it ever had, a dozen lines of
// scrolling for the three or four anyone picks). The chosen one, the one in effect and names without a version
// (Default, effort levels, modes) always stay. Name-based, so it works for any agent without the host saying so.
export function olderOptions(options: Opt[], keep: (string | undefined)[]): Set<string> {
  const latest = new Map<string, number[]>();
  const parsed = options.map((o) => {
    const p = versionOf(o.name);
    if (!p) return undefined;
    const { fam, ver } = p;
    const cur = latest.get(fam);
    if (!cur || newer(ver, cur)) latest.set(fam, ver);
    return { fam, ver };
  });
  const out = new Set<string>();
  options.forEach((o, i) => {
    const p = parsed[i];
    if (p && newer(latest.get(p.fam)!, p.ver) && !keep.includes(o.value)) out.add(o.value);
  });
  return out;
}

// Effort levels from least to most, by name: agents put their default first ("Extra high, Low, Medium…"), which reads as
// a mistake once they stand side by side
const LEVELS = ["off", "none", "minimal", "low", "medium", "high", "extra high", "extra", "xhigh", "max", "ultra"];

// The panel's width; EDGE: what it keeps from the window's sides
const PANEL = 340;
const EDGE = 8;
const panelWidth = () => Math.min(PANEL, window.innerWidth - EDGE * 2);

// What is picked in the model's strip, and the slider's thumb: one white thing on a grey track, no colour (user's choice)
const PICKED = "bg-background text-foreground shadow-sm dark:bg-foreground dark:text-background";

// 12px throughout, as the context details beside it (user ask)
const ROW = "gap-3 px-2.5 py-1.5 text-[12px] max-md:py-2";

// One group of the panel: one line, its name and what is picked. The rest is in a second dropdown (OptList), so nothing
// is changed by a stray tap and the panel stays a few lines however many models there are. Levels (reasoning effort)
// are a slider, and the newest models stand side by side: those two are what gets changed, each as often as the other
// (the person's own conversations, 2027-01-02), so both are one tap. A strip for every group was tried and was ugly.
function GroupRow({ g }: { g: OptGroup }) {
  // The pick shows at once, not when the agent has taken it; given up after a while, in case it never does
  const [want, setWant] = useState<{ v: string; from: string }>();
  useEffect(() => {
    if (!want) return;
    const timer = setTimeout(() => setWant(undefined), 5000);
    return () => clearTimeout(timer);
  }, [want]);
  const value = want?.from === g.value ? want.v : g.value;
  const pick = (v: string) => {
    if (v === value || g.locked) return;
    setWant({ v, from: g.value });
    g.onChange(v);
  };
  const levels = levelsOf(g.options, value);
  if (levels) return <LevelRow g={g} levels={levels} value={value} onPick={pick} />;
  const strip = g.id === "model" ? stripOf(g.options, [value, actualOf({ ...g, value }) ? g.actual : undefined]) : undefined;
  return <ListRow g={g} strip={strip} value={value} onPick={pick} />;
}

let ruler: CanvasRenderingContext2D | null | undefined;
function textWidth(s: string): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return s.length * 7;
  ruler.font = `500 12px ${getComputedStyle(document.body).fontFamily}`;
  return ruler.measureText(s).width;
}

// The models that stand side by side: the newest of each family, four at most and no more than fit, the picked one always
// among them. Worked out, not measured after drawing: no frame with too many. undefined: names too long for two.
function stripOf(options: Opt[], keep: (string | undefined)[]): { o: Opt; name: string }[] | undefined {
  const older = olderOptions(options, keep);
  const recent = options.filter((o) => !older.has(o.value) && (!o.disabled || keep.includes(o.value)));
  // "GPT-6.3-Astra", "GPT-6.2-Sol"…: the word they all start with says nothing here, and four wouldn't fit with it
  const first = /^([^\s-]+)[\s-]./.exec(recent[0]?.name ?? "")?.[1];
  const shared = !!first && recent.length > 1 && recent.every((o) => /^[\s-]./.test(o.name.slice(first.length)) && o.name.startsWith(first));
  const all = recent.map((o) => ({ o, name: shared ? o.name.slice(first!.length + 1).replace(/-/g, " ") : o.name }));
  let room = panelWidth() - 2 - 12 - 20 - 4; // the panel's border and padding, the row's, the strip's
  const out = new Set<Opt>();
  const width = (x: { name: string }) => textWidth(x.name) + 17; // its px-2, and a pixel for rounding
  for (const x of all) if (keep.includes(x.o.value)) (out.add(x.o), (room -= width(x)));
  for (const x of all) {
    if (out.has(x.o)) continue;
    room -= width(x);
    if (room < 0 || out.size >= 4) break;
    out.add(x.o);
  }
  return out.size > 1 ? all.filter((x) => out.has(x.o)) : undefined;
}

function ListRow({ g, strip, value, onPick }: { g: OptGroup; strip?: { o: Opt; name: string }[]; value: string; onPick: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const actual = actualOf({ ...g, value }) ? g.actual : undefined;
  const cur = g.options.find((o) => o.value === value);
  const now = actual !== undefined ? g.options.find((o) => o.value === actual) : undefined;
  const choice = g.options.length > (strip ? strip.length : 1);
  const list = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <DropdownMenuItem
          ref={row}
          disabled={!choice}
          aria-haspopup="menu"
          aria-expanded={choice ? open : undefined}
          // Keeps the panel open: this row only opens the list
          onSelect={(e) => (e.preventDefault(), setOpen(!open))}
          className={cn(
            ROW,
            // Only what opens the list lights up, on every row alike, though the whole row can be tapped: the model's, lit
            // whole, ran into the white capsule under it (user report)
            "group/more focus:bg-transparent data-[disabled]:opacity-100",
            strip && "pb-2",
          )}
        >
          <span className="shrink-0">{g.label}</span>
          <span
            className={cn(
              "ml-auto flex min-w-0 items-center gap-1.5",
              now ? "text-warn" : "text-muted-foreground",
              choice && "-my-0.5 -mr-2 rounded-full py-0.5 pr-1.5 pl-2.5 group-focus/more:bg-accent",
              open && "bg-accent",
            )}
          >
            {g.busy ? <Loader2 className="size-3.5 animate-spin" /> : cur?.icon}
            <span className="truncate">{now ? `${now.name} → ${cur?.name ?? value}` : strip ? choice && t("options.more") : (cur?.name ?? value)}</span>
            {choice && <ChevronRight className="-ml-0.5 size-3.5 opacity-60" />}
          </span>
        </DropdownMenuItem>
      </PopoverAnchor>
      <OptList
        g={g}
        value={value}
        actual={actual}
        row={row}
        onPick={(v) => {
          onPick(v);
          setOpen(false);
        }}
      />
    </Popover>
  );
  if (!strip) return list;
  return (
    <>
      {list}
      <div
        className="mx-2.5 mb-1.5 flex rounded-full bg-muted p-0.5"
        onKeyDown={(e) => {
          const next = e.key === "ArrowRight" ? "nextElementSibling" : e.key === "ArrowLeft" ? "previousElementSibling" : undefined;
          if (!next) return;
          e.preventDefault();
          ((e.target as HTMLElement)[next] as HTMLElement | null)?.focus();
        }}
      >
        {strip.map(({ o, name }) => (
          <DropdownMenuItem
            key={o.value || "__"}
            role="menuitemradio"
            aria-checked={o.value === value}
            aria-label={o.name}
            title={o.description}
            disabled={g.locked && o.value !== value}
            // Stays open: the effort is a line away
            onSelect={(e) => (e.preventDefault(), onPick(o.value))}
            className={cn(
              "h-6.5 min-w-0 flex-auto justify-center rounded-full px-2 py-0 text-[12px] max-md:h-7.5",
              o.value === value
                ? cn(PICKED, "font-medium focus:bg-background focus:text-foreground dark:focus:bg-foreground dark:focus:text-background")
                : "text-muted-foreground",
            )}
          >
            <span className="truncate">{name}</span>
          </DropdownMenuItem>
        ))}
      </div>
    </>
  );
}

// The levels from least to most, when that is what a group is. By value, its name is in the reader's language; else by
// name (Claude's default has no value). Two of one name (the agent's default, and the same level picked by hand) are one
// stop, the picked one if it is. `off`: the one that isn't a level ("默认", Codex's "Persistent"), beside the slider
type Levels = { stops: Opt[]; off?: Opt };
const levelRank = (o: Opt) => Math.max(LEVELS.indexOf(o.value.toLowerCase()), LEVELS.indexOf(o.name.toLowerCase()));
function levelsOf(options: Opt[], value: string): Levels | undefined {
  const named = new Map<string, Opt>();
  for (const o of options) if (!named.has(o.name) || o.value === value) named.set(o.name, o);
  const all = [...named.values()];
  const stops = all.filter((o) => levelRank(o) >= 0).sort((a, b) => levelRank(a) - levelRank(b));
  const others = all.filter((o) => levelRank(o) < 0);
  return stops.length > 2 && others.length < 2 ? { stops, off: others[0] } : undefined;
}

// px: the slider is as tall as the models' strip (h-6.5 / max-md:h-7.5 and its padding), its thumb a white capsule with the
// level's name, like the picked model's: thinner, with a round knob, the two looked like parts of different panels (user report)
const trackHeight = () => (window.innerWidth < 768 ? 34 : 30);

function LevelRow({ g, levels: { stops: levels, off }, value, onPick }: { g: OptGroup; levels: Levels; value: string; onPick: (v: string) => void }) {
  const track = useRef<HTMLDivElement>(null);
  // Where the finger is: set on release, or each level passed on the way would be one sent to the agent
  const [drag, setDrag] = useState<number>();
  // Where it was pressed, and whether it has moved since: a tap on a level isn't a drag
  const from = useRef(0);
  const [moved, setMoved] = useState(false);
  const at = drag ?? levels.findIndex((o) => o.value === value);
  const name = levels[at]?.name ?? g.options.find((o) => o.value === value)?.name;
  const last = levels.length - 1;
  const height = trackHeight();
  // As wide as its level's name, not the longest one's: "High" had half the capsule empty (user report)
  const thumb = Math.max(textWidth(name ?? "") + 24, height);
  const inset = height / 2; // the first and last level's dot
  const stop = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(last, Math.round(((x - r.left - inset) / (r.width - inset * 2)) * last)));
  };
  const pos = (i: number) => `calc(${inset}px + (100% - ${inset * 2}px) * ${i / last})`;
  // Over its dot, but inside the track at either end
  const mid = `clamp(${thumb / 2 + 2}px, ${pos(Math.max(at, 0))}, 100% - ${thumb / 2 + 2}px)`;
  return (
    <>
      <DropdownMenuItem
        role="slider"
        aria-label={g.label}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at}
        aria-valuetext={name}
        onSelect={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!by) return;
          e.preventDefault();
          const to = at + by < 0 ? off : levels[at + by];
          if (to) onPick(to.value);
        }}
        className={cn(ROW, "group/level flex-col items-stretch gap-2 pb-2.5 focus:bg-transparent")}
      >
        <div className="flex justify-between gap-3">
          <span>{g.label}</span>
          {/* Under the finger the thumb can't be read */}
          {drag !== undefined && moved && <span className="text-muted-foreground">{name}</span>}
        </div>
        <div className="flex items-center gap-2">
          <div
            ref={track}
            // touch-none: a drag along it isn't a scroll of the panel. Its events go on to the document: with the press
            // stopped here, the menu took the next tap outside for one inside, and closed only on the second (user report)
            className="relative min-w-0 flex-1 touch-none rounded-full bg-muted ring-foreground/25 group-focus-visible/level:ring-1"
            style={{ height }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              from.current = e.clientX;
              setMoved(false);
              setDrag(stop(e.clientX));
            }}
            onPointerMove={(e) => {
              if (drag === undefined) return;
              if (Math.abs(e.clientX - from.current) > 6) setMoved(true);
              setDrag(stop(e.clientX));
            }}
            onPointerUp={(e) => {
              if (drag === undefined) return;
              onPick(levels[stop(e.clientX)].value);
              setDrag(undefined);
            }}
            onPointerCancel={() => setDrag(undefined)}
          >
            {at >= 0 && (
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-foreground/10 transition-[width] duration-150"
                style={{ width: `calc(${mid} + ${thumb / 2 + 2}px)` }}
              />
            )}
            {levels.map((o, i) => (
              <span
                key={o.value || "__"}
                className={cn("absolute top-1/2 size-1 -translate-1/2 rounded-full", "bg-muted-foreground/50")}
                style={{ left: pos(i) }}
              />
            ))}
            {at >= 0 && (
              <span
                className={cn(
                  "absolute top-1/2 flex -translate-1/2 items-center justify-center overflow-hidden rounded-full whitespace-nowrap text-[12px] font-medium transition-[left,width] duration-150",
                  PICKED,
                )}
                style={{ left: mid, width: thumb, height: height - 4 }}
              >
                {name}
              </span>
            )}
          </div>
          {off && (
            <button
              type="button"
              tabIndex={-1}
              title={off.description}
              onClick={() => onPick(off.value)}
              className={cn(
                "h-7.5 max-w-24 shrink-0 truncate rounded-full px-2.5 text-[12px] max-md:h-8.5",
                at < 0 ? PICKED : "bg-muted text-muted-foreground",
              )}
            >
              {off.name}
            </button>
          )}
        </div>
      </DropdownMenuItem>
    </>
  );
}

// The second dropdown: every option of a group, older models (olderOptions) under a line. Beside the panel where there is
// room, over it on a phone.
function OptList({
  g,
  value,
  actual,
  row,
  onPick,
}: {
  g: OptGroup;
  value: string;
  actual?: string;
  row: RefObject<HTMLDivElement | null>;
  onPick: (v: string) => void;
}) {
  const older = olderOptions(g.options, [value, actual]);
  const item = (o: Opt) => (
    <button
      key={o.value || "__"}
      type="button"
      role="menuitemradio"
      aria-checked={o.value === value}
      disabled={o.disabled || (g.locked && o.value !== value)}
      onClick={() => onPick(o.value)}
      className="flex w-full cursor-default items-center gap-3 rounded-md px-2.5 py-1.5 text-left outline-hidden select-none hover:bg-accent focus:bg-accent disabled:pointer-events-none disabled:opacity-50 max-md:py-2"
    >
      {/* A model is known by its name: a line under each only made the list twice as long */}
      <OptLine o={g.id === "model" ? { ...o, description: defaultOf(o) && o.description?.split(" · ")[0] + " · " } : o} value={value} actual={actual} />
    </button>
  );
  const wide = window.innerWidth >= 768;
  return (
    <PopoverContent
      role="menu"
      side={wide ? "right" : undefined}
      align={wide ? "start" : "end"}
      sideOffset={wide ? 10 : 4}
      collisionPadding={EDGE}
      className="max-h-[min(50vh,var(--radix-popover-content-available-height))] w-60 overflow-auto rounded-xl p-1.5 shadow-xl"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[aria-checked=true]")?.focus();
      }}
      onCloseAutoFocus={(e) => {
        e.preventDefault();
        row.current?.focus({ preventScroll: true });
      }}
      // The panel's items take the focus as the mouse passes over them
      onFocusOutside={(e) => e.preventDefault()}
      // The row toggles by itself: closed on the press, it would open again on the click
      onPointerDownOutside={(e) => row.current?.contains(e.detail.originalEvent.target as Node) && e.preventDefault()}
      onKeyDown={(e) => {
        const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!by) return;
        e.preventDefault();
        const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button:enabled")];
        all[all.indexOf(e.target as HTMLElement) + by]?.focus();
      }}
    >
      {g.note && <div className="px-2.5 pt-1 pb-1.5 text-[11px] text-muted-foreground">{g.note}</div>}
      {g.options.filter((o) => !older.has(o.value)).map(item)}
      {older.size > 0 && <div className="-mx-1.5 my-1.5 h-px bg-border" />}
      {g.options.filter((o) => older.has(o.value)).map(item)}
    </PopoverContent>
  );
}

// "默认 · For complex work": which one is the default is said by the agent in the description's first words. Shown as a
// tag after the name
const defaultOf = (o: Opt) => /^(默认|Default) · /.exec(o.description ?? "")?.[1];

// An option as a line of a list, with its description
function OptLine({ o, value, actual }: { o: Opt; value: string; actual?: string }) {
  const def = defaultOf(o);
  const about = def ? o.description!.slice(def.length + 3) : o.description;
  return (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[12px] leading-5">
          {o.icon}
          <span className="truncate">{o.name}</span>
          {def && <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground">{def}</span>}
          {actual !== undefined && <ActualTag value={o.value} actual={actual} chosen={value} />}
        </div>
        {about && <div className="text-[11px] leading-snug text-muted-foreground">{about}</div>}
      </div>
      {o.value === value && <Check className="size-4 shrink-0 text-brand" />}
    </>
  );
}

const actualOf = (g: OptGroup) => g.actual !== undefined && g.actual !== g.value && g.options.some((o) => o.value === g.actual);

// The value in effect isn't the one chosen (OptGroup.actual): a tag on each of the two items, the one running now and
// the chosen one that comes next. Not a line under the title: it took two lines and pushed the menu into scrolling.
function ActualTag({ value, actual, chosen }: { value: string; actual: string; chosen: string }) {
  if (value !== actual && value !== chosen) return null;
  const now = value === actual;
  return (
    <span className={cn("shrink-0 rounded-full px-1.5 text-[10px] leading-4", now ? "bg-warn/15 text-warn" : "bg-muted text-muted-foreground")}>
      {t(now ? "options.actual" : "options.next")}
    </span>
  );
}

function SetDefaultItem({ agent, values, same, onClick, all }: { agent: string; values: string; same: boolean; onClick: () => void; all?: boolean }) {
  return (
    <>
      <DropdownMenuSeparator className="-mx-1.5 mt-0 mb-1.5" />
      <DropdownMenuItem
        disabled={same}
        onClick={() => {
          onClick();
          toast.success(t("options.defaultSaved", { agent, values }));
        }}
        className="gap-2 px-2.5 py-1 text-[12px] text-muted-foreground"
      >
        <Pin className="size-3" />
        {same ? t("options.isDefault") : all ? t("options.setAllDefault") : t("options.setDefault")}
      </DropdownMenuItem>
    </>
  );
}

export type OptGroup = {
  id: string;
  label: string;
  value: string;
  options: Opt[];
  onChange: (v: string) => void;
  defaultValue?: string;
  /** The value really in effect when it isn't value (ChatSession.turn.mode): the agent takes the choice later */
  actual?: string;
  /** What a pick does, at the top of the second dropdown */
  note?: string;
  /** Nothing else can be picked now; `note` says why. busy: as a pick is being carried out */
  locked?: boolean;
  busy?: boolean;
};

// Modes worth keeping in sight longest: plan / read-only (the agent changes no files while you think it does) and the
// wide-open ones (acts without asking). The everyday ones (default, auto, accept edits) are the first to go when the row
// runs out of room
const LOUD_MODE = /plan|read-?only|bypass|full-access|dontAsk/i;

function HostAgents({ useAgents }: { useAgents: () => OptGroup | undefined }) {
  const g = useAgents();
  return g ? <GroupRow g={g} /> : null;
}

// The model and effort as one button (desktop: the mode stays its own dropdown); on a phone the mode folds in too.
// 手机上输入框底栏放不下模式 / 模型 / 思考强度三个下拉（挤得要横着滑）：收成一个按钮，
// 点开是一块小面板，每组一行横着选（GroupRow）。
// The button names the mode, model and effort ("Auto  Opus 5.5 · medium") while they fit; with no room they drop out
// one step at a time (`short`), a LOUD_MODE mode staying longer than an everyday one.
export function OptionsMenu({
  agentName,
  groups,
  mode,
  onSetDefault,
  short,
  chevron,
  icon,
  scrollable,
  onClosed,
  agents,
  foot,
}: {
  /** Who does it: the panel's first group, everywhere. A function: called as a hook while the panel is open. */
  agents?: OptGroup | (() => OptGroup | undefined);
  /** The host's own items at the panel's foot */
  foot?: ReactNode;
  /** The agent's icon: makes the button the model's pill (CHIP) */
  icon?: ReactNode;
  /** As OptionMenu's */
  onClosed?: () => void;
  agentName: string;
  groups: OptGroup[];
  /** The full (desktop) row: the model + effort menu, with the same arrow as the single dropdowns */
  chevron?: boolean;
  mode?: OptGroup;
  onSetDefault?: () => void;
  /** No room on the row: 1 = an everyday mode goes (the effort says more, asked for), 2 = the effort
   *  goes, 3 = a loud mode goes, leaving only the model (the rest is one tap away in the menu) */
  short?: number;
  /** The compact toolbar can be panned even while the menu is open. */
  scrollable?: boolean;
}) {
  const menu = useTouchMenu();
  const all = mode ? [mode, ...groups] : groups;
  const nameOf = (g: OptGroup) => g.options.find((o) => o.value === g.value)?.name ?? g.value;
  // At 3 even a loud mode goes: "Full access" takes half a phone's row
  // A mode not in effect yet shows whatever it is, as "Auto*": the menu says which one is running
  const lvl = short ?? 0;
  const modeName = !mode ? undefined : actualOf(mode) ? `${nameOf(mode)}*` : lvl < 1 || (lvl < 3 && LOUD_MODE.test(mode.value)) ? nameOf(mode) : undefined;
  const shown = lvl >= 2 ? groups.filter((g) => g.id === "model").slice(0, 1) : groups;
  const [summary = agents ? agentName : "", ...rest] = (shown.length ? shown : groups.slice(0, 1)).map(nameOf).filter(Boolean);
  if (!all.length && !agents) return null;
  return (
    // Like the slash menu, leave the composer row scrollable while the menu is open.
    <DropdownMenu modal={!scrollable} {...menu.rootProps}>
      <DropdownMenuTrigger
        {...menu.triggerProps}
        className={cn(
          "flex h-7 min-w-0 select-none items-center gap-1.5 rounded-md px-1.5 text-[12px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[state=open]:bg-muted",
          icon && CHIP,
        )}
      >
        {icon}
        {!summary && !modeName && <SlidersHorizontal className="size-4" />}
        {modeName && <span className={cn("max-w-28 shrink-0 truncate", mode && actualOf(mode) && "text-warn")}>{modeName}</span>}
        {/* The same separator as between the model and its effort: without it "Auto Opus 5.5" reads as one name */}
        {modeName && summary && <span className="-mx-0.5 shrink-0">·</span>}
        {summary && <span className="truncate">{summary}</span>}
        {rest.length > 0 && <span className="truncate text-muted-foreground">{rest.join(" · ")}</span>}
        {chevron && <ChevronDown className="-ml-0.5 size-3 shrink-0 opacity-60" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        // On the start page, the panel's height changes with the agent picked: above, it only just fitted over the start
        // page's box, and jumped from one side of the button to the other
        side={typeof agents === "object" ? "bottom" : "top"}
        align="start"
        collisionPadding={EDGE}
        style={{ width: panelWidth() }}
        className="max-h-[60vh] overflow-auto rounded-xl p-1.5"
        onCloseAutoFocus={(e) => (e.preventDefault(), onClosed?.())}
        onInteractOutside={menu.onInteractOutside}
      >
        {typeof agents === "function" ? <HostAgents useAgents={agents} /> : agents && <GroupRow g={agents} />}
        {/* By agent: a pick still on its way isn't the next agent's */}
        {all.map((g) => (
          <GroupRow key={`${agentName}/${g.id}`} g={g} />
        ))}
        {onSetDefault && all.length > 0 && (
          <SetDefaultItem
            all
            agent={agentName}
            values={all.map(nameOf).filter(Boolean).join(" · ")}
            same={all.every((g) => g.value === g.defaultValue)}
            onClick={onSetDefault}
          />
        )}
        {foot}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
