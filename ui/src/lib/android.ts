// 跑在安卓 App（仓库里的 android/，一个 WebView 加载远程访问的地址）里时，壳注入的那条线。另一半在
// android/app/src/main/java/io/github/zbysir/gerdr/Bridge.kt，消息格式两边要对得上（docs/dev/ANDROID.md「桥」）：
// JSON 字符串、按 t 分派。**对不上是完全静默的**（返回键 400ms 后按「没处理」走、通知点开不跳）。
//
// 和桌面 App 那条（native.ts，Electron 的 gerdrNative）是两回事：形状不一样（这边是字符串、t 字段），
// 能做的事也不一样，分开写。
//
// 壳用 addWebMessageListener 注入 gerdrAndroid，**只对它连的那台服务器的 origin 注入** —— 所以「有这个对象」
// 就是「我在 App 里，而且是 App 认的那台」。对象在页面脚本跑之前就在了，模块顶层读一次就够。

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { t } from "./i18n";
import { api, type PushRegistration } from "./api";
import { hasAsk, watchAsks } from "@gerdr/chat/askkeys";
import { focusSession } from "./actions";
import { navBackInPane } from "./actions/nav";
import { toggleOverview } from "./overview";
import { codeShown, get, prefOf, set, useStore, visibleSessions } from "./store";
import { dialogOver, isPhone, keyboardUp } from "./phone";
import { watchImeLift } from "./imeLift";
import { offerShare, type Shared } from "./share";

export type AndroidMsg = { t: string; [k: string]: unknown };

type Port = { postMessage(data: string): void; onmessage: ((e: { data: string }) => void) | null };

// The iOS App (ios/, WebViewController.swift) injects `gerdrIOS` with the same shape and message format, only on
// its server's origin too. It answers a subset (hello, theme, open, setup, login, copyImage, notify, focus…); the rest
// is Android's alone (back and volume keys, self-update…), so those stay behind isAndroid(). `notify` differs: the iOS
// App can't fetch its notices, so it gives the page what the computer needs to send them (syncPush).
const g0 = globalThis as unknown as { gerdrAndroid?: Port; gerdrIOS?: Port };
const port = g0.gerdrAndroid ?? g0.gerdrIOS;
const subs = new Map<string, Set<(m: AndroidMsg) => void>>();
/** 每一类消息最近的那一条：后挂上的组件（设置是点开才挂的）也拿得到，不用等壳再发一次 */
const last = new Map<string, AndroidMsg>();

/** In the Android App. Android-only shell features (keys, LAN, notifications, update) check this. */
export const isAndroid = () => !!g0.gerdrAndroid;

/** In the iOS App (docs/dev/IOS.md). */
export const isIOSApp = () => !g0.gerdrAndroid && !!g0.gerdrIOS;

/** In either phone App: a shell that takes `open`, `setup`, `copyImage`… */
export const isApp = () => !!port;

export function postAndroid(m: AndroidMsg) {
  port?.postMessage(JSON.stringify(m));
}

/**
 * 订阅壳发来的某一类消息，挂上时有最近一条就先回调一次。返回退订函数。
 * replay = false 给「事件」类（按键、返回、通知点开）：补发最近一条等于凭空再按一次。
 */
export function onAndroid(t: string, f: (m: AndroidMsg) => void, replay = true): () => void {
  let s = subs.get(t);
  if (!s) subs.set(t, (s = new Set()));
  s.add(f);
  const m = replay ? last.get(t) : undefined;
  if (m) f(m);
  return () => {
    s.delete(f);
  };
}

if (port) {
  port.onmessage = (e) => {
    let m: AndroidMsg;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    last.set(m.t, m);
    subs.get(m.t)?.forEach((f) => f(m));
  };
}

/**
 * Does this App route over the LAN (the "LAN / relay" label, Settings' route line)? Android always; iOS when its
 * hello reply says `lan` (iOS 17+, an https address). A hook because that reply lands after the first render.
 */
export function useLanRoute(): boolean {
  const [on, setOn] = useState(() => isAndroid() || androidCan("lan"));
  useEffect(() => (isIOSApp() ? onAndroid("hello", (m) => setOn(m.lan === true)) : undefined), []);
  return on;
}

