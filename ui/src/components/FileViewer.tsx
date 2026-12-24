import { AppWindow, Check, Copy, Download, ExternalLink, FolderOpen, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { defaultComponents, defaultRehypePlugins, type StreamdownProps } from "streamdown";
import { MessageResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { openPath } from "@/lib/actions";
import { isApp, postAndroid } from "@/lib/android";
import { api, fileRawURL, type FileStat } from "@/lib/api";
import { IS_MAC } from "@/lib/keys";
import { isNative, nativeOpenPath, nativeOpenURL } from "@/lib/native";
import { get, set, useDialogOf } from "@/lib/store";
import { HostTag } from "./HostTag";
import { t } from "@/lib/i18n";
import { useCopied } from "@/lib/useCopied";
import { pluginsKey, useMarkdownPlugins } from "@/lib/markdownPlugins";
import { useCodeBlockVersion } from "@/lib/addons";
import { MdCode } from "./chat/MermaidBlock";
import { MdCarousel } from "./MdCarousel";

/** 文本最多读这么多：再大的多半是日志 / 数据文件，整个塞进 DOM 手机上会卡死，给下载。 */
const TEXT_MAX = 2 << 20;

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
const shortPath = (p: string) => p.replace(/^\/(?:Users|home)\/[^/]+/, "~");

/**
 * 对话里点了一条路径之后的查看器（照 herdr-web 的 FileViewer）：图片、视频、音频、PDF 原地看，文本 / Markdown 原地读，
 * 别的给下载。手机上铺满整屏 —— 弹窗那点大小看图看视频都不够。
 * 只读：改文件是 agent 的事，这里多一个编辑器就多一份「两边同时改」的麻烦。
 */
export function FileViewer() {
  const { open, d } = useDialogOf("file");
  const stat = d?.stat ?? null;
  const close = () => set({ dialog: null });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      {/* Its own close button sits in the header row (Body) so it lines up with the action buttons; the dialog's absolute one didn't. */}
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl max-md:h-full max-md:max-h-none max-md:max-w-full max-md:rounded-none max-md:border-0"
      >
        {stat && <Body stat={stat} />}
      </DialogContent>
    </Dialog>
  );
}

/**
 * 短写的路径（`chat/Composer.tsx`）在会话目录里对上了好几个文件：列出来挑一个。
 * 前缀淡、对上的那截正常色 —— 几条长得差不多，要一眼看出差在哪段目录。
 */
export function FilePicker() {
  const { open: picking, d: pick } = useDialogOf("pickFile");
  // the path sits mid-sentence, in its own <code>: split the message around it
  const matches = t("fileViewer.matches", { n: pick?.candidates.length ?? 0, path: "\u0000" }).split("\u0000");
  return (
    <Dialog open={picking} onOpenChange={(o) => !o && set({ dialog: null })}>
      <DialogContent className="max-w-lg gap-3">
        <DialogTitle className="text-[14px]">{t("fileViewer.whichOne")}</DialogTitle>
        <DialogDescription className="text-[12px]">
          {matches[0]}
          <code className="font-mono">{pick?.path}</code>
          {matches[1]}
        </DialogDescription>
        <div className="-mx-2 flex max-h-[60vh] flex-col overflow-auto">
          {pick?.candidates.map((c) => {
            const s = shortPath(c);
            const head = s.slice(0, s.length - pick.path.length);
            return (
              <button
                key={c}
                className="truncate rounded-md px-2 py-1.5 text-left font-mono text-[12px] hover:bg-muted"
                title={c}
                onClick={() => openPath(c, undefined, { beside: pick.beside, host: pick.host })}
              >
                <span className="text-muted-foreground">{head}</span>
                {s.slice(head.length)}
              </button>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Body({ stat }: { stat: FileStat }) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b py-2 pr-2 pl-4">
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate text-[14px]">{stat.name}</DialogTitle>
          <DialogDescription className="truncate font-mono text-[11px]" title={stat.path}>
            {fmtSize(stat.size)} · {stat.host && <HostTag session={{ host: { id: stat.host, name: stat.host } }} className="mr-1 align-middle" />}
            {shortPath(stat.path)}
          </DialogDescription>
        </div>
        <FileActions stat={stat} />
        <DialogClose asChild>
          <Button variant="ghost" size="icon" className="size-8" aria-label={t("common.close")} title={t("common.close")}>
            <X className="size-4" />
          </Button>
        </DialogClose>
      </div>
      {/* Keyed by file: a link in a .md swaps the file under an open dialog, and the old text stayed up meanwhile, its
          images looked for in the new file's directory, and the new one began at the old scroll position */}
      <div key={`${stat.host ?? ""}:${stat.path}`} className="min-h-0 flex-1 overflow-auto overscroll-contain">
        <FileContent stat={stat} />
      </div>
    </>
  );
}

/**
 * In the desktop App, a file on this computer can go to its own program or be shown in Finder / Explorer, the same
 * two actions the image / video cards in chat have (ChatMedia's LocalActions). Not another computer's file: the App
 * opens paths on this one.
 */
const canOpenLocally = (stat: FileStat) => isNative() && !stat.host;
const revealLabel = () => (IS_MAC ? t("fileViewer.revealFinder") : t("fileViewer.revealFolder"));

/** Copy path / open with app / show in folder / open outside / download: the viewer dialog's header (a file pane's ⋯ has them as FileMenuItems). */
export function FileActions({ stat }: { stat: FileStat }) {
  const [copied, copy] = useCopied();
  const btn = "size-8";
  const ic = "size-4";
  return (
    <>
      {canOpenLocally(stat) && (
        <>
          <Button variant="ghost" size="icon" className={btn} title={t("fileViewer.openWithApp")} onClick={() => nativeOpenPath(stat.path, undefined, false)}>
            <AppWindow className={ic} />
          </Button>
          <Button variant="ghost" size="icon" className={btn} title={revealLabel()} onClick={() => nativeOpenPath(stat.path, undefined, true)}>
            <FolderOpen className={ic} />
          </Button>
        </>
      )}
      <Button variant="ghost" size="icon" className={btn} title={t("fileViewer.copyPath")} onClick={() => copy(stat.path)}>
        {copied ? <Check className={`${ic} text-ok`} /> : <Copy className={ic} />}
      </Button>
      {isNative() || isApp() ? (
        <Button variant="ghost" size="icon" className={btn} title={t("fileViewer.openInBrowser")} onClick={() => openOutside(stat)}>
          <ExternalLink className={ic} />
        </Button>
      ) : (
        <Button variant="ghost" size="icon" className={btn} title={t("fileViewer.openInNewTab")} asChild>
          <a href={fileURL(stat)} target="_blank" rel="noreferrer">
            <ExternalLink className={ic} />
          </a>
        </Button>
      )}
      <Button variant="ghost" size="icon" className={btn} title={t("fileViewer.download")} asChild>
        <a href={fileRawURL(stat.path, true, stat.host)} download={stat.name}>
          <Download className={ic} />
        </a>
      </Button>
    </>
  );
}

/**
 * FileActions as ⋯ menu items, for a file pane's title bar: five icons there crowded out the file's name (user report).
 * Copy keeps the menu open so the item itself turns into a ✓ (useCopied: the confirmation belongs on the thing clicked).
 */
export function FileMenuItems({ stat }: { stat: FileStat }) {
  const [copied, copy] = useCopied();
  return (
    <>
      {canOpenLocally(stat) && (
        <>
          <DropdownMenuItem onClick={() => nativeOpenPath(stat.path, undefined, false)}>
            <AppWindow /> {t("fileViewer.openWithApp")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => nativeOpenPath(stat.path, undefined, true)}>
            <FolderOpen /> {revealLabel()}
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuItem
        onSelect={(e) => {
          e.preventDefault();
          copy(stat.path);
        }}
      >
        {copied ? <Check className="text-ok" /> : <Copy />} {copied ? t("common.copied") : t("fileViewer.copyPath")}
      </DropdownMenuItem>
      {isNative() || isApp() ? (
        <DropdownMenuItem onClick={() => openOutside(stat)}>
          <ExternalLink /> {t("fileViewer.openInBrowser")}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem asChild>
          <a href={fileURL(stat)} target="_blank" rel="noreferrer">
            <ExternalLink /> {t("fileViewer.openInNewTab")}
          </a>
        </DropdownMenuItem>
      )}
      <DropdownMenuItem asChild>
        <a href={fileRawURL(stat.path, true, stat.host)} download={stat.name}>
          <Download /> {t("fileViewer.download")}
        </a>
      </DropdownMenuItem>
    </>
  );
}

// Versioned so a file rewritten in place isn't played from Chromium's per-URL media buffer (see ChatMedia).
const fileURL = (stat: FileStat) => `${fileRawURL(stat.path, false, stat.host)}&v=${stat.mtime}-${stat.size}`;

/** The file itself, drawn by kind: the viewer dialog's body, and a file pane's (Panes.tsx; fill: as tall as the pane). */
export function FileContent({ stat, fill }: { stat: FileStat; fill?: boolean }) {
  const url = fileURL(stat);
  const kind = stat.mime.split("/")[0];
  return kind === "image" ? (
    <div className="flex min-h-full items-center justify-center bg-muted/40 p-3">
      <img src={url} alt={stat.name} draggable={false} className="max-h-full max-w-full object-contain" />
    </div>
  ) : kind === "video" ? (
    // playsInline：iOS 上不加会直接进系统全屏播放器，关掉之后回不到这儿
    <div className="flex min-h-full items-center justify-center bg-muted/40">
      <video src={url} controls playsInline className={fill ? "max-h-full max-w-full" : "max-h-[80vh] max-w-full max-md:max-h-full"} />
    </div>
  ) : kind === "audio" ? (
    <div className="flex justify-center p-8">
      <audio src={url} controls className="w-full max-w-md" />
    </div>
  ) : stat.mime === "application/pdf" ? (
    canShowPDF() ? (
      <iframe src={url} title={stat.name} className={fill ? "h-full w-full" : "h-[80vh] w-full max-md:h-full"} />
    ) : (
      <NoPreview stat={stat} why={t("fileViewer.noPdf")} />
    )
  ) : (
    <TextBody stat={stat} url={url} />
  );
}

/** 文本（含认不出类型的：先读进来看，有 NUL 字节就是二进制）。 */
function TextBody({ stat, url }: { stat: FileStat; url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    if (stat.size > TEXT_MAX) {
      setWhy(t("fileViewer.tooBig", { size: fmtSize(stat.size) }));
      return;
    }
    let live = true;
    fetch(url, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText))))
      .then((body) => {
        if (!live) return;
        if (body.includes("\0")) setWhy(t("fileViewer.binary"));
        else setText(body);
      })
      .catch((e) => live && setWhy(t("fileViewer.cantRead", { error: e.message })));
    return () => {
      live = false;
    };
  }, [url, stat.size]);
  if (why) return <NoPreview stat={stat} why={why} />;
  if (text === null) return <div className="p-10 text-center text-[13px] text-muted-foreground">{t("fileViewer.reading")}</div>;
  if (stat.mime === "text/markdown") return <MdFile stat={stat} text={text} />;
  return <pre className="min-w-max p-4 font-mono text-[12px] leading-relaxed whitespace-pre">{text}</pre>;
}

/** A hast node's text: a code block's source, as the carousel needs it raw. */
const hastText = (n: any): string => (n?.type === "text" ? n.value : (n?.children ?? []).map(hastText).join(""));

const EXTERNAL_OR_API = /^(?:https?:|data:|blob:|\/\/|\/api\/|\/h\/)/i;
const MEDIA_TAGS = new Set(["img", "video", "audio", "source"]);

function parentDir(p: string): string {
  const s = p.replace(/\\/g, "/");
  const i = s.lastIndexOf("/");
  return i > 0 ? s.slice(0, i) : i === 0 ? "/" : "";
}

/** Resolve a Markdown link or image/media src relative to the viewed .md file's directory into a local path for fileRawURL. */
function resolveLocalPath(baseDir: string, raw: string): string {
  let s = raw.trim();
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\//i, "");
    if (/^\/[a-zA-Z]:/.test(s)) s = s.slice(1);
  }
  try {
    s = decodeURIComponent(s); // not decodeURI: it leaves %23 and %3F, which a file named `a#1.png` is written with
  } catch {
    // keep raw if malformed percent-encoding
  }
  s = s.replace(/\\/g, "/");
  if (s.startsWith("/") || s.startsWith("~/") || /^[a-zA-Z]:\//.test(s)) return s;
  const parts = (baseDir ? `${baseDir}/${s}` : s).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
    } else {
      out.push(part);
    }
  }
  const leading = baseDir.startsWith("/") ? "/" : "";
  return leading + out.join("/");
}

/**
 * Rewrite relative and local media `src` attributes to `/api/fs/raw?path=…` before Streamdown's `rehype-harden` runs;
 * otherwise `rehype-harden` replaces relative paths like `图/1.png` with `[Image blocked: …]`.
 */
function rehypeLocalMedia({ dir, host }: { dir: string; host?: string }) {
  return (tree: any) => {
    const walk = (node: any) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "element" && MEDIA_TAGS.has(node.tagName) && typeof node.properties?.src === "string") {
        const src = node.properties.src.trim();
        if (src && !EXTERNAL_OR_API.test(src)) {
          node.properties.src = fileRawURL(resolveLocalPath(dir, src), false, host);
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) walk(child);
      }
    };
    walk(tree);
  };
}

