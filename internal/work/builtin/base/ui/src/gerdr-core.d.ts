// What `import … from "@gerdr/core"` gives this panel's page: gerdr's own components and state. This page isn't a frame:
// gerdr compiles it into its own page and draws it as a React root of its own, so these are the very components gerdr
// draws, on the same connection. Gerdr upgrades this file; don't edit it.

declare module "@gerdr/core" {
  import type { ComponentType, PointerEvent, ReactNode } from "react";

  /**
   * One conversation: the whole chat with its input box (images, files, permissions, questions, cards), the same as a
   * pane in Code. It fills its parent's height, so give the parent one (`h-full`, `flex-1 min-h-0`…).
   * jump: scroll to the card whose `ref` it is (a tool result's gerdrCard.ref) and flash it; bump seq to jump again.
   */
  /**
   * sendNow: every message sent from it goes in right away while the agent runs (the composer's "send now": a running
   * command moves to the background and the agent reads the message at once), instead of waiting for its current step.
   */
  /**
   * sub: show one of its subagents' conversation instead (the toolCallId of ctx.sessions' tasks), read-only, with a way
   * back; "查看对话" on a subagent's card in this chat opens it here too. onSub: the page decides instead — 查看对话 and the
   * way back call it (null = the main conversation), and `sub` is what shows.
   */
  export function SessionChat(props: {
    id: string;
    focused?: boolean;
    jump?: { ref: string; seq: number };
    className?: string;
    sendNow?: boolean;
    sub?: string;
    onSub?: (toolCallId: string | null, title?: string) => void;
  }): ReactNode;

  /** A file sent with a FeedChat message, or shown in one of the user's entries. */
  export type FeedFile = { path: string; name?: string; mime?: string };
  /** One thing in a FeedChat, oldest first. user: drawn as the user's own message (text, images, files); else render draws it. */
  export type FeedEntry = { key: string; at: number; user?: { text: string; files?: FeedFile[] } };

  /**
   * A conversation that isn't one session — a page's own list of what happened (a task's feed across several agents) —
   * drawn by the chat itself: the same scrolling, ↓ to the newest, Enter in an empty box going to the bottom, images
   * opening in the lightbox, and its input box (images, files; @ offers `mentions`). Fills its parent's height.
   * The user's entries are the chat's user messages; every other entry is drawn by `render`, one full-width row each
   * (keep `entries` the same array until it changes: a new one redraws the list). onSend gets the text and files
   * (pasted images are saved first, so each is a path); throw to keep the text in the box. hint: a line under the text,
   * given what's typed (who it will go to). jump: scroll to the entry with that key and flash it; bump seq to jump
   * again. children: drawn over the list (a floating pill). id: the scroll position and draft are kept per id.
   * Each entry's row carries `data-feed="<key>"`. For a "working…" last row, render PixelLoader.
   */
  export function FeedChat<E extends FeedEntry>(props: {
    id: string;
    entries: E[];
    render: (entry: E) => ReactNode;
    onSend: (msg: { text: string; files: FeedFile[] }) => Promise<void>;
    mentions?: string[];
    hint?: (text: string) => ReactNode;
    /** The empty input box's text (who it writes to), instead of the chat's own. */
    placeholder?: string;
    jump?: { key: string; seq: number };
    className?: string;
    children?: ReactNode;
  }): ReactNode;

  /** An agent's icon as Gerdr draws it everywhere (`agent`: its id, a session's `agent`), for a page's own rows. */
  export function AgentIcon(props: { agent: string; className?: string }): ReactNode;

  /**
   * A conversation's status dot as Code's rows draw it (pulsing amber running, red waiting / error, green unread).
   * `status`: dotStatus(session), or a session's `status`.
   */
  export function StatusDot(props: { status?: string; unread?: boolean; className?: string }): ReactNode;
  /** The dot's status for a session: its `status`, or "background" while idle with a background task running. */
  export function dotStatus(s?: { status: string; tasks?: { status: string }[] }): string | undefined;

  /** The chat's running indicator (the dots by "working…"). */
  export function PixelLoader(props: { className?: string }): ReactNode;

  /** A conversation's summary, kept current; undefined while unknown. */
  export function useSession(id: string | undefined):
    | {
        id: string;
        title?: string;
        agent: string;
        cwd: string;
        /** idle / running / waiting (a permission or question) / error… */
        status: string;
        tags?: Record<string, string>;
        [k: string]: unknown;
      }
    | undefined;

  /**
   * Whether the conversation has a turn that ended unseen (the green dot in Code's tabs and list). It clears when the
   * conversation is shown: in Code, or in a SessionChat with `focused` while the window is in front. A board can drop
   * a worker's "its turn is over" dot once it was read, as Code does. Older gerdr versions don't have it: import the
   * module as a namespace and check it's there.
   */
  export function useUnread(id: string | undefined): boolean;

  /**
   * Every conversation `match` picks (all without one), kept current like useSession: this computer's and the other
   * computers' ("<host>:<id>"). The same array until one it picked changes or the set does, so a page re-renders only
   * for the sessions it cares about. Watch the sessions a view depends on with this instead of polling a function
   * that lists them: e.g. reload a board when one of its workers' `status` / `waiting` changes.
   */
  export function useSessions(
    match?: (s: { id: string; status: string; tags?: Record<string, string>; [k: string]: unknown }) => boolean,
  ): { id: string; title?: string; agent: string; cwd: string; status: string; tags?: Record<string, string>; [k: string]: unknown }[];

  /**
   * What a conversation waits on someone for right now (approvals, questions), oldest first: this computer's and the
   * other computers' ("<host>:<id>"), the same list as gerdr's inbox. `inline`: PendingActions can settle it in place
   * (an approval that isn't a plan, a single question); otherwise send the user to the conversation. Older gerdr
   * versions don't have it: on a page that may run there, import the module as a namespace and check it's there.
   */
  export function usePending(id: string | undefined): { reqId: string; kind: "permission" | "ask"; summary: string; at: number; inline: boolean }[];

  /**
   * The inbox's own buttons for a conversation's oldest waiting request (allow once / always / deny…, or a single
   * question's choices), so a page settles it where the user sees it. Draws nothing when nothing inline waits.
   */
  export function PendingActions(props: { id: string; className?: string }): ReactNode;

  /**
   * How many times this panel's files have changed through its local functions (ctx.fs write / mkdir / move / copy /
   * trash: its own buttons, agents calling its tools, triggers, schedules) since the page loaded; it also moves once
   * after a lost connection comes back. Put it in an effect's dependencies to reload what a function returned, instead
   * of polling: `const v = usePanelChange("user/data"); useEffect(() => void load(), [v])`. `path` is relative to the
   * panel's directory, a file or a folder; none = any. Files an agent edits directly (not through a function) aren't
   * seen: keep a slow fallback poll if that happens. Code outside this panel's page (src/cards.tsx) passes `panel`.
   */
  export function usePanelChange(path?: string, opts?: { panel?: string }): number;
  /** Changed paths in this panel. A null path means to reload the snapshot after a reconnect. */
  export function onPanelFiles(panel: string, fn: (path: string | null) => void): () => void;

