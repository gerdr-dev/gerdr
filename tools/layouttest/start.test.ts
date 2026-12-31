// bun test tools/layouttest/start.test.ts
import { expect, mock, test } from "bun:test";
import { activeTab, defaultLayout, leaves, locateSession, newPane, newTab, place, setPane, updateTab, type Layout } from "../../ui/src/lib/layout";

const owner = "default/panel";
let state: any;
let saved: Layout;
let watching: (() => void) | undefined; // a store subscriber, as lib/hostView.ts is
mock.module("../../ui/src/lib/store", () => ({
  get: () => state,
  rawGet: () => state,
  set: (patch: object) => {
    Object.assign(state, patch);
    watching?.();
  },
  enterSpaceMode: () => ({}),
}));
mock.module("../../ui/src/lib/api", () => ({
  clientId: "phone",
  api: {
    putLayout: async () => {},
    putPanelLayout: async (_: string, l: Layout) => {
      saved = l;
    },
  },
}));
const { applyRemotePanelLayout, flushLayout, freshLayouts, holdPane, layoutBeforeCleanup, loadLayouts, setCreatedSession, setLayout, showLayout } =
  await import("../../ui/src/lib/store/layoutSync");

for (const timing of ["during start", "before save", "with a stale blank"]) {
  test("a remote layout cannot lose a new conversation " + timing, async () => {
    const other = defaultLayout();
    const ws = other.workspaces[0];
    const old = newTab(undefined, "old");
    ws.tabs = [old];
    ws.activeTab = old.id;
    const fresh = newTab({ agent: "codex" });
    const phone = { ...other, workspaces: [{ ...ws, tabs: [old, fresh], activeTab: fresh.id }] };
    state = { layoutOwner: owner, layout: phone, stashed: {}, starting: {} };
    const remote = { ...other, workspaces: [{ ...ws, tabs: [old, newTab(undefined, "elsewhere")] }] };
    await holdPane(
      fresh.focus,
      Promise.resolve().then(() => {
        if (timing === "during start") applyRemotePanelLayout(owner, remote);
        setCreatedSession(owner, fresh.focus, "created");
      }),
    );
    if (timing === "before save") applyRemotePanelLayout(owner, remote);
    if (timing === "with a stale blank") applyRemotePanelLayout(owner, { ...remote, workspaces: [{ ...ws, tabs: [...remote.workspaces[0].tabs, fresh] }] });
    await flushLayout();
    expect(activeTab(state.layout).id).toBe(fresh.id);
    expect(locateSession(saved, "created")?.pane.id).toBe(fresh.focus);
    expect(locateSession(saved, "elsewhere")).toBeDefined();
    // After the save, closing the tab elsewhere still works.
    applyRemotePanelLayout(owner, remote);
    expect(locateSession(state.layout, "created")).toBeUndefined();
  });
}

test("editing another tab leaves the phone's new page alone, switching away locally dismisses it", async () => {
  const l = defaultLayout();
  const ws = l.workspaces[0];
  const old = newTab(undefined, "old");
  const fresh = newTab();
  ws.tabs = [old, fresh];
  ws.activeTab = old.id;
  state = { layoutOwner: owner, layout: l, stashed: {}, starting: {} };
  setLayout((l) => ({ ...l, workspaces: [{ ...ws, name: "renamed" }] }));
  expect(state.layout.workspaces[0].tabs).toHaveLength(2);
  const choose = (id: string) => setLayout((l) => ({ ...l, workspaces: [{ ...l.workspaces[0], activeTab: id }] }));
  choose(fresh.id);
  choose(old.id);
  expect(state.layout.workspaces[0].tabs).toEqual([old]);
  await flushLayout();
});

