import { Check, ChevronDown, Plus, ChevronRight, Copy, ExternalLink, FileText, FolderOpen, Link2, Trash2, Type } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, type ArtifactItem } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { t } from "@/lib/i18n";
import { IS_MAC } from "@/lib/keys";
import { isNative, nativeOpenPath, nativeOpenURL } from "@/lib/native";
import { cn } from "@/lib/utils";
import { when } from "@/lib/when";

/**
 * The records of an artifacts folder (docs/dev/ARTIFACTS.md): what the work left that isn't a file here — a PR, a
 * place on this computer, a line of text, the PRD / designs a task is based on, a file in the folder worth finding
 * first. One list, newest first, every kind drawn the same way (a separate "pinned" strip of chips was one concept too
 * many). An outdated one is deleted (or replaced by its newer version): the list shows only what holds now.
 *
 * A long task keeps dozens that all still hold, and all of them in the list pushed the files out of sight (34 in one
 * task, 2026-12-31): the newest FEW show, the rest behind a row, by day once unfolded. Not by kind: nearly all are links.
 */
export function Records({
  items,
  by,
  host,
  onChanged,
  selected,
  onSelect,
}: {
  /** The record shown in full on the right (Folder's RecordDetail); a click on a row picks it */
  selected?: string;
  onSelect: (id: string) => void;
  items: ArtifactItem[];
  by: { session: string } | { dir: string };
  host?: string;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  // Newest first by time, not by place in the file: a newer version takes its old one's place there
  const live = [...items].reverse().sort((a, b) => b.at - a.at);
  const long = live.length > FEW;
  // The one shown on the right keeps its row, however old
  const rows = long && !all ? live.filter((it, i) => i < FEW || it.id === selected) : live;
  const shown = open && items.length > 0;
  return (
    // A group at the top of the tree, its chevron on the tree's 16px line. A record's icon stands under that chevron and
    // its title under the group's, not one level in as a file in a folder: the column is narrow and the titles need the
    // width (the person, 2026-12-31). One line each; the whole title and value are in its tooltip.
    <div className="border-b py-1">
      {/* Always there (even with no records), so its "+" is: a new record is written in a bubble off it, not a form
          that pushed the list down */}
      <div className="group/rec flex items-center pr-3 hover:bg-accent/60">
        <button
          type="button"
          onClick={() => {
            localStorage.setItem(OPEN_KEY, open ? "0" : "1");
            setOpen(!open);
          }}
          className="flex min-w-0 flex-1 cursor-default items-center gap-1.5 py-[3px] pl-3 text-left text-[13px] text-muted-foreground"
        >
          <span className="flex size-3.5 shrink-0 items-center justify-center">
            {shown ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </span>
          <span>{t("folder.records")}</span>
          {!!items.length && <span className="text-[11px] tabular-nums">{items.length}</span>}
        </button>
        <Popover open={adding} onOpenChange={setAdding}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title={t("folder.addRecord")}
              className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              <Plus className="size-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" side="right" className="w-80 p-2">
            <AddRecord
              by={by}
              host={host}
              onDone={(saved) => {
                setAdding(false);
                if (!saved) return;
                if (!open) (localStorage.setItem(OPEN_KEY, "1"), setOpen(true));
                onChanged();
              }}
            />
          </PopoverContent>
        </Popover>
      </div>
      {shown &&
        rows.map((it, i) => {
          const day = long && all ? dayOf(it.at) : "";
          return (
            <div key={it.id}>
              {day && (i === 0 || day !== dayOf(rows[i - 1].at)) && (
                <div className="pt-1.5 pb-0.5 pl-8 text-[11px] text-muted-foreground tabular-nums">{day}</div>
              )}
              <Row it={it} on={it.id === selected} onPick={() => onSelect(it.id)} />
            </div>
          );
        })}
      {shown && long && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="flex w-full cursor-default py-[3px] pr-3 pl-8 text-left text-[12px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
        >
          {all ? t("folder.fewerRecords") : t("folder.moreRecords", { n: live.length - rows.length })}
        </button>
      )}
    </div>
  );
}

const OPEN_KEY = "gerdr.folder.records.open";
/** How many records show before the rest fold away. */
const FEW = 8;

// By the day's start: just past midnight, last night's records would each be "20 minutes ago" instead of yesterday
const dayOf = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? t("folder.today") : when(new Date(at).setHours(0, 0, 0, 0)));

const openURL = (url: string) => void (isNative() ? nativeOpenURL(url) : window.open(url, "_blank", "noopener"));

