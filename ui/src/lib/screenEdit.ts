import type { Gesture, Piece, Target } from "./layoutEdit";

/**
 * ⌥ steps (lib/layoutEdit.ts) applied by Gerdr itself to a panel's ui/src/screen.tsx: a piece taken out or moved, one
 * added from the tray, a block turned into an entry and back. Each is a few lines of JSX moved about, so it needs no
 * agent: the person, 2026-12-11, "互相转换是不是用不着 ai 能力，我们可以直接改代码完成？", and picked having every plain
 * step written at once when ⌥ is let go, undoable, with only the steps that can't be placed in the code going to the
 * panel's AI. An agent turn per drag was seconds of waiting, and a step it misread, for a line moved.
 *
 * So this finds the pieces in the file's text by what names them on screen (a Section / Assistant / Browser by its id,
 * a Tile by its id or panel + path, a row of tiles by its tiles) and splices lines: the rest of the file, the person's
 * comments and whatever else their code does, stays as it was. A piece it can't find exactly once, in plain JSX (not
 * inside a {condition} or a .map), is left for the agent: guessing would write the wrong line.
 *
 * Pure functions on strings, no React: the flow around them (read, write over what was read, undo) is in
 * components/LayoutEdit.tsx.
 */

/** An attribute's value: a string literal, true for a bare one (`follow`), null for an expression (`{x}`). */
type Value = string | true | null;

/** A JSX element in the file. name "" is a fragment. Offsets into the text. */
export type El = {
  name: string;
  start: number;
  /** past its last ">" */
  end: number;
  /** past its opening tag's ">" (end, self-closing) */
  openEnd: number;
  /** its closing tag's "<" (end, self-closing) */
  closeStart: number;
  self: boolean;
  attrs: Record<string, Value>;
  /** the elements directly in it, in order (not those inside a {…} in it) */
  kids: El[];
  parent: El | null;
  /** inside a {…}, its own or an ancestor's: a condition, a map, an attribute; not a place to edit */
  expr: boolean;
};

const WORD = /[\p{L}\p{N}_$]/u;
const SPACE = /\s/;
/** After one of these (or one of the words), a "<" starts JSX and a "/" a regular expression; else it is an operator. */
const OPENS = new Set([
  "",
  "(",
  ",",
  "=",
  ":",
  "?",
  "&",
  "|",
  "!",
  "{",
  "[",
  ";",
  ">",
  "+",
  "-",
  "*",
  "%",
  "~",
  "^",
  "return",
  "yield",
  "default",
  "await",
  "case",
  "else",
]);

