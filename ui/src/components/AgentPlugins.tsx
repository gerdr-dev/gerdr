import { useEffect, useState, type ReactNode } from "react";
import { Blocks, ChevronDown, ChevronRight, FolderInput, Link2, Pin, Plus, Settings2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, type AgentPlugin } from "@/lib/api";
import { currentSpace } from "@/lib/layout";
import { closeDialog, get, set, setConfig, useStore } from "@/lib/store";
import { choice, inherited, pluginLayers } from "@/lib/pluginDefaults";
import { startPanel } from "@/lib/actions/shared";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/lib/confirm";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./ui/dialog";
import { SettingsPrompt } from "./SettingsPrompt";
import { PickButton } from "./StartParts";
import { Switch } from "./ui/switch";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./ui/context-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "./ui/sheet";
import { usePhone, useVvhStyle } from "@/lib/phone";
import { Popover, PopoverTrigger, PopoverContent } from "./ui/popover";

function usePlugins(host: string, visible: boolean) {
  const [list, update] = useState<AgentPlugin[]>([]);
  const [error, fail] = useState("");
  const [loaded, markLoaded] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    api
      .agentPlugins(host)
      .then((r) => {
        if (live) {
          update(r);
          markLoaded(true);
          fail("");
        }
      })
      .catch((e) => {
        if (live) fail(e.status === 404 ? t("agentPlugins.unsupported") : e.message);
      });
    return () => {
      live = false;
    };
  }, [visible, host, version]);
  return { list, loaded, error, reload: () => refresh((v) => v + 1) };
}
function details(p: AgentPlugin) {
  return [p.description, ...p.skills, ...p.servers, ...(p.warnings ?? [])].filter(Boolean).join(" · ");
}
// A package may contain dozens of skills: show counts, keep the names in the
// tooltip and the search, so one plugin can't push the others off a phone screen.
function pluginCounts(p: AgentPlugin) {
  return [p.skills.length > 0 && `${p.skills.length} Skill`, p.servers.length > 0 && `${p.servers.length} MCP`].filter(Boolean).join(" · ");
}

