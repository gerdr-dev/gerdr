import { edition } from "@/lib/edition";
import { useSimple } from "@/lib/simple";
import { PanelSettings } from "./PanelSettings";
import {
  Activity,
  Bell,
  BookOpen,
  Bot,
  Brain,
  Blocks,
  CircleArrowUp,
  Database,
  ExternalLink,
  FlaskConical,
  Globe,
  Keyboard,
  LayoutDashboard,
  Loader2,
  Plug,
  Puzzle,
  RadioTower,
  Search,
  Settings2,
  Sparkles,
  type LucideIcon,
  X,
} from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { lightboxOpen } from "@/components/Lightbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { androidCan, isApp, isIOSApp } from "@/lib/android";
import { api } from "@/lib/api";
import { usePhone } from "@/lib/phone";
import { pageX, useSwipePager } from "@/lib/swipePager";
import { closeDialog, fontSizeOf, set, setConfig, setFontSize, setPref, useStore, type Theme } from "@/lib/store";
import { cn } from "@/lib/utils";
import { LoaderSelect } from "./LoaderSelect";
import { languagePref, locale, setLanguage, t, type LanguagePref } from "@/lib/i18n";
import type { MessageKey } from "@/lib/messages";
import { AddonSettings } from "./AddonSettings";
import { AgentSettings } from "./AgentSettings";
import { AndroidSettings, PhoneNotify } from "./AndroidSettings";
import { AwakeSetting } from "./AwakeSetting";
import { BrowserSettings } from "./BrowserSettings";
import { DoctorPanel } from "./DoctorPanel";
import { MCPSettings, SkillSettings } from "./ExtSettings";
import { KeySettings } from "./KeySettings";
import { MemorySettings } from "./MemorySettings";
import { AgentPluginSettings } from "./AgentPlugins";
import { RemoteSettings } from "./RemoteSettings";
import { ResourceStats } from "./ResourceStats";
import { StorageSettings } from "./StorageSettings";
import { ServiceSetting } from "./ServiceSetting";
import { AgentRestartSetting, RestartSetting } from "./RestartSetting";
import { UIUpgradeSetting } from "./UIUpgradeSetting";
import { UpdateSetting } from "./UpdateSetting";

// The pages, grouped down the left column. Was a row of tabs across the top with the Agent page's own row of four
// under it; at ten pages the row no longer fit and General had grown to several screens (user asked for a layout that
// scales: a sidebar of groups, like Linear / Discord / macOS System Settings).
type Page =
  | "general"
  | "notify"
  | "keys"
  | "roles"
  | "skills"
  | "mcp"
  | "memory"
  | "agentPlugins"
  | "panels"
  | "browser"
  | "storage"
  | "addons"
  | "remote"
  | "update"
  | "resources"
  | "labs";

const NAV: { group?: MessageKey; items: { id: Page; icon: LucideIcon; label: () => string }[] }[] = [
  {
    items: [
      { id: "general", icon: Settings2, label: () => t("settings.tab.general") },
      { id: "notify", icon: Bell, label: () => t("settings.notify") },
      { id: "keys", icon: Keyboard, label: () => t("settings.tab.keys") },
    ],
  },
  {
    group: "settings.group.agent",
    items: [
      { id: "roles", icon: Bot, label: () => t("settings.agent.roles") },
      { id: "skills", icon: Sparkles, label: () => "Skill" },
      { id: "mcp", icon: Plug, label: () => "MCP" },
      { id: "memory", icon: Brain, label: () => t("settings.agent.memory") },
      { id: "agentPlugins", icon: Blocks, label: () => t("agentPlugins.title") },
    ],
  },
  {
    group: "settings.group.workspace",
    items: [
      { id: "panels", icon: LayoutDashboard, label: () => t("panelSettings.tab") },
      { id: "browser", icon: Globe, label: () => t("settings.tab.browser") },
      { id: "storage", icon: Database, label: () => t("storage.tab") },
      { id: "addons", icon: Puzzle, label: () => t("settings.tab.addons") },
    ],
  },
  {
    group: "settings.group.connect",
    items: [{ id: "remote", icon: RadioTower, label: () => t("settings.tab.remote") }],
  },
  {
    group: "settings.group.system",
    items: [
      { id: "update", icon: CircleArrowUp, label: () => t("settings.versions") },
      { id: "resources", icon: Activity, label: () => t("settings.tab.resources") },
      { id: "labs", icon: FlaskConical, label: () => t("settings.tab.labs") },
    ],
  },
];
const ITEMS = NAV.flatMap((g) => g.items);
// The pages in the sidebar's order: on a phone the tab row's order, and a sideways swipe goes to the next / previous one
const ALL = ITEMS.map((i) => i.id);
// The ones shown, in an edition's simple interface (lib/simple.ts); every page still opens from where something sends
// people to it
const Pages = createContext(ALL);
const itemOf = (p: Page) => ITEMS.find((i) => i.id === p)!;

// Where an opener's tab lands (store dialog.tab: the rail, the inbox's 设置, a panel's openSettings, ?settings=remote).
// The old names stay valid: "agents" was the page holding roles / Skill / MCP / memory, "inbox" a section of General.
// "store" is Add-ons opened on its Store tab (a panel pointing people at add-ons to install).
const ALIAS: Record<string, Page> = { agents: "roles", inbox: "notify", store: "addons" };
const pageOf = (tab: string): Page => ALIAS[tab] ?? (ITEMS.some((i) => i.id === tab) ? (tab as Page) : "general");