/**
 * This Gerdr in the person's default browser (the shell hands the URL to the system): the iOS App can't use passkeys itself (an App's signature can't
 * list every user's domain, docs/dev/IOS.md "Passkey"), so adding one, or signing in with one, happens there.
 * The browser has its own cookies: it starts on the pairing page.
 */
/**
 * A short haptic tick, like the system's long-press feedback: through the App (Bridge.kt performHapticFeedback,
 * WebViewController.swift UIImpactFeedbackGenerator), else navigator.vibrate where the browser has it. An App older
 * than the "haptic" message ignores it.
 */
export function haptic() {
  if (port) postAndroid({ t: "haptic" });
  else navigator.vibrate?.(30);
}

export function openInBrowser(url = location.origin + "/") {
  postAndroid({ t: "open", url });
}

/** Does the shell say (in its hello reply) that it can do this? An older App doesn't know newer messages. */
export const androidCan = (feature: string) => last.get("hello")?.[feature] === true;

/**
 * Put an image on the phone's clipboard through the shell (MainActivity.copyImage): WebView's navigator.clipboard
 * can't write images, its promise just never settles. Sends the bytes rather than the URL, since only the page is
 * signed in to fetch them. Rejects with the shell's error, or after 15s without an answer.
 */
export async function androidCopyImage(blob: Blob) {
  const data = await new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });
  await new Promise<void>((ok, no) => {
    const timer = setTimeout(() => (off(), no(new Error(t("android.noAnswer")))), 15000);
    const off = onAndroid(
      "copyImage",
      (m) => {
        clearTimeout(timer);
        off();
        if (m.ok) ok();
        else no(new Error(String(m.error ?? t("android.copyFailed"))));
      },
      false,
    );
    postAndroid({ t: "copyImage", data, mime: blob.type || "image/png" });
  });
}

/**
 * Send the App's own log (Log.kt) to the computer, which keeps it as a file for an agent to read; resolves with its
 * path. For when a connection failed and there's no cable at hand: the log says how each attempt went on the phone.
 */
export async function androidSendLog(): Promise<string> {
  const m = await new Promise<AndroidMsg>((ok, no) => {
    const timer = setTimeout(() => (off(), no(new Error(t("android.noAnswer")))), 15000);
    const off = onAndroid("log", (m) => (clearTimeout(timer), off(), ok(m)), false);
    postAndroid({ t: "log" });
  });
  if (typeof m.data !== "string") throw new Error(String(m.error ?? ""));
  return (await api.sendAppLog({ data: m.data, version: String(m.version ?? "") })).path;
}

type Call = { title: string; onHangUp?: () => void };
const calls = new Set<Call>();
let callSent = false;

/** Tell the shell whether any call is going on (the latest begun one names the notification). */
function syncCall() {
  const now = [...calls].pop();
  if (!now && !callSent) return;
  callSent = !!now;
  postAndroid(now ? { t: "call", on: true, title: now.title } : { t: "call", on: false });
}

/**
 * A live voice call going on in the page (an add-on's g.call.begin). In the Android App the call then keeps going with
 * the App in the background or the phone locked: the shell holds an "in a call" foreground service (CallService) with
 * a hang-up button, doesn't pause the WebView, and keeps the screen on. The button calls onHangUp, which should hang
 * up and end the call. Returns the function that ends it (safe to call twice). Elsewhere (a browser, the iOS App, an
 * Android App older than the `call` message) it does nothing.
 */
export function beginCall(opts: { title?: string; onHangUp?: () => void } = {}): () => void {
  if (!isAndroid() || !androidCan("call")) return () => {};
  const c: Call = { title: opts.title ?? "", onHangUp: opts.onHangUp };
  calls.add(c);
  syncCall();
  return () => {
    if (calls.delete(c)) syncCall();
  };
}

// The notification's hang-up button: every call in the page hangs up (there is one in practice)
onAndroid("call", (m) => m.op === "hangup" && [...calls].forEach((c) => c.onHangUp?.()), false);

