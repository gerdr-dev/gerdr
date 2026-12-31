// bun test tools/starttest
// A conversation drawn before there is one (ui/src/lib/begun.ts): what is said to it, and where that ends up. Not in
// tools/layouttest: that one's stand-in for lib/api would be in place here too, and the real one is part of this.
import { beforeEach, expect, mock, test } from "bun:test";

(globalThis as any).window ??= globalThis;
let state: any;
const watching = new Set<(s: any) => void>();
const set = (patch: any) => {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const f of [...watching]) f(state);
};
mock.module("../../ui/src/lib/store", () => ({
  get: () => state,
  rawGet: () => state,
  set,
  useStore: { subscribe: (f: (s: any) => void) => (watching.add(f), () => watching.delete(f)) },
}));
const { begin, giveUp, takeOver, titleNow, titleOfWords } = await import("../../ui/src/lib/store/begun");
const { applyEvents, sendShown, showSaid, transcript, transcripts } = await import("../../ui/src/lib/store/transcripts");
const { idNow, isStandIn, keyOf } = await import("../../ui/src/lib/begun");
const { api } = await import("../../ui/src/lib/api");

/** Every request made, "path words", with what answers it. */
let asked: string[] = [];
let answer: (path: string) => Response | Promise<Response> = () => Response.json({});
globalThis.fetch = (async (path: string, o: RequestInit) => {
  if (o.signal?.aborted) throw o.signal.reason;
  const words = o.body ? JSON.parse(String(o.body)).content?.[0]?.text : undefined;
  asked.push([path, words].filter(Boolean).join(" "));
  return answer(path);
}) as any;

const words = (text: string) => [{ type: "text" as const, text }];
const said = (id: string) => (transcripts.get(id)?.sending ?? []).map((m) => (m.parts[0] as any).text);
const settle = () => new Promise((r) => setTimeout(r));
const look = { agent: "claude", cwd: "/repo", agentSessionId: "", status: "idle", createdAt: 0, updatedAt: 0, lastSeq: 0, pending: 0 } as any;

/** A start in pane "p" that goes on when told: `there(id)` as createInPane does it, or `not(why)`. */
function starting(host?: string) {
  let there!: (id: string) => void;
  let not!: (why: Error) => void;
  const real = new Promise<string>((ok, no) => {
    there = (id) => (takeOver("p", id), ok(id));
    not = no;
  });
  const id = begin("p", host ? { ...look, host: { id: host, name: host } } : look, real);
  return { id, there, not };
}

beforeEach(() => {
  asked = [];
  answer = () => Response.json({ messageId: "m" });
  state = { begun: {}, sessions: {}, tv: {}, older: {}, layout: { workspaces: [] }, stashed: {}, config: {} };
});

test("what is said shows at once, and goes to the conversation once there is one, in the same chat", async () => {
  const { id, there } = starting();
  const sent = sendShown(id, words("first"));
  expect(state.begun.p.id).toBe(id);
  expect(said(id)).toEqual(["first"]);
  await settle();
  expect(asked).toEqual([]);

  there("real1");
  expect(said("real1")).toEqual(["first"]);
  expect(transcripts.has(id)).toBe(false);
  expect(keyOf("real1")).toBe(id); // the chat isn't mounted anew
  expect(state.begun.p.id).toBe("real1"); // still what the pane draws: its summary isn't here yet
  set({ sessions: { real1: { ...look, id: "real1" } } });
  expect(state.begun).toEqual({});
  await sent;
  expect(asked).toEqual(["/api/sessions/real1/send first"]);
});

test("what is said meanwhile goes out in the order it was said, also while the first is still on its way", async () => {
  const { id, there } = starting();
  const answers: (() => void)[] = [];
  answer = () => new Promise((r) => answers.push(() => r(Response.json({ messageId: "m" }))));
  const sent = [sendShown(id, words("first")), sendShown(id, words("second"))];
  there("real2");
  await settle();
  sent.push(sendShown("real2", words("third")));
  expect(said("real2")).toEqual(["first", "second", "third"]);
  for (const now of [1, 2, 3]) {
    await settle();
    expect(asked).toHaveLength(now); // one at a time
    answers.shift()!();
  }
  await Promise.all(sent);
  expect(asked.map((x) => x.split(" ")[1])).toEqual(["first", "second", "third"]);
  // Nothing on its way any more: said at the same time from here on is sent at the same time, as in any conversation
  void sendShown("real2", words("fourth"));
  void sendShown("real2", words("fifth"));
  await settle();
  expect(asked).toHaveLength(5);
});

