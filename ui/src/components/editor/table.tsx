/**
 * What a table in the Markdown editor offers under the mouse, as in Notion: a grip over the column and one left of the
 * row (a click opens its menu, a drag moves it), a + strip along the right and bottom edges, column edges that drag to a
 * width, and an outline around the selected cells.
 *
 * Every change rebuilds the table from its grid of cells instead of going through prosemirror-tables' commands: what is
 * saved is a Markdown table, whose first row is the header whichever row that is, whose alignment belongs to the column,
 * and which has no merged cells. The commands know none of that (a row added over the header is a second, plain "first
 * row", and saving then writes an empty header over it).
 */
import type { Editor } from "@tiptap/react";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Copy,
  Eraser,
  GripHorizontal,
  GripVertical,
  Plus,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { widthStyle } from "./markdown";

type Axis = "row" | "col";
/** null: an empty cell to make. */
type Grid = (Node | null)[][];
/** Where the selection goes after a change: a cell's text, or a whole row / column. */
type Then = { row: number; col: number } | { axis: Axis; index: number };

/** The table a cell element is in: its node and the position before it. */
function tableOf(editor: Editor, el: HTMLTableElement): { node: Node; pos: number } | null {
  const cell = el.rows[0]?.cells[0];
  if (!cell) return null;
  try {
    const $p = editor.state.doc.resolve(editor.view.posAtDOM(cell, 0));
    for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === "table") return { node: $p.node(d), pos: $p.before(d) };
  } catch {
    // the DOM is ahead of or behind the document for a moment
  }
  return null;
}

/** The table's cells by row and column. A merged cell (pasted from a web page) stays in its first place only. */
function gridOf(table: Node): Grid {
  const map = TableMap.get(table);
  const seen = new Set<number>();
  return Array.from({ length: map.height }, (_, r) =>
    Array.from({ length: map.width }, (_, c) => {
      const at = map.map[r * map.width + c];
      if (seen.has(at)) return null;
      seen.add(at);
      return table.nodeAt(at);
    }),
  );
}

function selectIn(tr: Editor["state"]["tr"], pos: number, then: Then) {
  const table = tr.doc.nodeAt(pos);
  if (!table) return;
  const map = TableMap.get(table);
  const at = (r: number, c: number) => pos + 1 + map.map[Math.min(r, map.height - 1) * map.width + Math.min(c, map.width - 1)];
  if ("axis" in then) {
    const $cell = tr.doc.resolve(then.axis === "row" ? at(then.index, 0) : at(0, then.index));
    tr.setSelection((then.axis === "row" ? CellSelection.rowSelection($cell) : CellSelection.colSelection($cell)) as never);
  } else tr.setSelection(TextSelection.near(tr.doc.resolve(at(then.row, then.col) + 1)));
}

function change(editor: Editor, el: HTMLTableElement, f: (grid: Grid) => Then) {
  const found = tableOf(editor, el);
  if (!found) return;
  const { node: table, pos } = found;
  const { tableRow, tableHeader, tableCell } = editor.schema.nodes;
  const grid = gridOf(table);
  const headed = table.firstChild?.firstChild?.type === tableHeader;
  const then = f(grid);
  const { state, view } = editor;
  const tr = state.tr;
  if (!grid.length || !grid[0].length) {
    tr.delete(pos, pos + table.nodeSize);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))));
  } else {
    const align = grid[0].map((_, c) => grid.find((row) => row[c]?.attrs.align)?.[c]?.attrs.align ?? null);
    const width = grid[0].map((_, c) => grid.find((row) => row[c]?.attrs.colwidth)?.[c]?.attrs.colwidth?.slice(0, 1) ?? null);
    const rows = grid.map((row, r) =>
      tableRow.create(
        null,
        row.map((cell, c) => (headed && r === 0 ? tableHeader : tableCell).createAndFill({ align: align[c], colwidth: width[c] }, cell?.content)!),
      ),
    );
    tr.replaceWith(pos, pos + table.nodeSize, table.type.create(table.attrs, rows));
    selectIn(tr, pos, then);
  }
  view.dispatch(tr.scrollIntoView()); // a column added past the edge of a table that scrolls
  view.focus();
}