/** One line of the group: what it is, to pick it, and a link's way out; everything else (the value, copy, delete) is RecordDetail's. */
function Row({ it, on, onPick }: { it: ArtifactItem; on: boolean; onPick: () => void }) {
  const Icon = iconOf(it);
  const value = it.url ?? it.path ?? it.text ?? "";
  const title = it.label || (it.kind === "link" ? shortURL(value) : it.kind === "text" ? value : value.replace(/^\/(?:Users|home)\/[^/]+/, "~"));
  const open = (e: MouseEvent) => (e.stopPropagation(), openURL(it.url!));
  return (
    <div
      onClick={onPick}
      title={it.label && value ? `${it.label}\n${value}` : value || title}
      className={cn("group/row flex cursor-default items-center gap-1.5 py-[3px] pr-3 pl-3 text-[13px] hover:bg-accent/60", on && "bg-accent text-foreground")}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {/* Takes no width until the row is hovered (always there where nothing hovers); no taller than the text's line */}
      {it.kind === "link" && (
        <button
          type="button"
          title={t("folder.openLink")}
          aria-label={t("folder.openLink")}
          onClick={open}
          className="-my-0.5 hidden size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground group-hover/row:flex hover:bg-accent hover:text-foreground [@media(hover:none)]:flex"
        >
          <ExternalLink className="size-3.5" />
        </button>
      )}
    </div>
  );
}

const iconOf = (it: ArtifactItem) => (it.kind === "link" ? Link2 : it.kind === "path" ? FolderOpen : it.kind === "file" ? FileText : Type);

/** A record in full, on the right of the folder where a file would show: its label, the whole value, when, and what can be done with it. */
export function RecordDetail({
  it,
  by,
  host,
  onChanged,
  onBrowse,
  onOpenFile,
  onRemove,
}: {
  it: ArtifactItem;
  by: { session: string } | { dir: string };
  host?: string;
  onChanged: () => void;
  onBrowse: (path: string) => void;
  onOpenFile: (rel: string) => void;
  onRemove: () => void;
}) {
  const field = it.kind === "link" ? "url" : "path";
  // Said, then the field goes back to what was saved (EditField puts it back when the save fails)
  const refuse = (why: string) => (toast.message(why), Promise.reject(new Error(why)));
  const save = (patch: { label?: string; url?: string; path?: string; text?: string }) =>
    api.editArtifact(by, it.id, patch, host).then(onChanged, (e) => {
      toast.error(e.message);
      throw e;
    });
  const [copied, setCopied] = useState(false);
  const Icon = iconOf(it);
  const value = it.url ?? it.path ?? it.text ?? "";
  const copy = () =>
    copyText(value).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => toast.error(t("common.copyFailed")),
    );
  const btn = "mr-1 h-6 gap-1 px-2 text-[12px] [&_svg]:size-3.5!";
  // Folder.tsx's Tool. The "!" because the Button's own `[&_svg:not([class*='size-'])]:size-4` outranks a plain
  // `[&_svg]:size-3.5`, and the icons came out 16px beside the pane bar's 14px ones (user report)
  const sq = "size-7 shrink-0 [&_svg]:size-3.5!";
  return (
    // Laid out as a Markdown file is (MdFile + MarkdownEditor): the same bar on top, the text at the editor's size, no
    // boxes; but from the bar's 16px edge, not the editor's 56px (that room is for its block handles, which a record
    // hasn't: it read as a blank strip) — the label its first line in bold, the value the body, both edited where they are
    <div className="flex min-h-full flex-col">
      {/* 35px: MdFile's bar (its mode switch sets that height), so switching between a file and a record nothing jumps */}
      {/* Right edge as the folder's toolbar above (px-3, 28px square buttons, gap-0.5): copy and delete stand right
          under its "+" and reveal */}
      <div className="sticky top-0 z-20 flex h-[35px] shrink-0 items-center gap-0.5 border-b bg-background pr-3 pl-4 text-[12px] text-muted-foreground">
        <Icon className="mr-1.5 size-3.5 shrink-0" />
        <span className="shrink-0">{t(`folder.kind.${it.kind === "file" ? "path" : it.kind}`)}</span>
        <span className="ml-1.5 min-w-0 truncate tabular-nums">· {stamp(it.at)}</span>
        <div className="flex-1" />
        {it.kind === "link" && (
          <Button size="sm" variant="ghost" className={btn} onClick={() => openURL(it.url!)}>
            <ExternalLink /> {t("folder.openLink")}
          </Button>
        )}
        {it.kind === "file" && (
          <Button size="sm" variant="ghost" className={btn} onClick={() => onOpenFile(it.path!)}>
            <FileText /> {t("folder.openFile")}
          </Button>
        )}
        {it.kind === "path" && (
          <Button size="sm" variant="ghost" className={btn} onClick={() => onBrowse(it.path!)}>
            <FolderOpen /> {t("folder.browse")}
          </Button>
        )}
        {it.kind === "path" && isNative() && !host && (
          <Button size="sm" variant="ghost" className={btn} onClick={() => nativeOpenPath(it.path!, undefined, true)}>
            <FolderOpen /> {IS_MAC ? t("folder.reveal") : t("folder.revealOther")}
          </Button>
        )}
        {/* Copies the value (the text, the link, the path), not the label: the tooltip says which */}
        <Button variant="ghost" size="icon" className={sq} title={t(`folder.copy.${it.kind === "file" ? "path" : it.kind}`)} onClick={copy}>
          {copied ? <Check className="text-ok" /> : <Copy />}
        </Button>
        <Button variant="ghost" size="icon" className={cn(sq, "hover:text-bad")} title={t("folder.remove")} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      <div className="flex w-full max-w-[860px] flex-col px-4 py-4 leading-[1.7]">
        {/* A title and a body, as a short document: the title at the editor's H2 size */}
        <EditField
          value={it.label ?? ""}
          placeholder={t("folder.titlePh")}
          className="mb-1 text-[1.3em] leading-[1.35] font-semibold"
          onSave={(v) => (it.kind === "text" && !v.trim() && !it.text?.trim() ? refuse(t("folder.needOne")) : save({ label: v }))}
        />
        <EditField
          value={value}
          placeholder={t(`folder.valuePh.${it.kind === "file" ? "path" : it.kind}`)}
          multiline={it.kind === "text"}
          className={cn(it.kind !== "text" && "font-mono text-[0.9em] break-all")}
          onSave={(v) => {
            // A text keeps its lines and may be emptied while it has a title; a link or a path is one line, never empty
            if (it.kind === "text") return v.trim() || it.label?.trim() ? save({ text: v }) : refuse(t("folder.needOne"));
            const one = v.replace(/\n/g, " ").trim();
            return one ? save({ [field]: one }) : refuse(t(`folder.needValue.${it.kind === "link" ? "link" : "path"}`));
          }}
        />
      </div>
    </div>
  );
}

