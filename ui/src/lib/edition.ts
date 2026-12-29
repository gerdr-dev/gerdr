// Imports nothing: the texts and the store's defaults, made first, ask it.

/**
 * The product built on Gerdr this page belongs to (docs/dev/EDITION.md), null for Gerdr itself. It comes with the page
 * (uisite/html.go), so its name is there before the first text is made.
 */
export type Edition = {
  id: string;
  name: string;
  publisher?: string;
  about?: Record<string, string> | null;
  dataDir: string;
  filesDir: string;
  port: number;
  lanPort: number;
  defaultAgent?: string;
  simple?: { rail: string[] | null; settings: string[] | null } | null;
};

const page = typeof window === "undefined" ? undefined : (window as { __GERDR_UI__?: { edition?: Edition | null } }).__GERDR_UI__;

export const edition: Edition | null = page?.edition ?? null;

/** What the app is called, for the few places that name it without a text of its own. */
export const APP_NAME = edition?.name ?? "Gerdr";

/**
 * A text that says Gerdr, with the edition's name and folders in it: the same rule as the backend's edition.Rename.
 * t() does this for every message.
 */
export function rename(s: string): string {
  if (!edition || !/gerdr/i.test(s)) return s;
  const { name, dataDir, filesDir } = edition;
  // Chinese texts have a space between Gerdr and the word after it; a name that ends in Chinese has none
  const own = /\p{Script=Han}$/u.test(name) ? s.replace(/\bGerdr (?=\p{Script=Han})/gu, name) : s;
  return own
    .replace(/~\/(\.gerdr|Gerdr)\b/g, (m) => "~/" + (m === "~/.gerdr" ? dataDir : filesDir))
    .replace(/\/Gerdr\b|\bGerdr Connect\b|\w*Gerdr\w*/g, (m) => (m === "Gerdr" ? name : m));
}
