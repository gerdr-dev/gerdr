import { useBrowserTabs } from "@/lib/actions";
import type { BrowserTab } from "@/lib/api";
import { leaves } from "@/lib/layout";
import { useStore } from "@/lib/store";

/** A Browser pane's pages, oldest first: its ⋯ menu's list, and what its chip's speaker is about when minimized. */
export function usePanePages(paneId: string | undefined, project: string, tab: number | undefined): BrowserTab[] {
  const all = useBrowserTabs((s) => s.tabs);
  // The pages this pane can switch to: the project's, less the ones another Browser pane shows (another tab's page
  // listed here and picked was taken from there, user report). A page no pane shows stays listed, or it couldn't be
  // reached at all (an agent's, one a pane left)
  const elsewhere = useStore((s) =>
    s.layout.workspaces
      .flatMap((w) => w.tabs.flatMap((t) => leaves(t.root)))
      .flatMap((p) => (p.id !== paneId && p.browser?.tab ? [p.browser.tab] : []))
      .join(","),
  );
  // and of the pages agents opened, only those of this tab's sessions: another task's in the same project isn't this
  // one's (user report: task A's browser offered task B's page). Pages no agent opened (typed into an address bar)
  // stay listed; a pane outside any tab with sessions (a panel's column) lists them all, as before
  const mine = useStore((s) => {
    const t = s.layout.workspaces.flatMap((w) => w.tabs).find((t) => leaves(t.root).some((p) => p.id === paneId));
    return t
      ? leaves(t.root)
          .flatMap((p) => (p.sessionId ? [p.sessionId] : []))
          .join(",")
      : "";
  });
  const ours = (x: BrowserTab) => !mine || !x.session || mine.split(",").includes(x.session);
  return all
    .filter((x) => x.project === project && !x.gone && (x.tab === tab || (!elsewhere.split(",").includes(String(x.tab)) && ours(x))))
    .sort((a, b) => a.opened - b.opened);
}
