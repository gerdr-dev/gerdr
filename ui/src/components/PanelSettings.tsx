import { useEffect, useState } from "react";
import { Blocks, Bot, Download, Ellipsis, Loader2, Palette, Pause, Pencil, Play, Plus, RefreshCw, RotateCcw, SquarePlus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { currentSpace, spaceList } from "@/lib/layout";
import { panelsChanged, panelTitle, usePanels, type Panel } from "@/lib/panels";
import { renameSpace } from "@/lib/actions/spaces";
import { usePhone } from "@/lib/phone";
import { codeLayout, set, useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import { askAgentToEditPanel, removePanel, updatePanel } from "@/lib/panelActions";
import { PluginDefaults } from "./AgentPlugins";
import { InstallingPanelRow } from "./InstallingPanel";
import { PanelIcon, ProjectIcon } from "./PanelIcon";
import { newSpaceDialog, projectExtDialog, projectIconDialog, toggleSpacePaused } from "./SpaceSwitcher";
import { spaceInitials, type Space } from "@/lib/layout";

/**
 * Settings → Projects & panels: the project itself (its icon on the rail, its name, its skills) and its panels in one
 * place. Add one (install from a repository, a blank one), and for each:
 * its icon, update it from where it came from, remove it (to the trash). The project's own Work can be removed too,
 * and restored (blank) here.
 */
/** The project this page showed when it opened an icon dialog, which reopens the page when it closes: shown again then. */
let returnTo = "";

export function PanelSettings() {
  const layout = useStore((s) => codeLayout(s));
  const spaces = spaceList(layout);
  const [project, setProject] = useState(() => {
    const back = returnTo;
    returnTo = "";
    return back && spaces.some((s) => s.id === back) ? back : currentSpace(layout);
  });
  const { panels, ownRemoved, installing, loaded } = usePanels(project);
  // Opening the page (or another project's tab) checks its panels' repositories now: the periodic check is hours apart
  useEffect(() => {
    let live = true;
    api.checkPanels(project).then(
      () => live && panelsChanged(),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [project]);
  const sp = spaces.find((s) => s.id === project);
  const name = sp?.name ?? project;
  return (
    <div className="space-y-4">
      <p className="text-[12px] text-muted-foreground">{t("panelSettings.intro")}</p>
      {/* The projects as a row of tabs, not a dropdown (asked for): which one is shown, and the others, at a glance. It
          scrolls sideways when they don't fit */}
      <div className="flex items-center gap-2">
        <Tabs value={project} onValueChange={setProject} className="min-w-0">
          <TabsList className="max-w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {spaces.map((s) => (
              <TabsTrigger key={s.id} value={s.id} className="flex-none">
                {s.name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {/* With one project the rail shows none, so a new one, and pausing it (ProjectRow), are here */}
        <Button size="sm" variant="ghost" className="shrink-0" title={t("spaceSwitcher.newProjectHint")} onClick={newSpaceDialog}>
          <Plus /> {t("nav.newProject")}
        </Button>
      </div>
      {sp && <ProjectRow sp={sp} />}
      <div className="pt-2 text-[12px] font-medium text-muted-foreground">{t("panelSettings.panels")}</div>
      {/* Under the panels heading, by the panel list it acts on (asked for; it was over the project tabs) */}
      <UpdateAllBar />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => set({ dialog: { kind: "workSource", project, action: "new" } })}>
          <SquarePlus /> {t("workSource.newTitle")}
        </Button>
        <Button size="sm" onClick={() => set({ dialog: { kind: "workSource", project, action: "install" } })}>
          <Download /> {t("workSource.installShort")}
        </Button>
      </div>
      <div className="divide-y rounded-lg border">
        {installing?.map((p) => (
          <InstallingPanelRow key={p.key} p={p} className="px-3 py-2.5" />
        ))}
        {panels.map((p) => (
          <PanelRow key={p.key} p={p} project={project} />
        ))}
        {ownRemoved && (
          // The button goes under the text on a phone (it left the text a column four characters wide)
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <div className="flex size-8 items-center justify-center rounded-md border border-dashed text-muted-foreground">
              <PanelIcon title={name} />
            </div>
            <div className="min-w-0 flex-1 basis-40">
              <div className="text-[13px] text-muted-foreground">{t("panelSettings.ownName")}</div>
              <div className="text-[12px] text-muted-foreground">{t("panelSettings.ownRemoved")}</div>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="max-md:ml-11"
              onClick={() =>
                api.restoreWork(project).then(
                  () => panelsChanged(),
                  (e) => toast.error(e.message),
                )
              }
            >
              <RotateCcw /> {t("panelSettings.restore")}
            </Button>
          </div>
        )}
        {loaded && !panels.length && !ownRemoved && !installing?.length && (
          <div className="px-3 py-6 text-center text-[12px] text-muted-foreground">{t("panelSettings.none", { name })}</div>
        )}
      </div>
    </div>
  );
}

/** The project picked above: its face on the rail (click to change: an icon, text, a picture, a colour), name, skills. */
function ProjectRow({ sp }: { sp: Space }) {
  const phone = usePhone();
  return (
    <div className="flex items-center gap-3 rounded-lg border px-3 py-2.5">
      <button
        title={t("projectIcon.menu")}
        className="flex size-9 shrink-0 items-center justify-center rounded-lg border text-[12px] font-semibold hover:bg-accent"
        onClick={() => {
          returnTo = sp.id;
          projectIconDialog(sp, "settings");
        }}
      >
        {sp.icon || sp.color ? <ProjectIcon name={sp.name} icon={sp.icon} color={sp.color} className="size-7" /> : spaceInitials(sp.name)}
      </button>
      <div className="min-w-0 flex-1">
        <InlineName value={sp.name} save={(v) => renameSpace(sp.id, v)} />
        <div className="truncate text-[12px] text-muted-foreground">
          {t("panelSettings.project")}
          {sp.id !== sp.name && ` · ${sp.id}`}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          size={phone ? "icon-sm" : "sm"}
          variant="ghost"
          title={t("projectIcon.menu")}
          onClick={() => {
            returnTo = sp.id;
            projectIconDialog(sp, "settings");
          }}
        >
          <Palette /> {!phone && t("projectIcon.menu")}
        </Button>
        <Button size="icon-sm" variant="ghost" title={t("spaceSwitcher.extEllipsis")} onClick={() => projectExtDialog(sp)}>
          <Blocks />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title={sp.paused ? t("spaceSwitcher.resume") : t("spaceSwitcher.pause")}
          aria-label={sp.paused ? t("spaceSwitcher.resume") : t("spaceSwitcher.pause")}
          onClick={() => toggleSpacePaused(sp)}
        >
          {sp.paused ? <Play /> : <Pause />}
        </Button>
      </div>
    </div>
  );
}

function PanelRow({ p, project }: { p: Panel; project: string }) {
  const phone = usePhone();
  const [busy, setBusy] = useState("");
  const [plugins, showPlugins] = useState(false);
  // A clone of a repository on this computer (file://…, a panel being made here and installed from it) read as a file,
  // and its 更新 as nonsense: it says 本机仓库 and the folder, from home
  const home = useStore((s) => s.home);
  const localRepo = p.source.remote?.startsWith("file://") ? decodeURI(p.source.remote.slice(7)) : undefined;
  const remote = localRepo
    ? t("panelSettings.localRepo", { path: home && localRepo.startsWith(home + "/") ? "~" + localRepo.slice(home.length) : localRepo })
    : p.source.remote?.replace(/^https?:\/\/(github\.com\/)?/, "");
  const update = async () => {
    setBusy("update");
    await updatePanel(p.key);
    setBusy("");
  };
  const remove = () => removePanel({ key: p.key, title: p.title });
  const askAgent = () => askAgentToEditPanel(p);
  return (
    <div>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <button
          title={t("panelIcon.menu")}
          className="flex size-8 shrink-0 items-center justify-center rounded-md border hover:bg-accent"
          onClick={() => {
            returnTo = project;
            set({ dialog: { kind: "panelIcon", key: p.key, title: p.title, icon: p.icon, color: p.color, back: "settings" } });
          }}
        >
          <PanelIcon icon={p.icon} color={p.color} title={p.title} />
        </button>
        <div className="min-w-0 flex-1">
          <InlineName value={p.title} save={(v) => api.renamePanel(p.key, v).then(() => panelsChanged())} />
          <div className="truncate text-[12px] text-muted-foreground">
            {remote && p.source.web ? (
              // A repository on the web opens in the browser (asked for); a local one (file://) has nothing to open
              <a href={p.source.web} target="_blank" rel="noreferrer" title={p.source.web} className="hover:text-foreground hover:underline">
                {t("panelSettings.from", { remote })}
              </a>
            ) : remote ? (
              t("panelSettings.from", { remote })
            ) : p.source.git ? (
              t("panelSettings.localGit")
            ) : (
              t("panelSettings.local")
            )}
            {p.source.dirty && ` · ${t("panelSettings.dirty")}`}
          </div>
        </div>
        {!!p.source.behind && (
          // Only told: updating stays this row's button (an update can change how the panel works)
          <span className="shrink-0 rounded-full bg-brand/15 px-2 py-0.5 text-[11px] text-brand" title={t("panelSettings.behindHint", { n: p.source.behind })}>
            {t("panelSettings.behind")}
          </span>
        )}
        {phone ? (
          // A phone's row is too narrow for three buttons: they left the name and source a few characters (reported)
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" className="shrink-0" aria-label={t("common.more")}>
                {busy ? <RefreshCw className="animate-spin" /> : <Ellipsis />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => showPlugins(!plugins)}>
                <Blocks />
                {t("agentPlugins.title")}
              </DropdownMenuItem>
              {p.dir && (
                <>
                  <DropdownMenuItem onClick={askAgent}>
                    <Bot /> {t("panelSettings.askAgent")}
                  </DropdownMenuItem>
                </>
              )}
              {remote && (
                <DropdownMenuItem disabled={!!busy} onClick={() => void update()}>
                  <RefreshCw /> {t("panelSettings.update")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" onClick={() => void remove()}>
                <Trash2 /> {t("workSource.remove")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          // One group, tight: as three items of the row they were spaced like the row's parts (gap-3) on top of their own padding
          <div className="flex shrink-0 items-center gap-0.5">
            <Button size="icon-sm" variant="ghost" title={t("agentPlugins.title")} aria-expanded={plugins} onClick={() => showPlugins(!plugins)}>
              <Blocks />
            </Button>
            {p.dir && (
              <>
                <Button size="sm" variant="ghost" title={t("panelSettings.askAgentHint", { dir: p.dir })} onClick={askAgent}>
                  <Bot /> {t("panelSettings.askAgentShort")}
                </Button>
              </>
            )}
            {remote && (
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void update()}>
                <RefreshCw className={busy === "update" ? "animate-spin" : undefined} /> {t("panelSettings.update")}
              </Button>
            )}
            <Button size="sm" variant="ghost" className="text-bad hover:text-bad" onClick={() => void remove()}>
              <Trash2 /> {t("workSource.remove")}
            </Button>
          </div>
        )}
      </div>
      {plugins && (
        <div className="px-3 pb-3">
          <PluginDefaults project={project} panel={p.key} />
        </div>
      )}
    </div>
  );
}

/**
 * A name renamed in place (a panel's, the project's): a small pencil beside it turns it into an input (Enter / leaving
 * it saves, Esc cancels). A rename dialog was too heavy for a one-word change (asked for). `save` returns an error to
 * show, and the input stays open then.
 */
function InlineName({ value, save }: { value: string; save: (v: string) => Promise<string | void> | string | void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const commit = async () => {
    const v = draft?.trim() ?? "";
    if (!v || v === value) return setDraft(null);
    setSaving(true);
    try {
      const err = await save(v);
      if (err) toast.error(err);
      else setDraft(null);
    } catch (e: any) {
      toast.error(e?.message ?? String(e));
    } finally {
      setSaving(false);
    }
  };
  if (draft !== null)
    return (
      <div className="flex items-center gap-1">
        <input
          autoFocus
          value={draft}
          disabled={saving}
          aria-label={t("panelSettings.rename")}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void commit();
            else if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(null);
            }
          }}
          className="h-6 w-full max-w-60 min-w-0 rounded-sm border bg-background px-1.5 text-[13px] outline-none focus:border-brand"
        />
        {saving && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
      </div>
    );
  return (
    <div className="group/title flex min-w-0 items-center gap-1">
      <span className="truncate text-[13px]">{value}</span>
      <button
        title={t("panelSettings.rename")}
        aria-label={t("panelSettings.rename")}
        onClick={() => setDraft(value)}
        className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 group-hover/title:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
      >
        <Pencil className="size-3" />
      </button>
    </div>
  );
}

/**
 * Every project's panels with updates, in one bar over the panel list: the same repository installed in several projects is a
 * clone in each, and updating them one project tab at a time was a chore (reported). Updates them one after another
 * (a pull each; one that fails, e.g. edited locally, is named and the rest go on).
 */
function UpdateAllBar() {
  const [keys, setKeys] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.panelUpdates().then(
        (r) => live && setKeys(r.panels.filter((p) => p.behind > 0).map((p) => p.key)),
        () => {},
      );
    void load();
    window.addEventListener("gerdr:panels", load);
    return () => {
      live = false;
      window.removeEventListener("gerdr:panels", load);
    };
  }, []);
  if (!keys.length) return null;
  const name = (k: string) => panelTitle(k) ?? k.slice(k.indexOf("/") + 1);
  const names = [...new Set(keys.map(name))];
  const run = async () => {
    setBusy(true);
    const failed: string[] = [];
    for (const k of keys) {
      try {
        await api.updateWork(k);
      } catch {
        failed.push(`${name(k)} (${k.slice(0, k.indexOf("/"))})`);
      }
    }
    setBusy(false);
    panelsChanged();
    if (failed.length) toast.error(t("panelSettings.updateAllFailed", { n: failed.length }), { description: failed.join("\n") });
    else toast.success(t("panelSettings.updateAllDone", { n: keys.length }));
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-brand/30 bg-brand/10 px-3 py-2">
      <div className="min-w-0 flex-1 basis-48 text-[12px]">
        {t("panelSettings.updateAllText", { n: keys.length })}
        <span className="text-muted-foreground"> · {names.join(", ")}</span>
      </div>
      <Button size="sm" disabled={busy} onClick={() => void run()}>
        <RefreshCw className={busy ? "animate-spin" : undefined} /> {busy ? t("panelSettings.updatingAll") : t("panelSettings.updateAll")}
      </Button>
    </div>
  );
}
