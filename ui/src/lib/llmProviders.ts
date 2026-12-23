import { useMemo } from "react";
import { get, useStore, type LLMProvider } from "./store";

// Gerdr Agent's model providers: the person's own (config.json llm.providers) and after them the ones add-ons bring
// (internal/addons/models.go), which are in no config: they come and go with the add-on and its sign-in. Whatever only
// reads providers takes them from here; Settings writes the person's own back, never these.

/** One an add-on brought: no key in it, not to be edited. */
export type BroughtProvider = LLMProvider & { addon: string };

const NONE: LLMProvider[] = [];

const merge = (own: LLMProvider[] | undefined, brought: BroughtProvider[]) => {
  const mine = own ?? NONE;
  const more = brought.filter((b) => !mine.some((p) => p.id === b.id));
  return more.length ? [...mine, ...more] : mine;
};

export const llmProviders = () => merge(get().config.llm?.providers, get().addonModels);

export function useLLMProviders() {
  const own = useStore((s) => s.config.llm?.providers);
  const brought = useStore((s) => s.addonModels);
  return useMemo(() => merge(own, brought), [own, brought]);
}
