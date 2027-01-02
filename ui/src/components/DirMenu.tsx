import { useEffect, useState } from "react";
import { ChevronDown, Code2, Copy, ExternalLink, FolderOpen, SquareTerminal } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { focusPane, openFolderPane, openTerminal } from "@/lib/actions";
import { api } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { t } from "@/lib/i18n";
import { IS_MAC } from "@/lib/keys";
import { isNative, nativeOpenPath } from "@/lib/native";
import { cn } from "@/lib/utils";
import { FadeText } from "./FadeText";

type Editor = { id: string; name: string };

const LAST_EDITOR_KEY = "gerdr:lastEditor";

// Kept across menu opens so the list renders immediately on subsequent opens, while still refreshing in the background
// whenever the menu opens (a newly installed IDE shows up without restarting Gerdr).
let cachedEditors: Editor[] | null = null;

function orderEditors(list: Editor[]): Editor[] {
  let last = "";
  try {
    last = localStorage.getItem(LAST_EDITOR_KEY) ?? "";
  } catch {
    // ignore storage errors
  }
  if (!last) return list;
  const idx = list.findIndex((e) => e.id === last);
  if (idx <= 0) return list;
  return [list[idx], ...list.slice(0, idx), ...list.slice(idx + 1)];
}

function useInstalledEditors(enabled: boolean): Editor[] {
  const [editors, setEditors] = useState<Editor[]>(() => (cachedEditors ? orderEditors(cachedEditors) : []));
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api
      .editors()
      .then((res) => {
        cachedEditors = res.editors ?? [];
        if (alive) setEditors(orderEditors(cachedEditors));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled]);
  return editors;
}

/**
 * Menu items for a pane's working directory: Gerdr's own file/terminal panes, Finder/Explorer, any IDEs installed on
 * this computer, and copying the path. `noTerminal`: the menu around it has that item already. Shared by the clickable path in PanePath and the fallback sub-item in ⋯.
 */
export function DirMenuItems({
  dir,
  host,
  paneId,
  active,
  noTerminal,
}: {
  dir: string;
  host?: string;
  paneId?: string;
  active: boolean;
  noTerminal?: boolean;
}) {
  const local = !host;
  const editors = useInstalledEditors(active && local);

  const openEditor = (ed: Editor) => {
    try {
      localStorage.setItem(LAST_EDITOR_KEY, ed.id);
    } catch {
      // ignore
    }
    api.openInEditor(ed.id, dir).catch((e: Error) => toast.error(t("panes.openEditorFailed", { name: ed.name, error: e.message ?? String(e) })));
  };

  return (
    <>
      <DropdownMenuItem
        onClick={() => {
          if (paneId) focusPane(paneId);
          void openFolderPane({ dir }, host);
        }}
      >
        <FolderOpen /> {t("panes.browseFiles")}
      </DropdownMenuItem>
      {paneId && !noTerminal && (
        <DropdownMenuItem
          onClick={() => {
            focusPane(paneId);
            void openTerminal("right");
          }}
        >
          <SquareTerminal /> {t("panes.openTerminalRight")}
        </DropdownMenuItem>
      )}
      {local && isNative() && (
        <DropdownMenuItem onClick={() => nativeOpenPath(dir, undefined, false)}>
          <ExternalLink /> {t(IS_MAC ? "actionsFiles.openFinder" : "actionsFiles.openExplorer")}
        </DropdownMenuItem>
      )}
      {local && editors.length > 0 && (
        <>
          <DropdownMenuSeparator />
          {editors.map((ed) => (
            <DropdownMenuItem key={ed.id} onClick={() => openEditor(ed)}>
              <Code2 /> {t("panes.openInEditor", { name: ed.name })}
            </DropdownMenuItem>
          ))}
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() =>
          copyText(dir).then(
            () => toast.message(t("panes.pathCopied")),
            () => toast.error(t("common.copyFailed")),
          )
        }
      >
        <Copy /> {t("panes.copyPath")}
      </DropdownMenuItem>
    </>
  );
}

/** Inline-expandable directory menu inside ⋯ (same pattern as Switch agent / More so it fits on phones too). */
export function DirMenuSub({ dir, host, paneId }: { dir: string; host?: string; paneId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenuItem onSelect={(e) => (e.preventDefault(), setOpen((v) => !v))}>
        <FolderOpen /> {t("panes.openDir")}
        <ChevronDown className={cn("ml-auto transition-transform", open && "rotate-180")} />
      </DropdownMenuItem>
      {open && (
        <div className="ml-3 border-l pl-1">
          {/* The ⋯ menu has the terminal under 更多窗口操作, beside the browser */}
          <DirMenuItems dir={dir} host={host} paneId={paneId} active={open} noTerminal />
        </div>
      )}
    </>
  );
}

/**
 * Clickable directory path inside PanePath. Renders a <button> directly (via asChild) so index.css marks it no-drag
 * while the quiet stretch beside it keeps dragging the window, and PanePath's width measurement sees it as shrinkable.
 */
export function DirPathTrigger({ dir, host, paneId, title }: { dir: string; host?: string; paneId?: string; title?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={title ?? dir}
          onPointerDown={(e) => e.stopPropagation()}
          className={cn(
            "flex min-w-0 items-center gap-0.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-accent hover:text-foreground",
            open && "bg-accent text-foreground",
          )}
        >
          <FadeText start className="min-w-0">
            {dir}
          </FadeText>
          <ChevronDown className="size-3 shrink-0 opacity-50" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" onCloseAutoFocus={(e) => e.preventDefault()}>
        <DirMenuItems dir={dir} host={host} paneId={paneId} active={open} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
