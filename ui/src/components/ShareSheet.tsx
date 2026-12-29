import { FileText, Pencil, Plus, Type } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { basename } from "@/lib/actions";
import { focusedLeaf } from "@/lib/actions/shared";
import { currentView } from "@/lib/actions/views";
import { fmtSize } from "@/lib/fmtSize";
import { t } from "@/lib/i18n";
import { draftOnScreen, putShare, shareDone, type ShareTo } from "@/lib/share";
import { closeDialog, codeShown, get, useDialogOf } from "@/lib/store";
import { when } from "@/lib/when";
import { AgentIcon } from "./AgentIcon";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "./ui/sheet";

const RECENT = 20;

/** Which conversation the files another app shared are for (lib/share.ts). Closing it without a pick drops them. */
export function ShareSheet() {
  const { open, d } = useDialogOf("share");
  // Taken as it opens, not followed: a list that reorders under the finger gets the wrong conversation picked
  const { here, blank, current, recent } = useMemo(() => {
    const all = get().sessions;
    const cur = currentView().session();
    const here = open ? draftOnScreen() : undefined;
    return {
      here,
      // It is Code's new-conversation page: that is the new conversation, no second row for one
      blank: !!here && codeShown() && focusedLeaf(get().layout)?.id === here,
      current: cur ? all[cur] : undefined,
      // Not the helpers an agent started (parent), nor what nobody has said a word in yet (no title: a panel's
      // assistant standing by)
      recent: Object.values(all)
        .filter((s) => !s.parent && s.title && s.id !== cur)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, RECENT),
    };
  }, [open, d]);
  if (!d) return null;
  const { share } = d;
  const pick = (to: ShareTo) => {
    closeDialog();
    void putShare(share, to);
  };
  const row = (key: string, to: ShareTo, icon: ReactNode, title: string, note?: string) => (
    <button key={key} onClick={() => pick(to)} className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-1 text-left hover:bg-accent active:bg-accent">
      {icon}
      <span className="min-w-0 flex-1 truncate text-[14px]">{title}</span>
      {note && <span className="shrink-0 text-[12px] text-muted-foreground">{note}</span>}
    </button>
  );
  const icon = "size-4 shrink-0 text-muted-foreground";
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (o) return;
        closeDialog();
        shareDone(share);
      }}
    >
      <SheetContent
        side="bottom"
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="mx-auto max-h-[75dvh] max-w-lg gap-0 rounded-t-xl px-4 pt-4 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        <SheetTitle className="px-1 text-[15px]">{t("share.title")}</SheetTitle>
        <SheetDescription className="px-1 pt-1 text-[12px]">{t("share.to", { server: share.server || location.host })}</SheetDescription>
        <div className="mt-3 max-h-28 shrink-0 overflow-y-auto rounded-md bg-muted px-2.5 py-1">
          {share.items.map((f) => (
            <div key={f.id} className="flex items-center gap-2 py-1 text-[13px]">
              <FileText className={icon} />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {f.size >= 0 && <span className="shrink-0 text-[12px] text-muted-foreground">{fmtSize(f.size)}</span>}
            </div>
          ))}
          {share.text && (
            <div className="flex items-center gap-2 py-1 text-[13px]">
              <Type className={icon} />
              <span className="min-w-0 flex-1 truncate">{share.text}</span>
            </div>
          )}
        </div>
        <div className="mt-2 min-h-0 overflow-y-auto">
          {here && !blank && row("here", { pane: here }, <Pencil className={icon} />, t("share.here"), t("share.current"))}
          {current &&
            row(
              current.id,
              { session: current.id },
              <AgentIcon agent={current.agent} className="size-4 shrink-0" />,
              current.title || basename(current.cwd),
              t("share.current"),
            )}
          {row("new", blank && here ? { pane: here } : "new", <Plus className={icon} />, t("share.new"), blank ? t("share.current") : undefined)}
          {recent.length > 0 && <div className="px-1 pt-2 pb-1 text-[12px] text-muted-foreground">{t("share.recent")}</div>}
          {recent.map((s) =>
            row(s.id, { session: s.id }, <AgentIcon agent={s.agent} className="size-4 shrink-0" />, s.title || basename(s.cwd), when(s.updatedAt)),
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
