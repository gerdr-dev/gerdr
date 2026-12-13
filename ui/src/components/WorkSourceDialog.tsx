import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { switchSpace } from "@/lib/actions";
import { api, type PanelCatalog, type PanelOffer } from "@/lib/api";
import { t } from "@/lib/i18n";
import { loadPanels, usePanels } from "@/lib/panels";
import { showComposed } from "@/lib/compose";
import { set, setMode, setWorkPanel, useStore } from "@/lib/store";
import { PanelIcon } from "./PanelIcon";
import { cn } from "@/lib/utils";

/**
 * Adding a panel to a project (internal/work/source.go): installing one someone published (a git repository: its
 * pages, local functions, skills, schedules), a blank one to build, or one on another's screen (lib/compose.ts: that
 * screen, with what its code adds, other panels' pages in the regions; arranged with Alt held, its agent writing it). Adding never replaces anything: the panel gets a button of its own on the rail. Installing runs someone else's code on this computer (functions run commands,
 * schedules start by themselves), so the dialog says so before anything happens.
 */
/** Panels published on GitHub carry this topic (README of gerdr-panel-superagent says so too). */
const PANEL_TOPIC = "https://github.com/topics/gerdr-panel";

/** Panels we made and stand behind, offered above the topic link so a first install is one tap, not a search. */
const RECOMMENDED = [{ name: "Superagent", url: "https://github.com/gerdr-dev/gerdr-panel-superagent", desc: "workSource.recSuperagent" }] as const;

export function WorkSourceDialog() {
  const d = useStore((s) => s.dialog);
  const ask = d?.kind === "workSource" ? d : undefined;
  // The ways to add one, switchable in the dialog (the rail's + opens it on "install")
  const [action, setAction] = useState<"install" | "new" | "compose">("install");
  const install = action === "install";
  const compose = action === "compose";
  // The screen it is on: Code ("") or a panel of the project, the one on screen to start with
  const [base, setBase] = useState("");
  const onScreen = useStore((s) => (ask && s.mode === "work" ? (s.workPanels[ask.project] ?? "") : ""));
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [catalog, setCatalog] = useState<PanelCatalog>();
  const [choice, setChoice] = useState<{ offer: PanelOffer; ids: string[] }>();
  useEffect(() => {
    setCatalog(undefined);
    setChoice(undefined);
    if (!ask || !install) return;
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
  }, [ask?.project, ask?.bundle, install]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    setUrl("");
    setName("");
    setErr("");
    setBusy(false);
    if (ask) setAction(ask.action);
    setBase(onScreen);
  }, [ask?.project, ask?.action]);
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
            : compose
              ? await api.newBasedPanel(ask.project, name.trim(), name.trim(), base || "code")
              : await api.newPanel(ask.project, name.trim());
      // Refresh before switching: the rail treats a selection missing from its cache as a removed panel.
      const { panels } = await loadPanels(ask.project);
      set({ dialog: null });
      switchSpace(ask.project);
      if (compose) {
        // Shown as its base, once the list knows it has one: before that it would be taken for a page of its own
        const made = panels.find((p) => p.key === r.key);
        if (made) showComposed(ask.project, made);
      } else {
        setWorkPanel(ask.project, r.key.split("/")[1] ?? "");
        setMode("work");
      }
      if (!compose) toast.success(install ? t("workSource.installed") : t("workSource.created"));
    } catch (e: any) {
      setErr(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && close()}>
      <DialogContent data-settings-form className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("workSource.add")}</DialogTitle>
          <DialogDescription>{install ? t("workSource.installDesc") : compose ? t("composeBlocks.newHint") : t("workSource.newDesc")}</DialogDescription>
        </DialogHeader>
        <div className="flex gap-0.5 self-start rounded-lg bg-muted p-0.5">
          {(["install", "new", "compose"] as const).map((a) => (
            <button
              key={a}
              disabled={busy}
              className={cn("h-7 rounded-md px-3 text-[12px]", action === a ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
              onClick={() => (setChoice(undefined), setAction(a), setErr(""))}
            >
              {a === "install" ? t("workSource.installTitle") : a === "new" ? t("workSource.newTitle") : t("composeBlocks.newTitle")}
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
        {compose && ask && <BasePicker project={ask.project} base={base} onPick={setBase} disabled={busy} />}
        {/* Picking one only fills the form: installing still goes through the button, under the trust note */}
        {install && !choice && (
          <div className="space-y-1.5">
            <div className="text-[12px] text-muted-foreground">{t("workSource.recommended")}</div>
            {RECOMMENDED.map((r) => (
              <button
                key={r.url}
                type="button"
                disabled={busy}
                onClick={() => (setUrl(r.url), setName(""), setErr(""))}
                className={cn(
                  "w-full rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted/60",
                  url.trim() === r.url ? "border-brand bg-brand/5" : "border-border",
                )}
              >
                <div className="text-[13px] font-medium">{r.name}</div>
                <div className="mt-0.5 text-[12px] text-muted-foreground">{t(r.desc)}</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/70">{r.url.replace("https://", "")}</div>
              </button>
            ))}
          </div>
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

/** The screen a panel is on: Code, or one of the project's panels (its list and its splits). */
function BasePicker({ project, base, onPick, disabled }: { project: string; base: string; onPick: (b: string) => void; disabled: boolean }) {
  const { panels } = usePanels(project);
  const choices = [{ name: "", title: t("composeBlocks.code"), icon: undefined as string | undefined, color: undefined as string | undefined }].concat(
    panels.filter((p) => p.base === undefined && p.name).map((p) => ({ name: p.name, title: p.title, icon: p.icon, color: p.color })),
  );
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] text-muted-foreground">{t("composeBlocks.base")}</div>
      <div className="flex flex-wrap gap-1.5">
        {choices.map((c) => (
          <button
            key={c.name || "."}
            type="button"
            disabled={disabled}
            onClick={() => onPick(c.name)}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12px] transition-colors hover:bg-muted/60",
              base === c.name ? "border-brand bg-brand/5" : "border-border",
            )}
          >
            {c.name && <PanelIcon icon={c.icon} color={c.color} className="size-3.5" />}
            {c.title}
          </button>
        ))}
      </div>
    </div>
  );
}
