// What a local function gets as its second argument: `export async function name(input, ctx: Ctx)`.
// This file is the reference (gerdr installs and updates it; don't edit it). It declares globals, so no import is needed.
// Every async call finishes before the next line runs (there's no event loop): `await` works as usual.

/**
 * Text for people stored as a key and variables instead of a sentence: `key` is in this panel's dictionaries,
 * `i18n/zh.json` and `i18n/en.json` at the panel's root (flat `{ "mypanel.wait.came": "等到了：{what}" }`, keys
 * prefixed with the panel's name), `vars` fill its `{name}` placeholders and may be key texts too. Stored text is
 * shared by every device while each picks its own language, so Gerdr makes the sentence where it is shown.
 */
interface KeyText {
  key: string;
  vars?: Record<string, string | number | KeyText>;
}

/** What a conversation waits on a person for (`ctx.sessions.pending`). */
interface PendingRequest {
  session: string;
  reqId: string;
  kind: "permission" | "ask";
  /** One line, e.g. "审批：Bash rm -rf build", in the computer's language. */
  summary: string;
  /** ms */
  at: number;
  title: string;
  agent: string;
  cwd: string;
  /** permission: what it wants to do (input: the tool's arguments as the agent gave them: a command, a path…). */
  tool?: { title: string; kind?: string; input?: unknown };
  /** permission: the choices; answer with one's id. kind: allow_once / allow_always / reject_once / reject_always. */
  options?: { id: string; name: string; kind: string }[];
  /** ask: the questions. */
  questions?: { id: string; question: string; header?: string; options?: { label: string; description?: string }[]; multiSelect?: boolean; allowOther?: boolean }[];
}

/**
 * `wait` on `ctx.events.emit` / `reply`: hold the run up to this many ms (at most 5 minutes) for the add-on delivering
 * the event to say how it went — an add-on whose addon.json says "receipts": true (slack-me posting a message). Use it
 * where "sent" is shown to a person or an agent, so a post that failed doesn't look sent; the run (and the button
 * that called it) waits meanwhile.
 */
interface EventWait {
  wait?: number;
}

/**
 * How the add-ons delivering an event took it. none: nobody that answers took it (no add-on with receipts, or the
 * event was a duplicate), so there was nothing to wait for — it went out as before. done: delivered (`data`: what the
 * add-on says about it, slack-me: `{ channel, ts, link }`). failed: `error` says why (`by`: the add-on). timeout: no
 * answer yet; it may still go out — look later with `ctx.events.receipt(id)` rather than sending it again.
 */
interface EventReceipt {
  state: "none" | "pending" | "done" | "failed" | "timeout";
  error?: string;
  by?: string;
  data?: any;
}

interface Ctx {
  /** Resolve a commandDependencies entry of this panel's add-on to an absolute path for ctx.exec. */
  commandPath(name: string): string;
  /**
   * Runs a command-line tool. A non-zero exit isn't an error: look at `code`. Only a missing command, a timeout or a bad
   * `cwd` reject. The command and its arguments go apart, with no shell in between: put URLs and user input straight
   * into the array, never into a command string. For pipes: `ctx.exec('sh', ['-c', 'git log "$1" | head', '_', branch])`.
   * Commands are found on the user's login shell PATH; `node` works without one installed too (the Gerdr App's own, on
   * macOS and Windows). stdin is empty unless `input` is given. The command gets
   * `GERDR_PANEL` (this panel's key), so `gerdr panel run …` inside it reaches this panel whatever its cwd.
   */
  exec(cmd: string, args?: string[], opts?: ExecOptions): Promise<ExecResult>;
  exec(cmd: string, opts: ExecOptions): Promise<ExecResult>;

  /** Fetches 4 at a time, responses in order; a failed one is `{ ok: false, status: 0, url, error }` and doesn't fail the rest. */
  fetchAll(requests: (string | { url: string; method?: string; headers?: Record<string, string>; body?: string | object })[]): Promise<FetchResponse[]>;

  /** Parses HTML. */
  html(text: string): {
    find(selector: string): { tag: string; text: string; attrs: Record<string, string> }[];
    /** The visible text. */
    text(): string;
    markdown(): string;
  };

  /**
   * Calls an MCP tool (the `mcp__<server>__<tool>` an agent sees): structuredContent, else the text parsed as JSON, else
   * the text; a tool error rejects. Servers: gerdr's own (Settings → MCP), then Claude Code's, then Codex's. A platform's
   * data goes through its MCP when there is one; wrap it in one file (`local/_okr.ts`).
   */
  mcp: {
    (server: string, tool: string, args?: Record<string, unknown>): Promise<any>;
    /** What's configured: to show a feature only when its server is there, rather than guessing from errors. */
    servers(): { name: string; status: "enabled" | "disabled"; source: "gerdr" | "claude" | "codex" }[];
  };

  secrets: {
    /**
     * A key the user stored with `gerdr panel secret set NAME`; null when there's none (throw an error saying which
     * command to run). Pass it to commands through `exec`'s `env`, never as an argument; never log it.
     */
    get(name: string): string | null;
  };