/** Wait (up to 3 s) for the shell's hello reply, which says what it can do (androidCan). */
export async function shellReady(): Promise<boolean> {
  if (!port) return false;
  for (let i = 0; i < 30 && !last.get("hello"); i++) await new Promise((r) => setTimeout(r, 100));
  return !!last.get("hello");
}

/** What this phone calls its biometrics: Face ID / Touch ID on iOS, fingerprint / face unlock on Android. */
export const biometricName = () => t(isIOSApp() ? "android.bioIOS" : "android.bioAndroid");

/**
 * Turn on re-verifying with Face ID / a fingerprint for this device: the shell makes its App key and registers it
 * (`enroll`), then signs one challenge with it (`appkey`) so the person sees the Face ID / fingerprint prompt they
 * agreed to. Registering binds the device (a temporary one from a pairing code becomes permanent, auth.SetAppKey),
 * so it only happens when the person chose it (KeepDevice.tsx); it used to run silently after every pairing, which
 * left no way to use a phone just for the moment. The server only takes the key within minutes of a presence proof
 * (whoami appKeyFresh): a pairing, a passkey, or an approval on the computer.
 *
 * `enroll` has no reply (older shells too), so this polls whoami for the key. Cancelling the Face ID prompt
 * afterwards doesn't undo it: the key is registered either way.
 */
export async function enrollAppKey(): Promise<void> {
  postAndroid({ t: "enroll" });
  let ok = false;
  for (let i = 0; i < 30 && !ok; i++) {
    await new Promise((r) => setTimeout(r, 500));
    ok = !!(await api.remoteWhoami().catch(() => null))?.appKey;
  }
  if (!ok) throw new Error(t("android.enrollFailed", { bio: biometricName() }));
  await new Promise<void>((done) => {
    const timer = setTimeout(() => (off(), done()), 60000);
    const off = onAndroid(
      "appkey",
      () => {
        clearTimeout(timer);
        off();
        done();
      },
      false,
    );
    postAndroid({ t: "appkey" });
  });
}

let noticeFocus = 0;

async function focusFromNotice(m: AndroidMsg) {
  const id = m.session;
  if (typeof id !== "string" || !id) return;
  const request = ++noticeFocus;
  // The phone may have been asleep when the task started. Read its owner before deciding which panel should open.
  if (!get().sessions[id]) {
    const session = await api.sessionSummary(id).catch(() => null);
    if (request !== noticeFocus || !session) return;
    if (!get().sessions[id]) set((s) => ({ sessions: { ...s.sessions, [id]: session } }));
  }
  set({ dialog: null, drawer: false, workPeek: null });
  focusSession(id);
}

/**
 * A box the page puts the caret in by itself brings the keyboard up only once the page has been touched (Chromium), so
 * the new-conversation page did as it was opened, but not when the App started on it. Until that first touch the shell
 * raises it. An App from before this message leaves the box waiting for a tap.
 */
function raiseKeyboard() {
  if (navigator.userActivation?.hasBeenActive) return;
  if (document.activeElement?.matches("input, textarea, [contenteditable='true']")) postAndroid({ t: "showKeyboard" });
}

/**
 * 页面起来之后接上壳：hello（壳收到它才有往回发的通道）、局域网候选、返回键、通知点开、音量键。
 * App.tsx 在 boot 之后调一次。
 */
