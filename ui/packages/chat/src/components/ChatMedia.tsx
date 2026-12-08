import { AlertCircle, ExternalLink, FileText, FolderOpen, Loader2, RotateCw } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { blurComposerIfKeyboardHidden } from "../device";
import { hostFor, useChatHost } from "../host";
import { t } from "../i18n";
import { cn } from "../utils";
import { imageSize, rememberImageSize } from "./imageSize";
import { openLightbox } from "./Lightbox";
import { SessionContext } from "./sessionContext";

// 对话里的图片、视频、音频、PDF：agent 用 Markdown 图片语法引用，
// `![说明](/绝对路径.png)` 或者相对会话目录的 `![](out/a.mp4)`，界面按扩展名画成图 / 播放器 / 卡片。
// 本机文件走 /api/fs/raw（同源、带 Range —— 视频能拖进度条；响应一律 CSP sandbox，见 server/fileview.go）；
// 网上的地址直接用。点图开灯箱（Lightbox），点 PDF 打开 gerdr 自己的文件查看器（FileViewer）；在 App 里还能用系统程序打开、在访达里显示。
// agent 怎么知道要这么写：起 agent 时给它的说明里有一句（acpx.MediaHint）。

const VIDEO = /\.(mp4|m4v|mov|webm)$/i;
const AUDIO = /\.(mp3|m4a|wav|ogg|oga|opus|aac|flac)$/i;
const PDF = /\.pdf$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|heic|heif|tiff?)$/i;

// Backoff (ms) between automatic reloads of a media file that failed to load.
const RETRY_DELAYS = [1000, 3000, 8000];

// Load failures by base URL, kept across remounts. A failed file shows one fixed-height chip ("loading" while retries
// run, "can't open" after), and retries probe in the background (does the file exist yet?) without putting the media
// back on screen until a probe passes. Remounting the broken <img> for each retry made the row change height at every
// step (broken image, reloading, failed chip), and the virtual list restarted the cycle whenever the row scrolled back
// into view, so a single broken image kept the chat jumping (tools/scrolltest/media.mjs).
// tries: probes used so far. show: a probe passed, render the media again (a load clears the entry, an error sends it
// back to the chip with tries kept, so a file that exists but won't decode can't loop). now: probe after a short
// pause instead of the backoff (the retry button).
type Fail = { tries: number; show: boolean; now?: boolean };
const mediaFail = new Map<string, Fail>();

const bare = (s: string) => s.split(/[?#]/)[0];

/** 本机文件路径（绝对、~/、file://、或者不带协议的相对路径）；网上的地址返回 null */
export function localPath(src: unknown): string | null {
  if (typeof src !== "string" || !src.trim()) return null;
  let s = src.trim();
  try {
    s = decodeURI(s); // markdown 会把空格、中文编码掉（`![](/x/旁白 稿.png)` 进来是 %E6…）
  } catch {
    // 不是合法编码就用原样
  }
  if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\//i, "");
  else if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z]:[\\/]/i.test(s)) return null; // https:、data:、blob:……（C:\ 是 Windows 的盘符）
  // /C:/x（file:///C:/x 去掉 file://，或 Markdown 里改写过的，见 Markdown.tsx 的 fixWindowsPaths）：Windows 路径
  if (/^\/[a-z]:[\\/]/i.test(s)) return s.slice(1);
  // /~/x: a path from the home folder, rewritten so the sanitizer lets it through (Markdown.tsx fixWindowsPaths)
  if (/^\/~[\\/]/.test(s)) return s.slice(1);
  if (/^[a-z]:[\\/]/i.test(s)) return s;
  if (s.startsWith("//")) return null;
  if (s.startsWith("/api/") || s.startsWith("/_")) return null; // 本服务自己的地址
  return s;
}

/**
 * A local file that image syntax points at but that is not media: agents sometimes write `![board](/x/board.tsx)`
 * for a source file, which loaded as an <img> only ever gave a "can't open" chip. Those are drawn as a file link.
 * Only files with an extension we know isn't media count: an extensionless file may still be an image.
 */
