import { APP_NAME } from "@/lib/edition";
import { Check, Copy, GripVertical, Loader2, Pencil, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AgentIcon, EngineIcon, SPRITE } from "@/components/AgentIcon";
import { AgentGlyph, autoGlyph } from "@/components/AgentGlyph";
import { LOGOS } from "@/components/AgentLogo";
import { IconPicker } from "@/components/IconPicker";
import { llmProviders, useLLMProviders } from "@/lib/llmProviders";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ImageModels, LLMSettings, ProviderDialog, isChatProvider, isImageModel } from "@/components/LLMSettings";
import { api } from "@/lib/api";
import { MODE, defaultsOf, flatOptions, optionsOf, setDefaults, withoutDefaults } from "@/lib/defaults";
import { t } from "@/lib/i18n";
import { usePhone } from "@/lib/phone";
import { get, refreshAgents, setConfig, showThinkingFor, useStore, type AgentDef, type LLMProvider, type ThinkingDisplay } from "@/lib/store";
import type { AgentInfo, ExtView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useCopied } from "@/lib/useCopied";

// 设置 →「Agent」。两个概念（用户定的）：
//   - 引擎：真正干活的那个 —— Claude Code、Codex、Native（gerdr 自己直接调模型接口，用下面配的模型服务商，可以有好几家）；
//   - agent：新建会话时选的那个 = 一个引擎 + 自己的提示词、skill / MCP、新会话默认（模式 / 模型 / 思考强度）。
//     内置三个（Claude Code / Codex / Gerdr Agent）各用一个引擎、什么都不限；可以再建，比如两个都用 Native、各走一家服务商
//     （providers），或者「代码审查」只读、只开 GitHub 的 MCP。换账号（CLAUDE_CONFIG_DIR / CODEX_HOME）是「高级」里那几项；
//     外部 ACP agent（gemini --experimental-acp 这种）在「引擎」里选。
// 入口只有一个「新建」，新建和编辑都在弹窗里（用户要的：别一排按钮）。
// 存进 config.json 的 agents（后端 hub.AgentDef，热换：改了的那个正在跑的进程收掉，会话下一轮按新配置接上）；
// 新会话默认存 defaultModes / defaultConfig（lib/defaults.ts），内置的三个也能设。

const stop = (e: React.KeyboardEvent) => e.stopPropagation();
const NONE: AgentDef[] = []; // 选择器里别 `?? []`：每次一个新数组，zustand 认成变了，无限重渲染
const UNSET = "__unset"; // Select 的值不能是空串：「不指定」用它

type Kind = "claude" | "codex" | "native" | "command";
type Draft = {
  id: string;
  name: string;
  kind: Kind;
  builtin?: boolean; // one of the built-in three (id = its engine): everything but the engine can change
  env: string;
  bin: string;
  args: string;
  command: string;
  prompt: string;
  skills: string[] | null; // null = 照全局设置
  mcp: string[] | null;
  defaults: Record<string, string>; // MODE / 配置项 id → 值
  providers: string[]; // 引擎是 native 时只用这几家服务商；空 = 全部
  icon: string; // a GLYPHS / LINES / LOGOS key, or "sprite:<key>" (an add-on's sprite); "" = default (vendor logo / automatic)
  color: string; // a PALETTE key; "" = the icon's own colours
  showThinking: ThinkingDisplay;
};

/**
 * Common ACP agents offered under the command field: picking one fills the command (and the name if it's empty). Each
 * command was checked to answer ACP's session/new; an env line with no value is a key the agent needs.
 */
const ACP_PRESETS: { name: string; command: string; env?: string }[] = [
  { name: "Antigravity", command: "agy acp" },
  { name: "Gemini CLI", command: "gemini --acp" },
  { name: "OpenCode", command: "opencode acp" },
  { name: "Pi", command: "npx -y pi-acp" },
  { name: "DeepSeek Harness", command: "npx -y dsh-acp", env: "DEEPSEEK_API_KEY=" },
];

type Options = NonNullable<AgentInfo["options"]>;
/** What reading an external agent's options (POST /api/agents/probe) came to; key = the command + env it ran with. */
type Probe = { key: string; state: "loading" | "done" | "error"; opts?: Options; error?: string };

const words = (s: string) => s.split(/\s+/).filter(Boolean);

function parseEnv(text: string) {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const ln = line.trim();
    if (!ln || ln.startsWith("#")) continue;
    const i = ln.indexOf("=");
    if (i <= 0) throw new Error(t("agentSettings.err.envFormat", { line: ln }));
    env[ln.slice(0, i).trim()] = ln.slice(i + 1).trim();
  }
  return env;
}

/**
 * The env text after picking preset p: lines another preset put there and nobody filled in (`KEY=` with no value)
 * go, p's own keys are added if missing; anything typed or filled in stays. Before, only an empty box took the
 * preset's lines, so DeepSeek's `DEEPSEEK_API_KEY=` stayed behind after switching to Antigravity.
 */
function presetEnv(text: string, p: (typeof ACP_PRESETS)[number]) {
  const templ = new Set(ACP_PRESETS.flatMap((x) => (x.env ?? "").split("\n")).filter(Boolean));
  const lines = text.split("\n").filter((ln) => ln.trim() && !templ.has(ln.trim()));
  const has = (k: string) => lines.some((ln) => ln.trim().startsWith(k + "="));
  for (const ln of (p.env ?? "").split("\n").filter(Boolean)) if (!has(ln.split("=")[0])) lines.push(ln);
  return lines.join("\n");
}

const kindName = (k: Kind) => (k === "command" ? t("agentSettings.kind.command") : { claude: "Claude Code", codex: "Codex", native: APP_NAME }[k]);

/** The built-in agents: their id is their engine. config.agents may hold an entry editing one (hub.ValidAgentDefs). */
const BUILTIN = new Set(["claude", "codex", "native"]);
/**
 * Preset external agents (hub.presetAgents): listed by themselves once installed, edited / hidden like the built-in
 * ones, but run by a command; the value is that command.
 */
const PRESET_CMD: Record<string, string> = { agy: "agy acp" };
type PresetEngine = { id: string; name: string; command: string[]; installed: boolean; prompt?: string };
let presetCache: PresetEngine[] | null = null;
/** The prompt a new external agent starts with (the progress-notes line), from the same request; editable, deletable. */
let externalPrompt = "";
/**
 * The preset external agents (GET /api/agents/presets), shown as engines next to Claude Code / Codex: a card with
 * whether it's installed, and an engine choice that fills in its command. Read once per page load.
 */
function usePresetEngines() {
  const [list, setList] = useState<PresetEngine[]>(presetCache ?? []);
  useEffect(() => {
    if (presetCache) return;
    api.agentPresets().then(
      (r) => {
        externalPrompt = r.defaultPrompt;
        setList((presetCache = r.engines));
      },
      () => {},
    );
  }, []);
  return list;
}
/** An engine's name for a list row: an external agent running a preset's program is that preset (Antigravity). */
function engineName(kind: string, command: string | undefined, presets: PresetEngine[]) {
  if (kind === "command" && command) {
    const prog = command.split(" ")[0].split(/[/\\]/).pop();
    const p = presets.find((x) => x.command[0] === prog);
    if (p) return p.name;
  }
  return kindName(kind as Kind);
}
/** Built-in or preset: taken off the list rather than deleted, and the id is reserved. */
const isBuiltin = (id: string) => BUILTIN.has(id) || id in PRESET_CMD;
const BUILTIN_NAME: Record<string, string> = { claude: "Claude Code", codex: "Codex", native: `${APP_NAME} Agent`, agy: "Antigravity" };

