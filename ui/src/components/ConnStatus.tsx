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
 * The page hasn't been up to date for [GRACE_MS]. Counted from when it stopped being so, not from the last disconnect: a
 * network that keeps dropping and coming back without the news getting through started the wait over each time, and
 * nothing was ever said.
 */
function useLate() {
  const [late, setLate] = useState(false);
  const behind = useStore((s) => s.behind);
  useEffect(() => {
    setLate(false);
    if (!behind) return;
    const t = setTimeout(() => setLate(true), Math.max(0, behind + GRACE_MS - Date.now()));
    return () => clearTimeout(t);
  }, [behind]);
  return late;
}

/**
 * The connection status while disconnected from the gerdr backend. Used to be a bare red "offline", which read as "broken" while
 * sync.ts was in fact retrying with backoff (a backend restart takes a few seconds): now it says it's reconnecting, counts down
 * to the next try, and offers to try now. Blips under [GRACE_MS] (sleep / wake, a dropped stale socket, a phone changing
 * networks) show nothing.
 */
export function ConnStatus() {
  const connected = useStore((s) => s.connected);
  const conn = useStore((s) => s.conn);
  const late = useLate();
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
  if (connected && late)
    return (
      <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground" title={t("connStatus.behindHint")}>
        <span className="size-1.5 shrink-0 rounded-full bg-brand" />
        <span className="truncate">{t("connStatus.behind")}</span>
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

/** How long the connection has to stay lost before a toast says so, with a way to retry; until then only the line. */
const LOUD_MS = 20_000;

/**
 * The page may not show the latest: a thin loading bar along the very top of the screen, light running through it, on
 * every screen, until it does again. It was a toast, which on a weak Wi-Fi covered the title bar every few minutes to
 * say something nobody can act on (user report). What the line means is said in words next to the route in the
 * sidebar's bottom row (ConnStatus).
 * A toast is left for what is worth interrupting for: Gerdr restarting, and a connection gone for [LOUD_MS].
 * Blips under [GRACE_MS] show nothing. Also on while connected but what comes through is late (store.behind).
 */
export function ConnNotice() {
  const connected = useStore((s) => s.connected);
  const conn = useStore((s) => s.conn);
  const shown = useLate();
  const [, tick] = useState(0);
  useEffect(() => {
    if (connected || conn.state !== "waiting") return;
    const t = setInterval(() => tick((x) => x + 1), 250);
    return () => clearInterval(t);
  });
  const [loud, setLoud] = useState(false);
  useEffect(() => {
    setLoud(false);
    if (connected) return;
    const t = setTimeout(() => setLoud(true), LOUD_MS);
    return () => clearTimeout(t);
  }, [connected]);
  const ever = useStore((s) => s.everConnected);
  const retrying = useStore((s) => s.connRetrying);
  // An announced restart (an update going in): said at once and as such, not as a lost connection with a countdown
  const restarting = useStore(restartingNow);
  // Same as ConnStatus: nothing during the first attempt after opening (the page is showing it's loading)
  const late = shown && (connected || ever || retrying);
  const on = !connected && (!!restarting || (loud && late));
  const left = connected || restarting ? 0 : conn.state === "waiting" ? Math.ceil((conn.at - Date.now()) / 1000) : 0;
  // A wait under a second would flash a "1 s" countdown between attempts: show it as still connecting
  const text = restarting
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
  if (!late || on) return null;
  return (
    <div
      role="status"
      aria-label={t("connStatus.behindHint")}
      data-conn-line
      className="pointer-events-none conn-loading fixed inset-x-0 top-0 z-50 h-[1.5px] animate-in overflow-hidden duration-700 fade-in"
    />
  );
}

export function RouteLabel() {
  const r = useRoute();
  return (
    <span title={r.detail} className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
      <span className={cn("size-1.5 rounded-full", r.via === "lan" ? "bg-ok" : "bg-brand")} />
      {r.via === "lan" ? t("connStatus.lan") : r.name || t("connStatus.relay")}
    </span>
  );
}
