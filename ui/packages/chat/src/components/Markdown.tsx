import { useContext, useSyncExternalStore } from "react";
import remarkCjkFriendly from "remark-cjk-friendly";
import { defaultComponents, defaultRehypePlugins, defaultRemarkPlugins, type Components, type StreamdownProps } from "streamdown";
import { MessageResponse } from "../ai/message";
import { hostFor, useChatHost } from "../host";
import { bareFileName, fileExists, localHref, onFileExists, rehypePaths } from "../paths";
import { ChatMedia, imageGroup, localPath, MediaGrid, nonMediaPath, rehypeImageGroups } from "./ChatMedia";
import { SessionContext } from "./sessionContext";
import { useStreamFade } from "./streamFade";
import type { ChatSession } from "../types";

/**
 * 对话里的 Markdown：在 streamdown 默认那套之外，把本地路径变成可点的（点了原地打开，见 FileViewer）。
 *
 * 插件和 components 都放模块级：streamdown 拿 components 里的函数当组件类型，渲染里现建的话每次都是「换了个组件」，
 * 整棵子树卸掉重挂（代码块的横向滚动、选中的字全丢）。cwd 走 context，组件身份才能不变。
 * 我们的插件排在默认那几个后面：harden / sanitize 跑完了才加 data-gerdr-path，不会被它们清掉。
 */
const rehypePlugins = [...Object.values(defaultRehypePlugins), rehypePaths, rehypeImageGroups];

// GFM by default also reads a pair of single tildes as strikethrough, so a sentence naming two home paths
// (`~/.claude.json、~/.codex/config.toml`) came out crossed through. Only `~~text~~` strikes now.
//
// CommonMark won't close `**` that follows punctuation when a letter comes right after it, so the common
// `**还在处理中。**SG 生产里…` (Chinese puts no space after 。) showed its asterisks as text. remark-cjk-friendly relaxes
// that rule next to CJK characters; it changes how emphasis is tokenized, so it goes before GFM.
const remarkPlugins = [
  remarkCjkFriendly,
  ...Object.values({
    ...defaultRemarkPlugins,
    gfm: [(defaultRemarkPlugins.gfm as [any, object])[0], { singleTilde: false }],
  }),
  remarkCjkAutolinks,
] as StreamdownProps["remarkPlugins"];

// GFM's bare-URL links run until whitespace, and Chinese has none: `打开 https://a.com/app，注册账号。` linked the
// whole rest of the sentence. A bare URL now ends at the first full-width / CJK punctuation mark (never legal in a
// URL unencoded, unlike CJK letters: `https://zh.wikipedia.org/wiki/中国` stays whole). Written links (`[x](url)`,
// `<url>`) are left alone: their end is explicit.
const cjkPunct = /[　-〿！-／：-＠［-｀｛-･‘’“”…—]/;

function remarkCjkAutolinks() {
  return (tree: any, file: any) => {
    const src = String(file?.value ?? "");
    const walk = (node: any) => {
      const kids = node.children;
      if (!Array.isArray(kids)) return;
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (k.type !== "link") {
          walk(k);
          continue;
        }
        const text = k.children?.length === 1 && k.children[0].type === "text" ? (k.children[0].value as string) : null;
        const start = k.position?.start?.offset;
        if (text == null || start == null || src[start] === "[" || src[start] === "<") continue;
        const cut = text.search(cjkPunct);
        if (cut <= 0) continue;
        const head = text.slice(0, cut);
        const tail = text.slice(cut);
        // The url carries the same text after a scheme GFM may have added (www. → http://www., mail → mailto:).
        const at = k.url.lastIndexOf(text);
        if (at < 0 || at + text.length !== k.url.length) continue;
        k.url = k.url.slice(0, at) + head;
        k.children[0].value = head;
        const next = kids[i + 1];
        if (next?.type === "text") next.value = tail + next.value;
        else kids.splice(i + 1, 0, { type: "text", value: tail });
      }
    };
    walk(tree);
  };
}

const DefaultA = (defaultComponents as Record<string, any>).a ?? "a";

const pathLink = "cursor-pointer text-brand underline decoration-brand/40 underline-offset-2 hover:decoration-brand";

function A(props: any) {
  const session = useContext(SessionContext);
  const host = useChatHost();
  const path: string | undefined = props["data-gerdr-path"] ?? localHref(props.href);
  if (!path || !host.openPath) {
    if (!host.onLink || !props.href) return <DefaultA {...props} />;
    // The host may take a link over (an app page link opens in its own view instead of a new tab)
    return (
      <span className="contents" onClickCapture={(e) => host.onLink!(props.href, e.nativeEvent) && (e.preventDefault(), e.stopPropagation())}>
        <DefaultA {...props} />
      </span>
    );
  }
  return (
    <PathLink path={path} cwd={session?.cwd}>
      {props.children}
    </PathLink>
  );
}