  /**
   * Files in this panel's directory: data a function keeps between runs, exports, reports. Paths are relative with `/`;
   * no absolute paths, no `..`. All synchronous. Keep data in `user/data/`: `user/` is this person's and never shared (AGENTS.md).
   * For anything outside it (other repositories, the user's folders) use `ctx.dirs`.
   */
  fs: {
    /** This panel directory's absolute path. */
    root: string;
    /** Absolute directory of the supplying add-on, empty for standalone panels. */
    addonRoot: string;
    /** All levels down, skipping `.` entries and node_modules, 5000 at most; a missing dir is []. */
    list(dir?: string): FileInfo[];
    stat(path: string): FileInfo | null;
    /** The text, 10 MB at most. */
    read(path: string): string;
    /**
     * Creates directories. With the etag you read, a file changed since isn't overwritten: it throws. With create,
     * only a new file is written: of two runs at once one gets it and the other throws (a lock, a name to take).
     * Both throw an Error with code "PRECONDITION".
     */
    write(path: string, text: string, opts?: { etag?: string; create?: boolean }): { etag: string };
    mkdir(path: string): void;
    /** Throws if `to` exists. */
    move(from: string, to: string): void;
    /** Throws if `to` exists. */
    copy(from: string, to: string): void;
    /**
     * The folder `path`, right under user/ ("user/notes"), lives at `to` from now on: an absolute path in this project's
     * folder under ~/Gerdr (where ctx.artifacts' folders are). What was in it moves there, and it stays readable and
     * writable as `path`: for what the person should find among their own files, or that syncs with them. Throws when
     * both have files. Called again, it only points the link elsewhere. Missing on an older Gerdr.
     */
    link(path: string, to: string): void;
    /** Into the system Trash. */
    trash(path: string): void;
    /** Opens it with its app; reveal: shows it in Finder instead. */
    open(path: string, opts?: { reveal?: boolean }): void;
  };

  /**
   * A file anywhere on this computer, whatever is in it and however big: its facts, and what `fetch` takes as a body
   * (`fetch(url, { method: "PUT", body: ctx.file(path) })` sends the file itself, read as it goes). A relative path is
   * in this panel's directory. `fetch("file:///…")` reads one as if from the web.
   */
  file(path: string): { path: string; name: string; size: number; type: string; sha256: string };

  /**
   * One question to a model, answered as text: no tools, no conversation (for work, `ctx.sessions`). It goes through the
   * agents set up in Gerdr with their own accounts, so no key is needed. A string, or:
   * - agent: an id from `ctx.sessions.agents()`; left out, the default agent, or the first one that answers
   * - model: as that agent names it; left out, what its conversations use
   * - fast: a small quick model instead, for many simple questions
   * - web_search: it searches the web first (Claude Code, Codex); the answer is then an object, see LLMSearchAnswer
   */
  llm(q: string | (LLMQuestion & { web_search?: false })): Promise<string>;
  llm(q: LLMQuestion & { web_search: true }): Promise<LLMSearchAnswer>;

  /**
   * Web pages the function works on by itself, for sites with no API. The pages and actions of `gerdr browser`; pages
   * close when the run ends unless kept. Don't publish, send or pay on a site unless the user asked for exactly that.
   */
  browser: {
    /**
     * - profile: another of this project's browsers, with sign-ins of its own (one per account; letters, digits, `-`,
     *   `_`); left out, the project's own, which its agents and the Browser pane share
     * - chrome: true for the user's own Chrome (its extension asks them the first time a site is used), or a profile's
     *   id from `chrome()`; needs a url
     * - show: bring it up beside the panel for the user (a sign-in, a last look); they may click and type in it too
     * - keep: leave it open when the run ends
     */
    open(o: { url?: string; profile?: string; chrome?: boolean | string; show?: boolean; keep?: boolean; width?: number; height?: number }): Promise<BrowserPage>;
    /** The user's Chrome profiles connected now (Gerdr's extension in them), last used first. */
    chrome(): { id: string; name?: string; email?: string; sites?: string[] }[];
    /** Names of this project's own browsers opened before (`profile`). */
    profiles(): string[];
  };

