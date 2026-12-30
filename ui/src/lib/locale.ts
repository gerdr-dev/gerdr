import type { Locale } from "@gerdr/chat";

// Which language this device is in (lib/i18n.ts has the why). Apart from i18n.ts because lib/edition.ts needs it for the
// product's name, and i18n.ts puts that name into every text.

/** What the user picked: a language, or "system" (this device's system language; zh for any Chinese, else en). */
export type LanguagePref = "system" | Locale;

export const LANGUAGE_KEY = "gerdr.language";

export function languagePref(): LanguagePref {
  try {
    const v = localStorage.getItem(LANGUAGE_KEY);
    return v === "zh" || v === "en" ? v : "system";
  } catch {
    return "system";
  }
}

export function systemLocale(): Locale {
  const langs = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return (langs[0] ?? "").toLowerCase().startsWith("zh") ? "zh" : "en";
}

export const resolveLocale = (p: LanguagePref): Locale => (p === "system" ? systemLocale() : p);