/** An agent an add-on brings, as config.json would have it: what editing one not edited before starts from. */
const broughtDef = (a: AgentInfo): AgentDef => ({
  id: a.id,
  name: a.name,
  base: "native",
  prompt: a.prompt,
  icon: a.icon,
  color: a.color,
  providers: a.providers,
});

const toDraft = (d: AgentDef): Draft => ({
  id: d.id,
  name: d.name,
  builtin: isBuiltin(d.id) || undefined,
  kind: BUILTIN.has(d.id) ? (d.id as Kind) : (d.base ?? "command"),
  env: Object.entries(d.env ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join("\n"),
  bin: d.bin ?? "",
  args: (d.args ?? []).join(" "),
  command: (d.command ?? []).join(" "),
  prompt: d.prompt ?? "",
  skills: d.skills ?? null,
  mcp: d.mcp ?? null,
  defaults: defaultsOf(d.id),
  // 以前存的「不写 = 全部」：打开编辑时摊成全部勾上（现在至少要勾一个，后端仍把空当全部，兼容老配置）
  providers: d.providers?.length ? d.providers : d.base === "native" ? allProviders() : [],
  icon: d.icon ?? "",
  color: d.color ?? "",
  showThinking: showThinkingFor(get().config, d.id),
});

function fromDraft(d: Draft): AgentDef {
  const env = parseEnv(d.env);
  if (!d.name.trim()) throw new Error(t("agentSettings.err.nameRequired"));
  const fallbackShow = showThinkingFor(get().config);
  const showThinking = d.showThinking === fallbackShow ? undefined : d.showThinking;
  if (d.kind === "command") {
    if (!d.command.trim()) throw new Error(t("agentSettings.err.commandRequired"));
    return {
      id: d.id,
      name: d.name.trim(),
      command: words(d.command),
      env: Object.keys(env).length ? env : undefined,
      // an external agent has no system prompt to append to: the hub puts this at the head of each conversation's first message
      prompt: d.prompt.trim() || undefined,
      showThinking,
      ...looks(d),
    };
  }
  const native = d.kind === "native"; // Native 引擎没有可执行文件，启动参数 / 环境变量用不上
  if (native && !d.providers.length) throw new Error(t("agentSettings.err.providerRequired"));
  // Gerdr Agent itself with every provider ticked: leave the list out, so a provider added later is in it too
  const all = d.builtin && allProviders().every((id) => d.providers.includes(id));
  return {
    id: d.id,
    name: d.name.trim(),
    base: d.kind,
    env: !native && Object.keys(env).length ? env : undefined,
    bin: (!native && d.bin.trim()) || undefined,
    args: !native && words(d.args).length ? words(d.args) : undefined,
    prompt: d.prompt.trim() || undefined,
    skills: d.skills ?? undefined,
    mcp: d.mcp ?? undefined,
    providers: native && !all ? d.providers : undefined,
    showThinking,
    ...looks(d),
  };
}

/**
 * Icon and colour as saved; a colour only means something on a built-in icon (not on the Claude Code / Codex logo, nor
 * on a sprite, which draws its own).
 */
const looks = (d: Draft) => ({ icon: d.icon || undefined, color: (hasGlyph(d) && d.color) || undefined });
const vendorEngine = (d: Draft) => (d.kind === "claude" || d.kind === "codex" ? d.kind : d.id === "agy" ? "agy" : undefined);
const hasGlyph = (d: Draft) => (d.icon ? !d.icon.startsWith(SPRITE) && !LOGOS[d.icon] : !vendorEngine(d));

/**
 * The part of a draft the backend bakes into the agent's process (hub.sameProcess): changing it makes the backend
 * close that process on save, which cuts off every turn running on it. The name, display options and the new-session defaults don't.
 */
const processKey = ({ name: _n, defaults: _d, icon: _i, color: _c, showThinking: _s, ...rest }: Draft) => JSON.stringify(rest);

const allProviders = () =>
  llmProviders()
    .filter(isChatProvider)
    .map((p) => p.id);

function newId(name: string, taken: Set<string>) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "agent";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** 一行摘要：「默认：计划模式 · Opus 5.5」。 */
function defaultsSummary(agents: AgentInfo[], id: string, base: string, d: Record<string, string>) {
  const o = optionsOf(agents, id, base);
  const parts: string[] = [];
  if (d[MODE]) parts.push(o?.modes?.availableModes.find((m) => m.id === d[MODE])?.name ?? d[MODE]);
  for (const c of o?.config ?? []) if (d[c.id]) parts.push(flatOptions(c).find((x) => x.value === d[c.id])?.name ?? d[c.id]);
  for (const [k, v] of Object.entries(d)) if (k !== MODE && !o?.config?.some((c) => c.id === k)) parts.push(v);
  return parts.join(" · ");
}

export function AgentSettings() {
  const phone = usePhone();
  const presets = usePresetEngines();
  const agents = useStore((s) => s.agents);
  // Opening the page fetches the list once, so a missed "agents" frame can't leave it stale for good
  useEffect(() => void refreshAgents(), []);
  const cfg = useStore((s) => s.config);
  const defs = cfg.agents ?? NONE;
  const providers = useLLMProviders();
  const [edit, setEdit] = useState<Draft | null>(null);
  const [isNew, setIsNew] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; line: number } | null>(null);
  const canSort = agents.length > 1;

  // Move agent `id` to position `to` in the visible list; keep hidden built-in ids from the previous order so
  // restoring one remembers its place.
  const moveAgent = (id: string, to: number) => {
    const ids = agents.map((a) => a.id);
    const rest = ids.filter((x) => x !== id);
    const clamped = Math.max(0, Math.min(rest.length, to));
    const nextVisible = [...rest.slice(0, clamped), id, ...rest.slice(clamped)];
    if (nextVisible.every((x, i) => x === ids[i])) return;
    const keptHidden = (cfg.agentOrder ?? []).filter((x) => (isBuiltin(x) || hidden.some((d) => d.id === x)) && !nextVisible.includes(x));
    setConfig({ agentOrder: [...nextVisible, ...keptHidden] });
  };

  // Pointer drag reordering (same model as SpaceDrag.tsx): card tracks the pointer, a brand line marks the gap,
  // other cards stay put so drop targets don't jump under the pointer. Mouse / pen work anywhere on the card
  // (except buttons and error text); touch starts from the grip handle (touch-none) so scrolling still works.
  const startDrag = (e: React.PointerEvent<HTMLDivElement>, id: string) => {
    if (!canSort) return;
    const fromHandle = !!(e.target as HTMLElement | null)?.closest("[data-drag-handle]");
    if (!fromHandle) {
      if (e.pointerType === "touch") return;
      if ((e.target as HTMLElement | null)?.closest("button, a, input, [data-no-drag]")) return;
    }
    if (e.pointerType !== "touch" && e.button !== 0) return;
    const el = e.currentTarget;
    const list = listRef.current;
    if (!list) return;
    const pid = e.pointerId;
    const sy = e.clientY;
    let on = false;
    let target = -1;
    let prevSelect = "";
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!on) {
        if (Math.abs(ev.clientY - sy) < 4) return;
        on = true;
        prevSelect = document.body.style.userSelect;
        document.body.style.userSelect = "none";
        try {
          el.setPointerCapture(pid);
        } catch {}
        el.style.zIndex = "10";
        el.style.pointerEvents = "none";
      }
      el.style.transform = `translateY(${ev.clientY - sy}px)`;
      const others = [...list.querySelectorAll<HTMLElement>("[data-agent-id]")].filter((x) => x !== el);
      const rects = others.map((x) => x.getBoundingClientRect());
      let to = rects.findIndex((r) => ev.clientY < r.top + r.height / 2);
      if (to < 0) to = others.length;
      target = to;
      const lr = list.getBoundingClientRect();
      const a = rects[to - 1];
      const b = rects[to];
      const at = a && b ? (a.bottom + b.top) / 2 : a ? a.bottom + 3 : b ? b.top - 3 : 0;
      setDrag({ id, line: at - lr.top });
    };
    const finish = (drop: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      el.style.transform = el.style.zIndex = el.style.pointerEvents = "";
      if (on) {
        document.body.style.userSelect = prevSelect;
        const eat = (ev: MouseEvent) => (ev.stopPropagation(), ev.preventDefault());
        window.addEventListener("click", eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", eat, true), 0);
        if (drop && target >= 0) moveAgent(id, target);
      }
      setDrag(null);
    };
    const up = (ev: PointerEvent) => ev.pointerId === pid && finish(true);
    const cancel = (ev: PointerEvent) => ev.pointerId === pid && finish(false);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !on) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  };

  const taken = new Set(["claude", "codex", "native", ...Object.keys(PRESET_CMD), ...defs.map((d) => d.id)]);
  const blank = (kind: Kind, name: string, env = ""): Draft => ({
    id: newId(name, taken),
    name,
    kind,
    env,
    bin: "",
    args: "",
    command: "",
    prompt: "",
    skills: null,
    mcp: null,
    defaults: {},
    providers: [],
    icon: "",
    color: "",
    showThinking: showThinkingFor(get().config),
  });
  // 打开时的样子：改过了（和它不一样）就不许点弹窗外面关掉，免得误点把填了半天的丢了（用户要的）；关闭按钮、取消、Esc 照常
  const [orig, setOrig] = useState("");
  const open = (d: Draft, fresh: boolean) => {
    setIsNew(fresh);
    setEdit(d);
    setOrig(JSON.stringify(d));
  };
  const dirty = !!edit && JSON.stringify(edit) !== orig;
  const hidden = defs.filter((d) => d.hidden); // built-in, preset or an add-on's: the only ones it is kept for
  // A built-in one not edited yet: its plain self
  const builtinDraft = (id: string, name: string): Draft => ({
    ...blank(BUILTIN.has(id) ? (id as Kind) : "command", name),
    command: PRESET_CMD[id] ?? "",
    // an untouched preset runs with its default prompt (hub.presetAgents), so that's what editing it starts from
    prompt: presets.find((p) => p.id === id)?.prompt ?? "",
    id,
    builtin: true,
    defaults: defaultsOf(id),
    providers: id === "native" ? allProviders() : [],
  });
  const save = () => {
    if (!edit) return;
    try {
      // 默认值整份写：原来有、现在清掉的也要写成空，setDefaults 才会删
      const before = !isNew ? defaultsOf(edit.id) : {};
      const values: Record<string, string> = {};
      for (const k of new Set([...Object.keys(before), ...Object.keys(edit.defaults)])) values[k] = edit.defaults[k] ?? "";
      const d = fromDraft(edit);
      // a built-in one edited for the first time has no entry yet
      const agents = defs.some((x) => x.id === d.id) ? defs.map((x) => (x.id === d.id ? d : x)) : [...defs, d];
      setDefaults(edit.id, values, { agents });
      const restarted = !isNew && processKey(edit) !== processKey(JSON.parse(orig));
      toast.success(isNew ? t("agentSettings.added", { name: d.name }) : restarted ? t("agentSettings.savedRestarted") : t("common.saved"));
      setEdit(null);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <div className="space-y-4 text-[13px]">
      <div>
        <div className="font-medium">Agent</div>
        <div className="text-[12px] text-muted-foreground">{t("agentSettings.intro")}</div>
      </div>
      <div ref={listRef} className="relative space-y-1.5">
        {agents.map((a, idx) => {
          const saved = defs.find((d) => d.id === a.id);
          const def = a.addon && !saved?.base ? broughtDef(a) : saved;
          const base = def?.base ?? a.id;
          const summary = defaultsSummary(agents, a.id, base, defaultsOf(a.id));
          const engine = engineName(def ? (def.base ?? "command") : BUILTIN.has(a.id) ? a.id : "command", def?.command?.[0] ?? PRESET_CMD[a.id], presets);
          const engineLabel =
            t("agentSettings.engineOf", { name: engine }) +
            (isBuiltin(a.id) ? t("agentSettings.builtinSuffix") : a.addon ? t("agentSettings.addonSuffix", { addon: a.addon }) : "");
          const thinking = showThinkingFor(cfg, a.id);
          const chips = [
            ...(phone && engine !== a.name ? [engineLabel] : []),
            ...(def && def.base ? roleChips(def, providers, a.addon) : []),
            ...(thinking === "latest" ? [t("agentSettings.chip.thinkingLatest")] : thinking === "collapsed" ? [t("agentSettings.chip.thinkingCollapsed")] : []),
          ];
          const dragging = drag?.id === a.id;
          return (
            <div
              key={a.id}
              data-agent-id={a.id}
              onPointerDown={(e) => startDrag(e, a.id)}
              className={cn(
                "relative flex items-start gap-2 rounded-md border px-3 py-2 max-md:flex-wrap max-md:gap-y-0",
                dragging && "bg-background shadow-md",
              )}
            >
              {canSort && (
                <button
                  type="button"
                  data-drag-handle
                  title={t("agentSettings.dragToReorder")}
                  aria-label={t("agentSettings.dragToReorder")}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                    e.preventDefault();
                    e.stopPropagation();
                    moveAgent(a.id, idx + (e.key === "ArrowUp" ? -1 : 1));
                  }}
                  className="-ml-1 mt-1 flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground/50 hover:text-muted-foreground active:cursor-grabbing"
                >
                  <GripVertical className="size-3.5" />
                </button>
              )}
              {/* On phones only the header shares a row with the drag handle. Details wrap across the entire card. */}
              <div className="min-w-0 flex-1 max-md:contents">
                <div className="flex items-center gap-2 whitespace-nowrap max-md:min-w-0 max-md:flex-1 max-md:gap-1.5">
                  <AgentIcon agent={a.id} className="size-4" />
                  <span className="truncate font-medium max-md:flex-1 md:max-w-[60%] md:shrink-0" title={engineLabel}>
                    {a.name}
                  </span>
                  {!phone && <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">{engineLabel}</span>}
                  <span className={cn("shrink-0 text-[12px]", a.available ? "text-ok" : "text-bad")}>
                    {a.available ? t("agentSettings.available") : t("agentSettings.unavailable")}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      title={t("common.edit")}
                      onClick={() => open(def ? toDraft(def) : builtinDraft(a.id, a.name), false)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    {isBuiltin(a.id) || a.addon ? (
                      // A built-in one is only taken off the list: its engine stays (sessions on it, roles built on it)
                      <ConfirmDelete
                        title={t("agentSettings.hideTitle")}
                        onConfirm={() =>
                          setConfig({
                            agents: saved
                              ? defs.map((x) => (x.id === a.id ? { ...x, hidden: true } : x))
                              : [
                                  ...defs,
                                  a.addon
                                    ? { id: a.id, name: a.name, hidden: true }
                                    : BUILTIN.has(a.id)
                                      ? { id: a.id, name: a.name, base: a.id as AgentDef["base"], hidden: true }
                                      : // the default prompt goes with it, so restoring brings the preset back as it was
                                        {
                                          id: a.id,
                                          name: a.name,
                                          command: words(PRESET_CMD[a.id]),
                                          prompt: presets.find((p) => p.id === a.id)?.prompt,
                                          hidden: true,
                                        },
                                ],
                          })
                        }
                      />
                    ) : (
                      def && (
                        <ConfirmDelete
                          title={t("agentSettings.deleteTitle")}
                          onConfirm={() =>
                            setConfig({
                              agents: defs.filter((x) => x.id !== def.id),
                              ...(cfg.agentOrder ? { agentOrder: cfg.agentOrder.filter((x) => x !== def.id) } : {}),
                              ...withoutDefaults(def.id),
                            })
                          }
                        />
                      )
                    )}
                  </div>
                </div>
                {!a.available && a.error && (
                  <div data-no-drag className="mt-1 text-[12px] text-bad max-md:w-full max-md:wrap-anywhere md:pl-6">
                    {a.error}
                  </div>
                )}
                {(summary || chips.length > 0) && (
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-muted-foreground max-md:w-full max-md:wrap-anywhere md:pl-6">
                    {chips.map((c) => (
                      <span key={c}>{c}</span>
                    ))}
                    {summary && <span>{t("agentSettings.defaultsSummary", { summary })}</span>}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {drag && <div className="pointer-events-none absolute inset-x-1 z-20 h-0.5 rounded-full bg-brand" style={{ top: drag.line - 1 }} />}
      </div>

      {hidden.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted-foreground">
          <span>{t("agentSettings.hiddenList")}</span>
          {hidden.map((d) => (
            <button
              key={d.id}
              className="rounded border px-1.5 py-0.5 hover:text-foreground"
              title={t("agentSettings.restore")}
              onClick={() =>
                setConfig({
                  // an add-on's one never edited has nothing of the person's to keep: it is the add-on's again
                  agents: d.base || isBuiltin(d.id) ? defs.map((x) => (x.id === d.id ? { ...x, hidden: undefined } : x)) : defs.filter((x) => x.id !== d.id),
                })
              }
            >
              {t("agentSettings.restoreOne", { name: d.name || BUILTIN_NAME[d.id] })}
            </button>
          ))}
        </div>
      )}

      {/* 只一个「新建」：换账号、外部 ACP agent 都在弹窗里选「引擎」/ 展开「高级」 */}
      <Button size="sm" variant="outline" onClick={() => open(blank("claude", t("agentSettings.newRoleName")), true)}>
        <Plus className="size-3.5" /> {t("agentSettings.new")}
      </Button>

      {/* 新建和编辑都在弹窗里（叠在设置弹窗上面）：原来展开在列表下面，列表一长就要往下找 */}
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        {/* 宽度写成内联样式：界面的 Tailwind 是浏览器里现编的，页面上头一回出现的 class（sm:max-w-2xl）样式要晚一拍才生成，
            第一次打开时先按没限宽铺满全屏、再缩回来（用户报的），第二次才正常 */}
        <DialogContent
          data-settings-form
          // Three parts: title and buttons stay put, only the form between them scrolls (Editor)
          className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 text-[13px]"
          style={{ maxWidth: "min(42rem, calc(100% - 2rem))" }}
          onInteractOutside={(e) => dirty && e.preventDefault()}
        >
          {/* Room for the close button on the right; left-aligned on phones too, a centered long title ran under the X */}
          {/* Same title as the Settings dialog under it (SettingsDialog.tsx): size, padding, the phone's 15px */}
          <DialogHeader className="min-w-0 shrink-0 border-b px-6 pt-5 pr-12 pb-4 text-left max-md:px-4 max-md:pt-3 max-md:pb-3">
            <DialogTitle className="truncate leading-normal max-md:text-[15px]">
              {!edit ? "" : isNew ? t("agentSettings.titleNew") : t("agentSettings.titleEdit", { name: edit.name })}
            </DialogTitle>
          </DialogHeader>
          {edit && (
            <Editor
              d={edit}
              restarts={!isNew && processKey(edit) !== processKey(JSON.parse(orig))}
              onChange={setEdit}
              onSave={save}
              onCancel={() => setEdit(null)}
            />
          )}
        </DialogContent>
      </Dialog>

      <Engines agents={agents} />
    </div>
  );
}

function roleChips(d: AgentDef, providers: LLMProvider[], addon?: string) {
  const out: string[] = [];
  if (d.prompt) out.push(t("agentSettings.chip.prompt"));
  if (d.skills)
    out.push(
      d.skills.length
        ? t(d.skills.length === 1 ? "agentSettings.chip.skillsOne" : "agentSettings.chip.skills", { n: d.skills.length })
        : t("agentSettings.chip.noSkills"),
    );
  if (d.mcp)
    out.push(
      d.mcp.length ? t(d.mcp.length === 1 ? "agentSettings.chip.mcpOne" : "agentSettings.chip.mcp", { n: d.mcp.length }) : t("agentSettings.chip.noMcp"),
    );
  // An add-on's provider is only there while the person is signed in: not listed until then, the reason is said above.
  const from = addon ? d.providers?.filter((id) => providers.some((p) => p.id === id)) : d.providers;
  if (from?.length)
    out.push(
      t("agentSettings.chip.providers", {
        list: from.map((id) => providers.find((p) => p.id === id)?.name || t("agentSettings.deletedProvider", { id })).join(t("agentSettings.listSep")),
      }),
    );
  if (d.env && Object.keys(d.env).length) out.push(t("agentSettings.chip.env"));
  return out;
}

/** 「引擎」那块：Claude Code / Codex 是本机装的 CLI（账号在它们自己那边登录），Gerdr 引擎用这里配的模型服务商。 */
function Engines({ agents }: { agents: AgentInfo[] }) {
  const presets = usePresetEngines();
  const cli = (id: string, name: string, how: string, installed?: boolean) => {
    const a = installed === undefined ? agents.find((x) => x.id === id) : { available: installed, error: undefined };
    return (
      // On phones the one-line description goes to its own row: squeezed into the first row it wrapped the name and
      // pushed the status into one character per line
      <div key={id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border px-3 py-2">
        <EngineIcon agent={id} className="size-4" />
        <span className="shrink-0 font-medium whitespace-nowrap">{name}</span>
        <span className="min-w-0 flex-1 text-[12px] text-muted-foreground max-md:order-last max-md:basis-full max-md:pl-6">{how}</span>
        {a?.available ? (
          <span className="ml-auto shrink-0 text-[12px] text-ok">{t("agentSettings.installed")}</span>
        ) : (
          <span className="ml-auto min-w-0 truncate text-[12px] text-bad">{a?.error || t("agentSettings.notInstalled")}</span>
        )}
      </div>
    );
  };
  return (
    <div className="space-y-3 border-t pt-4">
      <div>
        <div className="font-medium">{t("agentSettings.engines")}</div>
        <div className="text-[12px] text-muted-foreground">{t("agentSettings.enginesHint")}</div>
      </div>
      <div className="space-y-1.5">
        {cli("claude", "Claude Code", t("agentSettings.claudeHow"))}
        {cli("codex", "Codex", t("agentSettings.codexHow"))}
        {presets.map((p) => cli(p.id, p.name, t("agentSettings.presetHow", { cmd: p.command[0] }), p.installed))}
      </div>
      <LLMSettings />
      <ImageModels />
    </div>
  );
}

function Editor({
  d,
  restarts,
  onChange,
  onSave,
  onCancel,
}: {
  d: Draft;
  restarts: boolean;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const set = (p: Partial<Draft>) => onChange({ ...d, ...p });
  // Sessions on this agent with a turn in flight: saving a restarting change cuts them off
  const busy = useStore((s) => Object.values(s.sessions).filter((x) => x.agent === d.id && (x.status === "running" || x.status === "waiting")).length);
  const providers = useLLMProviders();
  const chatProviders = providers.filter(isChatProvider);
  const [addingProvider, setAddingProvider] = useState(false);
  const dir = /^CLAUDE_CONFIG_DIR=(.+)$/m.exec(d.env)?.[1]?.trim();
  const codexHome = /^CODEX_HOME=(.+)$/m.exec(d.env)?.[1]?.trim();
  const login = d.kind === "claude" && dir ? `CLAUDE_CONFIG_DIR=${dir} claude` : d.kind === "codex" && codexHome ? `CODEX_HOME=${codexHome} codex login` : "";
  const role = d.kind !== "command";
  // 「高级」里填过东西（另一个账号）就展开着，不然收起来：大多数角色用不到
  const [adv, setAdv] = useState(!!(d.env || d.bin || d.args));
  // An external agent's modes / models aren't known until it has run once: start its command to read them as soon as
  // it's filled in (on leaving the field, picking a preset, opening one that never ran), so a model can be picked here.
  const agents = useStore((s) => s.agents);
  const [probe, setProbe] = useState<Probe | null>(null);
  const runProbe = (command = d.command, envText = d.env, force = false) => {
    const argv = words(command);
    if (!argv.length) return;
    let env: Record<string, string> = {};
    try {
      env = parseEnv(envText);
    } catch {
      // a half-typed env line: try without it, saving will point at the line
    }
    const key = JSON.stringify([argv, env]);
    if (!force && probe?.key === key) return;
    setProbe({ key, state: "loading" });
    api
      .probeAgent({ id: d.id, command: argv, env })
      .then((opts) => setProbe((p) => (p?.key === key ? { key, state: "done", opts } : p)))
      .catch((e) => setProbe((p) => (p?.key === key ? { key, state: "error", error: e.message } : p)));
  };
  useEffect(() => {
    if (d.kind === "command" && d.command.trim() && !optionsOf(agents, d.id, d.kind)) runProbe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pickPreset = (p: (typeof ACP_PRESETS)[number]) => {
    const env = presetEnv(d.env, p);
    const name = !d.name.trim() || ACP_PRESETS.some((x) => x.name === d.name) ? p.name : d.name;
    set({ command: p.command, env, name });
    runProbe(p.command, env);
  };
  // A preset engine (Antigravity…) is an external agent whose command is the preset's: the engine list shows it by
  // name and the command field stays out of the way. Installed ones are offered, plus the one already picked.
  const presets = usePresetEngines();
  // by program, so extra arguments typed under Advanced keep it the preset engine
  const preset = d.kind === "command" ? presets.find((p) => p.command[0] === words(d.command)[0]) : undefined;
  const pickEngine = (v: string) => {
    const p = presets.find((x) => "preset:" + x.id === v);
    if (!p) {
      // Leaving a preset for a plain external agent: start from an empty command, or it would still read as the preset
      if (v === "command" && preset) {
        set({ kind: "command", command: "" });
        return;
      }
      if (v === "command" && !d.prompt.trim()) {
        set({ kind: "command", prompt: externalPrompt });
        return;
      }
      // 换到 Gerdr 引擎时先把服务商全勾上（至少要勾一个，省得人再去点）
      set({ kind: v as Kind, ...(v === "native" && !d.providers.length ? { providers: allProviders() } : {}) });
      return;
    }
    const command = p.command.join(" ");
    const name = !d.name.trim() || ACP_PRESETS.some((x) => x.name === d.name) ? p.name : d.name;
    // an empty prompt gets the engine's default (what the built-in engines carry in their own prompts)
    set({ kind: "command", command, name, ...(d.prompt.trim() ? {} : { prompt: p.prompt ?? externalPrompt }) });
    runProbe(command, d.env);
  };
  // Options from a probe of what's in the fields now win over the cached ones (the command may have changed)
  const probed = d.kind === "command" && probe?.state === "done" ? probe.opts : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* the scrolling part, its scrollbar at the dialog's edge */}
      <div className="min-h-0 flex-1 space-y-3 overflow-auto px-6 py-4 max-md:px-4">
        {/* Phones: one column, each label pulled up against the field under it (a label column left the fields too narrow) */}
        <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 max-md:grid-cols-1 gap-y-2.5 max-md:[&>span.text-muted-foreground]:-mb-1.5 max-md:[&>span.text-muted-foreground]:pt-0">
          <span className="text-muted-foreground">{t("agentSettings.name")}</span>
          <Input value={d.name} onChange={(e) => set({ name: e.target.value })} onKeyDown={stop} className="h-8" />
          <span className="self-start pt-1.5 text-muted-foreground">{t("agentSettings.icon")}</span>
          <RoleIconPicker d={d} onChange={set} />
          {/* a built-in one is its engine */}
          {d.builtin ? (
            <>
              <span className="text-muted-foreground">{t("agentSettings.engine")}</span>
              <span>{preset ? preset.name : kindName(d.kind)}</span>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">{t("agentSettings.engine")}</span>
              <Select value={preset ? "preset:" + preset.id : d.kind} onValueChange={pickEngine}>
                <SelectTrigger size="sm" className="w-56 max-w-full max-md:w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="claude">Claude Code</SelectItem>
                  <SelectItem value="codex">Codex</SelectItem>
                  <SelectItem value="native">{APP_NAME}</SelectItem>
                  {presets
                    .filter((p) => p.installed || p === preset)
                    .map((p) => (
                      <SelectItem key={p.id} value={"preset:" + p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  <SelectItem value="command">{t("agentSettings.externalAcp")}</SelectItem>
                </SelectContent>
              </Select>
            </>
          )}
          {d.kind === "command" && (
            <>
              {!preset && (
                <>
                  <span className="self-start pt-1.5 text-muted-foreground">{t("agentSettings.command")}</span>
                  <div className="space-y-1.5">
                    <Input
                      value={d.command}
                      onChange={(e) => set({ command: e.target.value })}
                      onBlur={() => runProbe()}
                      onKeyDown={stop}
                      className="h-8 font-mono text-[12px]"
                      placeholder="agy acp"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground">{t("agentSettings.presets")}</span>
                      {ACP_PRESETS.map((p) => (
                        <button
                          key={p.name}
                          title={p.command}
                          onClick={() => pickPreset(p)}
                          className={cn(
                            "rounded-md border px-2 py-0.5 text-[12px] hover:bg-accent",
                            d.command.trim() === p.command && "border-brand bg-brand/10 text-foreground",
                          )}
                        >
                          {p.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
              {/* a preset engine keeps its command and env under Advanced, as Claude Code / Codex do */}
              {!preset && (
                <>
                  <span className="self-start pt-1.5 text-muted-foreground">{t("agentSettings.env")}</span>
                  <textarea
                    className="h-20 w-full rounded-md border bg-card p-2 font-mono text-[12px]"
                    value={d.env}
                    spellCheck={false}
                    onChange={(e) => set({ env: e.target.value })}
                    onBlur={() => runProbe()}
                    onKeyDown={stop}
                    placeholder={t("agentSettings.envPlaceholder")}
                  />
                </>
              )}
            </>
          )}
          {d.kind === "native" && (
            <>
              <span className="self-start pt-1 text-muted-foreground">{t("agentSettings.providers")}</span>
              {chatProviders.length === 0 && d.providers.length === 0 ? (
                <div className="space-y-2 rounded-md border border-dashed p-2.5">
                  <div className="text-[12px] text-muted-foreground">
                    {t(providers.length > 0 ? "agentSettings.noChatProviders" : "agentSettings.noProviders")}
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => setAddingProvider(true)}>
                    <Plus className="size-3.5" /> {t("llmSettings.addProvider")}
                  </Button>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {[
                      ...chatProviders.map((p) => ({ id: p.id, name: p.name || p.id })),
                      ...d.providers
                        .filter((id) => !chatProviders.some((p) => p.id === id))
                        .map((id) => {
                          const existing = providers.find((p) => p.id === id);
                          return { id, name: existing ? existing.name || existing.id : t("agentSettings.deletedProvider", { id }) };
                        }),
                    ].map((p) => (
                      <label key={p.id} className="flex cursor-pointer items-center gap-1.5">
                        <Checkbox
                          checked={d.providers.includes(p.id)}
                          onCheckedChange={(on) => {
                            const next = on ? [...d.providers, p.id] : d.providers.filter((x) => x !== p.id);
                            // 默认模型不在新的服务商里了就清掉，免得存一个用不上的
                            const m = d.defaults.model;
                            const defaults =
                              m && next.length && !next.some((x) => m.startsWith(x + "/")) ? (({ model: _, ...r }) => r)(d.defaults) : d.defaults;
                            set({ providers: next, defaults });
                          }}
                        />
                        {p.name}
                      </label>
                    ))}
                  </div>
                  <div className="text-[11px] text-muted-foreground">{t("agentSettings.providersHint")}</div>
                </div>
              )}
              <ProviderDialog
                target={addingProvider ? "new" : null}
                onClose={() => setAddingProvider(false)}
                onSaved={(p) => {
                  if (isChatProvider(p) && !d.providers.includes(p.id)) set({ providers: [...d.providers, p.id] });
                }}
              />
            </>
          )}
          {/* every engine takes a prompt; an external one gets it with the first message (hub context.go) */}
          <>
            <span className="self-start pt-1.5 text-muted-foreground">{t("agentSettings.prompt")}</span>
            <div className="space-y-1">
              <textarea
                className="min-h-24 w-full rounded-md border bg-card p-2 text-[12px]"
                value={d.prompt}
                onChange={(e) => set({ prompt: e.target.value })}
                onKeyDown={stop}
                placeholder={t("agentSettings.promptPlaceholder")}
              />
              <div className="text-[11px] text-muted-foreground">{t(role ? "agentSettings.promptHint" : "agentSettings.promptHintExternal")}</div>
            </div>
          </>
        </div>

        {/* An agent only says who runs (the person, 2026-12-11): skills and MCP are the layers' (global → project → bot).
            A list made before that still applies, so it shows until cleared, with no way to grow it. */}
        {role && (d.skills || d.mcp) && (
          <div className="space-y-2 rounded-md border border-warn/40 p-2.5">
            <div className="flex items-start gap-2">
              <div className="flex-1 text-[12px] text-muted-foreground">{t("agentSettings.legacyExt")}</div>
              <Button size="sm" variant="outline" className="shrink-0 text-[12px]" onClick={() => set({ skills: null, mcp: null })}>
                {t("agentSettings.legacyExtClear")}
              </Button>
            </div>
            <ExtPicker kind={d.kind as "claude" | "codex" | "native"} skills={d.skills} mcp={d.mcp} onChange={(p) => set(p)} />
          </div>
        )}

        <DefaultsEditor
          id={d.id}
          base={d.kind}
          providers={d.kind === "native" ? d.providers : undefined}
          probed={probed}
          probe={d.kind === "command" ? (d.command.trim() ? probe : "empty") : undefined}
          onProbe={() => runProbe(d.command, d.env, true)}
          value={d.defaults}
          onChange={(v) => set({ defaults: v })}
        />

        <div className="space-y-1.5 rounded-md border bg-card p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{t("agentSettings.showThinking")}</span>
            <Select value={d.showThinking} onValueChange={(v) => set({ showThinking: v as ThinkingDisplay })}>
              <SelectTrigger size="sm" className="w-56 max-w-full max-md:w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="expanded">{t("agentSettings.thinking.expanded")}</SelectItem>
                <SelectItem value="latest">{t("agentSettings.thinking.latest")}</SelectItem>
                <SelectItem value="collapsed">{t("agentSettings.thinking.collapsed")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="text-[11px] text-muted-foreground">{t("agentSettings.showThinkingHint")}</div>
        </div>

        {((d.kind !== "native" && d.kind !== "command") || preset) && (
          <div className="space-y-2.5">
            <button className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setAdv(!adv)}>
              {adv ? "▾" : "▸"} {t(preset ? "agentSettings.advancedPreset" : "agentSettings.advanced")}
            </button>
            {adv && (
              <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 max-md:grid-cols-1 gap-y-2.5 max-md:[&>span.text-muted-foreground]:-mb-1.5 max-md:[&>span.text-muted-foreground]:pt-0">
                {preset ? (
                  <>
                    <span className="text-muted-foreground">{t("agentSettings.command")}</span>
                    <Input
                      value={d.command}
                      onChange={(e) => set({ command: e.target.value })}
                      onBlur={() => runProbe()}
                      onKeyDown={stop}
                      className="h-8 font-mono text-[12px]"
                      placeholder={preset.command.join(" ")}
                    />
                  </>
                ) : (
                  <>
                    <span className="text-muted-foreground">{t("agentSettings.bin")}</span>
                    <Input
                      value={d.bin}
                      onChange={(e) => set({ bin: e.target.value })}
                      onKeyDown={stop}
                      className="h-8 font-mono text-[12px]"
                      placeholder={t("agentSettings.binPlaceholder", { kind: d.kind })}
                    />
                    <span className="text-muted-foreground">{t("agentSettings.args")}</span>
                    <Input
                      value={d.args}
                      onChange={(e) => set({ args: e.target.value })}
                      onKeyDown={stop}
                      className="h-8 font-mono text-[12px]"
                      placeholder={t("agentSettings.argsPlaceholder", { example: d.kind === "claude" ? "--settings ~/my-settings.json" : "-c model=o3" })}
                    />
                  </>
                )}
                <span className="self-start pt-1.5 text-muted-foreground">{t("agentSettings.env")}</span>
                <textarea
                  className="h-24 w-full rounded-md border bg-card p-2 font-mono text-[12px]"
                  value={d.env}
                  spellCheck={false}
                  onChange={(e) => set({ env: e.target.value })}
                  onBlur={() => preset && runProbe()}
                  onKeyDown={stop}
                  placeholder={t("agentSettings.envPlaceholder")}
                />
              </div>
            )}
            {adv && d.kind === "claude" && (
              <div className="space-y-1.5 rounded-md bg-muted/60 p-2.5 text-[12px] text-muted-foreground">
                <div>
                  {t("agentSettings.claudeAccount1")}
                  <code className="font-mono">CLAUDE_CONFIG_DIR</code>
                  {t("agentSettings.claudeAccount2")}
                  <code className="font-mono">ANTHROPIC_API_KEY=sk-…</code>
                  {t("agentSettings.claudeAccount3")}
                  <code className="font-mono">ANTHROPIC_BASE_URL</code>
                  {t("agentSettings.claudeAccount4")}
                </div>
                {login && <LoginHint cmd={login} then={t("agentSettings.claudeLoginThen")} />}
              </div>
            )}
            {adv && d.kind === "codex" && (
              <div className="space-y-1.5 rounded-md bg-muted/60 p-2.5 text-[12px] text-muted-foreground">
                <div>
                  {t("agentSettings.codexAccount1")}
                  <code className="font-mono">CODEX_HOME</code>
                  {t("agentSettings.codexAccount2")}
                  <code className="font-mono">OPENAI_API_KEY=…</code>
                  {t("agentSettings.codexAccount3")}
                </div>
                {login && <LoginHint cmd={login} />}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Outside the scrolling part, so Save is always in reach on a long form; flush with the dialog's bottom edge */}
      <div className="flex shrink-0 items-center justify-end gap-2 border-t px-6 py-3 max-md:px-4">
        {restarts && (
          <div className={cn("mr-auto text-[12px]", busy ? "text-warn" : "text-muted-foreground")}>
            {busy ? t(busy === 1 ? "agentSettings.restartBusyOne" : "agentSettings.restartBusy", { n: busy }) : t("agentSettings.restartIdle")}
          </div>
        )}
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" onClick={onSave}>
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

/**
 * The role's icon (IconPicker): "默认" is the vendor logo for Claude Code / Codex / Antigravity, an automatic glyph otherwise; no
 * colour for logos and sprites (those draw their own).
 */
function RoleIconPicker({ d, onChange }: { d: Draft; onChange: (p: Partial<Draft>) => void }) {
  const vendor = vendorEngine(d);
  return (
    <IconPicker
      icon={d.icon}
      color={d.color}
      onChange={onChange}
      colorable={hasGlyph(d)}
      def={{
        title: vendor ? t("agentSettings.iconDefaultVendor", { name: BUILTIN_NAME[vendor] }) : t("agentSettings.iconDefaultAuto"),
        node: vendor ? <EngineIcon agent={vendor} className="size-5" /> : <AgentGlyph name={autoGlyph(d.id)} color={d.color} className="size-5" />,
        glyph: autoGlyph(d.id),
      }}
    />
  );
}

/** global: given with "全部" (the global source includes it); every Cand can be picked. */
export type Cand = { name: string; from: string; description?: string; global: boolean };

/**
 * What an agent on this engine can pick (`skills` / `mcp`) and what it gets with "全部" (global settings).
 * A pick isn't bound by the global source (backend ext.GerdrSkillsOn…): every switched-on one is offered, gerdr's
 * pool and the engine's own; switched-off ones aren't (off is a global kill switch). Gerdr Agent's own skills are
 * Claude Code's; for MCP it only ever uses gerdr's.
 */
export function candidates(v: ExtView, kind: ExtKind) {
  const s = v.settings;
  const own = kind === "codex" ? "Codex" : "Claude Code";
  const skills: Cand[] = [];
  const mcp: Cand[] = [];
  const add = (list: Cand[], c: Cand) => {
    const had = list.find((x) => x.name === c.name);
    if (had)
      had.global ||= c.global; // same name on both sides: the engine gets one of them under "全部"
    else list.push(c);
  };
  for (const sk of v.builtin) if (sk.enabled) add(skills, { name: sk.name, from: t("agentSettings.fromBuiltin"), description: sk.description, global: true });
  for (const sk of v.skills) if (sk.enabled) add(skills, { name: sk.name, from: APP_NAME, description: sk.description, global: s.skillSource !== "agent" });
  // A project's list covers every engine: both engines' own are offered
  const engines = kind === "project" ? (["Claude Code", "Codex"] as const) : ([own] as const);
  for (const e of engines)
    for (const sk of e === "Codex" ? v.agent.codexSkills : v.agent.claudeSkills)
      add(skills, { name: sk.name, from: e, description: sk.description, global: s.skillSource !== "gerdr" });
  for (const m of s.mcp) if (m.enabled) add(mcp, { name: m.name, from: APP_NAME, global: kind === "native" || s.mcpSource !== "agent" });
  if (kind !== "native")
    for (const e of engines)
      for (const m of e === "Codex" ? v.agent.codexMCP : v.agent.claudeMCP) if (m.enabled) add(mcp, { name: m.name, from: e, global: s.mcpSource !== "gerdr" });
  return { skills, mcp };
}

/** An agent's engine, or "project": what a project switches off, which applies to every engine (ProjectExtDialog). */
type ExtKind = "claude" | "codex" | "native" | "project";

function ExtPicker({
  kind,
  skills,
  mcp,
  onChange,
}: {
  kind: "claude" | "codex" | "native";
  skills: string[] | null;
  mcp: string[] | null;
  onChange: (p: { skills?: string[] | null; mcp?: string[] | null }) => void;
}) {
  const [view, setView] = useState<ExtView | null>(null);
  const version = useStore((s) => s.extVersion);
  useEffect(() => {
    api
      .ext()
      .then(setView)
      .catch((e) => toast.error(t("agentSettings.extLoadFailed", { error: e.message })));
  }, [version]);
  if (!view) return <div className="text-[12px] text-muted-foreground">{t("agentSettings.extLoading")}</div>;
  const c = candidates(view, kind);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Pick
        label="Skill"
        items={c.skills}
        value={skills}
        onChange={(v) => onChange({ skills: v })}
        note={kind === "claude" ? t("agentSettings.noteClaudeSkill") : kind === "codex" ? t("agentSettings.noteCodexSkill") : undefined}
      />
      <Pick
        label="MCP"
        items={c.mcp}
        value={mcp}
        onChange={(v) => onChange({ mcp: v })}
        note={kind === "claude" ? t("agentSettings.noteClaudeMcp") : undefined}
        allHint={kind === "native" ? t("agentSettings.allHintNative", { n: c.mcp.filter((i) => i.global).length }) : undefined}
      />
    </div>
  );
}

/** 一组勾选：「全部（照全局设置）」或「只给勾上的」。 */
function Pick({
  label,
  items,
  value,
  onChange,
  note,
  allHint,
}: {
  label: string;
  items: Cand[];
  value: string[] | null;
  onChange: (v: string[] | null) => void;
  note?: string;
  allHint?: string; // 「全部」时的说明，不给就是「照设置里的来源」
}) {
  const limited = value !== null;
  // 存着的名字现在列表里没有了（skill 删了、MCP 改名了）：也列出来，不然勾不掉
  const gone = (value ?? []).filter((n) => !items.some((i) => i.name === n)).map((n): Cand => ({ name: n, from: t("agentSettings.fromGone"), global: false }));
  return (
    <div className="space-y-1.5 rounded-md border bg-card p-2.5">
      <div className="flex items-center gap-2">
        <span className="font-medium">{label}</span>
        <span className="flex-1" />
        <div className="flex rounded-md border text-[12px]">
          {(
            [
              [t("agentSettings.pickAll"), false],
              [t("agentSettings.pickSome"), true],
            ] as const
          ).map(([text, on]) => (
            <button
              key={text}
              className={cn(
                "px-2 py-0.5 first:rounded-l-md last:rounded-r-md",
                limited === on ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
              // switching to a pick starts from what "全部" gives, so nothing changes until a box is touched
              onClick={() => onChange(on ? (value ?? items.filter((i) => i.global).map((i) => i.name)) : null)}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      {!limited ? (
        <div className="text-[12px] text-muted-foreground">{allHint ?? t("agentSettings.allHint", { label, n: items.filter((i) => i.global).length })}</div>
      ) : (
        <div className="max-h-52 space-y-0.5 overflow-auto">
          {items.length + gone.length === 0 && <div className="text-[12px] text-muted-foreground">{t("agentSettings.nothingToPick")}</div>}
          {[...items, ...gone].map((i) => (
            <label key={i.name} className="flex cursor-pointer items-start gap-2 rounded-sm px-1 py-0.5 hover:bg-accent" title={i.description}>
              <Checkbox
                className="mt-0.5"
                checked={value!.includes(i.name)}
                onCheckedChange={(on) => onChange(on ? [...value!, i.name] : value!.filter((n) => n !== i.name))}
              />
              <span className="min-w-0 flex-1 truncate text-[12px]">{i.name}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{i.from}</span>
            </label>
          ))}
        </div>
      )}
      {limited && note && <div className="text-[11px] leading-snug text-muted-foreground">{note}</div>}
    </div>
  );
}

/** 新会话默认：模式 + agent 报过的配置项（模型、思考强度…）。选项来自上次开会话时 agent 报的那份。 */
function DefaultsEditor({
  id,
  base,
  providers,
  probed,
  probe,
  onProbe,
  value,
  onChange,
}: {
  id: string;
  base: string;
  providers?: string[]; // Native 引擎的 agent：模型只列这几家的（空 = 全部）
  probed?: Options; // an external agent's options just read from its command (wins over the cached ones)
  probe?: Probe | null | "empty"; // an external agent: how reading its options stands ("empty" = no command yet)
  onProbe?: () => void;
  value: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
}) {
  const agents = useStore((s) => s.agents);
  const all = useLLMProviders();
  const o = probed ?? optionsOf(agents, id, base);
  const rows: { key: string; label: string; options: { value: string; name: string }[] }[] = [];
  if (o?.modes?.availableModes.length)
    rows.push({ key: MODE, label: t("agentSettings.mode"), options: o.modes.availableModes.map((m) => ({ value: m.id, name: m.name })) });
  for (const c of o?.config ?? [])
    rows.push({
      key: c.id,
      label: c.id === "model" ? t("agentSettings.model") : c.id === "effort" ? t("agentSettings.effort") : c.name,
      options: flatOptions(c),
    });
  if (base === "native") {
    // Native 的模型直接按配置里的服务商列（不靠上次报的那份：那份是全部服务商的，换了勾选也不跟着变）
    const ps = all.filter((p) => !providers?.length || providers.includes(p.id));
    const models = ps.flatMap((p) =>
      p.models
        .filter((m) => !isImageModel(m))
        .map((m) => ({ value: `${p.id}/${m.id}`, name: `${m.name || m.id}${ps.length > 1 ? ` · ${p.name || p.id}` : ""}` })),
    );
    const row = { key: "model", label: t("agentSettings.model"), options: models };
    const i = rows.findIndex((r) => r.key === "model");
    if (i >= 0) rows[i] = row;
    else if (models.length) rows.push(row);
  }
  const put = (k: string, v: string) => {
    const next = { ...value };
    if (v === UNSET) delete next[k];
    else next[k] = v;
    onChange(next);
  };
  return (
    <div className="space-y-1.5 rounded-md border bg-card p-2.5">
      <div className="font-medium">{t("agentSettings.newSessionDefaults")}</div>
      {probe && probe !== "empty" && probe.state === "loading" ? (
        <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {t("agentSettings.probing")}
        </div>
      ) : probe && probe !== "empty" && probe.state === "error" ? (
        <div className="space-y-1 text-[12px]">
          <div className="break-words text-bad">{t("agentSettings.probeFailed", { error: probe.error ?? "" })}</div>
          <button className="text-muted-foreground underline hover:text-foreground" onClick={onProbe}>
            {t("agentSettings.probeRetry")}
          </button>
        </div>
      ) : !rows.length ? (
        <div className="text-[12px] text-muted-foreground">
          {probe === "empty" ? t("agentSettings.noOptionsNoCommand") : probe ? t("agentSettings.probeNothing") : t("agentSettings.noOptions")}
        </div>
      ) : (
        <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 max-md:grid-cols-1 gap-y-2 max-md:gap-y-2.5 max-md:[&>div>span.text-muted-foreground]:-mb-1 max-md:[&>div>span.text-muted-foreground]:pt-0">
          {rows.map((r) => {
            const v = value[r.key];
            const known = !v || r.options.some((x) => x.value === v);
            return (
              <div key={r.key} className="contents">
                <span className="text-muted-foreground">{r.label}</span>
                <Select value={v ?? UNSET} onValueChange={(x) => put(r.key, x)}>
                  <SelectTrigger size="sm" className="w-64 max-w-full max-md:w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={UNSET}>
                      {t("agentSettings.unset", {
                        what: id === "native" && r.key === "model" ? t("agentSettings.unsetFirstModel") : t("agentSettings.unsetAgentDefault"),
                      })}
                    </SelectItem>
                    {!known && <SelectItem value={v}>{t("agentSettings.optionGone", { value: v })}</SelectItem>}
                    {r.options.map((x) => (
                      <SelectItem key={x.value} value={x.value}>
                        {x.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>
      )}
      <div className="text-[11px] text-muted-foreground">{t("agentSettings.defaultsNote")}</div>
    </div>
  );
}

function LoginHint({ cmd, then }: { cmd: string; then?: string }) {
  const [copied, copy] = useCopied();
  return (
    <div className="space-y-1">
      <div>{then ? t("agentSettings.runThisThen", { then }) : t("agentSettings.runThis")}</div>
      <div className="flex items-start gap-1.5">
        <code className="min-w-0 flex-1 rounded-sm bg-card px-2 py-1 font-mono break-all text-foreground">{cmd}</code>
        <Button size="icon" variant="ghost" className="size-7 shrink-0" title={t("common.copy")} onClick={() => copy(cmd)}>
          {copied ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
        </Button>
      </div>
    </div>
  );
}