  /**
   * Conversations with coding agents (the Code side of gerdr): hand a task to an agent and follow it.
   * A conversation started here is this panel's (tagged `panel`, and so is any one its agent starts): Code's own list
   * leaves it out, as it leaves out every panel's; show it in your page (or your CodeView list). It opens as a tab in
   * the project's Code layout (a panel with CodeView list="replace": in its own) — in the workspace for its directory
   * (or the closest one above it), else a new workspace for it (or nowhere: `workspace: "none"`, the usual choice) —
   * and keeps running when the page closes.
   */
  sessions: {
    /**
     * Opens a conversation in `cwd` and sends `prompt` as its first message. Resolves once it's sent (not when the agent
     * is done): follow it with `get`. To point the agent at other repositories, name them in the prompt.
     */
    start(opts: {
      /** Absolute or `~/…`. Must exist: check with `ctx.dirs.stat`. */
      cwd: string;
      prompt?: string;
      /** For a fresh conversation opened by the person, let slow agents (Codex, external ACP) start while they type the first message. */
      prepareInBackground?: boolean;
      /** `claude`, `codex`, `native`, or a variant's id from settings. Default: the user's default agent. */
      agent?: string;
      /**
       * The conversation's fixed name: no auto title, kept through /clear and when carried on (`continueFrom`). Without
       * one it is named after what it is asked, and a long-lived conversation gets named after its first request.
       */
      title?: string;
      /** Permission mode (claude: default / acceptEdits / plan / auto; codex: ask / auto / read-only). Default: the user's default, unless that one approves everything. */
      mode?: string;
      /**
       * The model, as the agent's model picker lists it (claude: `sonnet` / `haiku` / …; codex and native: their own
       * ids; `agents()` lists them with their names and versions). Default: the user's default for that agent. One the agent doesn't offer is an error that lists the ones it does.
       */
      model?: string;
      /** Thinking effort (`low` / `medium` / `high` / …, whatever the agent and model offer). Default: the user's default. */
      effort?: string;
      /**
       * The session handing it the work (its `parent`). Default: the session that called this function, if any (an agent
       * running `gerdr panel run …` or calling it as a tool), so chains of who-started-whom stay unbroken.
       */
      parent?: string;
      /**
       * Which Code workspace it goes in: a workspace id from `ctx.workspaces.list()`, or `"new"` for a new one named
       * after the directory. Default: the workspace whose directory is `cwd` (or the closest one above it), else a new one.
       * `"none"`: no tab in Code at all, for a conversation the page shows itself (`SessionChat` from @gerdr/core);
       * going to it in Code (openInCode) opens a tab then.
       */
      workspace?: string;
      /** Switch the open windows to it. Default false: don't pull the user away from what they're doing. */
      focus?: boolean;
      /** Labels to find it by later (`list({ tags })`), e.g. `{ task: "t12", mr: "group/repo/34" }`. Gerdr gives them no meaning. */
      tags?: Record<string, string>;
      /**
       * A session that gets a message each time this one stops (finished its turn, waiting for a person, failed), with
       * its reply: `"work"` = this panel's agent conversation, else a session id. Reports wait while the target
       * is busy and go as one message, so the coordinator isn't blocked on the worker nor has to poll it.
       */
      reportTo?: string;
      /**
       * Files and folders on this machine sent with the first message, as Gerdr's own input box sends them: an image as the image,
       * anything else as a link to its path that the agent opens with its tools. A page gets a path for a file the user pasted,
       * dropped or picked by POSTing it to `/api/fs/upload?name=<file name>` (body = the file; returns { path }).
       */
      attachments?: string[];
      /**
       * A file whose text is added to the agent's system prompt (absolute, e.g. under `ctx.workspace.dir`). Read again
       * whenever the agent starts again (claude restarts an idle process within ~15 minutes, codex each thread resume,
       * native every call), so rewriting the file changes its instructions without a message in the chat or a new
       * conversation. For a long-lived conversation the person reads (an assistant, a secretary): the rules stay out of
       * the chat. The started session has `systemFile` set when this Gerdr took it (an older one ignores the option).
       */
      systemFile?: string;
      /**
       * Do not disturb from the start: its turns ending, its questions and inbox items about it notify nobody (system
       * notifications, the phone App); it still turns unread. For a conversation the person reads when they choose to
       * (an always-on secretary), not one whose stops they must hear about. Change it later with `mute`.
       */
      muted?: boolean;
      /**
       * A conversation this new one carries on (any agent, the same one too): its chat is copied above a notice, and
       * the first message brings it along to the agent, hidden in the chat. For replacing a conversation that broke or
       * must restart (another agent or model) while the person keeps reading one conversation. It must not be running.
       */
      continueFrom?: string;
      /**
       * With `continueFrom`: a fork the person asked for (useCodeStart hands you `fork` / `forkText`), not a
       * replacement. The same engine copies the agent's own session (`forkText`: the chat as text instead), and the
       * original may be running: the fork takes everything before its running turn. `forkBefore`: forked from a
       * reply ("Fork from here"), the fork ends right before this user message, the one after that reply.
       */
      fork?: boolean;
      forkText?: boolean;
      forkBefore?: string;
      /**
       * Where the agent puts what it makes that isn't committed (images, reports, drafts, copy): a folder from
       * `ctx.artifacts.folder` for the task it works on. Its prompt names it and its sandbox may write there. Default:
       * its repository's artifacts folder (`~/Gerdr/<project>/<repo>/`), shared by every conversation in that repository.
       */
      artifactsDir?: string;
      /** The first message (prompt): as `send`'s `fold` / `show`. */
      fold?: string;
      show?: boolean;
    }): Promise<Session>;
    /**
     * The agents and roles `start` takes as `agent`. A role (one the user set up in Settings → Agent) has a `base`
     * (claude / codex / native) and usually a `prompt`: what it's for, in the user's words — what to pick it by.
     */
    agents(): AgentInfo[];
    /**
     * Waits until one of these conversations moves — something new in it (a message, the agent's text as it streams, a
     * tool call) or its status — and resolves with the ids that moved; [] when `timeout` (ms, default 30 s, at most
     * 60 s) passes first. Pushed by gerdr as the chat follows a conversation: follow conversations with it in a loop
     * instead of polling `get` / `read`. Rejects when none of them exists.
     */
    changed(ids: string[], opts?: { timeout?: number }): Promise<string[]>;
    /**
     * What a conversation this panel started waits on a person for (its status is `waiting`), oldest first: an
     * approval (`kind: "permission"`: the `tool` it wants to run and the `options` to answer with) or a question
     * (`kind: "ask"`: `questions`, answered by id with option labels). For showing it somewhere the chat isn't — a
     * teammate's screen, a phone — and taking the person's answer back with `answer`. Throws for a conversation
     * another panel or a person started.
     */
    pending(id: string): PendingRequest[];
    /**
     * Answers one of `pending(id)` for a person, as the chat's card would: `{ optionId }` (one of the request's
     * options) for an approval, `{ answers: { [questionId]: string[] } }` or `{ skip: true }` for a question. Throws
     * when called by an agent (a tool, or `gerdr panel run` from a conversation): an agent must never approve its
     * own requests or another's. Answer only on a person's word: a click on the page, what they sent through a stream.
     */
    answer(id: string, reqId: string, answer: { optionId: string } | { answers: Record<string, string[]> } | { skip: true }): void;
    /**
     * With `reply`: what the agent said since the last message sent to it (its text around every tool call), and
     * `finalReply`: only its last stretch, after the last tool call — what it said once the work was done, for passing
     * a turn's result on without its running notes. null when there's no such conversation.
     */
    get(id: string): (Session & { reply: string; finalReply: string }) | null;
    /**
     * What was said in a conversation on this computer, oldest first: the person's messages and the agent's text (no
     * tool calls, no subagents), the last `last` of them (default all). `from`: the session that sent a message, when an
     * agent did. `voice`: a line said on a live voice call (as agent: the voice assistant's). null when there's no such conversation. For showing a conversation where Gerdr's chat can't, e.g. to
     * people on other computers through the panel's own server.
     */
    read(id: string, opts?: { last?: number }): { role: "user" | "agent"; text: string; at: number; from?: string; voice?: boolean }[] | null;
    /**
     * Every conversation, most recently active first; with `cwd`, only the ones in that directory; with `tags`, only
     * the ones carrying all of them (`""` as the value: any value). Other computers' (hosts in Gerdr's settings) come
     * after this one's, as `<host>:<id>`, their `reportTo` / `parent` pointing back here when a session here started them.
     */
    list(opts?: { cwd?: string; tags?: Record<string, string> }): Session[];
    /**
     * Sends another message. A running conversation gets it at its next pause (between steps); a closed one is opened again.
     * `"work"` = this panel's agent conversation (e.g. to hand it something to decide).
     * `now`: right away, like the input box's "send now" — a running command moves to the background and the agent
     * reads the message at once, so a worker busy with a long step still takes it.
     * `fold`: the chat shows the message folded to this one line, a click opens all of it; the agent gets the whole
     * text either way. For inputs code hands an agent that the person reading its chat skips (a message to triage, a
     * check's findings). Without `fold`, a message from code folds to its first line anyway (only what a person types
     * shows whole, besides the agent's own replies); `show: true` shows it whole, for what the person should read (a
     * worker's answer passed on, their own words relayed).
     * `foldText`: `fold` as a key of this panel's dictionary with its variables (`{ key, vars }`, see `KeyText`):
     * each device shows the line in its own language; `fold` is what shows where it can't.
     */
    send(id: string, text: string, opts?: { attachments?: string[]; now?: boolean; fold?: string; foldText?: KeyText; show?: boolean }): Promise<Session>;
    /**
     * Leaves `text` for the conversation's next message, whoever sends it (the person typing in its chat, `send`,
     * another agent): it goes in front of that message, not as a turn of its own, and the chat shows it as one line
     * (`fold`, else its first line) above it. For what the agent should hear but isn't worth waking it for ("the
     * user ignored your question"). Once per message: after it went, it's gone. The same `key` (your panel's own)
     * replaces a note that hasn't gone yet; `""` as the text takes it back.
     * With `now: true`, first try an urgent interjection into the active turn. Idle sessions and agents that can't
     * safely accept it keep the note for the next message.
     */
    note(id: string, key: string, text: string, opts?: { fold?: string; now?: boolean }): void;
    /**
     * Stops its agent and takes it off the screen, like closing its tab: the conversation is kept and `send` carries on
     * from where it was. For a worker whose task is done or parked, so it stops holding a process.
     */
    close(id: string): Promise<void>;
    /** Changes its tags: a value sets that key, `""` removes it, keys not named stay. */
    tag(id: string, tags: Record<string, string>): Session;
    /** Do not disturb for that conversation (see start's `muted`); `false` turns it off again. */
    mute(id: string, on?: boolean): Session;
  };

