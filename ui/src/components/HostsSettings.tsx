import { Check, Loader2, Monitor, Radar, Server, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { NearbyHost, PeerRelayStatus } from "@/lib/types";
import { useCopied } from "@/lib/useCopied";

/**
 * Settings → Remote access, "Computers this one controls" (docs/dev/MULTIHOST.md): paste the invite another
 * computer's Gerdr gave and its sessions show up here next to this one's. The list comes from the store ("hosts" frames).
 */
/** canInvite: also offer the other direction here (the page is open on this computer itself: invites are local only). */
export function HostsSettings({ canInvite }: { canInvite?: boolean }) {
  const hosts = useStore((s) => s.hosts);
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");

  const add = async () => {
    if (!invite.trim() || busy) return;
    setBusy(true);
    try {
      const h = await api.addHost(invite.trim());
      setInvite("");
      toast.success(t("hostsSettings.added", { name: h.name }));
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="text-[13px] font-medium">{t("hostsSettings.title")}</div>
      <div className="text-[12px] text-muted-foreground">{t("hostsSettings.desc")}</div>
      {hosts.map((h) => (
        <div key={h.id} className="flex items-center gap-2 rounded-md border px-3 py-2">
          <Server className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[13px]">
              {h.name}
              <span className={cn("size-1.5 rounded-full", h.online ? "bg-ok" : "bg-muted-foreground/40")} />
            </div>
            <div className="truncate font-mono text-[11px] text-muted-foreground">
              {h.direct && <span className="mr-1.5 font-sans">{t("hostsSettings.direct")}</span>}
              {h.relay && <span className="mr-1.5 font-sans">{t("hostsSettings.viaRelay")}</span>}
              {h.url}
            </div>
            {h.error && <div className="truncate text-[11px] text-bad">{h.error}</div>}
          </div>
          {/* Its screen, driven from here: needs "Control this computer remotely" on over there */}
          <Button size="sm" variant="ghost" disabled={!h.online} onClick={() => set({ dialog: { kind: "screen", host: h.id } })}>
            <Monitor className="size-3.5" />
            {t("hostsSettings.screen")}
          </Button>
          {/* Two clicks: its tabs stop working until it's paired again */}
          <Button
            size="sm"
            variant={confirm === h.id ? "destructive" : "ghost"}
            onClick={() =>
              confirm === h.id
                ? api.removeHost(h.id).then(
                    () => setConfirm(""),
                    (e) => toast.error(e.message),
                  )
                : setConfirm(h.id)
            }
            onBlur={() => setConfirm("")}
            title={t("hostsSettings.remove")}
          >
            {confirm === h.id ? t("hostsSettings.removeConfirm") : <Trash2 className="size-3.5" />}
          </Button>
        </div>
      ))}
      <NearbyHosts />
      <div className="flex gap-2">
        <Input
          className="font-mono text-[12px]"
          value={invite}
          placeholder={t("hostsSettings.placeholder")}
          onChange={(e) => setInvite(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && add()}
        />
        <Button size="sm" disabled={busy || !invite.trim()} onClick={add}>
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          {t("hostsSettings.add")}
        </Button>
      </div>
      {hosts.length > 0 && <div className="text-[11px] text-warn">{t("hostsSettings.trust")}</div>}
      {canInvite && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="text-[12px] text-muted-foreground">{t("hostsSettings.reverse")}</div>
          <PeerInviteButton />
        </div>
      )}
      {canInvite && <PeerRelaySetting />}
    </div>
  );
}

/**
 * "Nearby computers": the ones on this computer's local networks with a live invite (peer/discover.go), asked every
 * few seconds while Settings shows this. Pairing takes the 8-character code shown over there, typed here.
 */
function NearbyHosts() {
  const [list, setList] = useState<NearbyHost[] | null>(null);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () =>
      api
        .nearbyHosts()
        .then(
          (l) => live && setList(l.filter((n) => !n.paired)),
          () => live && setList([]),
        )
        .finally(() => {
          if (live) timer = setTimeout(ask, 4000);
        });
    ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  const pair = async (n: NearbyHost) => {
    const code = (codes[n.fp] ?? "").trim();
    if (!code || busy) return;
    setBusy(n.fp);
    try {
      const h = await api.addNearbyHost(n, code);
      setList((l) => l?.filter((x) => x.fp !== n.fp) ?? null);
      toast.success(t("hostsSettings.added", { name: h.name }));
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="space-y-1.5 rounded-md border border-dashed px-3 py-2">
      <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
        {list === null ? <Loader2 className="size-3.5 animate-spin" /> : <Radar className="size-3.5" />}
        {list?.length ? t("hostsSettings.nearby") : t("hostsSettings.nearbyNone")}
      </div>
      {list?.map((n) => (
        <div key={n.fp} className="flex items-center gap-2">
          <Server className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px]">{n.name}</div>
            <div className="truncate font-mono text-[11px] text-muted-foreground">{n.addr}</div>
          </div>
          <Input
            className="w-32 font-mono text-[12px] uppercase"
            value={codes[n.fp] ?? ""}
            placeholder={t("hostsSettings.codePlaceholder")}
            onChange={(e) => setCodes((c) => ({ ...c, [n.fp]: e.target.value }))}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && pair(n)}
          />
          <Button size="sm" disabled={!!busy || !(codes[n.fp] ?? "").trim()} onClick={() => pair(n)}>
            {busy === n.fp && <Loader2 className="size-3.5 animate-spin" />}
            {t("hostsSettings.add")}
          </Button>
        </div>
      ))}
    </div>
  );
}

/**
 * On the computer to be controlled: reachable by consoles on no shared network, through a dialhome relay, with no
 * domain (remote/peerrelay.go): the relay routes by a name nothing has to resolve.
 */
function PeerRelaySetting() {
  const [st, setSt] = useState<PeerRelayStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ relayURL: "", host: "", invite: "" });
  const [busy, setBusy] = useState(false);
  const load = () =>
    api.remoteStatus().then(
      (r) => {
        setSt(r.peerRelay ?? {});
        setForm((f) => (f.relayURL ? f : { ...f, relayURL: r.peerRelay?.url || r.status.relayURL || "" }));
      },
      () => setSt({}),
    );
  useEffect(() => {
    load();
  }, []);
  // The tunnel's state changes on its own (connecting → connected): look again while it isn't settled
  useEffect(() => {
    if (!st?.url) return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [st?.url]);
  const connect = async () => {
    setBusy(true);
    try {
      setSt(await api.peerRelayConnect(form.relayURL.trim(), form.host.trim(), form.invite.trim()));
      setOpen(false);
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  if (!st) return null;
  if (st.url)
    return (
      <div className="flex items-center gap-2 rounded-md border px-3 py-2 text-[12px]">
        <div className="min-w-0 flex-1">
          <div className="text-[13px]">{t("hostsSettings.relayOn")}</div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">
            {st.host} · {st.url.replace(/^https:\/\//, "")} · {st.state || "—"}
          </div>
          {st.err && <div className="truncate text-[11px] text-bad">{st.err}</div>}
        </div>
        <Button size="sm" variant="ghost" onClick={() => api.peerRelayDisconnect().then(load, (e) => toast.error(e.message))}>
          {t("hostsSettings.relayOff")}
        </Button>
      </div>
    );
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <div className="text-[12px] text-muted-foreground">{t("hostsSettings.relayWhy")}</div>
        {!open && (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            {t("hostsSettings.relayAdd")}
          </Button>
        )}
      </div>
      {open && (
        <div className="space-y-2 rounded-md border p-3">
          <Input value={form.relayURL} placeholder={t("hostsSettings.relayURL")} onChange={(e) => setForm({ ...form, relayURL: e.target.value })} />
          <Input value={form.host} placeholder={t("hostsSettings.relayHost")} onChange={(e) => setForm({ ...form, host: e.target.value })} />
          <Input value={form.invite} placeholder={t("hostsSettings.relayInvite")} onChange={(e) => setForm({ ...form, invite: e.target.value })} />
          <div className="text-[11px] text-muted-foreground">{t("hostsSettings.relayHint")}</div>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !form.relayURL.trim() || !form.host.trim() || !form.invite.trim()} onClick={connect}>
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {t("hostsSettings.add")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              {t("hostsSettings.relayCancel")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * On the computer to be controlled: a one-off invite (address + peer code) to paste into the other Gerdr. Local only,
 * like pairing codes (server/remoteapi.go): whoever holds a peer device can run anything here.
 */
export function PeerInviteButton() {
  const [copied, copy] = useCopied();
  const [inv, setInv] = useState<{ url: string; code: string; expires: string; addrs?: string[]; remote?: string } | null>(null);
  return (
    <Popover
      open={!!inv}
      onOpenChange={(o) =>
        o
          ? api.peerInvite().then(
              (r) => setInv(r),
              (e) => toast.error(e.message),
            )
          : setInv(null)
      }
    >
      <PopoverTrigger asChild>
        <span className="inline-flex">
          <Button size="sm" variant="outline">
            {t("hostsSettings.invite")}
          </Button>
        </span>
      </PopoverTrigger>
      {inv && (
        <PopoverContent align="end" className="w-96 space-y-2 text-[13px]">
          <div>{t("hostsSettings.inviteCodeHow")}</div>
          <div className="text-center font-mono text-2xl tracking-widest select-all">{inv.code.slice(0, 4) + "-" + inv.code.slice(4)}</div>
          <div className="text-[12px] text-muted-foreground">{t("hostsSettings.inviteHow")}</div>
          <div className="max-h-24 overflow-hidden rounded-md border bg-muted/40 p-2 font-mono text-[12px] break-all select-all">{inv.url}</div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => copy(inv.url)}>
              {copied && <Check className="size-3.5" />}
              {copied ? t("hostsSettings.copied") : t("hostsSettings.copy")}
            </Button>
            <span className="text-[12px] text-muted-foreground">{t("hostsSettings.inviteValid", { time: new Date(inv.expires).toLocaleTimeString() })}</span>
          </div>
          {!!inv.addrs?.length && <div className="text-[12px] text-muted-foreground">{t("hostsSettings.inviteAddrs", { addrs: inv.addrs.join(" · ") })}</div>}
          {inv.remote && (
            <div className="text-[12px] text-muted-foreground">{t("hostsSettings.inviteRemote", { remote: inv.remote.replace(/^https:\/\//, "") })}</div>
          )}
          <div className="text-[12px] text-warn">{t("hostsSettings.inviteWarn")}</div>
        </PopoverContent>
      )}
    </Popover>
  );
}