// What the search finds besides page names: the rows drawn here, by their label and hint. Pages drawn by their own
// components (Remote, Add-ons…) are found by name. A row is jumped to by its label (Row's data-setting).
// prettier-ignore
const INDEX: [Page, MessageKey, MessageKey?][] = [
  ["general", "settings.language", "settings.language.hint"],
  ["general", "settings.theme"],
  ["general", "settings.fontSize"],
  ["general", "settings.loader", "settings.loader.hint"],
  ["general", "settings.sendKey", "settings.sendKey.hint"],
  ["general", "settings.defaultAgent", "settings.defaultAgent.hint"],
  ["general", "settings.expandEdits", "settings.expandEdits.hint"],
  ["general", "settings.autoSendShell", "settings.autoSendShell.hint"],
  ["general", "settings.confirmLinks", "settings.confirmLinks.hint"],
  ["general", "settings.keepTabs", "settings.keepTabs.hint"],
  ["general", "settings.import.herdr", "settings.import.herdr.hint"],
  ["general", "settings.import.claudeDesktop", "settings.import.claudeDesktop.hint"],
  isApp() ? ["notify", "androidSettings.notify"] : ["notify", "settings.notify.system", "settings.notify.system.hint"],
  ["notify", "settings.notify.done", "settings.notify.done.hint"],
  ["notify", "settings.inbox.permission", "settings.inbox.permission.hint"],
  ["notify", "settings.inbox.ask", "settings.inbox.ask.hint"],
  ["notify", "settings.inbox.error", "settings.inbox.error.hint"],
  ["notify", "settings.inbox.battery", "settings.inbox.battery.hint"],
  ["skills", "settings.skillUpdates", "settings.skillUpdates.hint"],
  ["remote", "settings.labs.keepAwake", "settings.labs.keepAwake.hint"],
  ["labs", "settings.labs.oldStartPage", "settings.labs.oldStartPage.hint"],
  ["labs", "settings.labs.virtualList", "settings.labs.virtualList.hint"],
  ["labs", "settings.labs.readFromTop", "settings.labs.readFromTop.hint"],
  ["labs", "settings.labs.copyOnSelect", "settings.labs.copyOnSelect.hint"],
  ["labs", "settings.labs.prodReact", "settings.labs.prodReact.hint"],
];

type Hit = { page: Page; label?: string };

function search(q: string, shown: Page[]): Hit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (...texts: string[]) => {
    const all = texts.join(" ").toLowerCase();
    return words.every((w) => all.includes(w));
  };
  const pages: Hit[] = ITEMS.filter((i) => has(i.label(), i.id)).map((i) => ({ page: i.id }));
  // An iPhone App without notifications doesn't have the row
  const here = (l: MessageKey) => l !== "androidSettings.notify" || !isIOSApp() || androidCan("notify");
  const rows: Hit[] = INDEX.filter(([, l, h]) => here(l) && has(t(l), h ? t(h) : "")).map(([page, l]) => ({ page, label: t(l) }));
  return [...pages, ...rows].filter((h) => shown.includes(h.page));
}

