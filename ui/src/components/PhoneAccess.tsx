import { Loader2, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Settings → Remote access, first: adding a device, the one place a pairing code is handed out. The Gerdr App scans a
 * code that needs no domain (it comes in on the peer port and pins its certificate: docs/dev/MULTIHOST.md "Phones
 * without a domain"); with remote access on, a browser's way in (its QR / address + code) sits in a second tab of the
 * same dialog. There used to be a separate "Add device" by the paired devices doing the browser half: two buttons
 * for one thing. Codes are minted here only (pairing codes are local-only), a fresh one each time the dialog opens.
 */
export function PhoneAccess(props: { browserUrl?: string; pairMinutes?: number; onApproveApp: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[13px] font-medium">{t("phoneAccess.title")}</div>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Smartphone className="size-3.5" />
          {t("phoneAccess.add")}
        </Button>
      </div>
      <div className="text-[12px] text-muted-foreground">{t("phoneAccess.desc")}</div>
      {open && <AddDevice {...props} onClose={() => setOpen(false)} />}
    </div>
  );
}

function AddDevice({
  browserUrl,
  pairMinutes,
  onApproveApp,
  onClose,
}: {
  browserUrl?: string;
  pairMinutes?: number;
  onApproveApp: () => void;
  onClose: () => void;
}) {
  const [pair, setPair] = useState<{ code: string; expires: string; qr?: string; appQr?: string; appOnly?: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"app" | "browser">("app");
  useEffect(() => {
    api.remotePairCode().then(setPair, (e) => setErr(e.message ?? String(e)));
  }, []);
  // With remote access on, qr is the browser's link and appQr the App's; without it qr is the App's and there is no
  // browser tab. Both tabs show the same code (one code, redeemable either way).
  const browser = !!pair && !pair.appOnly && !!browserUrl;
  const qr = tab === "browser" && browser ? pair?.qr : pair?.appQr || pair?.qr;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("phoneAccess.add")}</DialogTitle>
          <DialogDescription>{tab === "browser" && browser ? t("remoteSettings.scan", { url: browserUrl }) : t("phoneAccess.how")}</DialogDescription>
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
        <div className="flex min-h-48 flex-col items-center justify-center gap-2">
          {err ? (
            <div className="text-[12px] text-bad">{err}</div>
          ) : !pair ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : (
            <>
              {/* White background, black modules (a PNG drawn by the server): scanners want the contrast, so not inverted in dark mode */}
              {qr && <img src={qr} alt={t("remoteSettings.qrAlt")} className="size-52 rounded-sm" />}
              {tab === "browser" && (
                <div className="font-mono text-[20px] tracking-[.3em]">
                  {pair.code.slice(0, 4)} {pair.code.slice(4)}
                </div>
              )}
              <div className="text-[11px] text-muted-foreground">
                {t("remoteSettings.codeValid", { time: new Date(pair.expires).toLocaleTimeString() })}
                {tab === "browser" && !!pairMinutes && t("remoteSettings.tempMinutes", { n: pairMinutes })}
              </div>
            </>
          )}
        </div>
        {tab === "browser" && browser ? (
          // The App on the domain: the address to type, and its other way in (an 8-digit code approved here)
          <div className="flex items-center justify-between gap-2 border-t pt-2 text-[11px] text-muted-foreground">
            <span className="min-w-0 break-all">{t("remoteSettings.appHint", { url: browserUrl })}</span>
            <Button size="sm" variant="outline" onClick={onApproveApp}>
              {t("remoteSettings.approveApp")}
            </Button>
          </div>
        ) : (
          <div className="text-[11px] text-muted-foreground">{pairMinutes ? t("phoneAccess.afterTemp", { n: pairMinutes }) : t("phoneAccess.after")}</div>
        )}
      </DialogContent>
    </Dialog>
  );
}
