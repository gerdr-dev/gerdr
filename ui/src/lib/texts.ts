import { locale } from "./i18n";
import type { HubEvent } from "./types";

/**
 * Panels' and add-ons' dictionaries (GET /api/i18n: each panel's i18n/<locale>.json, each add-on's addon.json
 * i18n.<locale>.texts), for text they store as a key and variables instead of a sentence: a fold line in a
 * conversation, an inbox item. Stored text is shared by every device and the backend has one language, so the
 * sentence is made here, in this device's (2026-12-10: wait lines a schedule wrote came in the system's Chinese to an
 * App set to English). Kept in localStorage so the first paint already has them; fetched again at start and when
 * panels change.
 */
export type KeyText = { key: string; vars?: Record<string, unknown> };

const KEY = `gerdr.texts.${locale()}`;
let dict: Record<string, string> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
})();

export function loadTexts() {
  return fetch(`/api/i18n?locale=${locale()}`, { credentials: "same-origin", headers: { "X-Gerdr": "1" } })
    .then((r) => (r.ok ? r.json() : null))
    .then((m) => {
      if (!m || typeof m !== "object") return;
      dict = m;
      try {
        localStorage.setItem(KEY, JSON.stringify(m));
      } catch {}
    })
    .catch(() => {});
}
if (typeof window !== "undefined") {
  void loadTexts();
  window.addEventListener("gerdr:panels", () => void loadTexts());
}

const isKeyText = (v: unknown): v is KeyText => !!v && typeof v === "object" && typeof (v as KeyText).key === "string";

/** text as a sentence in this device's language: a plain string as it is, a { key, vars } through the dictionaries
 * (vars may be key texts too); a key no dictionary has gives fallback, else the key itself. */
export function sayText(text: unknown, fallback?: string): string {
  if (typeof text === "string") return text;
  if (!isKeyText(text)) return fallback ?? "";
  const tpl = dict[text.key];
  if (tpl === undefined) return fallback ?? text.key;
  return tpl.replace(/\{(\w+)\}/g, (m, k) => {
    const v = text.vars?.[k];
    return v === undefined ? m : isKeyText(v) ? sayText(v) : String(v);
  });
}

/** A user message folded to a key text (chatlog.Event.FoldText): its fold line in this device's language. */
export function localFold<E extends HubEvent>(e: E): E {
  const ft = (e as { foldText?: unknown }).foldText;
  return ft ? { ...e, fold: sayText(ft, e.fold) } : e;
}
