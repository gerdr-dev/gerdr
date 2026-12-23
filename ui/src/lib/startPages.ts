import { useEffect, useState } from "react";
import { api } from "./api";
import { locale, t } from "./i18n";
import { mountInfo } from "./mounts";
import { CODE, get, setConfig, useStore } from "./store";
import { panelOfKey } from "./work";

/**
 * What a panel says on the start page (Settings → Labs, config startPage), where nothing is there yet: its
 * new-conversation page and its assistant's empty chat. Gerdr draws both (components/StartParts.tsx); a panel only gives
 * the words, in its ui/ui.json ("start", internal/work/builtin/base/AGENTS.md), each a string or one per language.
 */
export type StartWords = {
  /** What the person can do here, as one short line over the box. */
  title: string;
  /** What this panel is, in a sentence or two. */
  text?: string;
  placeholder?: string;
  /** The panel's function that says what is worth having set up first (useStartSteps). */
  steps?: string;
};

/**
 * One thing worth having set up first: a message, sent to the AI as it reads, which then does it with the person. Not a
 * way into some settings page for them to work out by themselves (the person, 2026-12-23).
 */
export type StartStep = { id: string; say: string };

const inLanguage = (v: unknown): string | undefined => {
  const by = v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  const s = by ? (by[locale()] ?? by.en ?? by.zh) : v;
  return typeof s === "string" && s ? s : undefined;
};

/** The words of the panel with key `key`, Code's too; undefined for a panel that gives none. */
export function startWordsOf(key: string): StartWords | undefined {
  if (panelOfKey(key) === CODE) return { title: t("newSession.startTitle"), text: t("newSession.startText"), placeholder: t("newSession.startPlaceholder") };
  const start = mountInfo(key)?.config?.start as Record<string, unknown> | undefined;
  const title = inLanguage(start?.title);
  if (!start || !title) return undefined;
  return { title, text: inLanguage(start.text), placeholder: inLanguage(start.placeholder), steps: typeof start.steps === "string" ? start.steps : undefined };
}

/** What each panel's function answered last, so a page opened again has its steps at once, not a moment later. */
const known = new Map<string, StartStep[]>();

/**
 * The steps still worth offering on panel `key`'s page: what its function `fn` says isn't set up yet, less what was sent
 * or skipped. Asked on every page until it answers that nothing is left.
 */
export function useStartSteps(key: string, fn?: string): StartStep[] {
  const over = useStore((s) => s.config.startOver?.[key]);
  const [steps, setSteps] = useState(() => known.get(key) ?? []);
  useEffect(() => {
    if (!fn || known.get(key)?.length === 0) return;
    let live = true;
    api.workRun<StartStep[]>(fn, undefined, key).then(
      (r) => {
        const left = Array.isArray(r) ? r.filter((x) => typeof x?.id === "string" && typeof x.say === "string") : [];
        known.set(key, left);
        if (live) setSteps(left);
      },
      (e) => console.warn(`[gerdr] ${key}: ${fn} failed`, e), // the page is whole without them
    );
    return () => void (live = false);
  }, [key, fn]);
  return fn ? steps.filter((x) => !over?.includes(x.id)) : [];
}

/** The steps `ids` were sent or skipped: they don't come back, on any device. */
export function stepOver(key: string, ...ids: string[]) {
  const over = get().config.startOver;
  setConfig({ startOver: { ...over, [key]: [...(over?.[key] ?? []), ...ids] } });
}
