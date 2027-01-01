import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { switchSpace } from "@/lib/actions";
import { api, type PanelCatalog, type PanelOffer } from "@/lib/api";
import { t } from "@/lib/i18n";
import { loadPanels, usePanels } from "@/lib/panels";
import { set, setWorkPanel, useDialogOf } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * Adding a panel to a project (internal/work/source.go): installing one someone published (a git repository: its
 * pages, local functions, skills, schedules) or a blank one to build. Adding never replaces anything: the panel gets a
 * button of its own on the rail. Installing runs someone else's code on this computer (functions run commands,
 * schedules start by themselves), so the dialog says so before anything happens.
 *
 * A panel on another's screen (ui.json "base") is no longer offered here: every panel's screen now takes the person's
 * additions with ⌥ held (its screen.tsx, docs/dev/COMPOSE.md), so a second panel standing for the same screen was a
 * duplicate way to do it. `gerdr panel new --base` still makes one.
 */
/** Panels published on GitHub carry this topic (README of gerdr-panel-superagent says so too). */
const PANEL_TOPIC = "https://github.com/topics/gerdr-panel";

/**
 * Panels we made and stand behind, offered above the topic link so a first install is one tap, not a search.
 * was: earlier names of the repository, still what older installs were cloned from (as in internal/work/defaults.go).
 */
const RECOMMENDED = [
  {
    name: "workSource.nameSuperagent",
    url: "https://github.com/gerdr-dev/gerdr-panel-superagent",
    was: ["gerdr-panel-taskboard"],
    desc: "workSource.recSuperagent",
  },
  { name: "workSource.nameContent", url: "https://github.com/gerdr-dev/gerdr-panel-content", was: [], desc: "workSource.recContent" },
] as const;

const repoName = (url: string) =>
  url
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .pop()!;

/**
 * The recommended panels this project doesn't have yet; nothing at all once it has them (the person, 2027-01-01:
 * "已经安装了的就不要再推荐了"). Told by the repository's name, not its address: a fork or a local clone is the same
 * panel. One still being installed (Gerdr's default panel on a first start) counts too, or it would be added twice.
 */