/** Every element in the file, in order, or null when the file isn't something this can read (it is then the agent's). */
export function parse(s: string): El[] | null {
  const all: El[] = [];
  const n = s.length;
  class Bad extends Error {}
  const fail = (): never => {
    throw new Bad();
  };

  // JavaScript from i until `close` (its index), JSX found in it collected (under parent; expr: inside a {…})
  function js(i: number, close: string, parent: El | null, expr: boolean): number {
    let prev = "";
    while (i < n) {
      const c = s[i];
      if (c === close) return i;
      if (SPACE.test(c)) i++;
      else if (c === "/" && s[i + 1] === "/") i = s.indexOf("\n", i) < 0 ? n : s.indexOf("\n", i);
      else if (c === "/" && s[i + 1] === "*") i = s.indexOf("*/", i + 2) < 0 ? fail() : s.indexOf("*/", i + 2) + 2;
      else if (c === "/" && OPENS.has(prev)) {
        // A regular expression: to its closing "/", past escapes and classes
        let cls = false;
        for (i++; ; i++) {
          if (i >= n || s[i] === "\n") fail();
          if (s[i] === "\\") i++;
          else if (s[i] === "[") cls = true;
          else if (s[i] === "]") cls = false;
          else if (s[i] === "/" && !cls) break;
        }
        i++;
        prev = "x";
      } else if (c === '"' || c === "'") {
        for (i++; s[i] !== c; i++) {
          if (i >= n || s[i] === "\n") fail();
          if (s[i] === "\\") i++;
        }
        i++;
        prev = "x";
      } else if (c === "`") {
        for (i++; s[i] !== "`"; i++) {
          if (i >= n) fail();
          if (s[i] === "\\") i++;
          else if (s[i] === "$" && s[i + 1] === "{") i = js(i + 2, "}", parent, expr);
        }
        i++;
        prev = "x";
      } else if (c === "(" || c === "[" || c === "{") {
        i = js(i + 1, c === "(" ? ")" : c === "[" ? "]" : "}", parent, expr) + 1;
        prev = ")";
      } else if (c === ")" || c === "]" || c === "}") fail();
      else if (c === "<" && OPENS.has(prev) && /[A-Za-z>]/.test(s[i + 1] ?? "")) {
        i = element(i, parent, expr);
        prev = ")";
      } else if (WORD.test(c)) {
        const st = i;
        while (i < n && WORD.test(s[i])) i++;
        prev = s.slice(st, i);
        // A word ending a value: "<" after it compares
        if (!OPENS.has(prev)) prev = "x";
      } else {
        prev = c;
        i++;
      }
    }
    return close ? fail() : n;
  }

  // Skip spaces and comments inside a tag
  function gap(i: number) {
    for (;;) {
      while (i < n && SPACE.test(s[i])) i++;
      if (s[i] === "/" && s[i + 1] === "/") i = s.indexOf("\n", i) < 0 ? n : s.indexOf("\n", i);
      else if (s[i] === "/" && s[i + 1] === "*") i = s.indexOf("*/", i + 2) < 0 ? fail() : s.indexOf("*/", i + 2) + 2;
      else return i;
    }
  }

  // The element at s[i] === "<": its end
  function element(i: number, parent: El | null, expr: boolean): number {
    const e: El = { name: "", start: i, end: -1, openEnd: -1, closeStart: -1, self: false, attrs: {}, kids: [], parent, expr: expr || !!parent?.expr };
    all.push(e);
    if (parent && !expr) parent.kids.push(e);
    i++;
    if (s[i] !== ">") {
      const m = /^[A-Za-z_$][\w$.:-]*/.exec(s.slice(i, i + 200));
      if (!m) fail();
      e.name = m![0];
      i += e.name.length;
      for (;;) {
        i = gap(i);
        if (s[i] === "/" && s[i + 1] === ">") {
          e.self = true;
          e.end = e.openEnd = e.closeStart = i + 2;
          return e.end;
        }
        if (s[i] === ">") break;
        if (s[i] === "{") {
          // {...spread}: what it sets isn't known
          i = js(i + 1, "}", e, true) + 1;
          e.attrs["..."] = null;
          continue;
        }
        const a = /^[\w$:.-]+/.exec(s.slice(i, i + 200));
        if (!a) fail();
        const name = a![0];
        i = gap(i + name.length);
        if (s[i] !== "=") {
          e.attrs[name] = true;
          continue;
        }
        i = gap(i + 1);
        if (s[i] === '"' || s[i] === "'") {
          const q = s.indexOf(s[i], i + 1);
          if (q < 0) fail();
          e.attrs[name] = s.slice(i + 1, q);
          i = q + 1;
        } else if (s[i] === "{") {
          const j = js(i + 1, "}", e, true);
          const lit = /^\s*(["'])([^"'\\\n]*)\1\s*$/.exec(s.slice(i + 1, j));
          e.attrs[name] = lit ? lit[2] : null;
          i = j + 1;
        } else if (s[i] === "<") {
          i = element(i, e, true);
          e.attrs[name] = null;
        } else fail();
      }
    }
    e.openEnd = i + 1;
    i++;
    // Its children, to its closing tag
    for (;;) {
      if (i >= n) fail();
      if (s[i] === "{") i = js(i + 1, "}", e, true) + 1;
      else if (s[i] === "<" && s[i + 1] === "/") {
        const gt = s.indexOf(">", i);
        if (gt < 0 || s.slice(i + 2, gt).trim() !== e.name) fail();
        e.closeStart = i;
        e.end = gt + 1;
        return e.end;
      } else if (s[i] === "<") i = element(i, e, false);
      else i++;
    }
  }

  try {
    js(0, "", null, false);
    return all;
  } catch (e) {
    if (e instanceof Bad) return null;
    throw e;
  }
}

const SHELLS: Record<string, string | null> = { Section: null, Assistant: "assistant", Browser: "browser" };
/** The components of @gerdr/core a screen is made of: what the import line is kept in step with. */
const CORE = ["UnderList", "RightColumn", "Stack", "Section", "Tiles", "Tile", "Assistant", "Browser"];

/** The id a Section / Assistant / Browser has on screen (its slot's); undefined: not one; null: not known from the text. */
function shellId(e: El): string | null | undefined {
  if (!(e.name in SHELLS)) return undefined;
  if ("id" in e.attrs) return typeof e.attrs.id === "string" ? e.attrs.id : null;
  return SHELLS[e.name];
}

/** An element's id as core Tile works it out: its id, else its panel and path. */
function pageId(e: El): string | null {
  if ("id" in e.attrs) return typeof e.attrs.id === "string" ? e.attrs.id : null;
  const { panel, path } = e.attrs;
  if (typeof panel !== "string" || (path !== undefined && typeof path !== "string")) return null;
  return `${panel}${path && path !== "/" ? path : ""}`;
}

/** A Tile's id. */
const tileId = (e: El) => (e.name === "Tile" ? pageId(e) : undefined);

/** A row of tiles' id, as core Tiles names it: by what in it has a panel. */
function dockId(e: El): string | null | undefined {
  if (e.name !== "Tiles") return undefined;
  const ids = e.kids.filter((k) => "panel" in k.attrs).map(pageId);
  if (!ids.length || ids.some((x) => x === null)) return null;
  return `tiles:${ids.join(",")}`;
}

/** The region a Target names (UnderList, RightColumn, Stack id="x"). */
function regionMatches(e: El, region: string) {
  const m = /^Stack(?: id="(.*)")?$/.exec(region);
  if (m) return e.name === "Stack" && (m[1] === undefined ? !("id" in e.attrs) : e.attrs.id === m[1]);
  return e.name === region;
}

/** The one plain element matching; null when there is none, or more than one (which, isn't known). */
function only(all: El[], f: (e: El) => boolean): El | null {
  const found = all.filter(f);
  return found.length === 1 && !found[0].expr ? found[0] : null;
}

const findPiece = (all: El[], p: Piece) => only(all, (e) => (p.kind === "tile" ? tileId(e) : shellId(e)) === p.id);
const findDock = (all: El[], id: string) => only(all, (e) => dockId(e) === id);
/**
 * What a Target's `before` names among a region's pieces (a section, a row of tiles) or a row's tiles. Looked for
 * there only: a Section and a Tile of one page can have one id (Section id="content", Tile panel="content").
 */
const idIn = (e: El, tile: boolean) => (tile ? tileId(e) : (dockId(e) ?? shellId(e)));
const findIn = (kids: El[], id: string, tile: boolean) => only(kids, (k) => idIn(k, tile) === id);

// Text helpers -------------------------------------------------------------------------------------------------------

const lineStart = (s: string, i: number) => s.lastIndexOf("\n", i - 1) + 1;
const lineEnd = (s: string, i: number) => (s.indexOf("\n", i) < 0 ? s.length : s.indexOf("\n", i));
/** The indentation of the line i is on */
const indentAt = (s: string, i: number) => /^[ \t]*/.exec(s.slice(lineStart(s, i)))![0];
/** Whether e has its lines to itself (only spaces before it on its first line and after it on its last) */
const ownLines = (s: string, e: El) => !s.slice(lineStart(s, e.start), e.start).trim() && !s.slice(e.end, lineEnd(s, e.end)).trim();
/** One indentation step, as the file writes them */
const unitOf = (s: string) => (/\n\t+</.test(s) ? "\t" : "  ");
/** Code's lines after the first, indented by ind */
const indentRest = (code: string, ind: string) => code.replace(/\n/g, "\n" + ind);

type Splice = { from: number; to: number; text: string };

/** The text with the splices made (none of them overlapping; an insertion where a cut starts goes in its place). */
function splice(s: string, list: Splice[]) {
  const sorted = [...list].sort((a, b) => b.from - a.from || b.to - b.from - (a.to - a.from));
  for (let i = 1; i < sorted.length; i++) if (sorted[i].to > sorted[i - 1].from) return null;
  return sorted.reduce((t, x) => t.slice(0, x.from) + x.text + t.slice(x.to), s);
}

/** Taking e out: its lines when it has them to itself, else just it. */
function cut(s: string, e: El): Splice {
  if (ownLines(s, e)) return { from: lineStart(s, e.start), to: Math.min(lineEnd(s, e.end) + 1, s.length), text: "" };
  return { from: e.start, to: e.end, text: "" };
}

/** Code put in front of e, a sibling. */
function before(s: string, e: El, code: string): Splice {
  if (!s.slice(lineStart(s, e.start), e.start).trim()) {
    const ind = indentAt(s, e.start);
    return { from: lineStart(s, e.start), to: lineStart(s, e.start), text: ind + indentRest(code, ind) + "\n" };
  }
  return { from: e.start, to: e.start, text: code };
}

/** Code put right after e, a sibling. */
function after(s: string, e: El, code: string): Splice {
  if (ownLines(s, e)) {
    const at = Math.min(lineEnd(s, e.end) + 1, s.length);
    const ind = indentAt(s, e.start);
    return { from: at, to: at, text: (at === s.length && !s.endsWith("\n") ? "\n" : "") + ind + indentRest(code, ind) + "\n" };
  }
  return { from: e.end, to: e.end, text: code };
}

/** Code put last in container c. */
function atEnd(s: string, c: El, code: string): Splice {
  const ind = indentAt(s, c.start);
  const inner = ind + unitOf(s);
  if (c.self) {
    // <UnderList /> → <UnderList>…</UnderList>
    let from = c.end - 2;
    while (SPACE.test(s[from - 1])) from--;
    return { from, to: c.end, text: `>\n${inner}${indentRest(code, inner)}\n${ind}</${c.name}>` };
  }
  const body = s.slice(c.openEnd, c.closeStart).trim();
  if (!c.kids.length && (!body || body === "{null}")) return { from: c.openEnd, to: c.closeStart, text: `\n${inner}${indentRest(code, inner)}\n${ind}` };
  if (!s.slice(lineStart(s, c.closeStart), c.closeStart).trim()) {
    const last = c.kids.at(-1);
    const kidInd = last && !s.slice(lineStart(s, last.start), last.start).trim() ? indentAt(s, last.start) : inner;
    const at = lineStart(s, c.closeStart);
    return { from: at, to: at, text: kidInd + indentRest(code, kidInd) + "\n" };
  }
  return { from: c.closeStart, to: c.closeStart, text: code };
}

/** e's text in place of e. */
function replace(s: string, e: El, code: string): Splice {
  return { from: e.start, to: e.end, text: indentRest(code, indentAt(s, e.start)) };
}

// The steps ----------------------------------------------------------------------------------------------------------

/** A piece's host: whose code draws it (its slot key's panel). */
const hostOfPiece = (p: Piece) => p.sid.split("#")[0];

/**
 * A short id for a piece, from what it shows (its path's last part without an extension, else the panel). Letters of
 * any script stay: a person's own part is a file named in their language (`/_user/parts/状态统计.tsx`), and keeping
 * only ASCII made its id "tsx".
 */
export const slug = (panel: string, path?: string) => {
  const last =
    path && path !== "/"
      ? path
          .split("/")
          .filter(Boolean)
          .at(-1)!
          .replace(/\.[jt]sx?$/, "")
      : panel;
  return last.replace(/[^\p{L}\p{N}-]/gu, "") || panel;
};

/** An id no piece in the file has yet: base, else base2, base3… (two with one id would share their state). */
function freeId(all: El[], base: string, tile: boolean) {
  // Per kind, as their state is kept (an entry's apart from a block's: core Tile). "right" is the right column's own
  const ids = all.map((e) => (tile ? tileId(e) : shellId(e)));
  const taken = new Set([...ids.filter((x): x is string => typeof x === "string"), ...(tile ? [] : ["right"])]);
  if (!taken.has(base)) return base;
  for (let k = 2; ; k++) if (!taken.has(`${base}${k}`)) return `${base}${k}`;
}

const pathAttr = (path?: string) => (path && path !== "/" ? ` path="${path}"` : "");
const tileCode = (panel: string, path?: string) => `<Tile panel="${panel}"${pathAttr(path)} />`;
const tilesRow = (s: string, tile: string) => `<Tiles>\n${unitOf(s)}${tile}\n</Tiles>`;

/** The cuts taking piece e out, with a row of tiles or a region it leaves empty (an empty RightColumn still shows). */
function takeOut(s: string, e: El, keep?: El | null): Splice[] {
  let gone = e;
  for (let up = e.parent; up && up !== keep && ["Tiles", "RightColumn", "UnderList"].includes(up.name); up = up.parent) {
    // Only when it holds nothing else (an element, a {…}, text)
    if (up.kids.length !== 1 || (s.slice(up.openEnd, gone.start) + s.slice(gone.end, up.closeStart)).trim()) break;
    gone = up;
  }
  // The screen's only element: an empty fragment in its place
  if (!gone.parent) return [{ from: gone.start, to: gone.end, text: "<></>" }];
  return [cut(s, gone)];
}

/** Where a Target puts code: the splice, or null when its place isn't in the file. */
function place(s: string, all: El[], to: Target, code: string, tile: boolean): Splice | null {
  const regions = all.filter((e) => regionMatches(e, to.region));
  const region = regions.length === 1 && !regions[0].expr ? regions[0] : null;
  const row = tile ? tilesRow(s, code) : code;
  if (tile && to.dock) {
    // Into a row of tiles: before one of its tiles, or at its end
    const dock = findDock(all, to.dock);
    if (!dock) return null;
    if (to.before === null) return atEnd(s, dock, code);
    const t = findIn(dock.kids, to.before, true);
    return t && before(s, t, code);
  }
  if (to.before !== null) {
    const at = region && findIn(region.kids, to.before, false);
    return at ? before(s, at, row) : null;
  }
  if (region) return atEnd(s, region, row);
  if (regions.length || to.region.startsWith("Stack")) return null;
  // A region the file has no element for yet: beside the regions it has, else last in the fragment it returns
  const fresh = `<${to.region}>\n${unitOf(s)}${indentRest(row, unitOf(s))}\n</${to.region}>`;
  const other = all.filter((e) => !e.expr && (e.name === "UnderList" || e.name === "RightColumn"));
  const roots = all.filter((e) => !e.parent && !e.expr);
  const holder = other.length ? other[0].parent : roots.length === 1 ? roots[0] : null;
  // A fragment or an HTML element: a region portals out of wherever it is
  if (holder && (holder.name === "" || /^[a-z]/.test(holder.name))) return atEnd(s, holder, fresh);
  if (other.length === 1 && !other[0].parent) {
    // The only thing returned: into a fragment with the new one
    const e = other[0];
    const unit = unitOf(s);
    const ind = indentAt(s, e.start);
    const body = indentRest(s.slice(e.start, e.end), unit);
    return { from: e.start, to: e.end, text: `<>\n${ind}${unit}${body}\n${ind}${unit}${indentRest(fresh, ind + unit)}\n${ind}</>` };
  }
  return null;
}

/** A step made on the text, or null when it can't be placed in it (the step is then the agent's). */
function step(s: string, g: Gesture): string | null {
  const all = parse(s);
  if (!all) return null;
  if (g.kind === "add") {
    let code = g.add.code;
    // Its id free in this file (added twice: a second one, not the first again)
    const id = /\bid="([^"]*)"/.exec(code)?.[1] ?? (/^<(Assistant|Browser)\b/.exec(code) ? SHELLS[/^<(\w+)/.exec(code)![1]] : null);
    if (id) {
      const free = freeId(all, id, false);
      if (free !== id) code = /\bid="/.test(code) ? code.replace(`id="${id}"`, `id="${free}"`) : code.replace(/^<(\w+)/, `<$1 id="${free}"`);
    } else if (code.startsWith("<Tile ")) {
      const panel = /\bpanel="([^"]*)"/.exec(code)?.[1] ?? "";
      const base = `${panel}${/\bpath="([^"]*)"/.exec(code)?.[1] ?? ""}`;
      const free = freeId(all, base, true);
      if (free !== base) code = code.replace("<Tile ", `<Tile id="${free}" `);
    }
    const at = place(s, all, g.to, code, g.add.tile);
    return at && splice(s, [at]);
  }
  const e = findPiece(all, g.piece);
  if (!e) return null;
  if (g.kind === "remove") return splice(s, takeOut(s, e));
  if (g.kind === "move") {
    if (hostOfPiece(g.piece) !== g.to.host) return null;
    // Where it already is: nothing to change
    const sibs = e.parent?.kids ?? [];
    const next = sibs[sibs.indexOf(e) + 1];
    const ownRegion = all.find((x) => regionMatches(x, g.to.region) && !x.expr);
    const tile = g.piece.kind === "tile";
    const same = tile ? g.to.dock !== null && findDock(all, g.to.dock) === e.parent : e.parent === ownRegion;
    if (same && (g.to.before === null ? !next : next && idIn(next, tile) === g.to.before)) return s;
    // Its text as written, its lines after the first taken back to its own indentation
    const own = s
      .slice(e.start, e.end)
      .split("\n" + indentAt(s, e.start))
      .join("\n");
    const at = place(s, all, g.to, own, g.to.tile);
    if (!at) return null;
    // A row it leaves empty goes, unless that is where it goes
    const target = g.to.dock ? findDock(all, g.to.dock) : ownRegion;
    return splice(s, [...takeOut(s, e, target), at]);
  }
  const p = g.piece;
  if (!p.panel) return null;
  if (g.kind === "toTile") {
    if (e.name !== "Section") return null;
    const sibs = e.parent?.kids ?? [];
    const i = sibs.indexOf(e);
    const tid = `${p.panel}${p.path && p.path !== "/" ? p.path : ""}`;
    // The page has an entry already: the block just goes
    if (all.some((x) => tileId(x) === tid)) return splice(s, takeOut(s, e));
    const tile = tileCode(p.panel, p.path);
    const next = sibs[i + 1];
    const prev = sibs[i - 1];
    if (next?.name === "Tiles" && next.kids.length) return splice(s, [cut(s, e), before(s, next.kids[0], tile)]);
    if (prev?.name === "Tiles") return splice(s, [cut(s, e), atEnd(s, prev, tile)]);
    return splice(s, [replace(s, e, tilesRow(s, tile))]);
  }
  // toSection: where its row is (the row itself when it is the only tile in it, else just after it)
  const dock = e.parent;
  if (!dock || dock.name !== "Tiles") return null;
  const section = `<Section id="${freeId(all, slug(p.panel, p.path), false)}" panel="${p.panel}"${pathAttr(p.path)} />`;
  if (dock.kids.length === 1) return splice(s, [replace(s, dock, section)]);
  const first = dock.kids[0] === e;
  return splice(s, [cut(s, e), first ? before(s, dock, section) : after(s, dock, section)]);
}