  /**
   * Show conversations this panel owns your own way. A conversation a local function started (ctx.sessions.start) is
   * this panel's: brought up from anywhere in gerdr (a notification, the inbox, the running list), gerdr switches to
   * this panel and calls `fn` with its id (a board opens that task's drawer with SessionChat). Without a handler gerdr
   * shows it in a drawer of its own over the panel. `key` is this panel's: `project` from ./lib/gerdr. Returns an
   * unregister function (call it when the page unmounts).
   */
  export function onShowSession(key: string, fn: (session: string) => void): () => void;

  /**
   * Open this panel's own inbox items: one it put there without a `session` (ctx.inbox.set), clicked in the inbox,
   * its card or its system notification. gerdr switches to this panel (in its project) and calls `fn` with the id
   * the item was given, so the panel shows that thing (a board opens the to-do's card); without a handler the
   * panel is just shown. `key`: this panel's (`project` from ./lib/gerdr). Returns an unregister function.
   */
  export function onShowInboxItem(key: string, fn: (id: string) => void): () => void;

  /**
   * Say that this panel's inbox item `id` (one put there without a `session`) is on screen now, opened from the page
   * itself rather than through gerdr's card: its card goes, in every window. Call it when the page opens that thing
   * (a board's to-do card). The item stays in the inbox until ctx.inbox.set drops it. `key`: this panel's.
   */
  export function inboxItemShown(key: string, id: string): void;

  /**
   * Open a file on this computer (an absolute or `~/` path) in gerdr's viewer, the way a path clicked in the chat opens:
   * images, videos, PDFs, Markdown, code. Use it for links to local files (what an agent produced): a `file://` link
   * opens nothing from gerdr's page, and nothing at all on a phone. `cwd` resolves a relative path.
   */
  export function openPath(path: string, cwd?: string): Promise<void>;
  /**
   * An artifacts folder (ctx.artifacts.folder's path): its records (links, paths, text, files in it), then its files
   * as a tree with a preview; Markdown is edited in place, other files previewed. Drop files in to add them. It fills
   * its box (give it a height) and re-reads the folder every few seconds while shown, so a worker's new files appear.
   * A folder that doesn't exist yet shows as empty with its path.
   * The file open in its preview counts as what the user has on screen (useScreenContext; ui.json "screen": true).
   */
  export function ArtifactsFolder(props: { dir: string }): ReactNode;

  /**
   * Gerdr's Markdown editor, the one the artifacts folder edits .md files with: rich text saved back as Markdown
   * (tiptap 3.31.3 + @tiptap/markdown), Notion-like — `/` block menu, a ⋮⋮ handle to drag a block or open its menu,
   * a format bar over selected text (or a fixed one on top: `toolbar`), Markdown shortcuts, Notion's keys. Pasted
   * images are saved beside the file (.images/<random>.<ext>, linked relatively); a click on an image opens the
   * lightbox. Leave 56px of room left of it for the handle.
   * What is the panel's own comes in through props: tiptap extensions (a node of its own), items for the / menu,
   * menus opened by a char of its own ([[ for a page link), a Markdown link read as its own node, paste / link click /
   * right click handlers that run first, more keys. Building extensions: import everything tiptap from @tiptap/react
   * and the extension packages at 3.31.3 (never @tiptap/core directly, a second copy breaks it).
   * `editor` below is @tiptap/react's Editor; `range` the typed text a menu item replaces.
   */
  export type EditorMenuItem = { key: string; label: string; hint?: string; icon?: ReactNode; words?: string; run: (editor: any, range: { from: number; to: number }) => void };
  export type EditorMenu = { char: string; title: string; empty: string; allowSpaces?: boolean; items: (query: string) => EditorMenuItem[] };
  export type MarkdownLink = { href: string; title?: string; text?: string; raw?: string };
  export type MarkdownEditorApi = { editor: any; markdown: () => string; focusStart: () => void };
  export function MarkdownEditor(props: {
    /** The file it edits: relative images are read from its folder, pasted ones saved there. */
    path: string;
    host?: string;
    /** The Markdown when mounted (remount with a key to load another version). */
    value: string;
    /** The Markdown after an edit (not on load: onReady's markdown() is the loaded, normalized form). */
    onChange: (md: string) => void;
    onReady?: (api: MarkdownEditorApi) => void;
    toolbar?: boolean;
    placeholder?: string;
    extensions?: unknown[];
    blocks?: EditorMenuItem[];
    menus?: EditorMenu[];
    /** A Markdown link read as one of your nodes: its JSON, or null to keep it a link. */
    readLink?: (link: MarkdownLink) => object | null;
    /** Runs after pasted images (which the editor saves); true = taken. */
    onPaste?: (editor: any, event: ClipboardEvent) => boolean;
    /** true = taken; otherwise a web link opens in the browser, a local file in the file viewer. */
    onLinkClick?: (href: string, event: MouseEvent) => boolean;
    /** A right click in the text: true when you showed your own menu (call preventDefault). */
    onContextMenu?: (event: MouseEvent) => boolean;
    /** tiptap key names ("Mod-Alt-9") → handler. */
    keys?: Record<string, (editor: any) => boolean>;
    className?: string;
  }): ReactNode;

  /**
   * Say what the user has open on this page (the item a detail page shows: its name, id, folder, which tab), so the
   * agents they talk to know what "this" means. Gerdr puts it in front of the next message the user sends to a
   * conversation on the same screen (this panel's own, or any in the same split), together with the file open in this
   * page's ArtifactsFolder (not the text selected on the page), only when it changed since the last message; with
   * several such pages in sight, the last one activated is the one sent. The composer shows
   * a chip saying what goes along, with × to leave it out. `title` is short, for the person (the chip, a line in the
   * chat); `text` is for the agent, plain lines. The latest mounted caller wins (a detail page over its list); null or
   * unmounting takes it back.
   * Off unless the panel's ui.json says "screen": true (neither this nor the folder's file is sent without
   * it): turn it on for a page people read and talk about ("shorten this one"), not for a board or a dashboard.
   */
  /** session limits the context to that conversation. */
  export function useScreenContext(ctx: { title: string; text?: string; session?: string } | null): void;

  /**
   * A conversation's browser: the page its agent opened (`gerdr browser open`) in the project's own browser, with an
   * address bar and its other pages, clicked and typed into by the user (a sign-in, a captcha) as Code's Browser pane.
   * Gerdr already shows the pages this panel's conversations open in a column at the panel's right; this is for a
   * page that wants one conversation's browser in its own layout too. It fills its box (give it a height).
   */
  export function SessionBrowser(props: { session: string; className?: string }): ReactNode;

