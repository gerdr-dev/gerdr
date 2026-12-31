import { toast } from "sonner";
import { api } from "../api";
import { askConfirm } from "../confirm";
import { allLeaves, currentSpace, locateSession, mutedSession, paneSpace, setPane, spaceList, type PaneLeaf } from "../layout";
import {
  begin,
  codeLayout,
  get,
  giveUp,
  holdPane,
  hostStart,
  markRead,
  overviewShown,
  set,
  setCreatedSession,
  setLayout,
  setLayoutOf,
  setWorkPanel,
  showSaid,
  takeOver,
} from "../store";
import { focusTile, overviewIds, replaceTile, toggleOverview } from "../overview";
import { peekUnlessBeside } from "../compose";
import { openWorkChat, panelOfKey, spaceOfKey, workProjectOf } from "../work";
import { currentView } from "./views";
import type { ContentBlock, SessionSummary } from "../types";
import { focusPane } from "./panes";
import { focusedLeaf, shutdownGone } from "./shared";
import { switchSpace } from "./spaces";
import { addTab, addTabForSession } from "./tabs";
import { ownerOf, showInPanel } from "../panelRoute";
import { ownerHost, showOwner, whenKnown } from "../hostView";
import { t } from "../i18n";
import { baseOf, defaultsOf, MODE } from "../defaults";
import { optionsShown, startOptions } from "../startOptions";

// ---- 会话 ----

type NewIn = {
  tags?: Record<string, string>;
  agent: string;
  cwd: string;
  mode?: string;
  /** The agent's other options by id (model, effort). A hosting panel isn't given them: see `ready`. */
  config?: Record<string, string>;
  import?: string;
  title?: string;
  host?: string;
};
type How = {
  /** A failure is only thrown, for a caller that says it itself (the new-conversation page's box). */
  quiet?: boolean;
  /** What the person said to start it, as its title until it is named: a hosting panel's record of it has a name
   * before the message is there, which takes seconds on a phone. */
  said?: string;
  /** What has to be there before it can be started (its folder). */
  first?: Promise<unknown>;
  /**
   * Done to the conversation before it takes its place in the pane (its model set), so the person sees one change. When
   * it fails the pane shows the conversation all the same: it exists, and a second try would start another.
   */
  ready?: (id: string) => Promise<void>;
};

/**
 * Start a conversation in blank pane `paneId`; the pane stays while it starts, wherever the person looks (holdPane).
 * Gives its id, not its summary: when a hosting panel starts it, all there is at once is the id its function answers
 * with; the summary comes over the push connection, usually later. Going by the summary dropped the first message
 * typed on the Superagent's page without a word (user report).
 */
export function createInPane(paneId: string, o: NewIn, how: How = {}): Promise<string> {
  return holdPane(paneId, createIn(paneId, o, how));
}

async function createIn(paneId: string, o: NewIn, { quiet, said, first, ready }: How): Promise<string> {
  // All read before the first wait: by the end of it the person may be looking at another panel
  const owner = get().layoutOwner;
  // A panel hosting Code starts it as its own (core useCodeStart): a task's worker, not a Code conversation. Every
  // way a pane gets a new conversation comes here (the new-conversation page, ⌘D, a new tab that starts at once), so
  // this is the one place. Not an import of an agent's old conversation, nor on another computer: those stay Code's.
  const viaPanel = !o.import && !o.host ? hostStart() : undefined;
  // On another computer its projects aren't ours: no project
  const project = o.host ? undefined : paneSpace(get().layout, paneId);
  setPane0(paneId, {
    draft: { agent: o.agent, cwd: o.cwd, host: o.host, mode: o.mode, config: o.config, plugins: o.tags?.agentPlugins?.split(","), picked: true },
  });
  const create = async () => {
    // The person started it here, so Settings' default mode is theirs to have, permissive ones included: the panel
    // starts sessions as code an agent may have written (workHost FromCLI), which skips a permissive default on
    // its own, and a Native agent set to full access came up asking. Settings win over the panel's own choice.
    if (viaPanel)
      return viaPanel({
        agentPlugins: o.tags?.agentPlugins,
        agent: o.agent,
        cwd: o.cwd,
        mode: o.mode || defaultsOf(o.agent)[MODE],
        ...(said ? { title: said } : {}),
      });
    // 没给模式时后端按设置里的默认模式 / 模型开（hub.Create），这里不用管
    const s = await api.createSession({ ...o, project });
    set((st) => ({ sessions: { ...st.sessions, [s.id]: s } }));
    return s.id;
  };
  try {
    await first;
    const id = await create();
    try {
      await ready?.(id);
    } finally {
      setCreatedSession(owner, paneId, id);
      takeOver(paneId, id);
    }
    return id;
  } catch (e: any) {
    if (!quiet) toast.error(t("actionsSessions.openFailed", { error: e?.message ?? e }));
    throw e;
  }
}

