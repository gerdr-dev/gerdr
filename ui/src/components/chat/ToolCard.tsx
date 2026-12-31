import { Component, useEffect, useState, type ReactNode } from "react";
import { Check, CircleHelp, ClipboardList, Info, Send, Undo2 } from "lucide-react";
import { ChoiceCard, ChoiceKicker, ChoiceList, ChoiceOther, ChoiceRow, ChoiceTitle, Markdown, type GPart, type ToolPart } from "@gerdr/chat";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "@/lib/api";
import { useCardType } from "@/lib/cards";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { CardSession, SecretFields, secretSummary, useSecretAnswer, type CardSecrets } from "@/components/chat/SecretFields";

/**
 * A tool call whose result asks to be seen: a Work tool (cmd/gerdr/workmcp.go) returns `{ gerdrCard: … }` when what
 * it did is something the user should notice in the chat, e.g. a step put on their board. The card replaces the
 * usual folded "called a tool" row, and looks like the chat's own question card (AskCard) with a yellow edge: it's
 * something waiting on the user. With tone "info" / "ok" (and no choices) it's a record instead: no yellow edge, no
 * default "要你做" kicker.
 *
 * `ref` names it, so a page can point the conversation at it (WorkPeek's jump). `choose` makes it answerable right
 * here: the pick runs `fn` of that Work project with `{ ...input, [field]: answer }`, the same call the page would
 * make. A pick waits UNDO_MS (or the card type's `undoMs`) before it's sent, with an undo: once sent, the agent is
 * already acting on it.
 * `multi`: options are ticked rather than sent on click, and a submit button sends the ticked ones (and anything
 * written under "other"), one per line.
 * `secrets`: password fields in place of the choices (SecretFields.tsx). Saved, `choose` runs with a summary of which
 * were filled in, never a value (or, for ones Gerdr holds already, that they may go to more places); without `choose` Gerdr tells the conversation itself.
 * `placeholder`: what the box asks for in this question ("What should change?") instead of the generic "something else".
 */
export type Card = {
  /** A card type a UI registered (lib/cards.ts): its component draws it; the fields below are the fallback. */
  type?: string;
  title: string;
  /** The small line above the title ("等你决定 · t23"). */
  kicker?: string;
  body?: string;
  tone?: "warn" | "info" | "ok";
  ref?: string;
  /** The panel whose tool made it (its project key), stamped by Gerdr: its type is looked up in that panel's cards. */
  panel?: string;
  choose?: {
    project: string;
    fn: string;
    input?: Record<string, unknown>;
    field: string;
    options: string[];
    other?: boolean;
    multi?: boolean;
    placeholder?: string;
  };
  secrets?: CardSecrets;
};

// 3s: long enough to catch a mis-tap, short enough that a deliberate pick doesn't sit waiting (6s felt slow). A panel
// can give its own (DefaultCard's undoMs, e.g. from its settings)
const UNDO_MS = 3000;

/**
 * The card in a finished tool call's result, if it has one. Only the tool's own result counts, i.e. its first content
 * block, never one marked as a Codex JS cell's printed output (agents/codex/codemode.go callContent): a code-mode cell
 * that calls a Work tool and prints its result would otherwise draw the card a second time, under the nested call's
 * own. Cells recorded before that mark still have the cell's code as their first block, so they're skipped too.
 */
export function cardOf(part: GPart | ToolPart): Card | undefined {
  if (part.type !== "dynamic-tool") return undefined;
  const p = part as ToolPart;
  if (p.state !== "output-available") return undefined;
  const c = p.toolMetadata?.content?.[0];
  if (!c || c.type !== "content" || c._meta?.gerdr?.cellOutput) return undefined;
  const text = c.content?.type === "text" ? c.content.text : undefined;
  if (!text || !text.includes("gerdrCard")) return undefined;
  try {
    const v = JSON.parse(text)?.gerdrCard;
    if (v && (typeof v.title === "string" || typeof v.type === "string")) return { title: "", ...v };
  } catch {
    // not JSON: an ordinary result
  }
  return undefined;
}

// Picks by card, outside the component: the chat is a virtual list, so a card scrolled away unmounts, and its pending
// pick must still go out (or stay undoable) when it comes back
type Pick = { v: string; at: number; ms: number; sent?: boolean; err?: string; timer?: ReturnType<typeof setTimeout> };
const picks = new Map<string, Pick>();