export function initAndroid() {
  if (!port) return;
  // 热更新会再调一次（App 的 effect 重跑，或者这个模块整个重新执行）：先把上一次挂的拆掉，不然每更新一次
  // 就多一份 —— 按一下音量键跳两格、返回键回两次。挂在 globalThis 上，模块重新执行了也找得到上一次的
  const g = globalThis as unknown as { __gerdrAndroidOff?: () => void };
  g.__gerdrAndroidOff?.();
  const focusOff = onAndroid("focus", focusFromNotice, false);
  if (isIOSApp()) {
    // iOS: hello, the colour around the safe area, notifications and a tap on one. No back / volume keys, and WebKit
    // doesn't stretch the page like Android's WebView (gateStretch)
    document.documentElement.classList.add("ios-app");
    const shareOff = onAndroid("share", (m) => offerShare(m as unknown as Shared), false);
    postAndroid({ t: "hello", share: true });
    syncAndroidTheme();
    // LAN candidates as on Android (the shell ignores them where it can't route: before iOS 17, a debug address)
    sendLan();
    const onVis = () => document.visibilityState === "visible" && sendLan();
    document.addEventListener("visibilitychange", onVis);
    const edgeOff = watchEdgeSwipe();
    const pushOff = syncPush();
    g.__gerdrAndroidOff = () => {
      document.removeEventListener("visibilitychange", onVis);
      edgeOff();
      pushOff();
      shareOff();
      focusOff();
    };
    return;
  }
  document.documentElement.classList.add("android");
  // ime: this page moves its chat along with the sliding soft keyboard (lib/imeLift.ts), so the shell resizes the
  // WebView once per slide instead of on its first frame
  // share: it asks which conversation files shared by other apps are for (lib/share.ts)
  postAndroid({ t: "hello", ime: true, share: true });
  syncAndroidTheme();
  sendLan();
  // 局域网 IP 会变（换 Wi-Fi、DHCP）：回到前台时再报一次，壳会拿新候选重探
  const onVisible = () => document.visibilityState === "visible" && sendLan();
  document.addEventListener("visibilitychange", onVisible);
  const offs = [
    onAndroid("back", () => postAndroid({ t: "back", handled: closeTop() || navBackInPane() || openMenu() }), false),
    focusOff,
    onAndroid("key", (m) => (volumeKey(m.k === "up" ? "ArrowUp" : "ArrowDown"), syncMedia()), false),
    onAndroid("update", updateReady),
    onAndroid("share", (m) => offerShare(m as unknown as Shared), false),
    watchImeLift(),
  ];
  // Media events don't bubble, but they do go through the capture phase
  for (const ev of MEDIA_EVENTS) document.addEventListener(ev, syncMedia, true);
  playing = false;
  syncMedia();
  // What decides whether the volume keys are arrows right now (syncArrows): the keyboard coming up or going (focus,
  // viewport height), a menu / list opening (Radix portals land on <body>), a question card, the focused pane
  const arrowOffs = watchArrows();
  const keepOff = syncKeepConnected();
  document.addEventListener("touchstart", gateStretch, { capture: true, passive: true });
  raiseKeyboard(); // a box drawn before this ran
  document.addEventListener("focusin", raiseKeyboard);
  g.__gerdrAndroidOff = () => {
    document.removeEventListener("focusin", raiseKeyboard);
    document.removeEventListener("touchstart", gateStretch, true);
    document.documentElement.style.overscrollBehavior = "";
    for (const ev of MEDIA_EVENTS) document.removeEventListener(ev, syncMedia, true);
    arrowOffs();
    keepOff();
    document.removeEventListener("visibilitychange", onVisible);
    offs.forEach((off) => off());
  };
}

/** Someone has this conversation in front of them: the iOS App takes its notification off the lock screen. */
export function noticeSeen(session: string) {
  if (isIOSApp()) postAndroid({ t: "seen", session });
}

/**
 * The iOS App's background notifications: the computer sends them through Apple (server/apppush.go), so it needs this
 * phone's push token and the key to seal them with. The App has both and the page is signed in, so the page passes
 * them on: at every start (iOS may have changed the token) and when the switch in Settings is turned.
 * "start" also makes iOS ask whether Gerdr may notify, the first time.
 */
function syncPush(): () => void {
  let told: string | undefined;
  const offHello = onAndroid("hello", (m) => m.notify && postAndroid({ t: "notify", op: "start" }));
  const offNotify = onAndroid("notify", (m) => {
    const push = m.on && m.perm ? (m.push as PushRegistration | undefined) : null;
    if (push === undefined) return; // iOS hasn't given the token yet: another message comes with it
    const now = JSON.stringify(push);
    if (now === told) return;
    told = now;
    (push ? api.pushOn(push) : api.pushOff()).catch(() => (told = undefined));
  });
  return () => (offHello(), offNotify());
}

/**
 * Labs "stay connected in the background" (config keepConnected, per device): tell the shell, which then leaves the
 * WebView running and its renderer as important as the App when it goes to the background (MainActivity
 * keepConnected), so /ws keeps delivering and the page is current when it comes back. Sent after each hello reply
 * (the shell keeps it too, for the next start) and on every change; only to Apps whose hello says they take it.
 */