  /**
   * The person's notes per repository, kept by Gerdr and shared by every project: what agents learned from them about
   * one repository that isn't in it (ships without an MR, who merges, who approves a release). Gerdr puts a repository's
   * notes into every session working in it (or in a worktree of it), whoever started the session, and lists the other
   * repositories' files — so a panel writes here and doesn't inject them itself. `repo`: an absolute path; a
   * subdirectory or a worktree counts as its repository. `text`: plain "- " lines, "" when there are none.
   */
  repoMemory: {
    list(): RepoNotes[];
    read(repo: string): RepoNotes;
    /** Replaces them all ("" removes the file). */
    write(repo: string, text: string): RepoNotes;
    /** One "- " line, unless the same fact (ignoring a trailing "（…）") is already there: `added` false then. */
    add(repo: string, line: string): RepoNotes & { added: boolean };
  };

  /**
   * The project layer of the person's memory (Gerdr's docs/dev/MEMORY.md) for this panel's project: one fact per .md,
   * MEMORY.md the index. Gerdr puts the index into every conversation of the project, so what holds for all this
   * panel's work (its rules for every task) goes here and the panel doesn't inject it itself. Absent on a Gerdr from
   * before 2026-12-14.
   */
  projectMemory?: {
    dir: string;
    /** Its index lines: `text` is the one-line fact. */
    list(): { file: string; text: string; line: string }[];
    /** One fact, unless it is there already: `added` false. */
    add(text: string): { path: string; added: boolean };
    /** An entry (its file name) and its index line. */
    remove(file: string): void;
  };

  /** The Code side's workspaces (not this panel: that's `ctx.workspace`). */
  /**
   * Artifacts: a folder per thing your panel tracks (a task) for what its work leaves that isn't committed —
   * generated images and videos, reports, drafts, copy to publish — plus records of what isn't a file here (a PR, a
   * folder made elsewhere, a short text). Folders live under `~/Gerdr/<project>/` where people find them in Finder;
   * they are created the first time something goes in. Show one on a page with `ArtifactsFolder` from @gerdr/core;
   * give it to the worker with `ctx.sessions.start({ artifactsDir })`. Conventions inside (which files, which
   * subfolders) are prose in your skills, not code.
   */
  artifacts: {
    /**
     * The folder of the thing `key` (e.g. a task id), named `name` (its title) under `under` (e.g. "任务" / "Tasks") in
     * the project's artifacts directory. Stable: once it exists it is found by id, even after the person renamed or
     * moved it in Finder. `exists` false until something is put there. The path is reserved for `key` once returned
     * (no other key gets it). `untitled`: the thing has no name of its own yet (e.g. a conversation named after its
     * first message): the folder waits under a hidden name until `rename` gives it one.
     */
    folder(opts: { key: string; name?: string; under?: string; untitled?: boolean }): { path: string; exists: boolean; id?: string };
    /**
     * The thing was renamed: its folder takes the new name when it is free (created first if it doesn't exist yet),
     * and the old path stays as a link to it, since a conversation given the old path keeps using it. Conversations
     * working in it (their working directory or artifacts folder in it) move along, from their agent's next start.
     * → where it is now ("" = it has none). A thing whose title changes often is better given a folder named by its
     * id (`folder({ key: id, name: id })`) and never renamed: its agent's path never changes under it.
     */
    rename(key: string, name: string): string;
    /** The folder's records, oldest first. [] when it doesn't exist. */
    items(path: string): ArtifactItem[];
    /**
     * Adds a record (creating the folder). `file`: a path inside the folder, pinned. `supersedes`: the new record takes
     * that one's place (it is deleted). `retire` with `supersedes`: only deletes that record.
     */
    record(
      path: string,
      item: { kind: "link" | "path" | "text" | "file" | "retire"; label?: string; url?: string; path?: string; text?: string; supersedes?: string },
    ): ArtifactItem;
  };
  /**
   * herdr (a terminal workspace manager) on this computer: its agent panes, to bring them in a panel's own way (Code
   * has its own 从 herdr 导入, which keeps herdr's layout). Rejects when herdr isn't installed.
   */
  herdr: {
    /**
     * Its agent panes (plain terminals left out). `existing`: a Gerdr conversation that already is it. `skip`: why it
     * can't be brought in (no session id: the agent started before herdr's integration was installed, an agent Gerdr
     * doesn't run…).
     */
    panes(): Promise<{ pane: string; workspace: string; tab: string; agent: string; cwd: string; title: string; status: string; existing?: string; skip?: string }[]>;
    /**
     * Each pane's agent session resumed as a conversation of this project's, history and all, with no tab in Code
     * (show it, or carry it on with `ctx.sessions.start({ continueFrom })`). A Codex thread still open in herdr comes
     * in as a copy, the one there left as it is. One entry per pane, in order: `session`, or `error`.
     */
    import(panes: string[]): Promise<{ pane: string; session?: string; error?: string }[]>;
  };
  workspaces: {
    /** This project's workspaces in their order; `all`: every project's. */
    list(opts?: { all?: boolean }): Workspace[];
  };