function Recommended({ project, url, disabled, onPick }: { project: string; url: string; disabled: boolean; onPick: (url: string) => void }) {
  const { panels, installing, loaded } = usePanels(project);
  if (!loaded) return null;
  const list = RECOMMENDED.filter((r) => {
    const repo = repoName(r.url);
    const names = [repo, ...r.was];
    return (
      !panels.some((p) => p.source.remote && names.includes(repoName(p.source.remote))) &&
      !installing?.some((p) => repo === `gerdr-panel-${p.key.split("/")[1]}`)
    );
  });
  if (!list.length) return null;
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] text-muted-foreground">{t("workSource.recommended")}</div>
      {/* One card, a line between them (the person: not a card each) */}
      <div className="divide-y overflow-hidden rounded-md border">
        {list.map((r) => (
          <button
            key={r.url}
            type="button"
            disabled={disabled}
            onClick={() => onPick(r.url)}
            className={cn("block w-full px-3 py-2 text-left transition-colors", url === r.url ? "bg-brand/10" : "hover:bg-muted/60")}
          >
            <div className="text-[13px] font-medium">{t(r.name)}</div>
            <div className="mt-0.5 text-[12px] text-muted-foreground">{t(r.desc)}</div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/70">{r.url.replace("https://", "")}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

export function WorkSourceDialog() {
  const { open, d: ask } = useDialogOf("workSource");
  // The ways to add one, switchable in the dialog (the rail's + opens it on "install")
  const [action, setAction] = useState<"install" | "new">("install");
  const install = action === "install";
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [catalog, setCatalog] = useState<PanelCatalog>();
  const [choice, setChoice] = useState<{ offer: PanelOffer; ids: string[] }>();
  useEffect(() => {
    setCatalog(undefined);
    setChoice(undefined);
    if (!open || !ask || !install) return;
    let live = true;
    // Older hosts still have the Git form.
    void api.panelCatalog(ask.project).then(
      (c) => {
        if (!live || !c?.offers?.length) return;
        setCatalog(c);
        if (ask.bundle) {
          const available = c.offers.filter((o) => o.addon === ask.bundle?.id && o.source === ask.bundle?.source && !c.active[o.addon + "/" + o.id]);
          const defaults = available.filter((o) => o.default);
          if (available.length) setChoice({ offer: available[0], ids: (defaults.length ? defaults : available.slice(0, 1)).map((o) => o.id) });
        }
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [open, ask?.project, ask?.bundle, install]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    setUrl("");
    setName("");
    setErr("");
    setBusy(false);
    if (open && ask) setAction(ask.action);
  }, [open, ask?.project, ask?.action]);
  const ready = install ? !!choice || !!url.trim() : !!name.trim();
  const close = () => !busy && set({ dialog: null });
  const go = async () => {
    if (!ask || busy || !ready) return;
    setBusy(true);
    setErr("");
    try {
      const r =
        install && choice
          ? await api.installAddonPanels(ask.project, choice.offer, choice.ids)
          : install
            ? await api.installPanel(ask.project, url.trim(), name.trim() || undefined)
            : await api.newPanel(ask.project, name.trim());
      // Refresh before switching: the rail treats a selection missing from its cache as a removed panel.
      await loadPanels(ask.project);
      set({ dialog: null });
      switchSpace(ask.project);
      setWorkPanel(ask.project, r.key.split("/")[1] ?? "");
      toast.success(install ? t("workSource.installed") : t("workSource.created"));
    } catch (e: any) {
      setErr(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent data-settings-form className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("workSource.add")}</DialogTitle>
          <DialogDescription>{install ? t("workSource.installDesc") : t("workSource.newDesc")}</DialogDescription>
        </DialogHeader>
        <div className="flex gap-0.5 self-start rounded-lg bg-muted p-0.5">
          {(["install", "new"] as const).map((a) => (
            <button
              key={a}
              disabled={busy}
              className={cn("h-7 rounded-md px-3 text-[12px]", action === a ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
              onClick={() => (setChoice(undefined), setAction(a), setErr(""))}
            >
              {a === "install" ? t("workSource.installTitle") : t("workSource.newTitle")}
            </button>
          ))}
        </div>
        {install && catalog && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted-foreground">{t("workSource.fromAddons")}</div>
            <div className="max-h-52 space-y-1.5 overflow-y-auto">
              {catalog.offers.map((o) => {
                const key = o.addon + "/" + o.id;
                const active = !!catalog.active[key];
                const ids = choice?.offer.addon === o.addon && choice.offer.source === o.source ? choice.ids : [];
                const picked = ids.includes(o.id);
                return (
                  <label
                    key={JSON.stringify([o.source, key])}
                    className={cn(
                      "flex items-center gap-3 rounded-lg border px-3 py-2",
                      active ? "opacity-60" : "cursor-pointer hover:bg-muted/60",
                      picked && "border-brand bg-brand/5",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-brand"
                      checked={active || picked}
                      disabled={busy || active}
                      onChange={() => {
                        const next = picked ? ids.filter((id) => id !== o.id) : [...ids, o.id];
                        setChoice(next.length ? { offer: o, ids: next } : undefined);
                        setUrl("");
                        setName("");
                        setErr("");
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{o.title}</span>
                      <span className="block truncate text-[11px] text-muted-foreground" title={o.source}>
                        {o.name || o.addon} {o.version} · {o.source || t("workSource.local")}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {active ? t("workSource.inProject") : o.installed ? t("workSource.enablePanel") : t("workSource.withAddon")}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
        {!choice && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void go();
            }}
          >
            {install && (
              <Input
                autoFocus
                className="text-[13px]"
                placeholder="https://github.com/owner/repo"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                disabled={busy}
              />
            )}
            <Input
              autoFocus={!install}
              className="text-[13px]"
              placeholder={install ? t("workSource.nameOptional") : t("workSource.namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
            />
          </form>
        )}
        {/* Picking one only fills the form: installing still goes through the button, under the trust note */}
        {install && !choice && ask && (
          <Recommended project={ask.project} url={url.trim()} disabled={busy} onPick={(u) => (setUrl(u), setName(""), setErr(""))} />
        )}
        {/* Where to find one: published panels carry the GitHub topic gerdr-panel */}
        {install && !choice && (
          <p className="text-[12px] text-muted-foreground">
            {t("workSource.findBefore")}
            <a href={PANEL_TOPIC} target="_blank" rel="noreferrer" className="text-brand underline-offset-2 hover:underline">
              github.com/topics/gerdr-panel
            </a>
            {t("workSource.findAfter")}
          </p>
        )}
        {install && (
          <div className="rounded-md border-l-2 border-l-warn bg-warn/5 px-3 py-2 text-[12px] text-muted-foreground">
            {choice ? t("workSource.addonTrust", { name: choice.offer.name || choice.offer.addon }) : t("workSource.trust")}
          </div>
        )}
        {err && <div className="text-[12px] whitespace-pre-wrap text-bad">{err}</div>}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void go()} disabled={busy || !ready}>
            {busy
              ? t("workSource.working")
              : choice?.offer.installed
                ? t("workSource.enablePanel")
                : install
                  ? t("workSource.install")
                  : t("workSource.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