// A link that isn't a file: a web address or any other scheme (not file:, not a Windows drive), an anchor in this
// file, the backend's own addresses
const NOT_FILE_LINK = /^(?:#|\/\/|\/api\/|\/h\/|(?!file:|[a-z]:(?:[\\/]|%5c))[a-z][a-z0-9+.-]*:)/i;

/**
 * Links to other files (`[video](cut.mp4)`, `../a.md#part`, `file:///x`) as absolute paths, resolved against the .md
 * file's own directory as Markdown means them. Runs before sanitize and harden, which drop file: and block a bare name
 * (it came out as grey "video [blocked]", user report); both let a `/…` href through, and MdLink opens it.
 */
function rehypeLocalLinks({ dir }: { dir: string }) {
  return (tree: any) => {
    const walk = (node: any) => {
      const href = node.type === "element" && node.tagName === "a" ? node.properties?.href : undefined;
      if (typeof href === "string" && href.trim() && !NOT_FILE_LINK.test(href.trim())) {
        // The viewer can't jump to a heading, and `a.md#part` is no file; a "#" followed by an extension is in the name
        const path = resolveLocalPath(dir, href.trim().replace(/#[^/.]*$/, ""));
        node.properties.href = (path.startsWith("/") ? "" : "/") + path.split("/").map(encodeURIComponent).join("/");
      }
      for (const child of node.children ?? []) walk(child);
    };
    walk(tree);
  };
}

const DefaultA = (defaultComponents as Record<string, any>).a ?? "a";

/** A link in a .md file: one to a local file (rehypeLocalLinks) opens as a path in the chat does, ⌥-click beside. */
function MdLink({ host, ...props }: any) {
  const href: string = props.href ?? "";
  if (!href.startsWith("/") || NOT_FILE_LINK.test(href)) return <DefaultA {...props} />;
  const path = decodeURIComponent(href).replace(/^\/(?=~\/|[a-zA-Z]:\/)/, "");
  return (
    <a
      href="#"
      title={path}
      className="cursor-pointer text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand"
      // The right-click menu (AppContextMenu) reads these; it takes the computer from a session id's `<host>:`
      data-gerdr-file={path}
      data-gerdr-session={host ? `${host}:` : undefined}
      onClick={(e) => {
        e.preventDefault();
        void openPath(path, undefined, { beside: e.altKey, host });
      }}
    >
      {props.children}
    </a>
  );
}

/** A .md file as Markdown: Mermaid diagrams, $$ math $$ and relative local images drawn inline. */
function MdFile({ stat, text }: { stat: FileStat; text: string }) {
  const { meta, body } = splitFrontMatter(text);
  const plugins = useMarkdownPlugins(body);
  const codeBlocks = useCodeBlockVersion();
  const dir = parentDir(stat.path);
  const rehypePlugins = useMemo(
    () =>
      [
        defaultRehypePlugins.raw,
        [rehypeLocalLinks, { dir }],
        defaultRehypePlugins.sanitize,
        [rehypeLocalMedia, { dir, host: stat.host }],
        defaultRehypePlugins.harden,
      ] as StreamdownProps["rehypePlugins"],
    [dir, stat.host],
  );
  // ```carousel (Antigravity's slides): each slide is Markdown drawn by this same renderer, so local images and
  // diagrams inside it work as in the rest of the file. Memoized: Streamdown takes these as component types, a new
  // object per render would remount the whole file.
  const mdComponents = useMemo(() => {
    const components = {
      a: (props: any) => <MdLink {...props} host={stat.host} />,
      code: (props: any) =>
        /\blanguage-carousel\b/.test(String(props.className ?? props.node?.properties?.className ?? "")) ? (
          <MdCarousel
            code={hastText(props.node)}
            render={(md) => (
              <MessageResponse parseIncompleteMarkdown={false} plugins={plugins} rehypePlugins={rehypePlugins} components={components}>
                {md}
              </MessageResponse>
            )}
          />
        ) : (
          <MdCode {...props} />
        ),
    };
    return components;
  }, [plugins, rehypePlugins, stat.host]);
  return (
    <div className="gerdr-md mx-auto max-w-[860px] px-5 py-4">
      {meta !== null && <FrontMatter raw={meta} />}
      {/* MessageResponse redraws only when the text changes: a plugin loaded afterwards, or an add-on's code block
          (g.codeBlock) coming or going, needs a new key */}
      <MessageResponse
        parseIncompleteMarkdown={false}
        key={`${pluginsKey(plugins)}:${codeBlocks}:${dir}`}
        plugins={plugins}
        rehypePlugins={rehypePlugins}
        components={mdComponents}
      >
        {body}
      </MessageResponse>
    </div>
  );
}

/**
 * YAML front matter (`---` … `---` at the very top: SKILL.md, memory files, docs sites). Markdown has no such thing,
 * so left in the body it rendered as a rule followed by one run-on paragraph of `key: value` text.
 */
function splitFrontMatter(text: string): { meta: string | null; body: string } {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? { meta: m[1], body: text.slice(m[0].length) } : { meta: null, body: text };
}

/**
 * Front matter as `key: value` pairs. Only the flat shape these files use: scalars, quoted strings, `|` / `>` blocks
 * and indented continuation lines (lists, nested maps kept as written). Anything else is shown as the raw YAML
 * rather than guessed at — no YAML library for a header.
 */
function parseFrontMatter(raw: string): [string, string][] | null {
  const out: [string, string, string[]][] = []; // key, inline value, continuation lines
  for (const line of raw.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_.-]+):(?:\s+(.*)|\s*)$/.exec(line);
    if (kv) out.push([kv[1], (kv[2] ?? "").trim(), []]);
    else if (out.length && (/^\s/.test(line) || line === "")) out[out.length - 1][2].push(line);
    else if (line.trim() && !line.trimStart().startsWith("#")) return null;
  }
  return out.map(([k, v, more]) => {
    const lines = more.join("\n").replace(/\s+$/, "");
    const indent = Math.min(...more.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length));
    const block = more
      .map((l) => l.slice(Number.isFinite(indent) ? indent : 0))
      .join("\n")
      .trim();
    if (/^[|>][-+]?$/.test(v)) return [k, v.startsWith(">") ? block.replace(/\n(?!\n)/g, " ") : block];
    if (!lines) return [k, /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v];
    return [k, v ? `${v} ${block.replace(/\n/g, " ")}` : block]; // plain multi-line scalar, or a list / map as written
  });
}

