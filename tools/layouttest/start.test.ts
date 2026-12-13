// bun test tools/layouttest/start.test.ts
import { expect, mock, test } from "bun:test";
import { activeTab, defaultLayout, locateSession, newTab, type Layout } from "../../ui/src/lib/layout";

const owner = "default/panel";
let state: any;
let saved: Layout;
mock.module("../../ui/src/lib/store", () => ({
  get: () => state,
  set: (patch: object) => Object.assign(state, patch),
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
const { applyRemotePanelLayout, flushLayout, holdPane, layoutBeforeCleanup, setCreatedSession, setLayout } = await import("../../ui/src/lib/store/layoutSync");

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