  /**
   * The pages a conversation's agent opened, oldest first (none: nothing to show yet), and `opened`, the time it last
   * opened one while gerdr's window was up (changes at each open).
   */
  export function useSessionBrowser(session: string | undefined): { pages: { tab: number; url: string; project?: string }[]; opened?: number };

  /** Whether gerdr is in dark mode (the page shares gerdr's <html>, so its `dark` class is right already). */
  export function useDark(): boolean;

  /**
   * The interface's language on this device ("zh" | "en": the person's pick in Gerdr's settings, else the system's).
   * Fixed for the life of the page (a change reloads it), so a plain function: call it at render or at module load.
   */
  export function locale(): "zh" | "en";

  /**
   * Text this panel stored for people to read as `{ key, vars }` (a key of its i18n/<locale>.json, {name}
   * placeholders filled from vars, which may be key texts too) as a sentence in this device's language; a plain
   * string comes back as it is. A key no dictionary has gives `fallback`, else the key.
   */
  export function sayText(text: unknown, fallback?: string): string;

  /**
   * Ask the user for a key (a password, a token) in gerdr's own dialog; it's saved for local functions'
   * ctx.secrets.get(name) and never passes through this page. Resolves false when they cancel.
   */
  export function askSecret(name: string, opts?: { label?: string; note?: string }): Promise<boolean>;

  /** A card in a conversation: a tool's result `{ gerdrCard: Card }` (FUNCTIONS.md, "As tools for agents"). */
  export type Card = {
    /** A type registered with registerCard draws it; the fields below are what's drawn without one (fallback). */
    type?: string;
    title: string;
    kicker?: string;
    body?: string;
    tone?: "warn" | "info" | "ok";
    ref?: string;
    /** The panel whose tool made it (its project key, "lb" / "lb/board"): set by gerdr; your code runs for your panel's cards only. */
    panel?: string;
    choose?: { project: string; fn: string; input?: Record<string, unknown>; field: string; options: string[]; other?: boolean; multi?: boolean; placeholder?: string };
    /** Password fields in place of the choices: what's typed goes straight to Gerdr, which keeps it for `session` to use by name; `choose` then runs with a summary of what was filled in, never a value. */
    secrets?: { session: string; for: string[]; fields: { name: string; label: string; optional?: boolean }[] };
    [k: string]: unknown;
  };
  export type CardProps = { card: Card; session: string };

  /**
   * Draw cards of a type yourself, in every conversation (Code too). Call it in src/cards.tsx: gerdr loads that file at
   * start, before this page is ever shown. A card whose component isn't there or throws falls back to the built-in one.
   * The type is this panel's: cards your tools make are drawn by it, another panel's cards of the same type aren't.
   */
  /**
   * Markdown drawn the way the chat draws it: `![](/abs/path.mp4)` plays a local video, `![](/abs/shot.png)` shows an
   * image, a local path opens in Gerdr's viewer, code blocks are highlighted. For text agents wrote (a step, a
   * question, a summary): showing it as plain text loses what the chat shows.
   */
  export function Markdown(props: { children: string }): ReactNode;
  /** A person's words as the chat draws them in their bubble: Markdown with each line break kept as written. Absent on a Gerdr before 2026-12-30. */
  export function UserMarkdown(props: { children: string }): ReactNode;

  /**
   * The element your overlays (sheets, dialogs, popovers, menus) should be portaled into, e.g. shadcn's
   * `<SheetPrimitive.Portal container={usePortalContainer()}>`. It's inside this panel's own area: gerdr keeps a panel
   * mounted but hidden while another panel or Code is shown, and only what's inside the panel is hidden with it — an
   * overlay portaled to document.body stays on screen over everything else. The panel's area is the containing block
   * of `position: fixed` (a transform on it), so a fixed sheet or dialog covers the panel and not the agent / browser
   * columns beside it; a fixed box placed at a pointer's clientX / clientY must subtract the area's own offset (place
   * a `fixed inset-0` layer and read its getBoundingClientRect()).
   */
  export function usePortalContainer(): HTMLElement | null;

  /**
   * Whether this panel is on screen: it's the panel shown and the window isn't hidden. Gerdr keeps a panel mounted
   * while another panel or Code is shown, and this page lives inside gerdr's own, so `document.visibilityState` stays
   * "visible" all the while the app is open. Poll only while this is true, and refresh when it turns true again.
   */
  export function usePanelVisible(): boolean;

  /**
   * Where this page is drawn when it isn't the panel's own whole screen (null there): a split ("pane"), or inside
   * another panel's page or a block of one ("side": PanelPart, Section). id: the pane's or the piece's. Such a page has
   * only that width and Gerdr's list beside it: leave out its own menu column, and lay out by its own width, not the
   * window's (a single column when narrow: the list, and the picked item in its place or, from a block, on the right
   * with useOpenPage). A page that works this way can be put anywhere, by anyone. inList: a block in the list's box
   * (under Gerdr's list, or in a panel's own list), where Gerdr keeps the list's margins round it (6px each side, the
   * scrollbar's gutter): draw your rows without side margins, so they line up with the list's rows; elsewhere keep yours.
   */
  export function usePanelPane(): { id: string; place: "pane" | "side"; inList?: boolean } | null;

  /**
   * Whether this page is in the pane that has the keyboard (its tab shown, and the pane focused), as a conversation's
   * pane knows it. For a page with an input box that should act like the chat's composer: focus it when this turns
   * true, and send a printable key typed with no input focused into it. False on the panel's own screen and in a block.
   * A Gerdr from before it has no usePaneFocused: call it through the namespace and check it's there.
   */
  export function usePaneFocused(): boolean;

  /** What a DraftComposer sends: the text, each inline image (base64) after its "[Image #n]" label, files by path. */
  export type DraftContent = (
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
    | { type: "resource_link"; uri: string; name: string }
  )[];
  /**
   * The chat's own composer for a page that has no conversation yet and starts one from what is typed (a to-do assigned
   * with your words). The same box as a conversation's: images, files, paste / drop, add-ons' buttons and overlays
   * (voice input), the draft kept per `id` across devices, ⌘S, copy-on-select. Not there: what needs a conversation (its
   * / commands, @ files, `!` commands, its mode / model menus, stop). `id`: the draft's key and the composer's pane id;
   * pass your pane's id (usePanelPane) when in a pane. `submit` gets what would be sent (upload base64 images yourself:
   * POST the bytes to /api/fs/upload?name=…); throw to put it back in the box. `bar`: your pickers in the bottom row;
   * `actions`: buttons before send; `top`: inside the box above the text. `initialText`: seeds an empty draft.
   * `handle`: focus() / setText() / addFiles(). A Gerdr from before it has none: check it's there.
   */
  export function DraftComposer(props: {
    id: string;
    submit: (content: DraftContent) => Promise<void>;
    agent?: string;
    cwd?: string;
    placeholder?: string;
    bar?: ReactNode;
    actions?: ReactNode;
    top?: ReactNode;
    sendLabel?: string;
    /** The send button works with the box empty too (submit gets []): the page has what to send without it. */
    emptyOk?: boolean;
    initialText?: string;
    handle?: (h: { focus(): void; setText(t: string): void; addFiles(files: FileList | File[]): void } | null) => void;
  }): ReactNode;
  /** What is typed in the composer with this id (a DraftComposer's), kept up to date. */
  export function useDraftText(id: string): string;
  /** Replace what the composer with this id holds. */
  export function setDraftText(id: string, text: string): void;