  /**
   * Directories anywhere on disk, read-only: for picking where a task runs and learning what a repository is.
   * Paths are absolute or `~/…`.
   */
  dirs: {
    /** The user's home directory. */
    home(): string;
    /** Directories conversations ran in and workspaces point at, most recently used first: the user's projects. */
    recent(): { path: string; /** ms; 0 for a workspace's directory no conversation used */ lastUsed: number; source: "session" | "workspace" }[];
    /** The folders in a directory (dot folders skipped), by name. Throws when it doesn't exist. */
    list(path: string): { name: string; path: string; /** a git repository */ git: boolean }[];
    /** null when nothing's there. */
    stat(path: string): { path: string; dir: boolean; git: boolean } | null;
    /** A text file (a README, a CLAUDE.md), cut at `max` bytes: 64 KB by default, 1 MB at most. null when missing. */
    read(path: string, opts?: { max?: number }): string | null;
  };

  /**
   * Events (FUNCTIONS.md "On an event"): things that happened outside a conversation, one record for every source.
   * A poll on a schedule emits what it found; triggers/*.json (here or in any panel), watching sessions and add-ons
   * get it. Give a stable `id` and finding the same thing on the next poll emits nothing (`fresh: false`).
   */
  events: {
    emit(e: {
      /** Stable id of this happening ("gitlab:note:123"); one already seen is dropped. Leave out to always emit. */
      id?: string;
      /** Who it comes from: gitlab, ci, slack… [A-Za-z0-9._-], no "/". */
      source: string;
      /** What happened, dotted: mr.note, pipeline.failed, message. */
      kind: string;
      /** What it is about (group/repo!34, a channel id): what subscribers narrow by. */
      key?: string;
      /** Who did it, in the source's own identities (a GitLab username); leave out when nobody did (a pipeline). */
      actor?: string;
      title?: string;
      text?: string;
      url?: string;
      data?: unknown;
      /**
       * Where an answer goes, for a panel that is itself a source (a team's task panel): subscribers answer with
       * `ctx.events.reply`, which emits `{ kind, data: data + their fields + text }` for a trigger of yours to take.
       */
      reply?: { kind: string; data?: unknown };
    }, opts?: EventWait): { event: GerdrEvent; fresh: boolean; receipt?: EventReceipt };
    /** Oldest first. since: unix ms (default: the last 24 hours); on: "source/kind" with * globs; limit: the newest n (100). */
    list(q?: { since?: number; on?: string; key?: string; limit?: number }): GerdrEvent[];
    /**
     * What can be subscribed to, for a picker ("which events make a task?"): what the switched-on add-ons say they
     * emit, then source/kinds seen in the last 30 days. Never list sources by name in code: whoever has no Slack
     * add-on sees no Slack.
     */
    catalog(): {
      on: string;
      title?: string;
      description?: string;
      addon?: string;
      canReply?: boolean;
      /** ms, latest seen */
      seen?: number;
      /**
       * Parts of it its add-on says a subscriber may take alone (the email add-on: one per mailbox), as key patterns
       * to offer as choices for a trigger's `key` — rather than asking the person to write one.
       */
      scopes?: { key: string; title?: string }[];
    }[];
    /**
     * Answers an event through its own reply address (`event.reply`, set by the source: a chat message's thread),
     * the same way for every source. `data` adds fields the source understands. Throws when the event has none.
     */
    reply(event: GerdrEvent, text: string, data?: Record<string, unknown>, opts?: EventWait): { event: GerdrEvent; fresh: boolean; receipt?: EventReceipt };
    /**
     * How an event went so far, without waiting: after a `wait` that ended in `timeout` (the add-on was still at it),
     * look again by its id — a status your page polls. Kept an hour; `none` past that, or when nobody answers.
     */
    receipt(id: string): EventReceipt;
  };

  /**
   * What a source last said one thing is like (an add-on with "states": the GitLab one reports MRs), or null when
   * nobody waits on it yet (add-ons only look at what is waited on). To wait until a condition on it holds, write a
   * trigger with `source`, `key` and `until` (FUNCTIONS.md, "Waiting for a state"); read this first to write the
   * condition from the values now (`reviews > 3` when there are 3).
   */
  states: {
    get(source: string, key: string): { state: Record<string, unknown>; detail?: string; url?: string; /** unix ms */ at: number } | null;
  };

