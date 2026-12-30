import { Volume2, VolumeX } from "lucide-react";
import { toast } from "sonner";
import { api, type BrowserTab } from "@/lib/api";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * A speaker for pages playing sound, a click mutes them all or gives the sound back; nothing when they are quiet. On a
 * minimized browser's chip (every page of it: one out of sight can be the one heard) and in the page list (one page).
 * A span, as it sits inside a button or a menu item, and its presses stay its own: no drag, no pick, no restore.
 */
export function PageSound({ pages, className }: { pages: BrowserTab[]; className?: string }) {
  const loud = pages.filter((p) => !p.gone && (p.audible || p.muted));
  if (!loud.length) return null;
  const muted = loud.every((p) => p.muted);
  const Icon = muted ? VolumeX : Volume2;
  const own = (e: React.SyntheticEvent) => e.stopPropagation();
  const toggle = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    for (const p of loud) if (!!p.muted === muted) api.browserMute(p.tab, !muted).catch((err) => toast.error((err as Error).message));
  };
  const label = t(muted ? "browser.unmute" : "browser.mute");
  return (
    <span
      role="button"
      tabIndex={0}
      title={label}
      aria-label={label}
      onPointerDown={own}
      onPointerUp={own}
      onClick={toggle}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && toggle(e)}
      className={cn("-my-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-muted", className)}
    >
      <Icon className={cn("size-3.5", muted ? "text-muted-foreground" : "text-brand")} />
    </span>
  );
}
