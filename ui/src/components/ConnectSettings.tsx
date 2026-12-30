import { Laptop, Loader2, LogOut, Plus, Server, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { connectRelayName } from "@/lib/connectRelay";
import { t } from "@/lib/i18n";
import { RelayRows } from "@/components/ConnectRelay";
import type { ConnectDevice, ConnectStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Settings → Remote access, "Gerdr Connect" (docs/dev/CONNECT.md): sign this computer in with Google, see the
 * account's other computers, pair with one by the code its screen shows (a PAKE: the code never reaches the
 * server), and show a code for another one to pair with this. Local only, like the API behind it.
 */
export function ConnectSettings({ embedded = false }: { embedded?: boolean }) {
  const [st, setSt] = useState<ConnectStatus | null>(null);
  const [paired, setPaired] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [coding, setCoding] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  const load = () =>
    api.connectStatus().then(
      (r) => {
        setSt(r.status);
        setPaired(r.paired ?? {});
      },
      () => setSt(null),
    );
  useEffect(() => {
    load();
    // Devices come and go, a sign-in finishes in the browser: look again every few seconds while the page is open
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, []);
  if (!st) return null;

  const login = async () => {
    setBusy("login");
    try {
      const { url } = await api.connectLogin();
      window.open(url, "_blank");
      await load();
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy("");
    }
  };
  const logout = async () => {
    setBusy("logout");
    try {
      await api.connectLogout();
      setConfirmOut(false);
      await load();
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy("");
    }
  };
  const others = st.devices.filter((d) => !d.self);

  return (
    <div className={cn("space-y-1.5", embedded && "p-3")}>
      <div className="flex items-center justify-between gap-2">
        <div className="text-[13px] font-medium">{t("connectSettings.title")}</div>
        {st.signedIn ? (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setCoding(true)}>
              <Plus className="size-3.5" />
              {t("connectSettings.addDevice")}
            </Button>
            <Button
              size="sm"
              variant={confirmOut ? "destructive" : "ghost"}
              disabled={busy === "logout"}
              onClick={() => (confirmOut ? logout() : setConfirmOut(true))}
              onBlur={() => setConfirmOut(false)}
              title={t("connectSettings.logout")}
            >
              {busy === "logout" ? <Loader2 className="size-3.5 animate-spin" /> : <LogOut className="size-3.5" />}
              {confirmOut && t("connectSettings.logoutConfirm")}
            </Button>
          </div>
        ) : !st.loggingIn ? (
          <Button size="sm" variant="outline" disabled={busy === "login"} onClick={login}>
            {busy === "login" && <Loader2 className="size-3.5 animate-spin" />}
            {t("connectSettings.login")}
          </Button>
        ) : null}
      </div>
      <div className="text-[12px] text-muted-foreground">{t("connectSettings.desc")}</div>

      {!st.signedIn ? (
        (st.loggingIn || st.loginErr) && (
          <div className="flex flex-wrap items-center gap-2">
            {st.loggingIn && (
              <>
                <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  {t("connectSettings.loggingIn")}
                </span>
                {st.loginURL && (
                  <a className="text-[12px] text-brand underline-offset-2 hover:underline" href={st.loginURL} target="_blank" rel="noreferrer">
                    {t("connectSettings.openAgain")}
                  </a>
                )}
                <Button size="sm" variant="ghost" onClick={() => api.connectLogout().then(load)}>
                  {t("connectSettings.cancel")}
                </Button>
              </>
            )}
            {st.loginErr && <div className="w-full text-[12px] text-bad">{st.loginErr}</div>}
          </div>
        )
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-1.5 text-[12px]">
            <span className={cn("size-1.5 shrink-0 rounded-full", st.connected ? "bg-ok" : "bg-warn")} />
            <span className="truncate">{st.email}</span>
            <span className="shrink-0 text-muted-foreground">· {st.connected ? t("connectSettings.online") : t("connectSettings.offline")}</span>
          </div>
          {st.error && !st.connected && <div className="truncate text-[11px] text-bad">{st.error}</div>}
          <div className="pt-1 text-[12px] font-medium text-muted-foreground">{t("connectSettings.devices")}</div>
          {others.length === 0 ? (
            <div className={cn("text-[12px] text-muted-foreground", embedded ? "py-1" : "rounded-md border px-3 py-2")}>{t("connectSettings.noDevices")}</div>
          ) : (
            <div className={cn("divide-y", embedded ? "border-t" : "rounded-md border")}>
              {others.map((d) => (
                <DeviceRow key={d.id} d={d} path={st.paths?.[d.id]} host={paired[d.id]} embedded={embedded} onChange={load} />
              ))}
            </div>
          )}
          <RelayRows relay={st.relay} saved={st.savedRelays} onChange={load} />
          <div className="pt-1 text-[11px] text-muted-foreground">{t("connectSettings.trust")}</div>
        </>
      )}
      {coding && (
        <CodeDialog
          onClose={() => {
            setCoding(false);
            api.connectDropCode().catch(() => {});
          }}
        />
      )}
    </div>
  );
}

/** 8 digits; 6 is what a computer on an older Gerdr shows (internal/connectpair: LegacyCodeLen). */
const codeComplete = (code: string) => [8, 6].includes(code.replace(/\D/g, "").length);

/** One computer of the account: paired already (a host here), or a Connect button that opens the code box. */
function DeviceRow({
  d,
  path,
  host,
  embedded = false,
  onChange,
}: {
  d: ConnectDevice;
  path?: string;
  host?: string;
  embedded?: boolean;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const pair = async () => {
    if (busy || !codeComplete(code)) return;
    setBusy(true);
    try {
      const h = await api.connectPair(d.id, code);
      toast.success(t("connectSettings.added", { name: h.name }));
      setOpen(false);
      setCode("");
      onChange();
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  const Icon = d.kind === "app" ? Smartphone : d.kind === "host" ? Server : Laptop;
  return (
    <div className={embedded ? "py-2" : "px-3 py-2"}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <span className="truncate">{d.name}</span>
          <span className={cn("size-1.5 shrink-0 rounded-full", d.online ? "bg-ok" : "bg-muted-foreground/40")} />
          {path && (
            <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] whitespace-nowrap text-muted-foreground">
              {connectRelayName(path) || (path.startsWith("relay") ? t("connectSettings.relay") : t("connectSettings.direct"))}
            </span>
          )}
        </div>
        {host ? (
          <span className="text-[12px] text-muted-foreground">{t("connectSettings.paired")}</span>
        ) : d.kind === "host" ? (
          <Button size="sm" variant="outline" disabled={!d.online} onClick={() => setOpen(!open)}>
            {d.online ? t("connectSettings.pair") : t("connectSettings.offlineDevice")}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={confirm ? "destructive" : "ghost"}
          onClick={() =>
            confirm
              ? api.connectRemoveDevice(d.id).then(
                  () => {
                    setConfirm(false);
                    onChange();
                  },
                  (e) => toast.error(e.message),
                )
              : setConfirm(true)
          }
          onBlur={() => setConfirm(false)}
          title={t("connectSettings.removeDevice")}
        >
          {confirm ? t("connectSettings.removeDevice") : <Trash2 className="size-3.5" />}
        </Button>
      </div>
      {open && (
        <div className="space-y-1 pt-2">
          <div className="flex gap-2">
            <Input
              autoFocus
              inputMode="numeric"
              className="font-mono text-[13px] tracking-widest"
              value={code}
              placeholder={t("connectSettings.codePlaceholder")}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && pair()}
            />
            <Button size="sm" disabled={busy || !codeComplete(code)} onClick={pair}>
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {t("connectSettings.pair")}
            </Button>
          </div>
          <div className="text-[11px] text-muted-foreground">{t("connectSettings.pairHint")}</div>
        </div>
      )}
    </div>
  );
}

/** The code shown on this computer for another one to type; voided when the dialog closes. */
function CodeDialog({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState<{ code: string; expires: string } | null>(null);
  const [err, setErr] = useState("");
  const [legacy, setLegacy] = useState(false);
  const [round, setRound] = useState(0);
  const [gone, setGone] = useState(false);
  const mintedAt = useRef(Date.now());
  useEffect(() => {
    setCode(null);
    setErr("");
    setGone(false);
    let stale = false;
    api.connectCode(legacy).then(
      (r) => {
        if (stale) return;
        mintedAt.current = Date.now();
        setCode(r);
      },
      (e) => !stale && setErr(e.message ?? String(e)),
    );
    return () => {
      stale = true;
    };
  }, [legacy, round]);
  // A code allows one try, right or wrong: say when it is spent. The next one is the person's click, never automatic
  // (docs/dev/CONNECT.md "Pairing").
  useEffect(() => {
    if (!code || gone) return;
    let stale = false;
    const timer = setInterval(() => {
      api.connectStatus().then(
        (s) => !stale && !s.status.codeExpires && setGone(true),
        () => {},
      );
    }, 1500);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [code, gone]);
  const minutes = code ? Math.max(1, Math.round((new Date(code.expires).getTime() - mintedAt.current) / 60000)) : 5;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("connectSettings.codeTitle")}</DialogTitle>
          <DialogDescription>{t("connectSettings.codeHow")}</DialogDescription>
        </DialogHeader>
        {err ? (
          <div className="text-[12px] text-bad">{err}</div>
        ) : !code ? (
          <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
        ) : (
          <div className={cn("py-2 text-center font-mono text-3xl tracking-[0.3em]", gone ? "text-muted-foreground line-through" : "select-all")}>
            {code.code.slice(0, code.code.length / 2)} {code.code.slice(code.code.length / 2)}
          </div>
        )}
        {gone ? (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1 text-[12px]">{t("connectSettings.codeGone")}</div>
            <Button size="sm" onClick={() => setRound(round + 1)}>
              {t("connectSettings.codeNew")}
            </Button>
          </div>
        ) : (
          <div className="text-[11px] text-muted-foreground">{t("connectSettings.codeValid", { n: minutes })}</div>
        )}
        <button
          type="button"
          className="justify-self-start text-left text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
          onClick={() => setLegacy(!legacy)}
        >
          {legacy ? t("connectSettings.codeUseNew") : t("connectSettings.codeUseLegacy")}
        </button>
      </DialogContent>
    </Dialog>
  );
}