function syncKeepConnected(): () => void {
  let sent: boolean | undefined;
  const send = () => {
    if (!androidCan("keepConnected")) return;
    const on = !!prefOf(get(), "keepConnected");
    if (on === sent) return;
    sent = on;
    postAndroid({ t: "keepConnected", on });
  };
  const offHello = onAndroid("hello", () => ((sent = undefined), send()));
  const offStore = useStore.subscribe((s, p) => (s.device !== p.device || s.config !== p.config) && send());
  return () => (offHello(), offStore());
}

/**
 * Android 12+ WebView stretches the whole page when a drag runs past an edge, even when nothing can scroll — drag
 * the header and the entire UI squashes. The effect is gated only by the root's overscroll-behavior (inner
 * scrollers chain their overscroll to it), so a fixed `none` in CSS would also kill the stretch at the end of the
 * chat list, which should stay. Decide per gesture instead: no scrollable element under the finger → no stretch.
 * Set on touchstart; the compositor picks it up a frame later, before the drag gets past the touch slop.
 */
function gateStretch(e: TouchEvent) {
  let el = e.target instanceof Element ? e.target : null;
  let scrolls = false;
  for (; el && el !== document.documentElement; el = el.parentElement) {
    const s = getComputedStyle(el);
    const y = /auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1;
    const x = /auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1;
    if (x || y) {
      scrolls = true;
      break;
    }
  }
  document.documentElement.style.overscrollBehavior = scrolls ? "" : "none";
}

/**
 * 局域网直连的候选（`https://192.168.x.x:7878`）递给壳。换路是壳的事、**不换 origin**：壳按本页域名对这些地址做
 * TLS 握手（真证书、验域名），通了就让连接从那儿走，地址栏、cookie、passkey 全不变（docs/dev/ANDROID.md「局域网直连」）。
 * 服务端每次现报（IP 会变），没开直连口时是空的。
 */
async function sendLan() {
  try {
    const r = await fetch("/api/remote/lan", { credentials: "same-origin" });
    if (!r.ok) return;
    // pinned / relay: a server reached without a domain, on its peer port (docs/dev/MULTIHOST.md "Phones without a
    // domain"): the shell checks these against the pinned certificate and falls back to the relay address
    const { origins, pinned, relay } = (await r.json()) as { origins?: string[]; pinned?: boolean; relay?: string };
    if (origins?.length || relay) postAndroid({ t: "lan", origins: origins ?? [], pinned: !!pinned, relay: relay || undefined });
  } catch {
    /* 拿不到就不直连，照走中继 */
  }
}

/**
 * 系统栏（状态栏 / 导航栏）是壳画的，底色跟着页面走，不然浅色主题顶上一条黑。读计算后的背景色（token 只在 index.css
 * 一处），所以要在 .dark 类落到 <html> 上**之后**调。
 */
export function syncAndroidTheme() {
  if (!port) return;
  const bg = getComputedStyle(document.body).backgroundColor;
  if (!bg) return;
  postAndroid({ t: "theme", bg, light: !document.documentElement.classList.contains("dark") });
}

/**
 * 返回键：先收最上面那一层（和桌面上按 Esc 同一个顺序），没东西可收就回 false，壳把 App 退到后台（不是关掉）。
 * **不往会话里发 Esc** —— 返回键是「离开」的意思，替人打断 agent 正在干的事不对。
 */
