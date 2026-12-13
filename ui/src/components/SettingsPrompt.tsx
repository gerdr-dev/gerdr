import { Check, Copy, Sparkles } from "lucide-react";
import { t } from "@/lib/i18n";
import { useCopied } from "@/lib/useCopied";
import { Button } from "./ui/button";

export function SettingsPrompt({ text, editing = false }: { text: string; editing?: boolean }) {
  const [copied, copy] = useCopied();
  const label = t(copied ? "common.copied" : "settingsPrompt.copy");
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/50 py-2 pr-1.5 pl-3 text-xs">
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-1.5 font-medium">
          <Sparkles className="size-3.5" />
          {t(editing ? "settingsPrompt.edit" : "settingsPrompt.create")}
        </div>
        <p className="select-text leading-relaxed break-words text-muted-foreground">{text}</p>
      </div>
      <Button type="button" size="icon" variant="ghost" className="size-8 shrink-0" title={label} aria-label={label} onClick={() => copy(text)}>
        {copied ? <Check className="size-4 text-ok" /> : <Copy className="size-4" />}
      </Button>
    </div>
  );
}
