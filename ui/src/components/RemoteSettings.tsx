import { useCallback, useEffect, useState } from "react";
import { api, type PasskeyInfo, type RemoteDevice, type RemoteStatus } from "@/lib/api";
import { isCancel, isStepUp, passkeySupported, registerPasskey } from "@/lib/passkey";
import { androidCan, biometricName, enrollAppKey, isIOSApp, openInBrowser, shellReady } from "@/lib/android";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { RemoteConn } from "@/lib/types";
import { HostsSettings } from "@/components/HostsSettings";
import { PhoneAccess } from "@/components/PhoneAccess";
import { RemoteCert } from "@/components/RemoteCert";
import { RemoteConnect } from "@/components/RemoteConnect";
import { RemoteScreenSetting } from "@/components/RemoteScreen";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { PasskeyStepUp, StepUpApprovals } from "@/components/PasskeyStepUp";

// 设置 →「远程访问」：手机 / 别的电脑经云端中继打开这台机器上的 gerdr（设计见 docs/dev/REMOTE.md）。
// 两个 origin 上看到的不一样：本机（127.0.0.1）能出配对码、不能加 passkey；远程（中继那个域名）反过来 ——
// 配对码只能坐在机器前出（远程能出码的话，手机被拿走一次就能留下一台踢不掉的设备），passkey 绑在那个域名上。

const when = (s?: string) => (s ? new Date(s).toLocaleString() : "—");
const devices = (n: number) => t(n === 1 ? "remoteSettings.devicesOne" : "remoteSettings.devices", { n });
const passkeys = (n: number) => t(n === 1 ? "remoteSettings.passkeysOne" : "remoteSettings.passkeys", { n });