  /**
   * Closes the pane this page is in, as its × does; null anywhere but a pane. For a page whose thing is gone (an item
   * dropped or deleted from the page's own menu) so it doesn't sit there showing what no longer applies. A Gerdr from
   * before it has no useClosePane: call it through the namespace and check it's there.
   */
  export function useClosePane(): (() => void) | null;

  /**
   * In a list a list's width: another page or a block (usePanelPane place "side") or your own list in your own Code (CodeView's
   * `sidebar`), or anywhere on the screen of a panel hosting Code (CodeView). Opens page `path` of this panel on the right, in a pane, while the list stays (one already showing that
   * page comes forward). Null elsewhere: navigate yourself there.
   *   const open = useOpenPage(); onClick={() => (open ? open(`/a/${id}`) : navigate(`/a/${id}`))}
   */
  /** With fromPane, a hosted page can open another tab without navigating away from itself. */
  export function useOpenPage(opts?: { fromPane?: boolean }): ((path: string) => void) | null;

  /**
   * Rows that stand for your pages (an article in a list): dragged onto a pane, page `path` opens split on the side it is
   * dropped, or in that pane's place on its title bar, as everything dragged in Gerdr does. Null outside a panel; a Gerdr from before it has none: call it through
   * the namespace and check it's there. Fingers don't drag (a press there is a scroll or a menu).
   *   const drag = useDragPage(); onPointerDown={(e) => drag?.(e, { path: `/a/${id}`, title })}
   * text: put in a conversation's message box when dropped on it (a file's absolute path, a link: what its agent can
   * open). own: your list sorts by dragging too. `over` is asked on every move with the element under the pointer: true =
   * that place is your list's (draw your mark there), and `drop` is called when it is let go there; `end` when the drag
   * is over either way (clear the mark).
   */
  export function useDragPage():
    | ((
        e: PointerEvent<HTMLElement>,
        what: {
          path: string;
          title: string;
          text?: string;
          own?: { over: (el: Element | null, x: number, y: number) => boolean; drop: () => void; end: () => void };
        },
      ) => void)
    | null;

  /**
   * In a pane (usePanelPane place "pane"): what this page shows, named (an article's title), for the pane's head, its
   * row and its tab, instead of the panel's name. Nothing elsewhere. Call it with the item's current title, so a rename
   * follows; undefined while it loads.
   */
  export function usePageTitle(title: string | undefined): void;

  /**
   * A panel's bots in its list, each a group headed by the bot like the Superagent's secretary: its conversations
   * (tag bot=<key>) under it, folding, a + (a bot made without code opens an empty conversation; a panel's own intake
   * takes a line or a link) and a ⋯ (edit in Settings → Bots, switch off). `panel`: the panel's key (default/content).
   * Draws nothing when the panel has no bots. Absent in a Gerdr before 2026-12-11: reach it through the namespace
   * (`import * as core`) and skip it when undefined. What a bot is: Gerdr's docs/dev/INTAKES.md.
   */
  /** `exclude`: bot keys the panel draws itself (the Superagent's secretary, with its own row). */
  export function BotGroups(props: { panel: string; exclude?: string[]; className?: string }): ReactNode;
  /**
   * A bot's conversations as its group lists them (the Superagent secretary's chats' rules, one implementation for every
   * bot): `listed` every one not closed (closing — its ×, ⌘W, 关闭这条对话 — tags it botClosed), one nothing was said in
   * only while on screen, running first then most recently active; `recent` / `older` (quiet a week, folded under 更早).
   * `key`: the bot's key (<panel key>:<intake id>). Absent before 2026-12-11.
   */
  export function useBotChats(key: string): {
    listed: { id: string; title?: string; agent: string; cwd: string; status: string; tags?: Record<string, string>; [k: string]: unknown }[];
    recent: { id: string; title?: string; agent: string; cwd: string; status: string; tags?: Record<string, string>; [k: string]: unknown }[];
    older: { id: string; title?: string; agent: string; cwd: string; status: string; tags?: Record<string, string>; [k: string]: unknown }[];
    working: boolean;
  };
  /** Those conversations as Code's rows, with the bot's 更换 agent / 关闭这条对话; `row` adds a panel's own (where, untitled, current). */
  export function BotChats(props: { bot: string; row?: (session: string) => { where?: ReactNode; untitled?: string; current?: boolean } }): ReactNode;
  /**
   * One bot's row and its conversations under it (what BotGroups draws per bot), for a panel that places a bot itself
   * (the Superagent's secretary): name, fold, a gear, a +; a bot with a main conversation (intake `main`) opens it from
   * a click on the row. The gear is the bot's (intake `settings`: "panel", "bot" for Settings → Bots, none without);
   * `onSettings` is how this panel opens its own settings for "panel" (default: the panel's page). `name` / `lead` /
   * `badge` / `title` / `show` / `row` / `open`+`onFold` let the panel put its own on it.
   */
  export function BotGroup(props: {
    bot: string;
    name?: ReactNode;
    lead?: ReactNode;
    badge?: ReactNode;
    title?: string;
    show?: (session: string) => void;
    onSettings?: () => void;
    row?: (session: string) => { where?: ReactNode; untitled?: string; current?: boolean };
    open?: boolean;
    onFold?: () => void;
  }): ReactNode;
  /**
   * A bot's +: an empty conversation with it (an empty one already open comes back), shown by `show` (default: Code's
   * way) with the cursor in its message box; its id.
   */
  export function openBotChat(key: string, show?: (id: string) => void): Promise<string | undefined>;

  /**
   * Another panel's page drawn in this box, laid out by the box's width (usePanelPane() there: place "side").
   * `panel`: its name in this project ("content") or a key ("p/content"); `path`: one of its parts (its files in pages/part/),
   * or any page of it (default its home). The page it moves to is the person's, kept by Gerdr under `id` (default
   * panel + path): two of the same page need two ids. A conversation it asks for opens on the right.
   */
  export function PanelPart(props: { panel: string; path?: string; id?: string; className?: string }): ReactNode;

