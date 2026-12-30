import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { ConnectRelay, ConnectRelayTest } from "@/lib/types";

const said = (r: ConnectRelayTest) => (r.receives ? toast.success(t("connectRelay.works", { ms: r.ms })) : toast.warning(t("connectRelay.noData")));

/**
 * Gerdr Connect's forwarding route (docs/dev/CONNECT.md "A relay of one's own"): one line with a way to change it. Kept
 * small and never called a relay: most people leave it, and next to "Browser access" (which can go by a dialhome relay)
 * two rows about self-hosted relays read as the same thing.
 */
type Saved = Partial<Record<ConnectRelay["kind"], ConnectRelay>>;

export function RelayRow({ relay, saved, onChange }: { relay?: ConnectRelay; saved?: Saved; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1 text-[12px]">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 text-muted-foreground">{t("connectRelay.title")}</span>
        {relay?.error && <span className="size-1.5 shrink-0 rounded-full bg-warn" />}
        <span className="truncate">{t(`connectRelay.${relay?.kind ?? "public"}`)}</span>
        <button type="button" className="shrink-0 text-brand underline-offset-2 hover:underline" onClick={() => setOpen(true)}>
          {t("connectRelay.change")}
        </button>
      </div>
      {relay && <div className="text-[11px] text-muted-foreground">{t("connectRelay.phonePicks")}</div>}
      {relay?.error && <div className="text-[11px] break-words text-bad">{relay.error}</div>}
      {open && <RelayDialog relay={relay} saved={saved ?? (relay ? { [relay.kind]: relay } : {})} onClose={() => setOpen(false)} onSaved={onChange} />}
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

type Kind = ConnectRelay["kind"] | "public";

function RelayDialog({ relay, saved, onClose, onSaved }: { relay?: ConnectRelay; saved: Saved; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<Kind>(relay?.kind ?? "public");
  const [keyId, setKeyId] = useState(saved.cloudflare?.keyId ?? "");
  const [url, setUrl] = useState(saved.turn?.url ?? "");
  const [username, setUsername] = useState(saved.turn?.username ?? "");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // The stored secret stands in only for the same key / the same server and user, as the server has it
  const old = kind === "public" ? undefined : saved[kind];
  const kept = !!old && (kind === "cloudflare" ? old.keyId === keyId.trim() : old.url === url.trim() && old.username === username.trim());
  const filled = kind === "cloudflare" ? keyId.trim() : url.trim() && username.trim();
  const ready = kind === "public" ? !!relay : !!filled && (!!secret || kept);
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
    if (kind === "public") await api.connectDropRelay();
    else said((await api.connectSetRelay(kind === "cloudflare" ? { kind, keyId, token: secret } : { kind, url, username, password: secret })).test);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("connectRelay.title")}</DialogTitle>
          <DialogDescription>{t("connectRelay.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <form
          className="min-w-0 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) run(save);
          }}
        >
          <Tabs
            value={kind}
            onValueChange={(v) => {
              setKind(v as Kind);
              setSecret("");
              setErr("");
            }}
          >
            <TabsList>
              <TabsTrigger value="public">{t("connectRelay.public")}</TabsTrigger>
              <TabsTrigger value="cloudflare">{t("connectRelay.cloudflare")}</TabsTrigger>
              <TabsTrigger value="turn">{t("connectRelay.turn")}</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="text-[12px] text-muted-foreground">
            {t(kind === "public" ? "connectRelay.publicHow" : kind === "cloudflare" ? "connectRelay.cfHow" : "connectRelay.turnHow")}{" "}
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
          {kind === "public" ? null : kind === "cloudflare" ? (
            <Field label={t("connectRelay.keyId")} value={keyId} onChange={(e) => setKeyId(e.target.value)} />
          ) : (
            <>
              <Field label={t("connectRelay.url")} value={url} placeholder="turn.example.com:3478" onChange={(e) => setUrl(e.target.value)} />
              <Field label={t("connectRelay.username")} value={username} onChange={(e) => setUsername(e.target.value)} />
            </>
          )}
          {kind !== "public" && (
            <Field
              label={t(kind === "cloudflare" ? "connectRelay.token" : "connectRelay.password")}
              type="password"
              autoComplete="new-password"
              value={secret}
              placeholder={kept ? t("connectRelay.kept") : ""}
              onChange={(e) => setSecret(e.target.value)}
            />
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
              {kind === "public" ? t("connectRelay.saveOnly") : busy ? t("connectRelay.saving") : t("connectRelay.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
