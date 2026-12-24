import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { onShowSession } from "@/lib/panelRoute";
import { set } from "@/lib/store";
import { cn } from "@/lib/utils";
import { openBeside, useBesideChat, useBesideInHand } from "@/lib/compose";
import { focusComposer } from "@/lib/focusComposer";
import { setColumnChat } from "@/lib/looked";
import { adoptChats, isEmptyChat, panelOfKey, spaceOfKey, useWorkChats, workDir } from "@/lib/work";
import { CodeRow, CodeView, newCodeTab, showInCodeView, useCodeDirs, useCodeHome, useCodeOrder, useCodeOverview, useCodeRows, useCodeStart } from "./CodeView";
import { useOpenPage } from "./openPage";
import { useSession, useSessions, useUnread } from "./sessions";
import { PanelKeyContext, PanelPaneContext } from "./visible";

export type PagesMenu = { title?: string; items: { to: string; label: string; icon?: ReactNode }[] }[];

/**
 * A panel made of pages, with splits: its menu is the list on the left, and its pages, conversations, browsers and
 * terminals are panes beside it, as in the Superagent and 内容 panels (the person, 2026-12-22: 「我希望所有面板都有分屏能力」,
 * 「和 Superagent 面板 和 内容面板一致」). It is CodeView list="replace" with the list and hooks such a panel needs; one
 * that draws its own list uses CodeView itself. In core, not the template's code, so every panel made from it follows.
 * In a pane, or a block of another screen, it is the page alone (`children`, the layout's <Outlet />).
 */
export function PagesView({ menu, home, children }: { menu: PagesMenu; home?: string; children: ReactNode }) {
  const where = useContext(PanelPaneContext);
  if (where) return <div className="h-full overflow-y-auto">{children}</div>;
  return <Host menu={menu} home={home ?? menu[0]?.items[0]?.to ?? "/"} />;
}

function Host({ menu, home }: { menu: PagesMenu; home: string }) {
  const key = useContext(PanelKeyContext)!;
  const { order } = useOpened(menu);
  // In the panel's own directory, as its assistant: there it reads the panel's AGENTS.md. In the home folder it didn't
  // know which panel it was in, or where that is (the person asked it, 2026-12-22)
  const [dir, setDir] = useState("");
  useEffect(() => void workDir(key).then(setDir, () => {}), [key]);
  useCodeDirs(dir ? [{ path: dir, name: panelOfKey(key) || spaceOfKey(key), default: true }] : []);
  // Its assistant's conversations are this list's too
  const chats = useWorkChats(key);
  useEffect(() => adoptChats(key, chats));
  useCodeHome(() => home);
  // Started here it is this panel's (tags.panel): untagged it was Code's, and a notification took the person there
  useCodeStart(async ({ agentPlugins, ...o }) => {
    const s = await api.createSession({ ...o, project: spaceOfKey(key), tags: { panel: key, ...(agentPlugins ? { agentPlugins } : {}) } });
    set((st) => ({ sessions: { ...st.sessions, [s.id]: s } }));
    return s.id;
  });
  useCodeOrder(order);
  useCodeOverview(order);
  useEffect(() => onShowSession(key, (s) => showInCodeView(s)), [key]);
  return <CodeView list="replace" sidebar={<Side menu={menu} />} />;
}

