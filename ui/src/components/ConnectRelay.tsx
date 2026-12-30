import { Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { ConnectRelay, ConnectRelayTest } from "@/lib/types";

const said = (r: ConnectRelayTest) => (r.receives ? toast.success(t("connectRelay.works", { ms: r.ms })) : toast.warning(t("connectRelay.noData")));

type Saved = Partial<Record<ConnectRelay["kind"], ConnectRelay>>;
const KINDS = ["cloudflare", "turn"] as const;

/**
 * Gerdr Connect's forwarding routes (docs/dev/CONNECT.md "A relay of one's own"): a list, because they are in use
 * together and the phone picks the faster. It was one line with "Change", which read as only that one being used (user
 * report). The public one has no switch: it always stays as the fallback. Of the person's own at most one is on, and
 * switching it off keeps the account.
 */
export function RelayRows({ relay, saved: all, onChange }: { relay?: ConnectRelay; saved?: Saved; onChange: () => Promise<unknown> | void }) {
  const [dialog, setDialog] = useState<ConnectRelay["kind"] | "add" | null>(null);
  const [busy, setBusy] = useState<ConnectRelay["kind"] | null>(null);
  const saved: Saved = all ?? (relay ? { [relay.kind]: relay } : {});
  const own = KINDS.filter((k) => saved[k]);
  const missing = KINDS.filter((k) => !saved[k]);
  const toggle = async (kind: ConnectRelay["kind"], on: boolean) => {
    setBusy(kind);
    try {
      if (on) said((await api.connectSetRelay({ kind })).test);
      else await api.connectDropRelay();
      await onChange();
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="pt-1">
      <div className="text-[12px] font-medium text-muted-foreground">{t("connectRelay.title")}</div>
      <div className="text-[11px] text-muted-foreground">
        {t(relay ? "connectRelay.phonePicks" : "connectRelay.when")}
        {own.length > 1 && ` ${t("connectRelay.oneOwn")}`}
      </div>
      <div className="mt-1 divide-y border-t">
        <div className="flex min-h-9 items-center gap-2 text-[13px]">
          <span className="min-w-0 flex-1 truncate">{t("connectRelay.viaServer")}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{t("connectRelay.publicHow")}</span>
        </div>
        {own.map((k) => (
          <div key={k} className="py-1">
            <div className="flex min-h-7 items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{t(`connectRelay.${k}`)}</span>
              {busy === k && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
              <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px] text-muted-foreground" disabled={!!busy} onClick={() => setDialog(k)}>
                {t("connectRelay.edit")}
              </Button>
              <Switch
                aria-label={t(`connectRelay.${k}`)}
                checked={busy === k ? relay?.kind !== k : relay?.kind === k}
                disabled={!!busy}
                onCheckedChange={(on) => toggle(k, on)}
              />
            </div>
            {relay?.kind === k && relay.error && <div className="text-[11px] break-words text-bad">{relay.error}</div>}
          </div>
        ))}
        {missing.length > 0 && (
          <div className="flex min-h-9 items-center">
            <button
              type="button"
              className="-ml-0.5 flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
              onClick={() => setDialog("add")}
            >
              <Plus className="size-3.5" />
              {t("connectRelay.add")}
            </button>
          </div>
        )}
      </div>
      {dialog && (
        <RelayDialog
          kinds={dialog === "add" ? missing : [dialog]}
          title={dialog === "add" ? t("connectRelay.add") : t(`connectRelay.${dialog}`)}
          saved={saved}
          using={relay?.kind}
          onClose={() => setDialog(null)}
          onSaved={onChange}
        />
      )}
    </div>
  );
}

function Field({ label, ...p }: { label: string } & React.ComponentProps<typeof Input>) {
  return (
    <label className="block space-y-1">
      <span className="text-[12px]">{label}</span>
      <Input className="font-mono text-[13px]" autoComplete="off" spellCheck={false} {...p} />
    </label>
  );
}

type DialogProps = {
  kinds: readonly ConnectRelay["kind"][];
  title: string;
  saved: Saved;
  using?: ConnectRelay["kind"];
  onClose: () => void;
  onSaved: () => void;
};

/** One of the person's own routes: `kinds` is the one being edited, or those that can still be added. */
function RelayDialog({ kinds, title, saved, using, onClose, onSaved }: DialogProps) {
  const [kind, setKind] = useState(kinds[0]);
  const [keyId, setKeyId] = useState(saved.cloudflare?.keyId ?? "");
  const [url, setUrl] = useState(saved.turn?.url ?? "");
  const [username, setUsername] = useState(saved.turn?.username ?? "");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // The stored secret stands in only for the same key / the same server and user, as the server has it
  const old = saved[kind];
  const kept = !!old && (kind === "cloudflare" ? old.keyId === keyId.trim() : old.url === url.trim() && old.username === username.trim());
  const filled = kind === "cloudflare" ? keyId.trim() : url.trim() && username.trim();
  const ready = !!filled && (!!secret || kept);
  const run = async (f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await f();
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    said((await api.connectSetRelay(kind === "cloudflare" ? { kind, keyId, token: secret } : { kind, url, username, password: secret })).test);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("connectRelay.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <form
          className="min-w-0 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) run(save);
          }}
        >
          {kinds.length > 1 && (
            <Tabs
              value={kind}
              onValueChange={(v) => {
                setKind(v as ConnectRelay["kind"]);
                setSecret("");
                setErr("");
              }}
            >
              <TabsList>
                {kinds.map((k) => (
                  <TabsTrigger key={k} value={k}>
                    {t(`connectRelay.${k}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          <div className="text-[12px] text-muted-foreground">
            {t(kind === "cloudflare" ? "connectRelay.cfHow" : "connectRelay.turnHow")}{" "}
            {kind === "cloudflare" && (
              <a
                className="text-brand underline-offset-2 hover:underline"
                href="https://dash.cloudflare.com/?to=/:account/realtime/turn"
                target="_blank"
                rel="noreferrer"
              >
                {t("connectRelay.cfOpen")}
              </a>
            )}
          </div>
          {kind === "cloudflare" ? (
            <Field label={t("connectRelay.keyId")} value={keyId} onChange={(e) => setKeyId(e.target.value)} />
          ) : (
            <>
              <Field label={t("connectRelay.url")} value={url} placeholder="turn.example.com:3478" onChange={(e) => setUrl(e.target.value)} />
              <Field label={t("connectRelay.username")} value={username} onChange={(e) => setUsername(e.target.value)} />
            </>
          )}
          <Field
            label={t(kind === "cloudflare" ? "connectRelay.token" : "connectRelay.password")}
            type="password"
            autoComplete="new-password"
            value={secret}
            placeholder={kept ? t("connectRelay.kept") : ""}
            onChange={(e) => setSecret(e.target.value)}
          />
          {using && using !== kind && (
            <div className="text-[12px] text-muted-foreground">{t("connectRelay.replaces", { name: t(`connectRelay.${using}`) })}</div>
          )}
          {err && <div className="text-[12px] break-words text-bad">{err}</div>}
          <div className="flex items-center justify-between">
            {old ? (
              <Button size="sm" type="button" variant="ghost" className="text-bad" disabled={busy} onClick={() => run(() => api.connectForgetRelay(old.kind))}>
                {t("connectRelay.forget")}
              </Button>
            ) : (
              <span />
            )}
            <Button size="sm" type="submit" disabled={!ready || busy}>
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {busy ? t("connectRelay.saving") : t("connectRelay.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