/** The import of @gerdr/core naming every one of its components the file uses, and none it no longer does. */
function fixImports(s: string): string {
  const all = parse(s);
  if (!all) return s;
  const used = new Set(all.map((e) => e.name).filter((x) => CORE.includes(x)));
  const re = /import\s*\{([^}]*)\}\s*from\s*(["'])@gerdr\/core\2\s*;?/;
  const m = re.exec(s);
  if (!m) {
    if (!used.size) return s;
    const line = `import { ${[...used].sort().join(", ")} } from "@gerdr/core";\n`;
    const first = /^import\b/m.exec(s);
    return first ? s.slice(0, first.index) + line + s.slice(first.index) : line + (s.startsWith("\n") ? "" : "\n") + s;
  }
  const rest = s.slice(0, m.index) + s.slice(m.index + m[0].length);
  const names = m[1]
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    // A component it no longer draws, and names nowhere else
    .filter((x) => !CORE.includes(x) || used.has(x) || new RegExp(`\\b${x}\\b`).test(rest));
  // In order when they were (each file its own way)
  const sorted = names.every((x, i) => !i || names[i - 1] <= x);
  for (const x of [...used].sort()) if (!names.includes(x)) names.push(x);
  if (sorted) names.sort();
  return s.slice(0, m.index) + `import { ${names.join(", ")} } from ${m[2]}@gerdr/core${m[2]};` + s.slice(m.index + m[0].length);
}

/**
 * A screen.tsx for a panel that has none yet: what the screen shows without one, so the steps are put into what the
 * person sees. `assistant`: a panel drawing its own pages, whose right column holds its assistant till then
 * (components/LayoutEdit.tsx DefaultAssistant).
 */
export function starter(assistant = false): string {
  const shown = assistant ? "      <RightColumn>\n        <Assistant />\n      </RightColumn>\n" : "";
  const text = `// What the person adds to this panel's screen: other panels' pages in the regions Gerdr gives a screen
// (UnderList under the sidebar's list, RightColumn right of the main area). Arranged by holding ⌃⌥ and dragging: Gerdr
// writes plain changes here itself, the panel's agent the rest. AGENTS.md, "Other panels' pages in yours".
export default function Screen() {
  return (
    <>
${shown}    </>
  );
}
`;
  return fixImports(text);
}

/**
 * The steps made on screen.tsx's text (`exists`: whether there is one): the new text, the steps made, and those left
 * for the agent (their place isn't in the file as plain JSX, or another panel's code draws the piece). Each step on
 * the text the one before left; one that comes out as something unreadable counts as not made.
 */
export function applySteps(text: string, exists: boolean, steps: Gesture[], assistant = false): { text: string; done: Gesture[]; left: Gesture[] } {
  let cur = exists && text.trim() ? text : starter(assistant);
  const done: Gesture[] = [];
  const left: Gesture[] = [];
  for (const g of steps) {
    const next = step(cur, g);
    if (next === null || !parse(next)) left.push(g);
    else {
      cur = next;
      done.push(g);
    }
  }
  if (!done.length) return { text, done, left };
  return { text: fixImports(cur), done, left };
}