function setPane0(paneId: string, patch: Partial<PaneLeaf>) {
  setLayout((l) => setPane(l, paneId, patch));
}

/** /resume：这个 pane 换成另一个会话。那个会话已经在别的 pane 里开着就直接切过去（一个会话不在两处同时显示）。 */
export function resumeInPane(paneId: string, sessionId: string) {
  if (paneId.startsWith("ov-")) return resumeInTile(paneId.slice(3), sessionId);
  const loc = locateSession(get().layout, sessionId);
  if (loc) return focusPane(loc.pane.id);
  const was = allLeaves(get().layout).find((x) => x.pane.id === paneId)?.pane;
  setPane0(paneId, { sessionId, draft: undefined });
  shutdownGone(was ? [was] : []); // 换下来的那个会话也不显示了
  focusPane(paneId);
}

/**
 * /resume in an overview tile (OverviewTile.tsx gives its chat the pane id `ov-<session>`, which is no pane in the layout:
 * the code above found nothing to change, or jumped to a pane hidden under the grid, so nothing visible happened).
 * The tile switches to the picked conversation. Already open somewhere: it only takes this tile's place in the grid,
 * the panes stay as they are (the grid is a view over them). Not open: the pane underneath switches to it, as /resume
 * there would.
 */
function resumeInTile(cur: string, sessionId: string) {
  const before = overviewIds(get());
  const st = get();
  if (!locateSession(st.layout, sessionId)) {
    const here = locateSession(st.layout, cur);
    if (!here) return; // a tile is always some pane's session (overviewState.openSessionsWithProject)
    setPane0(here.pane.id, { sessionId, draft: undefined });
    shutdownGone([here.pane]);
  }
  replaceTile(before, cur, sessionId);
}

/**
 * Picking an earlier conversation while another agent is chosen (the new-session page, /resume): carry it on with that
 * agent in this pane. Same agent = just resume it. A different one gets a new session that copies the conversation and
 * hands it to the new agent with the next message (hub/handoff.go); the original stays as it was.
 */
export async function continueInPane(paneId: string, sessionId: string, agent: string) {
  const from = get().sessions[sessionId];
  if (!from || from.agent === agent) return resumeInPane(paneId, sessionId);
  const s = await holdPane(paneId, continueSession(from, agent));
  resumeInPane(paneId, s.id);
  return s;
}

/** The pane menu hands the open conversation over in place, even when Code is hosted by a panel. */
export async function switchAgentInPane(paneId: string, sessionId: string, agent: string) {
  const from = get().sessions[sessionId];
  if (!from || from.agent === agent || locateSession(get().layout, sessionId)?.pane.id !== paneId) return;
  const s = await continueSession(from, agent);
  replaceSessionInPane(sessionId, s.id, paneId);
}

/** Replace the conversation without navigating away from the current pane or view. */
export function replaceSessionInPane(sessionId: string, nextId: string, paneId?: string) {
  const pane = locateSession(get().layout, sessionId)?.pane;
  // The pane may have been closed or switched while the new agent was starting.
  if (!pane || (paneId && pane.id !== paneId)) return;
  setPane0(pane.id, { sessionId: nextId, draft: undefined });
  shutdownGone([pane]);
}

/**
 * Put conversation `sessionId` in pane `paneId` in place of whatever it shows (a panel's page: the Superagent's 待办
 * becoming its worker's chat in the same spot), focused. False when that pane is gone or the conversation already has
 * a pane (one conversation is never shown twice): the caller shows it the usual way. `keepBusy`: a conversation it
 * takes the place of goes on when it is still working, only out of sight.
 */
