import { Markdown } from "@gerdr/chat";
import { userMd } from "@gerdr/chat/components/MessageView";

/**
 * A person's words as the chat draws them in their bubble: Markdown, with each line break kept as written. For a page
 * showing words that become a chat's message (the Superagent's to-do): with plain Markdown the lines ran together, and
 * the bubble grew the moment it was the chat's (the person, 2026-12-30).
 */
export function UserMarkdown({ children }: { children: string }) {
  return <Markdown>{userMd(children)}</Markdown>;
}
