import { X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { MountRoot, PanelAssistant } from "@/components/WorkView";
import { Button } from "@/components/ui/button";
import { SessionChat } from "@/core/SessionChat";
import { openInCode } from "@/core/sessions";
import { placeActivated } from "@/core/screen";
import { setPanelPaneShown, type PanelPlace } from "@/core/visible";
import { setPanelAssistant, setPanelViewPath } from "@/lib/actions";
import { t } from "@/lib/i18n";
import { allLeaves, setPane, type PaneLeaf } from "@/lib/layout";
import { panelMessagePane, panelPaneOn } from "@/lib/panelMessages";
import { usePhone } from "@/lib/phone";
import { set, setLayout, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { askWorkAgent } from "@/lib/work";
import { openBeside, useAssistantBeside } from "@/lib/compose";
import { askSecret } from "@/lib/workSecrets";

// A panel's page drawn somewhere other than its own whole screen: in a pane on the right (PaneLeaf.panel) or inside
// another page or a section (core PanelPart / Section). The 内容 panel's articles beside the Superagent's
// tasks, without switching the whole screen to it (the person, 2026-12-08). The page is the same React root its own
// page is (WorkView's MountRoot), told where it is (core usePanelPane) so it can lay out by its width; what its own page
// does for its bridge's messages (openChat, ask…) is done here, for this place.

const toPage = (m: unknown) => window.postMessage(m, location.origin);

/**
 * Panel `panel`'s page at `path` in place `place` (`id`: the pane's or the block's). onScreen: in sight now (its tab in
 * front with Code's panes on screen; a section, while its screen is). onChat: a conversation its bridge asked to
 * show (undefined: hide it), "open" for one of its own agent's (openChat, ask), "show" for any other (showSession);
 * onPath: its router moved.
 */
export function PanelPage({
  panel: key,
  id,
  place,
  path,
  onScreen,
  onChat,
  onPath,
  keep,
  from,
  inList,
  focused,
}: {
  panel: string;
  id: string;
  place: PanelPlace["place"];
  /** drawn in a screen piece: what the panes it opens came from (PanelPlace.from) */
  from?: string;
  /** drawn in the list's box (PanelPlace.inList) */
  inList?: boolean;
  /** the pane it is in has the keyboard (PanelPlace.focused) */
  focused?: boolean;
  path?: string;
  onScreen: boolean;
  onChat: (session: string | undefined, how?: "open" | "show") => void;
  onPath: (path: string, replace?: boolean) => void;
  /** false: not kept when it unmounts (WorkView MountRoot) */
  keep?: boolean;
}) {
  const chat = useRef(onChat);
  chat.current = onChat;
  // While on screen: the panel counts as shown (core usePanelVisible: it polls), and its messages come here
  useEffect(() => {
    if (!onScreen) return;
    setPanelPaneShown(key, id, true);
    panelPaneOn(key, id, true);
    return () => {
      setPanelPaneShown(key, id, false);
      panelPaneOn(key, id, false);
    };
  }, [key, id, onScreen]);
  useEffect(() => {
    if (focused) placeActivated(key, id);
  }, [key, id, focused]);

  useEffect(() => {
    if (!onScreen) return;
    const f = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== window) return;
      const m = e.data ?? {};
      if (panelMessagePane(m) !== id) return;
      if ((m.type === "gerdr:openChat" || m.type === "gerdr:showSession") && typeof m.session === "string")
        chat.current(m.session, m.type === "gerdr:openChat" ? "open" : "show");
      else if (m.type === "gerdr:hideSession") chat.current(undefined);
      // A conversation a local function started lives in Code, as from the panel's own page
      else if (m.type === "gerdr:openSession" && typeof m.session === "string") openInCode(m.session);
      else if (m.type === "gerdr:ask" && typeof m.text === "string") {
        const rid = m.id;
        askWorkAgent(m.text, key).then(
          (session) => {
            if (rid != null) toPage({ type: "gerdr:asked", id: rid, session });
            chat.current(session, "open");
          },
          (err) => {
            const error = err.message ?? String(err);
            if (rid != null) toPage({ type: "gerdr:asked", id: rid, error });
            else toast.error(error);
          },
        );
      } else if (m.type === "gerdr:settings") set({ dialog: { kind: "settings", tab: typeof m.tab === "string" ? m.tab : undefined } });
      else if (m.type === "gerdr:secret" && typeof m.name === "string") {
        const rid = m.id;
        askSecret(m.name, { label: typeof m.label === "string" ? m.label : "", note: typeof m.note === "string" ? m.note : "" }).then(
          (saved) => toPage({ type: "gerdr:secretDone", id: rid, saved }),
          (e) => toPage({ type: "gerdr:secretDone", id: rid, saved: false, error: e.message }),
        );
      }
    };
    window.addEventListener("message", f);
    return () => window.removeEventListener("message", f);
  }, [key, id, onScreen]);

  const where = useMemo(
    () => ({ id, place, ...(from ? { from } : {}), ...(inList ? { inList } : {}), ...(focused ? { focused } : {}) }),
    [id, place, from, inList, focused],
  );
  return <MountRoot project={key} pane={where} path={path} onNavigate={onPath} keep={keep} />;
}