function closeTop(): boolean {
  // Everything that floats over the page closes on Esc, and the framework knows which one is on top: Radix keeps its
  // layers (dialogs, sheets, dropdown menus, selects, popovers) in one stack and only the topmost takes an Esc that
  // reaches document; the lightbox and the right-click menu take it on window first, and the phone drawer after
  // Radix. Each one that closes (or takes the Esc as a step back inside itself, Settings' search) cancels it, which is
  // how we know back was used. So send the Esc and read that, instead of listing kinds of overlay here (a list missed
  // the composer's mode / model dropdown: back went past it). Sent on document, not to the focused element: the
  // composer's own Esc interrupts the agent, which back must never do. No `code`: with one it reads as a key on a
  // hardware keyboard (@gerdr/chat device.ts physicalKey) and menus would start showing shortcut keys.
  const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(esc);
  if (esc.defaultPrevented) return true;
  const s = get();
  if (s.dialog) return (set({ dialog: null }), true);
  if (s.drawer) return (set({ drawer: false }), true);
  // 软键盘开着：先收键盘（输入框失焦）
  const a = document.activeElement as HTMLElement | null;
  if (a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT")) return (a.blur(), true);
  // The overview (进行中) covers the main view like a page of its own, with a ← in its bar: back does what that ← does.
  // Only while Code is what's shown: on a panel the overview is still on behind it, and back there closed Code's
  // overview out of sight (reported: switched to the Superagent panel, back left 进行中 in Code)
  if (s.overview.on && codeShown(s)) return (toggleOverview(false), true);
  return false;
}

/**
 * Labs "back opens the side menu" (config backOpensMenu, per device): with nothing left to close, back opens the
 * phone's drawer instead of sending the App to the background. Back again closes it (closeTop), so back never leaves
 * the App while this is on; the home gesture still does. Only where the drawer is the menu (a phone-sized window).
 */
function openMenu(): boolean {
  if (!prefOf(get(), "backOpensMenu") || !isPhone()) return false;
  set({ drawer: true });
  return true;
}

const EDGE = 20; // px from the left edge a touch must start within, about iOS's own back-swipe zone
const EDGE_GO = 40; // px rightwards that make it a back

/**
 * The iOS App's back: a swipe in from the left edge, as in iOS apps, does what Android's back key does (closeTop,
 * then the side menu) while the Labs switch is on. Done in the page, not the shell, so it works with the App as
 * installed: the shell turns WebKit's own edge swipe off (allowsBackForwardNavigationGestures), so the touch reaches us.
 * Caught on window in the capture phase and its moves kept from everything below, so the main view's pager
 * (swipePager) doesn't also drag the previous conversation in. A touch that turns out vertical is let go (a scroll).
 * An open drawer is left alone: swiping right towards it shouldn't close it.
 */
function watchEdgeSwipe(): () => void {
  let x0 = 0;
  let y0 = 0;
  let id: number | undefined;
  let done = false;
  const start = (e: TouchEvent) => {
    id = undefined;
    const p = e.touches[0];
    if (e.touches.length !== 1 || p.clientX > EDGE || !prefOf(get(), "backOpensMenu") || get().drawer) return;
    ({ clientX: x0, clientY: y0 } = p);
    id = p.identifier;
    done = false;
  };
  const move = (e: TouchEvent) => {
    if (id === undefined) return;
    const p = [...e.touches].find((t) => t.identifier === id);
    if (!p || e.touches.length !== 1) return void (id = undefined);
    const dx = p.clientX - x0;
    const dy = Math.abs(p.clientY - y0);
    if (dy > 12 && dy > dx) return void (id = undefined); // a scroll that happened to start at the edge
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
    if (!done && dx > EDGE_GO) {
      done = true;
      if (!closeTop() && !navBackInPane()) openMenu();
    }
  };
  const end = () => void (id = undefined);
  window.addEventListener("touchstart", start, { capture: true, passive: true });
  window.addEventListener("touchmove", move, { capture: true, passive: false });
  window.addEventListener("touchend", end, { capture: true, passive: true });
  window.addEventListener("touchcancel", end, { capture: true, passive: true });
  return () => {
    window.removeEventListener("touchstart", start, true);
    window.removeEventListener("touchmove", move, true);
    window.removeEventListener("touchend", end, true);
    window.removeEventListener("touchcancel", end, true);
  };
}

const MEDIA_EVENTS = ["play", "playing", "pause", "ended", "emptied"];
let playing = false;

/**
 * Tell the shell whether a video / audio in the page is playing: while one is, the volume keys stay volume keys
 * instead of turning into ↑ / ↓ (MainActivity.dispatchKeyEvent). Rescans the DOM rather than trusting the event's
 * element: a player the virtual chat list unmounts is paused off-document, and that pause never reaches us. The
 * rescan on every volume key catches up with that case (that one press is lost, the next one is volume again).
 */
function syncMedia() {
  const now = [...document.querySelectorAll<HTMLMediaElement>("video, audio")].some((m) => !m.paused && !m.ended);
  if (now === playing) return;
  playing = now;
  postAndroid({ t: "media", playing: now });
}

/** An open dropdown / menu (Radix Select, DropdownMenu): it holds the focus and takes arrows. */
const openList = () => document.querySelector<HTMLElement>('[role="listbox"][data-state="open"], [role="menu"][data-state="open"]');

/**
 * Volume keys are ↑ / ↓ only while there's something to move through: the soft keyboard is up (history, the cursor,
 * the / and @ lists), a dropdown is open, or the focused session's agent is asking a question. The rest of the time
 * (reading a chat, the session list) they are volume keys again: asked for, an always-on remap made the volume
 * impossible to change. The shell can't ask the page in the middle of a key press, so the page keeps it told.
 */
let arrows: boolean | undefined;
function syncArrows() {
  const now = keyboardUp() || !!openList() || (!dialogOver() && visibleSessions(get().layout, isPhone()).some(hasAsk));
  if (now === arrows) return;
  arrows = now;
  postAndroid({ t: "arrows", on: now });
}

function watchArrows() {
  arrows = undefined;
  let raf = 0;
  const later = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(syncArrows);
  };
  document.addEventListener("focusin", later);
  document.addEventListener("focusout", later);
  window.visualViewport?.addEventListener("resize", later);
  const mo = new MutationObserver(later);
  mo.observe(document.body, { childList: true });
  const offAsks = watchAsks(later);
  // The drawer isn't a portal on <body> like the dialogs (the observer above): watch the store for it
  const offStore = useStore.subscribe((s, p) => (s.layout !== p.layout || s.overview !== p.overview || s.drawer !== p.drawer) && later());
  syncArrows();
  return () => {
    cancelAnimationFrame(raf);
    document.removeEventListener("focusin", later);
    document.removeEventListener("focusout", later);
    window.visualViewport?.removeEventListener("resize", later);
    mo.disconnect();
    offAsks();
    offStore();
  };
}

