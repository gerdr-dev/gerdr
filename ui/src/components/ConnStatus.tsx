import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { restartingNow, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { reconnectNow } from "@/lib/sync";
import { toast } from "sonner";
import { useRoute } from "./AndroidSettings";
import { t } from "@/lib/i18n";

/**
 * How long a lost connection stays silent before the UI says so. Blips shorter than this show nothing: a phone that
 * flips its default network between Wi-Fi and cellular loses /ws for a second or two and is back at once (measured on
 * a Xiaomi 15: the LAN tunnels drop, the page reconnects over the relay ~2s later, and once the LAN answers again the
 * relay connections are swept and it reconnects once more), and every one of those showed "reconnecting" with the old
 * one-second grace. Something that is really wrong still says so after five seconds, which is when the backoff
 * (300ms, 600ms, 1.2s…) has had a few tries.
 */
const GRACE_MS = 5000;

/**
 * The connection status while disconnected from the gerdr backend. Used to be a bare red "offline", which read as "broken" while
 * sync.ts was in fact retrying with backoff (a backend restart takes a few seconds): now it says it's reconnecting, counts down
 * to the next try, and offers to try now. Blips under [GRACE_MS] (sleep / wake, a dropped stale socket, a phone changing
 * networks) show nothing.
 */
export function ConnStatus() {
  const connected = useStore((s) => s.connected);
  const conn = useStore((s) => s.conn);
  const [shown, setShown] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    setShown(false);
    if (connected) return;
    const t = setTimeout(() => setShown(true), GRACE_MS);
    return () => clearTimeout(t);
  }, [connected]);
  useEffect(() => {
    if (connected || conn.state !== "waiting") return;
    const t = setInterval(() => tick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, [connected, conn]);
  const ever = useStore((s) => s.everConnected);
  const retrying = useStore((s) => s.connRetrying);
  const restarting = useStore(restartingNow);
  if (!connected && restarting)
    return (
      <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground" title={t("connStatus.restartingHint")}>
        <Loader2 className="size-3 animate-spin" />
        {restarting.reason === "update" ? t("connStatus.restartingUpdateShort") : t("connStatus.restartingShort")}
      </span>
    );
  // The first attempt after opening: the page shows its own loading state, a "reconnecting" here would be wrong and redundant
  if (connected || !shown || (!ever && !retrying)) return null;
  const left = conn.state === "waiting" ? conn.at - Date.now() : 0;
  // A wait under a second would flash a "1 s" countdown between attempts: show it as still connecting
  if (left < 1000)
    return (
      <span
        className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
        title={ever ? t("connStatus.reconnectingHint") : t("connStatus.connectingHint")}
      >
        <Loader2 className="size-3 animate-spin" />
        {ever ? t("connStatus.reconnecting") : t("connStatus.connecting")}
      </span>
    );
  return (
    <span
      className="flex shrink-0 items-center gap-1 text-[11px] text-warn tabular-nums"
      title={t(ever ? "connStatus.lostRetryIn" : "connStatus.unreachableRetryIn", { n: Math.ceil(left / 1000) })}
    >
      {ever ? t("connStatus.disconnected") : t("connStatus.unreachable")} · {Math.ceil(left / 1000)}s
      <button className="rounded-sm px-1 text-foreground hover:bg-accent" style={{ WebkitAppRegion: "no-drag" } as any} onClick={reconnectNow}>
        {ever ? t("connStatus.reconnect") : t("common.retry")}
      </button>
    </span>
  );
}

/**
 * The connection status as a toast, on every screen: a phone's top bar has no room for ConnStatus (it got squeezed out by
 * the tab name) and Work mode covers it entirely; wider screens lost the bottom row it sat in to the rail (Rail.tsx).
 * Blips under [GRACE_MS] show nothing; the toast stays until the page shows the latest again. It also says so while the
 * connection is open but what comes through it is late (store.behind).
 */
export function ConnToast() {
  const connected = useStore((s) => s.connected);
  const conn = useStore((s) => s.conn);
  const [shown, setShown] = useState(false);
  const [, tick] = useState(0);
  // Counted from when the page stopped being up to date, not from the last disconnect: a network that keeps dropping
  // and coming back without the news getting through started the wait over each time, and nothing was ever said
  const behind = useStore((s) => s.behind);
  useEffect(() => {
    setShown(false);
    if (!behind) return;
    const t = setTimeout(() => setShown(true), Math.max(0, behind + GRACE_MS - Date.now()));
    return () => clearTimeout(t);
  }, [behind]);
  useEffect(() => {
    if (connected || conn.state !== "waiting") return;
    const t = setInterval(() => tick((x) => x + 1), 250);
    return () => clearInterval(t);
  });
  const ever = useStore((s) => s.everConnected);
  const retrying = useStore((s) => s.connRetrying);
  // An announced restart (an update going in): said at once and as such, not as a lost connection with a countdown
  const restarting = useStore(restartingNow);
  // Same as ConnStatus: nothing during the first attempt after opening (the page is showing it's loading)
  const on = connected ? shown : !!restarting || (shown && (ever || retrying));
  const left = connected || restarting ? 0 : conn.state === "waiting" ? Math.ceil((conn.at - Date.now()) / 1000) : 0;
  // A wait under a second would flash a "1 s" countdown between attempts: show it as still connecting
  const text = connected
    ? t("connStatus.toastBehind")
    : restarting
      ? restarting.reason === "update"
        ? t("connStatus.restartingUpdate")
        : t("connStatus.restarting")
      : ever
        ? left > 1
          ? t("connStatus.toastLost", { n: left })
          : t("connStatus.toastReconnecting")
        : left > 1
          ? t("connStatus.toastUnreachable", { n: left })
          : t("connStatus.toastConnecting");
  useEffect(() => {
    if (!on) return;
    toast.loading(text, {
      id: "conn",
      duration: Infinity,
      dismissible: false,
      // preventDefault: sonner closes a toast on its action by default, which would flash it away and back
      action: left > 1 ? { label: ever ? t("connStatus.reconnect") : t("common.retry"), onClick: (e) => (e.preventDefault(), reconnectNow()) } : undefined,
    });
  }, [on, text, left > 1]);
  useEffect(() => {
    if (on) return;
    toast.dismiss("conn");
  }, [on]);
  useEffect(() => () => void toast.dismiss("conn"), []);
  return null;
}

export function RouteLabel() {
  const r = useRoute();
  return (
    <span title={r.detail} className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
      <span className={cn("size-1.5 rounded-full", r.via === "lan" ? "bg-ok" : "bg-brand")} />
      {r.via === "lan" ? t("connStatus.lan") : t("connStatus.relay")}
    </span>
  );
}