export function nonMediaPath(src: unknown): string | null {
  const path = localPath(src);
  if (!path) return null;
  const k = bare(path);
  if (!/\.[a-z0-9]+$/i.test(nameOf(k))) return null;
  return IMAGE.test(k) || VIDEO.test(k) || AUDIO.test(k) || PDF.test(k) ? null : path;
}

const rawURL = (path: string, cwd?: string, sid?: string) => hostFor(sid).fileURL(path, cwd);
// No fileStat on the host: assume the file is there (a retry just tries loading it again).
const statOf = (path: string, cwd?: string, sid?: string) => hostFor(sid).fileStat?.(path, cwd) ?? Promise.resolve({ size: 1, mtime: 0 });
const nameOf = (p: string) => bare(p).split("/").pop() || p;

// Last known version of each local file, by path: a row the virtual list remounts draws at once with it, and the stat
// that follows only swaps the URL when the file has changed since.
const fileVersions = new Map<string, string>();
const versionKey = (path: string, cwd?: string, sid?: string) => `${sid ?? ""}\n${cwd ?? ""}\n${path}`;
const withVersion = (url: string, key: string) => (fileVersions.has(key) ? `${url}&v=${fileVersions.get(key)}` : url);

/** mtime-size of a local file (null until known, and for remote URLs); re-checked on every mount and retry. */
function useFileVersion(path: string | null, cwd: string | undefined, sid: string | undefined, attempt: number, onError: () => void) {
  const key = path ? versionKey(path, cwd, sid) : "";
  const [version, setVersion] = useState<string | null>(() => (key ? (fileVersions.get(key) ?? null) : null));
  useEffect(() => {
    if (!path) return;
    let live = true;
    statOf(path, cwd, sid).then(
      (st) => {
        if (!live) return;
        if (!(st.size > 0)) return onError();
        const v = `${st.mtime}-${st.size}`;
        fileVersions.set(key, v);
        setVersion(v);
      },
      () => live && onError(),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onError only changes with attempt
  }, [key, attempt]);
  return path ? version : null;
}

/** 一张图 / 一段视频或音频 / 一份 PDF */
export function ChatMedia({ src, alt }: { src: string; alt?: string }) {
  const session = useContext(SessionContext);
  const cwd = session?.cwd;
  const sid = session?.id;
  const path = localPath(src);
  const k = bare(path ?? src);
  const isVideo = VIDEO.test(k);
  const isAudio = AUDIO.test(k);
  // Agents often post the reply while the file is still being written (a render finishing, an encoder rewriting the
  // mp4), so the first load can hit a missing or half-written file. Retry a few times with backoff, each with a fresh
  // query param so the browser doesn't hand back the cached failure; after that, offer a manual retry.
  const base = path ? rawURL(path, cwd, sid) : src;
  const [attempt, setAttempt] = useState(0);
  const [fail, setFailState] = useState(() => mediaFail.get(base));
  const setFail = (f: Fail | undefined) => {
    if (f) mediaFail.set(base, f);
    else mediaFail.delete(base);
    setFailState(f);
  };
  const onError = () => {
    const f = mediaFail.get(base);
    if (!f?.show && f) return; // already showing the chip; a second report must not restart the backoff
    setFail({ tries: f?.tries ?? 0, show: false });
  };
  const onLoad = () => mediaFail.has(base) && setFail(undefined);
  const done = !!fail && !fail.show && fail.tries >= RETRY_DELAYS.length;
  useEffect(() => {
    if (!fail || fail.show || done) return;
    let live = true;
    const t = setTimeout(
      () => {
        const probe = path
          ? statOf(path, cwd, sid).then((st) => st.size > 0)
          : VIDEO.test(k) || AUDIO.test(k)
            ? Promise.resolve(true) // remote stream: nothing cheaper to ask than trying it again
            : new Promise<boolean>((ok) => {
                const im = new Image();
                im.onload = () => ok(true);
                im.onerror = () => ok(false);
                im.src = `${src}${src.includes("?") ? "&" : "?"}r=${Date.now()}`;
              });
        probe.then(
          (ok) => {
            if (!live) return;
            setFail({ tries: fail.tries + 1, show: ok });
            if (ok) setAttempt((a) => a + 1);
          },
          () => live && setFail({ tries: fail.tries + 1, show: false }),
        );
      },
      // The retry button still waits a moment: a probe answered in a few ms swapped the icon to a spinner and back
      // within a frame or two, which read as a flicker rather than "retrying".
      fail.now ? 400 : RETRY_DELAYS[fail.tries],
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed by fail only
  }, [fail]);
  // The file's version (mtime-size) goes into the URL. Agents keep re-rendering to the same file name, and the page
  // otherwise keeps serving the old bytes: Chromium shares buffered media data between players with the same URL for
  // the life of the page, ignoring Cache-Control (a later message's player got the previous render's bytes spliced with
  // the new file's: a grey box that never plays), and images come from the document's memory cache by URL, so an edited
  // picture kept showing the old one (user report, 2026-12-08). Each version gets its own URL instead.
  const version = useFileVersion(path, cwd, sid, attempt, onError);
  const url = (version ? `${base}&v=${version}` : base) + (attempt && path ? `&r=${attempt}` : "");
  const pending = path != null && !version; // a local file whose version isn't known yet: don't load the old URL
  const name = alt || nameOf(path ?? src);
  if (fail && !fail.show) {
    // Same box while retrying and after giving up: only the icon and the words change, never the height.
    return (
      <button
        type="button"
        disabled={!done}
        title={done ? `${path ?? src}\n${t("media.clickRetry")}` : (path ?? src)}
        onClick={() => {
          // One more probe, right away. The chip stays put (spinner while it runs) and the media only comes back if the
          // file is there: putting the broken <img> back to find out made the row change height twice per click.
          setFail({ tries: RETRY_DELAYS.length - 1, show: false, now: true });
        }}
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/60 px-2 py-1 align-middle text-xs text-muted-foreground enabled:hover:bg-accent"
      >
        {done ? <AlertCircle className="size-3.5 shrink-0 text-bad" /> : <Loader2 className="size-3.5 shrink-0 animate-spin" />}
        <span className="min-w-0 truncate">{done ? t("media.cantOpen", { src: path ?? src }) : t("media.loading", { src: path ?? src })}</span>
        {done && <RotateCw className="size-3.5 shrink-0" />}
      </button>
    );
  }
  let body;
  if (isVideo) {
    body = <ChatVideo key={attempt} url={pending ? undefined : url} ratioKey={base} onError={onError} onLoad={onLoad} />;
  } else if (isAudio) {
    body = (
      <audio
        key={attempt}
        src={pending ? undefined : url}
        controls
        preload="metadata"
        onError={onError}
        onLoadedMetadata={onLoad}
        className="w-80 max-w-full"
      />
    );
  } else if (PDF.test(k)) {
    body = (
      <button
        type="button"
        onClick={() =>
          path && hostFor(sid).openPath ? hostFor(sid).openPath!(path, cwd) : window.open(path ? rawURL(path, cwd, sid) : src, "_blank", "noopener")
        }
        className="inline-flex max-w-full items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-[13px] hover:bg-accent"
      >
        <FileText className="size-4 shrink-0 text-bad" />
        <span className="min-w-0 truncate">{name}</span>
      </button>
    );
  } else {
    body = <ChatImage key={attempt} url={pending ? undefined : url} sizeKey={base} name={name} path={path} cwd={cwd} onError={onError} onLoad={onLoad} />;
  }
  return (
    // 独占一行（flex 不是 inline-flex）：agent 常把图和说明写在同一段（「![图](a.png)\n**a.png**：……」），
    // 行内排的话说明挤到图的右边、和图顶端对齐，很难看（截图里看到的）
    // Videos take the full column: their width is a percentage of this span, and w-fit would size the span from the
    // video's pre-metadata default width (300px), so the reserved box came out half size until the video loaded.
    <span className={cn("my-1 flex max-w-full flex-col items-start gap-0.5", isVideo ? "w-full" : "w-fit")}>
      {body}
      {path && <LocalActions path={path} cwd={cwd} name={name} />}
    </span>
  );
}

// Aspect ratio of every video seen on this page, by URL. A <video> renders at the browser default 300x150 until its
// metadata arrives, then grows to its real size; in the virtualized chat that happens on every remount (scroll the
// row out and back), so the row's height swung by ~170px each time and the list jumped. Reserving the box from a
// known ratio keeps the height fixed: remounts reuse the measured ratio, unseen videos guess 16:9 (most screen
// recordings and renders), which is exact for those and changes at most once for the rest.
const videoRatio = new Map<string, number>();

function ChatVideo({ url, ratioKey, onError, onLoad }: { url?: string; ratioKey: string; onError: () => void; onLoad: () => void }) {
  const [ratio, setRatio] = useState(() => videoRatio.get(ratioKey) ?? 16 / 9);
  return (
    <video
      src={url}
      controls
      preload="metadata"
      onTouchStartCapture={blurComposerIfKeyboardHidden}
      onError={onError}
      onLoadedMetadata={(e) => {
        onLoad();
        const v = e.currentTarget;
        if (!v.videoWidth || !v.videoHeight) return;
        const r = v.videoWidth / v.videoHeight;
        videoRatio.set(ratioKey, r);
        if (Math.abs(r - ratio) > 0.01) setRatio(r);
      }}
      // Same bounds as before (at most 20rem tall, never wider than the column), expressed as a width so the
      // height follows from aspect-ratio and is known before any frame loads.
      style={{ aspectRatio: ratio, width: `min(100%, ${(20 * ratio).toFixed(3)}rem)` }}
      className="h-auto rounded-md border border-border/60 bg-black/5"
    />
  );
}

// The box is reserved from the image's remembered natural size (imageSize.ts): a row with screenshots used to grow in
// steps of ~250px every time the virtual list remounted it (tools/scrolltest/images.mjs).
function ChatImage(props: { url?: string; sizeKey: string; name: string; path: string | null; cwd?: string; onError: () => void; onLoad: () => void }) {
  const { url, sizeKey, name, path, cwd } = props;
  const sessionId = useContext(SessionContext)?.id;
  const [size] = useState(() => imageSize(sizeKey));
  // Same bounds as the classes (at most 18rem tall, 24rem wide, never upscaled), as a width with no percentage in it:
  // the wrapper is w-fit, and a percentage width would be resolved against a wrapper sized from the image itself.
  // `auto w / h` applies the ratio to the content box like a loaded image does, so the height doesn't move on load.
  const style = size
    ? { aspectRatio: `auto ${size.w} / ${size.h}`, width: `min(24rem, ${size.w}px, ${((18 * size.w) / size.h).toFixed(3)}rem)`, height: "auto" }
    : undefined;
  return (
    <img
      src={url}
      alt={name}
      // Not lazy: the list mounts rows beside the screen to measure them, and a lazy image there never loads.
      title={t("media.zoom")}
      style={style}
      onError={props.onError}
      onLoad={(e) => {
        props.onLoad();
        rememberImageSize(sizeKey, e.currentTarget);
      }}
      onClick={(e) => url && openLightbox([{ url, alt: name, path: path ?? undefined, cwd, sessionId }], 0, e.currentTarget)}
      className="max-h-72 max-w-[min(24rem,100%)] cursor-zoom-in rounded-md border border-border/60"
    />
  );
}

/** 本机文件下面那行：文件名 + （App 里）用系统程序打开、在访达里显示 */
function LocalActions({ path, cwd, name }: { path: string; cwd?: string; name: string }) {
  const btn = "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 hover:bg-accent hover:text-foreground";
  const openNative = useChatHost().openNative;
  return (
    <span className="inline-flex max-w-full items-center gap-1 text-xs text-muted-foreground">
      <span className="min-w-0 truncate" title={path}>
        {name}
      </span>
      {openNative && (
        <>
          <button type="button" className={btn} title={t("media.openWithApp")} onClick={() => openNative(path, cwd, false)}>
            <ExternalLink className="size-3.5" /> {t("media.open")}
          </button>
          <button type="button" className={btn} title={path} onClick={() => openNative(path, cwd, true)}>
            <FolderOpen className="size-3.5" /> {navigator.platform.includes("Mac") ? t("media.revealFinder") : t("media.revealFolder")}
          </button>
        </>
      )}
    </span>
  );
}

// ---- 多张图排成网格 ----
// hast 的节点类型（只用到这几个字段；不为了类型多装一个 @types/hast）
type Text = { type: "text"; value: string };
type Element = { type: "element"; tagName: string; properties: Record<string, unknown>; children: ElementContent[] };
type ElementContent = Element | Text | { type: "comment"; value: string };
type RootContent = ElementContent;
type Root = { type: "root"; children: RootContent[] };

// agent 把几张图连着写（每行一张），markdown 里是同一段；中间空一行就是挨着的几段。rehypeImageGroups 把挨着的
// 「只有图」的段落合成一段，Markdown 的 p 组件再用 imageGroup 判断：两张以上、都是图（没有视频 / 音频 / PDF）就画成网格。

const isBlank = (n: ElementContent) => (n.type === "text" && !n.value.trim()) || (n.type === "element" && n.tagName === "br");
const isImageOnly = (n: ElementContent | RootContent): boolean =>
  n.type === "element" &&
  n.tagName === "p" &&
  n.children.some((c) => c.type === "element" && c.tagName === "img") &&
  n.children.every((c) => isBlank(c) || (c.type === "element" && c.tagName === "img"));

export function rehypeImageGroups() {
  const merge = (parent: Root | Element) => {
    const out: typeof parent.children = [];
    let group: Element | null = null;
    for (const c of parent.children) {
      if (isImageOnly(c)) {
        const kids = (c as Element).children.filter((x) => !isBlank(x));
        if (group) group.children.push(...kids);
        else {
          group = { ...(c as Element), children: kids };
          out.push(group);
        }
        continue;
      }
      if (group && c.type === "text" && !c.value.trim()) continue; // 段落之间的换行
      group = null;
      if (c.type === "element") merge(c);
      out.push(c as never);
    }
    parent.children = out as never;
  };
  return (tree: Root) => merge(tree);
}

/** 段落里两张以上图、没有别的（也没有视频 / 音频 / PDF）时，返回这些图 */
export function imageGroup(node: Element | undefined): { src: string; alt: string }[] | null {
  if (!node || !isImageOnly(node)) return null;
  const imgs = node.children.filter((c): c is Element => c.type === "element" && c.tagName === "img");
  const list = imgs.map((i) => ({ src: String(i.properties.src ?? ""), alt: String(i.properties.alt ?? "") }));
  const notImage = (s: string) => !s || VIDEO.test(bare(s)) || AUDIO.test(bare(s)) || PDF.test(bare(s)) || nonMediaPath(s) !== null;
  if (list.length < 2 || list.some((i) => notImage(i.src))) return null;
  return list;
}

/** 多张图：固定大小的方形缩略图，按宽度换行；点开灯箱，能左右翻 */
export function MediaGrid({ items }: { items: { src: string; alt: string }[] }) {
  const session = useContext(SessionContext);
  return (
    <div className="my-1 flex flex-wrap gap-1.5">
      {items.map((it, i) => {
        const path = localPath(it.src);
        const url = path ? rawURL(path, session?.cwd, session?.id) : it.src;
        return (
          <button
            key={i}
            type="button"
            title={it.alt || nameOf(path ?? it.src)}
            onClick={(e) =>
              openLightbox(
                items.map((x) => {
                  const p = localPath(x.src);
                  return {
                    url: p ? withVersion(rawURL(p, session?.cwd, session?.id), versionKey(p, session?.cwd, session?.id)) : x.src,
                    alt: x.alt || nameOf(p ?? x.src),
                    path: p ?? undefined,
                    cwd: session?.cwd,
                    sessionId: session?.id,
                  };
                }),
                i,
                e.currentTarget,
              )
            }
            className="size-28 cursor-zoom-in overflow-hidden rounded-md border border-border/60"
          >
            <GridThumb url={url} path={path} cwd={session?.cwd} sid={session?.id} alt={it.alt} name={it.alt || nameOf(path ?? it.src)} />
          </button>
        );
      })}
    </div>
  );
}

// Failed grid thumbnails by URL, kept across remounts (virtual list) like mediaFail. A plain <img> left a broken-image
// icon with the alt text wrapped beside it, which read as a corrupt picture; the usual cause is a screenshot in the
// system temp folder that has since been cleaned. Same as ChatMedia: retry a few times with backoff (the file may still
// be being written), then show "can't open" inside the same fixed tile, so the grid never changes shape. The probe
// <img> stays invisible, so a retry never flashes the broken icon either.
const gridFail = new Map<string, number>();

function GridThumb(props: { url: string; path: string | null; cwd?: string; sid?: string; alt: string; name: string }) {
  const { url: base, alt, name } = props;
  const [tries, setTriesState] = useState(() => gridFail.get(base));
  // Same as ChatMedia: the file's version in the URL, so an edited image isn't drawn from the page's cache.
  const version = useFileVersion(props.path, props.cwd, props.sid, 0, () => gridFail.get(base) === undefined && setTries(0));
  const url = version ? `${base}&v=${version}` : base;
  const [probe, setProbe] = useState<string | null>(null);
  const setTries = (n: number | undefined) => {
    if (n === undefined) gridFail.delete(base);
    else gridFail.set(base, n);
    setTriesState(n);
  };
  const done = tries !== undefined && tries >= RETRY_DELAYS.length;
  useEffect(() => {
    if (tries === undefined || done) return;
    const t = setTimeout(() => setProbe(`${url}${url.includes("?") ? "&" : "?"}r=${Date.now()}`), RETRY_DELAYS[tries]);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed by tries only
  }, [tries]);
  if (tries === undefined) {
    if (props.path && !version) return null; // version not known yet: don't load the old URL
    return <img src={url} alt={alt} loading="lazy" onError={() => setTries(0)} className="size-full object-cover" />;
  }
  return (
    <span
      title={done ? `${name}\n${t("media.clickRetry")}` : name}
      onClick={(e) => {
        // A failed tile doesn't open the lightbox (it would only show the same broken file); once given up, it retries.
        e.stopPropagation();
        if (done) setTries(RETRY_DELAYS.length - 1);
      }}
      className="relative flex size-full cursor-default flex-col items-center justify-center gap-1 p-2 text-[11px] text-muted-foreground"
    >
      {done ? <AlertCircle className="size-4 shrink-0 text-bad" /> : <Loader2 className="size-4 shrink-0 animate-spin" />}
      <span className="line-clamp-3 break-all text-center">{done ? t("media.cantOpen", { src: name }) : name}</span>
      {done && <RotateCw className="size-3 shrink-0" />}
      {probe && (
        <img
          key={probe}
          src={probe}
          alt=""
          className="absolute size-0 opacity-0"
          onLoad={() => {
            setProbe(null);
            setTries(undefined);
          }}
          onError={() => {
            setProbe(null);
            setTries((tries ?? 0) + 1);
          }}
        />
      )}
    </span>
  );
}
