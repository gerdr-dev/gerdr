// A player out of sight is paused (ui/src/lib/onePlayer.ts): a sound playing in a chat, then another tab, a panel, a
// phone's next page, the App in the background; and what must not stop it:
// scrolling on in the same chat. Exits 1 if any step is wrong.
//   node offscreen.mjs --a=/abs/a.wav --panel=<a panel's folder name> [--phone]     (the sound at least 30s)
// Needs the debug instance with two sessions (setup.mjs), and a panel in it.
import { args, launch, open, readEvents, tab, useStore } from "./lib.mjs";

const a = args({ a: "", panel: "" });
const { browser, page } = await launch(a.phone ? { width: 400, height: 860, mobile: true, scrollbars: false } : { width: 1200, height: 900 });
// A fresh page for each round: the message is only in the page, and coming back from a panel may load the chat anew
const load = async () => {
  await open(page);
  await useStore(page);
  const sid = await page.evaluate(async () => {
    const url = (re) => performance.getEntriesByType("resource").map((e) => e.name).find((n) => re.test(n));
    window.__tabs = await import(url(/\/src\/lib\/actions\/tabs\.ts/));
    const l = window.__store.get().layout;
    const w = l.workspaces.find((x) => x.id === l.active);
    return w.tabs[0].root.sessionId;
  });
  await page.evaluate(() => window.__tabs.selectTab(0));
  await page.waitForTimeout(1000);
  const seq = Math.max(...readEvents(sid).map((e) => e.seq)) + 1000;
  const say = (id, text) => ({ ts: Date.now(), kind: "update", update: { sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "text", text } } });
  await page.evaluate(([sid, ev]) => window.__store.applyEvents(sid, ev, false), [
    sid,
    [{ seq: seq + 1, ...say("msg_offscreen", `![sound](${a.a})\n\n${"A line under it.\n\n".repeat(14)}`) }, { seq: seq + 2, ts: Date.now(), kind: "turn_end" }],
  ]);
  await page.waitForFunction(() => [...document.querySelectorAll("audio[controls]")].some((m) => m.readyState >= 1), null, { timeout: 15000 });
  await page.mouse.click(300, 5); // a person's press: sound may play from now on
};
let bad = 0;
const check = async (name, want) => {
  await page.waitForTimeout(900);
  const [got, seen] = await page.evaluate(() => [!window.__a.paused && window.__a.isConnected, window.__a.parentElement?.checkVisibility({ visibilityProperty: true })]);
  if (got !== want) bad++;
  console.log(`${got === want ? "ok " : "BAD"} ${name}: ${got ? "playing" : "paused"}${seen ? "" : ", hidden"}`);
};
// Its own page-driven <audio> next to it too: never drawn, so it is its surroundings that go out of sight
const start = async (own) => {
  await page.waitForFunction(() => [...document.querySelectorAll("audio[controls]")].some((m) => m.checkVisibility({ visibilityProperty: true })), null, { timeout: 8000 });
  await page.evaluate(async (own) => {
    const shown = [...document.querySelectorAll("audio[controls]")].find((m) => m.checkVisibility({ visibilityProperty: true }));
    let el = shown;
    if (own) {
      el = shown.parentElement.querySelector("audio:not([controls])") ?? shown.parentElement.appendChild(document.createElement("audio"));
      if (!el.src) el.src = shown.src;
    }
    window.__a = el;
    await el.play();
  }, own);
  await check(`${own ? "page's own" : "player"} started`, true);
};
const panel = (key) => page.evaluate((key) => window.__store.setWorkPanel("default", key), key);
const vis = (v) => page.evaluate((v) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
  document.dispatchEvent(new Event("visibilitychange"));
}, v);
for (const own of [false, true]) {
  await load();
  await start(own);
  await page.evaluate(() => {
    const sc = window.__a.closest("[data-chat-scroller], [data-virtuoso-scroller]");
    sc.scrollTop += window.__a.parentElement.getBoundingClientRect().bottom - sc.getBoundingClientRect().top + 60;
  });
  await check("scrolled past in its chat", true);
  await tab(page, 2);
  await check("another tab", false);
  await tab(page, 1);
  await check("back again (stays paused)", false);
  await start(own);
  await vis("hidden");
  await check("App in the background", false);
  await vis("visible");
  if (a.panel) {
    await start(own);
    await panel(a.panel);
    await check("a panel in front", false);
    if (a.shot) await page.screenshot({ path: a.shot });
    await page.evaluate(() => window.__store.showCodePanel());
  }
}
await browser.close();
process.exit(bad ? 1 : 0);
