import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { AgentInfo, SessionSummary } from "@/lib/types";
import { slots } from "@/lib/addons";
import { isImageIcon } from "@/lib/iconImage";
import { AgentGlyph, NATIVE_GLYPH, autoGlyph } from "./AgentGlyph";
import { AgentLogo } from "./AgentLogo";
import { ImageIcon } from "./ImageIcon";
import { FitSprite } from "./AddonSlot";

/** AgentDef.icon prefix for a sprite: "sprite:addon:id". */
export const SPRITE = "sprite:";

/** Engine → its logo (LOGOS key), what its roles show by default. */
const ENGINE_LOGO: Record<string, string> = { claude: "claude", codex: "codex", agy: "antigravity" };

// An agent's icon: the glyph, logo or sprite (an add-on's picture, g.slot("sprite"), standing still) its role picked, or the
// picture file its add-on ships
// (Settings → Agent); else the vendor logo for Claude Code / Codex / Antigravity and their variants (AgentLogo); else a built-in abstract glyph — fixed for
// Gerdr Agent, picked from the id for everything else, so two Native roles don't look the same.
export function AgentIcon({ agent: id, info: remote, className }: { agent: string; info?: AgentInfo; className?: string }) {
  const local = useStore((s) => s.agents.find((a) => a.id === id));
  const info = remote ?? local;
  // An entry with neither only takes one of an add-on's off the list. config first: it changes the moment the role is saved, and an older backend doesn't pass `icon` through
  const def = useStore((s) => (remote ? undefined : s.config.agents?.find((a) => a.id === id && (!!a.base || !!a.command))));
  const icon = def ? def.icon : info?.icon;
  const color = def ? def.color : info?.color;
  const agent = info?.base || id;
  useStore((s) => s.addonVersion);
  // "sprite:<key>": drawn while its add-on is loaded; without it (disabled, removed, not loaded yet) the default below
  const sprite = icon?.startsWith(SPRITE) ? slots.sprite.find((r) => r.key === icon.slice(SPRITE.length)) : undefined;
  if (sprite) return <FitSprite reg={sprite} className={className} />;
  if (isImageIcon(icon)) return <ImageIcon icon={icon!} color={color} className={cn("text-foreground", className)} />;
  // The hub supplies a fallback glyph for the unconfigured local agy preset. Only a user's choice overrides the logo.
  if (icon && !icon.startsWith(SPRITE) && (agent !== "agy" || def || remote)) return <AgentGlyph name={icon} color={color} className={className} />;
  if (ENGINE_LOGO[agent]) return <EngineIcon agent={agent} className={className} />;
  return <AgentGlyph name={id === "native" ? NATIVE_GLYPH : autoGlyph(id)} color={color} className={className} />;
}

// Engine cards and the default icon preview are independent of any role's custom icon.
export function EngineIcon({ agent, className }: { agent: string; className?: string }) {
  const logo = ENGINE_LOGO[agent];
  if (logo) return <AgentLogo name={logo} className={className} />;
  return <AgentGlyph name={agent === "native" ? NATIVE_GLYPH : autoGlyph(agent)} className={className} />;
}

/**
 * What a session's dot shows: its own status, or "background" when the turn is over (or not started) but tasks it
 * sent to the background are still running, so the agent isn't really done yet.
 */
export function dotStatus(s?: Pick<SessionSummary, "status" | "tasks">): string | undefined {
  if (!s) return undefined;
  if (s.status === "idle" && s.tasks?.some((t) => t.status === "running")) return "background";
  return s.status;
}

/** Which dot wins when several sessions share one (a tab, a workspace): lower is more urgent, 9 shows nothing. */
export function dotRank(status: string | undefined, unread: boolean): number {
  return status === "waiting" ? 0 : status === "error" ? 1 : status === "running" ? 2 : unread ? 3 : status === "background" ? 4 : 9;
}

export function StatusDot({ status, unread, className }: { status?: string; unread?: boolean; className?: string }) {
  const c =
    status === "waiting"
      ? "bg-bad animate-pulse"
      : status === "running"
        ? "bg-warn animate-pulse"
        : status === "error"
          ? "bg-bad"
          : unread
            ? "bg-ok"
            : status === "background"
              ? "bg-muted-foreground"
              : status === "starting"
                ? "bg-muted-foreground/50"
                : "bg-transparent";
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", c, className)} />;
}
