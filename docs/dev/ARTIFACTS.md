# Artifacts: folders and records a piece of work leaves behind

Shown to people as 任务文件夹 / "task folder" since 2026-12-02 (was 产物文件夹): it holds what a task is based on (PRD,
designs, demos) as well as what it made, and "产物" (output) misled both the person and agents. Code and the CLI keep
the name artifacts so running agents and panels aren't broken.

Status: agreed 2026-11-12. Built: the core and panels (see "As built"); the Superagent panel uses them (its DESIGN.md
"任务文件夹"). **Code has none since 2026-11-13** (below): an artifacts folder is a board's capability, for its tasks.

## Code keeps none (2026-11-13)

Built first for Code too (one folder per repository, `~/Gerdr/<project>/<repo>/`, named in every session's prompt,
a folder button on every session pane). The user: "我希望code模式下不要有任何我们新加的文件夹产物的逻辑，我希望他保持原样。
文件夹产物应该是看板……的一个能力。" So a session has an artifacts folder only when whoever started it gave one
(`ctx.sessions.start({ artifactsDir })`: a panel's task); no prompt section, no pane button, and `gerdr artifacts`
says there is none otherwise. `Store.ForRepo` went with it; the parts below about Code are history.

## Why

The user does real work through Gerdr that ends in things, not in code: an article ends in drafts, copy per platform,
images and videos; a Superagent task ends in a PR, a demo folder somewhere, a test account. Today those things are
scattered: files wherever the agent wrote them (sometimes inside a repo where they don't belong), links only in a
Superagent task's `links`, everything else only in some conversation. Nobody can find them a week later.

The model is the user's own Annulo (shuttle) creator template, which they use daily for self-media
(`annulo-template-public/creator`, `docs/content-model.md`): one content item = one real folder
(`~/Annulo/自媒体/内容/<title>/`), files on disk are the truth, conventions (`稿子.md`, `*文案*.md` with `title` / `tags`
frontmatter, one directory per version, scratch in `草稿/`) live in the task's prose, and the page shows the folder as a
tree with preview and Markdown editing. What made it work: the files are the result (Finder, the video editor and
the page all see the same file), the folder has an id so renames don't break it, and it can be seen and edited in place.

## Not every piece of work has artifacts

A development task usually ends in commits: the code, and the docs that belong with it, go in the repository and are
committed. **An artifacts folder is for what shouldn't be committed but someone needs to see or keep**: generated
images and videos, reports, drafts, exported data, copy to publish. So folders are created lazily, the first time
something is put in one, and agents are told plainly: things that belong in the repo go in the repo; don't create an
artifacts folder unless there is such output.

## What an artifact is

| Kind | Example | Where it lives |
|---|---|---|
| file | draft, image, video, report | in the folder, as a plain file (not recorded anywhere else) |
| link | PR / MR, pipeline, published post, external doc | a record in the folder's list |
| path | "the new project is at `~/dev/xxx`", a folder created elsewhere | a record (points there, never copied) |
| text | a test account, the one-line pitch, a command to remember, a conclusion | a record if short; a `.md` file if longer than a few lines |
| recorded file | the final video among twenty drafts | a record pointing at a file in the folder |

## On disk

```
~/Gerdr/                              root (setting; default ~/Gerdr, visible in Finder on purpose)
  .gerdr/index.json                   project id → folder name (kept when the project is renamed), folder id → path,
                                      owner → folder id
  <project name>/                     one per Gerdr project, named after its display name ("my", "lb")
    <repo>/                           Code: one per repository
    任务/<task title>/                 Superagent: one per task (the panel chooses `under`)
      .gerdr/folder.json              {id, owner, created_at} — owner: {repo: <git common dir>} or {panel, task}
      .gerdr/items.jsonl              the records, one JSON per line, append-only
      .gerdrignore                    what isn't synced (same file `gerdr folder` already reads); default 草稿/ drafts/ cache/ *.tmp
      稿子.md …                        the files
```

- Not under `~/.gerdr`: people drag these into editors, send them, open them in Finder.
- **Identity is `folder.json`'s id**, not the path. The user may rename or move a folder in Finder; Gerdr finds it again
  by id (the index's folder id → path, repaired by a scan when the folder isn't where it was), like Annulo's
  `.annulo/folder.json` + `folders.json`.
- **Code: one folder per repository**, keyed by the repository's git common dir, so every worktree and every session
  of weave shares `~/Gerdr/my/weave/`. Agents make a subfolder per thing (`首页配图/`, `perf report 11-12/`). A cwd that is
  not in a repository uses its own directory name.
- Records (`items.jsonl`): `{id, kind: link|path|text|file, label, url|path|text, at, session}`, one per line. A new
  one is appended; a newer version (`supersedes: id` on the way in) takes the old one's place, `gerdr artifacts rm`
  deletes, `edit` changes one in place (same id). Until 2026-12-02 records were append-only and an outdated one was
  drawn greyed, following Superagent's `links`; the user then chose deletion ("我觉得直接删掉"): the list is for finding
  what holds now, and greyed rows were noise. Old files still have `supersedes` / `retire` lines: reading leaves them
  out and the next rewrite drops them. A record is created in the folder, so recording the first link creates the
  folder too (it then shows records and no files; that's fine).
- Not only output: the folder also gathers what the work is based on (PRD, designs, demos, docs), as links or copied
  files, recorded whenever the agent meets one (2026-12-02, the user wanted them next to the MR). Agents are told to
  keep it tidy (replace, delete, relabel, sort files) — the prompt section and the gerdr-events skill.

## Who knows which folder

- A session has an **`artifactsDir`**: given explicitly when started (`ctx.sessions.start({artifactsDir})`, `gerdr session new
  --artifacts`), else derived: `~/Gerdr/<project>/<repo>/` from its cwd. Nothing is created until something is written.
- The system prompt gets a short section next to the project memory (`agentwire.SessionPrompt`): the path, what goes
  there and what goes in the repo, and `gerdr artifacts` for records. Per session, so it can name the exact folder.
- **CLI `gerdr artifacts`** (the caller's session is resolved by the server, like `gerdr session`; `--dir` to name another
  folder):
  - `gerdr artifacts` → prints the folder (creating nothing)
  - `gerdr artifacts link <url> [--label]`, `gerdr artifacts path <path> [--label]`, `gerdr artifacts text <text> [--label]`,
    `gerdr artifacts file <file>` (alias `pin`, its old name); `--supersedes <id>`
  - `gerdr artifacts ls` → records and files
  - The built-in gerdr-events skill documents it; its description mentions artifacts / outputs so it is read.
- Panels: `ctx.folders.create({name, under, owner}) → {id, path}`, `resolve(id)`, `move(id, newName)` (keeps the id),
  `items(id)`, `record(id, item)`; `ctx.fs` may address the artifacts root, not only the panel directory. Typed in
  `ctx.d.ts`.

## UI: one component, used everywhere

`<Folder path>` in `@gerdr/core` (panels) and in the app (Code):

- **A long record list folds** (2026-12-31): the newest 8 show and the rest behind "N more", by day once unfolded;
  34 records in one task had pushed its files out of sight. Not grouped by kind (nearly all are links).
- **Records** (2026-12-18: a collapsible group heading the tree's column, one line per record to pick it, shown in full
  on the right where a file would be (label and value edited in place through `POST /api/artifacts/edit`, when, open / copy / delete); as a strip across the top it grew with every record and squeezed the open file into a strip): links as cards (an MR / PR shows its state through the existing waits / MR add-on), paths
  as rows (browse beside, reveal, open a session there), text as copyable blocks, recorded files as rows that open the file. One list, newest first: an earlier separate
  strip of "pinned" file chips was one concept too many (files and records are the only two).
- **Files** below: tree + listing, preview in place reusing FileViewer's renderers (image, video with Range, audio,
  PDF, text). Each group of the left column has its own "+" on its heading row: the records' (a bubble) and the files' (new
  file, new folder, upload; drop works too), which sat in the path bar until 2026-12-29, far from the tree it adds to. A row's "…" and its right click open the
  same menu, with new file / folder in that folder. Toolbar (2026-12-18, it had six icons): the path and reveal in Finder; no refresh button (the 3 s poll) and no list / grid switch; rename, move, delete (to trash).
- **Opened on what changed** (2026-12-18): people open the folder to see what the agent just made, so a wide box opens
  on the newest file instead of a listing that repeated the tree. Listings go newest first (the age only in the right-hand listing: in the tree it took the names' width), the
  drafts folder (`草稿` / `drafts`) last and dimmed, dotfiles (`.gerdrignore`) hidden. A dot at the row's end (not under the drafts folder, whose scratch buried the rest) marks files changed since
  the folder was last opened on this device (or since the file was opened here), measured in the folder's own mtimes
  (localStorage `gerdr.folder.seen:<host>:<dir>`) so another computer's clock doesn't matter. The path is a
  breadcrumb from the task folder down (the levels above it are the same for every task and crowded the bar), the
  middle folded into "…" past two levels, the full path in its tooltip and a copy button shown on hover.
- **Back / forward** (2026-12-28): in a pane, each file, folder or record picked is a step (`lib/folderAt.ts`,
  `actions/nav.ts`), before back leaves the pane; so is the phone's back key. Unfolding a folder isn't, nor is what the
  person didn't pick (the first file opened for them, a rename); a step to something deleted lands on the nearest folder left.
- **Dragging a file out**: in the desktop App the drag goes to the OS (`gerdr:start-drag` in shell/main.js,
  `webContents.startDrag`), so it lands in Finder / other apps as a file and in a composer as an attachment with its
  path. A page's own drag can only carry text, so elsewhere it carries the path (a composer takes it as typed) and a
  `DownloadURL`. A file dropped back on the folder it came from is skipped (it would come back as `name 2`).
- **Markdown is editable in place**, like Annulo (rich text with a source toggle; tiptap + @tiptap/markdown, with
  Annulo's `mdExtensions` tweaks so reading and saving back doesn't rewrite the file: compact tables etc.). Saves use
  the existing `PUT /api/fs/file?ifMatch=`; when the agent changed the file meanwhile: unedited → reload silently,
  edited → "load the new version / keep mine". Other text stays read-only.
- Live: re-listed every 3 s while the page is visible (the root, open folders, the selected one: one level each).
  A server-side watch pushed over /ws would be cheaper; not worth a dependency until the polling shows up somewhere.

Where it shows:
- **Code**: a "Files" button on the workspace / tab opens the repository's artifacts folder in a pane beside the chat
  (the ⌥-click file pane mechanism). Later the same component pointed at the cwd gives a code tree: two tabs,
  "Artifacts" and "Code".
- **Superagent**: the task detail gets a "Files" tab next to the conversation; the card shows a summary
  ("PR !34 merged · 3 files"). `links` move into the folder's records (migrated once); attachments the user uploads are
  copied into `素材/` and the worker is pointed there.

## Backend

On top of the existing `/api/fs/*` (`stat`, `raw`, `tree`, `file`, `upload`, `mkdir`):
- `GET /api/fs/list?path=` one level, ignores applied; `POST /api/fs/move`, `POST /api/fs/trash`.
- `GET|POST /api/artifacts?session=` resolve / record (what `gerdr artifacts` and the UI use); `/api/folders/*` for ids.
- Watch subscriptions on /ws.
- Same guard as the other `/api/fs/*` (whoever holds the token can already make an agent run any command). Through
  `/h/<host>/` for another computer; `gerdr folder pull/push` already syncs a folder between computers.

## Team: sharing a task's artifacts (proposed 2026-11-12, not agreed yet)

Where the team side stands (gerdr-team `DESIGN.md` / `PROTOCOL.md`, the team panel's `TEAM-V2.md`):
- teamd (v1) already stores **a shared folder per requirement**: uploads by path, a new upload of the same path is a
  version, files by sha256 on disk, trash for 30 days, `GET /api/artifacts/{id}` with Range. Nothing fetched by itself.
- v2 (tasks + team messages) says **nothing is shared by default** (sessions, chats, files stay on the computer doing
  the work), files go as attachments of a team message (`files` is passed through, uploads "come later"), and drops the
  shared folder. The one opt-in since: the assignee may **share the agent's conversation** with the task's creator
  (none / view / view + talk); the computer pushes a copy every 15 s, others read the copy, never the computer.

Proposal, same shape as the conversation share: **a copy, one-way, opt-in.**
- A team task taken on a computer is a task there, so it has an artifacts folder there (owner `{panel, task, team}`).
  That computer is the only writer; the server holds a copy; others read the copy (their computer may be offline, the
  worker's too).
- **Records always go up** with the task: links, text, recorded files' names. They are tiny and they are the answer to
  "where is the PR". A `path` record shows as "on B's computer: ~/dev/xxx" (not reachable, but it says where).
- **Files go up when shared**: the same switch as the conversation (not shared / the creator can see), or by attaching
  them to a team message / to "reply and deliver" (the explicit hand-over, which preselects recorded files). Shared:
  every change is uploaded (by sha256, so unchanged files cost nothing; `.gerdrignore` applies, so `草稿/` and caches
  stay home; a size cap per file, a setting). Deleting locally moves it to the server's trash.
- Others see it read-only in the team task's drawer with the same `<Folder>` (a remote source: list + raw URL from the
  server, no writes), and can "take a copy" into their own task's folder; their agents get the same through a tool /
  `gerdr artifacts` on a team source. Not two-way: a teammate adds files by attaching them to a team message, so there is
  never a conflict to settle.
- Server: reuse v1's folder storage, keyed by v2 task instead of requirement (so v2's "shared folder dropped" becomes
  "kept as the copy of a task's artifacts"); a change bumps the task's rev like messages do.
- So `<Folder>` takes a source from the start: local (`/api/fs/*` on this or another of my computers) or team
  (read-only, the server's copy).

## Conventions stay in prose

Gerdr knows nothing about `稿子.md` or platforms. The self-media layout (brief, copy files with frontmatter, a directory
per platform / version, scratch in `草稿/`) is a skill (the panel's `skills/`, or the user's own), as in Annulo, where it
is in `tasks/work-on-content.md`, not in code.

## As built (2026-11-12)

- `internal/artifacts`: the root (config.json `artifactsRoot`, default `~/Gerdr`), `ForRepo` (git common dir → folder,
  `name_2` when another repository of the same name has it), `Ensure` (identity, `.gerdrignore`, index), records
  (`Record` / `Items`), `List`, `Trash`. A directory an agent made by itself is adopted the first time it is looked at.
- Sessions: `hub.Record.ArtifactsDir` (explicit, kept across agent switches; `server.SessionArtifacts` gives only that:
  Code sessions have none). Handed to the adapter as `_meta gerdr.artifactsDir`:
  `agentwire.SessionPrompt` adds the "Artifacts folder" section; claude gets `--add-dir` once the folder exists (it
  refuses a missing one, so the very first write may ask); codex gets it as a `writableRoots` of workspace-write.
- API: `server/artifactsapi.go`; `/api/fs/stat?hash=1` gives the sha256 an editor saves against (`PUT /api/fs/file?ifMatch=`).
- CLI `gerdr artifacts` (`cmd/gerdr/artifacts.go`); auto-approved for agents (`sysenv.SafeGerdrCLI`) unless it names
  `--dir` / `--session` (Gerdr would write a `.gerdr/` wherever told). The built-in gerdr-events skill documents it.
- UI: `components/folder/` (`Folder`, `Records`), its .md files in Gerdr's one Markdown editor `components/editor/MarkdownEditor.tsx` (also `MarkdownEditor` in `@gerdr/core`, what the content panel's notes use); the folder button in a session pane's title bar (only a session with an `artifactsDir`) opens it
  as a pane beside (a `file` pane with `folder: true`, `actions/files.ts` `openArtifacts`). A .md saves itself 500 ms after the last key and on leaving (2026-12-29: the Save button lost what
  people forgot), over the version it read; what can't be written yet waits in localStorage
  (`gerdr.folder.unsaved:<host>:<path>`) and is back when the file is opened. ⌘S saves at once:
  elements can claim keys from the global shortcuts with `data-own-keys` (`lib/commands.ts`). Editor styles:
  `src/editor.css`. tiptap is loaded only when a .md is opened, and imported only through `@tiptap/react` + extension
  packages (never `@tiptap/core` directly: a second copy from another esm.sh URL breaks it).
- Panels: `ctx.artifacts` (`folder({ key, name, under })` → path by owner `{panel, task}`, `rename`, `items`,
  `record`; `work/host.go`, `server/workhost.go`), `ctx.sessions.start({ artifactsDir })`, `ArtifactsFolder` from
  `@gerdr/core`. A folder recorded into before its owner looked (no owner yet) is claimed by it, not given a `name_2`. Nor is a directory an agent made by hand under the owner's own key (`n80/` for page n80); under any other name it is nobody's, and the owner gets `name_2`. Folder names keep only letters, digits and `-._` (every run of anything else, whitespace and punctuation like `？` `，` included, becomes one `_`, trimmed at the ends): a path with spaces has to be quoted in every command, and punctuation inside a path cuts the link the chat draws for it short.
- **Paths are reserved when handed out (2026-11-27).** A panel gives a task's path to its conversation at start, but
  the folder appears only when the agent first writes. Unreserved, every blank task of a board (titled "新会话" until
  its first message) was handed the same `新会话_3`; a task renamed before writing left its conversation on the old
  path, which the next "新会话" got too, and its files were adopted by that one (`free` claimed ownerless folders).
  Dozens of Superagent tasks ended up in 新会话 / 新会话_2 / 新会话_3. Now: `ForOwner` puts the owner → id → path in
  the index before the folder exists; `free` skips paths reserved for others and anything already there that isn't
  the owner's; `Ensure` without an owner (a record / look by session) takes the reservation's owner. A thing with no
  name yet (`ctx.artifacts.folder({ untitled: true })`, the Superagent's blank tasks) waits under a hidden `.<key>`,
  so no placeholder name is ever visible. `Rename` creates the folder if needed, moves it and leaves the old path as
  a relative symlink to the new one: the conversation's prompt still names the old path. Sessions a panel started
  for a task (tags `panel` + `task`) resolve to that task's own folder (`Store.ForSession`), which repairs the
  conversations started before this; it assumes the panel's folder key is its `task` tag, as Superagent's is.
- **A rename moves the conversations working in it (2026-12-09).** `ctx.artifacts.rename` used to move only the
  folder: a conversation whose cwd was the folder kept the old path, alive only through the symlink, and its agent's
  next start, `gerdr session cwd` and the artifacts pane all named a path that no longer was the folder.
  `workHost.ArtifactsRename` now calls `Hub.MoveDir` for the old path and for its symlink-resolved spelling (a cwd is
  recorded resolved: `/tmp` → `/private/tmp`), so cwd, workdir and artifacts folder follow; a running agent keeps its
  process in the old path (the symlink) until it restarts. The 内容 panel goes further and names each content's
  folder by its number (`内容/c3`), never renaming it: a title changes often, a path under a working agent shouldn't.
- Checked in a debug instance with playwright: records, tree, preview, rich editing (a save changes only the edited
  line: front matter, compact tables, `snake_case` kept), the "changed meanwhile" bar.

## Order

1. Core: root + `folder.json` + records, `list/move/trash` + watch, `<Folder>` with records and Markdown editing,
   session `artifactsDir` + prompt section, `gerdr artifacts`, the skill text.
2. Code: the Files pane, `artifactsDir` per repository.
3. Superagent: a folder per task, the Files tab, `links` → records, attachments → `素材/`, a self-media skill.
4. Team: records up with the task, the share switch for files, the read-only view, attachments on messages / delivery
   (server: v1 folder storage keyed by v2 task).
5. Later: picking files to publish (Annulo's `FolderPublish`), auto-recording PR URLs seen in tool output and folders
   created outside the repo (only if agents forget to record them often enough to matter).
