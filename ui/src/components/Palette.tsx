import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { basename, focusSession } from "@/lib/actions";
import { allCommands, runCommand } from "@/lib/commands";
import { formatCombo } from "@/lib/keys";
import { currentSpace, locateSession, spaceOf } from "@/lib/layout";
import { panelTitle } from "@/lib/panels";
import { panelOfKey, spaceOfKey, useWorkProject } from "@/lib/work";
import { usePanelSearches, type SearchItem } from "@/core/search";
import { closeDialog, setWorkPanel, useStore, useStoreWhile } from "@/lib/store";
import { AgentIcon, StatusDot, dotStatus } from "./AgentIcon";
import { t } from "@/lib/i18n";
import { when } from "@/lib/when";
import { rankSearch, searchWorkspace } from "@/lib/workspaceSearch";

// A panel row's status colour (SearchItem.tone / pill): theme tokens, so it matches how the panel draws that status
const TEXT = { brand: "text-brand", ok: "text-ok", warn: "text-warn", bad: "text-bad" } as const;
const PILL = { brand: "bg-brand", ok: "bg-ok", warn: "bg-warn", bad: "bg-bad" } as const;

// When a row last moved: rows found by the same word are told apart by it (the person, 2026-12-24)
function RowTime({ at, className }: { at: number; className?: string }) {
  return <span className={cn("shrink-0 text-[11px] text-muted-foreground tabular-nums", className)}>{when(at, { clock: true })}</span>;
}

// The command palette (prefix+: / ⌘K; a query starting with "/" lists only commands): the shown panel's own rows (useSearchItems in @gerdr/core), the conversations
// open in a pane, the project's other panels' rows, then commands. Conversations before commands: jumping to one is what ⌘K is mostly for (the person,
// 2026-11-26).
export function Palette({ open }: { open: boolean }) {
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  useStore((s) => s.addonVersion);
  // Mounted all the time (Dialogs.tsx): only follow sessions / layout while open
  const sessions = useStoreWhile(open, (s) => s.sessions);
  const layout = useStoreWhile(open, (s) => s.layout);
  const cmds = open ? allCommands() : [];
  const panelKey = useWorkProject();
  // Every panel of the project on screen gives its rows (useSearchItems), wherever ⌘K is pressed: the shown panel's
  // first, the others after the conversations, under "<panel> · <heading>". ⌘K in Code found the Superagent's
  // conversations but not its tasks, while ⌘K over it found Code's (the person, 2026-11-26). Another project's
  // panels stay out, like its conversations
  const space = currentSpace(layout);
  const panelEntries = usePanelSearches(open).filter(([key]) => spaceOfKey(key) === space);
  // Closed conversations are in the session picker (prefix+g). Here only offer ones open in this project's panes.
  const conversations = open
    ? Object.values(sessions)
        .filter((s) => {
          const at = locateSession(layout, s.id);
          return !!at && spaceOf(at.ws) === space;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
    : [];
  // "/" first: commands only, the rest of the query searches them (the person, 2026-12-18: "输入 / 就表示搜索的是命令，就不要出现对话")
  const commandMode = query.startsWith("/");
  const { panels: groups, panes: conversationHits } = searchWorkspace(commandMode ? "" : query, panelEntries, conversations, (s) => ({
    sessionId: s.id,
    text: `${s.title ?? ""} ${s.cwd} ${s.id}`,
  }));
  const commandHits = rankSearch(cmds, commandMode ? query.slice(1).trim() : query, (c) => `${c.title} ${c.id}`);
  const here = commandMode ? undefined : groups.find(([k]) => k === panelKey);
  const others = commandMode ? [] : groups.filter((g) => g !== here);
  // A row of a panel not on screen: show that panel first, then let it open the row as it would its own
  const pick = (key: string, x: SearchItem, shown: boolean) => {
    closeDialog();
    if (!shown) setWorkPanel(spaceOfKey(key), panelOfKey(key));
    setTimeout(() => x.onSelect(), 0);
  };
  const panelGroup = ([key, e]: [string, { heading?: string; items: SearchItem[] }], shown: boolean) => {
    const title = panelTitle(key);
    const heading = shown ? e.heading || title || t("palette.panel") : [title, e.heading].filter(Boolean).join(" · ") || t("palette.panel");
    return (
      <CommandGroup key={key} heading={heading}>
        {e.items.map((x, i) => (
          <CommandItem key={`${x.id ?? x.label}\u0000${i}`} value={`panel:${key}:${x.id ?? x.label}:${i}`} onSelect={() => pick(key, x, shown)}>
            {x.content ?? (
              <>
                {x.icon}
                <span className="min-w-0 truncate">{x.label}</span>
              </>
            )}
            {!x.content && x.detail && (
              <span
                className={cn(
                  "ml-auto shrink-0 text-[11px]",
                  x.pill
                    ? cn("rounded-full px-1.5 font-medium text-background", PILL[x.tone ?? "warn"])
                    : cn("pl-3", x.tone ? TEXT[x.tone] : "text-muted-foreground"),
                )}
              >
                {x.detail}
              </span>
            )}
            {!x.content && !!x.at && <RowTime at={x.at} className={x.detail ? undefined : "ml-auto"} />}
          </CommandItem>
        ))}
      </CommandGroup>
    );
  };
  return (
    <CommandDialog
      open={open}
      shouldFilter={false}
      onOpenChange={(o) => !o && closeDialog()}
      title={t("palette.title")}
      description={t("palette.description")}
      // Wider and taller than the stock 512 × 300px: a panel's rows are two lines (a board's task with its line under it),
      // and at that size four of them filled the list (the person, 2026-11-26)
      className="sm:max-w-2xl"
    >
      <CommandInput placeholder={t("palette.placeholder")} value={query} onValueChange={setQuery} />
      <CommandList className="max-h-[min(65vh,600px)]">
        <CommandEmpty>{t("palette.empty")}</CommandEmpty>
        {here && panelGroup(here, true)}
        {!commandMode && conversationHits.length > 0 && (
          <CommandGroup heading={t("palette.sessions")}>
            {conversationHits.map((s) => (
              <CommandItem
                key={s.id}
                value={`session:${s.id}`}
                onSelect={() => {
                  closeDialog();
                  focusSession(s.id);
                }}
              >
                <AgentIcon agent={s.agent} className="size-4" />
                <span className="truncate">{s.title || basename(s.cwd)}</span>
                <span className="truncate font-mono text-[11px] text-muted-foreground">{basename(s.cwd)}</span>
                <StatusDot status={dotStatus(s)} />
                <RowTime at={s.updatedAt} className="ml-auto" />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {others.map((x) => panelGroup(x, false))}
        {commandHits.length > 0 && (
          <CommandGroup heading={t("palette.commands")}>
            {commandHits.map((c) => (
              <CommandItem
                key={c.id}
                value={`command:${c.id}`}
                onSelect={() => {
                  closeDialog();
                  setTimeout(() => runCommand(c.id), 0);
                }}
              >
                {c.title}
                {c.source !== "builtin" && <span className="text-[11px] text-muted-foreground">· {c.source}</span>}
                {c.keys[0] && <CommandShortcut>{formatCombo(c.keys[0])}</CommandShortcut>}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}