  /**
   * The parts of the screen Gerdr draws around a panel: under the sidebar's list, and a column right of the panes.
   * Drawn while this panel is on screen, or while it is shown on its base's screen (ui.json "base": "superagent" |
   * "code": the base's list and panes with what this code adds; the root is mounted out of sight then, and what is
   * inside these is shown regardless). On a phone their pieces become chips in the drawer. Written in ui/src/screen.tsx,
   * the person's own file of what they add to this panel's screen (drawn out of sight, so only these show from it).
   * AGENTS.md "Other panels' pages in yours".
   */
  export function UnderList(props: { children: ReactNode }): ReactNode;
  export function RightColumn(props: { children: ReactNode }): ReactNode;
  /** A column of blocks anywhere in your own page (a CodeView `sidebar`, a page's side), sharing its height. */
  export function Stack(props: { id?: string; className?: string; children: ReactNode }): ReactNode;

  /**
   * A block, in UnderList / RightColumn / Stack: a header (fold, icon, title, ⋯ opens it as a pane, dragging it onto a
   * split puts it there) over a body, resized by the line above it. `panel` + `path`: another panel's page (a
   * PanelPart), named and iconed from that panel's parts (the comment heading the part's file); else `children` under `title` / `icon`. `id`: its
   * name in this code, what the person's height / folded / page are kept under: keep it when moving the block.
   * `height` (px), `folded`: how it starts, until the person changes it. `actions`: your own buttons on its header,
   * before the ⋯ (a list's +), hidden while it is folded. In a CodeView's sidebar a long list's scroller is the body's
   * own top element, `absolute inset-0 overflow-y-auto`: Gerdr then takes its scrollbar to the sidebar's edge.
   */
  export function Section(props: {
    id: string;
    panel?: string;
    path?: string;
    title?: string;
    icon?: ReactNode;
    height?: number;
    folded?: boolean;
    actions?: ReactNode;
    children?: ReactNode;
  }): ReactNode;

  /** A row of small entries, wrapping: for pages reached rather than shown. */
  export function Tiles(props: { children: ReactNode }): ReactNode;
  /**
   * An entry in Tiles: panel `panel`'s page `path` (default its home) as its icon and name. A click opens it in the
   * main area (the pane opened from it before, as it was left); again while in front, back to its own page.
   */
  export function Tile(props: { id?: string; panel: string; path?: string; title?: string }): ReactNode;

  /**
   * A block with an assistant: of `panel` (pinned), else of the panel looked at last, else of the one on screen. A
   * panel's assistant is the page its ui.json names ("assistant"), else its Work agent. `id` default "assistant".
   */
  export function Assistant(props: { id?: string; panel?: string; height?: number; folded?: boolean }): ReactNode;
  /**
   * A block with a browser (the project's own): its own page starting at `url`, or with `follow`, the page of what the
   * main area is on (the one shown for it last, else the last its agent opened). `id` default "browser".
   */
  export function Browser(props: { id?: string; url?: string; follow?: boolean; height?: number; folded?: boolean }): ReactNode;

  /** One row of this panel's part of the phone drawer (usePhoneMenu). */
  export interface PhoneMenuItem {
    /** Stable per item (defaults to the label). */
    id?: string;
    label: string;
    /** E.g. a lucide icon element. */
    icon?: ReactNode;
    /** A count or short word at the row's end. */
    badge?: string | number;
    /** The drawer closes, then this runs. */
    onSelect: () => void;
  }

  /**
   * This panel's items in the phone drawer. On a phone the panel's top-left button opens Gerdr's drawer (projects, the
   * Code / panel switch, settings); while this panel is shown, these rows take the place of Code's tab list there. Put
   * what the panel's header can't fit on a phone: its secondary pages, logs, settings. Call it once in the page with
   * the current list; with none (or an empty list) the drawer is as in Code.
   */
  export function usePhoneMenu(items: PhoneMenuItem[]): void;

  /**
   * The panel's header in Gerdr's phone top bar: on a phone a panel sits under Gerdr's 44px bar (☰ at the left), and
   * a header of its own below it costs a second strip. Wrap the header (or its phone version) in this: on a phone its
   * children go into that bar right of ☰ (a portal, so they keep the panel's router and state); anywhere else they
   * render where they are. Keep it one row of ~40px: a back arrow, a truncating title, a few icon buttons.
   */
  export function PhoneBar(props: { children: ReactNode }): ReactNode;

  /** One row of this panel's part of the command palette (useSearchItems). */
  export interface SearchItem {
    /** Stable per item (defaults to the label). Searched too, so a short id like "t144" finds its row. */
    id?: string;
    /** Conversation opened by this item, so the sidebar can show the item once when its pane also matches. */
    sessionId?: string;
    label: string;
    /** A short word at the row's end, kept whole (a status): keep it short, the label gives way to it. Searched too. */
    detail?: string;
    /** detail's theme colour, as the panel colours the same status (default: muted). */
    tone?: "brand" | "ok" | "warn" | "bad";
    /** detail as a filled pill in its tone: a status that wants attention, like a board's 等你 badge. */
    pill?: boolean;
    /** When it last moved (ms), written at the row's end the way every list writes a time (`when`). */
    at?: number;
    /** More words to match that aren't shown (a summary, tags). */
    keywords?: string;
    /** E.g. a lucide icon element. */
    icon?: ReactNode;
    /**
     * The whole row drawn by the panel, in place of icon / label / detail: when ⌘K should show the same row as the
     * panel's own list (its icon, number, second line, status dot). label / detail / keywords are still what's
     * matched. Redrawn with every render of the page, so it stays live.
     */
    content?: ReactNode;
    /** The palette closes, then this runs (open the thing in the page). */
    onSelect: () => void;
  }

  /**
   * This panel's rows in Gerdr's command palette (⌘K). While this panel is shown, ⌘K lists them first, under the
   * panel's name (or heading), above conversations and commands, and filters them by what's typed. Anywhere else in
   * the project (Code, another panel) they follow the conversations, under "<panel> · <heading>"; a pick there shows
   * this panel first, then runs onSelect. Only once the panel has been opened since Gerdr started (it stays mounted). Give what someone
   * would look for in the panel (a board's tasks, a site's pages). Call it once in the page with the current list;
   * the list can be long (hundreds of rows), only the matching ones are drawn.
   */
  export function useSearchItems(items: SearchItem[], opts?: { heading?: string }): void;

  export function registerCard(type: string, component: ComponentType<CardProps>): () => void;

