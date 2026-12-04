import { Loader2, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";

/**
 * Settings → Remote access, first: a phone with the Gerdr App, by scanning a code. Needs no domain, no certificate and
 * no remote access: the App comes in on the peer port and pins its certificate (docs/dev/MULTIHOST.md "Phones without
 * a domain"). The code is minted here only (pairing codes are local-only), a fresh one each time the dialog opens.
 */
export function PhoneAccess() {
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
      {open && <PhoneQR onClose={() => setOpen(false)} />}
    </div>
  );
}

function PhoneQR({ onClose }: { onClose: () => void }) {
  const [pair, setPair] = useState<{ code: string; expires: string; qr?: string; appQr?: string } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api.remotePairCode().then(setPair, (e) => setErr(e.message ?? String(e)));
  }, []);
  // With remote access on, qr is the browser's link and appQr the App's; without it qr is the App's
  const qr = pair?.appQr || pair?.qr;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("phoneAccess.add")}</DialogTitle>
          <DialogDescription>{t("phoneAccess.how")}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-48 flex-col items-center justify-center gap-2">
          {err ? (
            <div className="text-[12px] text-bad">{err}</div>
          ) : !pair ? (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          ) : (
            <>
              {/* White background, black modules (a PNG drawn by the server): scanners want the contrast, so not inverted in dark mode */}
              {qr && <img src={qr} alt={t("remoteSettings.qrAlt")} className="size-52 rounded-sm" />}
              <div className="text-[11px] text-muted-foreground">{t("remoteSettings.codeValid", { time: new Date(pair.expires).toLocaleTimeString() })}</div>
            </>
          )}
        </div>
        <div className="text-[11px] text-muted-foreground">{t("phoneAccess.after")}</div>
      </DialogContent>
    </Dialog>
  );
}