/**
 * A local path in a reply: click opens it in the host's viewer, ⌥-click (Alt-click) beside the chat. data-gerdr-file /
 * data-gerdr-cwd let the host's right-click menu offer both, which is where people find the ⌥-click.
 */
function PathLink({ path, cwd, children }: { path: string; cwd?: string; children: React.ReactNode }) {
  const host = useChatHost();
  const session = useContext(SessionContext);
  return (
    <a
      href="#"
      title={path}
      className={pathLink}
      data-gerdr-file={path}
      data-gerdr-cwd={cwd}
      data-gerdr-session={session?.id}
      onClick={(e) => {
        e.preventDefault();
        host.openPath?.(path, cwd, { beside: e.altKey });
      }}
    >
      {children}
    </a>
  );
}

/**
 * A path that may go on across spaces (paths.ts PathHit.long): one link to the long path once the server says it is
 * there, until then (or if not) the short links inside as they were.
 */
function Span(props: any) {
  const long: string | undefined = props["data-gerdr-long"];
  if (!long) {
    const { node: _node, ...rest } = props;
    return <span {...rest} />;
  }
  return (
    <LongPath long={long} node={props.node}>
      {props.children}
    </LongPath>
  );
}

function LongPath({ long, node, children }: { long: string; node: any; children: React.ReactNode }) {
  const session = useContext(SessionContext);
  const found = useSyncExternalStore(onFileExists, () => fileExists(long, session?.cwd ?? "", session?.id));
  if (!found) return <>{children}</>;
  return (
    <PathLink path={long} cwd={session?.cwd}>
      {hastText(node)}
    </PathLink>
  );
}

// 图片语法引用的图 / 视频 / 音频 / PDF（ChatMedia）；连着几张图排成网格
// Image syntax pointing at a local non-media file (a .tsx, a .md) becomes a file link instead of a failed image.
function Img(props: any) {
  const session = useContext(SessionContext);
  const src = String(props.src ?? "");
  const file = hostFor(session?.id).openPath ? nonMediaPath(src) : null;
  if (file)
    return (
      <PathLink path={file} cwd={session?.cwd}>
        {props.alt || file.split("/").pop()}
      </PathLink>
    );
  return <ChatMedia src={src} alt={props.alt} />;
}

function P({ node, children, ...rest }: any) {
  const group = imageGroup(node);
  if (group) return <MediaGrid items={group} />;
  return <p {...rest}>{children}</p>;
}

const DefaultCode = (defaultComponents as Record<string, any>).code ?? "code";

const hastText = (n: any): string => (n?.type === "text" ? n.value : (n?.children ?? []).map(hastText).join(""));

/**
 * `! 命令` 里的命令（acpx.ShellHint 教 agent 这么写）。两条都要满足，不然正文里冒出不该有的「运行」（都是用户报的）：
 * - `!` 后面有空格：Claude Code 原话和我们的提示都是 `! <command>`；代码里的取反 `!Se()`、`!opts.isInteractive()` 从来不带空格。
 *   代价是 agent 写成 `!ls` 时不出按钮（少见；输入框里敲 `!ls` 不走这里）。
 * - 命令以像命令开头的字起头（字母、数字、路径、引号、$）：说起这个功能时写的「`! 命令`」「`! <command>`」不算。
 */