test("a conversation dropped beside the new page leaves it there until the tab is left", async () => {
  const l = defaultLayout();
  const ws = l.workspaces[0];
  const other = newTab(undefined, "other");
  const fresh = newTab();
  ws.tabs = [other, fresh];
  ws.activeTab = fresh.id;
  state = { layoutOwner: owner, layout: l, stashed: {}, starting: {}, drafts: {}, draftImgs: {}, device: {}, config: {} };
  const dropped = newPane(undefined, "dropped");
  setLayout((l) => place(l, { tabId: fresh.id, paneId: fresh.focus, side: "left" }, dropped, dropped.id));
  const panes = () => leaves(activeTab(state.layout).root).map((p) => p.id);
  expect(panes()).toEqual([dropped.id, fresh.focus]);
  // Going back and forth between the two keeps both
  setLayout((l) => updateTab(l, fresh.id, (t) => ({ ...t, focus: fresh.focus })));
  setLayout((l) => updateTab(l, fresh.id, (t) => ({ ...t, focus: dropped.id })));
  expect(panes()).toEqual([dropped.id, fresh.focus]);
  const choose = (id: string) => setLayout((l) => ({ ...l, workspaces: [{ ...l.workspaces[0], activeTab: id }] }));
  choose(other.id);
  choose(fresh.id);
  expect(panes()).toEqual([dropped.id]);
  await flushLayout();
});

test("a conversation closed in a pane without the focus takes the pane along", async () => {
  const l = defaultLayout();
  const tab = newTab(undefined, "kept");
  const closed = newPane(undefined, "closed");
  l.workspaces[0].tabs = [tab];
  l.workspaces[0].activeTab = tab.id;
  const both = place(l, { tabId: tab.id, paneId: tab.focus, side: "right" }, closed, tab.focus);
  state = { layoutOwner: owner, layout: both, stashed: {}, starting: {}, drafts: {}, draftImgs: {}, device: {}, config: {} };
  setLayout((l) => setPane(l, closed.id, { sessionId: undefined }));
  expect(leaves(activeTab(state.layout).root).map((p) => p.sessionId)).toEqual(["kept"]);
  await flushLayout();
});

test("picking another conversation from a new tab and closing it explicitly are distinct for history", async () => {
  const layout = defaultLayout();
  const ws = layout.workspaces[0];
  const original = newTab(undefined, "original");
  const picked = newTab(undefined, "picked");
  const fresh = newTab();
  ws.tabs = [original, picked, fresh];
  ws.activeTab = fresh.id;
  const select = (tabs: typeof ws.tabs) => {
    state = { layoutOwner: owner, layout, stashed: {}, starting: {} };
    setLayout((l) => ({ ...l, workspaces: [{ ...ws, activeTab: picked.id, tabs }] }));
    expect(state.layout.workspaces[0].tabs).toEqual([original, picked]);
    return layoutBeforeCleanup(state.layout).workspaces[0].tabs;
  };
  // Both land on the same neighbour. Only an explicit close should go back to original.
  expect(select(ws.tabs)).toContain(fresh);
  expect(select([original, picked])).not.toContain(fresh);
  await flushLayout();
});

test("starting in a panel still fills its tab after switching to Code", async () => {
  const panel = defaultLayout();
  const code = defaultLayout();
  const id = activeTab(panel).focus;
  state = { layoutOwner: "", layout: code, stashed: { [owner]: panel }, starting: {} };
  setCreatedSession(owner, id, "background");
  applyRemotePanelLayout(owner, panel);
  await flushLayout();
  expect(state.layout).toBe(code);
  expect(locateSession(saved, "background")?.pane.id).toBe(id);
});

test("an explicit close while starting is respected", async () => {
  const panel = defaultLayout();
  const fresh = activeTab(panel);
  const replacement = defaultLayout();
  state = { layoutOwner: owner, layout: panel, stashed: {}, starting: {} };
  await holdPane(
    fresh.focus,
    Promise.resolve().then(() => {
      setLayout(() => replacement);
      setCreatedSession(owner, fresh.focus, "closed");
    }),
  );
  await flushLayout();
  expect(locateSession(saved, "closed")).toBeUndefined();
  expect(activeTab(saved).id).toBe(activeTab(replacement).id);
});