  /** Progress the page shows while the function runs (and `gerdr panel run` prints). */
  progress(p: { done?: number; total?: number; message?: string }): void;
  /** A log line, shown live and kept in the run log (like console.log). Never log keys, cookies or tokens. */
  log(...args: unknown[]): void;
  /** Waits; 60 s at most per call. */
  sleep(ms: number): Promise<void>;
  /** Who called this function: as a panel tool (`export const tools`), the conversation's id; otherwise "". */
  caller: { session: string };
  /**
   * What on this panel needs the user, in Gerdr's inbox (every device) and the phone's notifications: a task asking
   * something, a step only they can do. `set` takes the whole current list each time; an item no longer in it is done
   * and leaves the inbox. Same `id` = same item (notified once). `session`: the conversation it's about, opened from the
   * item (back in this panel when the panel started it). Without one, opening the item shows this panel and hands
   * its page the `id` (@gerdr/core onShowInboxItem) to show that thing. At most 50.
   */
  inbox: {
    /** titleText / bodyText: title / body as a key of this panel's dictionary (`KeyText`), shown in each device's
     * language; title / body show where it can't (notifications, an older Gerdr). */
    set(items: { id: string; title: string; body?: string; titleText?: KeyText; bodyText?: KeyText; session?: string }[]): void;
  };
  /**
   * This panel's folders kept in object storage (S3, R2, MinIO: the person adds them in Settings → Storage) and so on
   * every computer whose panel syncs under the same name. The files stay plain files; Gerdr moves changes both ways
   * by itself. One sync per panel. Missing on an older Gerdr: check `ctx.sync` first.
   *
   * Write a trigger on "gerdr/sync.attention" (data: { unplaced, missing, conflicts }) to say where a folder made on
   * another computer goes here (`place`). A page follows the status with `usePanelChange("sync")`. A folder of
   * ctx.artifacts keeps its identity: `ctx.artifacts.folder` finds it on the other computer by the same key.
   */
  sync: {
    /** This computer as the others see it, and the storages there are (never their secret keys). */
    info(): { computer: { id: string; name: string }; storages: { id: string; name: string; endpoint: string; bucket: string; prefix?: string }[] };
    /** How it stands; null when this panel doesn't sync. */
    get(): SyncStatus | null;
    /**
     * Starts it, or changes it. `name`: its folder in the storage (letters, digits, `.` `_` `-`); `roots`: a name for each
     * folder → its absolute path here (one that isn't there is made). `merge`: a function of this panel ("sync.merge")
     * asked when two computers changed the same text file: it gets { path, base, noBase, mine, theirs, by } and returns
     * the merged text, or null to keep both.
     */
    set(o: { storage: string; name: string; roots: Record<string, string>; merge?: string }): SyncStatus;
    /** Adds folders, or says where one is now. */
    place(roots: Record<string, string>): SyncStatus;
    pause(on: boolean): void;
    /** Compares both sides now. `deletes`: yes, the files in `held` were meant to be deleted everywhere. */
    now(o?: { deletes?: boolean }): void;
    /** Ends it; the files stay on both sides. */
    off(): void;
    /** What the storage has under a name, before joining: path (`<root>/<path>`) → sha256. */
    peek(o: { storage: string; name: string }): { exists: boolean; /** this computer synced with it before */ joined: boolean; files: Record<string, string>; computers: string[]; bytes: number };
  };

  /**
   * A red dot or a number on this panel's button in the rail: something new here (a board changed, new messages).
   * Only a mark: nothing in the inbox, no notification (for what needs the user, use `inbox`). It stays until the user
   * opens the panel, or until cleared. Every window shows the same; also `gerdr panel badge` from the command line.
   */
  badge: {
    /** A number (> 0; shown as 99+ past 99), `true` for a plain dot, `null` / `false` / 0 for none. */
    set(value: number | boolean | null): void;
    /** n more (default 1) on top of what it shows, e.g. one per change seen; a dot counts as 0. */
    add(n?: number): void;
    clear(): void;
  };
  /**
   * Intakes: the kinds of work a panel takes from elsewhere, declared in its `intakes/<id>.json`
   * (`{ "name", "description", "fn" }`; the person switches one off with a copy in `user/intakes/` with `"off": true`).
   * Whoever receives everything (the Superagent's secretary) hands a thing to the panel that owns that kind of work
   * instead of doing it in a generic conversation. Also `gerdr panel intakes` / `gerdr panel intake <key> "<text>"`.
   */
  intakes: {
    /** Every panel's intakes that are on, this one's included. */
    list(): Intake[];
    /**
     * Hands work to an intake (key `<panel>:<id>`): runs its function with the input, `from.panel` set to this panel
     * unless given, and resolves with what it returned (by convention `{ summary, session?, folder? }`).
     */
    send(key: string, input: IntakeInput): Promise<any>;
  };
  /** This panel: its id, this directory, where its run logs are. */
  workspace: { project: string; dir: string; logs_dir: string };
  /**
   * The language for text people read that a function returns or writes (card titles, inbox lines, errors, labels):
   * called from a page, that device's interface language; from a schedule, a trigger or an agent's tool call, the
   * computer's (Gerdr's backend texts use it too). A page's own text follows `locale()` from "@gerdr/core".
   */
  locale: "zh" | "en";
}

interface LLMQuestion {
  prompt: string;
  system?: string;
  agent?: string;
  model?: string;
  fast?: boolean;
}

interface LLMSearchAnswer {
  text: string;
  /** The pages the answer links to. */
  sources: { url: string; title: string }[];
  /** What it looked up, in order: searches (queries, the pages they gave) and pages opened (url). */
  searches: { type: "search" | "open_page"; queries: string[]; url: string; sources: string[] }[];
  /** "" and 0 when the agent doesn't say. */
  model: string;
  tokens: number;
  /** The agent that answered. */
  agent: string;
}