/** What is open besides the menu's own pages, and this panel's other conversations, its assistant's among them. */
function useOpened(menu: PagesMenu) {
  const key = useContext(PanelKeyContext)!;
  const rows = useCodeRows();
  const mine = useSessions((s) => s.tags?.panel === key);
  const chats = useWorkChats(key);
  const beside = useBesideChat(key);
  // Everything said here stays listed; an untouched one only while the right column shows it
  const said = chats
    .filter((s) => s.id === beside || !isEmptyChat(s))
    .map((s) => s.id)
    .join("\n");
  return useMemo(() => {
    const inMenu = new Set(menu.flatMap((g) => g.items.map((x) => x.to)));
    const panes = rows.filter(
      (r) =>
        r.kind !== "new" &&
        !r.inBlock &&
        !(r.kind !== "session" && r.owner) && // goes with its conversation's row
        !(r.page?.key === key && inMenu.has(r.page!.path)),
    );
    const open = new Set(panes.map((r) => r.session));
    const listed = said.split("\n").filter((id) => id && !open.has(id));
    // Helpers and bots' chats: only while something is going on in them (Loose)
    const loose = mine
      .filter((s) => !open.has(s.id) && !listed.includes(s.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => s.id);
    return {
      rows,
      panes,
      listed,
      loose,
      beside,
      order: [...panes.flatMap((r) => (r.kind === "session" && r.session ? [r.session] : [])), ...listed, ...loose],
    };
  }, [rows, mine, menu, key, said, beside]);
}

/** Conversations without a pane shown before 更多. */
const FEW = 10;

function Side({ menu }: { menu: PagesMenu }) {
  const key = useContext(PanelKeyContext)!;
  const { rows, panes, listed, loose, beside } = useOpened(menu);
  const [all, setAll] = useState(false);
  const inHand = useBesideInHand(key);
  const open = useOpenPage();
  const front = rows.find((r) => r.current)?.page;
  // It is on show already as a rule: without the cursor there and its row marked, a click seemed to do nothing (the
  // person, 2026-12-24: 「右栏点不中」)
  const goBeside = (id: string) => {
    openBeside(id, key);
    setColumnChat(key);
    focusComposer(() => `mount:${id}`);
    set({ drawer: false });
  };
  // where: not the folder, which is this panel's for all of them ("财务 财务")
  return (
    // Any other row picked takes the mark back, the pane already in front too (no layout change tells of that one)
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-1.5 pb-2" onClickCapture={() => setColumnChat("")}>
      {menu.map((g, i) => (
        <div key={g.title ?? i}>
          {g.title && <div className="flex h-7 items-center pl-1.5 text-[11px] font-medium text-muted-foreground select-none">{g.title}</div>}
          {g.items.map((x) => (
            <button
              key={x.to}
              type="button"
              className={cn(
                "flex h-7 w-full cursor-default items-center gap-2 rounded-md px-1.5 text-left text-[12px] select-none max-md:h-11 max-md:text-[14px]",
                front?.key === key && front?.path === x.to ? (inHand ? "bg-accent/40" : "bg-accent") : "hover:bg-accent/60",
              )}
              onClick={() => (open?.(x.to), set({ drawer: false }))}
            >
              {x.icon && <span className="flex shrink-0 text-muted-foreground [&_svg]:size-3.5 max-md:[&_svg]:size-4">{x.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{x.label}</span>
            </button>
          ))}
        </div>
      ))}
      <div>
        <div className="flex h-7 items-center pr-1 pl-1.5 text-[11px] font-medium text-muted-foreground select-none">
          <span className="flex-1">{t("pagesView.open")}</span>
          <button
            type="button"
            title={t("codeView.newChat")}
            className="flex size-5 items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
            onClick={() => (newCodeTab(), set({ drawer: false }))}
          >
            <Plus className="size-3.5" />
          </button>
        </div>
        {panes.map((r) => (
          <CodeRow key={r.pane} pane={r.pane} where={r.kind === "session" ? "" : undefined} aside={inHand} />
        ))}
        {(all ? listed : listed.slice(0, FEW)).map((id) =>
          // Shown in the right column: its row goes there, not to a second copy in a pane
          id === beside ? (
            <CodeRow key={id} session={id} where={t("pagesView.beside")} current={inHand} onPick={() => goBeside(id)} />
          ) : (
            <CodeRow key={id} session={id} where="" />
          ),
        )}
        {listed.length > FEW && (
          <button
            type="button"
            className="flex h-7 w-full cursor-default items-center rounded-md px-1.5 text-left text-[11px] text-muted-foreground select-none hover:bg-accent/60 max-md:h-11"
            onClick={() => setAll(!all)}
          >
            {all ? t("pagesView.less") : t("pagesView.more", { n: listed.length - FEW })}
          </button>
        )}
        {loose.map((id) => (
          <Loose key={id} id={id} />
        ))}
      </div>
    </div>
  );
}

/** A helper's or a bot's conversation with no pane: listed while it runs, waits on the person or ended unread, then gone. */
function Loose({ id }: { id: string }) {
  const unread = useUnread(id);
  const status = useSession(id)?.status;
  return unread || status === "running" || status === "waiting" ? <CodeRow session={id} /> : null;
}