function insert(editor: Editor, el: HTMLTableElement, axis: Axis, index: number, cross = 0) {
  change(editor, el, (g) => {
    if (axis === "row") {
      g.splice(
        index,
        0,
        g[0].map(() => null),
      );
      return { row: index, col: cross };
    }
    for (const row of g) row.splice(index, 0, null);
    return { row: cross, col: index };
  });
}

function remove(editor: Editor, el: HTMLTableElement, axis: Axis, index: number) {
  change(editor, el, (g) => {
    if (axis === "row") g.splice(index, 1);
    else for (const row of g) row.splice(index, 1);
    return axis === "row" ? { row: index, col: 0 } : { row: 0, col: index };
  });
}

function duplicate(editor: Editor, el: HTMLTableElement, axis: Axis, index: number) {
  change(editor, el, (g) => {
    if (axis === "row") g.splice(index, 0, [...g[index]]);
    else for (const row of g) row.splice(index, 0, row[index]);
    return { axis, index: index + 1 };
  });
}

function clear(editor: Editor, el: HTMLTableElement, axis: Axis, index: number) {
  const { tableCell } = editor.schema.nodes;
  change(editor, el, (g) => {
    // An empty cell with the same alignment and width: a cleared column keeps them
    const blank = (cell: Node | null) => cell && tableCell.createAndFill({ align: cell.attrs.align, colwidth: cell.attrs.colwidth });
    if (axis === "row") g[index] = g[index].map(blank);
    else for (const row of g) row[index] = blank(row[index]);
    return axis === "row" ? { row: index, col: 0 } : { row: 0, col: index };
  });
}

/** Moves row / column `from` into the gap before `slot` (counted before the move). */
function move(editor: Editor, el: HTMLTableElement, axis: Axis, from: number, slot: number) {
  const to = slot > from ? slot - 1 : slot;
  if (to === from) return;
  const shift = <T,>(list: T[]) => void list.splice(to, 0, ...list.splice(from, 1));
  change(editor, el, (g) => {
    if (axis === "row") shift(g);
    else g.forEach(shift);
    return { axis, index: to };
  });
}

/** A column's alignment (Markdown keeps one per column, :---:) or width, on every cell of it. */
function setColumn(editor: Editor, el: HTMLTableElement, col: number, attr: "align" | "colwidth", value: unknown) {
  const found = tableOf(editor, el);
  if (!found) return;
  const map = TableMap.get(found.node);
  const tr = editor.state.tr;
  for (const at of new Set(Array.from({ length: map.height }, (_, r) => map.map[r * map.width + col]))) tr.setNodeAttribute(found.pos + 1 + at, attr, value);
  editor.view.dispatch(tr);
  editor.view.focus();
}

function select(editor: Editor, el: HTMLTableElement, axis: Axis, index: number) {
  const found = tableOf(editor, el);
  if (!found) return;
  const tr = editor.state.tr;
  selectIn(tr, found.pos, { axis, index });
  editor.view.dispatch(tr);
}

/** The rows' and columns' edges on screen. The table element is a scroll box as wide as the text; its cells are the table. */
function measure(el: HTMLTableElement) {
  const box = el.getBoundingClientRect();
  const rows = Array.from(el.rows, (r) => r.getBoundingClientRect());
  const cols = Array.from(el.rows[0]?.cells ?? [], (c) => c.getBoundingClientRect());
  if (!rows.length || !cols.length) return null;
  const left = Math.max(box.left, cols[0].left);
  const right = Math.min(box.right, cols[cols.length - 1].right);
  return { rows, cols, left, right, top: rows[0].top, bottom: rows[rows.length - 1].bottom };
}