/** A page opened with `ctx.browser.open`. */
interface BrowserPage {
  id: number;
  /**
   * Any `gerdr browser` action with its arguments: snapshot (an outline with refs) / text / screenshot / click / hover /
   * drag / type / key / fill / scroll / wait / goto / back / forward / reload / console / network / body / upload /
   * resize / dialog. E.g. `act("goto", { url })`, `act("click", { target: "e12" })`, `act("wait", { selector, timeout })`,
   * `act("key", { keys: ["Enter"] })`, `act("upload", { target, files })`. image: base64, for screenshot.
   */
  act(action: string, args?: object): Promise<{ text: string; image?: string; mime?: string }>;
  /** Any Chrome DevTools command: `cdp("Page.captureScreenshot", { format: "png" })`. */
  cdp(method: string, params?: object): Promise<any>;
  /** JavaScript in the page; its value (promises are awaited). A string: the page can't see the function's variables. */
  eval(expr: string): Promise<any>;
  /** The page's address now. */
  url(): string;
  /** Keep the answers the page's own scripts get (fetch / XHR) from addresses containing this. Call it before they ask. */
  listen(pattern: string): void;
  /** The kept ones whose address contains pattern, once there are `min` (1; 0 doesn't wait), else it fails after timeout ms (30000). */
  responses(pattern: string, opts?: { min?: number; timeout?: number }): Promise<{ url: string; status: number; text: string; json?: any }[]>;
  /** Bring it up beside the panel for the user. */
  show(): Promise<void>;
  /** Leave it open when the run ends. */
  keep(): void;
  close(opts?: { keep?: boolean }): Promise<void>;
}

interface ExecOptions {
  /** Relative to this panel's directory and can't leave it: for another repository pass its path as an argument (`git -C ~/dev/x`). */
  cwd?: string;
  /** stdin. */
  input?: string;
  /** ms; 30 s by default, 10 min at most. The whole process tree is killed on timeout or stop. */
  timeout?: number;
  /** Added to gerdr's environment: pass keys here (`{ TOKEN: ctx.secrets.get('TOKEN') }`). */
  env?: Record<string, string>;
}

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** stdout / stderr keep 10 MB each. */
  truncated: boolean;
}

interface FetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<any>;
  arrayBuffer(): Promise<ArrayBuffer>;
  timing: { ttfb_ms: number; total_ms: number };
  /** The body was over 10 MB and got cut. */
  truncated: boolean;
  error?: string;
}

interface FileInfo {
  path: string;
  dir: boolean;
  size: number;
  /** ms */
  mtime: number;
  etag: string;
  /** From `stat`: where it is, when it is in a folder linked elsewhere (`link`). Show the person this path. */
  real?: string;
}

interface GerdrEvent {
  id: string;
  source: string;
  kind: string;
  key?: string;
  /** Who did it, in the source's own identities (a Slack member id); absent when nobody did (a pipeline). */
  actor?: string;
  title?: string;
  text?: string;
  url?: string;
  data?: any;
  /** Where an answer goes (ctx.events.reply uses it); absent when there's nowhere to answer. */
  reply?: { kind: string; data?: any };
  /** unix ms */
  at: number;
  /** How many triggers deep it was emitted; past 4 it isn't handed on (two triggers feeding each other stop). */
  depth?: number;
}

interface AgentInfo {
  id: string;
  name: string;
  /** A role's engine: claude / codex / native. Absent for those three themselves. */
  base?: string;
  /** Found on this machine (a CLI that isn't installed can't start). */
  available: boolean;
  /** A role's own instructions: what it is for. */
  prompt?: string;
  /**
   * What `sessions.start` takes as `model`, with the name the model picker shows: `{ id: "fable", name: "Fable 5.2" }`.
   * The id is often an alias, the name says which version it is now. Absent until this kind of agent has run once here.
   */
  models?: AgentChoice[];
  /** What `sessions.start` takes as `effort` (low / medium / high …); absent like `models`. */
  efforts?: AgentChoice[];
  /** What `sessions.start` takes as `mode` (each agent names its own: codex's differ from claude's); absent like `models`. */
  modes?: AgentChoice[];
  error?: string;
}

interface AgentChoice {
  id: string;
  name: string;
  /** The picker's hint; the agent's default one says so here (claude: "默认 · …"). */
  description?: string;
}

