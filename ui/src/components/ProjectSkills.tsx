import { Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SettingsPrompt } from "./SettingsPrompt";
import { SkillEditor } from "./ExtSettings";
import { api } from "@/lib/api";
import { askConfirm } from "@/lib/confirm";
import { t } from "@/lib/i18n";
import { useStore } from "@/lib/store";
import type { ExtSkill } from "@/lib/types";

/**
 * A Gerdr project's own skills (<GERDR_DIR>/projects/<id>/skills, ext.ProjectSkillsDir): kept on this computer and given
 * only to the project's sessions, whatever agent runs them, before Gerdr's skills of the same name. A session that is
 * running picks an added or removed one up before its next turn; an edit is live.
 */
export function ProjectSkills({ project, bot, open }: { project: string; bot?: string; open: boolean }) {
  // The same list for a bot's own skills (its panel's user/bots/<id>/skills): global → project → bot, one way to keep them
  const io = bot
    ? {
        list: () => api.botSkills(bot),
        read: (n: string) => api.readBotSkill(bot, n),
        write: (n: string, c: string) => api.writeBotSkill(bot, n, c),
        del: (n: string) => api.deleteBotSkill(bot, n),
      }
    : {
        list: () => api.projectSkills(project),
        read: (n: string) => api.readProjectSkill(project, n),
        write: (n: string, c: string) => api.writeProjectSkill(project, n, c),
        del: (n: string) => api.deleteProjectSkill(project, n),
      };
  const [skills, setSkills] = useState<ExtSkill[] | null>(null);
  // A bot's: what its panel ships for it (bots/<id>/skills), read-only; one of the same name above replaces it
  const [shipped, setShipped] = useState<ExtSkill[]>([]);
  const [edit, setEdit] = useState<{ name: string; content: string; isNew: boolean } | null>(null);
  // Bumped by the backend when any skill folder changes (an agent or `gerdr skill` adding one): refetch
  const version = useStore((s) => s.extVersion);
  const load = () =>
    io
      .list()
      .then((r) => {
        setSkills(r.skills);
        setShipped((r as { shipped?: ExtSkill[] }).shipped ?? []);
      })
      .catch((e) => toast.error(t("projectSkills.loadFailed", { error: e.message })));
  useEffect(() => {
    if (open) load();
  }, [open, project, bot, version]);

  const openEdit = async (name: string) => {
    try {
      const r = await io.read(name);
      setEdit({ name, content: r.content, isNew: false });
    } catch (e: any) {
      toast.error(e.message);
    }
  };
  const remove = async (sk: ExtSkill) => {
    const ok = await askConfirm({
      title: t("projectSkills.deleteTitle", { name: sk.name }),
      description: t("projectSkills.deleteDescription"),
      action: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    try {
      setSkills((await io.del(dirName(sk))).skills);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const prompt = bot
    ? undefined
    : edit && !edit.isNew
      ? t("projectSkills.editPrompt", { project, name: edit.name })
      : t("projectSkills.createPrompt", { project });
  if (edit)
    return (
      <SkillEditor
        edit={edit}
        prompt={prompt}
        onCancel={() => setEdit(null)}
        onSave={async (name, content) => {
          if (edit.isNew && skills?.some((s) => dirName(s) === name)) {
            toast.error(t("extSettings.skillExists", { name }));
            return;
          }
          try {
            setSkills((await io.write(name, content)).skills);
            setEdit(null);
          } catch (e: any) {
            toast.error(e.message);
          }
        }}
      />
    );

  return (
    <div className="min-w-0 space-y-2 text-[13px]">
      <div className="flex items-start gap-2">
        <div className="flex-1 text-[12px] text-muted-foreground">{t(bot ? "botExt.skillsIntro" : "projectSkills.intro")}</div>
        <Button size="sm" variant="outline" className="shrink-0 text-[12px]" onClick={() => setEdit({ name: "", content: "", isNew: true })}>
          <Plus className="size-3.5" /> {t("extSettings.new")}
        </Button>
      </div>
      {prompt && <SettingsPrompt text={prompt} />}
      {!skills ? (
        <div className="py-4 text-[12px] text-muted-foreground">{t("common.loading")}</div>
      ) : skills.length === 0 ? (
        <div className="rounded-md border border-dashed px-3 py-6 text-center text-[12px] text-muted-foreground">
          {t(bot ? "botExt.skillsEmpty" : "projectSkills.empty")}
        </div>
      ) : (
        <div className="divide-y rounded-md border">
          {skills.map((sk) => (
            <div key={sk.dir} className="group/sk flex items-center gap-2.5 px-3 py-2">
              <button className="min-w-0 flex-1 text-left" onClick={() => openEdit(dirName(sk))}>
                <div className="truncate">{sk.name}</div>
                {sk.description && <div className="truncate text-[11px] text-muted-foreground">{sk.description}</div>}
              </button>
              <Button size="icon" variant="ghost" className="size-7" title={t("common.edit")} onClick={() => openEdit(dirName(sk))}>
                <Pencil className="size-3.5" />
              </Button>
              <Button size="icon" variant="ghost" className="size-7 hover:text-bad" title={t("common.delete")} onClick={() => remove(sk)}>
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}
      {shipped.length > 0 && (
        <>
          <div className="pt-2 text-[12px] text-muted-foreground">{t("botExt.skillsShipped")}</div>
          <div className="divide-y rounded-md border">
            {shipped.map((sk) => {
              const mine = skills?.some((s) => dirName(s) === dirName(sk));
              return (
                <div key={sk.dir} className="px-3 py-2">
                  <div className="truncate">{sk.name}</div>
                  <div className="truncate text-[11px] text-muted-foreground">{mine ? t("botExt.skillShippedReplaced") : sk.description}</div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/** The folder's name is the skill's id in the API (SKILL.md's name may differ). */
const dirName = (sk: ExtSkill) => sk.dir.split(/[/\\]/).pop()!;
