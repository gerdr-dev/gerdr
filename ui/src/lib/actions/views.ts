// The view on screen: Code (the panes), Work (the project's site + its agent) or the overview (the grid of agents).
// Work and the overview cover the Code layout, so anything aimed at "the focused pane" has to ask the view instead:
// which conversation is in front of the user, which composer is theirs. Each view's keys are in runAction.ts.
import { isPhone } from "../phone";
import { overviewFocus, toggleOverview } from "../overview";
import { codeShown, get, overviewShown, showCodePanel } from "../store";
import { workProject, workSessionOf } from "../work";
import { focusedLeaf } from "./shared";

export type ViewName = "code" | "work" | "overview";

export type View = {
  name: ViewName;
  /** The conversation the session keys (stop, rename, next-needs-you…) act on. */
  session(): string | undefined;
  /** The pane id of the composer on screen (its textarea's data-composer), for ⌘S. */
  composer(): string | undefined;
  /** Step aside so the Code layout shows (nothing to do in Code itself). */
  leave(): void;
};

const code: View = {
  name: "code",
  session: () => focusedLeaf(get().layout)?.sessionId,
  composer: () => {
    const leaf = focusedLeaf(get().layout);
    return leaf?.sessionId ? leaf.id : undefined;
  },
  leave: () => {},
};

// Pane ids: the conversation the page shows over itself (showSession, WorkView WorkPeek), else the Work agent's chat: on
// a phone WorkView's (WorkChat), elsewhere the assistant in the right column (core SessionChat)
const work: View = {
  name: "work",
  session: () => get().workPeek?.id ?? workSessionOf(workProject()),
  composer: () => {
    const { workPeek } = get();
    if (workPeek) return `work-peek:${workPeek.id}`;
    const id = workSessionOf(workProject());
    return isPhone() ? `work:${workProject()}` : id && `mount:${id}`;
  },
  leave: () => showCodePanel(),
};

const overview: View = {
  name: "overview",
  session: () => overviewFocus(get()),
  composer: () => {
    const f = overviewFocus(get());
    return f ? `ov-${f}` : undefined;
  },
  leave: () => toggleOverview(false),
};

export function currentView(): View {
  if (overviewShown()) return overview;
  return codeShown() ? code : work;
}

/**
 * Going to a pane (focusing it, opening a tab) means seeing it: in Work it would land hidden under the site. Called
 * after the layout change, so a jump to another project shows Code in the project landed in, not this one.
 */
export function showCode() {
  if (!codeShown()) showCodePanel();
}
