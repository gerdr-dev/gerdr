/**
 * @gerdr/core: what gerdr's page gives the UIs mounted into it.
 *
 * A project's Work UI isn't a frame: it is compiled into gerdr's own page (internal/uisite/mounts.go) and drawn as a
 * second React root, so `import … from "@gerdr/core"` in it is this file, the same module instances gerdr runs: one
 * connection, one session store, the real chat. Each mounted page gets its key as __GERDR_PROJECT__. A panel doesn't
 * reach into Code (no openInCode): the conversations it starts are its own, and come back to it (onShowSession).
 *
 * Keep it small and stable: every Work UI written against it breaks when it changes. The types the Work's agent sees
 * are internal/work/builtin/base/ui/src/gerdr-core.d.ts: change both together.
 */
export { SessionChat } from "./SessionChat";
// An agent's icon as Gerdr draws it (the person's own icon / colour for a role included), for a page's own rows
export { AgentIcon, StatusDot, dotStatus } from "@/components/AgentIcon";
export { FeedChat, type FeedEntry } from "./FeedChat";
// Code's own layout in the panel's place, with the panel's part at the top of its list (CodeView.tsx)
export {
  CodeView,
  CodeList,
  CodeRow,
  codeRowLoose,
  type CodeRowProps,
  useCodeRowDrop,
  useCodeRowMenu,
  codeSessionMenu,
  useCodeCloseFallback,
  type CodeMenuItem,
  showInCodeView,
  startInPane,
  jumpInCode,
  closeCodeDrawer,
  useCodePage,
  useCodePaneTag,
  type CodePaneTag,
  useCodeDirs,
  useCodeNoun,
  useCodeStart,
  useCodeHome,
  useCodeOrder,
  useCodeOverview,
  useCodeNumber,
  type CodeDir,
  newCodeTab,
  useCodeRows,
  useCodeSession,
  type CodeRowInfo,
} from "./CodeView";
// CodeView ready made for a panel of pages: its menu as the list, everything else in panes
export { PagesView, type PagesMenu } from "./PagesView";
export { useSession, useSessions, useUnread } from "./sessions";
// A conversation's waiting approval / question, answered in place (the inbox's buttons), here or on another computer
export { usePending, PendingActions } from "./pending";
export { onShowSession, onShowInboxItem } from "@/lib/panelRoute";
export { inboxItemShown } from "@/lib/inbox";
export { useDark } from "./theme";
// The interface's language on this device, for a panel's own texts (fixed for the page's life: a change reloads)
export { locale } from "@/lib/i18n";
// Text a panel stored as { key, vars } (its i18n/<locale>.json) as a sentence in this device's language
export { sayText } from "@/lib/texts";
export { askSecret } from "@/lib/workSecrets";
export { registerCard, type CardProps } from "@/lib/cards";
export { BuiltinCard as DefaultCard, cardCorner, cardOpenCorner, cardSecrets, type Card, type CardDone } from "@/components/chat/ToolCard";
export { toast } from "sonner";
export { usePortalContainer } from "./portal";
export { usePanelVisible, usePanelPane, usePaneFocused } from "./visible";
/** useCodeRowMenu / useCodePaneTag are asked about a panel's own pages too (`page`): such a page draws no title bar of its own. */
export const codePageRows = true;
export { useClosePane, useDragPage, useOpenPage, usePageTitle } from "./openPage";
export { PanelPart } from "./parts";
export { BotChats, BotGroup, BotGroups, openBotChat, useBotChats } from "./BotGroups";
export { Section, Tiles, Tile, Assistant, Browser, Stack, UnderList, RightColumn } from "./sections";
export { onPanelFiles, usePanelChange } from "./panelData";
export { usePhoneMenu, type PhoneMenuItem } from "./phoneMenu";
export { PhoneBar } from "./phoneBar";
export { useSearchItems, type SearchItem } from "./search";
// The chat's Markdown, so a panel draws what agents write the way the chat does: local images / videos (![](path))
// shown and played, paths opening in Gerdr, code blocks. Outside a conversation it uses Gerdr's chat host as is.
export { Markdown } from "@gerdr/chat";
// A person's words as the chat draws them in their bubble: Markdown with each line break kept
export { UserMarkdown } from "./UserMarkdown";
// Open a file on this computer in Gerdr's viewer, as a path clicked in the chat does: works from a phone or another
// browser too, where a file:// link opens nothing. For links a panel draws to what agents produced.
export { openPath } from "@/lib/actions/files";
export { ArtifactsFolder } from "./ArtifactsFolder";
// Gerdr's Markdown editor (the artifacts folder's), for a panel's own pages: the same editing everywhere
export { MarkdownEditor, type MarkdownEditorApi, type MarkdownEditorProps, type MarkdownLink, type EditorMenu, type EditorMenuItem } from "./MarkdownEditor";
// What the user has on screen, sent along with what they say to the panel's conversations (screen.ts)
export { useScreenContext, type ScreenContext } from "./screen";
export { SessionBrowser, useSessionBrowser } from "./SessionBrowser";
// The chat's "working" dots, for a page's own row saying something runs (a FeedChat's last line)
export { PixelLoader } from "@gerdr/chat";
export { DraftComposer, useDraftText, setDraftText } from "./DraftComposer";
export { useUserFiles, UserView } from "./userFiles";
// When something happened, written the one way every list writes it (16:53 / 昨天 / 12/11): panels use it too
export { when } from "@/lib/when";
