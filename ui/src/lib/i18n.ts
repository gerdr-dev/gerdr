import type { Locale } from "@gerdr/chat";
import { en, zh, type MessageKey } from "./messages";
import { rename } from "./edition";
import type { AddonSetting, AddonText } from "./types";

// The interface's language. Each device keeps its own choice (localStorage, like the font size): a phone set to English
// and a computer in Chinese are both right, and "follow the system" can only mean this device's system anyway.
//
// The language is fixed for the life of the page: t() is a plain function (toasts, the command palette and the store
// build text outside React), so a change reloads the page rather than chasing every place that cached a string.
// Changing it is rare; a reload is the one way nothing stays in the old language.

export type { Locale };
/** What the user picked: a language, or "system" (this device's system language; zh for any Chinese, else en). */
export type LanguagePref = "system" | Locale;

const KEY = "gerdr.language";

export function languagePref(): LanguagePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "zh" || v === "en" ? v : "system";
  } catch {
    return "system";
  }
}

export function systemLocale(): Locale {
  const langs = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return (langs[0] ?? "").toLowerCase().startsWith("zh") ? "zh" : "en";
}

const resolve = (p: LanguagePref): Locale => (p === "system" ? systemLocale() : p);

let current: Locale = resolve(languagePref());
if (typeof document !== "undefined") {
  document.documentElement.lang = current === "zh" ? "zh-CN" : "en";
  // Panels' functions a page calls answer in this device's language (server workapi.go → ctx.locale)
  document.cookie = `gerdr-lang=${current}; path=/; max-age=31536000; SameSite=Lax`;
}

/** The language the interface is in. */
export const locale = (): Locale => current;

// The computer's own App (Electron's bridge; not a phone, not a browser) also hands its pick to the backend
// (server PUT /api/language → internal/i18n SetPicked): what the backend writes (schedules, triggers, notices, the CLI)
// is shared by every device, so it follows the person at this computer. Plain fetch: api.ts imports this file.
const isApp = () => typeof window !== "undefined" && !!(window as any).gerdrNative;
function tellBackend(p: LanguagePref): Promise<unknown> {
  if (!isApp()) return Promise.resolve();
  return fetch("/api/language", {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Gerdr": "1" },
    body: JSON.stringify({ language: p }),
  }).catch(() => {});
}
// Once per load too: a pick made before the backend learned of it (or by an older backend) catches up
if (isApp()) void tellBackend(languagePref());

/** Pick a language: reloads the page when that changes what's shown. */
export function setLanguage(p: LanguagePref) {
  try {
    if (p === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch {}
  void tellBackend(p).then(() => {
    if (resolve(p) !== current) location.reload();
  });
}

// "Follow the system" follows it while open too (the system language changed under the page)
if (typeof window !== "undefined")
  window.addEventListener("languagechange", () => {
    if (languagePref() === "system" && systemLocale() !== current) location.reload();
  });

/** The message for key in the interface's language, {name} placeholders filled from vars. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let s = rename((current === "en" ? en : zh)[key] ?? zh[key] ?? key);
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

type Localizable = {
  name: string;
  description?: string;
  settings?: AddonSetting[];
  readme?: string;
  i18n?: Record<string, AddonText>;
  readmes?: Record<string, string>;
};

/**
 * An add-on (installed or in a store) with addon.json's i18n entry for the interface's language laid over its base
 * texts, and README.<locale>.md in place of README.md. Missing pieces keep the base text, so a half-translated add-on
 * still shows everything.
 */
/** A store.json category's name in the interface's language. */
export function localizeCategory<T extends { name: string; i18n?: Record<string, { name?: string }> }>(c: T): T {
  const n = c.i18n?.[current]?.name;
  return n ? { ...c, name: n } : c;
}

export function localizeAddon<T extends Localizable>(a: T): T {
  const tx = a.i18n?.[current];
  const readme = a.readmes?.[current];
  if (!tx && !readme) return a;
  return {
    ...a,
    name: tx?.name || a.name,
    description: tx?.description || a.description,
    readme: readme ?? a.readme,
    settings: a.settings?.map((s) => {
      const st = tx?.settings?.[s.key];
      if (!st) return s;
      return {
        ...s,
        title: st.title || s.title,
        description: st.description || s.description,
        unit: st.unit || s.unit,
        label: st.label || s.label,
        options: s.options?.map((o) => ({ ...o, label: st.options?.[String(o.value)] ?? o.label })),
      };
    }),
  };
}
