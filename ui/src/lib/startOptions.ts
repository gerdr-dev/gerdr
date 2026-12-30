import type { OptGroup } from "@gerdr/chat/components/OptionMenu";
import { api } from "./api";
import { baseOf, defaultsOf, flatOptions, MODE, optionsOf } from "./defaults";
import { t } from "./i18n";
import { get, useStore } from "./store";
import type { SessionSummary } from "./types";

// What a conversation started from the new-conversation page will run on. Its first message goes out as it starts, so
// the model, its effort and the permission mode are picked before there is a conversation to pick them in.

export type StartOption = OptGroup & {
  /** What a conversation starts in when this isn't said: the person's default, else the agent's own; "" = not known. */
  unsaid: string;
  /** That is certain, not only what the agent was last seen to start in. */
  sure: boolean;
};

// The mode an engine starts in when none is asked of it (codex.SessionModes): what the hub has cached may be from before
// it kept that apart (keepOwn), full access given to one conversation. Not one of defaults.ts's: those are said to a
// panel that starts the conversation, and win over the mode it has for its own.
const OWN_MODE: Record<string, string> = { codex: "auto" };

/**
 * The agent's options as the chat's menus want them, the mode first. Each shows what was picked here, else what the
 * conversation would start in anyway: never what the last one ran on, or full access given to one task would be the
 * next one's too (the menu's "make it the default" is how a pick is kept). Empty for an agent nothing has run on yet:
 * only the agent knows its models, and tells them once it has been started.
 */
export function useStartOptions(agent: string, picks: Record<string, string>, onPick: (id: string, value: string) => void): StartOption[] {
  useStore((s) => s.agents); // these two are read by startOptions
  useStore((s) => s.config);
  return startOptions(agent, picks, onPick);
}

/** useStartOptions as they are at this moment, outside a component. */
export function startOptions(agent: string, picks: Record<string, string>, onPick: (id: string, value: string) => void = () => {}): StartOption[] {
  const { agents } = get();
  const base = baseOf(agent);
  const o = optionsOf(agents, agent, base);
  const defs = defaultsOf(agent);
  // own: what the agent starts in by itself (hub keepOwn)
  const group = (id: string, label: string, options: OptGroup["options"], own = "", fixed = false): StartOption => {
    const has = (v?: string) => options.some((x) => x.value === v);
    const def = has(defs[id]) ? defs[id] : undefined; // one the agent no longer has isn't applied (hub.Create)
    const unsaid = def ?? (has(own) ? own : "");
    const sure = def !== undefined || (fixed && has(own));
    return { id, label, options, defaultValue: def, unsaid, sure, value: picks[id] ?? unsaid, onChange: (v) => onPick(id, v) };
  };
  const label: Record<string, string> = { model: t("agentSettings.model"), effort: t("agentSettings.effort") };
  const modes = o?.modes?.availableModes ?? [];
  return [
    ...(modes.length
      ? [
          group(
            MODE,
            t("agentSettings.mode"),
            modes.map((m) => ({ value: m.id, name: m.name, description: m.description })),
            OWN_MODE[base] ?? o?.modes?.currentModeId,
            !!OWN_MODE[base],
          ),
        ]
      : []),
    ...(o?.config ?? []).map((c) => group(c.id, label[c.id] ?? c.name, flatOptions(c), String(c.currentValue ?? ""))),
  ];
}

/** The same as a conversation has them, for one drawn before it is there (store/begun.ts): its buttons won't change. */
export function optionsShown(agent: string, options: StartOption[]): Pick<SessionSummary, "modes" | "configOptions"> {
  const o = options.length ? optionsOf(get().agents, agent, baseOf(agent)) : undefined;
  const value = (id: string) => options.find((g) => g.id === id)?.value ?? "";
  return {
    modes: o?.modes && { ...o.modes, currentModeId: value(MODE) },
    configOptions: o?.config?.map((c) => ({ ...c, currentValue: value(c.id) })),
  };
}

/**
 * What a start has to be told: only what it wouldn't start in anyway. With nothing to tell, the conversation is there at
 * once and its agent comes up behind it (hub.Create, PrepareInBackground). `byPanel`: a hosting panel starts it, and may
 * have a mode of its own for that: it is told the one the page shows.
 */
export function chosenOptions(options: StartOption[], byPanel = false): { mode?: string; config?: Record<string, string> } {
  const said = options.filter((g) => g.value !== g.unsaid || (byPanel && g.id === MODE && g.sure));
  const { [MODE]: mode, ...config } = Object.fromEntries(said.map((g) => [g.id, g.value]));
  return { mode, config: Object.keys(config).length ? config : undefined };
}

/**
 * Bring a new conversation to what the page showed when the words were sent. One a hosting panel started may be on
 * something else: the panel has a default model of its own, or its start function knows nothing of the pick. Nothing
 * is left to do for one Gerdr started itself.
 */
export async function applyOptions(id: string, options: StartOption[]) {
  await sessionHere(id);
  let remodelled = false;
  for (const g of options) {
    // Nothing to bring it to; and a mode nobody picked is left as it came where the page only takes it for the agent's
    // own: permissions aren't changed on that
    if (!g.value || (g.id === MODE && g.value === g.unsaid && !g.sure)) continue;
    const s = get().sessions[id];
    const now = g.id === MODE ? s?.modeId : s?.optValues?.[g.id];
    if (!remodelled && (now === g.value || (now === undefined && g.value === g.unsaid))) continue;
    await (g.id === MODE ? api.setMode(id, g.value) : api.setConfig(id, g.id, g.value)).catch((e) => {
      if (!remodelled) throw e; // else: something the new model doesn't have, such as an effort level
    });
    // Codex puts the effort back to the new model's own: what follows is set again
    if (g.id === "model") remodelled = true;
  }
}

/** Waits for a conversation's summary: it comes over the push connection, later than the id a panel answers with. */
function sessionHere(id: string) {
  return new Promise<void>((done) => {
    if (get().sessions[id]) return done();
    const end = () => (clearTimeout(timer), off(), done());
    const timer = setTimeout(end, 5000); // the connection is down: the words go out all the same
    const off = useStore.subscribe((s) => s.sessions[id] && end());
  });
}
