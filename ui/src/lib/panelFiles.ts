/**
 * Files that are pages of a panel (ui.json "files"): a pattern under the panel's folder → the page it is, `*` standing
 * for one name in both: `{ "user/notes/*.md": "/n/*" }`. A path to such a file, clicked anywhere in Gerdr, opens the
 * page instead of the file viewer (actions/files.ts openPath). Declared by the panel, so Gerdr knows no panel's files.
 */
export type FilePages = { file: string; page: string }[];

export function parseFilePages(v: unknown): FilePages | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out = Object.entries(v).flatMap(([file, page]) => (file && typeof page === "string" && page.startsWith("/") ? [{ file, page }] : []));
  return out.length ? out : undefined;
}

const slashes = (p: string) => p.replace(/\\/g, "/");

/** What the panel at `dir` calls the file `full`: under its folder, or in one of its folders kept elsewhere (`links`). */
function panelPath(full: string, dir: string, links?: Record<string, string>): string | undefined {
  for (const [name, at] of [["", dir], ...Object.entries(links ?? {})]) {
    const head = slashes(at).replace(/\/+$/, "") + "/";
    if (full.startsWith(head)) return (name && name + "/") + full.slice(head.length);
  }
  return undefined;
}

/** The page file `path` (absolute) is, of the first of `panels` that says so. */
export function pageOfFile(
  path: string,
  panels: { key: string; dir?: string; links?: Record<string, string>; files?: FilePages }[],
): { key: string; path: string } | undefined {
  const full = slashes(path);
  for (const p of panels) {
    if (!p.dir || !p.files) continue;
    const rel = panelPath(full, p.dir, p.links);
    if (rel === undefined) continue;
    for (const { file, page } of p.files) {
      // One `*`, never across a folder: user/notes/.images/x.md is not a page
      const [head, tail] = file.split("*", 2);
      if (tail === undefined) {
        if (rel === file) return { key: p.key, path: page };
        continue;
      }
      if (rel.length <= head.length + tail.length || !rel.startsWith(head) || !rel.endsWith(tail)) continue;
      const name = rel.slice(head.length, rel.length - tail.length);
      if (!name.includes("/")) return { key: p.key, path: page.replace("*", () => encodeURIComponent(name)) };
    }
  }
  return undefined;
}
