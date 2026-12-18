import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, FileText, FolderOpen, Link2, MoreHorizontal, Trash2, Type } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, type ArtifactItem } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { t } from "@/lib/i18n";
import { IS_MAC } from "@/lib/keys";
import { isNative, nativeOpenPath, nativeOpenURL } from "@/lib/native";
import { cn } from "@/lib/utils";

/**
 * The records of an artifacts folder (docs/dev/ARTIFACTS.md): what the work left that isn't a file here — a PR, a
 * place on this computer, a line of text, the PRD / designs a task is based on, a file in the folder worth finding
 * first. One list, newest first, every kind drawn the same way (a separate "pinned" strip of chips was one concept too
 * many). An outdated one is deleted (or replaced in place by its newer version): the list shows only what holds now.
 */
export function Records({
  items,
  by,
  host,
  onChanged,
  onOpenFile,
  onBrowse,
  adding,
  onAdding,
}: {
  /** The form for a new record is open: it is started from the folder's "+" menu, not a button of its own here */
  adding: boolean;
  onAdding: (on: boolean) => void;
  items: ArtifactItem[];
  by: { session: string } | { dir: string };
  host?: string;
  onChanged: () => void;
  onOpenFile: (rel: string) => void;
  onBrowse: (path: string) => void;
}) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");
  const live = [...items].reverse(); // newest first
  const remove = (it: ArtifactItem) =>
    api
      .removeArtifacts(by, [it.id], host)
      .then(onChanged)
      .catch((e) => toast.error(e.message));
  if (!items.length && !adding) return null;
  const shown = open || adding;
  return (
    // A group at the top of the tree, drawn like one of its folders: the chevron on the tree's 16px line, each record a
    // one-line row one level in, its icon on the tree's icon column for that depth. One line each so the group stays
    // short; the whole value is in its tooltip and the copy button.
    <div className="border-b py-1">
      <button
        type="button"
        onClick={() => {
          localStorage.setItem(OPEN_KEY, shown ? "0" : "1");
          setOpen(!shown);
        }}
        className="flex w-full cursor-default items-center gap-1.5 py-[3px] pr-3 pl-3 text-left text-[13px] text-muted-foreground hover:bg-accent/60"
      >
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          {shown ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </span>
        <span>{t("folder.records")}</span>
        {!!items.length && <span className="text-[11px] tabular-nums">{items.length}</span>}
      </button>
      {adding && (
        <div className="px-3 py-1">
          <AddRecord by={by} host={host} onDone={() => (onAdding(false), onChanged())} />
        </div>
      )}
      {shown && live.map((it) => <Row key={it.id} it={it} host={host} onBrowse={onBrowse} onOpenFile={onOpenFile} onRemove={() => remove(it)} />)}
    </div>
  );
}

const OPEN_KEY = "gerdr.folder.records.open";

