// The stop button / Esc, answered on the spot. The hub's own stop is fast (well under 300ms in its log), but from a
// phone the request goes through the relay: one press took 10.5s to come back (ui slow, 2026-12-09), with the stop
// button spinning and the message the person had just sent stuck in the chat the whole time. When the answer is
// certain here (the agent hasn't done anything with the turn yet: untouchedTurn), the message comes back into the
// composer and the turn shows as stopped at once, and the request runs behind. Otherwise it waits for the server, as
// before: what comes back then depends on what the agent has already read.
import { toast } from "sonner";
import type { ContentBlock } from "./types";
import { timedEscape } from "./escTiming";
import { replayLog, showStopped, untouchedTurn } from "./store/transcripts";

const inFlight = new Map<string, Promise<unknown>>();

export function quickStop(id: string): Promise<{ content: ContentBlock[] }> {
  // A second press while the first is still on its way: the first took everything back already
  if (inFlight.has(id)) return Promise.resolve({ content: [] });
  const plan = untouchedTurn(id);
  const req = timedEscape(id);
  const done = req.finally(() => inFlight.delete(id));
  inFlight.set(
    id,
    done.catch(() => {}),
  );
  if (!plan) return done;
  showStopped(id, plan.ids);
  done.then(
    (r) => {
      // The agent got to it before the stop did (it was rolled back only if nothing had happened): show the log as
      // the server has it. The words are in the composer too then; better twice than lost.
      if (!r.rolledBack) replayLog(id);
    },
    (e) => {
      replayLog(id);
      toast.error(e?.message ?? String(e));
    },
  );
  return Promise.resolve({ content: plan.content });
}

/** A message sent right after a stop goes after it, as the server expects (Send waits for a stop in progress). */
export function afterStop(id: string): Promise<unknown> {
  return inFlight.get(id) ?? Promise.resolve();
}
