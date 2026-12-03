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
import { useRef, useState, type ReactNode } from "react";
import { cn } from "../utils";
import { t } from "../i18n";

// The model's button with the agent's icon in it (ChatHost.agentIcon): a pill with a surface of its own, the one
// coloured thing in the composer's row, so who you are talking to is read at a glance. The other dropdowns stay
// plain text
const CHIP = "gap-1.5 rounded-full border border-border/60 bg-muted/50 pl-1.5 pr-2 text-foreground/90 hover:bg-muted data-[state=open]:bg-muted";

export type Opt = { value: string; name: string; description?: string };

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
}: {
  /** The agent's icon: makes the button the model's pill (CHIP) */
  icon?: ReactNode;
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex h-7 min-w-0 max-w-44 items-center gap-1 rounded-md px-1.5 text-[12px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[state=open]:bg-muted max-md:max-w-none max-md:shrink-0",
          icon && CHIP,
        )}
      >
        {icon}
        {/* Not in effect yet: the chosen name with a "*" (the one running is in the menu; "Default → Auto" took a
            phone's whole row) */}
        <span className={cn("truncate", act && "text-warn")}>
          {cur?.name ?? (value || label)}
          {act && "*"}
        </span>
        {/* 手机上省掉箭头：底栏就这么宽，留给名字 */}
        <ChevronDown className="size-3 shrink-0 opacity-60 max-md:hidden" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-auto" onCloseAutoFocus={(e) => e.preventDefault()}>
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

// One group's items, older versions (olderOptions) behind a row that unfolds them in place — not a submenu, which
// opens off a phone's screen. Folded again each time the menu opens (the content unmounts on close)
function OptItems({ options, value, actual, onChange }: { options: Opt[]; value: string; actual?: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const older = olderOptions(options, [value, actual]);
  const shown = open ? options : options.filter((o) => !older.has(o.value));
  return (
    <>
      {shown.map((o) => (
        <DropdownMenuItem key={o.value || "__"} onClick={() => onChange(o.value)} className="items-start gap-2">
          <Check className={cn("mt-0.5 size-3.5 shrink-0", o.value === value ? "opacity-100" : "opacity-0")} />
          <div className="min-w-0">
            <div className="text-[13px]">
              {o.name}
              {actual !== undefined && <ActualTag value={o.value} actual={actual} chosen={value} />}
            </div>
            {o.description && <div className="text-[11px] leading-snug text-muted-foreground">{o.description}</div>}
          </div>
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
// 点开是一张按组排的单列菜单 —— 不用子菜单，触屏上子菜单往右弹会出屏幕。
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
}: {
  /** The agent's icon: makes the button the model's pill (CHIP) */
  icon?: ReactNode;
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
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const touchPress = useRef(false);
  const all = mode ? [mode, ...groups] : groups;
  const nameOf = (g: OptGroup) => g.options.find((o) => o.value === g.value)?.name ?? g.value;
  // At 3 even a loud mode goes: "Full access" takes half a phone's row
  // A mode not in effect yet shows whatever it is, as "Auto*": the menu says which one is running
  const lvl = short ?? 0;
  const modeName = !mode ? undefined : actualOf(mode) ? `${nameOf(mode)}*` : lvl < 1 || (lvl < 3 && LOUD_MODE.test(mode.value)) ? nameOf(mode) : undefined;
  const shown = lvl >= 2 ? groups.filter((g) => g.id === "model").slice(0, 1) : groups;
  const summary = (shown.length ? shown : groups.slice(0, 1)).map(nameOf).filter(Boolean).join(" · ");
  if (!all.length) return null;
  return (
    // Like the slash menu, leave the composer row scrollable while the menu is open.
    <DropdownMenu modal={!scrollable} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        ref={trigger}
        // Radix opens on pointerdown. Let the browser distinguish a touch tap from a horizontal pan first.
        onPointerDown={(e) => {
          touchPress.current = e.pointerType === "touch";
          if (touchPress.current) e.preventDefault();
        }}
        onPointerCancel={() => (touchPress.current = false)}
        onClick={(e) => {
          if (touchPress.current || e.detail === 0) setOpen((wasOpen) => !wasOpen);
          touchPress.current = false;
        }}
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
        side="top"
        align="start"
        className="max-h-[60vh] w-72 overflow-auto"
        onCloseAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          // The trigger owns its toggle. Dismissing on its touch down would reopen the menu on the click.
          const target = e.detail.originalEvent.target;
          if (target instanceof Node && trigger.current?.contains(target)) e.preventDefault();
        }}
      >
        {all.map((g, i) => (
          <DropdownMenuGroup key={g.id}>
            {i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">{g.label}</DropdownMenuLabel>
            <OptItems options={g.options} value={g.value} actual={actualOf(g) ? g.actual : undefined} onChange={g.onChange} />
          </DropdownMenuGroup>
        ))}
        {onSetDefault && (
          <SetDefaultItem
            all
            agent={agentName}
            values={all.map(nameOf).filter(Boolean).join(" · ")}
            same={all.every((g) => g.value === g.defaultValue)}
            onClick={onSetDefault}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
