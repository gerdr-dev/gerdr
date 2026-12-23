import { useEffect, useMemo, useRef, useState } from "react";
import type { ConfigOption, ConfigSelectOption, SessionMode } from "@gerdr/chat/types";
import { useLLMProviders } from "./llmProviders";
import { api } from "./api";
import type { SessionSummary } from "./types";

// A session's mode / option dropdowns come as a key plus the current values, not inline (hub optSets: the same lists
// in every summary were most of /api/hello and of every summary pushed while an agent streams). The lists are fetched
// here once per key, when a session is on screen, and put back into the shape the chat package draws.

type OptionSet = { modes?: SessionMode[]; config?: ConfigOption[] };

const cache = new Map<string, OptionSet>();
const inflight = new Map<string, Promise<OptionSet>>();

function load(key: string) {
  let p = inflight.get(key);
  if (!p) {
    p = api
      .optionSet(key)
      .then((o) => (cache.set(key, o), o))
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

function useOptionSet(key: string | undefined): OptionSet | undefined {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!key || cache.has(key)) return;
    let live = true;
    load(key).then(
      () => live && bump((n) => n + 1),
      () => {}, // a key the server dropped: the next summary brings a fresh one
    );
    return () => {
      live = false;
    };
  }, [key]);
  return key ? cache.get(key) : undefined;
}

const automaticNames = new Map<string, Promise<Map<string, string>>>();

function loadAutomaticNames(key: string) {
  let names = automaticNames.get(key);
  if (!names) {
    names = api
      .llmNames(JSON.parse(key))
      .then((result) => new Map(Object.entries(result)))
      .catch((error) => {
        automaticNames.delete(key);
        throw error;
      });
    automaticNames.set(key, names);
  }
  return names;
}

function useNativeModelNames(localNative: boolean) {
  const all = useLLMProviders();
  const providers = localNative ? all : undefined;
  const models = useMemo(() => providers?.flatMap((p) => (p.models ?? []).map(({ id, name }) => ({ id, name, key: `${p.id}/${id}` }))) ?? [], [providers]);
  // Fetch the automatic names once per set of IDs, so clearing a label can show the fallback immediately.
  const key = useMemo(() => (models.length ? JSON.stringify([...new Set(models.map((m) => m.id))].sort()) : ""), [models]);
  const [automatic, setAutomatic] = useState<Map<string, string>>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    loadAutomaticNames(key).then(
      (names) => live && setAutomatic(names),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [key]);
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const model of models) {
      const name = model.name || automatic?.get(model.id);
      if (name) names.set(model.key, name);
    }
    return names;
  }, [models, automatic]);
}

function liveModelNames(config: ConfigOption[] | undefined, names: Map<string, string>) {
  if (!names.size) return config;
  return config?.map((option) => {
    if (option.id !== "model" || !option.options.every((item): item is ConfigSelectOption => "value" in item)) return option;
    return {
      ...option,
      options: option.options.map((item) => {
        const name = names.get(item.value);
        return name && name !== item.name ? { ...item, name } : item;
      }),
    };
  });
}

/**
 * The session's modes / configOptions as the chat package wants them: from its optsKey and current values, or as
 * they came inline (a host on an older Gerdr, a conversation only being started). Undefined fields until the lists are
 * in, but not once there were some: while a new key's are on their way the buttons would go and come back.
 */
export function useSessionOptions(s: SessionSummary): Pick<SessionSummary, "modes" | "configOptions"> {
  const set = useOptionSet(s.optsKey);
  // Native sessions hold the option list last sent by the agent. Read display names from live settings so renaming
  // or clearing a name also reaches open sessions, including while a turn is running.
  const names = useNativeModelNames(!s.host && (s.base ?? s.agent) === "native");
  // Every pushed summary is a new object: rebuild only when a value really changed, so the composer isn't redrawn
  // on every streamed chunk
  const values = JSON.stringify(s.optValues ?? {});
  const options = useMemo(() => {
    if (!s.optsKey || !set) return { modes: s.modes, configOptions: liveModelNames(s.configOptions, names) };
    const v: Record<string, string | boolean> = JSON.parse(values);
    return {
      modes: set.modes?.length ? { availableModes: set.modes, currentModeId: s.modeId ?? "" } : undefined,
      configOptions: liveModelNames(
        set.config?.map((o) => ({ ...o, currentValue: String(v[o.id] ?? o.currentValue ?? "") })),
        names,
      ),
    };
  }, [set, s.optsKey, s.modeId, values, s.modes, s.configOptions, names]);
  const last = useRef(options);
  if (options.modes || options.configOptions) last.current = options;
  return last.current;
}
