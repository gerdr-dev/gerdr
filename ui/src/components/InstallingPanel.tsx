import { useState } from "react";
import { LoaderCircle, RefreshCw, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, type InstallingPanel } from "@/lib/api";
import { t } from "@/lib/i18n";
import { panelsChanged } from "@/lib/panels";
import { cn } from "@/lib/utils";

/**
 * A panel Gerdr comes with, while it installs in the background (server defaultpanels.go): spinning at the place its
 * button will be, so a new user sees it coming. One that couldn't be downloaded: click to try again (it also tries by
 * itself every half hour), or do without it.
 */
function useInstalling(p: InstallingPanel) {
  const [asked, setAsked] = useState(false); // spins from the click, before the server says so
  const send = (skip: boolean) => {
    setAsked(true);
    api
      .defaultPanel(p.key, skip)
      .catch((e) => toast.error(e.message))
      .finally(() => {
        panelsChanged();
        setTimeout(() => setAsked(false), 1000); // the list with its new state is here by then
      });
  };
  const failed = !!p.error && !asked;
  return {
    failed,
    label: t(failed ? "installingPanel.failed" : "installingPanel.busy", { name: p.title }),
    click: () => (failed ? send(false) : toast.info(t("installingPanel.busy", { name: p.title }), { description: t("installingPanel.busyHint") })),
    skip: () => send(true),
  };
}

function State({ failed, className }: { failed: boolean; className: string }) {
  return failed ? <TriangleAlert className={cn(className, "text-warn")} /> : <LoaderCircle className={cn(className, "animate-spin")} />;
}

/** On the rail, or in the phone drawer's row. */
export function InstallingPanelButton({ p, className, size }: { p: InstallingPanel; className: string; size: "rail" | "row" }) {
  const { failed, label, click, skip } = useInstalling(p);
  return (
    <ContextMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <ContextMenuTrigger asChild disabled={!failed}>
            <button aria-label={label} aria-busy={!failed} className={className} onClick={click}>
              <State failed={failed} className={size === "rail" ? "size-4" : "size-3.5"} />
            </button>
          </ContextMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side={size === "rail" ? "right" : "bottom"} className="max-w-72">
          {label}
          {failed && <div className="line-clamp-3 break-words opacity-70">{p.error}</div>}
        </TooltipContent>
      </Tooltip>
      <ContextMenuContent collisionPadding={8}>
        <ContextMenuItem onClick={click}>
          <RefreshCw /> {t("common.retry")}
        </ContextMenuItem>
        <ContextMenuItem onClick={skip}>
          <X /> {t("installingPanel.skip")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** In a list of panels: the project menu, Settings → Projects & panels. */
export function InstallingPanelRow({ p, className }: { p: InstallingPanel; className?: string }) {
  const { failed, label, click, skip } = useInstalling(p);
  return (
    <div className={cn("flex w-full items-center gap-2 text-[13px] text-muted-foreground", className)}>
      <button className="flex min-w-0 flex-1 items-center gap-2 text-left" title={p.error} onClick={click}>
        <State failed={failed} className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
      {failed && (
        <button aria-label={t("installingPanel.skip")} title={t("installingPanel.skip")} className="shrink-0 hover:text-foreground" onClick={skip}>
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
