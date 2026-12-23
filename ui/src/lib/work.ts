import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { CODE, get as getApp, panelKeyOn, set as setApp, setConfig, useStore } from "@/lib/store";
import { syncWatch } from "@/lib/sync";
import { mountInfo } from "@/lib/mounts";
import type { SessionSummary } from "@/lib/types";

// The Work view per project (a layout "space": its Code workspaces plus its own Work). Each project has
// a Work directory (default project: <GERDR_DIR>/work, others: <GERDR_DIR>/projects/<id>/work) with its
// Work site and local functions, and its own Work agent: an ordinary session opened in that directory.
// The current conversation and the agent new ones use are kept per project in config (shared by devices).

// A project can have panels beyond its Work (server work.Runner: <project>/panels/<name>), each a whole Work of its own:
// its own functions, data, schedules and agent conversation. Everything here goes by the Work's key: the project's id
// for its own Work, "<project>/<panel>" for a panel. The layout (which project is on screen) goes by spaceOfKey.

/** The project a Work key belongs to. */
export const spaceOfKey = (key: string) => key.split("/")[0] || "default";
/** The panel of a key ("" = the project's own Work). */
export const panelOfKey = (key: string) => key.split("/")[1] ?? "";
const keyOf = (space: string, panel?: string) => (panel ? `${space}/${panel}` : space);

/** The panel on screen (Code too: "<space>/."). */
export const workProject = () => panelKeyOn(getApp());
export const useWorkProject = () => useStore((s) => panelKeyOn(s));

const dirs: Record<string, string> = {};
const dirP: Record<string, Promise<string>> = {};
export function workDir(project = workProject()): Promise<string> {
  if (dirs[project]) return Promise.resolve(dirs[project]);
  dirP[project] ??= api.work(project).then((r) => (dirs[project] = r.dir));
  return dirP[project];
}

/** Gerdr's own data folder, "" when unknown: its panels, add-ons and interface are in it, not places the person keeps work. */
export function gerdrDir(): string {
  const addons = getApp().addonsDir; // <GERDR_DIR>/addons
  const root = addons.replace(/[\\/]addons[\\/]?$/, "");
  return root === addons ? "" : root;
}

/** The folder panel `key` is in, which its assistant works in (server work.Runner.Dir); "" for Code, or when unknown. */
export function panelFolder(key: string): string {
  const [space, panel] = [spaceOfKey(key), panelOfKey(key)];
  const root = gerdrDir();
  if (!root || !panel || panel === CODE) return "";
  const at = space === "default" ? ["panels", panel] : ["projects", space, "panels", panel];
  return [root, ...at].join(root.includes("\\") ? "\\" : "/");
}

/**
 * The project a Work agent conversation belongs to, undefined for any other session. By its working directory — the Work
 * directory of a project (<GERDR_DIR>/work for the default one, <GERDR_DIR>/projects/<name>/work, server work.Runner.Dir) —
 * so an old conversation is recognised too, not just each project's current one.
 */
export function workProjectOf(sessionId: string): string | undefined {
  const c = getApp().config;
  for (const [p, id] of Object.entries(c.workSessions ?? {})) if (id === sessionId) return p;
  if (c.workSession === sessionId) return "default";
  const s = getApp().sessions[sessionId];
  const cwd = s?.cwd;
  // One the panel owns can work in the same directory (core PagesView's): it has a pane, it isn't the assistant
  if (!cwd || s.tags?.panel) return undefined;
  const known = Object.keys(dirs).find((p) => dirs[p] === cwd);
  if (known) return known;
  const root = getApp().addonsDir.replace(/\/addons\/?$/, ""); // <GERDR_DIR>/addons
  if (!root || root === getApp().addonsDir) return undefined;
  if (cwd === root + "/work" || cwd.startsWith(root + "/work/")) return "default";
  const rel = cwd.slice(root.length);
  const dp = rel.match(/^\/panels\/([^/]+)(\/|$)/);
  if (dp) return `default/${dp[1]}`;
  const m = rel.match(/^\/projects\/([^/]+)\/(?:work(\/|$)|panels\/([^/]+)(\/|$))/);
  return m ? keyOf(m[1], m[3]) : undefined;
}

/** The project's current Work conversation. The default project's used to live in config.workSession (before projects). */
export function workSessionOf(project: string): string | undefined {
  const c = getApp().config;
  return c.workSessions?.[project] ?? (project === "default" ? c.workSession : undefined);
}
/** The current Work conversation of panel `project` (unset: the panel on screen). */
export const useWorkSession = (project?: string) => {
  const shown = useWorkProject();
  const key = project ?? shown;
  return useStore((s) => s.config.workSessions?.[key] ?? (key === "default" ? s.config.workSession : undefined));
};

function setWorkSession(project: string, id: string) {
  setConfig({ workSessions: { ...getApp().config.workSessions, [project]: id } });
  syncWatch();
}

/**
 * The project's Work agent conversations (sessions opened in its Work directory), newest first. Not the ones the
 * panel's own code started (ctx.sessions.start tags them PanelTag): those run in the same directory too, e.g. the
 * Superagent's secretary, replaced dozens of times, filled the whole history and buried the agent's own chats.
 * `of`: that panel's (its assistant shown elsewhere: a pane's column, an Assistant section); unset, the one on screen.
 *
 * A panel of pages ("chat": true, core PagesView) has one set of conversations: those started from its list's + are
 * here too, and its assistant's are in its list. They are the same agent in the same directory, and in two sets the
 * person had to guess which to use, and found in neither what was said in the other (the person, 2026-12-22: "就有两套对话了").
 */
