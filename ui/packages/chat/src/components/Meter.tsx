import type { ReactNode } from "react";
import { cn } from "../utils";

/**
 * How much of something is used: its name, a note (the amounts, when it resets), the percentage, a bar. Grey until it
 * runs low (`warn` / `bad`: from which percentage), so what needs looking at is the only colour. The context details
 * are made of these, the host's rows there too. A thin bar on purpose: a thick one looks like the effort slider, and
 * as if it could be dragged. The words are small and plain, as in the sidebar's quota (the usage-meter add-on): bigger
 * and bold, they were louder than the same figures there (user report).
 */
export function Meter({
  label,
  note,
  pct,
  warn,
  bad = 90,
  title,
  mark,
  below,
}: {
  label: string;
  note?: ReactNode;
  pct: number;
  warn: number;
  bad?: number;
  title?: string;
  /** A percentage something happens at, marked on the bar; `below` says what */
  mark?: number;
  below?: ReactNode;
}) {
  const low = pct >= bad ? "bad" : pct >= warn ? "warn" : undefined;
  return (
    <div title={title}>
      <div className="flex items-baseline gap-3 text-[12px] leading-4">
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{label}</span>
        {note && <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground tabular-nums">{note}</span>}
        <span className="min-w-8 shrink-0 text-right tabular-nums">{Math.round(pct)}%</span>
      </div>
      <div className="relative mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", low === "bad" ? "bg-bad" : low === "warn" ? "bg-warn" : "bg-foreground/80")}
          // Something used is never an empty bar
          style={{ width: `${Math.min(100, pct > 0 ? Math.max(3, pct) : 0)}%` }}
        />
        {mark !== undefined && mark < 100 && (
          <div
            className="absolute inset-y-0 w-0.5 bg-popover outline outline-popover before:absolute before:inset-0 before:bg-foreground/60"
            style={{ left: `${mark}%` }}
          />
        )}
      </div>
      {below && <div className="mt-1 text-right text-[11px] leading-4 text-muted-foreground tabular-nums">{below}</div>}
    </div>
  );
}
