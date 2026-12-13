import { ArrowLeft, Check, Copy, FileText, FolderKanban, GitBranch, Globe, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { askConfirm } from "@/lib/confirm";
import { t } from "@/lib/i18n";
import type { MessageKey } from "@/lib/messages";
import type { MemoryEntry, MemoryStore } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SettingsPrompt } from "./SettingsPrompt";
import { useCopied } from "@/lib/useCopied";

// Settings → Memory: the person's memory in Gerdr's three layers — global, each project's, each repository's notes
// (docs/dev/MEMORY.md), shared by every agent. The agents write these Markdown files; here a person sees, edits and
// deletes them, and the agents' next turn reads what changed. The back end only takes .md files in those folders
// (internal/memstore). The agents' own memories (Claude Code's auto memory…) are off in Gerdr and not listed.

const stop = (e: React.KeyboardEvent) => e.stopPropagation();

// The three layers (Gerdr's docs/dev/MEMORY.md), each tab's name a text key
const AGENTS: { id: MemoryStore["agent"] | "all"; name: MessageKey }[] = [
  { id: "all", name: "memorySettings.all" },
  { id: "global", name: "memorySettings.global" },
  { id: "project", name: "memorySettings.projects" },
  { id: "repo", name: "memorySettings.repos" },
];

const TYPE_NAMES: Record<string, MessageKey> = {
  user: "memorySettings.type.user",
  feedback: "memorySettings.type.feedback",
  project: "memorySettings.type.project",
  reference: "memorySettings.type.reference",
};

function ago(ms: number) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return t("memorySettings.justNow");
  if (s < 3600) return t("memorySettings.minutesAgo", { n: Math.floor(s / 60) });
  if (s < 86400) return t("memorySettings.hoursAgo", { n: Math.floor(s / 3600) });
  if (s < 86400 * 30) return t("memorySettings.daysAgo", { n: Math.floor(s / 86400) });
  return new Date(ms).toLocaleDateString();
}

function storeLabel(s: MemoryStore) {
  if (s.agent === "project") return t("memorySettings.projectLabel", { name: s.label });
  if (s.agent === "repo") return shortPath(s.label);
  return s.label;
}

// 编辑中的那一个：一条记忆，或者某个目录的 MEMORY.md
type Editing = { path: string; title: string; content: string; saved: string; isNew?: boolean; index?: boolean };

