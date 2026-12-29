import { ArrowUp, Check, ChevronDown, Download, Folder, Laptop, Loader2, Pin, Server, Settings2, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { OptionMenu, OptionsMenu, type OptGroup } from "@gerdr/chat/components/OptionMenu";
import { useTouchMenu } from "@gerdr/chat/ui/touch-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { setDefaults } from "@/lib/defaults";
import { pinnedFirst, toggleFolderPin, useFolderPins } from "@/lib/folderPins";
import { api, type GitState } from "@/lib/api";
import { set, useStore, type AgentDef } from "@/lib/store";
import { stepOver, type StartStep, type StartWords } from "@/lib/startPages";
import type { AgentInfo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { AgentIcon } from "./AgentIcon";
import { DirPicker } from "./NewSession";

// The pieces of the start page (StartPage.tsx), around the chat's own box: what the panel is and can be asked
// (lib/startPages.ts), who does it, where, and with what. The words also stand over an assistant's empty chat.

const PILL = "rounded-full border border-border/60 bg-muted/50 pr-2 text-foreground/90";

/** A picker closed, by a pick or Esc: the caret goes back to the page's box (NewSession listens), ready to type. */
const toBox = () => void window.dispatchEvent(new Event("gerdr:refocus"));
const backToBox = (e: Event) => {
  e.preventDefault();
  toBox();
};

/**
 * One of the pickers around the box, closed: its icon, what is picked, the arrow. They look as the chat's own dropdowns
 * under its box (packages/chat OptionMenu), all of them: they stand in one row.
 */
export function PickButton({ className, children, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-7 min-w-0 max-w-52 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground data-[state=open]:bg-muted",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDown className="size-3 shrink-0 opacity-60" />
    </button>
  );
}

export function StartHead({ words, small }: { words: StartWords; small?: boolean }) {
  return (
    <div className={cn("text-center", small ? "space-y-1.5" : "space-y-2.5")}>
      <h1 className={cn("font-semibold tracking-tight text-balance", small ? "text-[16px]" : "text-[26px] leading-tight max-md:text-[22px]")}>{words.title}</h1>
      {/* break-keep: Chinese turns to the next line after a comma or a full stop, not in the middle of a word */}
      {words.text && <p className="mx-auto max-w-md text-[13px] leading-6 text-balance break-keep wrap-anywhere text-muted-foreground">{words.text}</p>}
    </div>
  );
}

/** What the AI can set up first (startPages useStartSteps): each is the message itself, to send. */
export function StartSteps({
  steps,
  busy,
  onSend,
  onSkip,
}: {
  steps: StartStep[];
  busy: boolean;
  onSend: (s: StartStep) => void;
  /** All of them, in one go: whoever wants none of this shouldn't have to say so line by line (the person, 2026-12-23). */
  onSkip: () => void;
}) {
  if (!steps.length) return null;
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 px-4.25 text-[12px] text-muted-foreground">
        <Sparkles className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("newSession.steps")}</span>
        <button
          type="button"
          disabled={busy}
          onMouseDown={(e) => e.preventDefault()} // it goes as it's clicked: the caret stays in the page's box
          onClick={onSkip}
          className="relative -my-1 -mr-1.5 shrink-0 rounded-md px-1.5 py-1 after:absolute after:-inset-x-2 after:-inset-y-1.5 hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          {t("newSession.stepSkip")}
        </button>
      </div>
      <div className="divide-y rounded-xl border bg-card">
        {steps.map((x) => (
          <div key={x.id} className="flex items-center gap-3 py-2 pr-2.5 pl-4">
            <span className="min-w-0 flex-1 text-[13px] leading-5 text-pretty">{x.say}</span>
            <Button variant="outline" size="sm" className="h-7 shrink-0 gap-1 px-2 text-[12px]" disabled={busy} onClick={() => onSend(x)}>
              <ArrowUp className="size-3.5" />
              {t("newSession.stepSend")}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * On a computer with no agent, in place of the setup steps, which have no one to go to: how to get one. The command is
 * its maker's own installer, run in a terminal beside the page, so the person sees what it does.
 */
export function InstallAgents({ agents, onInstall }: { agents: AgentInfo[]; onInstall: (command: string) => Promise<void> }) {
  const [opening, setOpening] = useState(false);
  const list = agents.filter((a) => a.install);
  if (!list.length) return null;
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 px-4.25 text-[12px] text-muted-foreground">
        <Download className="size-3.5 shrink-0" />
        {t("newSession.noAgent")}
      </div>
      <div className="divide-y rounded-xl border bg-card">
        {list.map((a) => (
          <div key={a.id} className="flex items-center gap-3 py-2 pr-2.5 pl-4">
            <AgentIcon agent={a.id} className="size-4" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] leading-5">{a.name}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground" title={a.install}>
                {a.install}
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-7 shrink-0 px-2 text-[12px]"
              disabled={opening}
              onClick={() => (setOpening(true), void onInstall(a.install!).finally(() => setOpening(false)))}
            >
              {t("newSession.install")}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

const GIT_WINDOWS = "https://git-scm.com/download/win";

/**
 * Windows without Git Bash: agents write bash, and in PowerShell it goes wrong in ways that look like the agent's
 * mistakes, so it is said here and not only in the diagnosis. What the backend's last check found; looked at again
 * when the person comes back to the window, which is after installing it. Closed once, it stays closed.
 */
export function NoBash() {
  const missing = useStore((s) => s.doctor?.checks.some((c) => c.id === "tool:shell" && c.level === "warn"));
  const over = useStore((s) => s.config.startOver?.[HERE]?.includes("bash"));
  const known = useStore((s) => !!s.doctor);
  useEffect(() => {
    if (!known && !over)
      void api.doctor().then(
        (d) => d && set({ doctor: d }),
        () => {},
      );
  }, [known, over]);
  useEffect(() => {
    if (!missing || over) return;
    const look = () =>
      void api.doctorRun(false).then(
        (d) => set({ doctor: d }),
        () => {},
      );
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [missing, over]);
  const [git, setGit] = useState<GitState | null>(null);
  const busy = !!git?.stage;
  useEffect(() => {
    if (missing && !over) void api.git().then(setGit, () => {}); // one may be running already (another window)
  }, [missing, over]);
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(
      () =>
        void api.git().then(
          (g) => {
            setGit(g);
            if (!g.stage && !g.error)
              void api.doctorRun(false).then(
                (d) => set({ doctor: d }),
                () => {},
              );
          },
          () => {},
        ),
      1000,
    );
    return () => clearInterval(id);
  }, [busy]);
  if (!missing || over) return null;
  const how =
    git?.stage === "download"
      ? t("newSession.noBashDownload", { percent: Math.floor((100 * (git.done ?? 0)) / (git.total || 1)) })
      : git?.stage
        ? t("newSession.noBashUnpack")
        : git?.error || t("newSession.noBashHow");
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-card py-2 pr-2.5 pl-4">
      <Download className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-[13px] leading-5">
        {t("newSession.noBash")}
        <span className="block text-[12px] text-muted-foreground">{how}</span>
      </span>
      <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-[12px]" onClick={() => stepOver(HERE, "bash")}>
        {t("newSession.stepSkip")}
      </Button>
      <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-[12px]" asChild>
        <a href={GIT_WINDOWS} target="_blank" rel="noreferrer">
          {t("newSession.noBashOwn")}
        </a>
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="h-7 shrink-0 px-2 text-[12px]"
        disabled={busy}
        onClick={() =>
          void api.gitInstall().then(
            () => setGit({ supported: true, stage: "download" }),
            (e) => setGit({ supported: true, error: String(e?.message || e) }),
          )
        }
      >
        {busy && <Loader2 className="size-3.5 animate-spin" />}
        {t("newSession.noBashGet")}
      </Button>
    </div>
  );
}
/** Under which startOver keeps it: about this computer, not one panel. */
const HERE = "computer";

export function AgentMenu({
  agents,
  value,
  missing,
  onChange,
  hint,
}: {
  agents: { id: string; name: string; available: boolean; error?: string; addon?: string }[];
  value: string;
  /** None of them is installed, the one it shows included. */
  missing: boolean;
  onChange: (id: string) => void;
  hint: (d?: AgentDef["id"]) => string;
}) {
  const cur = agents.find((a) => a.id === value);
  const menu = useTouchMenu();
  return (
    <DropdownMenu {...menu.rootProps}>
      <DropdownMenuTrigger asChild {...menu.triggerProps}>
        <PickButton className={PILL} title={cur?.name ?? value}>
          <AgentIcon agent={value} className="size-4" />
          {/* A phone or a narrow split: the icon says it, as in a conversation's box, and the model beside it has room */}
          <span className="truncate @max-md:hidden">{cur?.name ?? value}</span>
          {missing && <span className="shrink-0 text-muted-foreground">{t("newSession.notInstalled")}</span>}
        </PickButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={backToBox} onInteractOutside={menu.onInteractOutside}>
        {agents.map((a) => (
          <DropdownMenuItem key={a.id} disabled={!a.available} title={a.error} onClick={() => onChange(a.id)} className="gap-2.5">
            <AgentIcon agent={a.id} className="size-4" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px]">{a.name}</span>
              {(!a.available || hint(a.id)) && (
                <span className="block truncate text-[11px] text-muted-foreground">
                  {a.available ? hint(a.id) : (a.addon && a.error) || t("newSession.notInstalled")}
                </span>
              )}
            </span>
            {a.id === value && <Check className="size-3.5 text-brand" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => set({ dialog: { kind: "settings", tab: "agents" } })} className="text-[12px] text-muted-foreground">
          <Settings2 className="size-3.5" />
          {t("newSession.agentSettings")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The model with its effort, or the permission mode, of the conversation about to start: the chat's own menus, so they
 * read and work as they do once it runs (lib/startOptions.ts). Nothing for an agent whose choices aren't known yet.
 */
export function OptionPick({ agent, agentName, groups, lead }: { agent: string; agentName: string; groups: OptGroup[]; lead?: ReactNode }) {
  if (!groups.length) return null;
  const save = () => setDefaults(agent, Object.fromEntries(groups.map((g) => [g.id, g.value])));
  if (groups.length > 1) return <OptionsMenu agentName={agentName} groups={groups} chevron onSetDefault={save} onClosed={toBox} />;
  const [g] = groups;
  return (
    <OptionMenu
      agentName={agentName}
      label={g.label}
      value={g.value}
      options={g.options}
      onChange={g.onChange}
      defaultValue={g.defaultValue}
      onSetDefault={save}
      lead={lead}
      onClosed={toBox}
    />
  );
}

export function HostMenu({
  hosts,
  value,
  onChange,
}: {
  hosts: { id: string; name: string; online: boolean; error?: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const all = [{ id: "", name: t("newSession.thisComputer"), online: true, error: undefined as string | undefined }, ...hosts];
  const cur = all.find((h) => h.id === value);
  const menu = useTouchMenu();
  return (
    <DropdownMenu {...menu.rootProps}>
      <DropdownMenuTrigger asChild {...menu.triggerProps}>
        <PickButton>
          {value ? <Server className="size-3.5 shrink-0" /> : <Laptop className="size-3.5 shrink-0" />}
          <span className="truncate">{cur?.name ?? value}</span>
        </PickButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56" onCloseAutoFocus={backToBox} onInteractOutside={menu.onInteractOutside}>
        {all.map((h) => (
          <DropdownMenuItem key={h.id || "local"} title={h.error} onClick={() => onChange(h.id)} className="text-[13px]">
            {h.id ? <Server className="size-3.5" /> : <Laptop className="size-3.5" />}
            <span className="min-w-0 flex-1 truncate">{h.name}</span>
            {h.id && <span className={cn("size-1.5 rounded-full", h.online ? "bg-ok" : "bg-muted-foreground/40")} />}
            {h.id === value && <Check className="size-3.5 text-brand" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The working folder: the usual ones in one click, the pinned ones on top, any other by typing its path. */
export function FolderMenu({
  label,
  dirs,
  cwd,
  value,
  onChange,
  host,
  hostHome,
}: {
  label: string;
  dirs: { id: string; cwd: string; name: string; color?: string }[];
  /** The folder picked, in full, to mark it among `dirs`. */
  cwd: string;
  /** As typed ("~/x"). */
  value: string;
  onChange: (v: string) => void;
  host?: string;
  hostHome?: string;
}) {
  const [open, setOpen] = useState(false);
  const pins = useFolderPins();
  const list = useRef<HTMLDivElement>(null);
  const togglePin = (dir: string) => {
    toggleFolderPin(dir);
    // It goes to the top at once, which may be out of sight: a frame later, or React, which puts the focus back on the
    // button it moved, puts the list back where it was too
    if (!pins.includes(dir)) requestAnimationFrame(() => list.current?.scrollTo({ top: 0, behavior: "smooth" }));
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <PickButton title={value}>
          <Folder className="size-3.5 shrink-0" />
          <span className="truncate">{label}</span>
        </PickButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-96 max-w-[calc(100vw-2rem)] space-y-1 p-1.5"
        // With folders to pick from, the path field waits below them instead of opening its own list over everything. The
        // focus goes from the button to the first folder: left there, the next Tab closes the menu and no key gets into it
        onOpenAutoFocus={(e) => {
          if (!dirs.length) return;
          e.preventDefault();
          if (document.activeElement?.matches("button")) list.current?.querySelector("button")?.focus();
        }}
        onCloseAutoFocus={backToBox}
      >
        {dirs.length > 0 && (
          <div ref={list} className="max-h-64 overflow-auto">
            {pinnedFirst(dirs, pins).map((d) => {
              const pinned = pins.includes(d.cwd);
              const pin = t(pinned ? "newSession.unpinWorkspace" : "newSession.pinWorkspace", { name: d.name });
              return (
                <div key={d.id} className="group/dir flex rounded-sm hover:bg-accent">
                  <button
                    type="button"
                    onClick={() => (onChange(d.cwd), setOpen(false))}
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2 text-left text-[13px]"
                  >
                    <Folder className={cn("size-3.5 shrink-0", !d.color && "text-muted-foreground")} style={d.color ? { color: d.color } : undefined} />
                    <span className="shrink-0">{d.name}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">{d.cwd}</span>
                    {d.cwd === cwd && <Check className="size-3.5 shrink-0 text-brand" />}
                  </button>
                  <button
                    type="button"
                    title={pin}
                    aria-label={pin}
                    aria-pressed={pinned}
                    onClick={() => togglePin(d.cwd)}
                    className={cn(
                      "flex w-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:opacity-100",
                      !pinned && "opacity-0 group-hover/dir:opacity-100 [@media(hover:none)]:opacity-40",
                    )}
                  >
                    {/* A thin grey line, pinned or not: filled and blue, it was the loudest thing in the list (user report) */}
                    <Pin className="size-2.75" strokeWidth={1.75} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {/* "~/", not "~": the home folder's own folders are listed at once, so a newcomer picks instead of typing */}
        <DirPicker
          inList
          floatStatus
          skipPanels
          value={value === "~" ? "~/" : value}
          onChange={onChange}
          onEnter={(v) => (onChange(v), setOpen(false))}
          host={host}
          hostHome={hostHome}
        />
      </PopoverContent>
    </Popover>
  );
}