export function putSessionInPane(paneId: string, sessionId: string, keepBusy = false): boolean {
  const l = get().layout;
  const at = allLeaves(l).find((x) => x.pane.id === paneId);
  if (!at || locateSession(l, sessionId)) return false;
  const p = at.pane;
  setLayout((x) => setPane(x, paneId, onlySession(sessionId)));
  if (p.sessionId && p.sessionId !== sessionId) shutdownGone([p], keepBusy);
  focusPane(paneId);
  return true;
}

/** A pane's fields when it shows conversation `sessionId` and nothing it showed before. */
const onlySession = (sessionId: string): Partial<PaneLeaf> => ({
  sessionId,
  draft: undefined,
  sub: undefined,
  term: undefined,
  file: undefined,
  browser: undefined,
  panel: undefined,
  block: undefined,
  from: undefined,
});

/** What a conversation a panel's page starts in its own pane looks like until it is there (startInPagePane). */
export type PageStart = {
  /** Its first message, as `start` sends it. */
  content: ContentBlock[];
  cwd: string;
  title?: string;
  /** Not given: the person's defaults. */
  agent?: string;
  mode?: string;
  model?: string;
  effort?: string;
};

/**
 * Panel's page in pane `paneId` becomes the conversation it starts: the pane shows it at once with its first message
 * said, before there is one (store/begun.ts), as the new-conversation page does. `start` starts it, sends that message
 * and gives its id; then it takes over in the same chat, nothing drawn anew. A page that drew the message itself and
 * had the chat put in its place when it was there flashed: an empty "loading" chat, then the same words laid out a
 * little differently (the person, 2026-12-30: the Superagent's to-do).
 *
 * The layout keeps the page until there is a conversation, so other devices, and this one when nothing came of it
 * (`start` gives nothing, or throws, which is thrown on), have the page. False: nothing was started.
 */
export async function startInPagePane(paneId: string, o: PageStart, start: () => Promise<string | undefined>): Promise<boolean> {
  const { layoutOwner: owner, layout, config, agents } = get();
  if (get().begun[paneId] || !allLeaves(layout).some((x) => x.pane.id === paneId)) throw new Error(`no page in pane ${paneId}`);
  const agent = o.agent || config.defaultAgent || agents[0]?.id || "claude";
  const picks = Object.entries({ [MODE]: o.mode, model: o.model, effort: o.effort }).filter((x): x is [string, string] => !!x[1]);
  const at = Date.now();
  let nothing = false;
  const real = (async () => {
    const id = await start();
    nothing = !id;
    if (!id) throw new Error(t("panes.newSession")); // told to words typed meanwhile, which go back in the box
    // Its pane, wherever the person looks by now; closed meanwhile it isn't opened again, and a conversation they
    // opened from the list already has a pane
    setLayoutOf(owner, (l) => (locateSession(l, id) ? l : setPane(l, paneId, onlySession(id))));
    takeOver(paneId, id);
    return id;
  })();
  const id = begin(
    paneId,
    {
      agent,
      base: baseOf(agent),
      cwd: o.cwd,
      title: o.title,
      ...optionsShown(agent, startOptions(agent, Object.fromEntries(picks))),
      agentSessionId: "",
      status: "idle",
      createdAt: at,
      updatedAt: at,
      lastSeq: 0,
      pending: 0,
    },
    real,
  );
  showSaid(id, o.content);
  try {
    await real;
    return true;
  } catch (e) {
    // What was typed after it is back in the box by then (the same box: the draft goes by the pane)
    await new Promise((r) => setTimeout(r));
    giveUp(paneId);
    if (nothing) return false;
    throw e;
  }
}

/** Hand conversation `sessionId` to `agent`: a new conversation carrying it on (the original stays). For a window that
 * shows one conversation outside the panes (a panel's floating window), which then shows the new one. */
export async function switchAgentOf(sessionId: string, agent: string): Promise<SessionSummary | undefined> {
  const from = get().sessions[sessionId];
  if (!from || from.agent === agent) return undefined;
  return continueSession(from, agent);
}

async function continueSession(from: SessionSummary, agent: string) {
  try {
    // Carried on on the computer the conversation is on (handoff across computers isn't done, docs/dev/MULTIHOST.md)
    const s = await api.createSession({ agent, cwd: from.cwd, continueFrom: from.id, host: from.host?.id });
    set((st) => ({ sessions: { ...st.sessions, [s.id]: s } }));
    return s;
  } catch (e: any) {
    toast.error(t("actionsSessions.switchAgentFailed", { error: e.message ?? e }));
    throw e;
  }
}

