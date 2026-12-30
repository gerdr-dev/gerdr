// Does the page say so when the network is bad (components/ConnStatus.tsx ConnNotice, store.behind): the line along the
// top, and a toast only once the connection is gone for 20 s? Six phones at once,
// each with its own kind of line in front of /ws; about 45 s.
//   node badnet.mjs [--shot=<dir>]
import path from "node:path";
import { args, launch, open } from "./lib.mjs";

const o = args();
const T = /重连|econnecting|连不上|连接断了|onnect/;
const { browser } = await launch();
const t0 = Date.now();

// Each case: what the line does from `start()` on, and how long after that the notice may take (null = never shown)
const cases = {
  // The connection stays open and nothing comes through any more, then the line recovers
  silent: { max: 16500, start: (l) => (l.hold = true), end: (l) => l.release() },
  // The connection drops and is back at once, but what was missed doesn't arrive
  catchup: { max: 7500, start: (l) => ((l.holdNew = true), l.drop()), end: (l) => l.release() },
  // Back for 2 s at a time, never long enough for the news to get through
  flapping: { max: 9000, start: (l) => ((l.holdNew = true), l.drop(), (l.timer = setInterval(() => l.drop(), 2500))), end: (l) => (clearInterval(l.timer), l.release()) },
  // Gone, and no new one gets through: the line first, then the toast
  lost: { max: 7500, loud: true, start: (l) => ((l.refuse = true), l.drop()), end: (l) => (l.refuse = false) },
  healthy: { max: null, start: () => {}, end: () => {} },
  // A blip: dropped once, comes back and catches up
  blip: { max: null, start: (l) => l.drop(), end: () => {} },
};

async function run(name, c) {
  const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(name, "page error:", e.message));
  const l = { hold: false, holdNew: false, live: null, queue: [] };
  l.drop = () => l.live?.close();
  l.release = () => {
    l.hold = l.holdNew = false;
    for (const f of l.queue.splice(0)) f();
  };
  await page.routeWebSocket(/\/ws\?/, (ws) => {
    if (l.refuse) return ws.close();
    const server = ws.connectToServer();
    l.live = ws;
    if (l.holdNew) l.hold = true;
    server.onMessage((m) => (l.hold ? l.queue.push(() => l.live === ws && ws.send(m)) : ws.send(m)));
  });
  await open(page);
  const notice = () => page.locator("[data-conn-line]");
  const toast = () => page.locator("[data-sonner-toast]").filter({ hasText: T }).first();
  if (await notice().isVisible()) return [name, false, "shown before the network went bad"];
  c.start(l);
  const at = Date.now();
  const shown = await notice()
    .waitFor({ state: "visible", timeout: c.max ?? 22000 })
    .then(() => Date.now() - at, () => null);
  if (shown !== null && (await toast().isVisible())) return [name, false, "a toast came with the line"];
  let text = "the line";
  if (shown !== null && o.shot) await page.waitForTimeout(500).then(() => page.screenshot({ path: path.join(o.shot, `${name}.png`) }));
  if (c.loud) {
    const up = await toast().waitFor({ state: "visible", timeout: 20000 }).then(() => Date.now() - at, () => null);
    if (up === null) return [name, false, "no toast"];
    text += `, a toast after ${up} ms`;
    if (await notice().isVisible()) return [name, false, "the line stayed under the toast"];
  }
  c.end(l);
  if (c.max === null) return [name, shown === null, shown === null ? "nothing shown" : `shown after ${shown} ms: ${text}`];
  if (shown === null) return [name, false, `nothing shown in ${c.max} ms`];
  const back = Date.now();
  const gone = await (c.loud ? toast() : notice())
    .waitFor({ state: "hidden", timeout: 15000 })
    .then(() => Date.now() - back, () => null);
  return [name, gone !== null, `shown after ${shown} ms: ${text}; ${gone === null ? "never went away" : `gone ${gone} ms after recovery`}`];
}

const res = await Promise.all(Object.entries(cases).map(([n, c]) => run(n, c).catch((e) => [n, false, e.message])));
for (const [n, ok, why] of res) console.log(ok ? "ok  " : "FAIL", n.padEnd(9), why);
console.log(`${Math.round((Date.now() - t0) / 1000)} s`);
await browser.close();
process.exit(res.every((r) => r[1]) ? 0 : 1);