export function RemoteSettings({ open }: { open: boolean }) {
  const [st, setSt] = useState<RemoteStatus | null>(null);
  const [isRemote, setIsRemote] = useState(false);
  const [devs, setDevs] = useState<RemoteDevice[]>([]);
  const [me, setMe] = useState("");
  const [keys, setKeys] = useState<PasskeyInfo[]>([]);
  const [pkOK, setPkOK] = useState(false);
  const [pair, setPair] = useState<{ code: string; expires: string; url: string; qr?: string } | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [confirmAll, setConfirmAll] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  // The phone App's Face ID / fingerprint key (KeepDevice.tsx): offered here when the shell can make one
  const [bioOK, setBioOK] = useState(false);
  const [bioStepUp, setBioStepUp] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  useEffect(() => {
    shellReady().then((ok) => setBioOK(ok && androidCan("appKey")));
  }, []);
  // Devices just asked to re-verify: the button itself says so (the message at the top is often scrolled away)
  const [asked, setAsked] = useState<Record<string, boolean>>({});
  // The device whose note is being edited, and the text so far
  const [noting, setNoting] = useState<{ id: string; text: string } | null>(null);
  const saveNote = () => {
    if (!noting) return;
    const { id, text } = noting;
    setNoting(null);
    if (text.trim() === (devs.find((d) => d.id === id)?.note ?? "")) return;
    run(async () => {
      await api.remoteSetNote(id, text);
      setDevs((ds) => ds.map((d) => (d.id === id ? { ...d, note: text.trim() } : d)));
    });
  };

  const load = useCallback(async () => {
    try {
      const [s, d, p] = await Promise.all([api.remoteStatus(), api.remoteDevices(), api.remotePasskeys()]);
      setSt(s.status);
      setIsRemote(s.remote);
      setDevs(d.devices ?? []);
      setMe(d.me);
      setKeys(p.passkeys ?? []);
      setPkOK(p.available && passkeySupported());
    } catch (e: any) {
      setErr(e.message);
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    load();
    const timer = setInterval(load, 5000); // 中继状态会变（重连、证书签下来）
    return () => clearInterval(timer);
  }, [open, load]);

  const run = async (fn: () => Promise<unknown>) => {
    setErr("");
    setMsg("");
    try {
      await fn();
    } catch (e) {
      if (!isCancel(e)) setErr((e as Error).message);
    }
    load();
  };

  const approveApp = () => window.dispatchEvent(new Event("gerdr:cli-approve"));
  // Passkeys are shown under the devices they belong to: the one that added it and those that used it (passkeys.json v2)
  const keyCount = (device: string) => keys.filter((k) => (k.devices ?? [k.device]).includes(device)).length;
  const meDev = devs.find((d) => d.id === me);

  // This device's row: a way to keep it signed in, when it has none yet. The phone Apps turn on their Face ID /
  // fingerprint key; a browser adds a passkey; the iOS App (no passkeys in it, an older shell without the key)
  // hands over to Safari.
  const AddFactor = () => {
    if (!meDev || meDev.appKey || keyCount(me) > 0) return null;
    if (bioOK)
      return (
        <Button
          size="sm"
          variant="outline"
          disabled={bioBusy}
          onClick={() =>
            run(async () => {
              setBioBusy(true);
              try {
                // Within minutes of a presence proof the server takes the key now; later the computer approves first
                if (!(await api.remoteWhoami()).appKeyFresh) return setBioStepUp(true);
                await enrollAppKey();
                setMsg(t("keepDevice.done", { what: biometricName() }));
              } finally {
                setBioBusy(false);
              }
            })
          }
        >
          {bioBusy ? t("keepDevice.busy") : t("remoteSettings.bioEnable", { bio: biometricName() })}
        </Button>
      );
    if (!pkOK) return null;
    if (isIOSApp())
      // Safari has its own cookies: a one-time link signs it in as this device, so it doesn't land on pairing
      return (
        <Button size="sm" variant="outline" onClick={() => run(async () => openInBrowser((await api.remoteHandoff()).url))}>
          {t("remoteSettings.addPasskeyBrowser")}
        </Button>
      );
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          run(async () => {
            try {
              setMsg(t("remoteSettings.added", { label: await registerPasskey() }));
            } catch (e) {
              if (!isStepUp(e)) throw e;
              setStepUp(true); // past the minutes after pairing: prove it's you first (PasskeyStepUp)
            }
          })
        }
      >
        {t("remoteSettings.addPasskey")}
      </Button>
    );
  };

  if (!st) return <div className="text-[13px] text-muted-foreground">{err || "…"}</div>;

  return (
    <div className="min-w-0 space-y-5 text-[13px]">
      {err && <div className="text-bad">{err}</div>}
      {msg && <div className="text-ok">{msg}</div>}

      {/* A phone with the App, by scanning a code: no domain needed (docs/dev/MULTIHOST.md "Phones without a domain").
          First, as the way most people reach this computer; the domain setup below is for browsers */}
      {!isRemote && <PhoneAccess />}

      {!st.enabled ? (
        st.envLocked ? (
          <div className="text-[12px] text-muted-foreground">{t("remoteSettings.envLocked")}</div>
        ) : (
          !isRemote && <BrowserAccess st={st} onDone={load} />
        )
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <div className="text-[13px] font-medium">{t("remoteSettings.address")}</div>
            {/* 远程那一侧不给：移除 = 把自己锁在门外（后端也拦着）。换地址 = 先移除再连 */}
            {!isRemote && !st.envLocked && (
              <ConfirmDelete
                title={t("remoteSettings.remove.title")}
                label={t("remoteSettings.remove.label")}
                onConfirm={() =>
                  run(async () => {
                    const r = await api.remoteDisconnect();
                    setPair(null);
                    setMsg(
                      r.passkeys
                        ? t("remoteSettings.removedWithKeys", { devices: devices(r.revoked), passkeys: passkeys(r.passkeys) })
                        : t("remoteSettings.removed", { devices: devices(r.revoked) }),
                    );
                  })
                }
              />
            )}
          </div>
          <div className="space-y-1 rounded-md border p-3">
            <div>
              <a className="font-mono text-brand underline-offset-2 hover:underline" href={st.url} target="_blank" rel="noreferrer">
                {st.url}
              </a>
            </div>
            <div className="text-[12px] text-muted-foreground">
              {st.relayURL && t("remoteSettings.relayLine", { relay: st.relayURL, state: st.state || "—" })}
              {!st.relayURL && (st.state || "—")}
              {st.certExpires && isRemote && t("remoteSettings.certExpires", { date: new Date(st.certExpires).toLocaleDateString() })}
            </div>
            {st.err && <div className="text-[12px] text-bad">{st.err}</div>}
            {st.locked && (
              <div className="flex items-center gap-2 text-[12px] text-warn">
                {t("remoteSettings.locked")}
                {!isRemote && (
                  <Button size="sm" variant="outline" onClick={() => run(api.remoteUnlock)}>
                    {t("remoteSettings.unlock")}
                  </Button>
                )}
              </div>
            )}
            {!isRemote && <RemoteCert host={st.host ?? ""} relay={!!st.relayURL} expires={st.certExpires} onSaved={load} />}
          </div>
        </div>
      )}

      {st.enabled && <RemoteConns me={me} />}

      <RemoteScreenSetting />

      {st.enabled && !isRemote && <StepUpApprovals open={open} />}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <div className="text-[13px] font-medium">{t("remoteSettings.paired")}</div>
          <div className="flex items-center gap-2">
            {/* Pairing codes only come from the machine itself (see the note at the top). A fresh code each time the
              popover opens; closing it drops the code from the page. */}
            {st.enabled && !isRemote && (
              <Popover open={!!pair} onOpenChange={(o) => (o ? run(async () => setPair(await api.remotePairCode())) : setPair(null))}>
                {/* The trigger goes on a wrapper: asChild straight on the Button would overwrite its data-slot, and the
                    settings dialog sizes buttons by [data-slot=button] (SettingsDialog.tsx). */}
                <PopoverTrigger asChild>
                  <span className="inline-flex">
                    <Button size="sm">{t("remoteSettings.addDevice")}</Button>
                  </span>
                </PopoverTrigger>
                {pair && (
                  <PopoverContent align="end" className="w-80 space-y-2 text-[13px]">
                    {/* 图本身是白底黑块（服务端画的 PNG）：扫码要对比度，深色模式下也不反色 */}
                    {pair.qr && <img src={pair.qr} alt={t("remoteSettings.qrAlt")} className="mx-auto size-48 rounded-sm" />}
                    <div>{t("remoteSettings.scan", { url: st.url ?? "" })}</div>
                    <div className="text-center font-mono text-[20px] tracking-[.3em]">
                      {pair.code.slice(0, 4)} {pair.code.slice(4)}
                    </div>
                    <div className="text-[12px] text-muted-foreground">
                      {t("remoteSettings.codeValid", { time: new Date(pair.expires).toLocaleTimeString() })}
                      {st.pairMinutes > 0 && t("remoteSettings.tempMinutes", { n: st.pairMinutes })}
                    </div>
                    {/* The phone Apps: the address to type, and the other way in (an 8-digit code approved here) */}
                    <div className="space-y-1.5 border-t pt-2 text-[12px] text-muted-foreground">
                      <div className="break-all">{t("remoteSettings.appHint", { url: st.url ?? "" })}</div>
                      <Button size="sm" variant="outline" onClick={approveApp}>
                        {t("remoteSettings.approveApp")}
                      </Button>
                    </div>
                  </PopoverContent>
                )}
              </Popover>
            )}
            {/* On a remote device there's no pairing code to hand out; approving an App's code is the way to add one */}
            {st.enabled && isRemote && (
              <Button size="sm" variant="outline" onClick={approveApp}>
                {t("remoteSettings.approveApp")}
              </Button>
            )}
            {devs.length + keys.length > 0 && (
              // 两下才生效：这是急停，连 passkey 一起清（只清设备的话，留着的 passkey 能立刻换回一份新凭据）
              <Button
                size="sm"
                variant={confirmAll ? "destructive" : "outline"}
                onBlur={() => setConfirmAll(false)}
                onClick={() => {
                  if (!confirmAll) return setConfirmAll(true);
                  setConfirmAll(false);
                  run(async () => {
                    const r = await api.remoteRevokeAll();
                    setMsg(
                      r.passkeys
                        ? t("remoteSettings.revokedAllWithKeys", { devices: devices(r.revoked), passkeys: passkeys(r.passkeys) })
                        : t("remoteSettings.revokedAll", { devices: devices(r.revoked) }),
                    );
                    if (isRemote) location.reload();
                  });
                }}
              >
                {confirmAll ? t("remoteSettings.revokeAllConfirm") : t("remoteSettings.revokeAll")}
              </Button>
            )}
          </div>
        </div>
        <div className="divide-y rounded-md border">
          {devs.length === 0 && <div className="p-3 text-muted-foreground">{t("remoteSettings.none")}</div>}
          {devs.map((d) => (
            // On a phone the buttons go under the name (beside it they squeezed it to a few characters)
            <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <div className="min-w-0 flex-1 max-md:basis-full">
                {noting?.id === d.id ? (
                  <Input
                    autoFocus
                    className="h-7 max-w-72 text-[13px]"
                    maxLength={100}
                    placeholder={t("remoteSettings.notePlaceholder")}
                    value={noting.text}
                    onChange={(e) => setNoting({ id: d.id, text: e.target.value })}
                    onBlur={saveNote}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveNote();
                      if (e.key === "Escape") setNoting(null);
                    }}
                  />
                ) : (
                  <div className="group flex min-w-0 items-center">
                    <div className="truncate">
                      {d.note ? (
                        <>
                          {d.note}
                          <span className="ml-2 text-muted-foreground">{d.label}</span>
                        </>
                      ) : (
                        d.label
                      )}
                      {d.id === me && <span className="ml-2 text-[11px] text-brand">{t("remoteSettings.thisDevice")}</span>}
                      {/* 配对码进来的临时设备：到点就掉，在那台设备上过一次 passkey 才转正（auth.Device.Temp） */}
                      {keyCount(d.id) > 0 && <span className="ml-2 text-[11px] text-muted-foreground">Passkey</span>}
                      {d.appKey && <span className="ml-2 text-[11px] text-muted-foreground">{t("remoteSettings.appKey")}</span>}
                      {d.temp && (
                        <span className="ml-2 text-[11px] text-warn">
                          {t("remoteSettings.temp", { time: new Date(d.expires).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })}
                        </span>
                      )}
                    </div>
                    {/* The person's own name for it (auth.Device.Note): several phones all pair as "Android · App" */}
                    <button
                      type="button"
                      title={t("remoteSettings.note")}
                      aria-label={t("remoteSettings.note")}
                      className="ml-1.5 shrink-0 rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 max-md:opacity-100"
                      onClick={() => setNoting({ id: d.id, text: d.note ?? "" })}
                    >
                      <Pencil className="size-3" />
                    </button>
                  </div>
                )}
                <div className="truncate text-[11px] text-muted-foreground">
                  {t("remoteSettings.deviceMeta", { seen: when(d.lastSeen), ip: d.lastIp, created: when(d.created) })}
                </div>
              </div>
              {d.id === me && !stepUp && !bioStepUp && <AddFactor />}
              {/* Re-verify without kicking it (gerdr remote reverify): only where re-verification exists at all — a
                  passkey registered or the device's own App key, not another Gerdr, not a temporary device that dies on its own anyway */}
              {(keys.length > 0 || d.appKey) && !d.peer && !d.temp && (
                <Button
                  size="sm"
                  variant="ghost"
                  title={t("remoteSettings.reverifyHint")}
                  disabled={asked[d.id]}
                  onClick={() =>
                    run(async () => {
                      setAsked((a) => ({ ...a, [d.id]: true }));
                      try {
                        const r = await api.remoteReverify(d.id);
                        if (d.id === me) location.reload();
                        else setMsg(t("remoteSettings.reverified", { label: r.label }));
                      } catch (e) {
                        setAsked((a) => ({ ...a, [d.id]: false }));
                        throw e;
                      }
                    })
                  }
                >
                  {asked[d.id] ? t("remoteSettings.reverifyAsked") : t("remoteSettings.reverify")}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                title={keyCount(d.id) > 0 ? t("remoteSettings.revokeWithKeys") : undefined}
                onClick={() =>
                  run(async () => {
                    await api.remoteRevoke(d.id);
                    if (d.id === me) location.reload();
                  })
                }
              >
                {t("remoteSettings.revoke")}
              </Button>
            </div>
          ))}
        </div>
        {stepUp && (
          <PasskeyStepUp
            onCancel={() => setStepUp(false)}
            onDone={(label) => {
              setStepUp(false);
              setMsg(t("remoteSettings.added", { label }));
              load();
            }}
          />
        )}
        {bioStepUp && (
          <PasskeyStepUp
            bio
            onCancel={() => setBioStepUp(false)}
            onDone={() => {
              setBioStepUp(false);
              setMsg(t("keepDevice.done", { what: biometricName() }));
              load();
            }}
          />
        )}
        <div className="text-[12px] text-muted-foreground">
          {t("remoteSettings.reauthHint", { hours: st.reauthHours || "—" })}
          {isRemote && !pkOK && st.enabled && t("remoteSettings.passkeyHost", { host: st.host ?? "" })}
          {st.lanErr && <span className="text-bad"> {st.lanErr}</span>}
        </div>
      </div>

      {/* Other computers (docs/dev/MULTIHOST.md), last: remote access for this computer is what most people come here
          for. Needs no remote access on either side (the peer port). Both directions: this computer controlling
          others, and others controlling this one (the invite is local only, like pairing codes) */}
      <HostsSettings canInvite={!isRemote} />

      {isRemote && (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            run(async () => {
              await api.remoteLogout();
              location.reload();
            })
          }
        >
          {t("remoteSettings.logout")}
        </Button>
      )}
    </div>
  );
}