test("a message called off before the conversation is there never goes out", async () => {
  const { id, there } = starting();
  const stop = new AbortController();
  const first = sendShown(id, words("first"));
  const second = sendShown(id, words("second"), undefined, false, "m2", stop.signal);
  second.catch(() => {});
  stop.abort();
  expect(said(id)).toEqual(["first"]);
  there("real3");
  await first;
  await expect(second).rejects.toBeDefined();
  expect(asked).toEqual(["/api/sessions/real3/send first"]);
});

test("nothing could be started: whoever said something is told why, and the pane is blank again", async () => {
  const { id, not } = starting();
  const sent = [sendShown(id, words("first")), sendShown(id, words("second"))];
  for (const s of sent) s.catch(() => {});
  not(new Error("disk full"));
  for (const s of sent) await expect(s).rejects.toThrow("disk full");
  expect(asked).toEqual([]);
  giveUp("p");
  expect(state.begun).toEqual({});
  expect(state.tv).toEqual({});
  expect(isStandIn(id)).toBe(true);
});

test("the conversation is there but won't take the words: it stays", async () => {
  const { id, there } = starting();
  answer = () => Response.json({ error: "too long" }, { status: 400 });
  const sent = sendShown(id, words("first"));
  sent.catch(() => {});
  there("real4");
  await expect(sent).rejects.toThrow("too long");
  giveUp("p");
  expect(state.begun.p.id).toBe("real4");
  expect(said("real4")).toEqual([]);
});

test("a request about it waits for the real one; one on another computer reads as that computer's", async () => {
  const { id, there } = starting("mini");
  expect(id.startsWith("mini:")).toBe(true);
  const asking = api.searchFiles(id, "a.ts");
  await settle();
  expect(asked).toEqual([]);
  there("mini:real5");
  await asking;
  expect(asked).toEqual(["/api/sessions/mini%3Areal5/files?q=a.ts"]);
  // The old id goes on working, for whoever kept it
  expect(idNow(id)).toBe("mini:real5");
  await api.warm(id);
  expect(asked[1]).toBe("/api/sessions/mini%3Areal5/warm");
  expect(transcript("mini:real5").sending).toEqual([]);
});

const logged = (seq: number, text: string) => ({ seq, ts: 1, kind: "user", messageId: `log${seq}`, content: words(text) }) as any;
const shown = (id: string) => transcript(id).all.map((m) => (m.parts[0] as any).text);

test("a first message whoever starts it sends: shown once throughout, and nothing is sent from here", async () => {
  const { id, there } = starting();
  showSaid(id, words("first"));
  expect(shown(id)).toEqual(["first"]);
  there("real10");
  expect(state.tv.real10).toBeDefined(); // no "loading" in between
  expect(shown("real10")).toEqual(["first"]);
  const seen: string[][] = [];
  const f = () => seen.push(shown("real10"));
  watching.add(f);
  applyEvents("real10", [logged(1, "first")], true);
  watching.delete(f);
  expect(new Set(seen.map(String))).toEqual(new Set(["first"])); // never twice, never gone
  await settle();
  expect(asked).toEqual([]);
});

test("the same when its log is here before it takes over, with something typed meanwhile still to go", async () => {
  const { id, there } = starting();
  showSaid(id, words("first"));
  const sent = sendShown(id, words("second"));
  applyEvents("real11", [logged(1, "first")], true);
  there("real11");
  expect(shown("real11")).toEqual(["first", "second"]);
  await sent;
  expect(asked).toEqual(["/api/sessions/real11/send second"]);
});

test("it is called by what was said, before it is there and until its message is logged", async () => {
  const title = titleOfWords([...words("[Image #1]"), ...words("[Image #1] fix  the\nbutton")]);
  expect(title).toBe("fix the button");
  expect(titleOfWords(words("/clear"))).toBe("");
  expect(titleOfWords(words("字".repeat(61)))).toBe("字".repeat(60) + "…");
  begin("p", { ...look, title }, Promise.resolve("named"));
  takeOver("p", "named");
  expect(titleNow({ id: "named", lastSeq: 0 })).toBe("fix the button");
  // Named, or its title dropped later (/clear): its own word counts
  expect(titleNow({ id: "named", title: "Button", lastSeq: 0 })).toBe("Button");
  expect(titleNow({ id: "named", lastSeq: 9 })).toBe("");
});
