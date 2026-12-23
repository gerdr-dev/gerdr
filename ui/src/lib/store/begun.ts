import { isStandIn, standIn, tookOver } from "../begun";
import { get, set, useStore } from "../store";
import type { SessionSummary } from "../types";
import { carryOn, removeSession } from "./transcripts";

// What a pane shows from the moment a conversation is started in it until there is one (lib/begun.ts says why). It is
// not in `sessions` or the layout: lists, counts and other devices only know conversations that exist.

const without = <T>(all: Record<string, T>, id: string) => {
  const { [id]: _, ...rest } = all;
  return rest;
};

/**
 * Pane `paneId` shows a conversation looking like `look` from here on; `real` gives its id once it takes what is said
 * to it. Returns the id to go by meanwhile (sendShown and every request take it).
 */
export function begin(paneId: string, look: Omit<SessionSummary, "id">, real: Promise<string>): string {
  const id = standIn(real, look.host?.id);
  set((s) => ({ begun: { ...s.begun, [paneId]: { ...look, id } }, tv: { ...s.tv, [id]: 0 } }));
  return id;
}

/**
 * The conversation begun in pane `paneId` is there: what was said goes on in it. The pane keeps what it draws until its
 * summary is here too (it comes over the push connection, normally before this).
 */
export function takeOver(paneId: string, id: string) {
  const b = get().begun[paneId];
  if (!b) return;
  tookOver(b.id, id);
  carryOn(b.id, id);
  const mine = { ...b, id };
  const done = () => set((s) => (s.begun[paneId] === mine ? { begun: without(s.begun, paneId) } : {}));
  set((s) => ({ begun: { ...s.begun, [paneId]: mine } }));
  if (get().sessions[id]) return done();
  const off = useStore.subscribe((s) => {
    if (!s.sessions[id]) return;
    off();
    done();
  });
}

/** Nothing could be started: pane `paneId` is blank again. One that is there, only unable to take words, stays. */
export function giveUp(paneId: string) {
  const b = get().begun[paneId];
  if (!b || !isStandIn(b.id)) return;
  set((s) => ({ begun: without(s.begun, paneId), tv: without(s.tv, b.id) }));
  removeSession(b.id);
}