/** A pane's content under its title bar (Panes.tsx PanelPaneView): the page, and the conversation it asked for beside it. */
export function PanelPaneBody({ pane, onScreen, focused }: { pane: PaneLeaf; onScreen: boolean; focused?: boolean }) {
  const v = pane.panel!;
  const id = pane.id;
  // The screen's right column has this panel's agent: the conversations its page opens go there
  const beside = useAssistantBeside(v.key);
  // A pane is a page: the panel's agent is a block of the right column, not part of it (the person, 2026-12-22, of the
  // robot button its bar had: "面板自己不应该有 agent 才对"). Only a phone, with no column, shows it over the page, from
  // its chip in the drawer (openAssistant); one saved in a layout from before is not drawn
  const assistant = usePhone() && v.assistant;
  return (
    // A narrow pane (a split beside another) has no room for both: the conversation then takes the whole pane, over the
    // page, until its × (a page squeezed to a strip beside it showed nothing either)
    <div className="@container flex size-full min-h-0">
      <div className={cn("min-w-0 flex-1", (v.chat || assistant) && "@max-[560px]:hidden")}>
        <PanelPage
          panel={v.key}
          id={id}
          place="pane"
          path={v.path}
          onScreen={onScreen}
          focused={focused}
          onChat={(s, how) => (beside && s && how === "open" ? openBeside(s, v.key) : showChat(id, s))}
          onPath={(p, replace) => setPanelViewPath(id, p, replace)}
        />
      </div>
      {v.chat ? (
        <PaneChat pane={id} session={v.chat} />
      ) : (
        assistant && (
          <div className={COLUMN}>
            <PanelAssistant project={v.key} onHide={() => setPanelAssistant(id, false)} />
          </div>
        )
      )}
    </div>
  );
}

/**
 * The conversation the page asked to show, in a column on the pane's right (its own page's panel agent column). core's
 * SessionChat, as a panel's page shows one: it also has the conversation streamed (store mountWatch), which a pane's
 * own ChatView doesn't (sync watches the session panes on screen, and this isn't one: it stayed on "loading").
 */
/** The column beside a pane's page: a conversation, or the panel's assistant. Under 560px it covers the page. */
const COLUMN = "flex w-[min(440px,45%)] min-w-[280px] shrink-0 flex-col border-l @max-[560px]:w-full @max-[560px]:border-l-0";

function PaneChat({ pane, session: sid }: { pane: string; session: string }) {
  const title = useStore((s) => s.sessions[sid]?.title);
  return (
    <div className={COLUMN}>
      <div className="flex h-8 shrink-0 items-center gap-1 border-b pr-1 pl-3 text-[12px]">
        <span className="min-w-0 flex-1 truncate font-medium">{title || t("panelPane.chat")}</span>
        <Button variant="ghost" size="icon" className="size-6 shrink-0" title={t("panelPane.hideChat")} onClick={() => showChat(pane, undefined)}>
          <X className="size-3.5" />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <SessionChat id={sid} />
      </div>
    </div>
  );
}

function showChat(pane: string, chat: string | undefined) {
  setLayout((l) => {
    const p = allLeaves(l).find((x) => x.pane.id === pane)?.pane.panel;
    if (!p || p.chat === chat) return l;
    const { chat: _, ...rest } = p;
    return setPane(l, pane, { panel: chat ? { ...rest, chat } : rest });
  });
}
