import { useEffect, useState } from "react";
import { Blocks, Check, ChevronDown, ChevronRight, FolderInput, Pin, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, type AgentPlugin } from "@/lib/api";
import { currentSpace } from "@/lib/layout";
import { hostStart, get, set, setConfig, useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/lib/confirm";
import { Switch } from "./ui/switch";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverTrigger, PopoverContent } from "./ui/popover";

function usePlugins(host: string, visible: boolean) {
  const [list, update] = useState<AgentPlugin[]>([]);
  const [error, fail] = useState("");
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    api
      .agentPlugins(host)
      .then((r) => {
        if (live) {
          update(r);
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
  return { list, error, reload: () => refresh((v) => v + 1) };
}
function details(p: AgentPlugin) {
  return [p.description, ...p.skills, ...p.servers, ...(p.warnings ?? [])].filter(Boolean).join(" · ");
}
// Match ext.PluginDefaults.For. A local change that agrees with the parent
// drops the override, so future changes to the parent flow through.
function choice(ids: string[] | undefined, id: string) {
  if (!Array.isArray(ids)) return undefined;
  for (let i = ids.length - 1; i >= 0; i--) {
    if (ids[i] === id) return true;
    if (ids[i] === "-" + id) return false;
  }
  return undefined;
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
  return [
    { key: "global", label: t("agentPlugins.global") },
    { key: "project:" + project, label: t("agentPlugins.project") },
    ...(panel ? [{ key: "panel:" + panel, label: t("agentPlugins.panel") }] : []),
  ].map((s) => ({ ...s, ids: rules?.[s.key] }));
}

function inherited(layers: ReturnType<typeof useDefaultLayers>, id: string) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i],
      enabled = choice(layer.ids, id);
    if (enabled !== undefined) return { enabled, label: layer.label };
  }
  return { enabled: false, label: "" };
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
}: {
  host: string;
  project: string;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const panel = useStore((s) => {
    if (host || !hostStart(s)) return undefined;
    const space = currentSpace(s.layout);
    const name = s.workPanels[space];
    return name ? space + "/" + name : space;
  });
  const layers = useDefaultLayers(project, panel);
  const [open, show] = useState(false);
  const [query, search] = useState("");
  const settings = useStore((s) => s.dialog?.kind === "settings");
  const { list, error } = usePlugins(host, !settings);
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
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[12px]">
      <Popover
        open={open}
        onOpenChange={(v) => {
          show(v);
          search("");
        }}
      >
        <PopoverTrigger asChild>
          <button type="button" className="flex h-8 shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground">
            <Blocks className="size-4" />
            {selected.length > 2 ? t("agentPlugins.picked", { count: selected.length }) : t("agentPlugins.title")}
            <ChevronDown className="size-3.5" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(22rem,90vw)] space-y-2 p-2 text-[13px]" onOpenAutoFocus={(e) => e.preventDefault()}>
          {list.length > 4 && <Input placeholder={t("agentPlugins.search")} value={query} onChange={(e) => search(e.target.value)} />}
          <div className="flex items-center justify-between gap-1 px-2 text-xs text-muted-foreground">
            {t("agentPlugins.temporary")}
            {changes.length > 0 && (
              <Button variant="ghost" size="sm" className="h-6 px-1 text-xs" onClick={() => onChange([])}>
                {t("agentPlugins.reset")}
              </Button>
            )}
          </div>
          <div className="max-h-[40dvh] overflow-auto">
            {error || (!list.length && <p className="p-2 text-muted-foreground">{t("agentPlugins.empty")}</p>)}
            {list
              .filter((p) => (p.name + " " + details(p)).toLowerCase().includes(query.trim().toLowerCase()))
              .map((p) => {
                const active = selected.includes(p.name),
                  pinned = pins.includes(p.name);
                return (
                  <div className="flex items-center gap-1" key={p.name}>
                    <button
                      aria-pressed={active}
                      onClick={() => toggle(p.name)}
                      className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-left hover:bg-accent", active && "bg-brand/10 text-brand")}
                    >
                      <span className="size-4 shrink-0">{active && <Check className="size-4" />}</span>
                      <div className="min-w-0 break-words">
                        {p.name}
                        <div className="text-xs text-muted-foreground">
                          {[choice(changes, p.name) !== undefined ? t("agentPlugins.once") : defaults(p.name).enabled ? defaults(p.name).label : "", details(p)]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </div>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title={t(pinned ? "agentPlugins.unpin" : "agentPlugins.pin")}
                      onClick={() => {
                        const a = pinned ? pins.filter((x) => x !== p.name) : [p.name, ...pins];
                        localStorage.setItem(key, a.join(","));
                        pin(a);
                      }}
                    >
                      <Pin className={cn("size-4", pinned && "fill-brand text-brand")} />
                    </Button>
                  </div>
                );
              })}
          </div>
          <div className="flex items-center justify-between border-t pt-2">
            {!host && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  show(false);
                  set({ dialog: { kind: "settings", tab: "agentPlugins" } });
                }}
              >
                {t("agentPlugins.manage")}
              </Button>
            )}
            <Button className="ml-auto" size="sm" onClick={() => show(false)}>
              {t("common.close")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {quick.map((n) => (
        <button
          key={n}
          title={n}
          onClick={() => toggle(n)}
          aria-pressed={selected.includes(n)}
          className={cn("h-8 min-w-0 truncate rounded-lg border px-2", selected.includes(n) ? "border-brand bg-brand/10 text-brand" : "hover:bg-accent")}
        >
          {n}
        </button>
      ))}
    </div>
  );
}
type Edit = { project: string; id: string; part: "skill" | "memory" | "mcp"; skill: string; content: string; fresh?: boolean };
export function AgentPluginSettings({ open }: { open: boolean }) {
  const project = useStore((s) => currentSpace(s.layout));
  const global = useStore((s) => s.config.agentPluginDefaults?.global);
  const { list, error, reload } = usePlugins("", open);
  const [mode, setMode] = useState<"new" | "install" | null>(null);
  const [value, change] = useState(""),
    [desc, describe] = useState("");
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
        const p = await api.installAgentPlugin(mode === "install" ? { path: value.trim() } : { name: value.trim(), description: desc.trim() });
        expand(p.name);
        setMode(null);
        change("");
        describe("");
      }
      reload();
      toast.success(t("common.saved"));
    });
  const cancel = () => {
    write(null);
    setMode(null);
    change("");
    describe("");
  };
  if (edit || mode)
    return (
      <div className="space-y-3 text-sm">
        <h3 className="font-medium">
          {edit
            ? edit.id + " / " + (edit.part === "memory" ? t("agentPlugins.memory") : edit.part === "mcp" ? "mcp.json" : edit.skill || t("agentPlugins.method"))
            : t(mode === "new" ? "agentPlugins.new" : "agentPlugins.install")}
        </h3>
        {edit ? (
          <>
            {edit.fresh && <Input value={edit.skill} onChange={(e) => write({ ...edit, skill: e.target.value })} placeholder={t("agentPlugins.skillName")} />}
            {edit.part !== "skill" && (
              <p className="text-xs text-muted-foreground">
                {edit.part === "memory" ? t("agentPlugins.scope", { project: edit.project }) : t("agentPlugins.mcpHint")}
              </p>
            )}
            <textarea
              spellCheck={false}
              value={edit.content}
              onChange={(e) => write({ ...edit, content: e.target.value })}
              className="h-[40dvh] w-full rounded-md border bg-background p-3 font-mono text-[13px]"
            />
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
            {t("common.save")}
          </Button>
        </div>
      </div>
    );
  return (
    <div className="space-y-3 text-sm">
      <h3 className="font-medium">{t("agentPlugins.title")}</h3>
      <p className="text-[12px] text-muted-foreground">{t("agentPlugins.intro")}</p>
      {error ? (
        <p className="text-muted-foreground">{error}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setMode("new")}>
              <Plus />
              {t("agentPlugins.new")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setMode("install")}>
              <FolderInput />
              {t("agentPlugins.install")}
            </Button>
          </div>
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
                    <Button variant="outline" size="sm" onClick={() => file(p.name, "memory")}>
                      {t("agentPlugins.memory")}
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
