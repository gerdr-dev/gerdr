// bun test tools/inboxtest/inbox.test.ts — the inbox's list against the server's, with everything around it stubbed.
import { expect, mock, test } from "bun:test";

const lib = `${import.meta.dir}/../../ui/src/lib`;
const notified: string[] = [];
const app = { sessions: {}, config: {}, layout: {} };
const none = () => undefined;
const nothing = async () => ({});
mock.module("sonner", () => ({ toast: Object.assign(none, { dismiss: none }) }));
mock.module("react", () => ({ createElement: none }));
mock.module("zustand", () => ({
  create: (init: () => object) => {
    let s = init();
    return { getState: () => s, setState: (p: any) => void (s = { ...s, ...(typeof p === "function" ? p(s) : p) }), subscribe: none };
  },
}));
const stubs: Record<string, object> = {
  texts: { sayText: (_: unknown, x: string) => x },
  api: { api: { inboxOp: nothing, inboxState: nothing, pending: async () => [], inbox: async () => [] } },
  notify: { systemNotify: (_: string, body: string) => void notified.push(body) },
  layout: { currentSpace: none, locateSession: none, mutedSession: none, spaceInitials: none, spaceList: () => [], spaceOf: none },
  native: { nativeFocusSession: none },
  phone: { isPhone: () => false },
  store: { codeLayout: none, codeShown: () => true, get: () => app, useStore: { subscribe: none }, visibleSessions: () => [], workViewSessions: () => [] },
  i18n: { t: (k: string) => k },
  utils: { cn: none },
  shownChats: { chatOnScreen: () => false },
  front: { windowInFront: () => false },
};
for (const [name, exports] of Object.entries(stubs)) mock.module(`${lib}/${name}`, () => exports);

const { gotState, syncPanelInbox, useInbox } = await import(`${lib}/inbox`);

const err = (n: number) => ({ id: `err:s${n}:${n}`, kind: "error", at: n, session: `s${n}`, title: `s${n}`, body: `error ${n}` });
const state = (events: object[]) => ({ events, gone: [], quiet: [], seenAt: 0 });

test("a full inbox notifies what is new, not its oldest failures again", () => {
  const old = Array.from({ length: 95 }, (_, i) => err(95 - i));
  gotState(state(old) as any);
  syncPanelInbox(Array.from({ length: 17 }, (_, i) => ({ panel: "p", id: `${i}`, title: `item ${i}`, at: 1000 + i })) as any);
  notified.length = 0;
  gotState(state([err(2000), ...old]) as any);
  expect(notified).toEqual(["error 2000"]);
  expect(useInbox.getState().items).toHaveLength(95 + 17 + 1);
});
