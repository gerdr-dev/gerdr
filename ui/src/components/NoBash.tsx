import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, hostOfId, type GitState } from "@/lib/api";
import { stepOver } from "@/lib/startPages";
import { set, useStore } from "@/lib/store";
import { t } from "@/lib/i18n";

/** Under which startOver keeps it: about this computer, not one panel. */
const HERE = "computer";

const GIT_WINDOWS = "https://git-scm.com/download/win";

/**
 * Windows without Git Bash: agents write bash, and in PowerShell it goes wrong in ways that look like the agent's
 * mistakes, so it is said here and not only in the diagnosis. What the backend's last check found; looked at again
 * when the person comes back to the window, which is after installing it. Closed once, it stays closed.
 * On the start page and above a conversation's composer (ChatHost.composerTop): a panel's conversations never pass
 * the start page.
 */
export function NoBash() {
  const missing = useStore((s) => s.doctor?.checks.some((c) => c.id === "tool:shell" && c.level === "warn"));
  const over = useStore((s) => s.config.startOver?.[HERE]?.includes("bash"));
  const known = useStore((s) => !!s.doctor);
  useEffect(() => {
    if (!known && !over)
      void api.doctor().then(
        (d) => d && set({ doctor: d }),
        () => {},
      );
  }, [known, over]);
  useEffect(() => {
    if (!missing || over) return;
    const look = () =>
      void api.doctorRun(false).then(
        (d) => set({ doctor: d }),
        () => {},
      );
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [missing, over]);
  const [git, setGit] = useState<GitState | null>(null);
  const busy = !!git?.stage;
  useEffect(() => {
    if (missing && !over) void api.git().then(setGit, () => {}); // one may be running already (another window)
  }, [missing, over]);
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(
      () =>
        void api.git().then(
          (g) => {
            setGit(g);
            if (!g.stage && !g.error)
              void api.doctorRun(false).then(
                (d) => set({ doctor: d }),
                () => {},
              );
          },
          () => {},
        ),
      1000,
    );
    return () => clearInterval(id);
  }, [busy]);
  if (!missing || over) return null;
  const how =
    git?.stage === "download"
      ? t("newSession.noBashDownload", { percent: Math.floor((100 * (git.done ?? 0)) / (git.total || 1)) })
      : git?.stage
        ? t("newSession.noBashUnpack")
        : git?.error || t("newSession.noBashHow");
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 rounded-xl border bg-card py-2 pr-2.5 pl-4">
      <Download className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 basis-52 text-[13px] leading-5">
        {t("newSession.noBash")}
        <span className="block text-[12px] text-muted-foreground">{how}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-[12px]" onClick={() => stepOver(HERE, "bash")}>
          {t("newSession.stepSkip")}
        </Button>
        <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-[12px]" asChild>
          <a href={GIT_WINDOWS} target="_blank" rel="noreferrer">
            {t("newSession.noBashOwn")}
          </a>
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 shrink-0 px-2 text-[12px]"
          disabled={busy}
          onClick={() =>
            void api.gitInstall().then(
              () => setGit({ supported: true, stage: "download" }),
              (e) => setGit({ supported: true, error: String(e?.message || e) }),
            )
          }
        >
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          {t("newSession.noBashGet")}
        </Button>
      </span>
    </div>
  );
}

/** The same above a conversation's composer. Not for a draft (the start page says it itself) nor another computer's. */
export function ChatNoBash({ sessionId }: { sessionId: string }) {
  const real = useStore((s) => !!s.sessions[sessionId]);
  if (!real || hostOfId(sessionId)) return null;
  return (
    <div className="mb-2">
      <NoBash />
    </div>
  );
}