/** project: show only that Gerdr project's shared memory (the Memory tab of its skill and MCP dialog), no picker. */
export function MemorySettings({ open, project }: { open: boolean; project?: string }) {
  const single = !!project;
  const [pathCopied, copyPath] = useCopied();
  const [stores, setStores] = useState<MemoryStore[] | null>(null);
  const [agent, setAgent] = useState<(typeof AGENTS)[number]["id"]>("all");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [edit, setEdit] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api
      .memory()
      .then((r) => setStores(r.stores))
      .catch((e) => toast.error(t("memorySettings.loadFailed", { error: e.message })));
  useEffect(() => {
    if (open) load();
  }, [open]);

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (stores ?? [])
      .filter((s) => (project ? s.agent === "project" && s.project === project : agent === "all" || s.agent === agent))
      .map((s) => (k ? { ...s, entries: s.entries.filter((e) => [e.name, e.description, e.file].some((x) => x?.toLowerCase().includes(k))) } : s))
      .filter((s) => !k || s.entries.length > 0 || s.label.toLowerCase().includes(k));
  }, [stores, agent, q, project]);
  const cur = shown.find((s) => s.id === sel) ?? shown[0];

  const openFile = async (path: string, title: string, index?: boolean) => {
    setBusy(true);
    try {
      const r = await api.memoryRead(path);
      setEdit({ path, title, content: r.content, saved: r.content, index });
    } catch (e: any) {
      // 还没有索引：从空的开始写
      if (index) setEdit({ path, title, content: "", saved: "", index, isNew: true });
      else toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!edit) return;
    setBusy(true);
    try {
      await api.memoryWrite(edit.path, edit.content);
      // 新建的一条：顺手在索引里加一行（agent 只看索引决定读哪条，不在索引里等于没记）
      if (edit.isNew && !edit.index && cur) {
        const idx = `${cur.dir}/MEMORY.md`;
        const old = await api.memoryRead(idx).then(
          (r) => r.content,
          () => "",
        );
        const name = /^name:\s*(.+)$/m.exec(edit.content)?.[1]?.trim() || edit.title;
        const desc = /^description:\s*(.+)$/m.exec(edit.content)?.[1]?.trim() || "";
        const file = edit.path.split("/").pop();
        await api.memoryWrite(idx, `${old.replace(/\n*$/, old ? "\n" : "")}- [${name}](${file})${desc ? ` — ${desc}` : ""}\n`);
      }
      toast.success(t("memorySettings.saved"));
      setEdit({ ...edit, saved: edit.content, isNew: false });
      load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (e: MemoryEntry) => {
    const ok = await askConfirm({
      title: t("memorySettings.deleteTitle"),
      description: t("memorySettings.deleteDescription", { name: e.name ?? "", description: e.description ?? "" }),
      action: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.memoryDelete(e.path);
      toast.success(t("memorySettings.deleted"));
      setEdit(null);
      load();
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const newEntry = () => {
    if (!cur) return;
    const slug = `memory-${Date.now().toString(36)}`;
    const type = cur.scope === "global" ? "user" : "project";
    setEdit({
      path: `${cur.dir}/${slug}.md`,
      title: t("memorySettings.newTitle"),
      content: `---\nname: ${slug}\ndescription: ${t("memorySettings.templateDescription")}\ntype: ${type}\n---\n\n${t("memorySettings.templateBody")}\n`,
      saved: "",
      isNew: true,
    });
  };

  if (!stores) {
    return (
      <div className="flex items-center gap-2 py-6 text-[13px] text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> {t("memorySettings.loading")}
      </div>
    );
  }

  if (edit) {
    const dirty = edit.content !== edit.saved;
    const entry = cur?.entries.find((e) => e.path === edit.path);
    return (
      <div className="space-y-2 text-[13px]">
        <div className="flex items-center gap-2">
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            title={t("common.back")}
            onClick={async () =>
              (!dirty || (await askConfirm({ title: t("memorySettings.discardTitle"), action: t("memorySettings.discard"), destructive: true }))) &&
              setEdit(null)
            }
          >
            <ArrowLeft className="size-4" />
          </Button>
          <span className="min-w-0 truncate font-medium">{edit.title}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">{edit.path}</span>
          {entry && !cur?.file && (
            <Button size="sm" variant="ghost" className="text-bad" onClick={() => remove(entry)}>
              <Trash2 className="size-3.5" /> {t("common.delete")}
            </Button>
          )}
          <Button size="sm" onClick={save} disabled={busy || (!dirty && !edit.isNew)}>
            {t("common.save")}
          </Button>
        </div>
        {edit.index && <div className="text-[12px] text-muted-foreground">{t("memorySettings.indexHint")}</div>}
        {cur?.file === edit.path && <div className="text-[12px] text-muted-foreground">{t("memorySettings.repoHint")}</div>}
        {!edit.isNew && <SettingsPrompt editing text={t("memorySettings.editPrompt", { path: edit.path })} />}
        <textarea
          className="h-[52vh] w-full resize-none rounded-md border bg-card p-3 font-mono text-[12px] leading-relaxed"
          value={edit.content}
          spellCheck={false}
          autoFocus
          onChange={(e) => setEdit({ ...edit, content: e.target.value })}
          onKeyDown={(e) => {
            stop(e);
            if ((e.metaKey || e.ctrlKey) && e.key === "s") {
              e.preventDefault();
              save();
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3 text-[13px]">
      <div className="text-[12px] text-muted-foreground">{t(project ? "memorySettings.projectIntro" : "memorySettings.intro")}</div>
      <SettingsPrompt text={project ? t("memorySettings.addProjectPrompt", { project }) : t("memorySettings.addPrompt")} />
      <div className={cn("flex flex-wrap items-center gap-2", single && "hidden")}>
        {/* One line, never wrapping inside a button: on a phone the row squeezed them until "全部" stood one character a
          line; a row wider than the screen scrolls sideways instead (no scrollbar drawn) */}
        <div className="flex max-w-full overflow-x-auto rounded-md bg-muted p-0.5 [scrollbar-width:none] max-md:w-full [&::-webkit-scrollbar]:hidden">
          {AGENTS.map((a) => (
            <button
              key={a.id}
              className={cn(
                "shrink-0 rounded-sm px-2.5 py-1 text-[12px] whitespace-nowrap text-muted-foreground max-md:flex-1",
                agent === a.id && "bg-background text-foreground shadow-sm",
              )}
              onClick={() => {
                setAgent(a.id);
                setSel(null);
              }}
            >
              {t(a.name)}
            </button>
          ))}
        </div>
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={stop}
          className="h-8 w-48 flex-1 text-[12px]"
          placeholder={t("memorySettings.search")}
        />
        <Button size="icon" variant="ghost" className="size-8" title={t("common.refresh")} onClick={load}>
          <RefreshCw className="size-3.5" />
        </Button>
      </div>

      {shown.length === 0 ? (
        <div className="py-6 text-center text-muted-foreground">{q ? t("memorySettings.noResults") : t("memorySettings.empty")}</div>
      ) : (
        <div className={cn("grid gap-3", !single && "md:grid-cols-[220px_1fr]")}>
          {/* Left: the memory folders (a sideways row on a phone, its scrollbar hidden: Android's WebView drew it as a
            stub under the first chip). On a phone the row is a segmented control like the agent picker above: bare
            chips put the first icon a padding's width inside the column's left edge, out of line with the rows
            around it */}
          <div
            className={cn(
              "flex gap-1 overflow-x-auto max-md:gap-0.5 max-md:rounded-md max-md:bg-muted max-md:p-0.5 max-md:[scrollbar-width:none] max-md:[&::-webkit-scrollbar]:hidden md:max-h-[52vh] md:flex-col md:overflow-x-hidden md:overflow-y-auto",
              single && "hidden",
            )}
          >
            {shown.map((s) => (
              <button
                key={s.id}
                className={cn(
                  "flex min-w-0 shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted max-md:max-w-56 max-md:rounded-sm max-md:py-1 max-md:text-[12px] max-md:hover:bg-background/60",
                  cur?.id === s.id && "bg-muted max-md:bg-background max-md:shadow-sm",
                )}
                title={s.dir}
                onClick={() => setSel(s.id)}
              >
                {s.agent === "project" ? (
                  <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
                ) : s.agent === "repo" ? (
                  <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <Globe className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{storeLabel(s)}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{s.entries.length}</span>
              </button>
            ))}
          </div>

          {/* 右边：这个目录里的记忆 */}
          {cur && (
            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{storeLabel(cur)}</div>
                  <button
                    className="flex max-w-full items-center gap-1 truncate font-mono text-[11px] text-muted-foreground hover:text-foreground"
                    title={t("memorySettings.copyPath")}
                    onClick={() => copyPath(cur.dir)}
                  >
                    <span className="truncate">{cur.dir}</span>
                    {pathCopied ? <Check className="size-3 shrink-0 text-ok" /> : <Copy className="size-3 shrink-0" />}
                  </button>
                </div>
                {cur.file ? (
                  // A repository's notes are one file, a rule per line: edited whole
                  <Button size="sm" variant="outline" onClick={() => openFile(cur.file!, storeLabel(cur))}>
                    <FileText className="size-3.5" /> {t("memorySettings.editAll")}
                  </Button>
                ) : (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => openFile(`${cur.dir}/MEMORY.md`, t("memorySettings.indexTitle"), true)}>
                      <FileText className="size-3.5" /> {t("memorySettings.index")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={newEntry}>
                      <Plus className="size-3.5" /> {t("memorySettings.newEntry")}
                    </Button>
                  </>
                )}
              </div>
              {cur.entries.length === 0 ? (
                <div className="rounded-md border border-dashed px-3 py-6 text-center text-[12px] text-muted-foreground">
                  {cur.agent === "project" ? t("memorySettings.projectEmpty") : t("memorySettings.emptyHint")}
                </div>
              ) : (
                <div className="divide-y rounded-md border">
                  {cur.entries.map((e) => (
                    <button
                      key={e.path + "\n" + (e.name ?? "")}
                      className="group/mem block w-full px-3 py-2 text-left hover:bg-muted/50"
                      onClick={() => openFile(e.path, cur.file ? storeLabel(cur) : e.name || e.file)}
                    >
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 truncate font-medium">{e.name || e.file}</span>
                        {e.type && (
                          <span className="shrink-0 rounded-sm bg-muted px-1.5 text-[11px] text-muted-foreground">
                            {TYPE_NAMES[e.type] ? t(TYPE_NAMES[e.type]) : e.type}
                          </span>
                        )}
                        <span className="flex-1" />
                        <span className="shrink-0 text-[11px] text-muted-foreground">{ago(e.modTime)}</span>
                      </div>
                      {e.description && <div className="mt-0.5 line-clamp-2 text-[12px] text-muted-foreground">{e.description}</div>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 项目路径只留最后两段（侧栏窄），完整的在右边标题上 */
function shortPath(p: string) {
  const parts = p.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : p;
}