// Settings (prefix+s / ⌘,). A large dialog: groups of pages down the left with a search over them, the page on the
// right; Esc closes it. On a phone a row of tabs over pages that a sideways swipe turns, the search behind a button
// (a list to go into and back out of meant tapping back and forth to look through the pages, user report). The
// general / notification / labs pages live here; every other page is its own component file.
export function SettingsDialog({ open }: { open: boolean }) {
  const cfg = useStore((s) => s.config);
  const bat = cfg.batteryAlert ?? { on: true, percent: 20 };
  const inb = cfg.inbox ?? {};
  const fontSize = useStore(fontSizeOf);
  // The settings each device keeps for itself (DEVICE_KEYS): its own value, else the shared one
  const device = useStore((s) => s.device);
  const dev = { ...cfg, ...device };
  const agents = useStore((s) => s.agents);
  const remoteConns = useStore((s) => s.remoteConns.length);
  const doctorBad = useStore((s) => s.doctor?.level === "bad");
  const phone = usePhone();
  const [page, setPage] = useState<Page>("general");
  // Phone only: the search is showing instead of the tabs and pages
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const simple = useSimple();
  // The one open is among them however it was opened
  const pages = useMemo(() => (simple?.settings?.length ? ALL.filter((p) => simple.settings!.includes(p) || p === page) : ALL), [simple, page]);
  const hits = useMemo(() => search(query, pages), [query, pages]);
  const body = useRef<HTMLDivElement>(null);
  // A row to scroll to and flash once its page has drawn (a search hit, or an opener's section)
  const [target, setTarget] = useState<string | null>(null);

  const go = (p: Page, row?: string) => {
    setPage(p);
    setSearching(false);
    setTarget(row ?? null);
    if (!row) body.current?.scrollTo({ top: 0 });
  };

  // 从别处直接打开某一页（比如「去批准」→ 远程访问）
  const wantTab = useStore((s) => (s.dialog?.kind === "settings" ? s.dialog.tab : undefined));
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSearching(false);
    // Otherwise on the page last looked at
    if (!wantTab) return;
    // The inbox's 设置 button: its section, not the top of a page with other things on it
    go(pageOf(wantTab), wantTab === "inbox" ? "#settings-inbox" : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, wantTab]);

  useEffect(() => {
    if (!target) return;
    const id = requestAnimationFrame(() => {
      const el = target.startsWith("#")
        ? document.getElementById(target.slice(1))
        : document.querySelector<HTMLElement>(`[data-settings-page="${page}"] [data-setting="${CSS.escape(target)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: target.startsWith("#") ? "start" : "center" });
      if (!target.startsWith("#"))
        el.animate([{ backgroundColor: "color-mix(in oklab, var(--brand) 18%, transparent)" }, { backgroundColor: "transparent" }], {
          duration: 1600,
          easing: "ease-out",
        });
      setTarget(null);
    });
    return () => cancelAnimationFrame(id);
  }, [target, page]);

  const badge = (p: Page) =>
    p === "remote" && remoteConns > 0 ? (
      // 有远程界面连着：数字红点（谁连着、连了多久在页面里面）
      <span className="ml-auto inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-bad px-1 text-[10px] leading-none font-medium text-white tabular-nums">
        {remoteConns}
      </span>
    ) : p === "labs" && doctorBad ? (
      // the diagnosis found something broken
      <span className="ml-auto size-1.5 rounded-full bg-bad" />
    ) : null;

  const navButton = (id: Page, sub?: string) => {
    const it = itemOf(id);
    const Icon = it.icon;
    const on = !phone && !sub && page === id && !query;
    return (
      <button
        key={id + (sub ?? "")}
        type="button"
        onClick={() => go(id, sub)}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          sub ? "py-1.5" : phone ? "h-11" : "h-8",
          phone && "text-[15px]",
          on ? "bg-accent font-medium text-foreground" : "text-foreground/80 hover:bg-accent/60 hover:text-foreground",
        )}
      >
        <Icon className={cn("shrink-0 text-muted-foreground", phone ? "size-[18px]" : "size-4")} />
        {sub ? (
          <span className="min-w-0 flex-1">
            <span className="block truncate">{sub}</span>
            <span className="block truncate text-[11px] text-muted-foreground">{it.label()}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate">{it.label()}</span>
        )}
        {!sub && badge(id)}
      </button>
    );
  };

  // The icon and the field side by side in one bordered box: an icon positioned over the field sat against its left
  // border, off the text's line (user screenshot)
  const searchBox = (
    <label className="flex h-8 w-full cursor-text items-center gap-2 rounded-md border border-input bg-background px-2.5 focus-within:border-ring dark:bg-input/30">
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        // First in the dialog, so it takes the focus on opening (desktop): type to find a setting
        value={query}
        autoFocus={phone}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && hits[0]) go(hits[0].page, hits[0].label);
        }}
        placeholder={t("settings.search")}
        className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground max-md:text-base"
      />
    </label>
  );
  const results = hits.length ? (
    <div className="space-y-0.5">{hits.map((h) => navButton(h.page, h.label))}</div>
  ) : query ? (
    <div className="px-2.5 py-2 text-[12px] text-muted-foreground">{t("settings.noResults")}</div>
  ) : null;

  const nav = (
    <div className="flex min-h-0 w-56 shrink-0 flex-col border-r bg-sidebar">
      <div className="px-4 pt-5 pb-3">
        <DialogTitle className="text-[15px]">{t("settings.title")}</DialogTitle>
      </div>
      <div className="px-3 pb-2">{searchBox}</div>
      <div className={"min-h-0 flex-1 overflow-auto px-2 pb-3"}>
        {query
          ? results
          : NAV.map((g) => ({ ...g, items: g.items.filter((it) => pages.includes(it.id)) }))
              .filter((g) => g.items.length)
              .map((g, i) => (
                <div key={i} className={cn(i > 0 && "mt-3")}>
                  {g.group && <div className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">{t(g.group)}</div>}
                  <div className="space-y-0.5">{g.items.map((it) => navButton(it.id))}</div>
                </div>
              ))}
      </div>
      {!edition && <HelpLink className="mx-2 mb-3" />}
    </div>
  );

  const content = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* The title sits outside the scroller: both keep the scrollbar's gutter, or a page long enough to scroll
          is centred in a narrower box and its left edge no longer lines up with the title's */}
      <div className="flex shrink-0 items-center overflow-hidden px-8 pt-5 pb-3 [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-3xl text-[15px] font-medium">{itemOf(page).label()}</div>
      </div>
      {/* SIZING: one size for the whole panel */}
      <div ref={body} className={cn("min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable]", SIZING, "px-8 pb-8")}>
        {/* key: a page's own state (scroll inside lists, half-filled forms) starts fresh on each visit, as the tabs did */}
        <div key={page} data-settings-page={page} className="mx-auto max-w-3xl">
          {renderPage(page)}
        </div>
      </div>
    </div>
  );

  // p: the page to draw (a phone draws the ones either side too); `shown`: it is the one on screen, for the pages
  // that load things while open
  function renderPage(p: Page) {
    const shown = open && p === page;
    switch (p) {
      case "general":
        return (
          <div className="space-y-6 pt-1">
            {/* -mx: the link keeps its padding (hover / tap area) but its icon and text line up with the rows below */}
            {phone && !edition && <HelpLink className="-mx-2.5" />}
            {/* Grouped by what a setting is about. Where it's stored (gerdr's config.json, shared by every device, or this
              device only: localStorage / the Android shell) is a tag on the few device-only rows: grouping by storage put
              font size a screen away from the theme (and without saying it, people can't guess whether a change on the
              phone follows them to the computer). */}
            <div className="text-[12px] text-muted-foreground">
              {(() => {
                const [before, after] = t("settings.where").split("{tag}");
                return (
                  <>
                    {before}
                    <LocalTag />
                    {after}
                  </>
                );
              })()}
            </div>
            <Section title={t("settings.look")}>
              <Row label={t("settings.language")} hint={t("settings.language.hint")} local>
                <Select value={languagePref()} onValueChange={(v) => setLanguage(v as LanguagePref)}>
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="system">{t("settings.language.system")}</SelectItem>
                    {/* Each language in its own name: someone who can't read the current one still finds theirs */}
                    <SelectItem value="zh">中文</SelectItem>
                    <SelectItem value="en">English</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <Row label={t("settings.theme")} local>
                <Select value={dev.theme} onValueChange={(v) => setPref({ theme: v as Theme })}>
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="system">{t("settings.theme.system")}</SelectItem>
                    <SelectItem value="light">{t("settings.theme.light")}</SelectItem>
                    <SelectItem value="dark">{t("settings.theme.dark")}</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <Row label={t("settings.fontSize")} local>
                <Select value={String(fontSize)} onValueChange={(v) => setFontSize(Number(v))}>
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[12, 13, 14, 15, 16, 17, 18, 19, 20].map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n}px
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              <LoaderSelect
                row={(control) => (
                  <Row label={t("settings.loader")} hint={t("settings.loader.hint")}>
                    {control}
                  </Row>
                )}
              />
            </Section>
            <Section title={t("settings.chat")}>
              <Row label={t("settings.sendKey")} hint={t("settings.sendKey.hint")} local>
                <Select value={dev.sendKey} onValueChange={(v) => setPref({ sendKey: v as any })}>
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="enter">{t("settings.sendKey.enter")}</SelectItem>
                    <SelectItem value="mod+enter">{t("settings.sendKey.modEnter")}</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <Row label={t("settings.defaultAgent")} hint={t("settings.defaultAgent.hint")}>
                <Select value={cfg.defaultAgent} onValueChange={(v) => setConfig({ defaultAgent: v })}>
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {agents.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              <Row label={t("settings.expandEdits")} hint={t("settings.expandEdits.hint")}>
                <Switch checked={cfg.expandEdits !== false} onCheckedChange={(v) => setConfig({ expandEdits: v })} />
              </Row>
              <Row label={t("settings.autoSendShell")} hint={t("settings.autoSendShell.hint")}>
                <Switch checked={cfg.autoSendShell !== false} onCheckedChange={(v) => setConfig({ autoSendShell: v })} />
              </Row>
              <Row label={t("settings.confirmLinks")} hint={t("settings.confirmLinks.hint")}>
                <Switch checked={cfg.confirmLinks !== false} onCheckedChange={(v) => setConfig({ confirmLinks: v })} />
              </Row>
              <Row label={t("settings.keepTabs")} hint={t("settings.keepTabs.hint")} local>
                <Select value={String(dev.keepTabs ?? 6)} onValueChange={(v) => setPref({ keepTabs: Number(v) })}>
                  <SelectTrigger className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[1, 3, 6, 10, 20].map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n === 1 ? t("settings.keepTabs.none") : t("settings.keepTabs.recent", { n })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
            </Section>
            {/* Only in a phone App (its shell keeps these): the server, Android's version and volume keys */}
            {isApp() && (
              <Section title={t("settings.thisPhone")} local>
                <AndroidSettings />
              </Section>
            )}
            {edition?.simple && (
              <Row label={t("settings.advanced")} hint={t("settings.advanced.hint")}>
                <Switch checked={!!cfg.advanced} onCheckedChange={(v) => setConfig({ advanced: v })} />
              </Row>
            )}
            {!simple && (
              <Section title={t("settings.import")}>
                <Row label={t("settings.import.herdr")} hint={t("settings.import.herdr.hint")}>
                  <Button size="sm" variant="outline" onClick={() => set({ dialog: { kind: "importHerdr" } })}>
                    {t("settings.import.button")}
                  </Button>
                </Row>
                <Row label={t("settings.import.claudeDesktop")} hint={t("settings.import.claudeDesktop.hint")}>
                  <Button size="sm" variant="outline" onClick={() => set({ dialog: { kind: "importClaudeDesktop" } })}>
                    {t("settings.import.button")}
                  </Button>
                </Row>
              </Section>
            )}
          </div>
        );
      case "notify":
        return (
          <div className="space-y-6 pt-1">
            <Section title={t("settings.notify")}>
              {isApp() ? (
                <PhoneNotify
                  row={(hint, control) => (
                    <Row label={t("androidSettings.notify")} hint={hint} local>
                      {control}
                    </Row>
                  )}
                />
              ) : (
                <Row label={t("settings.notify.system")} hint={t("settings.notify.system.hint")} local>
                  <Switch checked={dev.notifications} onCheckedChange={(v) => setPref({ notifications: v })} />
                </Row>
              )}
              <Row label={t("settings.notify.done")} hint={t("settings.notify.done.hint")}>
                <Switch checked={cfg.notifyDone !== false} onCheckedChange={(v) => setConfig({ notifyDone: v })} />
              </Row>
            </Section>
            <Section title={t("settings.inbox")} id="settings-inbox">
              <Row label={t("settings.inbox.permission")} hint={t("settings.inbox.permission.hint")}>
                <Switch checked={inb.permission !== false} onCheckedChange={(v) => setConfig({ inbox: { ...inb, permission: v } })} />
              </Row>
              <Row label={t("settings.inbox.ask")} hint={t("settings.inbox.ask.hint")}>
                <Switch checked={inb.ask !== false} onCheckedChange={(v) => setConfig({ inbox: { ...inb, ask: v } })} />
              </Row>
              <Row label={t("settings.inbox.error")} hint={t("settings.inbox.error.hint")}>
                <Switch checked={inb.error !== false} onCheckedChange={(v) => setConfig({ inbox: { ...inb, error: v } })} />
              </Row>
              <Row label={t("settings.inbox.battery")} hint={t("settings.inbox.battery.hint")}>
                <div className="flex items-center gap-2">
                  {bat.on && (
                    <Select value={String(bat.percent)} onValueChange={(v) => setConfig({ batteryAlert: { ...bat, percent: Number(v) } })}>
                      <SelectTrigger className="w-24">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[5, 10, 15, 20, 30, 40, 50].map((n) => (
                          <SelectItem key={n} value={String(n)}>
                            {n}%
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <Switch checked={bat.on} onCheckedChange={(v) => setConfig({ batteryAlert: { ...bat, on: v } })} />
                </div>
              </Row>
            </Section>
          </div>
        );
      case "keys":
        return <KeySettings />;
      case "roles":
        return <AgentSettings />;
      case "skills":
        return (
          <div className="space-y-4">
            <Row label={t("settings.skillUpdates")} hint={t("settings.skillUpdates.hint")}>
              <Switch checked={cfg.skillUpdates !== false} onCheckedChange={(v) => setConfig({ skillUpdates: v })} />
            </Row>
            <SkillSettings open={shown} />
          </div>
        );
      case "mcp":
        return <MCPSettings open={shown} />;
      case "memory":
        return <MemorySettings open={shown} />;
      case "agentPlugins":
        return <AgentPluginSettings open={shown} />;
      case "panels":
        return <PanelSettings />;
      case "browser":
        return <BrowserSettings open={shown} />;
      case "storage":
        return <StorageSettings open={shown} />;
      case "addons":
        return <AddonSettings open={shown} />;
      case "remote":
        return (
          <div className="space-y-4">
            <RemoteSettings open={shown} />
            {/* Staying awake is for being reached from elsewhere: it sits with remote access (asked for; was in Labs) */}
            <div className="space-y-4 border-t pt-4">
              <Row label={t("settings.labs.keepAwake")} hint={t("settings.labs.keepAwake.hint")}>
                <Switch checked={!!cfg.keepAwakeRemote} onCheckedChange={(v) => setConfig({ keepAwakeRemote: v })} />
              </Row>
              <AwakeSetting open={shown} />
            </div>
          </div>
        );
      case "update":
        // The gerdr on the computer running it: which version, updating it (App only), the background service (macOS)
        return (
          <div className="space-y-4">
            <UpdateSetting />
            <UIUpgradeSetting />
            <ServiceSetting />
            <RestartSetting />
            <AgentRestartSetting />
          </div>
        );
      case "resources":
        return <ResourceStats open={shown} />;
      case "labs":
        return (
          <div className="space-y-4">
            <div className="text-[13px] text-muted-foreground">{t("settings.labs.intro")}</div>
            <Row label={t("settings.labs.oldStartPage")} hint={t("settings.labs.oldStartPage.hint")} local>
              <Switch checked={!!dev.oldStartPage} onCheckedChange={(v) => setPref({ oldStartPage: v })} />
            </Row>
            <Row label={t("settings.labs.virtualList")} hint={t("settings.labs.virtualList.hint")} local>
              <Switch checked={!!dev.virtualList} onCheckedChange={(v) => setPref({ virtualList: v })} />
            </Row>
            <Row label={t("settings.labs.readFromTop")} hint={t("settings.labs.readFromTop.hint")} local>
              <Switch checked={!!dev.readFromTop} onCheckedChange={(v) => setPref({ readFromTop: v })} />
            </Row>
            <Row label={t("settings.labs.copyOnSelect")} hint={t("settings.labs.copyOnSelect.hint")} local>
              <Switch checked={!!dev.copyOnSelect} onCheckedChange={(v) => setPref({ copyOnSelect: v })} />
            </Row>
            {androidCan("keepConnected") && (
              <Row label={t("settings.labs.keepConnected")} hint={t("settings.labs.keepConnected.hint")} local>
                <Switch checked={!!dev.keepConnected} onCheckedChange={(v) => setPref({ keepConnected: v })} />
              </Row>
            )}
            {isApp() && (
              <Row
                label={t("settings.labs.backOpensMenu")}
                hint={t(isIOSApp() ? "settings.labs.backOpensMenu.hintIOS" : "settings.labs.backOpensMenu.hint")}
                local
              >
                <Switch checked={!!dev.backOpensMenu} onCheckedChange={(v) => setPref({ backOpensMenu: v })} />
              </Row>
            )}
            <ProdReactRow />
            <div className="border-t pt-4">
              <DoctorPanel />
            </div>
          </div>
        );
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && closeDialog()}>
      <DialogContent
        data-settings-form
        // On a phone the close button is in the header row (PhoneSettings)
        showCloseButton={!phone}
        className={cn(
          "flex gap-0 overflow-hidden p-0",
          phone ? "h-[85vh] flex-col" : "h-[min(820px,88vh)] w-[min(1080px,calc(100vw-4rem))] sm:max-w-[calc(100vw-4rem)]",
        )}
        // The lightbox (an add-on's screenshots) sits above this dialog but outside it: clicking or pressing Esc
        // there is for the lightbox, not a reason to close Settings
        onPointerDownOutside={(e) => lightboxOpen() && e.preventDefault()}
        onEscapeKeyDown={(e) => {
          if (lightboxOpen()) return e.preventDefault();
          // A phone's back (Android's key, lib/android.ts closeTop, sends Esc): out of the search first
          if (phone && searching) {
            e.preventDefault();
            setSearching(false);
          }
        }}
        // A phone has no keyboard to move through the tabs with: focusing one left its focus ring behind
        onOpenAutoFocus={(e) => phone && e.preventDefault()}
      >
        {phone ? (
          <Pages.Provider value={pages}>
            <PhoneSettings
              page={page}
              go={go}
              searching={searching}
              setSearching={setSearching}
              searchBox={searchBox}
              results={results}
              badge={badge}
              render={renderPage}
            />
          </Pages.Provider>
        ) : (
          <>
            {nav}
            {content}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The website's docs (gerdr.dev/docs, in the interface's language): how-tos, recipes, and each page as Markdown to
 * hand an agent. At the foot of the desktop nav, on top of General on a phone (no nav column there).
 */
function HelpLink({ className }: { className?: string }) {
  return (
    <a
      href={locale() === "zh" ? "https://gerdr.dev/zh/docs" : "https://gerdr.dev/docs"}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
        className,
      )}
    >
      <BookOpen className="size-4 shrink-0" />
      <span className="flex-1">{t("settings.help")}</span>
      <ExternalLink className="size-3.5 shrink-0 opacity-60" />
    </a>
  );
}

// The size of everything on the pages. Text nobody sized is 13px (section titles are 13px, descriptions 12px); shadcn's
// controls default to 14px text and 36px height (Input also sets md:text-sm), which looked oversized next to that, so on
// desktop every button / input / textarea / select here is 12px and the default-sized ones 32px tall, like size="sm".
// Pages can still size a control themselves; icon buttons keep their size. On a phone buttons are 28px with 13px text,
// and inputs / selects are 28px too so a button next to an input lines up (inputs keep 16px text there).
const SIZING =
  "text-[13px] max-md:[&_[data-slot=button]:not([data-size^=icon])]:h-7 max-md:[&_[data-slot=button]:not([data-size^=icon])]:px-2.5 max-md:[&_[data-slot=button]]:text-[13px] max-md:[&_[data-slot=input]]:h-7 max-md:[&_[data-slot=input]]:py-0 max-md:[&_[data-slot=select-trigger][data-size=default]]:h-7 md:[&_[data-slot=button]]:text-[12px] md:[&_[data-slot=button][data-size=default]]:h-8 md:[&_[data-slot=button][data-size=default]]:px-3 md:[&_[data-slot=input]]:h-8 md:[&_[data-slot=input]]:text-[12px] md:[&_[data-slot=textarea]]:text-[12px] md:[&_[data-slot=select-trigger]]:text-[12px] md:[&_[data-slot=select-trigger][data-size=default]]:h-8";

/**
 * Settings on a phone: the title with a search button, a row of every page's tab (scrolls sideways, no wrapping), and
 * the pages side by side, turned by a sideways swipe like the overview. The search takes the place of the tabs and
 * pages while it is open; picking a hit goes to its page.
 */
function PhoneSettings({
  page,
  go,
  searching,
  setSearching,
  searchBox,
  results,
  badge,
  render,
}: {
  page: Page;
  go: (p: Page, row?: string) => void;
  searching: boolean;
  setSearching: (v: boolean) => void;
  searchBox: React.ReactNode;
  results: React.ReactNode;
  badge: (p: Page) => React.ReactNode;
  render: (p: Page) => React.ReactNode;
}) {
  const pages = useContext(Pages);
  // Keep the current tab in view as swipes walk through them. The strip itself is scrolled (scrollIntoView would also
  // move the dialog)
  const tabStrip = useRef<HTMLDivElement>(null);
  const tabBox = useRef<HTMLDivElement>(null);
  // While a page is dragged or slides on, the tab row shows how far, as the overview's chip strip does: the selection
  // moves from the current tab towards the one coming in, the texts brighten / dim, the row scrolls along. Plain DOM
  // writes every frame from the track's real offset (a render per frame would cost the drag its smoothness).
  const moving = useRef<{ s0: number; styled: Set<HTMLElement> } | null>(null);
  const tabProgress = (x: number | null, width: number) => {
    const strip = tabStrip.current;
    const box = tabBox.current;
    if (!strip || !box) return;
    const tabs = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')];
    const clear = (el: HTMLElement) => (el.style.background = el.style.boxShadow = el.style.borderColor = el.style.color = el.style.transition = "");
    const m = moving.current;
    if (x === null) {
      // The tab's own selected look back in the same frame the box goes, not faded in: its classes have transition-all,
      // and fading from the transparent we set showed no highlight at all for a moment, then the tab's (user report:
      // "active, inactive, active again"). The transition comes back once that frame is drawn.
      const styled = [...(m?.styled ?? [])];
      for (const el of styled) (clear(el), (el.style.transition = "none"));
      requestAnimationFrame(() =>
        requestAnimationFrame(() => !moving.current && styled.forEach((el) => el.style.transition === "none" && (el.style.transition = ""))),
      );
      moving.current = null;
      box.style.display = "";
      return;
    }
    const cur = pages.indexOf(page);
    if (!tabs[cur]) return;
    const mv = m ?? (moving.current = { s0: strip.scrollLeft, styled: new Set() });
    // Where the track is, in tabs (quick swipes run ahead of the page shown): between tab `ai` and the next by `k`
    const pos = Math.max(0, Math.min(tabs.length - 1, cur - x / width));
    const ai = Math.floor(pos);
    const a = tabs[ai];
    const b = ai + 1 < tabs.length && pos > ai ? tabs[ai + 1] : undefined;
    const k = b ? pos - ai : 0;
    const to = b ?? a;
    const mix = (u: number, v: number) => u + (v - u) * k;
    Object.assign(box.style, {
      display: "block",
      left: `${mix(a.offsetLeft, to.offsetLeft)}px`,
      width: `${mix(a.offsetWidth, to.offsetWidth)}px`,
      top: `${a.offsetTop}px`,
      height: `${a.offsetHeight}px`,
    });
    const view = (el: HTMLElement) =>
      el.offsetLeft < mv.s0
        ? el.offsetLeft
        : el.offsetLeft + el.offsetWidth > mv.s0 + strip.clientWidth
          ? el.offsetLeft + el.offsetWidth - strip.clientWidth
          : mv.s0;
    strip.scrollLeft = mix(view(a), view(to));
    // The current tab too, when the track has run past it (quick swipes): its own selected look would be a second box
    const c = tabs[cur];
    for (const el of mv.styled) if (el !== a && el !== b && el !== c) (clear(el), mv.styled.delete(el));
    for (const [el, v] of [
      [c, 0],
      [a, 1 - k],
      [b, k],
    ] as const) {
      if (!el) continue;
      // The box stands in for the tab's own selected look meanwhile
      Object.assign(el.style, { transition: "none", background: "transparent", boxShadow: "none", borderColor: "transparent" });
      el.style.color = `color-mix(in oklab, var(--foreground) ${Math.round(v * 100)}%, color-mix(in oklab, var(--foreground) 60%, transparent))`;
      mv.styled.add(el);
    }
  };
  // The row as state too: Radix's portal mounts the dialog's content a commit after `open` turns true, so an effect keyed on
  // `open` alone ran before the row existed and a dialog opened on a later tab (e.g. Remote) left it half off screen
  // until a swipe scrolled it (user report)
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null);
  const stripRef = useCallback((el: HTMLDivElement | null) => {
    tabStrip.current = el;
    setStripEl(el);
  }, []);
  useLayoutEffect(() => {
    const strip = stripEl;
    const tab = strip?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    // Not while a drag / slide runs: tabProgress scrolls the row then
    if (!strip || !tab || moving.current) return;
    if (tab.offsetLeft < strip.scrollLeft) strip.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = tab.offsetLeft + tab.offsetWidth - strip.clientWidth;
  }, [page, stripEl]);

  return (
    <Tabs value={page} onValueChange={(v) => go(v as Page)} className="flex min-h-0 min-w-0 flex-1 flex-col gap-0">
      {/* The close button sits in this row, not the dialog's absolute corner one: that one is centred 4px higher
        than the 32px search button, so the two looked out of line */}
      <div className="flex min-w-0 items-center gap-1 px-4 pt-3 pr-3">
        <DialogTitle className="text-[15px]">{t("settings.title")}</DialogTitle>
        {searching ? (
          <Button variant="ghost" size="sm" className="ml-auto h-8 px-2 text-[13px]" onClick={() => setSearching(false)}>
            {t("common.cancel")}
          </Button>
        ) : (
          <Button variant="ghost" size="icon" className="ml-auto size-8" aria-label={t("settings.search")} onClick={() => setSearching(true)}>
            <Search className="size-4" />
          </Button>
        )}
        <DialogClose asChild>
          <Button variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label={t("common.close")}>
            <X className="size-4" />
          </Button>
        </DialogClose>
      </div>
      {searching ? (
        <>
          <div className="px-3 pt-2 pb-2">{searchBox}</div>
          <div className="min-h-0 flex-1 overflow-auto px-2 pb-3">{results}</div>
        </>
      ) : (
        <>
          {/* overflow-x-auto makes y auto too, and Android's WebView ignores scrollbar-width, so it drew both scrollbars
            (a bar under the tabs, a white corner square) */}
          <div className="px-4">
            <TabsList
              ref={stripRef}
              className="relative mt-1 h-8 max-w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>button]:text-[13px]"
            >
              {/* The selection while a page is dragged (tabProgress); first, so the tabs draw over it */}
              <div ref={tabBox} aria-hidden className="pointer-events-none absolute hidden rounded-md bg-background shadow-sm dark:bg-input/30" />
              {ITEMS.filter((it) => pages.includes(it.id)).map((it) => (
                <TabsTrigger key={it.id} value={it.id} className="gap-1">
                  {it.label()}
                  {badge(it.id)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <SwipePages cur={page} go={(p) => go(p)} progress={tabProgress}>
            <PageCtx.Provider value={page}>
              {ITEMS.filter((it) => pages.includes(it.id)).map((it) => (
                <PhonePage key={it.id} value={it.id}>
                  {render(it.id)}
                </PhonePage>
              ))}
            </PageCtx.Provider>
          </SwipePages>
        </>
      )}
    </Tabs>
  );
}

/**
 * The pages' swipe pager, mounted with the dialog's content so the pager's touch listeners find it (the dialog itself
 * stays mounted while closed).
 */
function SwipePages({
  cur,
  go,
  progress,
  children,
}: {
  cur: Page;
  go: (p: Page) => void;
  progress: (x: number | null, width: number) => void;
  children: React.ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const pages = useContext(Pages);
  const at = pages.indexOf(cur);
  useSwipePager(
    body,
    track,
    cur,
    Math.max(0, at),
    (step) => pages[at + step],
    (x, w) => progress(x, w || 1),
    (p) => go(p as Page),
  );
  return (
    <div ref={body} className={cn(SIZING, "relative mt-2 min-h-0 min-w-0 flex-1 overflow-hidden bg-background")}>
      <div ref={track} className="absolute inset-0 will-change-transform">
        {children}
      </div>
    </div>
  );
}

/** The page on screen, for the phone's pages. */
const PageCtx = createContext<Page>("general");

/**
 * One page on a phone: the shown page and two either side are mounted side by side, each its own scroll, so a swipe
 * drags the next one in under the finger; the rest aren't mounted.
 */
function PhonePage({ value, children }: { value: Page; children: React.ReactNode }) {
  const cur = useContext(PageCtx);
  const pages = useContext(Pages);
  const i = pages.indexOf(value);
  const at = i - pages.indexOf(cur);
  // Two either side, not one: quick swipes in a row run ahead of the page shown (it switches where they stop), and a
  // page two steps on was blank until then
  if (Math.abs(at) > 2) return null;
  // A large plugin changes a short page into a scrollable one. On Android, the scrollbar
  // took 4px from every row, and Chrome moved the page from the pager's layer to a new
  // scrolling layer, losing the top tile for one frame. Keep its width and content layer.
  const plugins = value === "agentPlugins";
  return (
    <div
      role="tabpanel"
      className="absolute inset-0 overflow-auto bg-background px-4 pt-1 pb-6"
      style={{ transform: pageX(i), scrollbarGutter: plugins ? "stable" : undefined }}
      inert={at !== 0}
    >
      <div data-settings-page={value} style={plugins ? { willChange: "opacity" } : undefined}>
        {children}
      </div>
    </div>
  );
}

function Section({ id, title, hint, local, children }: { id?: string; title: string; hint?: string; local?: boolean; children: React.ReactNode }) {
  return (
    <section id={id} className="space-y-4">
      <div className="border-b pb-1.5">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
          {title}
          {local && <LocalTag />}
        </div>
        {hint && <div className="text-[11px] text-muted-foreground/80">{hint}</div>}
      </div>
      {children}
    </section>
  );
}

/** Marks a setting kept on this device only (localStorage / the Android shell), not in gerdr's shared config. */
function LocalTag({ className }: { className?: string }) {
  return (
    <span className={cn("rounded-sm border px-1 py-px text-[10px] font-normal leading-none text-muted-foreground", className)}>{t("settings.localTag")}</span>
  );
}

/**
 * Production React, on by default (internal/uisite/prod.go): a cookie the backend reads when it serves the page, so
 * the switch is a reload. The page says which React it got (window.__GERDR_UI__.react).
 */
function ProdReactRow() {
  const asked = !/(?:^|;\s*)gerdr_react=development(?:;|$)/.test(document.cookie);
  const got = (window as { __GERDR_UI__?: { react?: string } }).__GERDR_UI__?.react;
  // Switching to development takes seconds the first time (its packages are bundled on demand), then reloads: the
  // switch says so from the tap until the page goes, instead of sitting still (reported)
  const [busy, setBusy] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<"preparing" | "unavailable" | "">("");
  const toggle = async (on: boolean) => {
    setBusy(on);
    setFailed("");
    if (!on) {
      const r = await api.prepareDevReact().catch(() => ({ ready: false, state: "unavailable" }));
      if (!r.ready) {
        setBusy(null);
        setFailed(r.state === "preparing" ? "preparing" : "unavailable");
        return;
      }
    }
    // On = back to the default (no cookie); off = development, remembered on this device
    document.cookie = on ? "gerdr_react=; path=/; max-age=0; samesite=lax" : "gerdr_react=development; path=/; max-age=315360000; samesite=lax";
    location.reload();
  };
  const state: "preparing" | "unavailable" | "" = failed || (!asked && (got === "preparing" || got === "unavailable") ? got : "");
  return (
    <div className="space-y-1">
      <Row label={t("settings.labs.prodReact")} hint={t("settings.labs.prodReact.hint")} local>
        <div className="flex shrink-0 items-center gap-2">
          {busy !== null && (
            <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t("settings.labs.prodReact.switching")}
            </span>
          )}
          <Switch checked={busy ?? asked} disabled={busy !== null} onCheckedChange={toggle} />
        </div>
      </Row>
      {state && <div className="text-[12px] text-warn">{t(`settings.labs.prodReact.${state}`)}</div>}
    </div>
  );
}

function Row({ label, hint, local, children }: { label: string; hint?: string; local?: boolean; children: React.ReactNode }) {
  return (
    // data-setting: the search jumps here by label. Rounded with a little bleed so the flash on arrival has room
    <div data-setting={label} className="-mx-2 flex items-center justify-between gap-4 rounded-md px-2 py-0.5">
      <div>
        <div className="flex items-center gap-1.5 text-[13px]">
          {label}
          {local && <LocalTag />}
        </div>
        {hint && <div className="text-[12px] text-muted-foreground">{hint}</div>}
      </div>
      {children}
    </div>
  );
}
