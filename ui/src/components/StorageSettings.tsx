import { Database, Loader2, Pause, Pencil, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { askConfirm } from "@/lib/confirm";
import { t } from "@/lib/i18n";
import { fmtSize } from "@/lib/fmtSize";
import { usePanels } from "@/lib/panels";
import { useStore } from "@/lib/store";
import type { ObjectStorage, SyncInfo, SyncStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Settings → Storage (docs/dev/SYNC.md): the person's object storages, and everything that syncs with one. What a
 * panel syncs is turned on in the panel, which knows its folders; here it can be looked at, paused and hurried.
 */
export function StorageSettings({ open }: { open: boolean }) {
  const [info, setInfo] = useState<SyncInfo | null>(null);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState<Partial<ObjectStorage> | null>(null);
  const [testing, setTesting] = useState("");
  const rev = useStore((s) => s.syncRev);
  const load = useCallback(
    () =>
      api.syncInfo().then(
        (i) => (setInfo(i), setErr("")),
        (e: Error) => setErr(e.message),
      ),
    [],
  );
  useEffect(() => {
    if (open) void load();
  }, [open, rev, load]);

  const test = async (s: ObjectStorage) => {
    setTesting(s.id);
    await api.testStorage(s.id).then(
      () => toast.success(t("storage.works", { name: s.name })),
      (e: Error) => toast.error(e.message),
    );
    setTesting("");
  };
  const remove = async (s: ObjectStorage) => {
    if (
      !(await askConfirm({
        title: t("storage.removeTitle", { name: s.name }),
        description: t("storage.removeBody"),
        action: t("storage.remove"),
        destructive: true,
      }))
    )
      return;
    await api.removeStorage(s.id).catch((e: Error) => toast.error(e.message));
    void load();
  };

  return (
    <div className="min-w-0 space-y-6">
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[13px] font-medium">{t("storage.storages")}</div>
          <Button size="sm" onClick={() => setEditing({})}>
            <Plus className="size-3.5" />
            {t("storage.add")}
          </Button>
        </div>
        <div className="text-[12px] text-muted-foreground">{t("storage.hint")}</div>
        {err && <div className="text-[12px] text-bad">{err}</div>}
        {info && !info.storages.length && <div className="rounded-md border px-3 py-2 text-[12px] text-muted-foreground">{t("storage.none")}</div>}
        {!!info?.storages.length && (
          <div className="divide-y rounded-md border">
            {info.storages.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
                <Database className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1 max-md:basis-[calc(100%-1.5rem)]">
                  <div className="truncate text-[13px]">{s.name}</div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground" title={where(s)}>
                    {where(s)}
                  </div>
                </div>
                <Button size="sm" variant="ghost" disabled={testing === s.id} onClick={() => void test(s)}>
                  {testing === s.id ? t("storage.testing") : t("storage.test")}
                </Button>
                <Button size="sm" variant="ghost" title={t("storage.edit")} onClick={() => setEditing(s)}>
                  <Pencil className="size-3.5" />
                </Button>
                <Button size="sm" variant="ghost" title={t("storage.remove")} onClick={() => void remove(s)}>
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {info && (info.storages.length > 0 || info.syncs.length > 0) && (
        <section className="space-y-3">
          <div className="text-[13px] font-medium">{t("storage.syncs")}</div>
          {info.syncs.length ? (
            <div className="divide-y rounded-md border">
              {info.syncs.map((s) => (
                <SyncRow key={s.id} s={s} storage={info.storages.find((x) => x.id === s.storage)?.name ?? s.storage} onDone={load} />
              ))}
            </div>
          ) : (
            <div className="rounded-md border px-3 py-2 text-[12px] text-muted-foreground">{t("storage.syncsNone")}</div>
          )}
        </section>
      )}
      {editing && <StorageDialog was={editing} onClose={() => setEditing(null)} onSaved={load} />}
    </div>
  );
}

const where = (s: ObjectStorage) => `${s.endpoint}/${s.bucket}${s.prefix ? `/${s.prefix}` : ""}`;

function SyncRow({ s, storage, onDone }: { s: SyncStatus; storage: string; onDone: () => Promise<void> }) {
  const { panels } = usePanels(s.panel?.split("/")[0] ?? "");
  const panel = panels.find((p) => p.key === s.panel);
  const held = Object.values(s.held ?? {}).reduce((a, b) => a + b, 0);
  const failed = Object.keys(s.failed ?? {}).length;
  const facts = [
    s.up > 0 && t("storage.up", { n: s.up, size: fmtSize(s.upBytes) }),
    s.down > 0 && t("storage.down", { n: s.down, size: fmtSize(s.downBytes) }),
    !s.up && !s.down && t("storage.files", { n: s.files, size: fmtSize(s.bytes) }),
  ].filter(Boolean);
  const asks = [
    s.state === "error" && s.error,
    s.conflicts.length > 0 && t("storage.conflicts", { n: s.conflicts.length }),
    held > 0 && t("storage.held", { n: held }),
    failed > 0 && t("storage.failed", { n: failed }),
    s.missing.length > 0 && t("storage.missing", { names: s.missing.join(", ") }),
  ].filter(Boolean);
  const act = (op: string) => void api.syncOp({ op, id: s.id }).then(onDone, (e: Error) => toast.error(e.message));
  return (
    <div className="flex items-center gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
          <span className="truncate">{panel?.title || s.id}</span>
          <span className={cn("shrink-0 text-[11px]", s.state === "error" ? "text-bad" : "text-muted-foreground")}>{t(`storage.state.${s.state}`)}</span>
        </div>
        <div className="truncate text-[11px] text-muted-foreground">{[`${storage} / ${s.name}`, ...facts].join(" · ")}</div>
        {asks.length > 0 && <div className="text-[11px] break-words text-warn">{asks.join(" · ")}</div>}
      </div>
      {s.state !== "paused" && (
        <Button size="sm" variant="ghost" title={t("storage.now")} onClick={() => act("now")}>
          <RefreshCw className={cn("size-3.5", s.state === "syncing" && "animate-spin")} />
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        title={s.state === "paused" ? t("storage.resume") : t("storage.pause")}
        onClick={() => act(s.state === "paused" ? "resume" : "pause")}
      >
        {s.state === "paused" ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
      </Button>
    </div>
  );
}

// What differs between them, filled in when picked; the endpoint only while the person hasn't typed their own
const KINDS = {
  minio: { endpoint: "http://127.0.0.1:9000", region: "", virtualHost: false },
  r2: { endpoint: "https://<account>.r2.cloudflarestorage.com", region: "auto", virtualHost: false },
  aws: { endpoint: "https://s3.<region>.amazonaws.com", region: "us-east-1", virtualHost: true },
  other: { endpoint: "https://", region: "", virtualHost: true },
} as const;
type Kind = keyof typeof KINDS;

function StorageDialog({ was, onClose, onSaved }: { was: Partial<ObjectStorage>; onClose: () => void; onSaved: () => Promise<void> }) {
  const [kind, setKind] = useState<Kind>("minio");
  const [s, setS] = useState({
    name: was.name ?? "",
    endpoint: was.endpoint ?? "",
    region: was.region ?? "",
    bucket: was.bucket ?? "",
    prefix: was.prefix ?? "",
    accessKey: was.accessKey ?? "",
    virtualHost: !!was.virtualHost,
    secret: "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pick = (k: Kind) => {
    setKind(k);
    setS((x) => ({ ...x, region: KINDS[k].region, virtualHost: KINDS[k].virtualHost }));
  };
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      await api.putStorage({ ...s, id: was.id });
      toast.success(t("storage.saved"));
      await onSaved();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const field = (key: "name" | "endpoint" | "region" | "bucket" | "prefix" | "accessKey" | "secret", label: string, placeholder?: string) => (
    <label className="block min-w-0 space-y-1">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      <Input
        value={s[key]}
        type={key === "secret" ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        onChange={(e) => setS((x) => ({ ...x, [key]: e.target.value }))}
      />
    </label>
  );
  const ready = s.endpoint.trim() && s.bucket.trim() && s.accessKey.trim() && (s.secret || was.id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{was.id ? t("storage.editTitle") : t("storage.add")}</DialogTitle>
          <DialogDescription className="text-[12px]">{t("storage.saveHint")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) void save();
          }}
        >
          {!was.id && (
            <Tabs value={kind} onValueChange={(k) => pick(k as Kind)}>
              <TabsList className="w-full">
                {(Object.keys(KINDS) as Kind[]).map((k) => (
                  <TabsTrigger key={k} value={k}>
                    {t(`storage.kind.${k}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          {field("endpoint", t("storage.endpoint"), KINDS[kind].endpoint)}
          <div className="grid grid-cols-2 gap-3">
            {field("bucket", t("storage.bucket"))}
            {field("region", t("storage.region"), "us-east-1")}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {field("accessKey", "Access Key")}
            {field("secret", "Secret Key", was.id ? t("storage.secretKeep") : undefined)}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {field("name", t("storage.name"), t("storage.namePh"))}
            {field("prefix", t("storage.prefix"), t("storage.prefixPh"))}
          </div>
          {(was.id || kind === "other") && (
            <label className="flex items-center justify-between gap-4">
              <span>
                <span className="block text-[13px]">{t("storage.virtualHost")}</span>
                <span className="block text-[12px] text-muted-foreground">{t("storage.virtualHostHint")}</span>
              </span>
              <Switch checked={s.virtualHost} onCheckedChange={(v) => setS((x) => ({ ...x, virtualHost: v }))} />
            </label>
          )}
          {err && <div className="text-[12px] break-words text-bad">{err}</div>}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={!ready || busy}>
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {busy ? t("storage.testing") : t("storage.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
