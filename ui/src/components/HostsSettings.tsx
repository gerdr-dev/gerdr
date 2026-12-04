import { Check, ChevronRight, Copy, Loader2, Monitor, Plus, Radar, Server, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { set, useStore } from "@/lib/store";
import type { NearbyHost, PeerRelayStatus } from "@/lib/types";
import { useCopied } from "@/lib/useCopied";
import { cn } from "@/lib/utils";

/**
 * Settings → Remote access, "Other computers" (docs/dev/MULTIHOST.md): the computers this one drives, as a list with
 * two buttons. Adding one and letting another computer control this one each happen in a dialog, so the page itself
 * stays a short list under the remote access settings (which most people come here for). The list comes from the
 * store ("hosts" frames).
 */
/** canInvite: also offer the other direction (the page is open on this computer itself: invites are local only). */
export function HostsSettings({ canInvite }: { canInvite?: boolean }) {
  const hosts = useStore((s) => s.hosts);
  const [adding, setAdding] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [confirm, setConfirm] = useState("");

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[13px] font-medium">{t("hostsSettings.title")}</div>
        <div className="flex items-center gap-2">
          {canInvite && (
            <Button size="sm" variant="outline" onClick={() => setInviting(true)}>
              {t("hostsSettings.invite")}
            </Button>
          )}
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" />
            {t("hostsSettings.addHost")}
          </Button>
        </div>
      </div>
      <div className="text-[12px] text-muted-foreground">{t("hostsSettings.desc")}</div>
      {hosts.length === 0 ? (
        <div className="rounded-md border px-3 py-2 text-[12px] text-muted-foreground">{t("hostsSettings.none")}</div>
      ) : (
        <div className="divide-y rounded-md border">
          {hosts.map((h) => (
            // On a phone the name and address take the whole line and the buttons go under them (beside them they
            // squeezed the route label into a vertical column and cut the address off; user report)
            <div key={h.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
              <Server className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 max-md:basis-[calc(100%-1.5rem)]">
                <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
                  <span className="truncate">{h.name}</span>
                  <span className={cn("size-1.5 shrink-0 rounded-full", h.online ? "bg-ok" : "bg-muted-foreground/40")} />
                  {h.online && (h.direct || h.relay) && (
                    <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] whitespace-nowrap text-muted-foreground">
                      {h.direct ? t("hostsSettings.direct") : t("hostsSettings.viaRelay")}
                    </span>
                  )}
                </div>
                <div className="truncate font-mono text-[11px] text-muted-foreground">{h.url}</div>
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
        </div>
      )}
      {adding && <AddHostDialog onClose={() => setAdding(false)} />}
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
    </div>
  );
}

/**
 * Adding a computer: the ones nearby with a live invite first (peer/discover.go; pick one, type the code it shows),
 * pasting a whole invite underneath for one on another network.
 */
function AddHostDialog({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<NearbyHost[] | null>(null);
  const [picked, setPicked] = useState("");
  const [code, setCode] = useState("");
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState("");
  // Typed by hand: the address the other computer's invite dialog shows, and its code (discovery's broadcast doesn't
  // get through every network: client isolation, guest Wi-Fi)
  const [manual, setManual] = useState({ addr: "", code: "" });

  // Asked every few seconds while the dialog is open: the other computer may only now be getting its invite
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
          if (live) timer = setTimeout(ask, 3000);
        });
    ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  const done = (name: string) => {
    toast.success(t("hostsSettings.added", { name }));
    onClose();
  };
  const pairNearby = async (n: NearbyHost) => {
    if (!code.trim() || busy) return;
    setBusy(n.fp);
    try {
      done((await api.addNearbyHost(n, code.trim())).name);
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy("");
    }
  };
  const pairManual = async () => {
    if (!manual.addr.trim() || !manual.code.trim() || busy) return;
    setBusy("manual");
    try {
      done((await api.addHostByAddress(manual.addr.trim(), manual.code.trim())).name);
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy("");
    }
  };
  const pairInvite = async () => {
    if (!invite.trim() || busy) return;
    setBusy("invite");
    try {
      done((await api.addHost(invite.trim())).name);
    } catch (e: any) {
      toast.error(e.message ?? String(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("hostsSettings.addHost")}</DialogTitle>
          <DialogDescription>{t("hostsSettings.addHow")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
            {list?.length ? <Radar className="size-3.5" /> : <Loader2 className="size-3.5 animate-spin" />}
            {t("hostsSettings.nearby")}
          </div>
          {list?.length ? (
            <div className="divide-y rounded-md border">
              {list.map((n) => (
                <div key={n.fp}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/50"
                    onClick={() => {
                      setPicked(picked === n.fp ? "" : n.fp);
                      setCode("");
                    }}
                  >
                    <Server className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px]">{n.name}</div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">{n.addr}</div>
                    </div>
                    <ChevronRight className={cn("size-4 text-muted-foreground transition-transform", picked === n.fp && "rotate-90")} />
                  </button>
                  {picked === n.fp && (
                    <div className="flex gap-2 px-3 pb-2">
                      <Input
                        autoFocus
                        className="font-mono text-[13px] tracking-widest uppercase"
                        value={code}
                        placeholder={t("hostsSettings.codePlaceholder")}
                        onChange={(e) => setCode(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && pairNearby(n)}
                      />
                      <Button size="sm" disabled={!!busy || !code.trim()} onClick={() => pairNearby(n)}>
                        {busy === n.fp && <Loader2 className="size-3.5 animate-spin" />}
                        {t("hostsSettings.add")}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-md border border-dashed px-3 py-3 text-[12px] text-muted-foreground">{t("hostsSettings.nearbyNone")}</div>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-muted-foreground">{t("hostsSettings.manual")}</div>
          <div className="flex gap-2">
            <Input
              className="font-mono text-[12px]"
              value={manual.addr}
              placeholder={t("hostsSettings.addrPlaceholder")}
              onChange={(e) => setManual({ ...manual, addr: e.target.value })}
            />
            <Input
              className="w-32 shrink-0 font-mono text-[12px] tracking-widest uppercase"
              value={manual.code}
              placeholder={t("hostsSettings.codePlaceholder")}
              onChange={(e) => setManual({ ...manual, code: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && pairManual()}
            />
            <Button size="sm" variant="outline" disabled={!!busy || !manual.addr.trim() || !manual.code.trim()} onClick={pairManual}>
              {busy === "manual" && <Loader2 className="size-3.5 animate-spin" />}
              {t("hostsSettings.add")}
            </Button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-muted-foreground">{t("hostsSettings.orPaste")}</div>
          <div className="flex gap-2">
            <Input
              className="font-mono text-[12px]"
              value={invite}
              placeholder={t("hostsSettings.placeholder")}
              onChange={(e) => setInvite(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && pairInvite()}
            />
            <Button size="sm" variant="outline" disabled={!!busy || !invite.trim()} onClick={pairInvite}>
              {busy === "invite" && <Loader2 className="size-3.5 animate-spin" />}
              {t("hostsSettings.add")}
            </Button>
          </div>
        </div>

        <div className="text-[11px] text-muted-foreground">{t("hostsSettings.trust")}</div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * On the computer to be controlled: a one-off code (and the same as an invite string to copy, for a computer on
 * another network). Local only, like pairing codes (server/remoteapi.go): whoever holds a peer device can run
 * anything here. Below it, reaching this computer from other networks through a relay.
 */
function InviteDialog({ onClose }: { onClose: () => void }) {
  const [copied, copy] = useCopied();
  const [inv, setInv] = useState<{ url: string; code: string; expires: string; addrs?: string[] } | null>(null);
  const [err, setErr] = useState("");
  const mintedAt = useRef(Date.now());
  useEffect(() => {
    api.peerInvite().then(
      (r) => {
        mintedAt.current = Date.now();
        setInv(r);
      },
      (e) => setErr(e.message ?? String(e)),
    );
  }, []);
  // The addresses to type on the other computer when it can't find this one: the peer port's is the default, left off
  const addrs = (inv?.addrs ?? []).map((a) => a.replace(/:7877$/, ""));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("hostsSettings.invite")}</DialogTitle>
          <DialogDescription>{t("hostsSettings.inviteHow")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2 rounded-md border bg-muted/30 px-4 py-4 text-center">
          {err ? (
            <div className="text-[12px] text-bad">{err}</div>
          ) : !inv ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
          ) : (
            <>
              <div className="font-mono text-3xl tracking-[0.2em] select-all">{inv.code.slice(0, 4) + "-" + inv.code.slice(4)}</div>
              <div className="text-[11px] text-muted-foreground">
                {t("hostsSettings.inviteValid", { n: Math.max(1, Math.round((new Date(inv.expires).getTime() - mintedAt.current) / 60000)) })}
              </div>
              {addrs.length > 0 && (
                <div className="pt-1 text-[12px] text-muted-foreground">
                  {t("hostsSettings.inviteAddr")} <span className="font-mono text-foreground select-all">{addrs.join(" · ")}</span>
                </div>
              )}
            </>
          )}
        </div>

        {inv && (
          <div className="flex items-center justify-between gap-3">
            <div className="text-[12px] text-muted-foreground">{t("hostsSettings.copyWhy")}</div>
            <Button size="sm" variant="outline" onClick={() => copy(inv.url)}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? t("hostsSettings.copied") : t("hostsSettings.copy")}
            </Button>
          </div>
        )}

        <PeerRelaySetting />

        <div className="text-[11px] text-muted-foreground">{t("hostsSettings.inviteWarn")}</div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Reachable by consoles on no shared network, through a dialhome relay, with no domain (remote/peerrelay.go): the
 * relay routes by a name nothing has to resolve. A line when it's on; a link that opens a short form when it's off.
 */
function PeerRelaySetting() {
  const [st, setSt] = useState<PeerRelayStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ relayURL: "", host: "", invite: "", addr: "" });
  const [more, setMore] = useState(false);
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
  // The tunnel's state changes on its own (connecting → connected): look again while it is on
  useEffect(() => {
    if (!st?.url) return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [st?.url]);
  const connect = async () => {
    setBusy(true);
    try {
      setSt(await api.peerRelayConnect(form.relayURL.trim(), form.host.trim(), form.invite.trim(), form.addr.trim()));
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
      <div className="flex items-center gap-2 rounded-md border px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[12px]">
            <span className={cn("size-1.5 rounded-full", st.err ? "bg-bad" : st.state ? "bg-ok" : "bg-muted-foreground/40")} />
            {t("hostsSettings.relayOn")}
          </div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">
            {st.host} · {st.state || "—"}
            {st.addr && !st.addr.endsWith(":443") && <> · {st.addr}</>}
          </div>
          {st.err && <div className="truncate text-[11px] text-bad">{st.err}</div>}
        </div>
        <Button size="sm" variant="ghost" onClick={() => api.peerRelayDisconnect().then(load, (e) => toast.error(e.message))}>
          {t("hostsSettings.relayOff")}
        </Button>
      </div>
    );
  if (!open)
    return (
      <button type="button" className="flex items-center gap-1 text-left text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setOpen(true)}>
        <ChevronRight className="size-3.5" />
        {t("hostsSettings.relayAdd")}
      </button>
    );
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="text-[12px] font-medium">{t("hostsSettings.relayAdd")}</div>
      <Input value={form.relayURL} placeholder={t("hostsSettings.relayURL")} onChange={(e) => setForm({ ...form, relayURL: e.target.value })} />
      <Input value={form.host} placeholder={t("hostsSettings.relayHost")} onChange={(e) => setForm({ ...form, host: e.target.value })} />
      <Input value={form.invite} placeholder={t("hostsSettings.relayInvite")} onChange={(e) => setForm({ ...form, invite: e.target.value })} />
      {more ? (
        <Input value={form.addr} placeholder={t("hostsSettings.relayAddr")} onChange={(e) => setForm({ ...form, addr: e.target.value })} />
      ) : (
        <button type="button" className="text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => setMore(true)}>
          {t("hostsSettings.relayAddrMore")}
        </button>
      )}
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
  );
}
