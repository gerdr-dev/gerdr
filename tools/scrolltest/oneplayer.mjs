// One player at a time (ui/src/lib/onePlayer.ts): two videos and an audio in a reply, played one after another, then
// against g.audio (a message read aloud). Prints what is playing after each step; exits 1 if any step is wrong.
//   node oneplayer.mjs --v1=/abs/1.mp4 --v2=/abs/2.mp4 --a=/abs/a.wav     (each at least 10s)
// In the chat open in the debug instance (setup.mjs).
import { args, launch, open, readEvents, useStore } from "./lib.mjs";

const a = args({ v1: "", v2: "", a: "" });
const { browser, page } = await launch({ width: 1000, height: 1300 });
await open(page);
await useStore(page);
const sid = await page.evaluate(() => {
  const l = window.__store.get().layout;
  const w = l.workspaces.find((x) => x.id === l.active) ?? l.workspaces[0];
  return w.tabs.find((t) => t.id === w.activeTab)?.root.sessionId;
});
const seq = Math.max(...readEvents(sid).map((e) => e.seq)) + 1000;
const text = `![one](${a.v1})\n\n![two](${a.v2})\n\n![sound](${a.a})`;
await page.evaluate(
  ([sid, ev]) => window.__store.applyEvents(sid, ev, false),
  [sid, [
    { seq: seq + 1, ts: Date.now(), kind: "update", update: { sessionUpdate: "agent_message_chunk", messageId: "msg_oneplayer", content: { type: "text", text } } },
    { seq: seq + 2, ts: Date.now(), kind: "turn_end" },
  ]],
);
await page.waitForFunction(() => document.querySelectorAll("video[controls], audio[controls]").length >= 3 && [...document.querySelectorAll("video[controls], audio[controls]")].every((m) => m.readyState >= 1), null, { timeout: 15000 });
await page.evaluate(async (wav) => {
  const url = performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\/src\/lib\/audio\.ts/.test(n));
  window.__audio = await import(url);
  const [v1, v2, au] = document.querySelectorAll("video[controls], audio[controls]");
  // Page-driven players, as a video editor has: a picture and its music, no controls; and a silent moving picture
  const own = (tag, src, muted) => Object.assign(document.body.appendChild(document.createElement(tag)), { src, muted });
  window.__m = { v1, v2, au, clip: own("video", v1.src), music: own("audio", au.src), gif: own("video", v2.src, true) };
  window.__read = "idle";
  window.__speak = (signal) => {
    window.__read = "on";
    const run = (window.__run = (window.__run ?? 0) + 1); // the reading this one ends reports after it began
    const done = (x) => run === window.__run && (window.__read = x);
    window.__audio.playAudio(au.src, signal ? { signal: new AbortController().signal } : undefined).then((end) => done(end ? "ended" : "stopped"), (e) => done(String(e)));
  };
}, a.a);
let bad = 0;
const step = async (name, want, run) => {
  await run();
  await page.waitForTimeout(500);
  const got = await page.evaluate(() => [...Object.entries(window.__m).filter(([, m]) => !m.paused).map(([k]) => k), ...(window.__read === "on" ? ["read"] : [])].join("+"));
  if (got !== want) bad++;
  console.log(`${got === want ? "ok " : "BAD"} ${name}: playing ${got || "nothing"}${got === want ? "" : `, want ${want}`}`);
};
const play = (k) => () => page.evaluate((k) => window.__m[k].play(), k);
// The first two by a click on the picture, as a person does
const press = (n) => () => page.locator("video[controls]").nth(n).click({ position: { x: 60, y: 40 } });
await step("video 1", "v1", press(0));
await step("video 2", "v2", press(1));
await step("audio", "au", play("au"));
await step("video 1 again", "v1", play("v1"));
await step("silent picture leaves it alone", "v1+gif", play("gif"));
await step("page's own clip", "clip+gif", play("clip"));
await step("its music joins", "clip+music+gif", play("music"));
await step("video 2 stops both", "v2+gif", play("v2"));
await step("chime over the video", "v2+gif+read", () => page.evaluate(() => window.__speak(false)));
await step("read aloud", "gif+read", () => page.evaluate(() => window.__speak(true)));
await step("video 1 stops the reading", "v1+gif", play("v1"));
await browser.close();
process.exit(bad ? 1 : 0);
