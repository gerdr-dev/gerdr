import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { MCPEditor } from "./ExtSettings";
import { askConfirm } from "@/lib/confirm";
import { t } from "@/lib/i18n";
import type { MCPServer } from "@/lib/types";

/**
 * A layer's own MCP servers (a project's: config.json projects.<id>.mcp; a bot's: its layer.json). Global → project →
 * bot, each with the same two things (the person, 2026-12-11): servers of its own, given to its sessions only whatever
 * the MCP source or the agent says, and what it switches off of the layers above (the off tab). On while they are in
 * the list: removing one is how it goes. `onChange` saves.
 */
export function LayerMCP({
  list,
  onChange,
  intro,
  shipped,
  shippedOff,
  onShipped,
}: {
  list: MCPServer[];
  onChange: (l: MCPServer[]) => Promise<void> | void;
  intro: string;
  /** A bot's: what its panel ships for it (bots/<id>/mcp.json), switched off by name, replaced by one of the same name above */
  shipped?: MCPServer[];
  shippedOff?: string[];
  onShipped?: (name: string, on: boolean) => void;
}) {
  const [edit, setEdit] = useState<{ server: MCPServer; at: number } | null>(null);
  if (edit)
    return (
      <MCPEditor
        server={edit.server}
        taken={(n) => list.some((m, i) => m.name === n && i !== edit.at)}
        onCancel={() => setEdit(null)}
        onSave={async (m) => {
          const next = [...list];
          if (edit.at < 0) next.push({ ...m, enabled: true });
          else next[edit.at] = { ...m, enabled: true };
          await onChange(next);
          setEdit(null);
        }}
      />
    );
  const remove = async (i: number) => {
    const ok = await askConfirm({ title: t("layerMcp.deleteTitle", { name: list[i].name }), action: t("common.delete"), destructive: true });
    if (ok) await onChange(list.filter((_, j) => j !== i));
  };
  return (
    <div className="min-w-0 space-y-2 text-[13px]">
      <div className="flex items-start gap-2">
        <div className="flex-1 text-[12px] text-muted-foreground">{intro}</div>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0 text-[12px]"
          onClick={() => setEdit({ server: { name: "", type: "stdio", enabled: true }, at: -1 })}
        >
          <Plus className="size-3.5" /> {t("extSettings.new")}
        </Button>
      </div>
      {list.length === 0 ? (
        <div className="rounded-md border border-dashed px-3 py-6 text-center text-[12px] text-muted-foreground">{t("layerMcp.empty")}</div>
      ) : (
        <div className="divide-y rounded-md border">
          {list.map((m, i) => (
            <div key={m.name} className="flex items-center gap-2.5 px-3 py-2">
              <button className="min-w-0 flex-1 text-left" onClick={() => setEdit({ server: m, at: i })}>
                <div className="truncate">{m.name}</div>
                <div className="truncate font-mono text-[11px] text-muted-foreground">{m.url || [m.command, ...(m.args ?? [])].join(" ")}</div>
              </button>
              <Button size="icon" variant="ghost" className="size-7" title={t("common.edit")} onClick={() => setEdit({ server: m, at: i })}>
                <Pencil className="size-3.5" />
              </Button>
              <Button size="icon" variant="ghost" className="size-7 hover:text-bad" title={t("common.delete")} onClick={() => void remove(i)}>
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}
      {!!shipped?.length && (
        <>
          <div className="pt-2 text-[12px] text-muted-foreground">{t("layerMcp.shipped")}</div>
          <div className="divide-y rounded-md border">
            {shipped.map((m) => {
              const mine = list.some((o) => o.name === m.name);
              return (
                <div key={m.name} className="flex items-center gap-2.5 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{m.name}</div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {mine ? t("layerMcp.shippedReplaced") : m.url || [m.command, ...(m.args ?? [])].join(" ")}
                    </div>
                  </div>
                  <Switch checked={!mine && !shippedOff?.includes(m.name)} disabled={mine} onCheckedChange={(on) => onShipped?.(m.name, on)} />
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
