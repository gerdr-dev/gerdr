// node sendstop.mjs on a debug instance with an idle chat open. Hold the HTTP reply and
// the two log events apart so each intermediate button state has time to paint on mobile.
import assert from "node:assert/strict";
import { launch, open, useStore } from "./lib.mjs";

const { browser, page } = await launch({ width: 380, height: 820, mobile: true });
try {
  await open(page);
  await useStore(page);
  const box = page.locator("textarea[data-composer]:visible").first();
  const id = await box.getAttribute("data-session");
  const send = page.locator("button:has(svg.lucide-arrow-up):visible");
  const stop = page.locator("button:has(svg.lucide-square):visible");
  const check = async (stage, running) => {
    await page.waitForTimeout(100);
    assert.deepEqual([await send.count(), await stop.count()], running ? [0, 1] : [1, 0], stage);
  };

  let accept;
  await page.route("**/sessions/*/send", (route) => {
    const messageId = route.request().postDataJSON().id;
    accept = () => route.fulfill({ json: { messageId, steered: false } });
  });
  for (const order of ["ack first", "user first", "turn already over"]) {
    await box.fill("hi");
    const request = page.waitForRequest("**/sessions/*/send");
    await send.tap();
    const { id: messageId, content } = (await request).postDataJSON();
    const push = (...kinds) => page.evaluate(({ id, messageId, content, kinds }) => {
      const s = window.__store, seq = s.transcript(id).lastSeq;
      s.applyEvents(id, kinds.map((kind, i) => ({ kind, seq: seq + i + 1, ts: Date.now(), messageId, content })), false);
    }, { id, messageId, content, kinds });

    await check("sending", true);
    if (order === "user first") await push("user");
    if (order === "turn already over") await push("user", "turn_start", "turn_end");
    await accept();
    await check(order, order !== "turn already over");
    if (order !== "turn already over") {
      if (order === "ack first") await push("user");
      await check("between user and turn_start", true);
      await push("turn_start");
      await check("running", true);
      await push("turn_end");
      await check("idle", false);
    }
    console.log("PASS", order);
  }
} finally {
  await browser.close();
}