// 「多久」：连上到现在。
function lasted(since: number, now: number) {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  if (s < 60) return t("remoteSettings.lasted.s", { s });
  const m = Math.floor(s / 60);
  if (m < 60) return t("remoteSettings.lasted.m", { m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("remoteSettings.lasted.hm", { h, m: m % 60 });
  return t("remoteSettings.lasted.dh", { d: Math.floor(h / 24), h: h % 24 });
}

// 正在连接：现在开着远程界面的设备（一个标签页一条）。列表是服务端推的（remote_conns），不用轮询；时长每秒走一下。
function RemoteConns({ me }: { me: string }) {
  const conns = useStore((s) => s.remoteConns);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (conns.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [conns.length]);
  return (
    <div className="space-y-1.5">
      <div className="text-[13px] font-medium">
        {t("remoteSettings.conns")}
        {conns.length > 0 && <span className="ml-1 text-muted-foreground">{conns.length}</span>}
      </div>
      <div className="divide-y rounded-md border">
        {conns.length === 0 && <div className="p-3 text-muted-foreground">{t("remoteSettings.noConns")}</div>}
        {conns.map((c: RemoteConn) => (
          <div key={c.id} className="flex items-center gap-3 px-3 py-2">
            <span className="size-2 shrink-0 rounded-full bg-ok" />
            <div className="min-w-0 flex-1">
              <div className="truncate">
                {c.label || t("remoteSettings.unknownDevice")}
                {c.client && c.client !== c.label && <span className="ml-2 text-[11px] text-muted-foreground">{c.client}</span>}
                {me && c.device === me && <span className="ml-2 text-[11px] text-brand">{t("remoteSettings.thisDevice")}</span>}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {t("remoteSettings.connMeta", { dur: lasted(c.since, now), time: new Date(c.since).toLocaleTimeString(), ip: c.ip })}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Remote access for browsers (a domain and a certificate: browsers can't pin one, and passkeys need a real name),
 * folded away while it's off: the App's code above needs none of it.
 */
function BrowserAccess({ st, onDone }: { st: RemoteStatus; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[13px] font-medium">{t("phoneAccess.browserTitle")}</div>
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            {t("phoneAccess.browserSetUp")}
          </Button>
        </div>
        <div className="text-[12px] text-muted-foreground">{t("phoneAccess.browserDesc")}</div>
      </div>
    );
  return <RemoteConnect relayURL={st.relayURL} tailnet={st.tailnetAddrs} lanPort={st.directPort} onDone={onDone} />;
}