function send(key: string, card: Card, v: string, ms: number, onSent?: (v: string) => void) {
  const ch = card.choose!;
  const p: Pick = { v, at: Date.now(), ms };
  p.timer = setTimeout(() => {
    api.workRun(ch.fn, { ...ch.input, [ch.field]: v }, ch.project).then(
      () => (picks.set(key, { ...p, sent: true }), onSent?.(v)),
      (e) => picks.set(key, { ...p, err: String(e?.message ?? e) }),
    );
  }, ms);
  picks.set(key, p);
}

/** "3 秒" left to undo, re-rendered every second while a pick waits. */
function usePick(key: string) {
  const [, tick] = useState(0);
  const p = picks.get(key);
  const waiting = !!p && !p.sent && !p.err;
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [waiting]);
  return { p, rerender: () => tick((n) => n + 1) };
}

/** "label：what it costs" → the label, then the rest muted, like the question card's options. */
function split(o: string): [string, string] {
  const i = o.search(/[：:]/);
  return i > 0 && i < 40 ? [o.slice(0, i), o.slice(i + 1).trim()] : [o, ""];
}

/** A registered card type draws the card; the built-in card when there's none or it throws. */
export function ToolCard({ card, session }: { card: Card; session: string }) {
  const Custom = useCardType(card.type, card.panel);
  const fallback = <BuiltinCard card={card} />;
  return (
    <CardSession.Provider value={session}>
      {Custom ? (
        <CardBoundary key={card.type} fallback={fallback}>
          <Custom card={card as Card & Record<string, unknown>} session={session} />
        </CardBoundary>
      ) : (
        fallback
      )}
    </CardSession.Provider>
  );
}

/**
 * A card type that throws draws the built-in card, and tries its own again: after a while (backing off, so a card
 * that always throws doesn't spin) and on every hot update. It used to stay failed for good: one passing error (a
 * hot update midway, a state it didn't expect yet) left the card drawn as the built-in one — which looks the same
 * but lacks what the type adds, e.g. the Superagent card's ✕ — until the page was reloaded (2026-11-27).
 */
class CardBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  private fails = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private retry = () => {
    clearTimeout(this.timer);
    if (this.state.failed) this.setState({ failed: false });
  };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    console.error("[gerdr] card failed, drawing the built-in one", e);
    // Into gerdr.log too (once per card): the console of the window where it happened is usually gone by the time
    // someone asks why a card looked wrong
    if (!this.fails)
      (window as any).__GERDR_REPORT__?.("card", `card type failed, drawn as the built-in one: ${(e as Error)?.message ?? e}`, (e as Error)?.stack);
    clearTimeout(this.timer);
    this.timer = setTimeout(this.retry, Math.min(60_000, 2000 * 2 ** this.fails++));
  }
  componentDidMount() {
    window.addEventListener("gerdr:ui", this.retry);
  }
  componentWillUnmount() {
    clearTimeout(this.timer);
    window.removeEventListener("gerdr:ui", this.retry);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * How a card's question was settled outside it (its page, an earlier answer), told by the card type that wraps the
 * built-in card: drawn as answered — `value` picked (several: one per line), green, the choices closed — or, with
 * `dropped`, closed and grey. `note` is the line under the choices; `action` sits at its end (e.g. a button to change
 * the answer). A card without choices only changes colour: a line added under it would change its height.
 */
export type CardDone = { value?: string; dropped?: boolean; note?: ReactNode; action?: ReactNode };

/**
 * A kicker's words, then a wrapping card type's buttons at the line's right end. In the line's flow, so long words wrap
 * before them: laid over the card, they sat on the words of a kicker longer than 等你 (a panel's list naming the task
 * there, 2026-12-11: "这个按钮有点问题，重叠看不清"). Level with the first line and no taller than it, so the card keeps
 * its height when they go (an ✕ that goes once the question is answered).
 */
/** Tells a panel that BuiltinCard (core DefaultCard) takes `corner`: one written for an older Gerdr lays its buttons over the card. */
export const cardCorner = true;
/** Tells a panel that BuiltinCard takes `openCorner` (buttons gone as soon as the card is answered). */
export const cardOpenCorner = true;
/** Tells a panel that BuiltinCard draws `secrets` (password fields). */
export const cardSecrets = true;

function Kicker({ text, corner }: { text?: ReactNode; corner?: ReactNode }) {
  if (!corner) return <span>{text}</span>;
  return (
    <>
      <span className="min-w-0 flex-1">{text}</span>
      <span className="-my-1 -mr-1 flex shrink-0 items-center self-start">{corner}</span>
    </>
  );
}

/**
 * The built-in card (title, body, answerable choices with undo). core exports it as DefaultCard, for a card type to
 * wrap. Its height doesn't change with its state: open, sending, sent and settled (`done`) all draw the same rows,
 * the last one (the "other" box while open) turning into the status line — a card that shrank when answered moved
 * the chat under the reader's eyes. `corner`: the wrapping card type's own buttons (an ✕ to ignore, ↗ to open),
 * at the right end of the kicker's line — see Kicker.
 */
export function BuiltinCard(props: BuiltinCardProps) {
  return props.card.secrets ? <SecretCard {...props} /> : <ChoicesCard {...props} />;
}

/** A card asking for secrets: the built-in card's looks, its fields where the choices would be. */
function SecretCard(props: BuiltinCardProps) {
  const { card, done, onSent, sentNote } = props;
  const s = card.secrets!;
  const [answer, setAnswer] = useSecretAnswer(card);
  const settled = done ?? (answer && { note: sentNote ?? secretSummary(s, answer) });
  return (
    <ChoicesCard {...props} card={{ ...card, choose: undefined, tone: "warn" }} done={settled}>
      <SecretFields
        card={card}
        open={!settled}
        note={
          <>
            {done?.value ? `${done.value} · ` : ""}
            {settled?.note}
          </>
        }
        onSaved={async (a) => {
          const v = secretSummary(s, a);
          if (card.choose) await api.workRun(card.choose.fn, { ...card.choose.input, [card.choose.field]: v }, card.choose.project);
          setAnswer(a);
          onSent?.(v);
        }}
      />
    </ChoicesCard>
  );
}

type BuiltinCardProps = {
  card: Card;
  done?: CardDone;
  undoMs?: number;
  corner?: ReactNode;
  /** The pick went out (its run returned): for a wrapping card type to move on, even when the answer is the one it already had and its state shows no change */
  onSent?: (v: string) => void;
  /** The line under a pick made here until the card is settled (`done`), instead of the generic 已发送: the wrapping card
   * type knows what the answer leads to (held for other questions, handled), and a line that changed twice read wrong */
  sentNote?: ReactNode;
  /** Buttons in `corner`'s place only while the card can be answered (an ✕ to ignore it): gone on the click, not once
   * the wrapper's state comes back, which left the ✕ in the top line a beat after the rest of the card had answered */
  openCorner?: ReactNode;
  /** Buttons in `corner`'s place once it's answered (a pick made here, or `done`), the other half of `openCorner`: a
   * 改答案 taking 不改了's place on the click, not when the wrapper's state comes back */
  doneCorner?: ReactNode;
};

function ChoicesCard({ card, done, undoMs, corner, onSent, sentNote, openCorner, doneCorner, children }: BuiltinCardProps & { children?: ReactNode }) {
  const ms = undoMs != null && Number.isFinite(undoMs) && undoMs >= 0 ? undoMs : UNDO_MS;
  const key = card.ref ?? card.title;
  const { p, rerender } = usePick(key);
  const [own, setOwn] = useState("");
  const ch = card.choose;
  const waiting = p && !p.sent && !p.err;
  const left = waiting ? Math.max(0, Math.ceil((p.at + p.ms - Date.now()) / 1000)) : 0;
  const [ticked, setTicked] = useState<string[]>([]);
  const multi = !!ch?.multi;
  // Settled outside: wins over a pick made here that went out already (the outside now says the same, or newer)
  const settled = !!done && !waiting && !p?.err;
  const choose = (v: string) => {
    if (settled || (p && !p.err)) return;
    send(key, card, v, ms, onSent);
    rerender();
  };
  // A multiple choice: a click ticks; the submit button sends the ticked ones (in the options' order) plus what's written
  const tick = (o: string) => setTicked((x) => (x.includes(o) ? x.filter((y) => y !== o) : [...x, o]));
  const picked = [...(ch?.options.filter((o) => ticked.includes(o)) ?? []), ...(own.trim() ? [own.trim()] : [])];
  const submit = () => picked.length && choose(picked.join("\n"));
  // The answer given: the pick made here, else the one settled outside
  const answer = settled ? (done!.value ?? "") : (p?.v ?? "");
  const given = answer ? (multi ? answer.split("\n") : [answer]) : [];
  // What was answered beyond the options (written under "other"), shown in the status line
  const extra = given.filter((x) => !ch?.options.includes(x)).join("\n");
  // A multiple choice has a checkbox where a single one has its number, as the chat's own question card does: with
  // numbers on both, nothing told them apart until a click either ticked or sent (the user, 2026-12-31). Kept once
  // answered, so the card still says which kind it was.
  const box = (on: boolean) =>
    multi
      ? {
          badge: false,
          lead: (
            <Checkbox
              checked={on}
              className={cn(
                "pointer-events-none border-muted-foreground/60",
                ok
                  ? "data-[state=checked]:border-ok data-[state=checked]:bg-ok dark:data-[state=checked]:bg-ok"
                  : "data-[state=checked]:border-warn data-[state=checked]:bg-warn dark:data-[state=checked]:bg-warn",
              )}
              tabIndex={-1}
            />
          ),
        }
      : {};
  const undo = () => {
    if (p?.timer) clearTimeout(p.timer);
    picks.delete(key);
    rerender();
  };
  const open = !!ch && !settled && (!p || !!p.err);
  // No undo time: drawn answered at once, not yellow until its run returns (one change, not two)
  const ok = settled ? !done!.dropped : !!p?.sent || (!!waiting && p.ms === 0);
  const grey = settled && !!done!.dropped;
  // tone "info" / "ok" without choices: a record of what was done (a memory saved, a ticket approved), nothing to do
  // for the user, so no yellow edge and no "要你做". "warn" and no tone stay the to-do card.
  if (!ch && !done && (card.tone === "info" || card.tone === "ok"))
    return (
      <ChoiceCard className={cn("border-l-2", card.tone === "ok" ? "border-l-ok" : "border-l-border")}>
        {(card.kicker || corner || openCorner) && (
          <ChoiceKicker icon={card.tone === "ok" ? <Check className="size-3.5 text-ok" /> : <Info className="size-3.5 text-muted-foreground" />}>
            <Kicker
              text={card.kicker}
              corner={
                openCorner ? (
                  <>
                    {corner}
                    {openCorner}
                  </>
                ) : (
                  corner
                )
              }
            />
          </ChoiceKicker>
        )}
        <ChoiceTitle>{card.title}</ChoiceTitle>
        {/* gerdr-md: the chat's Markdown rules, above all its overflow-wrap. Without it a long path in the body had
            nowhere to break, ran out of the card and put the whole chat into sideways scroll on a phone (user report) */}
        {card.body && (
          <div className="gerdr-md mt-1 min-w-0 text-[1em] text-muted-foreground">
            <Markdown>{card.body}</Markdown>
          </div>
        )}
      </ChoiceCard>
    );
  // The last row: the "other" box while open, else where things stand. Same box, same height (ChoiceOther's padding)
  const row = "flex min-w-0 items-center gap-2 rounded-lg border border-transparent px-2.5 py-2 text-[1em] leading-normal";
  return (
    <ChoiceCard className={cn("border-l-2", ok ? "border-l-ok" : grey ? "border-l-muted-foreground/40" : "border-l-warn")}>
      <ChoiceKicker
        icon={
          ok ? (
            <Check className="size-3.5 text-ok" />
          ) : grey ? (
            <Undo2 className="size-3.5" />
          ) : ch ? (
            <CircleHelp className="size-3.5 text-warn" />
          ) : (
            <ClipboardList className="size-3.5 text-warn" />
          )
        }
      >
        <Kicker
          text={
            <>
              {card.kicker ?? (ch ? t("toolCard.decide") : t("toolCard.todo"))}
              {multi && ` · ${t("toolCard.multi")}`}
            </>
          }
          corner={
            (ch ? open : !settled) ? (
              openCorner ? (
                <>
                  {corner}
                  {openCorner}
                </>
              ) : (
                corner
              )
            ) : doneCorner ? (
              <>
                {corner}
                {doneCorner}
              </>
            ) : (
              corner
            )
          }
        />
      </ChoiceKicker>
      <ChoiceTitle className={cn(grey && "text-muted-foreground line-through")}>{card.title}</ChoiceTitle>
      {card.body && (
        <div className="gerdr-md mt-1 min-w-0 text-[1em] text-muted-foreground">
          <Markdown>{card.body}</Markdown>
        </div>
      )}
      {ch && (
        <ChoiceList className="mt-3">
          {ch.options.map((o, n) => {
            const [label, desc] = split(o);
            const on = given.length ? given.includes(o) : multi && ticked.includes(o);
            return (
              <ChoiceRow
                key={n}
                label={label}
                desc={desc}
                n={n}
                on={on}
                tone={ok ? "ok" : "warn"}
                {...box(on)}
                dim={!open && !on}
                disabled={!open}
                onClick={() => (multi ? tick(o) : choose(o))}
              />
            );
          })}
          {open ? (
            ch.other !== false ? (
              <div className="relative">
                <ChoiceOther
                  value={own}
                  onChange={(e) => setOwn(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" && own.trim()) multi ? submit() : choose(own.trim());
                  }}
                  placeholder={ch.placeholder || (ch.options.length ? t("toolCard.other") : t("toolCard.answer"))}
                  className={cn(!multi && own.trim() && "pr-20")}
                />
                {/* Enter was the only way to send it, and nothing said so. Laid over the box's end, so the card keeps its
                    height as it comes and goes; a multiple choice has its submit button below */}
                {!multi && own.trim() && (
                  <Button
                    size="sm"
                    className="absolute top-1/2 right-1.5 h-7 -translate-y-1/2 gap-1 px-2.5 text-[12px] has-[>svg]:px-2.5"
                    onClick={() => choose(own.trim())}
                  >
                    <Send className="size-3" />
                    {t("toolCard.send")}
                  </Button>
                )}
              </div>
            ) : (
              <div className={cn(row, "text-muted-foreground/70")}>{t("toolCard.pick")}</div>
            )
          ) : (
            <>
              {/* An answer written under "other" gets a row of its own, drawn like a picked option, where the box was;
                  the status row under it then holds only the note and its action. It shared the status row once, and
                  a long note (a held answer's questions left) squeezed it to one character per line (2026-12-04). */}
              {extra && (
                <ChoiceRow
                  label={<span className="whitespace-pre-wrap">{extra}</span>}
                  n={ch.options.length}
                  on
                  tone={ok ? "ok" : "warn"}
                  {...box(true)}
                  disabled
                />
              )}
              {/* Over an invisible copy of the "other" box, so the row is at least that box's height to the pixel: the
                  row's own padding matched it, but its 12px status text made a shorter line than the box's 1em one, and
                  the card shrank a few pixels when answered or ignored (2026-11-26) */}
              <div className="grid">
                <ChoiceOther aria-hidden tabIndex={-1} readOnly className="invisible col-start-1 row-start-1" />
                <div className={cn(row, "col-start-1 row-start-1")}>
                  {/* Wraps rather than truncates: a held answer's note links the questions left, and cut off they can't be read */}
                  <span className={cn("min-w-0 flex-1 text-[12px]", (waiting && p.ms > 0) || grey ? "text-muted-foreground" : "text-ok")}>
                    {/* No undo time (a question whose answer is only held, nothing sent yet): no countdown to show */}
                    {waiting && p.ms > 0 ? t("toolCard.sending", { n: left }) : settled ? done!.note : (sentNote ?? t("toolCard.sent"))}
                  </span>
                  {waiting && p.ms > 0 && (
                    <button className="shrink-0 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground" onClick={undo}>
                      <Undo2 className="mr-1 inline size-3" />
                      {t("toolCard.undo")}
                    </button>
                  )}
                  {settled && done!.action}
                </div>
              </div>
            </>
          )}
          {/* The chat's own small buttons' size (quick replies: h-7, 12px): Button's sm (h-8, 14px) stood out over the
              card's 12px lines, and in a side column looked as big as an option (the person, 2026-12-11: "按钮大了点，
              要缩小到适合") */}
          {multi && open && (
            <Button size="sm" className="h-7 gap-1 self-end px-2.5 text-[12px] has-[>svg]:px-2.5" disabled={!picked.length} onClick={submit}>
              <Check className="size-3" />
              {t("toolCard.submit", { n: picked.length })}
            </Button>
          )}
        </ChoiceList>
      )}
      {children}
      {p?.err && <div className="mt-3 text-[12px] text-bad">{p.err}</div>}
    </ChoiceCard>
  );
}