interface Session {
  id: string;
  title: string;
  /** Which agent: claude / codex / native / a variant's id. */
  agent: string;
  cwd: string;
  /** waiting: it asks the user something (an approval, a question) — they answer in gerdr's window; `waiting` says what. */
  status: "starting" | "running" | "waiting" | "idle" | "error";
  waiting?: string;
  /** ms: since when it's been waiting for a person (only while waiting). */
  waitingSince?: number;
  /** What it waits on: "permission" (an approval only a person may give) or "ask" (a question: a message answers it). */
  waitingKind?: "permission" | "ask";
  /** ms: when the running turn started (only while running). */
  turnStartedAt?: number;
  /**
   * How full its context is, as the composer shows it (tokens in it now, the window's size). Absent until the agent
   * has reported it. Sending `/compact` (claude, codex, native) shrinks it.
   */
  context?: { tokens: number; window: number };
  /** Slash commands advertised by the agent, without the leading slash. Skills are excluded. Available through sessions.get. */
  commands?: string[];
  /**
   * The last turn came from the user typing in this conversation (not from code or another agent): they've read
   * its reply. E.g. a board shouldn't ask them to "come and look" at an answer to their own question.
   */
  byPerson?: boolean;
  /**
   * The last message a person typed in this conversation, and when (ms). For following a session from outside its
   * chat: a board can show what the user told its worker there. Gone after Gerdr restarts until they type again.
   */
  personSaid?: { text: string; at: number };
  /**
   * How its last turn ended: "end_turn" (normally), "cancelled" (someone pressed stop or closed it; Gerdr restarting
   * mid-turn too, with the reason in `stopError`), "error", "max_tokens"… Unset while a turn runs or before the first
   * one. Available on both sessions.list and sessions.get without loading the full log.
   */
  stopReason?: string;
  /** Error recorded on the last turn_end (e.g. "Gerdr restarted and this turn was interrupted"), when any. */
  stopError?: string;
  /**
   * Tail of the newest non-empty main-agent text paragraph (up to ~500 characters), kept in memory so list views
   * can show a one-line preview without calling sessions.get / sessions.read on every session.
   */
  lastText?: string;
  error?: string;
  /** See `sessions.start`; `{}` when it has none. */
  tags: Record<string, string>;
  /**
   * What it started that runs on its own: subagents (type local_agent; toolCallId names its conversation — a page
   * shows it with SessionChat's `sub`) and background commands. The agent keeps only the latest finished ones.
   */
  tasks?: SessionTask[];
  /** The session it reports to, if any. */
  reportTo?: string;
  /** Do not disturb is on for it (sessions.start's `muted`, sessions.mute). */
  muted?: boolean;
  /**
   * The session that started it (an agent's `gerdr session new`, or a function that agent ran). Follow `parent` up and
   * look for sessions whose parent is this one to draw who handed what to whom, any number of levels deep.
   */
  parent?: string;
  /**
   * The conversation this one carries on with another agent (the person switched agents in its pane's menu; the old
   * one stays). It keeps the old one's tags (but `task`), skills and instructions, so it stays in your panel; a panel
   * that keeps a conversation's id (a page's chat) should move to this one. Also in the `gerdr/session.*` trigger
   * event's data as `continues`. Not set for a fork.
   */
  continues?: string;
  /** ms */
  createdAt: number;
  /** ms: the last thing that happened in it (a message, agent output, an approval). */
  updatedAt: number;
}

interface SessionTask {
  id: string;
  /** local_agent (a subagent), local_bash (a background command), … as the agent reports it. */
  type: string;
  description: string;
  /** The subagent's kind (Explore, general-purpose…). */
  subagent?: string;
  /** The tool call that started it: a subagent's conversation is that call's. */
  toolCallId?: string;
  /** Started by a subagent (its toolCallId), not by the agent itself. */
  parent?: string;
  background: boolean;
  /** running | completed | failed | killed … */
  status: string;
  progress?: string;
  /** ms */
  startedAt: number;
  endedAt?: number;
}

interface Workspace {
  id: string;
  name: string;
  /** Where its new tabs open; "" when it has none. */
  cwd: string;
  /** The project (gerdr session) it belongs to. */
  project: string;
  /** The conversations in its panes. */
  sessions: Session[];
}

/** A repository's notes (ctx.repoMemory). */
interface RepoNotes {
  repo: string;
  /** The file (<GERDR_DIR>/repo-memory/…md): the person edits it there too. */
  path: string;
  text: string;
}

/** One record of an artifacts folder. */
interface ArtifactItem {
  id: string;
  kind: "link" | "path" | "text" | "file";
  label?: string;
  url?: string;
  /** path: absolute; file: relative to the folder */
  path?: string;
  text?: string;
  at: number;
  /** the conversation that recorded it */
  session?: string;
}

/** One panel's intake (`intakes/<id>.json`), as ctx.intakes.list() gives it. */
interface Intake {
  /** `<panel>:<id>`, what ctx.intakes.send takes. */
  key: string;
  /** The panel's key (`default/content`). */
  panel: string;
  id: string;
  name: string;
  /** What work it takes: what a router judges by. */
  description: string;
  /** The panel's function it runs (`favorites.intake`); or, for a bot made without code, `prompt` instead. */
  fn?: string;
  /** With fn: the function its + calls to open an empty conversation with it, `{ intake }` → `{ session }`. */
  open?: string;
  /** A bot: each thing handed over opens a conversation with this as instructions, on `agent`, in `cwd`. */
  prompt?: string;
  agent?: string;
  cwd?: string;
  /** Made by the person (Settings → Bots, `gerdr bot`), so theirs to edit; the rest come with their panels. */
  own?: boolean;
}

/**
 * What an intake's function gets (plus `intake`: its key). A function declared as an intake takes this as its input
 * and returns what it did, by convention `{ summary: string; session?: string; folder?: string }`.
 */
interface IntakeInput {
  /** The work in words: what to do, the link, the message as it came. */
  text?: string;
  /** Files handed over with it (absolute paths). */
  files?: { path: string; name?: string }[];
  /** Where it came from: the panel passing it on, the conversation and task, a label in words (飞书 张三). */
  from?: { panel?: string; session?: string; task?: string; label?: string };
  intake?: string;
}

/** ctx.sync.get */
interface SyncStatus {
  storage: string;
  name: string;
  roots: Record<string, string>;
  paused?: boolean;
  /** syncing: something is moving; offline: the storage can't be reached (it goes on by itself). */
  state: "ok" | "syncing" | "offline" | "error" | "paused";
  error?: string;
  /** ms: when both sides were last found the same. */
  synced?: number;
  files: number;
  bytes: number;
  /** Files still to go up / come down. */
  up: number;
  upBytes: number;
  down: number;
  downBytes: number;
  /** The big file moving now. */
  now?: { path: string; up: boolean; done: number; size: number };
  /** Folders in the storage this computer has no place for yet. */
  unplaced: string[];
  /** Folders that aren't where they were; nothing in them is taken as deleted. */
  missing: string[];
  /** Folder → how many of its files vanished at once; not deleted elsewhere until `now({ deletes: true })`. */
  held?: Record<string, number>;
  /** Files changed on two computers: `copy` is the version of `by`. Settled by deleting the copy. */
  conflicts: { path: string; copy: string; by: string }[];
  /** Path → why it couldn't be synced (tried again by itself). */
  failed?: Record<string, string>;
  computers: string[];
  computer: string;
}
