// A conversation drawn before there is one. Starting one takes a second on a phone: its folder, the panel's own start
// function and its model are a round trip each, and the new-conversation page stood there all that time after send was
// pressed (user report, 2026-12-23). So the pane shows the conversation at once, with what was said in it, under an id
// made up here, a stand-in's. What is asked about that id meanwhile waits for the real one (lib/api.ts), which then
// takes its place in the same chat, nothing drawn anew.
//
// Only the ids are here, for lib/api.ts to import; what the pane shows is in store/begun.ts.

/** id: the real one, from the moment it has taken over; line: ends when the messages said to it so far have gone out. */
type Start = { real: Promise<string>; id?: string; line?: Promise<void> };
const starts = new Map<string, Start>();
const keys = new Map<string, string>(); // real id → its stand-in's

/** An id to go by until `real` says the conversation's own; on another computer (`host`) it reads as that one's. */
export function standIn(real: Promise<string>, host?: string): string {
  const id = `${host ? host + ":" : ""}new-${starts.size + 1}`;
  real.catch(() => {}); // whoever waits for it is told; nobody waiting isn't an error of its own
  starts.set(id, { real });
  return id;
}

/** Whether there is no conversation behind `id` yet, only a stand-in's. */
export function isStandIn(id: string) {
  const s = starts.get(id);
  return !!s && !s.id;
}

/** From here on what goes by stand-in `id` is conversation `real`. */
export function tookOver(id: string, real: string) {
  const s = starts.get(id);
  if (!s) return;
  s.id = real;
  keys.set(real, id);
}

/** The id to look things up by at this moment: the real one from the moment it has taken over. */
export const idNow = (id: string) => starts.get(id)?.id ?? id;

/** The same before and after, for a React key: the chat stays mounted, with the caret and the words being typed. */
export const keyOf = (id: string) => keys.get(id) ?? id;

/** The real id, once the conversation takes what is said to it. Rejects when it couldn't be started. */
export const realId = (id: string) => starts.get(id)?.real ?? Promise.resolve(id);

/** The stand-in a request is about, by its path; undefined for nearly all of them. */
export function standInIn(path: string): string | undefined {
  const id = /^\/api\/sessions\/([^/?]+)/.exec(path)?.[1];
  return id && starts.has(decodeURIComponent(id)) ? id : undefined;
}

/**
 * Sends what is said to a conversation while it is being started one after another, and what is said after that as long
 * as those are on their way: all let go at once, a later one could arrive first.
 */
export function inTurn<T>(id: string, send: () => Promise<T>): Promise<T> {
  const s = starts.get(keyOf(id));
  if (!s || (s.id && !s.line)) return send();
  const before = s.line;
  const mine = s.real.then(() => before).then(send);
  const out = () => {
    if (s.line === line) s.line = undefined;
  };
  const line: Promise<void> = mine.then(out, out);
  s.line = line;
  return mine;
}