export function useWorkChats(of?: string) {
  const shown = useWorkProject();
  const project = of ?? shown;
  const [d, setD] = useState(dirs[project] ?? "");
  const sessions = useStore((s) => s.sessions);
  useEffect(() => {
    setD(dirs[project] ?? "");
    workDir(project).then(setD, () => {});
  }, [project]);
  return Object.values(sessions)
    .filter((s) => (s.tags?.panel ? s.tags.panel === project && oneSet(project) && !s.tags.bot && !s.parent : !!d && s.cwd === d))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Whether panel `key` has one set of conversations, its list's and its assistant's (useWorkChats). */
const oneSet = (key: string) => mountInfo(key)?.config?.chat === true;
/** What a new one with its assistant is tagged: the panel's own, once it has a list and panes of its own to show it in. */
const ownTags = (key: string) => (oneSet(key) && getApp().codeHosts[key]?.list === "replace" ? { tags: { panel: key } } : {});

/** The assistant's conversations from before they were one set with the list's (not tagged as the panel's): make them so. */
const adopted = new Set<string>();
export function adoptChats(key: string, chats: SessionSummary[]) {
  if (!("tags" in ownTags(key))) return;
  for (const s of chats) {
    if (s.tags?.panel || s.host || adopted.has(s.id)) continue;
    adopted.add(s.id);
    api.tagSession(s.id, { panel: key }).catch(() => adopted.delete(s.id));
  }
}

/** The agent new Work conversations in this project use: the one picked last in the chat header, else the global default. */
export function workAgent(project = workProject()): string {
  const c = getApp().config;
  const want = c.workAgents?.[project] ?? c.workAgent;
  const a = want && getApp().agents.find((x) => x.id === want && x.available);
  return a ? a.id : c.defaultAgent || "claude";
}

/**
 * A conversation nothing was said in yet: no event in its log and no title. The chat header leaves these out of the
 * history (they'd all read "新对话"), and a new chat reuses the current one instead of piling up another.
 */
export const isEmptyChat = (s: Pick<SessionSummary, "lastSeq" | "title">) => !s.lastSeq && !s.title;

const creating: Record<string, { agent: string; p: Promise<string> }> = {};

/**
 * Opens a fresh conversation for the project's Work agent and makes it the one on the right. Passing an
 * agent (an engine, or a role from Settings → Agent with its own prompt / skills / MCP / default model)
 * also makes it the project's default for later ones. If the current conversation is still empty and uses
 * that agent, it is kept: clicking "new" twice shouldn't leave an untouched chat behind.
 */
export function newWorkChat(agent?: string, project = workProject()): Promise<string> {
  if (agent && agent !== getApp().config.workAgents?.[project]) setConfig({ workAgents: { ...getApp().config.workAgents, [project]: agent } });
  const want = agent || workAgent(project);
  const prev = creating[project];
  if (prev?.agent === want) return prev.p;
  // A different agent picked while one is being created: let that finish first, then make this one
  const p: Promise<string> = (async () => {
    if (prev) await prev.p.catch(() => {});
    const cur = workSessionOf(project);
    const s0 = cur ? getApp().sessions[cur] : undefined;
    if (s0 && s0.agent === want && isEmptyChat(s0)) return s0.id;
    const dir = await workDir(project);
    // No title: a given one counts as the user's (CustomTitle) and would stop the automatic naming Code sessions get (hub/title.go)
    const s = await api.createSession({ agent: want, cwd: dir, ...ownTags(project) });
    setApp((st) => ({ sessions: { ...st.sessions, [s.id]: s } }));
    setWorkSession(project, s.id);
    return s.id;
  })().finally(() => {
    if (creating[project]?.p === p) delete creating[project];
  });
  creating[project] = { agent: want, p };
  return p;
}

/**
 * A new conversation with panel `project`'s Work agent that doesn't become the panel's current one: work handed over
 * from elsewhere, shown in a place of its own (layout edit's floating windows), so the chat the person keeps with the
 * agent on the right stays as it is.
 */
export async function startWorkChat(project: string): Promise<string> {
  const dir = await workDir(project);
  const s = await api.createSession({ agent: workAgent(project), cwd: dir, ...ownTags(project) });
  setApp((st) => ({ sessions: { ...st.sessions, [s.id]: s } }));
  return s.id;
}

export async function ensureWorkSession(project = workProject()): Promise<string> {
  const id = workSessionOf(project);
  if (id && getApp().sessions[id]) return id;
  return newWorkChat(undefined, project);
}

export function openWorkChat(id: string, project = workProject()) {
  setWorkSession(project, id);
}

/** Hand a task to the project's Work agent (opens one if there isn't any). The agent queues it if it's busy. Returns the conversation it went to. */
export async function askWorkAgent(text: string, project = workProject()): Promise<string> {
  const id = await ensureWorkSession(project);
  await api.send(id, [{ type: "text", text }]);
  return id;
}
