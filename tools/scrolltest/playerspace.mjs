// Space on a video in a chat plays / pauses it (ui/src/lib/onePlayer.ts): after a click and a drag on its timeline and
// with the focus on the player, while the focused pane is another conversation and while it is the video's own. It must
// not scroll the chat, nor be typed into a composer. Keys typed outside any box don't reach a composer at all; a click
// on the conversation's empty space puts the caret back.
//   node gen.mjs --turns=2 && make dev, then node playerspace.mjs     (gen.mjs's clips at least 20s; exits 1 on a miss)
// Lays the video session and the text one side by side in the debug instance's page.
import { launch, open, useStore } from "./lib.mjs";

const { browser, page } = await launch({ width: 1400, height: 1000 });
await open(page);
await useStore(page);
let bad = 0;
for (const focus of ["right", "left"]) {
  await page.evaluate((focus) => {
    const leaf = (id, sessionId) => ({ type: "pane", id, sessionId });
    const root = { type: "split", id: "s1", dir: "row", ratio: 0.5, a: leaf("left", "bbbbvideos001"), b: leaf("right", "cccctext00001") };
    window.__store.setLayout(() => ({ version: 1, active: "w1", workspaces: [{ id: "w1", name: "default", activeTab: "t1", tabs: [{ id: "t1", focus, root }] }] }));
  }, focus);
  await page.waitForFunction(() => document.querySelectorAll("textarea").length >= 2 && [...document.querySelectorAll("video[controls]")].some((v) => v.readyState >= 1), null, { timeout: 15000 });
  await page.waitForTimeout(800);
  const v = page.locator("video[controls]").last();
  await v.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const box = await v.boundingBox();
  const y = box.y + box.height - 20; // the timeline
  const at = (f) => box.x + box.width * f;
  const state = () => v.evaluate((v) => ({ playing: !v.paused, time: v.currentTime, top: Math.round(v.getBoundingClientRect().top), typed: [...document.querySelectorAll("textarea")].map((t) => t.value).join("") }));
  const step = async (name, ready) => {
    await v.evaluate((v) => v.pause());
    await page.mouse.move(at(0.5), box.y + 40);
    await page.waitForTimeout(200);
    await ready();
    await page.waitForTimeout(300);
    const s = [await state()];
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press("Space");
      await page.waitForTimeout(350);
      s.push(await state());
    }
    const ok = !s[0].playing && s[0].time > 0 && s[1].playing && !s[2].playing && s.every((x) => x.top === s[0].top && x.typed === "");
    if (!ok) bad++;
    console.log(`${ok ? "ok " : "BAD"} focused pane ${focus}, ${name}: ${s.map((x) => `${x.playing ? "playing" : "paused"} ${x.time.toFixed(1)}s top ${x.top} typed ${JSON.stringify(x.typed)}`).join(" → ")}`);
    await page.evaluate(() => [...document.querySelectorAll("textarea")].forEach((t) => ((Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "")), t.dispatchEvent(new Event("input", { bubbles: true })))));
  };
  await step("timeline clicked", () => page.mouse.click(at(0.3), y));
  await step("timeline dragged", async () => {
    await page.mouse.move(at(0.3), y);
    await page.mouse.down();
    await page.mouse.move(at(0.6), y, { steps: 6 });
    await page.mouse.up();
  });
  await step("player focused", () => v.evaluate((v) => v.focus()));
  await v.evaluate((v) => v.focus());
  for (const [name, want, ready] of [
    ["a letter on the player goes nowhere", "", () => {}],
    ["after a click on empty space it is typed", "a", () => page.mouse.click(box.x + box.width / 2, box.y - 8)],
  ]) {
    await ready();
    await page.keyboard.press("a");
    await page.waitForTimeout(200);
    const { typed } = await state();
    if (typed !== want) bad++;
    console.log(`${typed === want ? "ok " : "BAD"} focused pane ${focus}, ${name}: ${JSON.stringify(typed)}`);
  }
  await page.keyboard.press("Backspace");
}
await browser.close();
process.exit(bad ? 1 : 0);
