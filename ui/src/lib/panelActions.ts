import { toast } from "sonner";
import { api } from "@/lib/api";
import { askConfirm } from "@/lib/confirm";
import { t } from "@/lib/i18n";
import { panelsChanged, type Panel } from "@/lib/panels";
import { addTab } from "@/lib/actions/tabs";
import { showOwner } from "@/lib/hostView";
import { switchSpace } from "@/lib/actions/spaces";
import { currentSpace, spaceList } from "@/lib/layout";
import { layoutWindow, putLayoutWindow } from "@/lib/layoutEdit";
import { isPhone } from "@/lib/phone";
import { codeLayout, set, setComposed, setMode, setWorkPanel } from "@/lib/store";
import { panelOfKey, spaceOfKey, startWorkChat } from "@/lib/work";

/**
 * "Ask an agent" on a panel (the rail's menu, Settings → Panels): a conversation with an agent in the panel's folder, to
 * change the panel. On a computer it is the panel's floating window (the one ⌥ edit mode writes its steps into,
 * LayoutEdit.tsx), over the panel's own screen, so the change shows beside the conversation and nothing is added to
 * Code. It used to open a new-conversation page in Code's layout: the conversation then sat in Code mode, apart from the
 * panel it was about (the person, 2026-12-14: 「我是想对这个面板做事情，出现在 code 模式是不好的」). A phone has no floating
 * window (App.tsx mounts LayoutWindows off phones), so there it still is a page in Code.
 */
export function askAgentToEditPanel(p: Pick<Panel, "key" | "dir">) {
  if (!p.dir) return;
  set({ dialog: null, drawer: false });
  if (isPhone()) {
    showOwner("");
    addTab({ cwd: p.dir });
    return;
  }
  const space = spaceOfKey(p.key);
  if (currentSpace(codeLayout()) !== space && spaceList(codeLayout()).some((s) => s.id === space)) switchSpace(space);
  setComposed(space, "");
  setWorkPanel(space, panelOfKey(p.key));
  setMode("work");
  const w = layoutWindow(p.key);
  if (w?.id) return putLayoutWindow(p.key, { folded: false, called: (w.called ?? 0) + 1 });
  startWorkChat(p.key).then(
    (id) => putLayoutWindow(p.key, { id, folded: false }),
    (e) => toast.error(String((e as Error)?.message ?? e)),
  );
}

/**
 * Remove a panel (the rail's menu, Settings → Panels), the way deleting a project goes: confirm, move it to the trash,
 * and a toast with an undo that puts it back as it was (POST /api/work/panels/unremove).
 */
export async function removePanel(p: Pick<Panel, "key" | "title">) {
  const ok = await askConfirm({
    title: t("workSource.removeTitle", { name: p.title }),
    description: t("workSource.removeBody"),
    action: t("workSource.remove"),
    destructive: true,
  });
  if (!ok) return;
  try {
    const { trash } = await api.removePanel(p.key);
    panelsChanged();
    toast.success(t("workSource.removed", { name: p.title }), {
      description: t("workSource.oldIn", { path: trash }),
      duration: 10000,
      action: {
        label: t("spaceSwitcher.undo"),
        onClick: () =>
          api.unremovePanel(p.key, trash).then(
            () => {
              panelsChanged();
              toast.success(t("workSource.unremoved", { name: p.title }));
            },
            (e) => toast.error(t("spaceSwitcher.restoreFailed", { error: e?.message ?? e })),
          ),
      },
    });
  } catch (e: any) {
    toast.error(e?.message ?? String(e));
  }
}

/**
 * Update a panel (the rail's menu, Settings → Panels): pull its repository and say in one line how many commits came
 * in. git's own output (remote counting, rebase notes, the list of files) used to be the toast's text, a wall nobody
 * reads; it stays in the response for `gerdr panel update`. A failure keeps only git's last lines, where the reason is.
 */
export async function updatePanel(key: string) {
  try {
    const { commits } = await api.updateWork(key);
    panelsChanged();
    toast.success(commits > 0 ? t("workSource.updatedN", { n: commits }) : t("workSource.upToDate"));
  } catch (e: any) {
    const lines = String(e?.message ?? e)
      .replace(/^git pull:\s*/, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    toast.error(t("workSource.updateFailed"), { description: lines.slice(-3).join("\n") });
  }
}
