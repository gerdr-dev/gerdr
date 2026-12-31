// bun test tools/layouttest/place.test.ts
import { expect, test } from "bun:test";
import { leaves, place, swapPanes, type Layout, type PaneLeaf, type PaneNode, type Tab } from "../../ui/src/lib/layout";

const pane = (id: string, sessionId?: string): PaneLeaf => ({ type: "pane", id, ...(sessionId ? { sessionId } : {}) });
const split = (a: PaneNode, b: PaneNode): PaneNode => ({ type: "split", id: "s", dir: "row", ratio: 0.3, a, b });
const layout = (...tabs: Tab[]): Layout => ({ version: 1, active: "w", workspaces: [{ id: "w", name: "w", activeTab: tabs[0].id, tabs }] }) as Layout;
const ids = (t: Tab) => leaves(t.root).map((p) => p.id);

test("dropped in the middle takes the pane's place; what was there becomes the next tab", () => {
  const l = layout({ id: "t1", root: split(pane("a", "A"), pane("b", "B")), focus: "b" }, { id: "t2", root: pane("z", "Z"), focus: "z" });
  const [t1, out, t2] = place(l, { tabId: "t1", paneId: "a", side: "center" }, pane("n", "N"), "n").workspaces[0].tabs;
  expect(ids(t1)).toEqual(["n", "b"]);
  expect(t1.focus).toBe("n");
  expect((t1.root as any).ratio).toBe(0.3);
  expect(ids(out)).toEqual(["a"]);
  expect(t2.id).toBe("t2");
});

test("a blank page replaced leaves no tab behind", () => {
  const l = layout({ id: "t1", root: pane("a"), focus: "a" });
  expect(place(l, { tabId: "t1", paneId: "a", side: "center" }, pane("n", "N"), "n").workspaces[0].tabs.map(ids)).toEqual([["n"]]);
});

test("a side still splits", () => {
  const l = layout({ id: "t1", root: pane("a", "A"), focus: "a" });
  expect(place(l, { tabId: "t1", paneId: "a", side: "left" }, pane("n", "N"), "n").workspaces[0].tabs.map(ids)).toEqual([["n", "a"]]);
});

test("two panes of one tab trade places, floating boxes with them", () => {
  const box = { x: 0, y: 0, w: 1, h: 1 } as any;
  const t = swapPanes({ id: "t1", root: split(pane("a", "A"), pane("b", "B")), focus: "b", float: { b: box } }, "a", "b");
  expect(ids(t)).toEqual(["b", "a"]);
  expect(t.focus).toBe("a");
  expect(t.float).toEqual({ a: box });
});
