import { Check, ChevronDown, ChevronRight, Pin, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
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
        className="max-h-80 w-72 overflow-auto"
        onCloseAutoFocus={(e) => (e.preventDefault(), onClosed?.())}
        onInteractOutside={menu.onInteractOutside}
      >
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">{label}</DropdownMenuLabel>
        <OptItems options={options} value={value} actual={act?.value} onChange={onChange} />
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
const LEVELS = ["none", "minimal", "low", "medium", "high", "extra high", "extra", "xhigh", "max", "ultra"];
function inOrder(options: Opt[]): Opt[] {
  const rank = (o: Opt) => LEVELS.indexOf(o.name.toLowerCase());
  return options.every((o) => rank(o) >= 0) ? [...options].sort((a, b) => rank(a) - rank(b)) : options;
}

// The panel's width, in px because what fits side by side is worked out from it (fitting)
const PANEL = 352;
const EDGE = 8;
const panelWidth = () => Math.min(PANEL, window.innerWidth - EDGE * 2);

let ruler: CanvasRenderingContext2D | null | undefined;
function textWidth(s: string): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return s.length * 7;
  ruler.font = `12px ${getComputedStyle(document.body).fontFamily}`;
  return ruler.measureText(s).width;
}

// The options that fit in one line, in their own order, the picked one (and the one in effect) always among them; the
// rest are in the unfolded list. Worked out, not measured after drawing: no frame with too many of them.
function fitting(options: Opt[], keep: (string | undefined)[]): Opt[] {
  let room = panelWidth() - 38; // the panel's border and padding, the row's, the strip's own
  const width = (o: Opt) => textWidth(o.name) + 17 + (o.icon ? 20 : 0); // its px-2, and a pixel for rounding
  const out = new Set<Opt>();
  for (const o of options) if (keep.includes(o.value)) (out.add(o), (room -= width(o)));
  for (const o of options) {
    if (out.has(o)) continue;
    room -= width(o);
    if (room < 0) break;
    out.add(o);
  }
  return options.filter((o) => out.has(o));
}

// One group of the panel: its name with what the picked option means, and the options side by side under it. The name's
// line drops down a second list over the panel (OptList), which stays as it is: unfolded in place, the list pushed the
// other groups away (user ask). Not a submenu: those open sideways, off a phone's screen.
function GroupRow({ g }: { g: OptGroup }) {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  // The pick shows at once, not when the agent has taken it; given up after a while, in case it never does
  const [want, setWant] = useState<{ v: string; from: string }>();
  useEffect(() => {
    if (!want) return;
    const timer = setTimeout(() => setWant(undefined), 5000);
    return () => clearTimeout(timer);
  }, [want]);
  const value = want?.from === g.value ? want.v : g.value;
  const actual = actualOf({ ...g, value }) ? g.actual : undefined;
  const pick = (v: string) => {
    if (v === value) return;
    setWant({ v, from: g.value });
    g.onChange(v);
  };

  const options = inOrder(g.options);
  const older = olderOptions(options, [value, actual]);
  // Two of one name (the agent's default, and the same level picked by hand): only their descriptions tell them apart,
  // so the line has one of them, the picked one if it is
  const named = new Map<string, Opt>();
  for (const o of options) if (!named.has(o.name) || o.value === value) named.set(o.name, o);
  const distinct = [...named.values()];
  const line = fitting(
    distinct.filter((o) => !older.has(o.value) && (!o.disabled || o.value === value)),
    [value, actual],
  );
  const hidden = distinct.length - line.length;
  const cur = options.find((o) => o.value === value);
  const now = actual !== undefined ? options.find((o) => o.value === actual) : undefined;
  const note = now ? `${t("options.actual")} ${now.name} · ${t("options.next")} ${cur?.name ?? value}` : cur?.description;
  const unfolds = hidden > 0 || options.some((o) => o.description);

  return (
    <DropdownMenuGroup className="py-0.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <DropdownMenuItem
            ref={row}
            disabled={!unfolds}
            aria-haspopup="menu"
            aria-expanded={unfolds ? open : undefined}
            // Keeps the panel open: this row only drops the list down
            onSelect={(e) => (e.preventDefault(), setOpen(!open))}
            className={cn("gap-2 py-1 text-[12px] data-[disabled]:opacity-100 max-md:py-1.5", open && "bg-accent")}
          >
            <span className="shrink-0">{g.label}</span>
            <span className={cn("min-w-0 flex-1 truncate text-right text-[11px]", now ? "text-warn" : "text-muted-foreground")}>{note}</span>
            {unfolds && (
              <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground tabular-nums">
                {hidden > 0 && `+${hidden}`}
                <ChevronDown className="size-3.5" />
              </span>
            )}
          </DropdownMenuItem>
        </PopoverAnchor>
        <OptList
          options={options}
          value={value}
          actual={actual}
          row={row}
          onPick={(v) => {
            pick(v);
            setOpen(false);
          }}
        />
      </Popover>
      <div
        className="mx-2 mb-1 flex rounded-full bg-muted/60 p-0.5"
        onKeyDown={(e) => {
          const next = e.key === "ArrowRight" ? "nextElementSibling" : e.key === "ArrowLeft" ? "previousElementSibling" : undefined;
          if (!next) return;
          e.preventDefault();
          ((e.target as HTMLElement)[next] as HTMLElement | null)?.focus();
        }}
      >
        {line.map((o) => (
          <DropdownMenuItem
            key={o.value || "__"}
            role="menuitemradio"
            aria-checked={o.value === value}
            title={o.description}
            // Stays open: the next thing to set is a line away
            onSelect={(e) => (e.preventDefault(), pick(o.value))}
            className={cn(
              "h-7 min-w-0 flex-auto justify-center gap-1.5 rounded-full px-2 py-0 text-[12px] text-muted-foreground max-md:h-8.5",
              o.value === value && "bg-foreground/12 text-foreground focus:bg-foreground/15",
              o.value === actual && "text-warn focus:text-warn",
            )}
          >
            {o.icon}
            <span className="truncate">{o.name}</span>
          </DropdownMenuItem>
        ))}
      </div>
    </DropdownMenuGroup>
  );
}

