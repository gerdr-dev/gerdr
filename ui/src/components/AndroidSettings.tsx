import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { androidCan, androidSendLog, isAndroid, isIOSApp, onAndroid, openInBrowser, postAndroid, useLanRoute, type AndroidUpdate } from "@/lib/android";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { connectRelayName } from "@/lib/connectRelay";
import { locale, t } from "@/lib/i18n";

/**
 * What only the phone Apps have, in Settings → General: the server and the way to it, the App's version, the volume
 * keys. The shell keeps all of it (android/, ios/); this draws it and passes the taps on. Notifications: PhoneNotify.
 */
export function AndroidSettings() {
  const [vol, setVol] = useState<boolean | null>(null);
  const [up, setUp] = useState<AndroidUpdate | null>(null);
  const route = useRoute();

  useEffect(() => {
    if (!isAndroid()) return;
    const off2 = onAndroid("volkeys", (m) => setVol(!!m.on));
    const off3 = onAndroid("update", (m) => setUp(m as unknown as AndroidUpdate));
    postAndroid({ t: "volkeys", op: "get" });
    if (androidCan("update")) postAndroid({ t: "update", op: "get" });
    return () => {
      off2();
      off3();
    };
  }, []);

  if (isIOSApp()) return <IOSSettings />;
  if (!isAndroid()) return null;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-[13px]">{t("androidSettings.title")}</div>
          <div className="text-[12px] text-muted-foreground">
            <span className={cn("mr-1.5 inline-block size-2 rounded-full align-middle", route.via === "lan" ? "bg-ok" : "bg-brand")} />
            {route.detail}
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={() => postAndroid({ t: "setup" })}>
          {t("androidSettings.switchServer")}
        </Button>
      </div>

      {up && <UpdateRow u={up} />}
      {androidCan("log") && <LogRow />}

      {vol !== null && (
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-[13px]">{t("androidSettings.volKeys")}</div>
            <div className="text-[12px] text-muted-foreground">{t("androidSettings.volKeysHint")}</div>
          </div>
          <Switch checked={vol} onCheckedChange={(v) => postAndroid({ t: "volkeys", op: "set", on: v })} />
        </div>
      )}
    </div>
  );
}

/**
 * The App's own version and self-update (AppUpdate.kt): checked against GitHub when the App comes to the front
 * (every 6 h at most) and downloaded by itself; installing takes a tap because Android asks.
 */
function UpdateRow({ u }: { u: AndroidUpdate }) {
  const busy = u.phase === "checking" || u.phase === "downloading" || u.phase === "installing";
  const text =
    u.phase === "checking"
      ? t("systemUpdate.checking")
      : u.phase === "downloading"
        ? t("systemUpdate.downloading", { name: u.latest, progress: u.progress })
        : u.phase === "installing"
          ? t("androidSettings.installing", { version: u.latest })
          : u.phase === "ready"
            ? t("androidSettings.ready", { version: u.latest })
            : u.error
              ? t("systemUpdate.checkFailed", { error: u.error })
              : u.checkedAt
                ? t("systemUpdate.upToDate", {
                    time: new Date(u.checkedAt).toLocaleString(locale() === "zh" ? "zh-CN" : "en", {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    }),
                  })
                : t("androidSettings.checkSchedule");
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[13px]">{t("androidSettings.appVersion", { version: u.version })}</div>
        <div className={cn("text-[12px]", u.phase === "ready" ? "text-brand" : u.error && u.phase === "idle" ? "text-bad" : "text-muted-foreground")}>
          {text}
        </div>
      </div>
      {u.phase === "ready" ? (
        <Button size="sm" onClick={() => postAndroid({ t: "update", op: "install" })}>
          {t("common.install")}
        </Button>
      ) : (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => postAndroid({ t: "update", op: "check" })}>
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          {t("systemUpdate.check")}
        </Button>
      )}
    </div>
  );
}