  /**
   * Code in this panel's place: while the panel is shown, Gerdr shows Code's panes (tabs, split panes, terminals, the
   * list beside them). Code isn't a special view, it is this with Code's default list; a panel makes its own Code
   * from the same parts:
   * - `list="add"` (default): `sidebar` is drawn above Code's own list; the panes are Code mode's;
   * - `list="replace"`: `sidebar` is the whole list, and the panel has panes of its own: its conversations (tagged
   *   `panel`) open there, Code's stay in Code mode, and each keeps what it had in front. Group them your own way (by
   *   a task's status, by person…) from useCodeRows and draw each with CodeRow, so rows look and behave as in Code.
   *   Code mode's panes (what the person has open there): useCodeRows("code").
   * The rest of the page isn't drawn while this is mounted. Experimental (2026-11).
   */
  export function CodeView(props: { sidebar?: ReactNode; list?: "add" | "replace" }): ReactNode;
  /**
   * A panel of pages, with splits (what a new panel's layout.tsx uses): `menu` is the list on the left, with what else is
   * open under it; its pages, conversations, browsers and terminals are panes beside it. `home`: the page shown when
   * nothing is open (the menu's first). `children`: the layout's `<Outlet />`, drawn where a page is (a pane, a block).
   * Keep `menu` outside the component, or memoize it. A list of your own instead of a menu: CodeView list="replace".
   */
  export type PagesMenu = { title?: string; items: { to: string; label: string; icon?: ReactNode }[] }[];
  export function PagesView(props: { menu: PagesMenu; home?: string; children: ReactNode }): ReactNode;
  /** A row of Code's list: one pane of the current project. */
  export type CodeRowInfo = {
    /** The pane's id: what CodeRow takes. */
    pane: string;
    kind: "session" | "terminal" | "file" | "browser" | "subagent" | "page" | "new";
    /** A panel's page in a pane (kind "page"): which panel and page, and the title the page gave it (usePageTitle). */
    page?: { key: string; path: string; title?: string };
    /** Its conversation (kind "session"; a subagent's pane: the conversation it belongs to). */
    session?: string;
    cwd?: string;
    /** The workspace its tab is in (Code's own grouping). */
    workspace: { id: string; name: string; cwd?: string };
    /** The pane in front. */
    current: boolean;
    /** For a pane that isn't a conversation (a browser page, a terminal, a file): the conversation in the same tab, the one it belongs to. */
    owner?: string;
    /**
     * Reached through a screen piece drawn now: one that opened it (a Section's ⋯, a Tile) or one drawing the page that
     * did (an article picked in the 内容 list, from that list on any screen). Which, as an id. The piece is its way back
     * (it lights what is in front, a click brings the pane up), so leave the row out of your list; with no such piece
     * drawn this is unset and the row is listed again.
     */
    inBlock?: string;
  };
  /**
   * With CodeView: the current project's panes as Code lists them. Follow the conversations' state with useSessions.
   * A panel hosting Code has a layout of its own: by default its panes; "code" gives Code mode's (what the person has
   * open there, e.g. to offer importing it). A conversation the panel started (tags.panel) opens in the panel's.
   */
  export function useCodeRows(of?: "here" | "code"): CodeRowInfo[];
  /**
   * When something happened, the way every list in Gerdr writes it: 刚刚, 3 分钟前 (`short`: 3m), then 16:53 today,
   * 昨天, 12/11, 2025/12/11 (`clock`: with the time after it, 12/11 16:53). Use it for any "last active / last run / sent at" in a list, so all lists read alike.
   * Gerdr after 2026-12-19: check it exists before relying on it.
   */
  export function when(at: string | number | undefined, opts?: { short?: boolean; now?: number; clock?: boolean }): string;
  /**
   * With CodeView: Code's own row (icon, status dot, unread, ⌘ number, its menu), the one row to draw every row of your
   * list with, so they all look and behave as in Code:
   * - `pane`: a pane's row (dragging it onto a pane too);
   * - `session`: a conversation's, whether or not it has a pane (without one, a click opens it; `current` marks it
   *   as the one you show);
   * - neither: something of yours with no conversation yet (a task not handed out): `label`, `icon`, `onPick`, `menu`
   *   (its right-click items) and `drag` (an HTML drag your drop targets take).
   * `where`: shown at its end instead of the folder. `below`: a line of yours under it, part of the row (hovered,
   * clicked, right-clicked and dragged with it). `time`: fallback timestamp (ms) when the row has no conversation.
   * `timeBelow`: the time it last moved ends `below` (on a phone instead of the second line; on desktop when idle).
   * `untitled`: what it reads while its conversation has no title yet.
   * `icon` also works with `pane` for a page's row (2026-12-23), so an item of your list keeps its icon when it's open.
   * `session` and rows without a conversation are from 2026-12-01: check `codeRowLoose` before relying on them.
   */
  export function CodeRow(props: {
    pane?: string;
    session?: string;
    where?: ReactNode;
    below?: ReactNode;
    time?: number;
    timeBelow?: boolean;
    untitled?: string;
    current?: boolean;
    label?: string;
    icon?: ReactNode;
    onPick?: () => void;
    menu?: () => CodeMenuItem[];
    /** A row with no pane: what it carries to a group of yours (useCodeRowDrop's `drag`). */
    drag?: { type: string; data: string };
  }): ReactNode;
  /** True when CodeRow takes `session` and rows with no conversation (absent in a Gerdr before 2026-12-01). */
  export const codeRowLoose: boolean | undefined;
  /**
   * With CodeView: Code's default list ("active" and the project's workspaces), the very part Code mode itself puts
   * beside its panes. Under list="replace", `<><Mine /><CodeList /></>` is what list="add" does.
   */
  export function CodeList(): ReactNode;
  /**
   * With CodeView: a place in your list that takes rows dropped on it (a group: a status, a person). Put the returned
   * ref on its element; a CodeRow (or a pane's title bar) dragged over it lights it up as Code's groups do, and
   * dropped, `fn` gets the pane and its conversation. Nothing moves in Code's layout: what it means is yours.
   * A CodeRow with no pane gives its `drag` instead (pane "", the conversation when it has one); a Gerdr before
   * 2026-12-04 dragged those as an HTML drag of `drag.type` instead, so take that too while you support one.
   */
  export function useCodeRowDrop(fn: (row: { pane: string; session?: string; drag?: { type: string; data: string } }) => void): (el: HTMLElement | null) => void;
  /**
   * With CodeView: your own items for a pane's menus (its ⋯ menu and its row's right-click menu): a task's status
   * and the like. `fn` is asked each time a menu is drawn; return [] for none. On a phone the ⋯ menu is the only
   * place for it: give there whatever your list does by hover, drag or right click.
   */
  export type CodeMenuItem = {
    id: string;
    label: string;
    icon?: ReactNode;
    disabled?: boolean;
    /** For what can't be undone: the first pick turns the item into this text, in red, with the menu still open; the second runs onSelect. */
    confirm?: string;
    /** With `children`: a small number after the label, how many there are. Older Gerdr: ignored. */
    count?: number;
    /** In red: it gives something up. */
    danger?: boolean;
    /**
     * Where in a pane's ⋯ menu, which reads: your items, the conversation, the window, the end. "low": under the
     * window's part, with the conversation's id (an id to copy); "end": last, by the close (give it up); left out: at the top. An item with id "agent" and
     * `children` is the conversation's agent switch, in its part. Older Gerdr: ignored, all in one block.
     */
    place?: "low" | "end";
    onSelect?: () => void;
    /** A second level, unfolded under the item when it's picked: for a list of choices that would make the menu long. */
    children?: CodeMenuItem[];
  };
  /**
   * `page`: the pane shows a page of yours instead of a conversation (an item with none yet, a to-do): answer by its
   * path, and that page needs no title bar of its own. Only your own pages. Older Gerdr (no `codePageRows`): never asked.
   */
  export function useCodeRowMenu(fn: (row: { pane: string; session?: string; page?: { key: string; path: string } }) => CodeMenuItem[]): void;
  /** Whether useCodeRowMenu and useCodePaneTag are asked about your pages too. Reach it through the namespace. */
  export const codePageRows: true;
  /**
   * With CodeView: Gerdr's own menu items for one of your conversations that has no pane (its tab was closed): what
   * a CodeRow's menu has besides yours (mark read, open beside, rename). For your own row drawn in its place, so it
   * offers the same menu as a CodeRow; call it when the menu opens.
   */
  export function codeSessionMenu(session: string): CodeMenuItem[];
  /**
   * With CodeView: close the phone's drawer (Code's list over the page), after something in your part of the list
   * opened what shows behind it. Overlays you open over Code (a sheet, a dialog) need `visible pointer-events-auto`
   * on themselves: the panel's page is hidden under Code, and they are part of it.
   */
  export function closeCodeDrawer(): void;
  /**
   * With CodeView: the folders the new-conversation page offers as quick picks while this panel shows, in place of
   * Code's own (the project's workspaces): your own idea of where work goes (the repositories in your settings).
   */
  /**
   * color: a CSS colour for its folder icon (e.g. the colour the person gave a repository). default: where a new one
   * starts when its pane has no folder of its own yet (otherwise the home folder): for a panel whose work has one usual place.
   */
  export type CodeDir = { path: string; name?: string; color?: string; default?: boolean };
  export function useCodeDirs(dirs: CodeDir[]): void;
  /**
   * With CodeView: what this panel calls a new one. The new-conversation page's title and an empty pane's tab say
   * `noun` instead of "新会话" / "New session" (e.g. "新任务" for a panel whose every conversation is a task). Older
   * Gerdr: absent.
   */
  export function useCodeNoun(noun: string): void;
  /**
   * With CodeView: every conversation started in Code while this panel shows goes through `fn` instead of becoming
   * Code's own: the new-conversation page (Cmd+T, newCodeTab), ⌘D (a copy of the focused one: same agent, folder,
   * mode), the overview's new agent, and a fork (`continueFrom`: the one forked, its chat carried along; `fork` / `forkText` / `forkBefore`: pass them on to ctx.sessions.start, so a running one can be forked and the same engine copies its session). Start one of
   * yours (e.g. a task's worker via a local function and ctx.sessions.start) in `cwd` with `agent` (and `mode`,
   * `continueFrom` when given), send nothing (the person types the first message), and resolve to its id; Code shows
   * it. Throw to fail (an error toast, nothing opens). Not routed: importing an agent's old conversation, /resume,
   * moving one to another folder or computer, and anything on another computer.
   * `title`: what the person said to start it (its title until it is named; Gerdr sends the message itself). The pane
   * shows the chat under it at once; list it by it too, before your function is done. Older Gerdr: not given.
   */
  /**
   * With CodeView: the conversations your list shows, in its order (every row that has a conversation, opened in Code
   * or not; leave out folded-away ones). While you host Code the keys go by it instead of Code's tabs and workspaces:
   * ⌘1–9 / prefix+1–9 the Nth, ⇧⌘] / ⇧⌘[ the next / previous, ⌘E the one shown before, ⌘W lands on the neighbour;
   * the workspace keys do nothing. CodeRow numbers itself while ⌘ is held; for a row you draw yourself, useCodeNumber.
   */
  export function useCodeOrder(sessions: string[]): void;
  /**
   * With CodeView: the conversations a phone's overview pages through while you host Code (its strip of tabs, the
   * swipe between them), in this order. Without it the overview is Code's "active" list, which yours doesn't show.
   * Give the ones worth swiping between (at work, waiting on the person), not your whole list.
   */
  export function useCodeOverview(sessions: string[]): void;
  /**
   * With useCodeOrder: makes your conversations alone on screen (or beside only a Browser pane / terminal) yours to
   * close. ⌘W / ⇧⌘W / a middle click / a pane's × on one call `fn` with the pane and its conversation, to answer your
   * way (ask where a task goes now, take a chat off your list); return false to hand it back and Gerdr closes it as
   * Code does. `tasks`: the conversations that show no × (closing them asks rather than closes); every one of them
   * until you give it. A split with another conversation or a panel page closes its part as Code does. Without this
   * hook your conversations close as in Code.
   */
  export function useCodeCloseFallback(fn: (row: { pane: string; session?: string }) => void | boolean, tasks?: string[]): void;
  /** With useCodeOrder: the number (1–9) to show on this conversation's row while ⌘ is held, else undefined. */
  export function useCodeNumber(session?: string): number | undefined;
  export function useCodeStart(fn: (o: { agent: string; cwd: string; mode?: string; title?: string; continueFrom?: string; fork?: boolean; forkText?: boolean; forkBefore?: string }) => Promise<string>): void;
  /**
   * With CodeView: what your Code opens with when there is nothing in it. Each time your panes come on screen, a
   * layout holding only the blank new-conversation pane gets your page `fn` answers there instead (null: keep it).
   * A Gerdr before 2026-12-18 doesn't have it: reach it through the namespace.
   */
  export function useCodeHome(fn: () => string | null | Promise<string | null>): void;
  /**
   * The person's own code in your panel: files in the panel's `user/ui/` (beside `ui/`; `user/` is theirs, never in
   * your git, untouched by updates), compiled with your UI. Offer a place for them (how a page's subpages are shown, a
   * block) and let the person's agent write the file, instead of building every view yourself. A file imports your
   * code with `@/…` (your `ui/src/`) and packages from your package.json.
   * useUserFiles: the files under `dir` ("views/"), relative to user/ui/, following edits.
   * UserView: draws `file`'s default export with `props`; missing or broken, `fallback` (its error is reported, the
   * page keeps working). A Gerdr before 2026-12-18 has neither: reach them through the namespace.
   */
  export function useUserFiles(dir?: string): string[];
  export function UserView(props: { file: string; props?: Record<string, unknown>; fallback?: ReactNode }): ReactNode;
  /**
   * With CodeView: a tag after a pane's title, what you know about the conversation in it (a task's number and
   * status); with `items`, a menu on it (move it). Data, drawn by Gerdr. Asked again whenever your component renders.
   */
  /** `short`: what it reads on a phone instead of `label` ("": the icon alone). A Gerdr before 2026-12-01 shows `label`. */
  export type CodePaneTag = { label: string; short?: string; icon?: ReactNode; tone?: "warn" | "ok" | "brand"; title?: string; items?: CodeMenuItem[] };
  /** Several tags come out as several chips, each with its own menu (where a task stands; what in it waits on the person). */
  /** Asked about your own pages in panes too, with `page` (see useCodeRowMenu). */
  export function useCodePaneTag(fn: (row: { pane: string; session?: string; page?: { key: string; path: string } }) => CodePaneTag | CodePaneTag[] | null | undefined): void;
  /**
   * What a page of yours in a pane stands for (an item with no conversation yet, a to-do), so its title bar is the one
   * it will have as a conversation: `dir`, where it will work (the path; a terminal beside it opens there); `task`:
   * alone on your screen it shows no ×, as your tasks (useCodeCloseFallback). Null: a page like any other. Older
   * Gerdr: absent, reach it through the namespace.
   */
  export function useCodePage(fn: (page: { key: string; path: string }) => { dir?: string; task?: boolean } | null | undefined): void;
  /**
   * With CodeView: a new tab in Code (the "new conversation" page), in `cwd` when given. From a list of yours that
   * can be drawn on another panel's screen (a part, a split), give `panel` (your panel's key, "<project>/<name>"): the
   * tab opens on your own screen and the conversation is yours; without it, it becomes the shown panel's. A Gerdr
   * before 2026-12-27 ignores `panel`.
   */
  export function newCodeTab(opts?: { cwd?: string; panel?: string }): void;
  /**
   * With CodeView: show a conversation as a pane of Code (its pane, else a new tab in the workspace for its directory).
   * Call it from onShowSession too, so this panel's conversations brought up from a notification open as panes.
   * Under list="add", this panel's conversations aren't listed in Code's workspaces while the panel shows: list them in `sidebar`.
   * `beside`: split on the right of the tab in front (your page in a pane handing its item to an agent, the item kept in sight).
   * `inPane`: in that pane (usePanelPane().id), in place of your page: a page that started the conversation becomes it,
   * in the same spot. Shown as usual when that pane is gone or the conversation has a pane already. Older Gerdr: ignored.
   * `from` with `beside`: your page's pane (usePanelPane().id); the conversation opens on its right in whatever layout
   * that pane is in, also another panel's (your page split into a composed panel), instead of your panel's own. It
   * takes the place of the conversation the same pane opened there before; from a block's id it goes beside the tab in
   * front. Always pass it. Older Gerdr: ignored (beside the tab in front of your panel's layout).
   */
  export function showInCodeView(session: string, replace?: string, opts?: { beside?: boolean; inPane?: string; from?: string }): void;
  /**
   * With CodeView: your page in pane `pane` (usePanelPane().id) becomes the conversation it starts, from the moment you
   * call this: the chat shows there with `text` (and `files`) said in it while `start` starts the conversation, sends it
   * that same message and gives its id; the conversation then takes over in the same chat, nothing drawn anew. Use this
   * instead of drawing the message yourself and calling showInCodeView with `inPane` at the end. `title`, `agent`,
   * `mode`, `model`, `effort`: what it will have (not given: the person's defaults). Resolves true once it is there;
   * `start` giving nothing (someone else has to decide first) brings your page back and resolves false, `start`
   * throwing brings it back and rejects. The page is unmounted meanwhile: keep what it needs then outside its state
   * (setDraftText for a DraftComposer's words). Absent on a Gerdr before 2026-12-30.
   */
  export function startInPane(
    pane: string,
    o: { text: string; cwd: string; title?: string; files?: { path: string; name: string; mime?: string }[]; agent?: string; mode?: string; model?: string; effort?: string },
    start: () => Promise<string | undefined>,
  ): Promise<boolean>;
  /** showInCodeView, then scroll its chat to the card with `ref` (a panel tool's gerdrCard.ref) and flash it. */
  export function jumpInCode(session: string, ref: string): void;
  /** With CodeView: the conversation in Code's focused pane, to mark its row in `sidebar`. */
  export function useCodeSession(): string | undefined;