/**
 * Text that is edited where it is shown: looks like the text, a border on hover / focus. Saved when the focus leaves or
 * on Enter (⌘Enter in several lines); Escape puts it back. Follows the record while not being edited (the agent may
 * change it meanwhile).
 */
function EditField({
  value,
  onSave,
  multiline,
  placeholder,
  className,
}: {
  value: string;
  onSave: (v: string) => Promise<unknown>;
  multiline?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const [v, setV] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setV(value);
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    if (v === value) return;
    onSave(v).catch(() => setV(value));
  };
  const props = {
    value: v,
    placeholder,
    onFocus: () => setEditing(true),
    onChange: (e: { target: { value: string } }) => setV(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) (e.preventDefault(), e.currentTarget.blur());
      if (e.key === "Escape") {
        setV(value);
        setEditing(false);
        requestAnimationFrame(() => (e.target as HTMLElement).blur());
      }
    },
    className: cn("w-full bg-transparent outline-none placeholder:text-muted-foreground/55", className),
  };
  // Always a textarea, so a long link wraps instead of scrolling out of sight; only a text takes new lines
  return <textarea {...props} rows={1} className={cn(props.className, "resize-none [field-sizing:content]")} />;
}

function AddRecord({ by, host, onDone }: { by: { session: string } | { dir: string }; host?: string; onDone: (saved: boolean) => void }) {
  const [kind, setKind] = useState<"link" | "path" | "text">("link");
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const save = () => {
    if (busy || !(value.trim() || (kind === "text" && label.trim()))) return;
    setBusy(true);
    const v = value.trim();
    api
      .recordArtifact(by, { kind, label: label.trim() || undefined, ...(kind === "link" ? { url: v } : kind === "path" ? { path: v } : { text: v }) }, host)
      .then(() => onDone(true))
      .catch((e) => toast.error(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-1.5">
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
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder={t("folder.labelPh")}
        className="h-7 rounded-sm border bg-background px-2 text-[12px] outline-none focus:border-brand"
      />
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder={t(`folder.valuePh.${kind}`)}
        className="h-7 rounded-sm border bg-background px-2 text-[12px] outline-none focus:border-brand"
      />
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]" onClick={() => onDone(false)}>
          {t("folder.cancel")}
        </Button>
        <Button size="sm" className="h-6 px-2 text-[12px]" disabled={busy || !(value.trim() || (kind === "text" && label.trim()))} onClick={save}>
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

/** To the second, the date always there: the one place a record's exact time is read (the list only has its day). */
function stamp(at: number) {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  const day = `${d.getMonth() + 1}/${d.getDate()}`;
  const year = d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}/`;
  return `${year}${day} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