/** 把一个会话放到眼前：已经在某个 pane 里就切过去，不在就开一个新 tab 放它。 */
/**
 * A Work agent conversation lives in its project's Work view (its assistant), never in a Code pane. Every way of bringing a
 * session up (a notification, next-needs-you, the palette, the session lists) goes through here first; without it they all
 * added a tab to whatever workspace was on screen, and the Work chat showed up in Code. Returns whether it handled the session.
 */
export function openInWork(sessionId: string): boolean {
  if (locateSession(get().layout, sessionId)) return false; // already in a pane (from before this check): leave it there
  const key = workProjectOf(sessionId);
  if (!key) return false;
  const project = spaceOfKey(key);
  if (currentSpace(codeLayout()) !== project && spaceList(codeLayout()).some((s) => s.id === project)) switchSpace(project);
  setWorkPanel(project, panelOfKey(key)); // a panel's agent: that panel
  openWorkChat(sessionId, key);
  // Once the panel is up: with no assistant of it in the right column, over its page instead
  setTimeout(() => peekUnlessBeside(key, sessionId), 1500);
  markRead(sessionId);
  return true;
}

export function focusSession(sessionId: string) {
  whenKnown(sessionId, () => focusKnown(sessionId));
}
function focusKnown(sessionId: string) {
  // Already a tile in the overview on screen: go to that tile, closing the overview would only lose the user's place
  const st = get();
  if (overviewShown() && overviewIds(st).includes(sessionId)) {
    focusTile(sessionId);
    markRead(sessionId);
    return;
  }
  // Otherwise going to a session (notification, next-needs-you, the lists) means its pane: the overview would cover it
  if (st.overview.on) toggleOverview(false);
  // Already the one in front (in Work: the page's conversation or the Work agent itself): stay
  if (currentView().session() === sessionId) return markRead(sessionId);
  if (openInWork(sessionId)) return;
  // Its own side first (lib/hostView.ts): one of Code's while a panel's own panes are on screen brings Code's layout
  // back; a panel's (with panes of its own) goes to its panel, which shows it in its own
  const side = ownerHost(sessionId);
  if (side !== get().layoutOwner) {
    if (!side) showOwner("");
    else return void (showInPanel(side, sessionId), markRead(sessionId));
  }
  const loc = locateSession(get().layout, sessionId);
  if (loc) focusPane(loc.pane.id);
  else {
    // A panel's conversation goes to its panel (lib/panelRoute.ts); only the ones nobody owns get a tab in Code
    const owner = ownerOf(sessionId);
    if (owner) showInPanel(owner, sessionId);
    else addTabForSession(sessionId);
  }
  markRead(sessionId);
}

/** 在焦点 pane 里换成另一个会话。 */
export function openSessionHere(sessionId: string) {
  // "Here" is the focused pane, and in Work that's hidden: open it the way going to a session does
  if (currentView().name === "work") return focusSession(sessionId);
  if (openInWork(sessionId)) return;
  if (ownerHost(sessionId) !== get().layoutOwner) return focusSession(sessionId);
  const loc = locateSession(get().layout, sessionId);
  if (loc) return focusPane(loc.pane.id);
  const p = focusedLeaf(get().layout);
  if (p && !p.sessionId) setLayout((l) => setPane(l, p.id, { sessionId, draft: undefined }));
  else addTab({ sessionId });
}

/**
 * "Close session": end the conversation, its pane turned into a new-session page for the same agent and directory —
 * what you want when you're done with a chat and about to start the next one. That page goes once you look elsewhere
 * (layout.dropIdleBlanks), so a pane not in front just closes. Nothing is lost: the session
 * stays in the sessions list and can be reopened. Unlike closing the pane this doesn't disturb the split / tab layout.
 * Only asks when the agent is mid-turn, since closing cancels that turn.
 */
