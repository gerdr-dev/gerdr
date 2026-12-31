import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import type { Card } from "@/components/chat/ToolCard";

/**
 * The password fields of a card that asks for secrets (`gerdr secret ask`, a panel's ask): what's typed goes from
 * here straight to Gerdr (internal/secretbox), never into the chat, a panel's function or the agent, which hear only
 * the names. docs/dev/SECRETS.md
 */
export type CardSecrets = {
  /** The conversation that will use them. */
  session: string;
  /** Where they may go: hosts, "cmd:<program>". Shown to the person: it is what they agree to. */
  for: string[];
  /** `held`: Gerdr has it already, the person only agrees to `for` as well (`gerdr secret allow`): all fields or none. */
  fields: { name: string; label: string; optional?: boolean; held?: boolean }[];
};

const isAllow = (s: CardSecrets) => s.fields.every((f) => f.held);

export type SecretAnswer = { saved: string[]; empty: string[] };

/** The conversation a card is drawn in, as this page knows it: on another computer its id has the host in front. */
export const CardSession = createContext("");

// By card, outside the component: the chat is a virtual list, a card scrolled away unmounts. Only that it was saved;
// what was typed is gone with the component, on purpose
const saved = new Map<string, SecretAnswer>();

/** Whether a card was filled in: saved here, else asked of the server (the chat loaded again). A panel's card has its own state. */
export function useSecretAnswer(card: Card): [SecretAnswer | undefined, (a: SecretAnswer) => void] {
  const session = useContext(CardSession) || card.secrets?.session || "";
  const key = card.ref ?? "";
  const [, tick] = useState(0);
  const own = !!card.secrets && !card.choose;
  useEffect(() => {
    if (!own || !key || saved.has(key)) return;
    let alive = true;
    api.secretAnswer(session, key).then(
      (r) => r.answer && (saved.set(key, r.answer), alive && tick((n) => n + 1)),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [own, session, key]);
  return [saved.get(key), (a) => (saved.set(key, a), tick((n) => n + 1))];
}

/** "Saved: a, b; left empty: c", in the fields' own words. */
export function secretSummary(s: CardSecrets, a: SecretAnswer) {
  const names = (l: string[]) => l.map((n) => s.fields.find((f) => f.name === n)?.label ?? n).join(t("secretCard.comma"));
  if (isAllow(s)) return t("secretCard.allowed", { names: names(a.saved), where: where(s.for) });
  return t("secretCard.saved", { names: names(a.saved) }) + (a.empty.length ? t("secretCard.empty", { names: names(a.empty) }) : "");
}

const where = (uses: string[]) => uses.map((u) => (u.startsWith("cmd:") ? t("secretCard.cmd", { name: u.slice(4) }) : u)).join(t("secretCard.comma"));

export function SecretFields({
  card,
  open,
  note,
  onSaved,
}: {
  card: Card;
  open: boolean;
  /** The line in the button's place once settled */ note?: ReactNode;
  onSaved: (a: SecretAnswer) => Promise<void> | void;
}) {
  const s = card.secrets!;
  const session = useContext(CardSession) || s.session;
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const allow = isAllow(s);
  const ready = allow || (s.fields.every((f) => f.optional || values[f.name]?.trim()) && s.fields.some((f) => values[f.name]?.trim()));
  const save = async () => {
    if (!ready || busy || !open) return;
    setBusy(true);
    setErr("");
    try {
      const a = await api.saveSecrets(session, {
        ref: card.ref ?? "",
        for: s.for,
        values: allow ? [] : s.fields.map((f) => ({ name: f.name, value: values[f.name] ?? "" })),
        allow: allow ? s.fields.map((f) => f.name) : undefined,
        tell: !card.choose,
      });
      await onSaved(a);
      setValues({});
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mt-3 flex flex-col gap-2.5"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {/* settled: the line below says what was saved, empty boxes would look like nothing was */}
      {(open && !allow ? s.fields : []).map((f) => (
        <label key={f.name} className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] text-muted-foreground">
            {f.label}
            {f.optional && t("secretCard.optional")}
          </span>
          <input
            type="password"
            // not one of the person's sign-ins: keeps the browser from offering or saving a password here
            autoComplete="new-password"
            spellCheck={false}
            disabled={busy}
            value={values[f.name] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder={t("secretCard.paste")}
            className="w-full rounded-lg border bg-transparent px-2.5 py-2 text-[1em] outline-none placeholder:text-muted-foreground/70 focus:border-ring/60 max-md:text-[16px]"
          />
        </label>
      ))}
      <div className="flex min-h-7 items-center justify-between gap-3">
        <span className="min-w-0 flex-1 text-[12px] text-muted-foreground">
          {open ? t(allow ? "secretCard.also" : "secretCard.where", { where: where(s.for) }) : note}
        </span>
        {open && (
          <Button type="submit" size="sm" className="h-7 shrink-0 gap-1 px-2.5 text-[12px] has-[>svg]:px-2.5" disabled={!ready || busy}>
            <KeyRound className="size-3" />
            {t(allow ? "secretCard.agree" : "secretCard.save")}
          </Button>
        )}
      </div>
      {err && (
        <div role="alert" className="text-[12px] text-bad">
          {err}
        </div>
      )}
    </form>
  );
}