/** Around the selected cells (the whole table's when its block is selected), or null. */
export function selectedBox(editor: Editor) {
  try {
    const cells = Array.from(editor.view.dom.querySelectorAll<HTMLElement>(".selectedCell"));
    const m = cells.length ? measure(cells[0].closest("table")!) : null;
    if (!m) return null;
    const rects = cells.map((c) => c.getBoundingClientRect());
    const left = Math.max(m.left, Math.min(...rects.map((r) => r.left)));
    const right = Math.min(m.right, Math.max(...rects.map((r) => r.right)));
    const top = Math.min(...rects.map((r) => r.top));
    // Scrolled out of sight in a wide table: nothing to outline
    return right > left ? new DOMRect(left, top, right - left, Math.max(...rects.map((r) => r.bottom)) - top) : null;
  } catch {
    return null; // the view isn't mounted yet
  }
}

/** A CSS path from the editor's text element to `el`, by position. */
function pathTo(root: Element, el: Element) {
  let path = "";
  for (let e: Element | null = el; e && e !== root; e = e.parentElement) {
    path = ` > :nth-child(${Array.prototype.indexOf.call(e.parentElement!.children, e) + 1})${path}`;
  }
  return path;
}

const MIN_WIDTH = 48;

type At = { el: HTMLTableElement; row: number; col: number };

/** How far outside the table the mouse still counts as on it: the grips and the + strips are there. */
const REACH = 22;

function cellUnder(editor: Editor, x: number, y: number): At | null {
  for (const el of Array.from(editor.view.dom.querySelectorAll("table"))) {
    const m = measure(el);
    if (!m || x < m.left - REACH || x > m.right + REACH || y < m.top - REACH / 2 || y > m.bottom + REACH) continue;
    const row = m.rows.findIndex((r) => y < r.bottom);
    const col = m.cols.findIndex((c) => x < c.right);
    return { el, row: row < 0 ? m.rows.length - 1 : row, col: col < 0 ? m.cols.length - 1 : col };
  }
  return null;
}

/** The cell the caret is in: a touch screen has no hover, a tap in a cell brings its grips. */
function cellOfCaret(editor: Editor): At | null {
  if (!editor.isFocused || !window.matchMedia("(pointer: coarse)").matches) return null;
  try {
    const { node } = editor.view.domAtPos(editor.state.selection.from);
    const cell = (node instanceof Element ? node : node.parentElement)?.closest<HTMLTableCellElement>("td, th");
    const el = cell?.closest("table");
    return cell && el ? { el, row: (cell.parentElement as HTMLTableRowElement).rowIndex, col: cell.cellIndex } : null;
  } catch {
    return null; // the view isn't mounted yet
  }
}