// Text on the left, controls on the right spanning the whole row, so the switch
// stays centred whether the description takes one line or two. The status may
// appear or disappear while the person is comparing plugins: it sits with the
// name and wraps. `action` (the picker's pin) goes inside the row, next to the
// switch, instead of in a separate column that never lined up with it.
function PluginToggle({
  name,
  plugin,
  checked,
  onChange,
  disabled,
  status,
  action,
  compact = false,
}: {
  name: string;
  plugin?: AgentPlugin;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  status?: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  const counts = plugin && pluginCounts(plugin);
  return (
    <label
      className={cn(
        "group/plugin grid min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-md border border-transparent text-left hover:bg-accent",
        compact ? "px-2 py-1.5" : "min-h-11 p-2.5 text-sm",
        checked && "bg-brand/10",
        checked && !compact && "border-brand/50",
        disabled && "cursor-default",
      )}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className={cn("min-w-0 break-words font-medium", checked && "text-brand")}>{name}</span>
          {counts && <span className="text-[11px] whitespace-nowrap text-muted-foreground">{counts}</span>}
          {status && <span className={cn("text-[11px] whitespace-nowrap", compact ? "text-brand/80" : "text-warn")}>{status}</span>}
        </span>
        {(plugin?.description || !plugin) && (
          <span
            className={cn("min-w-0 break-words text-xs text-muted-foreground", compact ? "line-clamp-1" : "line-clamp-2")}
            title={plugin ? details(plugin) : undefined}
          >
            {plugin ? plugin.description : t("agentPlugins.missing")}
          </span>
        )}
        {plugin?.warnings?.map((w) => (
          <span key={w} className="break-words text-xs text-warn">
            {w}
          </span>
        ))}
      </span>
      {/* The switch comes first in the DOM: a click on the label goes to its first
          button, which must be the switch, not the pin drawn before it. */}
      <span className="flex items-center gap-1">
        <Switch className="order-last" aria-label={name} checked={checked} disabled={disabled} onCheckedChange={onChange} />
        {action}
      </span>
    </label>
  );
}
function changeChoice(ids: string[] | undefined, id: string, want: boolean, parent: boolean) {
  const rest = (ids ?? []).filter((n) => n !== id && n !== "-" + id);
  if (want !== parent) rest.push(want ? id : "-" + id);
  return rest;
}
function setDefault(scope: string, id: string, want: boolean, parent = false) {
  const rules = { ...get().config.agentPluginDefaults };
  const next = changeChoice(rules[scope], id, want, parent);
  if (next.length) rules[scope] = next;
  else delete rules[scope];
  setConfig({ agentPluginDefaults: rules });
}
function useDefaultLayers(project: string, panel?: string) {
  const rules = useStore((s) => s.config.agentPluginDefaults);
  return pluginLayers(rules, project, panel);
}

export function PluginDefaults({ project, panel }: { project: string; panel?: string }) {
  const { list, error } = usePlugins("", true);
  const layers = useDefaultLayers(project, panel);
  const scope = layers.pop()!;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{t(panel ? "agentPlugins.panelHint" : "agentPlugins.projectHint")}</p>
      {error ? (
        <p>{error}</p>
      ) : !list.length ? (
        <Button variant="outline" size="sm" onClick={() => set({ dialog: { kind: "settings", tab: "agentPlugins" } })}>
          {t("agentPlugins.manage")}
        </Button>
      ) : (
        <div className="divide-y">
          {list.map((p) => {
            const parent = inherited(layers, p.name),
              own = choice(scope.ids, p.name);
            return (
              <div key={p.name} className="flex items-center gap-2 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="truncate">{p.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {[own === undefined ? parent.label : scope.label, p.description].filter(Boolean).join(" · ")}
                  </div>
                </div>
                {own !== undefined && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-xs text-muted-foreground"
                    onClick={() => setDefault(scope.key, p.name, parent.enabled, parent.enabled)}
                  >
                    {t("agentPlugins.inherit")}
                  </Button>
                )}
                <Switch aria-label={p.name} checked={own ?? parent.enabled} onCheckedChange={(value) => setDefault(scope.key, p.name, value, parent.enabled)} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function AgentPluginPicker({
  host,
  project,
  selected: changes,
  onChange,
  chip,
}: {
  host: string;
  project: string;
  selected: string[];
  onChange: (ids: string[]) => void;
  /** One of the start page's pickers (StartParts), looking and closing as they do, on a phone too. */
  chip?: boolean;
}) {
  const panel = useStore(startPanel);
  const layers = useDefaultLayers(project, panel);
  const [open, show] = useState(false);
  const [query, search] = useState("");
  const settings = useStore((s) => s.dialog?.kind === "settings");
  const { list, error, loaded } = usePlugins(host, !settings);
  useEffect(() => {
    // An old chat can still name an uninstalled plugin. Don't submit an
    // invisible selection that would prevent the new session from starting.
    if (!loaded || !changes.length) return;
    const available = changes.filter((id) => list.some((p) => p.name === id.replace(/^-/, "")));
    if (available.length !== changes.length) onChange(available);
  }, [loaded, changes, list, onChange]);
  const key = "gerdr.agentPlugins.pinned." + host;
  const [pins, pin] = useState(() => localStorage.getItem(key)?.split(",").filter(Boolean) ?? []);
  const defaults = (id: string) =>
    host ? { enabled: !!list.find((p) => p.name === id)?.defaultEnabled, label: t("agentPlugins.hostDefault") } : inherited(layers, id);
  const selected = list.map((p) => p.name).filter((id) => choice(changes, id) ?? defaults(id).enabled);
  const toggle = (id: string) => {
    const ids = changeChoice(changes, id, !selected.includes(id), defaults(id).enabled);
    const effective = list.map((p) => p.name).filter((n) => choice(ids, n) ?? defaults(n).enabled);
    if (ids.join(",").length > 256 || (effective.join(",").length > 256 && effective.length > selected.length)) return toast.error(t("agentPlugins.truncated"));
    onChange(ids);
  };
  const quick = [...new Set([...selected, ...pins.filter((id) => list.some((p) => p.name === id))])].slice(0, 2);
  const phone = usePhone();
  const style = useVvhStyle(phone && open);
  const setOpen = (v: boolean) => {
    show(v);
    if (v) search("");
  };
  const choices = (
    <>
      {list.length > 4 && <Input placeholder={t("agentPlugins.search")} value={query} onChange={(e) => search(e.target.value)} />}
      <div className="flex items-center gap-1 px-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">{t("agentPlugins.temporary")}</span>
        {changes.length > 0 && (
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => onChange([])}>
            {t("agentPlugins.reset")}
          </Button>
        )}
        {/* Not a footer: the popover closes on Esc or a click outside, so a Close
            button was the heaviest thing in it while doing the least. */}
        {!host && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => {
              show(false);
              set({ dialog: { kind: "settings", tab: "agentPlugins" } });
            }}
          >
            <Settings2 className="size-3.5" />
            {t("agentPlugins.manage")}
          </Button>
        )}
      </div>
      <div className="min-h-0 space-y-0.5 overflow-auto overscroll-contain md:max-h-[40dvh]">
        {error || (!list.length && <p className="p-2 text-muted-foreground">{t("agentPlugins.empty")}</p>)}
        {list
          .filter((p) => (p.name + " " + details(p)).toLowerCase().includes(query.trim().toLowerCase()))
          .map((p) => {
            const active = selected.includes(p.name),
              pinned = pins.includes(p.name);
            const togglePin = () => {
              const next = pinned ? pins.filter((x) => x !== p.name) : [p.name, ...pins];
              localStorage.setItem(key, next.join(","));
              pin(next);
            };
            const pinLabel = t(pinned ? "agentPlugins.unpin" : "agentPlugins.pin");
            // Phones have no hover: the pin lives in the long-press menu there.
            const pinButton = !phone && (
              <button
                type="button"
                title={pinLabel}
                aria-label={pinLabel}
                onClick={(e) => {
                  e.preventDefault();
                  togglePin();
                }}
                className={cn(
                  "flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background/60 hover:text-foreground focus-visible:opacity-100",
                  !pinned && "opacity-0 group-hover/plugin:opacity-100",
                )}
              >
                {/* As in the folder list beside it (StartParts) */}
                <Pin className="size-2.75" strokeWidth={1.75} />
              </button>
            );
            const control = (
              <PluginToggle
                key={p.name}
                compact
                name={p.name}
                plugin={p}
                checked={active}
                onChange={() => toggle(p.name)}
                action={pinButton}
                status={choice(changes, p.name) !== undefined ? t("agentPlugins.once") : defaults(p.name).enabled ? defaults(p.name).label : undefined}
              />
            );
            if (!phone) return control;
            return (
              <ContextMenu key={p.name}>
                <ContextMenuTrigger asChild>
                  <div className="flex">{control}</div>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem onSelect={togglePin}>
                    <Pin className="size-3.5" />
                    {pinLabel}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
      </div>
    </>
  );
  const pick = chip && (
    <PickButton className="shrink-0 max-md:relative max-md:after:absolute max-md:after:inset-x-0 max-md:after:-inset-y-1">
      <Blocks className="size-3.5 shrink-0" />
      {selected.length > 2 ? t("agentPlugins.picked", { count: selected.length }) : t("agentPlugins.title")}
    </PickButton>
  );
  // On a page with a box of its own (chip): the caret goes back there, ready to type
  const toBox = chip ? (e: Event) => (e.preventDefault(), void window.dispatchEvent(new Event("gerdr:refocus"))) : undefined;
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5 text-[12px]", chip && "flex-wrap")}>
      {phone ? (
        <Sheet open={open} onOpenChange={setOpen}>
          {!chip && (
            <span className="shrink-0 text-muted-foreground">
              {selected.length > 2 ? t("agentPlugins.picked", { count: selected.length }) : t("agentPlugins.tab")}
            </span>
          )}
          <SheetTrigger asChild>
            {pick || (
              <button
                type="button"
                className="relative order-last ml-auto flex h-7 shrink-0 items-center justify-center gap-1 rounded-md border px-2 text-muted-foreground after:absolute after:inset-x-0 after:-inset-y-1 hover:bg-accent"
                aria-label={t("agentPlugins.title")}
              >
                <Plus className="size-4" />
                {!quick.length && t("agentPlugins.select")}
              </button>
            )}
          </SheetTrigger>
          <SheetContent
            side="bottom"
            style={style}
            aria-describedby={undefined}
            className="max-h-[min(75dvh,calc(var(--vvh,100dvh)-1rem))] gap-2 rounded-t-xl px-3 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[13px]"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={toBox}
          >
            <SheetTitle className="px-2 text-[15px]">{t("agentPlugins.title")}</SheetTitle>
            {choices}
          </SheetContent>
        </Sheet>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            {pick || (
              <button type="button" className="flex h-8 shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground">
                <Blocks className="size-4" />
                {selected.length > 2 ? t("agentPlugins.picked", { count: selected.length }) : t("agentPlugins.title")}
                <ChevronDown className="size-3.5" />
              </button>
            )}
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-[min(22rem,90vw)] space-y-2 p-2 text-[13px]"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={toBox}
          >
            {choices}
          </PopoverContent>
        </Popover>
      )}
      {quick.map((n) => (
        <label
          key={n}
          title={n}
          className={cn(
            "flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md border px-2",
            !chip && "md:h-8 md:rounded-lg",
            "max-md:relative max-md:isolate max-md:before:absolute max-md:before:-z-10 max-md:before:inset-x-0 max-md:before:-inset-y-1",
            selected.includes(n) ? "border-brand bg-brand/10 text-brand" : "hover:bg-accent",
          )}
        >
          <span className="truncate">{n}</span>
          <Switch size="sm" aria-label={n} checked={selected.includes(n)} onCheckedChange={() => toggle(n)} />
        </label>
      ))}
    </div>
  );
}
type Edit = { project: string; id: string; part: "skill" | "mcp"; skill: string; content: string; fresh?: boolean };
export function AgentPluginSettings({ open }: { open: boolean }) {
  const project = useStore((s) => currentSpace(s.layout));
  const global = useStore((s) => s.config.agentPluginDefaults?.global);
  const { list, error, reload } = usePlugins("", open);
  const [mode, setMode] = useState<"new" | "install" | "link" | null>(null);
  const [value, change] = useState(""),
    [desc, describe] = useState("");
  const [importId, setImportId] = useState("");
  const [expanded, expand] = useState("");
  const [edit, write] = useState<Edit | null>(null);
  const [busy, working] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    working(true);
    try {
      await fn();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      working(false);
    }
  };
  const file = (id: string, part: Edit["part"], skill = "") =>
    run(async () => {
      const fresh = part === "skill" && !skill;
      const content = fresh
        ? "---\nname: \ndescription: " + t("agentPlugins.skillHint") + "\n---\n\n"
        : (await api.agentPluginFile(id, project, part, skill)).content;
      write({ project, id, part, skill, content, fresh });
    });
  const save = () =>
    run(async () => {
      if (edit) {
        const name = edit.skill.trim();
        const body = edit.fresh ? edit.content.replace(/^name: *$/m, "name: " + name) : edit.content;
        await api.agentPluginFile(edit.id, edit.project, edit.part, name, body);
        write(null);
      } else {
        const p =
          mode === "link"
            ? await api.importSkillPlugin(value.trim(), importId.trim())
            : await api.installAgentPlugin(mode === "install" ? { path: value.trim() } : { name: value.trim(), description: desc.trim() });
        expand(p.name);
        if (mode === "link") toast.success(t("agentPlugins.imported", { name: p.name }));
        cancel();
      }
      reload();
      if (mode !== "link") toast.success(t("common.saved"));
    });
  const cancel = () => {
    write(null);
    setMode(null);
    change("");
    describe("");
    setImportId("");
  };
  if (edit || mode)
    return (
      <div className="space-y-3 text-sm">
        <h3 className="font-medium">
          {edit
            ? edit.id + " / " + (edit.part === "mcp" ? "mcp.json" : edit.skill || t("agentPlugins.method"))
            : t(mode === "link" ? "agentPlugins.importSkill" : mode === "new" ? "agentPlugins.new" : "agentPlugins.install")}
        </h3>
        {mode === "new" && <SettingsPrompt text={t("agentPlugins.createPrompt")} />}
        {edit?.part === "skill" && (
          <SettingsPrompt
            editing={!edit.fresh}
            text={edit.fresh ? t("agentPlugins.addSkillPrompt", { plugin: edit.id }) : t("agentPlugins.editSkillPrompt", { plugin: edit.id, name: edit.skill })}
          />
        )}
        {edit ? (
          <>
            {edit.fresh && <Input value={edit.skill} onChange={(e) => write({ ...edit, skill: e.target.value })} placeholder={t("agentPlugins.skillName")} />}
            {edit.part !== "skill" && <p className="text-xs text-muted-foreground">{t("agentPlugins.mcpHint")}</p>}
            <textarea
              spellCheck={false}
              value={edit.content}
              onChange={(e) => write({ ...edit, content: e.target.value })}
              className="h-[40dvh] w-full rounded-md border bg-background p-3 font-mono text-[13px]"
            />
          </>
        ) : mode === "link" ? (
          <>
            <p className="text-xs text-muted-foreground">{t("agentPlugins.linkHelp")}</p>
            <Input
              type="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
              placeholder={t("agentPlugins.link")}
              aria-label={t("agentPlugins.link")}
              value={value}
              onChange={(e) => change(e.target.value)}
            />
            <Input
              autoCapitalize="none"
              spellCheck={false}
              disabled={busy}
              placeholder={t("agentPlugins.linkName")}
              aria-label={t("agentPlugins.linkName")}
              value={importId}
              onChange={(e) => setImportId(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t("agentPlugins.linkScope")}</p>
          </>
        ) : (
          <>
            {mode === "install" && <p className="text-xs text-muted-foreground">{t("agentPlugins.trust")}</p>}
            <Input placeholder={t(mode === "new" ? "agentPlugins.name" : "agentPlugins.path")} value={value} onChange={(e) => change(e.target.value)} />
            {mode === "new" && <Input placeholder={t("agentPlugins.desc")} value={desc} onChange={(e) => describe(e.target.value)} />}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={cancel}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={
              busy || (edit ? !!edit.fresh && (!edit.skill.trim() || list.find((p) => p.name === edit.id)?.skills.includes(edit.skill.trim())) : !value.trim())
            }
            onClick={save}
          >
            {mode === "link" ? t(busy ? "agentPlugins.importing" : "agentPlugins.importSkill") : t("common.save")}
          </Button>
        </div>
      </div>
    );
  return (
    <div className="space-y-3 text-sm">
      <p className="text-[12px] text-muted-foreground">{t("agentPlugins.intro")}</p>
      {error ? (
        <p className="text-muted-foreground">{error}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 max-md:gap-1.5 max-md:[&>button]:gap-1 max-md:[&>button]:px-2 max-md:[&>button]:text-xs">
            <Button size="sm" onClick={() => setMode("link")}>
              <Link2 />
              {t("agentPlugins.importSkill")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setMode("new")}>
              <Plus className="max-md:hidden" />
              {t("agentPlugins.new")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setMode("install")}>
              <FolderInput className="max-md:hidden" />
              {t("agentPlugins.install")}
            </Button>
          </div>
          <SettingsPrompt text={t("agentPlugins.createPrompt")} />
          {!list.length && <div className="rounded-lg border border-dashed p-5 text-center text-muted-foreground">{t("agentPlugins.empty")}</div>}
          {list.length > 0 && <p className="text-xs text-muted-foreground">{t("agentPlugins.globalHint")}</p>}
          {list.map((p) => (
            <div className="rounded-lg border" key={p.name}>
              <div className="flex items-center gap-2 pr-3">
                <button
                  className="flex min-w-0 flex-1 items-center gap-2 p-3 text-left hover:bg-accent"
                  onClick={() => expand(expanded === p.name ? "" : p.name)}
                  aria-expanded={expanded === p.name}
                >
                  <Blocks className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1 break-words">
                    {p.name} {p.version}
                    <p className="text-xs text-muted-foreground">{p.description}</p>
                  </div>
                  <ChevronRight className={cn("size-4", expanded === p.name && "rotate-90")} />
                </button>
                <Switch
                  aria-label={t("agentPlugins.globalSwitch", { name: p.name })}
                  checked={choice(global, p.name) ?? false}
                  onCheckedChange={(v) => setDefault("global", p.name, v)}
                />
              </div>
              {expanded === p.name && (
                <div className="space-y-2 border-t p-3">
                  <SettingsPrompt editing text={t("agentPlugins.editPrompt", { plugin: p.name })} />
                  <p className="select-text break-all font-mono text-xs text-muted-foreground">{p.dir}</p>
                  {p.warnings?.map((w) => (
                    <p key={w} className="break-words text-xs text-warn">
                      {w}
                    </p>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    {p.skills.map((n) => (
                      <Button size="sm" key={n} variant="outline" onClick={() => file(p.name, "skill", n)}>
                        {n}
                      </Button>
                    ))}
                    <Button size="sm" variant="outline" onClick={() => file(p.name, "skill")}>
                      <Plus />
                      {t("agentPlugins.method")}
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => file(p.name, "mcp")}>
                      MCP · {p.servers.length}
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="ml-auto size-8"
                      title={t("common.remove")}
                      onClick={() =>
                        run(async () => {
                          if (
                            await askConfirm({
                              title: t("agentPlugins.forget", { name: p.name }),
                              description: t("agentPlugins.kept"),
                              action: t("common.remove"),
                              destructive: true,
                            })
                          ) {
                            await api.removeAgentPlugin(p.name);
                            reload();
                          }
                        })
                      }
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

// Edit the effective selection. Recomputing today's defaults here could silently
// enable a plugin on a conversation that predates the default.
export function SessionPluginDialog({ id, open }: { id: string; open: boolean }) {
  const session = useStore((s) => s.sessions[id]);
  const host = session?.host?.id ?? "";
  const { list, error, loaded } = usePlugins(host, true);
  const current = session?.tags?.agentPlugins ?? "";
  const [delta, change] = useState<Record<string, boolean>>({});
  const [query, search] = useState("");
  const [saving, save] = useState(false);
  const ids = current.split(",").filter(Boolean);
  const actual = session?.turn ? (session.activePlugins ?? current).split(",").filter(Boolean) : undefined;
  const names = [...new Set([...ids, ...(actual ?? []), ...list.map((p) => p.name)])];
  const selected = names.filter((name) => (Object.hasOwn(delta, name) ? delta[name] : ids.includes(name)));
  const byName = new Map(list.map((p) => [p.name, p]));
  const apply = async () => {
    if (selected.join(",").length > 256) return toast.error(t("agentPlugins.truncated"));
    save(true);
    try {
      await api.setSessionPlugins(id, selected);
      const d = get().dialog;
      if (d?.kind === "sessionPlugins" && d.sessionId === id) closeDialog();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      save(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !saving) closeDialog();
      }}
    >
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("agentPlugins.title")}</DialogTitle>
          <DialogDescription>{t("agentPlugins.sessionHint")}</DialogDescription>
        </DialogHeader>
        {names.length > 4 && <Input placeholder={t("agentPlugins.search")} value={query} onChange={(e) => search(e.target.value)} />}
        <div className="min-h-0 space-y-1 overflow-y-auto">
          {error ? (
            <p className="text-sm text-bad">{error}</p>
          ) : !loaded ? (
            <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : !names.length ? (
            <p className="text-sm text-muted-foreground">{t("agentPlugins.empty")}</p>
          ) : (
            names.map((name) => {
              const p = byName.get(name);
              const active = selected.includes(name);
              if (!(name + " " + (p ? details(p) : "")).toLowerCase().includes(query.trim().toLowerCase())) return null;
              return (
                <PluginToggle
                  key={name}
                  name={name}
                  plugin={p}
                  disabled={saving}
                  checked={active}
                  onChange={() => change((prev) => ({ ...prev, [name]: !active }))}
                  status={actual && actual.includes(name) !== active ? t(active ? "agentPlugins.next" : "agentPlugins.actual") : undefined}
                />
              );
            })
          )}
        </div>
        <DialogFooter className="flex-row items-center">
          {!host && (
            <Button disabled={saving} size="sm" variant="ghost" className="mr-auto" onClick={() => set({ dialog: { kind: "settings", tab: "agentPlugins" } })}>
              {t("agentPlugins.manage")}
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={saving} onClick={closeDialog}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            disabled={!session || !!error || !loaded || saving || selected.join(",") === current || selected.some((n) => !byName.has(n))}
            onClick={apply}
          >
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
