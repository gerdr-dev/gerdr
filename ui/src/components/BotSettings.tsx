import { Bot, Loader2, MessageSquare, Pencil, Plus, Puzzle, Send, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, type BotIntake, type BotSpec } from "@/lib/api";
import { focusSession } from "@/lib/actions/sessions";
import { askConfirm } from "@/lib/confirm";
import { t } from "@/lib/i18n";
import { closeDialog, set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

// Settings → Bots: every panel's intakes (what work each takes from elsewhere, docs/dev/INTAKES.md) grouped by panel,
// and the person's own bots: an intake with a prompt instead of code, made here (or `gerdr bot new`). A bot's tools
// come from the role it runs on, so the page sends the person to Roles for skills / MCP rather than repeating them.

const DEFAULT = "__default";
const stop = (e: React.KeyboardEvent) => e.stopPropagation();

type Panel = { key: string; title: string };

export function BotSettings({ open, onRoles }: { open: boolean; onRoles?: () => void }) {
  const [list, setList] = useState<BotIntake[] | null>(null);
  const [panels, setPanels] = useState<Panel[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The form: a new bot (no id) or one of the person's own
  const [form, setForm] = useState<BotSpec | null>(null);

  const load = () =>
    api
      .bots()
      .then((r) => {
        setList(r.list);
        setPanels(r.panels);
        setErrors(r.errors ?? {});
      })
      .catch((e) => toast.error(t("bots.loadFailed", { error: e.message })));
  useEffect(() => {
    if (open) load();
  }, [open]);

  const groups = useMemo(() => {
    const by = new Map<string, BotIntake[]>();
    for (const b of list ?? []) by.set(b.panel, [...(by.get(b.panel) ?? []), b]);
    for (const k of Object.keys(errors)) if (!by.has(k)) by.set(k, []);
    return [...by.entries()];
  }, [list, errors]);
  const titleOf = (key: string) => panels.find((p) => p.key === key)?.title ?? key;

  // Opened from a bot's group in a panel's list (core BotGroups' 编辑): that bot in front, its form open when it's the
  // person's own (a panel's own intake can only be switched, so its row is brought into view)
  const want = useStore((s) => (s.dialog?.kind === "settings" ? s.dialog.bot : undefined));
  useEffect(() => {
    if (!open || !want || !list) return;
    const b = list.find((x) => x.key === want);
    if (!b) return;
    if (b.own) setForm(specOf(b));
    else requestAnimationFrame(() => document.querySelector(`[data-bot="${CSS.escape(want)}"]`)?.scrollIntoView({ block: "center" }));
  }, [open, want, list]);

  const fresh = (): BotSpec => ({ panel: panels[0]?.key ?? "", name: "", description: "", prompt: "", agent: "", cwd: "" });

  return (
    <div className="space-y-4">
      <p className="text-[12px] text-muted-foreground">
        {t("bots.intro")}{" "}
        {onRoles && (
          <button className="text-brand hover:underline" onClick={onRoles}>
            {t("bots.rolesLink")}
          </button>
        )}
      </p>
      <Button size="sm" onClick={() => setForm(fresh())} disabled={!list}>
        <Plus className="size-4" />
        {t("bots.new")}
      </Button>
      {/* New and edit in a dialog over Settings, like an agent's: open inline above the list, the form pushed the
        bots down and on a phone left the person editing one bot with the others half under it (the person,
        2026-12-12) */}
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 text-[13px]" style={{ maxWidth: "min(36rem, calc(100% - 2rem))" }}>
          <DialogHeader className="min-w-0 shrink-0 border-b px-6 pt-5 pr-12 pb-4 text-left max-md:px-4 max-md:pt-3 max-md:pb-3">
            <DialogTitle className="truncate leading-normal max-md:text-[15px]">
              {form?.id ? t("bots.editTitle", { name: form.name }) : t("bots.new")}
            </DialogTitle>
          </DialogHeader>
          {form && (
            <BotForm
              key={form.id ?? "new"}
              spec={form}
              panels={panels}
              onCancel={() => setForm(null)}
              onSaved={() => {
                setForm(null);
                load();
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      {!list ? (
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      ) : groups.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{t("bots.empty")}</p>
      ) : (
        groups.map(([panel, bots]) => (
          <div key={panel} className="space-y-1.5">
            <div className="text-[12px] font-medium text-muted-foreground">{titleOf(panel)}</div>
            {errors[panel] && <div className="rounded-md border border-bad/40 px-3 py-2 text-[12px] text-bad">{errors[panel]}</div>}
            {bots.map((b) => (
              <div key={b.key} data-bot={b.key} className={cn("rounded-lg", want === b.key && "ring-1 ring-brand")}>
                <BotRow bot={b} onEdit={() => setForm(specOf(b))} onChanged={load} />
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}

const specOf = (b: BotIntake): BotSpec => ({
  panel: b.panel,
  id: b.id,
  name: b.name,
  description: b.description,
  prompt: b.prompt ?? "",
  agent: b.agent ?? "",
  cwd: b.cwd ?? "",
  main: !!b.main,
  settings: b.settings ?? "",
});

function BotRow({ bot, onEdit, onChanged }: { bot: BotIntake; onEdit: () => void; onChanged: () => void }) {
  const [off, setOff] = useState(!!bot.off);
  const [trying, setTrying] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [session, setSession] = useState("");
  useEffect(() => setOff(!!bot.off), [bot.off]);

  const toggle = async (on: boolean) => {
    setOff(!on);
    try {
      await api.setBotOff(bot.key, !on);
      onChanged();
    } catch (e: any) {
      setOff(on);
      toast.error(e.message);
    }
  };
  const remove = async () => {
    const ok = await askConfirm({
      title: t("bots.deleteTitle", { name: bot.name }),
      description: t("bots.deleteDescription"),
      action: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.removeBot(bot.key);
      toast.success(t("bots.deleted"));
      onChanged();
    } catch (e: any) {
      toast.error(e.message);
    }
  };
  const send = async () => {
    if (!text.trim()) return;
    setSending(true);
    setSession("");
    try {
      const r = await api.sendBot(bot.key, text.trim());
      toast.success(r.result?.summary || t("bots.saved"));
      setText("");
      if (r.result?.session) setSession(r.result.session);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-lg border px-3 py-2">
      {/* On a phone the actions take a line of their own under the name: in one line they squeezed the name and
        description to nothing and ran over the "mine" tag (the person's screenshot, 2026-12-12) */}
      <div className="flex items-center gap-2 max-md:flex-wrap">
        <Bot className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[13px] font-medium">{bot.name}</span>
            <span className="shrink-0 rounded-sm bg-muted px-1.5 text-[11px] text-muted-foreground">{bot.own ? t("bots.mine") : t("bots.shipped")}</span>
          </div>
          <div className="truncate text-[12px] text-muted-foreground">{bot.description}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1 max-md:order-last max-md:-ml-2 max-md:min-w-0 max-md:basis-full max-md:flex-wrap">
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              set({
                dialog: {
                  kind: "botExt",
                  bot: bot.key,
                  project: bot.panel.split("/")[0],
                  name: bot.name,
                  ownMemory: bot.ownMemory,
                  back: "settings",
                },
              })
            }
          >
            <Puzzle className="size-3.5" />
            {t("bots.ext")}
          </Button>
          <Button size="sm" variant="ghost" disabled={off} onClick={() => setTrying(!trying)}>
            <Send className="size-3.5" />
            {t("bots.try")}
          </Button>
          {bot.own && (
            <>
              <Button size="icon" variant="ghost" className="size-7" onClick={onEdit} aria-label={t("bots.edit")}>
                <Pencil className="size-3.5" />
              </Button>
              <Button size="icon" variant="ghost" className="size-7" onClick={remove} aria-label={t("common.delete")}>
                <Trash2 className="size-3.5" />
              </Button>
            </>
          )}
        </div>
        <Switch checked={!off} onCheckedChange={toggle} />
      </div>
      {trying && (
        <div className="mt-2 flex items-center gap-2">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              stop(e);
              if (e.key === "Enter" && !e.nativeEvent.isComposing) send();
            }}
            placeholder={t("bots.tryPh")}
            className="h-8 text-[13px]"
          />
          <Button size="sm" onClick={send} disabled={sending || !text.trim()}>
            {sending ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            {t("bots.send")}
          </Button>
          {session && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                closeDialog();
                focusSession(session);
              }}
            >
              <MessageSquare className="size-3.5" />
              {t("bots.openChat")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function BotForm({ spec, panels, onCancel, onSaved }: { spec: BotSpec; panels: Panel[]; onCancel: () => void; onSaved: () => void }) {
  const agents = useStore((s) => s.agents);
  const [f, setF] = useState<BotSpec>(spec);
  const [busy, setBusy] = useState(false);
  const put = (p: Partial<BotSpec>) => setF((x) => ({ ...x, ...p }));
  const save = async () => {
    setBusy(true);
    try {
      await api.saveBot({ ...f, agent: f.agent || undefined, cwd: f.cwd?.trim() || undefined });
      toast.success(t("bots.saved"));
      onSaved();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const field = (label: string, hint: string | null, el: React.ReactNode) => (
    <label className="block space-y-1">
      <div className="text-[13px] font-medium">{label}</div>
      {hint && <div className="text-[12px] text-muted-foreground">{hint}</div>}
      {el}
    </label>
  );
  return (
    <>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-4 max-md:px-4" onKeyDown={stop}>
        {field(
          t("bots.name"),
          null,
          <Input value={f.name} onChange={(e) => put({ name: e.target.value })} placeholder={t("bots.namePh")} className="h-8 text-[13px]" />,
        )}
        {field(
          t("bots.description"),
          t("bots.descriptionHint"),
          <Textarea
            value={f.description}
            onChange={(e) => put({ description: e.target.value })}
            placeholder={t("bots.descriptionPh")}
            rows={2}
            className="text-[13px]"
          />,
        )}
        {field(
          t("bots.prompt"),
          t("bots.promptHint"),
          <Textarea value={f.prompt} onChange={(e) => put({ prompt: e.target.value })} placeholder={t("bots.promptPh")} rows={4} className="text-[13px]" />,
        )}
        <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1">
          {field(
            t("bots.panel"),
            t("bots.panelHint"),
            <Select value={f.panel} onValueChange={(v) => put({ panel: v })} disabled={!!spec.id}>
              <SelectTrigger className="h-8 w-full text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {panels.map((p) => (
                  <SelectItem key={p.key} value={p.key}>
                    {p.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
          )}
          {field(
            t("bots.agent"),
            t("bots.agentHint"),
            <Select value={f.agent || DEFAULT} onValueChange={(v) => put({ agent: v === DEFAULT ? "" : v })}>
              <SelectTrigger className="h-8 w-full text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT}>{t("bots.agentDefault")}</SelectItem>
                {agents.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
          )}
        </div>
        {field(
          t("bots.cwd"),
          null,
          <Input value={f.cwd ?? ""} onChange={(e) => put({ cwd: e.target.value })} placeholder={t("bots.cwdPh")} className="h-8 text-[13px]" />,
        )}
        <label className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block text-[13px] font-medium">{t("bots.main")}</span>
            <span className="block text-[12px] text-muted-foreground">{t("bots.mainHint")}</span>
          </span>
          <Switch checked={!!f.main} onCheckedChange={(v) => put({ main: v })} />
        </label>
        {field(
          t("bots.gear"),
          t("bots.gearHint"),
          <Select value={f.settings || "none"} onValueChange={(v) => put({ settings: v === "none" ? "" : (v as "panel" | "bot") })}>
            <SelectTrigger className="h-8 w-full text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("bots.gearNone")}</SelectItem>
              <SelectItem value="bot">{t("bots.gearBot")}</SelectItem>
              <SelectItem value="panel">{t("bots.gearPanel")}</SelectItem>
            </SelectContent>
          </Select>,
        )}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t px-6 py-3 max-md:px-4">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" onClick={save} disabled={busy || !f.name.trim() || !f.description.trim() || !f.prompt.trim() || !f.panel}>
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          {t("bots.save")}
        </Button>
      </div>
    </>
  );
}