  /**
   * How a card's question was settled outside the card (on your page, an answer given before), for DefaultCard: drawn
   * answered — `value` picked (several: one per line), a green edge, the choices closed — or, `dropped`, closed and
   * grey. `note`: the status line under the choices; `action`: at its end (e.g. a button to change the answer).
   */
  export type CardDone = { value?: string; dropped?: boolean; note?: ReactNode; action?: ReactNode };

  /**
   * The built-in card (title, body, choices answerable in place with undo), for a card type that only adds to it.
   * `done`: settled outside it. It keeps its height in every state (the "other" box becomes the status line), so give
   * `done` rather than swapping it for a smaller card once answered: a card that shrinks moves the chat being read.
   * `undoMs`: how long a pick waits, undoable, before it's sent (default 3000; a panel setting can give its own).
   * Gerdr before 2026-11-23 ignores it and waits 6s.
   * `corner`: your card type's own buttons (an ✕ to ignore, ↗ to open), at the right end of the kicker's line, which
   * wraps before them; keep them 24px or smaller. Don't lay buttons over the card instead: a long kicker runs under them.
   * A Gerdr before 2026-12-11 ignores it: check `cardCorner`.
   * `undoMs` 0: no countdown or undo, the pick goes at once (an answer only held, nothing sent yet).
   * `openCorner`: buttons beside `corner` only while the card can be answered (an ✕ to ignore it), gone on the click;
   * `doneCorner`: its other half, shown from the click on (a 改答案 taking 不改了's place).
   * `sentNote`: the status line after a pick made here, until `done` comes (else a generic "sent"): the line `done`
   * will have, so it changes once. `onSent`: the pick's call returned (also when it chose the answer it already had).
   * Gerdr before 2026-12-18 ignores these: check `cardOpenCorner`.
   */
  export function DefaultCard(props: {
    card: Card;
    done?: CardDone;
    undoMs?: number;
    corner?: ReactNode;
    openCorner?: ReactNode;
    doneCorner?: ReactNode;
    sentNote?: ReactNode;
    onSent?: (value: string) => void;
  }): ReactNode;
  /** True when DefaultCard takes `corner` (absent in a Gerdr before 2026-12-11). */
  export const cardCorner: boolean | undefined;
  /** True when DefaultCard takes `openCorner`, `doneCorner`, `sentNote` and `onSent` (absent in a Gerdr before 2026-12-18). */
  export const cardOpenCorner: boolean | undefined;
  /** True when DefaultCard draws a card's `secrets` as password fields (absent in a Gerdr before 2026-12-30). */
  export const cardSecrets: boolean | undefined;

  /** gerdr's toasts. */
  export const toast: {
    (message: ReactNode, opts?: Record<string, unknown>): string | number;
    success(message: ReactNode, opts?: Record<string, unknown>): string | number;
    error(message: ReactNode, opts?: Record<string, unknown>): string | number;
  };
}