function Row({
  it,
  host,
  onBrowse,
  onOpenFile,
  onRemove,
}: {
  it: ArtifactItem;
  host?: string;
  onBrowse: (path: string) => void;
  onOpenFile: (rel: string) => void;
  onRemove?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const Icon = it.kind === "link" ? Link2 : it.kind === "path" ? FolderOpen : it.kind === "file" ? FileText : Type;
  const value = it.url ?? it.path ?? it.text ?? "";
  const copy = () => {
    copyText(value).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => toast.error(t("common.copyFailed")),
    );
  };
  const open = () => {
    if (it.kind === "link") {
      if (isNative()) nativeOpenURL(it.url!);
      else window.open(it.url, "_blank", "noopener");
    } else if (it.kind === "path") onBrowse(it.path!);
    else if (it.kind === "file") onOpenFile(it.path!);
  };
  return (
    <div
      className="group flex cursor-default items-center gap-1.5 py-[3px] pr-3 text-[13px] hover:bg-accent/60"
      style={{ paddingLeft: 12 + 14 + 14 + 6 }} // one level in, as a file in an open folder of the tree
      title={`${it.label ? it.label + "\n" : ""}${value}\n${when(it.at)}`}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <button type="button" onClick={it.kind === "text" ? copy : open} className="flex min-w-0 flex-1 cursor-default items-baseline gap-2 text-left">
        {it.kind === "text" ? (
          <>
            {it.label && <span className="shrink-0">{it.label}</span>}
            <span className={cn("min-w-0 truncate", it.label && "text-[12px] text-muted-foreground")}>{it.text}</span>
          </>
        ) : (
          <>
            {it.label && <span className="max-w-[60%] shrink-0 truncate">{it.label}</span>}
            <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
              {it.kind === "link" ? shortURL(value) : value.replace(/^\/(?:Users|home)\/[^/]+/, "~")}
            </span>
          </>
        )}
      </button>
      <div className="flex shrink-0 items-center opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
        <button type="button" title={t("folder.copy")} onClick={copy} className="flex size-5 items-center justify-center rounded-sm hover:bg-accent">
          {copied ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
        </button>
        {(it.kind === "link" || (it.kind === "path" && isNative() && !host) || onRemove) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="flex size-5 items-center justify-center rounded-sm hover:bg-accent">
                <MoreHorizontal className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
              {it.kind === "link" && (
                <DropdownMenuItem onClick={open}>
                  <ExternalLink /> {it.url && shortURL(it.url)}
                </DropdownMenuItem>
              )}
              {it.kind === "path" && (
                <DropdownMenuItem onClick={() => onBrowse(it.path!)}>
                  <FolderOpen /> {t("folder.browse")}
                </DropdownMenuItem>
              )}
              {it.kind === "path" && isNative() && !host && (
                <DropdownMenuItem onClick={() => nativeOpenPath(it.path!, undefined, true)}>
                  <FolderOpen /> {IS_MAC ? t("folder.reveal") : t("folder.revealOther")}
                </DropdownMenuItem>
              )}
              {onRemove && (
                <DropdownMenuItem variant="destructive" onClick={onRemove}>
                  <Trash2 /> {t("folder.remove")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}

function AddRecord({ by, host, onDone }: { by: { session: string } | { dir: string }; host?: string; onDone: () => void }) {
  const [kind, setKind] = useState<"link" | "path" | "text">("link");
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const save = () => {
    if (!value.trim() || busy) return;
    setBusy(true);
    const v = value.trim();
    api
      .recordArtifact(by, { kind, label: label.trim() || undefined, ...(kind === "link" ? { url: v } : kind === "path" ? { path: v } : { text: v }) }, host)
      .then(onDone)
      .catch((e) => toast.error(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="mb-2 flex flex-col gap-1.5 rounded-md border bg-muted/30 p-2">
      <div className="flex gap-1">
        {(["link", "path", "text"] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={cn("rounded-sm px-2 py-0.5 text-[12px] text-muted-foreground hover:bg-accent", kind === k && "bg-accent text-foreground")}
          >
            {t(`folder.kind.${k}`)}
          </button>
        ))}
      </div>
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder={t(`folder.valuePh.${kind}`)}
        className="h-7 rounded-sm border bg-background px-2 text-[12px] outline-none focus:border-brand"
      />
      <input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder={t("folder.labelPh")}
        className="h-7 rounded-sm border bg-background px-2 text-[12px] outline-none focus:border-brand"
      />
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]" onClick={onDone}>
          {t("folder.cancel")}
        </Button>
        <Button size="sm" className="h-6 px-2 text-[12px]" disabled={!value.trim() || busy} onClick={save}>
          {t("folder.save")}
        </Button>
      </div>
    </div>
  );
}

function shortURL(u: string) {
  try {
    const x = new URL(u);
    return x.host + x.pathname.replace(/\/$/, "");
  } catch {
    return u;
  }
}

function when(at: number) {
  const d = new Date(at);
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return d.toDateString() === now.toDateString() ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${d.getMonth() + 1}/${d.getDate()}`;
}