/** Placed like BlockHandle and ImageZoom: absolute in the editor's box (its parent element). */
export function TableControls({ editor }: { editor: Editor }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<At | null>(null);
  const [menu, setMenu] = useState<(At & { axis: Axis }) | null>(null);
  const [open, setOpen] = useState(false);
  const drag = useRef<{ at: At; axis: Axis; x: number; y: number; slot: number | null } | null>(null);
  // A column edge being dragged. The width shows through a style rule until it is dropped: ProseMirror undoes styles set
  // on its cells from outside, and a document change per pixel would be as many saves and undo steps
  const sizing = useRef<{ el: HTMLTableElement; col: number; x: number; from: number; width: number; path: string } | null>(null);
  const [, redraw] = useState(0);

  useEffect(() => {
    const host = wrap.current?.parentElement;
    if (!host) return;
    const over = (e: MouseEvent) => {
      if (drag.current || sizing.current || e.buttons) return;
      const next = cellUnder(editor, e.clientX, e.clientY);
      setHover((was) => (was && next && was.el === next.el && was.row === next.row && was.col === next.col ? was : next));
    };
    const leave = () => !drag.current && !sizing.current && setHover(null);
    // A wide table scrolls inside itself: the grips follow
    const scroll = () => redraw((n) => n + 1);
    host.addEventListener("mousemove", over);
    host.addEventListener("mouseleave", leave);
    host.addEventListener("scroll", scroll, true);
    return () => {
      host.removeEventListener("mousemove", over);
      host.removeEventListener("mouseleave", leave);
      host.removeEventListener("scroll", scroll, true);
    };
  }, [editor]);

  const at = drag.current?.at ?? (open ? menu : null) ?? cellOfCaret(editor) ?? hover;
  const host = wrap.current?.parentElement;
  const m = at?.el.isConnected && host ? measure(at.el) : null;
  const hr = host?.getBoundingClientRect() ?? new DOMRect();
  const X = (x: number) => x - hr.left;
  const Y = (y: number) => y - hr.top;
  const box = host && !sizing.current ? selectedBox(editor) : null;
  const outline = box && (
    <div
      className="pointer-events-none absolute z-10 rounded-[3px] border-2 border-brand"
      style={{ left: X(box.left) - 1, top: Y(box.top) - 1, width: box.width + 2, height: box.height + 2 }}
    />
  );
  if (!at || !m || !host) return <div ref={wrap}>{outline}</div>;

  // An undo or a delete can leave fewer rows / columns than the one last pointed at
  const row = Math.min(at.row, m.rows.length - 1);
  const col = Math.min(at.col, m.cols.length - 1);
  const r = m.rows[row];
  const c = m.cols[col];
  // The part of the column that shows, when the table is scrolled sideways
  const cl = Math.max(c.left, m.left);
  const cr = Math.min(c.right, m.right);

  const down = (axis: Axis) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { at: { el: at.el, row, col }, axis, x: e.clientX, y: e.clientY, slot: null };
    select(editor, at.el, axis, axis === "row" ? row : col);
  };
  const dragTo = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || (d.slot === null && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5)) return;
    const slot = d.axis === "row" ? m.rows.findIndex((b) => e.clientY < b.top + b.height / 2) : m.cols.findIndex((b) => e.clientX < b.left + b.width / 2);
    d.slot = slot < 0 ? (d.axis === "row" ? m.rows : m.cols).length : slot;
    redraw((n) => n + 1);
  };
  const up = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.slot === null) {
      setMenu({ ...d.at, axis: d.axis });
      setOpen(true);
    } else {
      move(editor, d.at.el, d.axis, d.axis === "row" ? d.at.row : d.at.col, d.slot);
      setHover(null);
    }
    redraw((n) => n + 1);
  };
  const cancel = () => {
    drag.current = null;
    redraw((n) => n + 1);
  };

  const sizeStart = (i: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const from = m.cols[i].width;
    sizing.current = { el: at.el, col: i, x: e.clientX, from, width: from, path: pathTo(editor.view.dom, at.el) };
    redraw((n) => n + 1);
  };
  const sizeTo = (e: React.PointerEvent) => {
    const s = sizing.current;
    if (!s) return;
    s.width = Math.max(MIN_WIDTH, Math.round(s.from + e.clientX - s.x));
    redraw((n) => n + 1);
  };
  const sizeEnd = (keep: boolean) => () => {
    const s = sizing.current;
    if (!s) return;
    sizing.current = null;
    // Only pressed (the first half of a double click): the column stays automatic
    if (keep && Math.abs(s.width - s.from) >= 1) setColumn(editor, s.el, s.col, "colwidth", [s.width]);
    redraw((n) => n + 1);
  };
  const size = sizing.current;

  const grip = { onPointerMove: dragTo, onPointerUp: up, onPointerCancel: cancel, title: t("editor.tableGrip") };
  const isOn = (axis: Axis) => (open && menu?.axis === axis) || drag.current?.axis === axis;
  // At rest a thin bar on the table's edge; under the mouse, open, or on a touch screen, the grip (as in Notion)
  const gripFace = (axis: Axis) => {
    const on = isOn(axis);
    const Icon = axis === "row" ? GripVertical : GripHorizontal;
    return (
      <>
        <span
          className={cn(
            "rounded-full bg-muted-foreground/60 group-hover/grip:hidden pointer-coarse:hidden",
            axis === "row" ? "h-4 w-[3px]" : "h-[3px] w-5",
            on && "hidden",
          )}
        />
        <span
          className={cn(
            "items-center justify-center rounded-sm border shadow-sm",
            axis === "row" ? "h-6 w-3.5 pointer-coarse:h-8 pointer-coarse:w-5" : "h-3.5 w-7 pointer-coarse:h-5 pointer-coarse:w-9",
            on
              ? "flex border-brand bg-brand text-background"
              : "hidden bg-background text-muted-foreground group-hover/grip:flex group-hover/grip:text-foreground pointer-coarse:flex",
          )}
        >
          <Icon className="size-3.5" />
        </span>
      </>
    );
  };
  const gripBox = "group/grip absolute z-20 flex touch-none cursor-grab items-center justify-center active:cursor-grabbing";
  const strip = "absolute z-10 flex items-center justify-center rounded-sm bg-muted text-muted-foreground hover:bg-accent hover:text-foreground";
  const slot = drag.current?.slot ?? null;

  return (
    <div ref={wrap} data-table-sizing={size ? "" : undefined}>
      {outline}
      {size && (
        <style>{`[data-table-sizing] ~ .gerdr-editor > .ProseMirror${size.path} > tbody > tr > :nth-child(${size.col + 1}) { ${widthStyle(size.width).replace(/px/g, "px !important")} }`}</style>
      )}
      {slot === null &&
        m.cols.map((b, i) => {
          const x = size?.col === i ? b.left + size.width : b.right;
          if (size ? size.col !== i : x > m.right + 1 || x < m.left) return null;
          return (
            <div
              key={i}
              title={t("editor.colWidth")}
              onPointerDown={sizeStart(i)}
              onPointerMove={sizeTo}
              onPointerUp={sizeEnd(true)}
              onPointerCancel={sizeEnd(false)}
              onDoubleClick={() => setColumn(editor, at.el, i, "colwidth", null)}
              className={cn(
                "absolute z-10 flex w-2 cursor-col-resize touch-none justify-center opacity-0 transition-opacity hover:opacity-100 pointer-coarse:w-4",
                size && "opacity-100",
              )}
              style={{ left: X(x), top: Y(m.top), height: m.bottom - m.top, transform: "translateX(-50%)" }}
            >
              <div className="h-full w-[3px] rounded-full bg-brand" />
            </div>
          );
        })}
      {!size && cr - cl > 12 && (
        <button
          type="button"
          onPointerDown={down("col")}
          {...grip}
          className={cn(gripBox, "h-4 w-9 pointer-coarse:h-6")}
          style={{ left: X((cl + cr) / 2), top: Y(m.top), transform: "translate(-50%, -50%)" }}
        >
          {gripFace("col")}
        </button>
      )}
      {!size && (
        <button
          type="button"
          onPointerDown={down("row")}
          {...grip}
          className={cn(gripBox, "h-7 w-4 pointer-coarse:h-9 pointer-coarse:w-6")}
          style={{ left: X(m.left), top: Y(r.top + r.height / 2), transform: "translate(-50%, -50%)" }}
        >
          {gripFace("row")}
        </button>
      )}
      {slot === null && !size && (
        <>
          <button
            type="button"
            title={t("editor.addColumn")}
            onMouseDown={(e) => e.preventDefault()} // keep the focus in the text
            onClick={() => insert(editor, at.el, "col", m.cols.length)}
            className={cn(strip, "w-2.5")}
            style={{ left: X(m.right) + 2, top: Y(m.top), height: m.bottom - m.top }}
          >
            <Plus className="size-3 shrink-0" />
          </button>
          <button
            type="button"
            title={t("editor.addRow")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insert(editor, at.el, "row", m.rows.length)}
            className={cn(strip, "h-2.5")}
            style={{ left: X(m.left), top: Y(m.bottom) + 2, width: m.right - m.left }}
          >
            <Plus className="size-3 shrink-0" />
          </button>
        </>
      )}
      {slot !== null && drag.current && (
        <div
          className="pointer-events-none absolute z-10 rounded-full bg-brand"
          style={
            drag.current.axis === "row"
              ? { left: X(m.left), width: m.right - m.left, height: 2, top: Y(slot < m.rows.length ? m.rows[slot].top : m.bottom) - 1 }
              : {
                  top: Y(m.top),
                  height: m.bottom - m.top,
                  width: 2,
                  left: X(Math.min(m.right, Math.max(m.left, slot < m.cols.length ? m.cols[slot].left : m.right))) - 1,
                }
          }
        />
      )}
      {menu && (
        <GripMenu
          editor={editor}
          at={menu}
          open={open}
          onClose={() => setOpen(false)}
          style={menu.axis === "row" ? { left: X(m.left) - 7, top: Y(r.top + r.height / 2) + 12 } : { left: X((cl + cr) / 2) - 14, top: Y(m.top) + 7 }}
        />
      )}
    </div>
  );
}

