// Dropping on a pane's title bar or its middle takes its place; two panes of one tab trade places; the edges split.
//   SCROLLTEST_DIR=… SCROLLTEST_PORT=… node dropreplace.mjs [--shots=dir]
// Needs a layout of three tabs in one workspace: [p1 | p2], [p3], [p4] (pane ids as named), each with its conversation.
import { args, launch, open, useStore } from "./lib.mjs";

const a = args();
const { browser, page } = await launch({ width: 1400, height: 860 });
// The hints are checked in Chinese; the headless browser asks for English
await page.addInitScript(() => Object.defineProperty(navigator, "language", { get: () => "zh-CN" }));
await page.addInitScript(() => Object.defineProperty(navigator, "languages", { get: () => ["zh-CN"] }));
await open(page);
await useStore(page);
const tabs = () =>
  page.evaluate(() => {
    const l = window.__store.get().layout;
    const show = (n) => (n.type === "pane" ? n.id : `[${show(n.a)} ${n.dir === "row" ? "|" : "/"} ${show(n.b)}]`);
    const w = l.workspaces.find((w) => w.id === l.active);
    return w.tabs.map((t) => (t.id === w.activeTab ? "*" : "") + show(t.root)).join(" ");
  });
const bar = (id) => page.locator(`[data-pane-id="${id}"] [data-pane-bar]`).first();
const rowOf = (id) => page.locator(`[data-side-row="${id}"]`).first();
const at = async (loc, fx, fy) => {
  const b = await loc.boundingBox();
  return [b.x + b.width * fx, b.y + b.height * fy];
};
let bad = 0;
async function drag(name, from, to, hint, want) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + 10, from[1] + 10);
  await page.mouse.move(...to, { steps: 8 });
  await page.waitForTimeout(250);
  const said = await page.locator("[data-over-page] span").first().innerText().catch(() => "");
  if (a.shots) await page.screenshot({ path: `${a.shots}/${name}.png` });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const got = await tabs();
  const ok = got === want && said === hint;
  if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} ${name}: "${said}" ${got}${ok ? "" : `   want "${hint}" ${want}`}`);
}
const pane = (id) => page.locator(`[data-pane-id="${id}"]`).first();
console.log("start", await tabs());
const title = async (id) => { const b = await bar(id).boundingBox(); return [b.x + 60, b.y + b.height / 2]; };
await drag("row-to-title", await at(rowOf("p3"), 0.4, 0.5), await title("p1"), "替换", "*[p3 | p2] p1 p4");
await drag("row-to-middle", await at(rowOf("p4"), 0.4, 0.5), await at(pane("p2"), 0.5, 0.5), "替换", "*[p3 | p4] p2 p1");
await drag("pane-to-pane", await title("p3"), await at(pane("p4"), 0.5, 0.5), "交换位置", "*[p4 | p3] p2 p1");
await drag("row-to-edge", await at(rowOf("p1"), 0.4, 0.5), await at(pane("p4"), 0.5, 0.85), "放到下面", "*[[p4 / p1] | p3] p2");
// A conversation with no pane (a panel's row, startSessionSplitDrag), over one that is running: that one isn't stopped
const stops = [];
page.on("request", (r) => /shutdown/.test(r.url()) && stops.push(r.url()));
const loose = await page.evaluate(async () => {
  const url = (re) => performance.getEntriesByType("resource").map((e) => e.name).find((n) => re.test(n));
  const actions = await import(url(/\/src\/lib\/actions\.ts/));
  const at = () => window.__store.get().layout.workspaces[0];
  const find = (n, id) => (n.type === "pane" ? n.id === id && n : find(n.a, id) || find(n.b, id));
  const sid = at().tabs.map((t) => find(t.root, "p2")).find(Boolean).sessionId;
  actions.closeAt("p2");
  await new Promise((r) => setTimeout(r, 300));
  return sid;
});
stops.length = 0;
const handle = await page.evaluateHandle(() => document.querySelector('[data-side-row="p1"]'));
await page.evaluate(async ([el, sid]) => {
  const u = performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\/src\/components\/TabDrag\.tsx/.test(n));
  const { startSessionSplitDrag } = await import(u);
  el.addEventListener("pointerdown", (e) => (e.stopPropagation(), startSessionSplitDrag(e, sid, { label: "loose" })), { capture: true, once: true });
}, [handle, loose]);
const before = await page.evaluate(() => window.__store.get().layout.workspaces[0].tabs.length);
const r = await at(rowOf("p1"), 0.4, 0.5);
await page.mouse.move(...r);
await page.mouse.down();
await page.mouse.move(r[0] + 10, r[1] + 10);
await page.mouse.move(...(await title("p3")), { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(400);
const end = await page.evaluate((sid) => {
  const w = window.__store.get().layout.workspaces[0];
  const all = (n) => (n.type === "pane" ? [n] : [...all(n.a), ...all(n.b)]);
  const front = all(w.tabs.find((t) => t.id === w.activeTab).root);
  return { tabs: w.tabs.length, shown: front.some((p) => p.sessionId === sid), gone: !front.some((p) => p.id === "p3"), kept: w.tabs.some((t) => all(t.root).some((p) => p.id === "p3")) };
}, loose);
const fine = end.shown && end.gone && end.kept && end.tabs === before + 1 && !stops.length;
if (!fine) bad++;
console.log(`${fine ? "ok " : "BAD"} no-pane-row-to-title:`, JSON.stringify(end), `stopped ${stops.length}`);
await browser.close();
process.exit(bad ? 1 : 0);
