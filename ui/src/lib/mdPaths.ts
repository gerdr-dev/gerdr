// Paths written in a .md file (links, images, videos) as the files they mean: the file viewer and the Markdown editor.

/** A media src the page loads as it is: a web address, data, the backend's own addresses. */
export const EXTERNAL_OR_API = /^(?:https?:|data:|blob:|\/\/|\/api\/|\/h\/)/i;

/** Resolve a Markdown link or image/media src relative to the viewed .md file's directory into a local path for fileRawURL. */
export function resolveLocalPath(baseDir: string, raw: string): string {
  let s = raw.trim();
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\//i, "");
    if (/^\/[a-zA-Z]:/.test(s)) s = s.slice(1);
  }
  try {
    s = decodeURIComponent(s); // not decodeURI: it leaves %23 and %3F, which a file named `a#1.png` is written with
  } catch {
    // keep raw if malformed percent-encoding
  }
  s = s.replace(/\\/g, "/");
  if (s.startsWith("/") || s.startsWith("~/") || /^[a-zA-Z]:\//.test(s)) return s;
  const parts = (baseDir ? `${baseDir}/${s}` : s).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
    } else {
      out.push(part);
    }
  }
  const leading = baseDir.startsWith("/") ? "/" : "";
  return leading + out.join("/");
}

// A link that isn't a file: a web address or any other scheme (not file:, not a Windows drive), an anchor in this
// file, the backend's own addresses
export const NOT_FILE_LINK = /^(?:#|\/\/|\/api\/|\/h\/|(?!file:|[a-z]:(?:[\\/]|%5c))[a-z][a-z0-9+.-]*:)/i;

/** The file a link means, or null when it isn't a link to a file. */
export function linkedFile(dir: string, href: string): string | null {
  const s = href.trim();
  if (!s || NOT_FILE_LINK.test(s)) return null;
  // The viewer can't jump to a heading, and `a.md#part` is no file; a "#" followed by an extension is in the name
  return resolveLocalPath(dir, s.replace(/#[^/.]*$/, ""));
}
