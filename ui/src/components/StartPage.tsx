import { ArrowRight, Folder, Globe, History, Search, ShieldCheck, SquareTerminal } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { toast } from "sonner";
import type { ComposerHandle, ContentBlock } from "@gerdr/chat";
import { Input } from "@/components/ui/input";
import {
  basename,
  browserHere,
  continueInPane,
  createInPane,
  focusPane,
  focusSession,
  movePaneToWorkspace,
  openTerminal,
  resumeInPane,
  runAction,
} from "@/lib/actions";
import { api, isNetworkError } from "@/lib/api";
import { realId } from "@/lib/begun";
import { DraftComposer } from "@/core/DraftComposer";
import { sendComposer, setComposerText } from "@/lib/composerText";
import { baseOf, MODE } from "@/lib/defaults";
import { t } from "@/lib/i18n";
import { activeTab, allLeaves, blankLeaf, leaves, locateSession, paneSpace, spaceWorkspaces, type PaneLeaf } from "@/lib/layout";
import { dialogOver, hasHwKeyboard, isCoarse, isPhone, keyboardUp } from "@/lib/phone";
import { applyOptions, chosenOptions, optionsShown, useStartOptions } from "@/lib/startOptions";
import { startWordsOf, stepOver, useStartSteps, type StartStep } from "@/lib/startPages";
import {
  begin,
  CODE,
  codeShown,
  get,
  giveUp,
  holdPane,
  hostDirs,
  hostStart,
  refreshAgents,
  sendShown,
  set,
  useStore,
  type AgentDef,
  titleOfWords,
} from "@/lib/store";
import { cn } from "@/lib/utils";
import { panelFolder, workProjectOf } from "@/lib/work";
import { AgentIcon, StatusDot } from "./AgentIcon";
import { AgentPluginPicker } from "./AgentPlugins";
import { keyText } from "./KeyCaps";
import { ago, ensureDir, expand, onlyPage, roleHint, setStarting, startingPanes, tilde, trimSlash, useStarting, within } from "./NewSession";
import { AgentMenu, FolderMenu, HostMenu, InstallAgents, OptionPick, StartHead, StartSteps } from "./StartParts";
import { NoBash } from "./NoBash";

const NO_DEFS: AgentDef[] = [];

/** The layout that holds pane `id`, on screen or put aside, with its owner ("" = Code's); undefined once the pane is closed. */
function layoutWith(id: string) {
  const s = get();
  return [[s.layoutOwner, s.layout] as const, ...Object.entries(s.stashed)].find(([, l]) => allLeaves(l).some((x) => x.pane.id === id));
}

/** Whether pane `id` is in the tab its layout shows, or will show once its panel is back on screen. */
function inFront(id: string) {
  const l = layoutWith(id)?.[1];
  return !!l && leaves(activeTab(l).root).some((p) => p.id === id);
}

/** The key of the panel pane `id` is in ("<project>/." for Code): not the one on screen, which the page can be out of sight of. */
function panelOfPane(id: string) {
  const [owner, l] = layoutWith(id) ?? ["", get().layout];
  return owner || `${paneSpace(l, id)}/${CODE}`;
}

/** Whether pane `id` is gone, or a blank one out of sight, which goes too (layout.dropIdleBlanks): nobody will see what is in its box. */
function pageLost(id: string) {
  const l = layoutWith(id)?.[1];
  const now = l && allLeaves(l).find((x) => x.pane.id === id)?.pane;
  return !now || (blankLeaf(now) && !inFront(id));
}

/** Whether something is typed and not sent, words or pictures, in the box with this id (the store's drafts). */
const written = (id: string) => !!get().drafts[id] || !!get().draftImgs[id]?.length;

/** What is typed and not sent goes from one box to another, after what is there already. */
function moveDraft(from: string, to: string) {
  if (!written(from)) return;
  const { drafts, draftImgs } = get();
  set({
    drafts: { ...drafts, [to]: [drafts[to], drafts[from]].filter(Boolean).join("\n\n"), [from]: "" },
    draftImgs: { ...draftImgs, [to]: [...(draftImgs[to] ?? []), ...(draftImgs[from] ?? [])], [from]: [] },
  });
}