function bangCommand(text: string): string | null {
  const m = /^!\s+([\w./~$"'(-][\s\S]*)$/.exec(text.trim());
  return m ? m[1].trim() : null;
}

// 行内代码：`! 命令` 旁边画「运行」。字从 hast 节点里取：路径插件可能把里面改成了链接
// A bare file name (`README.md:45`) becomes a link once the server confirms it's in the session directory.
//
// A `! command` is drawn from its text, never the path plugin's links: a path in a command is part of what runs, and
// clicking it opened the file instead. One longer than a short line becomes the same card as a block of `! ` lines
// (CommandRows): left in the sentence it wrapped into a paragraph of code with links in it, breaking `--body-file`
// across two lines, and the Run button ended up after the last fragment (user report).
const LONG_COMMAND = 60;

const isWholeURL = (t: string) => /^https?:\/\/[^\s`<>"]+$/i.test(t.trim());

function InlineCode(props: any) {
  const session = useContext(SessionContext);
  const text = hastText(props.node);
  const cmd = bangCommand(text);
  const name = session?.cwd && hostFor(session?.id).openPath ? bareFileName(text) : undefined;
  const found = useSyncExternalStore(onFileExists, () => (name && session?.cwd ? fileExists(name, session.cwd, session.id) : undefined));
  const code = <DefaultCode {...props} />;
  if (name && found)
    return (
      <PathLink path={name} cwd={session?.cwd}>
        {code}
      </PathLink>
    );
  // A whole URL in backticks (`http://127.0.0.1:8765`) is a link too, through the same host.onLink as any other: agents
  // often write the address of a server they started that way, and copying it out of the code was the only way in
  const url = !cmd && isWholeURL(text) ? text.trim() : undefined;
  if (url) return <A href={url}>{code}</A>;
  const actions = cmd && session ? hostFor(session.id).codeActions?.(cmd, "bang", session) : undefined;
  if (!actions) return code;
  if (cmd!.length > LONG_COMMAND || cmd!.includes("\n")) return <CommandRows cmds={[cmd!]} session={session!} />;
  return (
    <>
      <DefaultCode {...props}>{text}</DefaultCode>
      <span className="ml-1 inline-flex align-middle">{actions}</span>
    </>
  );
}

/**
 * 代码块：每一行都是 `! 命令` 时（命令长、或者一次给好几条时 agent 会写成块），整块换成一张命令列表：一条命令一行，
 * 「运行」在那一行右边，平时淡着、指过去才亮（手机上没有悬停，常亮）。原来是代码块照画、下面再堆一排按钮把命令重抄一遍，
 * 同一条命令出现两次，看着乱（用户报的）。
 * 普通的 bash 代码块不加：那多半是给人看的、或者 agent 自己要跑的，点一下就跑太冒失。
 */
function CodeBlock(props: any) {
  const session = useContext(SessionContext);
  const host = useChatHost();
  const text = hastText(props.node);
  // A language the host draws itself (```chart)
  const lang = /language-([\w-]+)/.exec(String(props.className ?? props.node?.properties?.className ?? ""))?.[1];
  const custom = lang ? host.codeBlocks?.[lang] : undefined;
  if (custom) return <>{custom(text.replace(/\n$/, ""))}</>;
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const cmds = lines.map(bangCommand);
  if (!session || !host.codeActions || !cmds.length || cmds.some((c) => !c)) return <DefaultCode {...props} />;
  return <CommandRows cmds={cmds as string[]} session={session} />;
}

/**
 * Commands to run, one a row, Run on its right (faint until pointed at; always on a phone, which has no hover): a code
 * block of `! ` lines, or one long inline `! command`. Spans only, styled as blocks: the inline one sits inside a <p>.
 */
function CommandRows({ cmds, session }: { cmds: string[]; session: ChatSession }) {
  const host = useChatHost();
  return (
    // 外框、字号、行距都和普通代码块一家：挂上同样的 data-streamdown，index.css 里 .gerdr-md 那几条（字号 0.86em、行距 1.5、
    // 淡底、单层框）一并套上；原来自己写 text-sm + 24px 行高，比旁边的代码块大一号、行距也松（用户报的）
    <span data-streamdown="code-block" className="my-4 flex flex-col rounded-xl border border-border">
      <span data-streamdown="code-block-body" className="block font-mono">
        {cmds.map((c, i) => (
          <span key={i} className="group/cmd -mx-1.5 flex min-w-0 items-start gap-2 rounded-md px-1.5 hover:bg-muted/60">
            <span className="shrink-0 font-semibold text-brand">!</span>
            {/* 长命令折行显示全：要跑的东西得让人看全了再点，截成一行加省略号的话后半截看不到 */}
            <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{c}</span>
            <span className="shrink-0 font-sans opacity-40 transition-opacity group-hover/cmd:opacity-100 [@media(hover:none)]:opacity-100">
              {host.codeActions?.(c, "bang", session)}
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}

// react-markdown 默认会把 file:// 这类地址清掉；本机路径原样留给 ChatMedia（它只拿来拼 /api/fs/raw 的参数）。
// 宿主自己的地址（/_app/…、/api/…，localPath 不当成文件的那些）也留着：清掉了链接就没有 href、点不动，宿主的 onLink 也收不到
const urlTransform = (url: string) => (localPath(url) !== null || /^https?:|^mailto:|^#|^\/(?!\/)/i.test(url) ? url : "");

// Windows paths in a link / image destination (`](C:\a\.b\x.png)`, `](<C:\a b\x.png>)`, `](file:///C:/x.png)`), fixed in the
// text before it is parsed: a backslash is markdown's escape (`\.` becomes `.`, the path breaks), and the drive letter reads
// as a protocol (`c:`), which rehype-harden blocks outright: written /C:/… with forward slashes it passes as a path
// (localPath drops the leading /).
const winDest = /\]\((<?)(?:file:\/\/\/?)?\/?([a-zA-Z]:[\\/][^)>\n]*)(>?)\)/g;
// A path from the home folder (`](~/Gerdr/x.png)`): rehype-harden reads ~/… as a relative address and blocks an image
// there, so it goes in as /~/… (localPath drops the leading /, the server expands ~). Written from home is how a path
// is the same on every computer (a Mac's /Users/x, a Windows C:\Users\x): what agents write for shared folders.
const homeDest = /\]\((<?)~\//g;
// A file URL (`](file:///Users/x/a.go#L10-L20)`, how some agents link every file they mention): rehype-harden blocks
// the file: protocol outright, whatever allowedProtocols says, so each one came out as grey "a.go [blocked]". It goes
// in as the bare path; localHref / localPath read that as a local file (a Windows one is then fixed by winDest below).
const fileDest = /\]\((<?)file:\/\/(?=\/)/g;
// A relative link (`](maersk-scm.md)`, `](docs/a.md)`, how a skill's SKILL.md points at the files beside it): rehype-harden
// blocks a bare name outright, so it came out as grey "maersk-scm.md [blocked]" (user report). Only ./ and ../ pass. A
// skill's text as Claude Code sends it begins "Base directory for this skill: <dir>": its links are files in that
// directory, not the session's, so they become absolute there. Elsewhere a bare name becomes ./name, which the link
// opens from the session's directory like any ./ path. Something that reads as a web address (`](example.com)`) is
// left alone, blocked as before rather than opened as a missing file.
const relDest = /\]\((<?)(?![a-zA-Z][\w+.-]*:|[#/~<?\s])([^)\s>]+)(>?)\)/g;
const webHost = /^[\w-]+(\.[\w-]+)*\.(com|org|net|io|dev|cn|ai|co|app|me|so|sh)(\/|$)/i;
const skillBase = /^\s*Base directory for this skill: (\/\S+)/;
const joinPath = (dir: string, rel: string) => {
  const out = dir.replace(/\/+$/, "").split("/");
  for (const part of rel.split("/")) {
    if (part === "..") out.length > 1 && out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
};
const fixRelativeLinks = (md: string) => {
  if (!md.includes("](")) return md;
  const base = skillBase.exec(md)?.[1];
  const fix = (text: string) =>
    text.replace(relDest, (m, a: string, p: string, b: string) => {
      if (webHost.test(p)) return m;
      if (base) return `](${a}${joinPath(base, p)}${b})`;
      return p.startsWith(".") ? m : `](${a}./${p}${b})`;
    });
  // Not inside code: a fenced block or `inline code` showing a Markdown link is shown as written (an unclosed fence,
  // still streaming, counts as code to the end)
  return md
    .split(codeSpans)
    .map((part, i) => (i % 2 ? part : fix(part)))
    .join("");
};
const codeSpans = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;

export const fixWindowsPaths = (md: string) => {
  if (md.includes("](file://") || md.includes("](<file://")) md = md.replace(fileDest, "]($1");
  if (md.includes("](~/") || md.includes("](<~/")) md = md.replace(homeDest, (_m, a: string) => `](${a}/~/`);
  md = md.includes(":\\") || md.includes(":/") ? md.replace(winDest, (_m, a: string, p: string, b: string) => `](${a}/${p.replace(/\\/g, "/")}${b})`) : md;
  return fixRelativeLinks(md);
};

const components: Components = { a: A, span: Span, img: Img, p: P, inlineCode: InlineCode, code: CodeBlock };

// One number per plugin object, so the key changes exactly when the set of plugin objects does
const pluginIds = new WeakMap<object, number>();
let nextPluginId = 0;
const pluginsKey = (plugins?: StreamdownProps["plugins"]) =>
  Object.values(plugins ?? {})
    .map((p) => {
      if (!pluginIds.has(p)) pluginIds.set(p, ++nextPluginId);
      return pluginIds.get(p);
    })
    .join();

export function Markdown({ children, streaming = false }: { children: string; streaming?: boolean }) {
  const plugins = useChatHost().useMarkdownPlugins?.(children);
  const fade = useStreamFade(streaming);
  return (
    <MessageResponse
      // MessageResponse redraws only when the text changes: other plugins from the host (one it loaded afterwards) need
      // a new key
      key={pluginsKey(plugins)}
      plugins={plugins}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={urlTransform}
      // Mending half-written markdown (closing a link, a bold, a code fence the stream hasn't reached yet) is for text
      // still coming in. Left on for a finished reply, a lone "[" in it (the key ⇧⌘[ in a table) read as a link never
      // closed, and "](streamdown:incomplete-link)" was appended to the reply's end as text.
      parseIncompleteMarkdown={streaming}
      {...fade}
    >
      {fixWindowsPaths(children)}
    </MessageResponse>
  );
}