function GripMenu({
  editor,
  at: { el, row, col, axis },
  open,
  onClose,
  style,
}: {
  editor: Editor;
  at: At & { axis: Axis };
  open: boolean;
  onClose: () => void;
  style: React.CSSProperties;
}) {
  const index = axis === "row" ? row : col;
  const item = (label: string, Icon: LucideIcon, run: () => void, danger?: boolean) => (
    <DropdownMenuItem variant={danger ? "destructive" : "default"} onSelect={run} className="text-[13px]">
      <Icon className="size-4" />
      {label}
    </DropdownMenuItem>
  );
  const found = axis === "col" && open ? tableOf(editor, el) : null;
  const align = found ? ((gridOf(found.node)[0][col]?.attrs.align as string | null) ?? "left") : "left";
  return (
    <DropdownMenu open={open} onOpenChange={(o) => !o && onClose()} modal={false}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none absolute size-0" style={style} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44" onCloseAutoFocus={(e) => e.preventDefault()}>
        {axis === "row" ? (
          <>
            {item(t("editor.rowAbove"), ArrowUp, () => insert(editor, el, "row", row))}
            {item(t("editor.rowBelow"), ArrowDown, () => insert(editor, el, "row", row + 1))}
          </>
        ) : (
          <>
            {item(t("editor.colLeft"), ArrowLeft, () => insert(editor, el, "col", col))}
            {item(t("editor.colRight"), ArrowRight, () => insert(editor, el, "col", col + 1))}
            <DropdownMenuSeparator />
            <div className="flex gap-0.5">
              {(
                [
                  ["left", AlignLeft, "editor.alignLeft"],
                  ["center", AlignCenter, "editor.alignCenter"],
                  ["right", AlignRight, "editor.alignRight"],
                ] as const
              ).map(([key, Icon, label]) => (
                <DropdownMenuItem
                  key={key}
                  title={t(label)}
                  aria-label={t(label)}
                  // Left is what no alignment looks like: kept out of the Markdown (---, not :---)
                  onSelect={() => setColumn(editor, el, col, "align", key === "left" ? null : key)}
                  className={cn("flex-1 justify-center", align === key && "bg-accent text-foreground")}
                >
                  <Icon className="size-4" />
                </DropdownMenuItem>
              ))}
            </div>
          </>
        )}
        <DropdownMenuSeparator />
        {item(t("editor.duplicate"), Copy, () => duplicate(editor, el, axis, index))}
        {item(t("editor.clearCells"), Eraser, () => clear(editor, el, axis, index))}
        {item(t(axis === "row" ? "editor.deleteRow" : "editor.deleteCol"), Trash2, () => remove(editor, el, axis, index), true)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
