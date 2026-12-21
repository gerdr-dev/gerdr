import { CircleCheck, Loader2, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, type RemoteDevice } from "@/lib/api";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Settings → Remote access, first: adding a device, the one place a pairing code is handed out. The Gerdr App scans a
 * code that needs no domain (it comes in on the peer port and pins its certificate: docs/dev/MULTIHOST.md "Phones
 * without a domain"); with remote access on, a browser's way in (its QR / address + code) sits in a second tab of the
 * same dialog. There used to be a separate "Add device" by the paired devices doing the browser half: two buttons
 * for one thing. Codes are minted here only (pairing codes are local-only), a fresh one each time the dialog opens.
 */
/** onPaired: a device came in through the dialog (the page reloads its device list) */
export function PhoneAccess(props: { browserUrl?: string; pairMinutes?: number; onApproveApp: () => void; onPaired?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[13px] font-medium">{t("phoneAccess.title")}</div>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Plus className="size-3.5" />
          {t("phoneAccess.add")}
        </Button>
      </div>
      <div className="text-[12px] text-muted-foreground">{t("phoneAccess.desc")}</div>
      {open && <AddDevice {...props} onClose={() => setOpen(false)} />}
    </div>
  );
}

// The validities offered: minutes (0 = until removed) and their label
const VALIDITY = [
  [0, "phoneAccess.validLong"],
  [24 * 60, "phoneAccess.valid1d"],
  [30, "phoneAccess.valid30m"],
] as const;

function AddDevice({
  browserUrl,
  pairMinutes,
  onApproveApp,
  onPaired,
  onClose,
}: {
  browserUrl?: string;
  pairMinutes?: number;
  onApproveApp: () => void;
  onPaired?: () => void;
  onClose: () => void;
}) {
  // Telling when the code was used: the device list is watched while the dialog is open, and a device that wasn't
  // there when it opened is the one that just paired. Without this the QR code stayed up after the phone was in,
  // and nothing said it had worked (user report).
  const [paired, setPaired] = useState<RemoteDevice | null>(null);
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (paired) return;
    let live = true;
    const look = () =>
      api.remoteDevices().then(
        ({ devices }) => {
          if (!live) return;
          if (!known.current) {
            known.current = new Set(devices.map((d) => d.id));
            return;
          }
          const d = devices.find((d) => !d.peer && !known.current!.has(d.id));
          if (d) {
            setPaired(d);
            onPaired?.();
          }
        },
        () => {},
      );
    look();
    const id = setInterval(look, 2000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [paired]);
  const [pair, setPair] = useState<{ code: string; expires: string; qr?: string; appQr?: string; appOnly?: boolean; lanOnly?: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"app" | "browser">("app");
  // How long the device it pairs may stay: 0 = a device like any other; else it's lent and lapses then (auth.MintCodeFor)
  const [ttl, setTtl] = useState(0);
  const [minting, setMinting] = useState(true);
  const mint = (minutes: number, replace?: string) => {
    setMinting(true);
    api
      .remotePairCode({ ttlMinutes: minutes, replace })
      .then(setPair, (e) => setErr(e.message ?? String(e)))
      .finally(() => setMinting(false));
  };
  useEffect(() => mint(0), []);
  // Closing the dialog voids the code it shows at once (user's call), rather than leaving it good for its 5 minutes
  const shown = useRef("");
  useEffect(() => {
    shown.current = pair?.code ?? "";
  }, [pair]);
  useEffect(() => () => void (shown.current && api.dropPairCode(shown.current).catch(() => {})), []);
  // When the code was minted (its validity is said as "5 minutes", not a clock time); an expired one is replaced by
  // itself, so a dialog left open still shows a code that works
  const mintedAt = useRef(Date.now());
  useEffect(() => {
    if (!pair) return;
    mintedAt.current = Date.now();
    const left = new Date(pair.expires).getTime() - Date.now();
    const id = setTimeout(() => mint(ttl, pair.code), Math.max(left, 1000));
    return () => clearTimeout(id);
  }, [pair]);
  const pick = (minutes: number) => {
    if (minutes === ttl) return;
    setTtl(minutes);
    mint(minutes, pair?.code); // a new code for the new validity; the old one is voided
  };
  // With remote access on, qr is the browser's link and appQr the App's; without it qr is the App's and there is no
  // browser tab. Both tabs show the same code (one code, redeemable either way).
  const browser = !!pair && !pair.appOnly && !!browserUrl;
  const qr = tab === "browser" && browser ? pair?.qr : pair?.appQr || pair?.qr;
  const another = () => {
    if (paired) known.current?.add(paired.id);
    setPaired(null);
    mint(ttl); // the code that was just used is gone; a fresh one with the same validity
  };
  if (paired)
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("phoneAccess.add")}</DialogTitle>
          </DialogHeader>
          <div className="flex min-h-48 flex-col items-center justify-center gap-2 text-center">
            <CircleCheck className="size-10 text-ok" />
            <div className="text-[15px] font-medium">{t("phoneAccess.paired", { name: paired.note || paired.label })}</div>
            <div className="text-[12px] text-muted-foreground">
              {paired.temp
                ? t("phoneAccess.pairedUntil", {
                    time: new Date(paired.expires).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }),
                  })
                : t("phoneAccess.pairedLong")}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={another}>
              {t("phoneAccess.another")}
            </Button>
            <Button size="sm" onClick={onClose}>
              {t("phoneAccess.done")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("phoneAccess.add")}</DialogTitle>
          <DialogDescription>{tab === "browser" && browser ? t("phoneAccess.browserHow", { url: browserUrl }) : t("phoneAccess.how")}</DialogDescription>
        </DialogHeader>
        {browser && (
          <div className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1 text-[12px]">
            {(["app", "browser"] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={cn("rounded-sm py-1", tab === k ? "bg-background font-medium shadow-sm" : "text-muted-foreground")}
                onClick={() => setTab(k)}
              >
                {k === "app" ? t("phoneAccess.tabApp") : t("phoneAccess.tabBrowser")}
              </button>
            ))}
          </div>
        )}
        {/* The validity, for lending a device to someone for a while */}
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="text-muted-foreground">{t("phoneAccess.validFor")}</span>
          <div className="flex gap-1 rounded-md bg-muted p-1">
            {VALIDITY.map(([minutes, key]) => (
              <button
                key={minutes}
                type="button"
                className={cn("rounded-sm px-2 py-0.5", ttl === minutes ? "bg-background font-medium shadow-sm" : "text-muted-foreground")}
                onClick={() => pick(minutes)}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </div>
        <div className={cn("flex min-h-48 flex-col items-center justify-center gap-2", minting && pair && "opacity-40")}>
          {err ? (
            <div className="text-[12px] text-bad">{err}</div>
          ) : !pair ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : (
            <>
              {/* White background, black modules (a PNG drawn by the server): scanners want the contrast, so not inverted in dark mode */}
              {qr && <img src={qr} alt={t("remoteSettings.qrAlt")} className="size-52 rounded-sm" />}
              {/* The code as text under the QR code, in both tabs: typed where scanning isn't possible */}
              <div className="font-mono text-[20px] tracking-[.3em]">
                {pair.code.slice(0, 4)} {pair.code.slice(4)}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t("phoneAccess.qrCodeValid", { n: Math.max(1, Math.round((new Date(pair.expires).getTime() - mintedAt.current) / 60000)) })}
                {tab === "browser" && !!pairMinutes && t("remoteSettings.tempMinutes", { n: pairMinutes })}
              </div>
            </>
          )}
        </div>
        {/* No domain, relay or Tailscale: the code only works on this network. Said here, since a phone on mobile data
            otherwise just gets a connection error after scanning */}
        {pair?.lanOnly && tab === "app" && <div className="rounded-md border border-warn/40 px-3 py-2 text-[11px] text-warn">{t("phoneAccess.lanOnly")}</div>}
        {tab === "browser" && browser ? (
          // The App on the domain: the address to type, and its other way in (an 8-digit code approved here)
          <div className="flex items-center justify-between gap-2 border-t pt-2 text-[11px] text-muted-foreground">
            <span className="min-w-0 [overflow-wrap:anywhere]">{t("phoneAccess.appApprove", { url: browserUrl })}</span>
            <Button size="sm" variant="outline" onClick={onApproveApp}>
              {t("remoteSettings.approveApp")}
            </Button>
          </div>
        ) : ttl > 0 ? (
          <div className="text-[11px] text-muted-foreground">
            {t("phoneAccess.lent", { d: t(VALIDITY.find(([m]) => m === ttl)?.[1] ?? "phoneAccess.valid1d") })}
          </div>
        ) : (
          <div className="space-y-1 text-[11px] text-muted-foreground">
            <div>{pairMinutes ? t("phoneAccess.afterTemp", { n: pairMinutes }) : t("phoneAccess.after")}</div>
            <div>{t("phoneAccess.lendHint")}</div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