/**
 * A volume key is an arrow key press (the setting can turn it off), dispatched where a real one lands: the focused
 * element, so the desktop's rules apply unchanged. Typing in a box → that box (history, the cursor, the / and @ lists);
 * focus in a dialog → the dialog; nothing focused → bubbles to the focused pane's ChatView, which gives it to a
 * waiting question unless a [role=dialog] is open (the phone's drawer says role="dialog" too).
 * An open dropdown takes it even when its focus is off.
 */
function volumeKey(key: "ArrowUp" | "ArrowDown") {
  const list = openList();
  const a = document.activeElement;
  const target = list && !list.contains(a) ? list : (a ?? document.body);
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }));
}

/** The App's self-update (AppUpdate.kt) as the shell reports it; Settings draws it (AndroidSettings). */
export type AndroidUpdate = {
  version: string;
  phase: "idle" | "checking" | "downloading" | "ready" | "installing";
  latest: string;
  progress: number;
  error: string;
  checkedAt: number;
};

/**
 * A new App downloaded by itself: offer to install it, once per version (installing needs a tap on Android anyway).
 * Closed with ✕ it stays closed for that version, also across reopening the App (it showed on every start before
 * and the person found it intrusive, 2026-12-14); Settings → Android still offers the install.
 */
const DISMISSED = "gerdr.androidUpdateDismissed";
let offered = "";
function updateReady(m: AndroidMsg) {
  const u = m as unknown as AndroidUpdate;
  if (u.phase !== "ready" || !u.latest || offered === u.latest) return;
  offered = u.latest;
  if (localStorage.getItem(DISMISSED) === u.latest) return;
  toast(t("android.updateReady", { version: u.latest }), {
    id: "android-update",
    duration: Infinity,
    closeButton: true,
    onDismiss: () => localStorage.setItem(DISMISSED, u.latest),
    description: t("android.updateReadyDesc", { version: u.version }),
    action: { label: t("common.install"), onClick: () => postAndroid({ t: "update", op: "install" }) },
  });
}