export async function closeSession(id: string) {
  const s = get().sessions[id];
  if (!s) return;
  if (s.status === "running" || s.status === "waiting") {
    const ok = await askConfirm({
      title: t("actionsSessions.closeRunningTitle"),
      description: t("actionsSessions.closeRunningBody"),
      action: t("common.close"),
      destructive: true,
    });
    if (!ok) return;
  }
  setLayout((l) => {
    for (let loc = locateSession(l, id); loc; loc = locateSession(l, id))
      l = setPane(l, loc.pane.id, { sessionId: undefined, draft: { agent: s.agent, cwd: s.cwd } });
    return l;
  });
  api.shutdown(id).catch(() => {});
}

export async function send(sessionId: string, content: ContentBlock[] | string, opts?: { fold?: string; inPlace?: boolean }) {
  const blocks: ContentBlock[] = typeof content === "string" ? [{ type: "text", text: content }] : content;
  return api.send(sessionId, blocks, undefined, undefined, undefined, undefined, opts?.fold, opts?.inPlace);
}

export function stopFocused() {
  const id = focusedSessionId();
  if (id) api.cancel(id).catch(() => {});
}

/**
 * ⌘S: put the composer's message (text and images) aside, press again on an empty composer to take it back — in any pane,
 * so a half-written prompt can move to another session or agent. One slot: stashing again replaces what was there.
 */
export function stashDraft() {
  const el = document.activeElement as HTMLElement | null;
  // The composer being typed in, else the one on screen in this view
  const paneId = el?.dataset.composer ?? currentView().composer();
  const box = paneId ? document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(paneId)}"]`) : null;
  if (!paneId || !box) return toast(t("actionsSessions.noComposer"));
  const { drafts, draftImgs, stash } = get();
  const text = drafts[paneId] ?? "";
  const imgs = draftImgs[paneId] ?? [];
  if (text.trim() !== "" || imgs.length > 0) {
    // A video still uploading gets its path written back into this pane's draft when it finishes; stashed, it'd stay pathless
    if (imgs.some((im) => im.mimeType.startsWith("video/") && !im.path)) return toast(t("actionsSessions.videoUploading"));
    set((s) => ({ drafts: { ...s.drafts, [paneId]: "" }, draftImgs: { ...s.draftImgs, [paneId]: [] }, stash: { text, imgs } }));
  } else {
    if (!stash) return toast(t("actionsSessions.noStash"));
    set((s) => ({ drafts: { ...s.drafts, [paneId]: stash.text }, draftImgs: { ...s.draftImgs, [paneId]: stash.imgs }, stash: null }));
  }
  requestAnimationFrame(() => {
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  });
}

/** The conversation in front of the user: the focused pane's, the focused tile's, the Work chat (views.ts). */
export const focusedSessionId = (): string | undefined => currentView().session();

/** 要你处理的会话：在等你的最优先，然后是出错的、跑完了没看的。 */
export function attentionList(): string[] {
  const { sessions, unread, layout } = get();
  // Muted groups (do not disturb) are left out: you go to them yourself
  const all = Object.values(sessions).filter((s) => !mutedSession(layout, s.id));
  const rank = (s: (typeof all)[number]) => (s.status === "waiting" ? 0 : s.status === "error" ? 1 : unread[s.id] ? 2 : 9);
  return all
    .filter((s) => rank(s) < 9)
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
    .map((s) => s.id);
}

export function stepAttention(delta: number) {
  const list = attentionList();
  if (!list.length) {
    toast(t("actionsSessions.noAttention"));
    return;
  }
  const cur = focusedSessionId();
  const i = cur ? list.indexOf(cur) : -1;
  const next = list[(i + delta + list.length) % list.length];
  focusSession(next);
}

/**
 * 对话里「排队中」那条插话的两个按钮：撤回（收回来，回调方放进输入框改）、立即发（收回后按 now 重发，打断它手上这一步）。
 * 已经被 agent 读到的收不回（按下去的那一刻它刚好读到），提示一下。撤回时返回收回的内容（字和图）。
 */
export async function withdrawSteer(sessionId: string, messageId: string, now: boolean): Promise<ContentBlock[] | undefined> {
  try {
    const r = await api.withdraw(sessionId, messageId);
    if (!r.withdrawn) {
      toast(t("actionsSessions.alreadyRead"));
      return;
    }
    const content = r.content ?? [];
    if (now) {
      await api.send(sessionId, content, undefined, true);
      return;
    }
    return content;
  } catch (e: any) {
    toast.error(e.message ?? String(e));
  }
}
