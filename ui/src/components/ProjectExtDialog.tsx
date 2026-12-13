import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { candidates, type Cand } from "./AgentSettings";
import { MemorySettings } from "./MemorySettings";
import { PluginDefaults } from "./AgentPlugins";
import { ProjectSkills } from "./ProjectSkills";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { get, set, setConfig, useStore, type ProjectConf } from "@/lib/store";
import type { ExtView, MCPServer } from "@/lib/types";
import { LayerMCP } from "./LayerMCP";

/**
 * One layer's skills and MCP: a project's or a bot's, the same dialog (the person, 2026-12-11: global → project → bot,
 * each the same two things). Its own skills and MCP servers, given only to its sessions whatever agent runs them, and
 * what it switches off of the layers above. Its memory too (a bot's unless its panel keeps it: BotIntake.ownMemory). Skills save on their own, like
 * Settings → Skills; the own MCP list saves on each change; the switched-off lists with the footer's button.
 *
 * Where it is kept: a project's in config.json projects.<id> (disabledSkills / disabledMcp / mcp) and
 * <GERDR_DIR>/projects/<id>/skills; a bot's in its panel's user/bots/<id>/ (layer.json, skills/). Applied by the
 * backend before each session's next turn (ext.Manager.ForSession).
 */
export function ProjectExtDialog() {
  const d = useStore((s) => s.dialog);
  const ask = d?.kind === "projectExt" || d?.kind === "botExt" ? d : undefined;
  const bot = ask?.kind === "botExt" ? ask.bot : undefined;
  const [skillsOff, setSkillsOff] = useState<string[]>([]);
  const [mcpOff, setMcpOff] = useState<string[]>([]);
  const [ownMcp, setOwnMcp] = useState<MCPServer[]>([]);
  const [shippedMcp, setShippedMcp] = useState<MCPServer[]>([]);
  const [view, setView] = useState<ExtView | null>(null);
  const [tab, setTab] = useState("skills");
  const version = useStore((s) => s.extVersion);
  const projectMcp = useStore((s) => (ask && !bot ? s.config.projects?.[ask.project]?.mcp : undefined));
  useEffect(() => {
    if (!ask) return;
    setTab(ask.tab ?? "skills");
    if (bot) {
      api
        .botLayer(bot)
        .then(({ layer, shipped }) => {
          setShippedMcp(shipped ?? []);
          setSkillsOff(layer.disabledSkills ?? []);
          setMcpOff(layer.disabledMcp ?? []);
          setOwnMcp(layer.mcp ?? []);
        })
        .catch((e) => toast.error(e.message));
      return;
    }
    const cur = get().config.projects?.[ask.project];
    setSkillsOff(cur?.disabledSkills ?? []);
    setMcpOff(cur?.disabledMcp ?? []);
    setShippedMcp([]);
  }, [ask?.kind, ask?.project, bot, ask?.tab]);
  useEffect(() => {
    if (!bot) setOwnMcp(projectMcp ?? []);
  }, [projectMcp, bot]);
  useEffect(() => {
    if (!ask) return;
    api
      .ext()
      .then(setView)
      .catch((e) => toast.error(t("agentSettings.extLoadFailed", { error: e.message })));
  }, [!!ask, version]);
  // Writes the layer: a bot's layer.json whole, a project's entry in config.json
  const write = async (c: { off?: [string[], string[]]; mcp?: MCPServer[] }) => {
    if (!ask) return;
    const [sOff, mOff] = c.off ?? [skillsOff, mcpOff];
    const mcp = c.mcp ?? ownMcp;
    if (bot) {
      try {
        await api.saveBotLayer(bot, { mcp, disabledSkills: sOff, disabledMcp: mOff });
      } catch (e: any) {
        toast.error(e.message);
        throw e;
      }
      return;
    }
    const { [ask.project]: _, ...rest } = get().config.projects ?? {};
    const conf: ProjectConf = {};
    if (sOff.length) conf.disabledSkills = sOff;
    if (mOff.length) conf.disabledMcp = mOff;
    if (mcp.length) conf.mcp = mcp;
    setConfig({ projects: Object.keys(conf).length ? { ...rest, [ask.project]: conf } : rest });
  };
  const save = async () => {
    await write({ off: [skillsOff, mcpOff] });
    close();
  };
  const c = view ? candidates(view, "project") : null;
  const close = () => set({ dialog: null });
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && close()}>
      {/* Taller than a phone's screen with both lists: scroll inside instead of losing the title and buttons */}
      <DialogContent data-settings-form className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t(bot ? "botExt.title" : "projectExt.title", { name: ask?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t(bot ? "botExt.intro" : "projectExt.intro")}</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={setTab} className="min-w-0">
          <TabsList className="max-w-full justify-start overflow-x-auto [scrollbar-width:none] [&>button]:flex-none max-md:[&>button]:px-2 max-md:[&>button]:text-xs">
            <TabsTrigger value="skills">{t("projectExt.tabSkills")}</TabsTrigger>
            <TabsTrigger value="mcp">MCP</TabsTrigger>
            {!bot && <TabsTrigger value="plugins">{t("agentPlugins.tab")}</TabsTrigger>}
            {!(ask?.kind === "botExt" && ask.ownMemory) && <TabsTrigger value="memory">{t("projectExt.tabMemory")}</TabsTrigger>}
            <TabsTrigger value="off">{t("projectExt.tabOff")}</TabsTrigger>
          </TabsList>
          {ask && !bot && (
            <TabsContent value="plugins" className="pt-2">
              <PluginDefaults project={ask.project} />
            </TabsContent>
          )}
          <TabsContent value="skills" className="pt-2">
            {ask && <ProjectSkills project={ask.project} bot={bot} open={tab === "skills"} />}
          </TabsContent>
          <TabsContent value="mcp" className="pt-2">
            {ask && (
              <LayerMCP
                list={ownMcp}
                intro={t(bot ? "botExt.mcpIntro" : "projectExt.mcpIntro")}
                shipped={shippedMcp}
                shippedOff={mcpOff}
                onShipped={async (name, on) => {
                  const next = on ? mcpOff.filter((n) => n !== name) : [...mcpOff, name];
                  await write({ off: [skillsOff, next] });
                  setMcpOff(next);
                }}
                onChange={async (l) => {
                  await write({ mcp: l });
                  setOwnMcp(l);
                }}
              />
            )}
          </TabsContent>
          <TabsContent value="memory" className="pt-2">
            {ask && <MemorySettings project={ask.project} bot={bot} open={tab === "memory"} />}
          </TabsContent>
          <TabsContent value="off" className="space-y-3 pt-2">
            <div className="text-[12px] text-muted-foreground">{t(bot ? "botExt.offDesc" : "projectExt.desc")}</div>
            {!c ? (
              <div className="text-[12px] text-muted-foreground">{t("agentSettings.extLoading")}</div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <OffList label="Skill" items={c.skills} off={skillsOff} onChange={setSkillsOff} note={t("projectExt.noteSkill")} />
                <OffList label="MCP" items={c.mcp} off={mcpOff} onChange={setMcpOff} note={t("projectExt.noteMcp")} />
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button onClick={() => void save()}>{t("common.save")}</Button>
            </DialogFooter>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** Every known one, checked = given; unchecking switches it off. Names typed in (not listed: a claude.ai connector, a
 * repository's skill) are switched off too, shown under the list with a way to take them back. */
function OffList({ label, items, off, onChange, note }: { label: string; items: Cand[]; off: string[]; onChange: (v: string[]) => void; note: string }) {
  const [name, setName] = useState("");
  const extra = off.filter((n) => !items.some((i) => i.name === n));
  const add = () => {
    const n = name.trim();
    if (n && !off.includes(n)) onChange([...off, n]);
    setName("");
  };
  return (
    <div className="space-y-1.5 rounded-md border bg-card p-2.5">
      <div className="flex items-center gap-2">
        <span className="font-medium">{label}</span>
        <span className="flex-1" />
        {off.length > 0 && <span className="text-[11px] text-muted-foreground">{t("projectExt.offCount", { n: off.length })}</span>}
      </div>
      <div className="max-h-52 space-y-0.5 overflow-auto">
        {items.length === 0 && <div className="text-[12px] text-muted-foreground">{t("agentSettings.nothingToPick")}</div>}
        {items.map((i) => (
          <label key={i.name} className="flex cursor-pointer items-start gap-2 rounded-sm px-1 py-0.5 hover:bg-accent" title={i.description}>
            <Checkbox
              className="mt-0.5"
              checked={!off.includes(i.name)}
              onCheckedChange={(on) => onChange(on ? off.filter((n) => n !== i.name) : [...off, i.name])}
            />
            <span className="min-w-0 flex-1 truncate text-[12px]">{i.name}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{i.from}</span>
          </label>
        ))}
      </div>
      {extra.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {extra.map((n) => (
            <span key={n} className="inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[11px] text-muted-foreground line-through">
              {n}
              <button title={t("projectExt.removeName")} className="hover:text-foreground" onClick={() => onChange(off.filter((x) => x !== n))}>
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
        }}
        placeholder={t("projectExt.addPlaceholder")}
        className="h-7 text-[12px]"
      />
      <div className="text-[11px] leading-snug text-muted-foreground">{note}</div>
    </div>
  );
}
