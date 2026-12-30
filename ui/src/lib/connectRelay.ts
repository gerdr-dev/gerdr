import { t } from "@/lib/i18n";

/** Which relay a Gerdr Connect path goes through, for people ("relay:cloudflare", gconnect's Path); "" = direct, or not known */
export function connectRelayName(path: string): string {
  if (path === "relay:server") return t("connectRelay.viaServer");
  if (path === "relay:cloudflare") return t("connectRelay.viaCloudflare");
  if (path === "relay:turn") return t("connectRelay.viaTurn");
  return "";
}
