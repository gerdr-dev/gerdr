import { allLeaves, currentSpace, setPane } from "./layout";
import { api } from "./api";
import {
  CODE,
  codeLayout,
  codeShown,
  get,
  guessCodeHost,
  hasPanelLayout,
  panelOn,
  panelsApart,
  setLayout,
  setWorkPanel,
  showLayout,
  upsertSession,
  useStore,
} from "./store";
import { panelOfKey, spaceOfKey } from "./work";

// Code mode and each panel drawing its own Code list (core CodeView list="replace") have panes of their own, stored and
// held apart (store/layoutSync.ts). This puts the right one on screen: Code's in Code mode, the panel's own while that
// panel is shown. Nothing here, or anywhere, moves a pane from one to the other: whose a conversation is comes from the
// conversation (tags.panel). The first version (2026-11-26) kept a panel's workspaces inside Code's layout and moved
// panes between the views by what each device knew of the panels; a device that hadn't opened the panel moved them one
// way, the one showing it moved them back, and in the tug a conversation just started there lost its pane.
// docs/dev/HOSTED-CODE.md

type State = ReturnType<typeof get>;

/** Whether panel `key` shows panes of its own: it draws the whole list (CodeView list="replace"), or already has some. */
const ownPanes = (s: Pick<State, "codeHosts">, key: string) => panelsApart() && (s.codeHosts[key]?.list === "replace" || hasPanelLayout(key));

/**
 * Whose layout a conversation's pane goes in: "" = Code's, a panel key = that panel's own. A panel's conversation
 * (tags.panel) when that panel has panes of its own; the rest, and those of a panel that shows its conversations in
 * Code ("open in Code"), Code's.
 */
export function ownerHost(session: string, s: Pick<State, "sessions" | "codeHosts"> = get()): string {
  const k = s.sessions[session]?.tags?.panel;
  return k && ownPanes(s, k) ? k : "";
}

/**
 * Runs `fn` once conversation `session` is known here: at once when it is, else after fetching its summary. Whose a
 * conversation is (ownerHost) comes from its tags, so it can't be told before. A panel that starts one and shows it
 * at once has the id before the session's own news, and that was taken for Code's: the screen switched to Code mode
 * now and then (Superagent's +, the person, 2026-11-30). Every way of opening a conversation goes through this.
 */
export function whenKnown(session: string, fn: () => void) {
  // Not booted yet (a notification tapped while the phone's App was gone starts the page with it): boot's hello sets
  // the layouts after, over whatever this would have opened, and the tap showed another conversation (the person,
  // 2026-12-16: 点击 a 跳转到 b). Act once boot has put its layouts in: the turn after `ready`, which it sets just before.
  if (!get().ready) {
    const off = useStore.subscribe((s) => {
      if (!s.ready) return;
      off();
      setTimeout(() => whenKnown(session, fn), 0);
    });
    return;
  }
  if (get().sessions[session]) return fn();
  api.sessionSummary(session).then(
    (x) => (get().sessions[session] || upsertSession(x), fn()),
    () => fn(),
  );
}

/** The layout the screen shows: "" = Code's (Code, or a panel adding to Code's list), a panel key; null = a panel page that isn't Code. */
function shownOwner(s: State): string | null {
  const space = currentSpace(codeLayout(s));
  const panel = panelOn(s, space);
  if (panel === CODE) return "";
  const key = panel ? `${space}/${panel}` : space;
  // A panel drawing its own pages shows no panes. With a right column its blocks keep their state in a layout
  // (slots): always Code's, not whichever was on screen last, or width and hidden flipped with where one came from
  if (!s.codeHosts[key]) return s.rightCols[s.composed[space] ? `${space}/${s.composed[space]}` : key] ? "" : null;
  return s.codeHosts[key].list === "replace" && panelsApart() ? key : "";
}

/** Show `owner`'s layout on screen: Code, or that panel. For bringing up a conversation of the other side. */
export function showOwner(owner: string) {
  if (!owner) {
    // Code's: Code, unless what's on screen already shows Code's layout (a panel adding to Code's list)
    if (get().layoutOwner !== "" || !codeShown()) setWorkPanel(currentSpace(codeLayout()), CODE);
  } else {
    guessCodeHost(owner);
    setWorkPanel(spaceOfKey(owner), panelOfKey(owner));
  }
  // At once, not on the next change: the caller goes on to act on the layout now on screen
  showLayout(owner);
}

/**
 * Whether the layout on screen is the one `sync` would put there. Switching to or from a panel with panes of its own
 * takes two store changes (the mode / panel, then sync swapping the layout), and the state between them is nowhere:
 * the new view over the old side's panes. Back / forward (actions/nav.ts) skips it, or it would be a step in history.
 */
export function settledView(s: State = get()): boolean {
  if (s.layoutOwner && spaceOfKey(s.layoutOwner) !== currentSpace(codeLayout(s))) return false;
  const want = shownOwner(s);
  return want === null || want === s.layoutOwner;
}

function sync(s: State) {
  // Another project came up (the rail, a notification) while a panel's own panes were on screen: they are that
  // panel's project's, so Code's comes back first and the new project's view is worked out from there
  if (s.layoutOwner && spaceOfKey(s.layoutOwner) !== currentSpace(codeLayout(s))) {
    showLayout("");
    s = get();
  }
  const want = shownOwner(s);
  if (want !== null && want !== s.layoutOwner) showLayout(want);
}

/** Start keeping the right layout on screen (once, at start-up, after the layouts are in). */
export function startHostViews() {
  useStore.subscribe(sync);
  sync(get());
}

/**
 * Show conversation `id` in pane `pane` (a panel's page in the layout on screen) in place of the panel's list there;
 * undefined goes back to the list. Kept in the pane's PanelView like its path, so back / forward step through it.
 */
export function setPaneChat(pane: string, id: string | undefined) {
  setLayout((l) => {
    const v = allLeaves(l).find((x) => x.pane.id === pane)?.pane.panel;
    if (!v || v.session === id) return l;
    const { session: _, ...rest } = v;
    return setPane(l, pane, { panel: id ? { ...rest, session: id } : rest });
  });
}
