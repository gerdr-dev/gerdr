import { cn } from "@/lib/utils";
import { imageIconClass, isTintIcon } from "@/lib/iconImage";
import { solidIconColor } from "./AgentGlyph";

/**
 * An icon that is a picture (isImageIcon). One in currentColor (isTintIcon) is drawn like a line icon: muted, in the
 * text colour of where it stands, or in the colour picked. An <img> has no text colour to give it, so its shape cuts a
 * box of that colour; the box is an <svg> because the places that light an icon up (the rail's selected button) do it
 * to `svg`.
 */
export function ImageIcon({ icon, color, className }: { icon: string; color?: string; className?: string }) {
  if (!isTintIcon(icon)) return <img src={icon} alt="" draggable={false} className={cn("shrink-0", imageIconClass(icon), className)} />;
  const mask = `url("${icon}") center / contain no-repeat`;
  const flat = solidIconColor(color);
  return (
    <svg
      aria-hidden
      className={cn("shrink-0", !flat && "text-muted-foreground", className)}
      style={{ background: flat ?? "currentColor", mask, WebkitMask: mask }}
    />
  );
}