/** Send the App's log to the computer: after a connection that failed, once the App is back in some other way. */
function LogRow() {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async () => {
    setBusy(true);
    setRes(null);
    try {
      setRes({ ok: true, text: t("androidSettings.logSent", { path: await androidSendLog() }) });
    } catch (e) {
      setRes({ ok: false, text: t("androidSettings.logFailed", { error: (e as Error).message }) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[13px]">{t("androidSettings.log")}</div>
        <div className={cn("text-[12px] break-all", res && !res.ok ? "text-bad" : "text-muted-foreground")}>{res?.text ?? t("androidSettings.logHint")}</div>
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={send}>
        {busy && <Loader2 className="size-3.5 animate-spin" />}
        {t("androidSettings.logSend")}
      </Button>
    </div>
  );
}

/**
 * The iOS App's shell (ios/): the server and which way it reaches it (iOS 17+). Its updates come from TestFlight.
 */
function IOSSettings() {
  const route = useRoute();
  const lan = useLanRoute();
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-[13px]">{t("androidSettings.iosTitle")}</div>
          {lan && (
            <div className="text-[12px] text-muted-foreground">
              <span className={cn("mr-1.5 inline-block size-2 rounded-full align-middle", route.via === "lan" ? "bg-ok" : "bg-brand")} />
              {route.detail}
            </div>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" onClick={() => openInBrowser()}>
            {t("androidSettings.openBrowser")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => postAndroid({ t: "setup" })}>
            {t("androidSettings.switchServer")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Settings → Notifications in a phone App: the App's own switch, in the place of the browser's ("System
 * notifications"), which does nothing there: a WebView has no Notification, and it would only work with the page open.
 * `row` is the dialog's Row, given what to say under the label and the switch.
 */
export function PhoneNotify({ row }: { row: NotifyRow }) {
  return isIOSApp() ? <IOSNotify row={row} /> : <AndroidNotify row={row} />;
}

type NotifyRow = (hint: string, control: React.ReactNode) => React.ReactNode;

/** Android: a foreground service of the App asks the computer all the time (NoticeService.kt), if the phone lets it live. */
function AndroidNotify({ row }: { row: NotifyRow }) {
  const [n, setN] = useState<{ on: boolean; perm: boolean; battery: boolean } | null>(null);
  useEffect(() => {
    const off = onAndroid("notify", (m) => setN({ on: !!m.on, perm: !!m.perm, battery: !!m.battery }));
    postAndroid({ t: "notify", op: "get" });
    return off;
  }, []);
  if (!n) return null;
  const live = n.on && n.perm;
  return (
    <div>
      {row(
        !n.on ? t("androidSettings.notifyOff") : !n.perm ? t("androidSettings.notifyNoPerm") : t("androidSettings.notifyOn"),
        <Switch checked={n.on} onCheckedChange={(v) => postAndroid({ t: "notify", op: "set", on: v })} />,
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => postAndroid({ t: "notify", op: "test" })}>
          {t("androidSettings.test")}
        </Button>
        {live && !n.battery && (
          <Button size="sm" variant="outline" onClick={() => postAndroid({ t: "notify", op: "battery" })}>
            {t("androidSettings.allowBackground")}
          </Button>
        )}
      </div>
      {live && (
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
          {n.battery ? t("androidSettings.batteryOk") : t("androidSettings.batteryHint")}
          {t("androidSettings.oemHint")}
        </p>
      )}
    </div>
  );
}

/**
 * iPhone: the switch and iOS's permission are the App's (ios/Gerdr/Push.swift), the sending is the computer's, through
 * Apple, so "try it" goes to the computer. An older App has none: no row.
 */
function IOSNotify({ row }: { row: NotifyRow }) {
  const [n, setN] = useState<{ on: boolean; perm: boolean; denied: boolean; error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Beside the button and not a toast: that would lie under the very banner it announces
  const [tried, setTried] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!androidCan("notify")) return;
    const off = onAndroid("notify", (m) => setN({ on: !!m.on, perm: !!m.perm, denied: !!m.denied, error: String(m.error ?? "") }));
    postAndroid({ t: "notify", op: "get" });
    return off;
  }, []);
  if (!n) return null;
  const test = async () => {
    setBusy(true);
    setTried(null);
    try {
      await api.pushTest();
      setTried({ ok: true, text: t("androidSettings.iosTestSent") });
    } catch (e) {
      setTried({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      {row(
        !n.on ? t("androidSettings.notifyOff") : !n.perm ? t("androidSettings.iosNotifyNoPerm") : t("androidSettings.iosNotifyOn"),
        <Switch checked={n.on} onCheckedChange={(v) => (setTried(null), postAndroid({ t: "notify", op: "set", on: v }))} />,
      )}
      {n.on && n.error ? (
        <p className="mt-1.5 text-[12px] text-bad">{t("androidSettings.iosNotifyFailed", { error: n.error })}</p>
      ) : n.on && n.perm ? (
        <div className="mt-2 flex items-center gap-2.5">
          <Button size="sm" variant="outline" disabled={busy} onClick={test}>
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            {t("androidSettings.test")}
          </Button>
          {tried && <span className={cn("text-[12px]", tried.ok ? "text-muted-foreground" : "text-bad")}>{tried.text}</span>}
        </div>
      ) : n.on ? (
        // Once refused, iOS doesn't ask again: only its own settings can change it
        <Button className="mt-2" size="sm" variant="outline" onClick={() => postAndroid({ t: "notify", op: n.denied ? "settings" : "start" })}>
          {t("androidSettings.iosNotifyAllow")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * 「现在走的是局域网直连还是中继」。按壳报的**此刻开着的**连接算（LanRoute.kt），不按「新连接往哪儿拨」：
 * 刚切到局域网时 WebSocket 那条长连接还在中继上，按新连接画就是「直连」，而最在意的那条其实还绕着公网。
 * 两条路都有（刚切过去）就算中继 —— 说的是最慢的那条。
 */
export function useRoute(): { via: "lan" | "relay"; detail: string; name?: string } {
  const [r, setR] = useState<{ lan: number; relay: number; connect: number; connectPath: string; next: string; proxied: boolean } | null>(null);
  useEffect(
    () =>
      onAndroid("route", (m) =>
        setR({
          lan: Number(m.lan) || 0,
          relay: Number(m.relay) || 0,
          connect: Number(m.connect) || 0,
          connectPath: String(m.connectPath ?? ""),
          next: String(m.next ?? ""),
          proxied: !!m.proxied,
        }),
      ),
    [],
  );
  const relay = { via: "relay" as const, detail: t("androidSettings.routeRelay") };
  const lan = { via: "lan" as const, detail: t("androidSettings.routeLan") };
  if (!r?.proxied) return relay;
  if (r.relay > 0 && r.lan > 0) return { via: "relay", detail: t("androidSettings.routeSwitching") };
  // Every "relay" tunnel going through Gerdr Connect: the shell counts those as relay (they aren't the LAN route),
  // but Connect itself may well be direct (hole punched, same LAN, IPv6), so say how its session really goes
  if (r.relay > 0 && r.connect === r.relay && r.connectPath === "direct") return { via: "lan", detail: t("androidSettings.routeConnectDirect") };
  if (r.relay > 0 && r.connect === r.relay && r.connectPath.startsWith("relay")) {
    const name = connectRelayName(r.connectPath); // "" from a computer too old to say
    return { via: "relay", name, detail: name ? t("androidSettings.routeConnectVia", { name }) : t("androidSettings.routeConnectTurn") };
  }
  if (r.relay > 0) return relay;
  if (r.lan > 0) return lan;
  return r.next === "lan" ? lan : relay;
}
