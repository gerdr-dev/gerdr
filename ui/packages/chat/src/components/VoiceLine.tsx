import { AudioLines } from "lucide-react";
import { memo } from "react";
import { Message, MessageContent } from "../ai/message";
import { t } from "../i18n";
import type { GData } from "../transcript";
import { cn } from "../utils";

/**
 * One line said on a live voice call (hub/voice.go), drawn like the chat's own messages so a call reads as a
 * conversation: the person's in a bubble on the right, the voice assistant's as plain text on the left, each with the
 * waveform icon voice transcripts carry. A speaker's lines in a row stack like a person's messages in a row (the
 * touching corners smaller). Speech, so plain text with its line breaks, not Markdown. A line still being said
 * (partial) grows as the words come, a little faded until it's done, like live captions.
 */
export const VoiceLine = memo(function VoiceLine({ data, stackPrev, stackNext }: { data: GData["voice"]; stackPrev?: boolean; stackNext?: boolean }) {
  const icon = (
    <AudioLines
      role="img"
      aria-label={t("msg.voice")}
      className={cn("mt-[0.23em] size-[1em] shrink-0 opacity-80", data.role !== "user" && "text-muted-foreground")}
    />
  );
  const text = <div className={cn("min-w-0 whitespace-pre-wrap break-words", data.partial && "opacity-70")}>{data.text}</div>;
  if (data.role === "user")
    return (
      <Message from="user" className="gap-1">
        <div className="ml-auto flex min-w-0 max-w-[max(80%,280px)] justify-end">
          <MessageContent
            className={cn("break-words text-[1em] leading-[1.5]", stackPrev && "group-[.is-user]:rounded-tr-md", stackNext && "group-[.is-user]:rounded-br-md")}
          >
            <div className="flex items-start gap-2">
              {icon}
              {text}
            </div>
          </MessageContent>
        </div>
      </Message>
    );
  return (
    <Message from="assistant">
      <div className="flex max-w-[max(80%,280px)] min-w-0 items-start gap-2 text-[1em] leading-[1.5] text-foreground">
        {icon}
        {text}
      </div>
    </Message>
  );
});