function FrontMatter({ raw }: { raw: string }) {
  const rows = parseFrontMatter(raw);
  return (
    <div className="not-prose mb-5 rounded-md border bg-muted/40 text-[12.5px]">
      {rows ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 px-3 py-2.5">
          {rows.map(([k, v], i) => (
            <div key={i} className="contents">
              <dt className="font-mono text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words whitespace-pre-wrap">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] whitespace-pre">{raw}</pre>
      )}
    </div>
  );
}

/**
 * The Apps hand the address to the system browser, which has no gerdr cookie: give it a short-lived link that needs
 * none (server/filelink.go) instead of the plain /api/fs/raw one, which would be a 401 there.
 */
async function openOutside(stat: FileStat) {
  try {
    const { url, origin } = await api.fileLink(stat.path, stat.host);
    // Another computer's link is served at that computer's own address, not through this one (no cookie in the browser).
    // This one's: the real address the backend gave, since the App's page host (http://gerdr.localhost:<port>/) is no address for every browser (Safari).
    const base = stat.host ? get().hosts.find((h) => h.id === stat.host)?.url : origin;
    const abs = new URL(url, base ?? location.href).href;
    if (isApp()) postAndroid({ t: "open", url: abs });
    else nativeOpenURL(abs);
  } catch (e) {
    toast.error((e as Error).message);
  }
}

/**
 * Phones (Chrome on Android, the Android App's WebView) have no built-in PDF viewer: an iframe there shows nothing, or
 * worse, the App's WebView treats it as a download the moment the viewer opens. Older browsers without the flag do
 * have one (desktop Safari / Chrome before it existed).
 */
const canShowPDF = () => (navigator as { pdfViewerEnabled?: boolean }).pdfViewerEnabled ?? true;

/** Whatever can't be shown here (binary, too big, a PDF on a phone) still gets a big download button, not just the header icon. */
function NoPreview({ stat, why }: { stat: FileStat; why: string }) {
  return (
    <div className="flex flex-col items-center gap-4 p-10 text-center text-[13px] text-muted-foreground">
      <div>{why}</div>
      <div className="flex flex-wrap justify-center gap-2">
        {canOpenLocally(stat) && (
          <>
            <Button onClick={() => nativeOpenPath(stat.path, undefined, false)}>
              <AppWindow className="size-4" />
              {t("fileViewer.openWithApp")}
            </Button>
            <Button variant="outline" onClick={() => nativeOpenPath(stat.path, undefined, true)}>
              <FolderOpen className="size-4" />
              {revealLabel()}
            </Button>
          </>
        )}
        <Button variant={canOpenLocally(stat) ? "outline" : "default"} asChild>
          <a href={fileRawURL(stat.path, true, stat.host)} download={stat.name}>
            <Download className="size-4" />
            {t("fileViewer.downloadSize", { size: fmtSize(stat.size) })}
          </a>
        </Button>
      </div>
    </div>
  );
}