// The second dropdown: every option of a group with its description
function OptList({
  options,
  value,
  actual,
  row,
  onPick,
}: {
  options: Opt[];
  value: string;
  actual?: string;
  row: RefObject<HTMLDivElement | null>;
  onPick: (v: string) => void;
}) {
  return (
    <PopoverContent
      role="menu"
      align="end"
      collisionPadding={EDGE}
      className="max-h-[min(50vh,var(--radix-popover-content-available-height))] w-68 overflow-auto rounded-xl p-1 shadow-xl"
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
        const next = e.key === "ArrowDown" ? "nextElementSibling" : e.key === "ArrowUp" ? "previousElementSibling" : undefined;
        if (!next) return;
        e.preventDefault();
        ((e.target as HTMLElement)[next] as HTMLElement | null)?.focus();
      }}
    >
      {options.map((o) => (
        <button
          key={o.value || "__"}
          type="button"
          role="menuitemradio"
          aria-checked={o.value === value}
          disabled={o.disabled}
          onClick={() => onPick(o.value)}
          className="flex w-full cursor-default items-start gap-2 rounded-sm px-2 py-1.5 text-left outline-hidden select-none hover:bg-accent focus:bg-accent disabled:pointer-events-none disabled:opacity-50"
        >
          <OptLine o={o} value={value} actual={actual} />
        </button>
      ))}
    </PopoverContent>
  );
}

// An option as a line of a list, with its description
function OptLine({ o, value, actual }: { o: Opt; value: string; actual?: string }) {
  return (
    <>
      <Check className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground", o.value === value ? "opacity-100" : "opacity-0")} />
      <div className="min-w-0">
        <div className={cn("text-[13px]", o.icon && "flex items-center gap-1.5")}>
          {o.icon}
          {o.name}
          {actual !== undefined && <ActualTag value={o.value} actual={actual} chosen={value} />}
        </div>
        {o.description && <div className="text-[11px] leading-snug text-muted-foreground">{o.description}</div>}
      </div>
    </>
  );
}

// A menu of one group: its items, older versions (olderOptions) behind a row that unfolds them in place
function OptItems({ options, value, actual, onChange }: { options: Opt[]; value: string; actual?: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const older = olderOptions(options, [value, actual]);
  const shown = open ? options : options.filter((o) => !older.has(o.value));
  return (
    <>
      {shown.map((o) => (
        <DropdownMenuItem key={o.value || "__"} onClick={() => onChange(o.value)} className="items-start gap-2">
          <OptLine o={o} value={value} actual={actual} />
        </DropdownMenuItem>
      ))}
      {!open && older.size > 0 && (
        <DropdownMenuItem
          // Keeps the menu open: this row only unfolds the list
          onSelect={(e) => {
            e.preventDefault();
            setOpen(true);
          }}
          className="gap-2 text-[12px] text-muted-foreground"
        >
          <ChevronRight className="size-3.5" />
          {t("options.older", { n: older.size })}
        </DropdownMenuItem>
      )}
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
    <span className={cn("ml-1.5 rounded px-1 text-[10px]", now ? "bg-warn/15 text-warn" : "bg-muted text-muted-foreground")}>
      {t(now ? "options.actual" : "options.next")}
    </span>
  );
}

function SetDefaultItem({ agent, values, same, onClick, all }: { agent: string; values: string; same: boolean; onClick: () => void; all?: boolean }) {
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={same}
        onClick={() => {
          onClick();
          toast.success(t("options.defaultSaved", { agent, values }));
        }}
        className="gap-2 text-[12px] text-muted-foreground"
      >
        <Pin className="size-3.5" />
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
};

// Modes worth keeping in sight longest: plan / read-only (the agent changes no files while you think it does) and the
// wide-open ones (acts without asking). The everyday ones (default, auto, accept edits) are the first to go when the row
// runs out of room
const LOUD_MODE = /plan|read-?only|bypass|full-access|dontAsk/i;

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
  /** Who does it, where that can still be picked (a conversation not started yet): the panel's first group. The button
   *  names the agent only while there is no model to name. */
  agents?: OptGroup;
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
  const summary = (shown.length ? shown : groups.length ? groups.slice(0, 1) : agents ? [agents] : []).map(nameOf).filter(Boolean).join(" · ");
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
        {chevron && <ChevronDown className="-ml-0.5 size-3 shrink-0 opacity-60" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        // With agents to pick from, the panel's height changes with the pick: above, it only just fitted over the start
        // page's box, and jumped from one side of the button to the other
        side={agents ? "bottom" : "top"}
        align="start"
        collisionPadding={EDGE}
        style={{ width: panelWidth() }}
        className="max-h-[60vh] overflow-auto rounded-xl"
        onCloseAutoFocus={(e) => (e.preventDefault(), onClosed?.())}
        onInteractOutside={menu.onInteractOutside}
      >
        {agents && <GroupRow g={agents} />}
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