for (const left of [true, false]) {
  test("a page nothing could be started in " + (left ? "goes when it was left meanwhile" : "stays in sight"), async () => {
    const l = defaultLayout();
    const ws = l.workspaces[0];
    const old = newTab(undefined, "old");
    const fresh = newTab({ agent: "claude" });
    ws.tabs = [old, fresh];
    ws.activeTab = fresh.id;
    state = { layoutOwner: owner, layout: l, stashed: {}, starting: {} };
    const start = holdPane(
      fresh.focus,
      Promise.resolve().then(() => {
        if (left) setLayout((l) => ({ ...l, workspaces: [{ ...l.workspaces[0], activeTab: old.id }] }));
        expect(state.layout.workspaces[0].tabs).toHaveLength(2);
        throw new Error("disk full");
      }),
    );
    await expect(start).rejects.toThrow("disk full");
    expect(state.layout.workspaces[0].tabs.map((t: { id: string }) => t.id)).toEqual(left ? [old.id] : [old.id, fresh.id]);
    await flushLayout();
  });
}

/** A phone showing `old`, reconnecting: the hello it asks for has only `old`, whatever happens before it arrives. */
function reconnecting() {
  const l = defaultLayout();
  const ws = l.workspaces[0];
  const old = newTab(undefined, "old");
  ws.tabs = [old];
  ws.activeTab = old.id;
  state = { layoutOwner: owner, layout: l, stashed: {}, starting: {} };
  saved = l;
  const add = () => {
    const tab = newTab({ agent: "claude" });
    setLayout((l) => ({ ...l, workspaces: [{ ...l.workspaces[0], tabs: [...l.workspaces[0].tabs, tab], activeTab: tab.id }] }));
    return tab;
  };
  return { old, stale: l, add };
}
const fromServer = async () => ({ panelLayouts: { [owner]: saved } });

test("a reconnect's older answer cannot take a started and saved conversation off the screen", async () => {
  const { stale, add } = reconnecting();
  const { layouts } = await freshLayouts(async () => {
    const tab = add();
    setCreatedSession(owner, tab.focus, "created");
    await flushLayout(); // saved: nothing marks it as the phone's own any more
    return { panelLayouts: { [owner]: stale } };
  }, fromServer);
  applyRemotePanelLayout(owner, layouts!.panelLayouts![owner]);
  expect(locateSession(state.layout, "created")?.tab.id).toBe(activeTab(state.layout).id);
});

test("an answer nothing happened before is taken as it is", async () => {
  const { stale } = reconnecting();
  const { layouts } = await freshLayouts(
    async () => ({ panelLayouts: { [owner]: stale } }),
    () => Promise.reject(new Error("asked again")),
  );
  expect(layouts!.panelLayouts![owner]).toBe(stale);
});

test("a layout coming in right after + leaves the new page in front, and it is saved", async () => {
  const { stale, add } = reconnecting();
  const tab = add();
  applyRemotePanelLayout(owner, stale);
  expect(activeTab(state.layout).id).toBe(tab.id);
  await flushLayout();
  expect(activeTab(saved).id).toBe(tab.id);
  // Saved: closed elsewhere, it goes
  applyRemotePanelLayout(owner, stale);
  expect(state.layout.workspaces[0].tabs).toHaveLength(1);
});

test("the page starting over with a panel on screen keeps the panel's layout and Code's apart", () => {
  const named = (name: string) => {
    const l = defaultLayout();
    l.workspaces[0].name = name;
    return l;
  };
  const name = (l: Layout) => l.workspaces[0].name;
  state = { layoutOwner: owner, layout: named("the panel's, before"), stashed: { "": named("Code's, before") }, starting: {} };
  watching = () => showLayout(owner);
  loadLayouts(named("Code's"), { [owner]: named("the panel's") });
  watching = undefined;
  expect(state.layoutOwner).toBe(owner);
  expect(name(state.layout)).toBe("the panel's");
  expect(name(state.stashed[""])).toBe("Code's");
});