let leaving = 0;

/**
 * A picker tapped with the phone's keyboard up opens once that has gone and the page has its height back. Opened at
 * once it was placed by the little room left above the keyboard, showed there for two frames and jumped.
 */
function keyboardFirst(e: MouseEvent<HTMLElement>) {
  const button = (e.target as Element).closest<HTMLElement>("[aria-haspopup]");
  if (!e.isTrusted || !button || !e.currentTarget.contains(button) || !isCoarse() || !keyboardUp()) return;
  e.stopPropagation();
  if (leaving) return;
  (document.activeElement as HTMLElement | null)?.blur();
  const open = () => {
    clearTimeout(leaving);
    leaving = 0;
    window.visualViewport?.removeEventListener("resize", open);
    button.click();
  };
  window.visualViewport?.addEventListener("resize", open);
  leaving = window.setTimeout(open, 300);
}

/**
 * The new-conversation page with the chat's own box on it: what is typed there starts the conversation and is its first
 * message, and a panel says on it what it is for (lib/startPages.ts). The page before it, NewSession, can be brought back
 * in Settings → Labs; what the two share (folders, earlier conversations, handing one over, the keys) is in both until
 * that one goes: docs/dev/todo/start-page.md.
 */
export function StartPage({ pane, focused }: { pane: PaneLeaf; focused: boolean }) {
  // Whose page it is, for its own words
  const [owner] = useState(() => panelOfPane(pane.id));
  // The page goes as soon as it's left (layout.dropIdleBlanks), and the next one is another pane: what was typed and
  // not sent waits here for the page of this panel that is looked at next. Also when the pane became a terminal or a
  // browser; the conversation begun in it has the same box
  const unsent = "new:" + owner;
  useLayoutEffect(() => {
    if (focused && !written(pane.id)) moveDraft(unsent, pane.id);
  }, [focused, pane.id, unsent]);
  useLayoutEffect(
    () => () => {
      const l = layoutWith(pane.id)?.[1];
      const now = l && allLeaves(l).find((x) => x.pane.id === pane.id)?.pane;
      if (!now || !(blankLeaf(now) || now.sessionId)) moveDraft(pane.id, unsent);
    },
    [pane.id, unsent],
  );
  const agents = useStore((s) => s.agents);
  const hosts = useStore((s) => s.hosts);
  // Which computer it starts on: "" = this one (docs/dev/MULTIHOST.md)
  const [host, setHost] = useState(pane.draft?.host ?? "");
  const [plugins, setPlugins] = useState<string[]>(pane.draft?.plugins ?? []);
  const [hostHomes, setHostHomes] = useState<Record<string, string>>({});
  const localHome = useStore((s) => s.home);
  const home = host ? (hostHomes[host] ?? "") : localHome;
  useEffect(() => {
    if (!host || hostHomes[host] !== undefined) return;
    api.dirs("", host).then(
      (d) => {
        setHostHomes((m) => ({ ...m, [host]: d.home }));
        setCwd((c) => (c === "" || c === "~" || c === tilde(localHome, localHome) ? "~" : c));
      },
      (e) => toast.error(t("newSession.hostUnreachable", { error: e.message ?? String(e) })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);
  const defAgent = useStore((s) => s.config.defaultAgent);
  const defs = useStore((s) => s.config.agents) ?? NO_DEFS;
  const [agent, setAgent] = useState(
    pane.draft?.agent ?? (agents.find((a) => a.id === defAgent && a.available)?.id || agents.find((a) => a.available)?.id || "claude"),
  );
  // The model, its effort and the mode: what is typed here goes out as the conversation starts, so they are picked
  // before it (user report: the page had no place for the model). Another computer's agent has its own, not known here.
  const [picks, setPicks] = useState<Record<string, string>>(() => ({ ...pane.draft?.config, ...(pane.draft?.mode ? { [MODE]: pane.draft.mode } : {}) }));
  const options = useStartOptions(agent, picks, (id, v) => setPicks((p) => ({ ...p, [id]: v })));
  const shownOptions = host ? [] : options;
  // No agent on this computer: looked for again while the page is open, so the page is ready as soon as one is
  // installed, from here or by hand
  const noAgent = !host && agents.length > 0 && !agents.some((a) => a.available);
  useEffect(() => {
    if (!noAgent) return;
    const look = () => void (!document.hidden && refreshAgents());
    look();
    const timer = setInterval(look, 3000);
    return () => clearInterval(timer);
  }, [noAgent]);
  // An agent that isn't installed can't be started: the first that is, which may be the one just installed
  useEffect(() => {
    const other = agents.find((a) => a.available);
    if (host || !other || agents.find((a) => a.id === agent)?.available !== false) return;
    setPicks({}); // the other one's models
    setAgent(other.id);
  }, [host, agents, agent]);
  // The hosting panel's usual place, when it marks one (core useCodeDirs, default), before the home folder; also in place
  // of the focused one's folder when that is inside it: each folder there is one task's own (an article's), not a place
  // to start another in. Nor is the panel's own folder, with its assistant in front: a task given to the Superagent
  // after a word with its secretary would have worked in the panel's code, and the small button hardly shows it
  const [cwd, setCwd] = useState(() => {
    const usual = host ? undefined : hostDirs()?.find((d) => d.default)?.path;
    const own = panelFolder(owner);
    const elsewhere = (d: string) => ![usual, own].some((p) => p && within(expand(d, home), p));
    const draft = pane.draft?.cwd;
    return tilde((draft && (pane.draft?.picked || elsewhere(draft)) ? draft : usual) ?? home, home);
  });
  const busy = useStarting(pane.id);
  const setBusy = (on: boolean) => setStarting(pane.id, on);
  const layout = useStore((s) => s.layout);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<ComposerHandle | null>(null);

  // The page is there to be typed into: its box is active as it comes in front, on a phone with the keyboard up (user
  // report), unlike a conversation's, which is mostly read. A page started from the list in the phone's drawer is in
  // front once that has closed. The drawer, the pickers and a dialog take the keyboard's place and give it back after,
  // but not one the person had put away (`typing`). A panel drawing its own page covers this one, focused as it is.
  const front = useStore((s) => codeShown(s)) && focused;
  const drawer = useStore((s) => s.drawer);
  const typing = useRef(true);
  useEffect(() => {
    if (!front) return void (typing.current = true); // as new when it comes back
    if (drawer) return;
    const f = () => (typing.current || hasHwKeyboard()) && !get().dialog && box.current?.focus();
    f();
    window.addEventListener("gerdr:refocus", f);
    return () => {
      window.removeEventListener("gerdr:refocus", f);
      typing.current = keyboardUp(); // the drawer is opening: the keyboard is only about to go
    };
  }, [front, drawer]);

  const abs = cwd.startsWith("~") ? home + cwd.slice(1) : cwd;
  // The open workspaces of this pane's project, as quick picks over the directory input: the input starts with the
  // current workspace's directory, and these switch it in one tap (typing a path on a phone is slow). Only this
  // computer's: another one's folders aren't these.
  // A panel hosting Code gives its own instead (core useCodeDirs): where work goes there isn't the workspaces, which
  // such a panel may not even show (the repositories in its settings). Code mode keeps the workspaces.
  const panelDirs = useStore((s) => hostDirs(s));
  const project = paneSpace(layout, pane.id);
  const wsDirs = useMemo(() => {
    // A panel's path may be written "~/…" (the Superagent panel's settings take what the person typed): expanded, or
    // the chip never matched the folder it picked and showed as not chosen
    if (panelDirs)
      return panelDirs.map((d) => {
        const cwd = trimSlash(expand(d.path, home));
        return { id: d.path, cwd, name: d.name || basename(cwd) || d.path, color: d.color };
      });
    const seen = new Set<string>();
    return spaceWorkspaces(layout, paneSpace(layout, pane.id))
      .filter((w) => w.cwd && !seen.has(w.cwd) && (seen.add(w.cwd), true))
      .map((w) => ({ id: w.id, cwd: w.cwd!, name: w.name, color: undefined as string | undefined }));
  }, [layout, pane.id, panelDirs, home]);
  // Whatever this pane becomes goes into the workspace whose folder is picked: the chips above name workspaces, and
  // picking one while the empty pane sat in another left the new session stuck in the wrong group (user report). The
  // pane's own workspace wins when it has that folder too; another computer's folders aren't these workspaces.
  const intoWorkspace = (dir: string) => {
    if (host) return;
    const d = trimSlash(dir);
    const l = get().layout;
    const own = allLeaves(l).find((x) => x.pane.id === pane.id)?.ws;
    if (!own || own.cwd === d) return;
    const to = spaceWorkspaces(l, paneSpace(l, pane.id)).find((w) => w.cwd === d);
    if (to) movePaneToWorkspace(pane.id, to.id);
  };
  // Earlier conversations here = gerdr's own sessions in this directory, whatever agent had them: a click carries one on
  // with its own agent, and the row's button hands it to the agent picked above (hub/handoff.go), so running out of one
  // agent's quota doesn't strand a conversation. Ones a pane already shows are listed too, marked, and clicking one with the
  // same agent jumps to its pane instead of opening it a second time. Not the agent's native history: that's a one-off
  // import (ImportAgentDialog), and as conversations move into gerdr it would only empty out. Work agent conversations
  // belong to their Work view, and never-used sessions (an empty pane) have nothing to resume.
  const sessions = useStore((s) => s.sessions);
  // Untitled = nothing said in it yet (a fresh pane, or a tab right after /clear): nothing to pick up, see ResumeDialog
  const old = Object.values(sessions)
    .filter((s) => s.cwd === abs && !!s.title && !workProjectOf(s.id) && (s.host?.id ?? "") === host)
    // A running session bumps updatedAt with every streamed chunk, so two running ones kept swapping places: order those by
    // when their turn started instead, which holds still for the whole turn.
    .sort((a, b) => (b.turn?.startedAt ?? b.updatedAt) - (a.turn?.startedAt ?? a.updatedAt))
    .map((s) => ({ s, open: !!locateSession(layout, s.id) }));
  // The list shows the latest dozen; the search goes through every one of them (titles; every word has to match)
  const [q, setQ] = useState("");
  const find = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = find.length ? old.filter(({ s }) => find.every((w) => `${s.title} ${s.id}`.toLowerCase().includes(w))) : old.slice(0, 12);
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  const agentName = nameOf(agent);

  // An earlier conversation carries on with its own agent, whatever card is picked above: clicking a Claude conversation
  // while Gemini was picked used to fork it into Gemini, and that was rarely what the click meant.
  const pick = (id: string, open: boolean) => {
    if (open) return focusSession(id);
    intoWorkspace(abs);
    resumeInPane(pane.id, id);
  };
  // Handing it to the picked agent (hub/handoff.go; the original stays) is the row's own button, so one agent running
  // out of quota still doesn't strand a conversation.
  const handoff = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      intoWorkspace(abs);
      await continueInPane(pane.id, id, agent);
    } catch {
    } finally {
      setBusy(false);
    }
  };

  // What is typed starts the conversation and is its first message; an empty box starts an empty one. The pane shows the
  // conversation from here on, before there is one (store/begun.ts), and this page is gone; when nothing could be
  // started a new one comes back, set as this one was (the pane's draft). Whatever goes wrong is thrown, never
  // swallowed: the box then puts the words and pictures back and says why (Composer's send), in the conversation's own
  // box when it got that far (it has this pane's id too).
  const start = async (content: ContentBlock[]) => {
    if (busy) throw new Error(t("panes.starting", { agent: agentName })); // an earlier one is being handed over here
    if (host && !home) throw new Error(t("newSession.hostUnreachable", { error: host }));
    if (noAgent) throw new Error(t("newSession.noAgent"));
    const cwd = trimSlash(abs);
    // A panel hosting Code starts it as its own (createInPane, core useCodeStart): no workspace of Code's for it
    if (host || !hostStart()) intoWorkspace(cwd);
    // A folder a conversation already runs in is there: skip the round trip, which is most of a second on a phone going
    // through the relay, before the one that starts the session
    const inUse = Object.values(get().sessions).some((x) => !!x.cwd && trimSlash(x.cwd) === cwd && (x.host?.id ?? "") === host);
    const at = Date.now();
    const title = titleOfWords(content);
    const id = begin(
      pane.id,
      {
        agent,
        base: baseOf(agent),
        cwd,
        title: title || undefined,
        host: host ? { id: host, name: hosts.find((h) => h.id === host)?.name ?? host } : undefined,
        ...optionsShown(agent, shownOptions),
        agentSessionId: "",
        status: "idle",
        createdAt: at,
        updatedAt: at,
        lastSeq: 0,
        pending: 0,
      },
      createInPane(
        pane.id,
        {
          agent,
          cwd,
          tags: plugins.length ? { agentPlugins: plugins.join(",") } : undefined,
          host: host || undefined,
          ...chosenOptions(shownOptions, !host && !!hostStart()),
        },
        { quiet: true, said: title || undefined, first: inUse ? undefined : ensureDir(cwd, host || undefined), ready: (id) => applyOptions(id, shownOptions) },
      ),
    );
    try {
      await (content.length ? sendShown(id, content) : realId(id));
    } catch (e) {
      // What was said after it is back in the box by now, and this goes before it: a box puts what failed in front of
      // what is there. Then the page is back, or what is in the box waits for the next one
      await new Promise((r) => setTimeout(r));
      const lost = pageLost(pane.id);
      setTimeout(() => {
        giveUp(pane.id);
        if (lost) moveDraft(pane.id, unsent);
      });
      if (!lost || !content.length) throw e;
      // Said over whatever is looked at by now: the reason alone wouldn't say what it is about
      const why = isNetworkError(e) ? t("newSession.offline") : ((e as Error).message ?? String(e));
      throw new Error(t("newSession.notStarted", { error: why }));
    }
  };

  // The terminal opens beside the page, which stays, the caret in its box. A phone shows only one of two side by side:
  // there it is the terminal, or the tap would seem to do nothing
  const install = async (command: string) => {
    await holdPane(pane.id, openTerminal("right", command));
    if (!isPhone()) focusPane(pane.id);
  };

  // A step is said as if it were typed and sent: it shows in the box on its way, and is back there when it didn't get
  // out. What is half-written there is for another conversation, and waits for the next page.
  const say = (s: StartStep) => {
    moveDraft(pane.id, unsent);
    setComposerText(pane.id, s.say);
    sendComposer(pane.id);
    stepOver(owner, s.id);
  };

  // Ctrl+D 关掉这个空 pane（像在空 shell 里按 ^D 退出）：两次 Ctrl+C 退出 agent 之后落到这一屏，再按它才关 pane。
  // 挂在 window 上、只看这个 pane 是不是焦点：原来挂在这一屏的 div 上，关了别的 pane、点过别处之后
  // 光标不在这一屏里面（落到了 body），按了没反应（用户报的）。
  // 光标在输入框里时不管：mac 上那是「删掉后面一个字」。
  useEffect(() => {
    if (!focused) return;
    const onKey = (e: KeyboardEvent) => {
      // Esc too: this page is gone the moment it's left anyway (layout.dropIdleBlanks), so it dismisses like a dialog
      const esc = e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      if (e.defaultPrevented || (!esc && (e.key !== "d" || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey))) return;
      const a = document.activeElement as HTMLElement | null;
      // The page's own box has the caret from the start: with nothing in it, these still close the page
      const emptyBox = a instanceof HTMLTextAreaElement && !a.value && root.current?.contains(a);
      if (a && !emptyBox && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
      // A workspace's only, blank tab is its empty state: closing it would only put the same page back. And with a start
      // under way the page isn't unused: closed now, the conversation would come up nowhere
      if (esc && (startingPanes.has(pane.id) || onlyPage(pane.id))) return;
      if (get().dialog || dialogOver(root.current)) return;
      e.preventDefault();
      focusPane(pane.id);
      // Same as ⌘W, so a panel hosting Code closes it its own way (actions/hosted.ts: the page goes and the task seen
      // before comes back). Calling closeFocusedPane here only removed the tab, and the panel put an empty page back
      runAction("closePane");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, pane.id]);

  // A panel with no words of its own has the general ones: what Code says about folders and code isn't said for it
  const words = startWordsOf(owner) ?? { title: t("newSession.startTitle"), placeholder: t("newSession.startPlaceholder") };
  const steps = useStartSteps(owner, words.steps);
  const link = "flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-accent hover:text-foreground disabled:opacity-50";
  const folder = trimSlash(abs) === trimSlash(home) ? t("newSession.homeFolder") : (wsDirs.find((d) => d.cwd === trimSlash(abs))?.name ?? basename(abs));

  return (
    <div
      ref={root}
      className="flex h-full items-start justify-center overflow-auto p-6 max-md:px-3 max-md:pt-6"
      onPointerDownCapture={(e) => {
        // On the page itself: React also sends here the touches in the pickers' menus, which lie over it. With a menu open
        // the keyboard is only away for that (its button tapped again, to close it)
        const page = e.currentTarget;
        if (page.contains(e.target as Node) && !page.querySelector("[aria-haspopup][aria-expanded=true]")) typing.current = keyboardUp();
      }}
      onClickCapture={keyboardFirst}
    >
      {/* Every part is a block as wide as the box, and all words start on one line, 17px in from the blocks' edge (their
          padding and border), the headings between them too. The pickers and the list had no block of their own, and
          looked pushed in between the box and the search field (user report) */}
      <div className="w-full max-w-2xl space-y-6 md:mt-[11vh]">
        <StartHead words={words} />
        {/* The composer has 12px of its own around the box */}
        <div className="@container -mx-3">
          <DraftComposer
            id={pane.id}
            handle={(h) => (box.current = h)}
            agent={agent}
            cwd={abs}
            submit={start}
            emptyOk
            sendLabel={t("newSession.start")}
            placeholder={words.placeholder}
            bar={
              <>
                <AgentMenu
                  agents={agents}
                  value={agent}
                  missing={noAgent}
                  onChange={(id) => {
                    if (id !== agent) setPicks({}); // another agent's models
                    setAgent(id);
                  }}
                  hint={(id) => roleHint(defs.find((d) => d.id === id))}
                />
                <OptionPick agent={agent} agentName={agentName} groups={shownOptions.filter((g) => g.id !== MODE)} />
              </>
            }
          />
          {/* Who does it is in the box; where, and what it may do, in a tray that comes out from behind it. The box is
              positioned (Composer) and the tray isn't, so it is drawn over it; the pickers are, or the empty margin
              below the box would take the taps on their upper edge */}
          <div className="mx-3 -mt-5.5 rounded-b-2xl border border-t-0 border-border/60 bg-muted/40 px-2.5 pt-3.5 pb-1">
            <div className="relative flex flex-wrap items-center gap-x-1">
              {hosts.length > 0 && (
                <HostMenu
                  hosts={hosts}
                  value={host}
                  onChange={(id) => {
                    if (id !== host) setPlugins([]);
                    setHost(id);
                  }}
                />
              )}
              <FolderMenu
                label={folder}
                dirs={host ? [] : wsDirs}
                cwd={trimSlash(abs)}
                value={cwd}
                onChange={(v) => setCwd(tilde(v, home))}
                host={host || undefined}
                hostHome={home}
              />
              <OptionPick
                agent={agent}
                agentName={agentName}
                groups={shownOptions.filter((g) => g.id === MODE)}
                lead={<ShieldCheck className="mr-0.5 size-3.5 shrink-0" />}
              />
              <AgentPluginPicker chip key={host} host={host} project={project} selected={plugins} onChange={setPlugins} />
            </div>
          </div>
        </div>
        {!host && <NoBash />}
        {noAgent ? (
          <InstallAgents agents={agents} onInstall={install} />
        ) : (
          <StartSteps steps={steps} busy={busy} onSend={say} onSkip={() => stepOver(owner, ...steps.map((s) => s.id))} />
        )}
        {old.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center gap-1.5 px-4.25 text-[12px] text-muted-foreground">
              <History className="size-3.5" />
              {t("newSession.continue")}
              {/* Whose list it is, as the button above writes it: with the folder a small button in place of a field
                  over the list, nothing said that the two go together (user report) */}
              <span className="ml-1.5 flex min-w-0 items-center gap-1" title={abs}>
                <Folder className="size-3.5 shrink-0" />
                <span className="truncate">{folder}</span>
              </span>
            </div>
            <div className="rounded-xl border bg-card">
              {/* The search is the card's first line, not a box in a box; the line under it says it is active */}
              {old.length > 12 && (
                <div className="relative border-b focus-within:border-ring">
                  <Search className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder={t("resumeDialog.search")}
                    className="border-0 bg-transparent pl-9 text-[13px] shadow-none focus-visible:ring-0 dark:bg-transparent"
                  />
                </div>
              )}
              <div className="space-y-0.5 p-1">
                {find.length > 0 && shown.length === 0 && <div className="px-3 py-1.5 text-[12px] text-muted-foreground">{t("newSession.noMatch")}</div>}
                {shown.map(({ s: o, open }) => (
                  <div key={o.id} className="group flex items-center rounded-lg hover:bg-accent">
                    <button
                      disabled={busy}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-1.5 px-3 py-1.5 text-left text-[13px]",
                        o.agent !== agent && "group-hover:pr-1 [@media(hover:none)]:pr-1", // the button after it ends the line then
                      )}
                      title={open ? t("newSession.alreadyOpenTitle") : undefined}
                      onClick={() => pick(o.id, open)}
                    >
                      <AgentIcon agent={o.agent} className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{o.title || o.id}</span>
                      {open && (
                        <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                          <StatusDot status={o.status} />
                          {t("newSession.opened")}
                        </span>
                      )}
                      <span className="shrink-0 text-[11px] text-muted-foreground">{ago(o.updatedAt)}</span>
                    </button>
                    {/* Another agent's conversation: hand it to the picked one. Shown on hover, always on touch screens */}
                    {o.agent !== agent && (
                      <button
                        disabled={busy}
                        title={t("newSession.handoffTitle", { from: nameOf(o.agent), agent: agentName })}
                        onClick={() => void handoff(o.id)}
                        className="mr-2 hidden shrink-0 items-center gap-0.5 rounded-sm px-1 py-1 text-muted-foreground group-hover:flex hover:bg-background hover:text-foreground [@media(hover:none)]:flex"
                      >
                        <ArrowRight className="size-3" />
                        <AgentIcon agent={agent} className="size-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        {/* What else the pane can be, and what is rarely needed here */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2.75 text-[12px] text-muted-foreground">
          <button
            className={link}
            disabled={busy || (!!host && !home)}
            title={keyText("splitTerminal") ? t("newSession.terminalHereKey", { key: keyText("splitTerminal") }) : t("newSession.terminalHere")}
            onClick={() => {
              intoWorkspace(abs);
              void openTerminal({ pane: pane.id, cwd: abs, host: host || undefined });
            }}
          >
            <SquareTerminal className="size-3.5" />
            {t("newSession.terminal")}
          </button>
          <button
            className={link}
            disabled={busy}
            title={t("newSession.browserHere")}
            onClick={() => {
              intoWorkspace(abs);
              void browserHere(pane.id);
            }}
          >
            <Globe className="size-3.5" />
            {t("newSession.browser")}
          </button>
          <button className={link} onClick={() => set({ dialog: { kind: "importAgent", agent, cwd: abs, paneId: pane.id, host: host || undefined } })}>
            <History className="size-3.5" />
            {t("newSession.import", { agent: agentName })}
          </button>
        </div>
      </div>
    </div>
  );
}
