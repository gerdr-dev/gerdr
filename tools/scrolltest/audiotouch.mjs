// Phone: a drag that starts on an audio player in the chat couldn't leave the bottom, every step was pulled back to the
// end (user's screen recording, 2026-11-29). Chromium's built-in media controls take the touch: the page gets no
// touchstart / touchmove / touchend for it, only pointermoves and a pointercancel (pointerType "touch") as the pan
// starts, then the scroll events and a scrollend. The list never knew a finger was down and put each scroll back.
//   node audiotouch.mjs [--up=40] [--hold=400] [--src=/tmp/gerdr-scrolltest-tone.wav] [--height=860]
// In the chat open in the debug instance (on a phone screen tab() opens the sidebar over it), appends an agent message
// with an audio player at the end, sits at the bottom, drags from the player's middle (--up px, finger moving down = the chat scrolling up), holds still --hold ms, drags --up px more and lifts. 1s later
// the chat must be off the end by about the drag, with the jump-to-bottom button showing. Then a plain drag back down
// to the end from the player must follow the bottom again.
// Without --src it writes a 5s tone there first; any audio file the server can read will do.
import fs from "node:fs";
import { args, launch, open, readEvents, useStore } from "./lib.mjs";

const a = args({ up: 40, hold: 400, src: "/tmp/gerdr-scrolltest-tone.wav", height: 860 });
if (!fs.existsSync(a.src)) {
  // 5s of a 250Hz tone, 8kHz mono 16-bit
  const n = 8000 * 5;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin((i * 2 * Math.PI * 250) / 8000)), 44 + i * 2);
  fs.writeFileSync(a.src, b);
}
const { browser, ctx, page } = await launch({ width: 400, height: a.height, dpr: 3, scrollbars: false, mobile: true });
await open(page);
await useStore(page);
const cdp = await ctx.newCDPSession(page);
const sid = await page.evaluate(() => {
  const l = window.__store.get().layout;
  const w = l.workspaces.find((x) => x.id === l.active) ?? l.workspaces[0];
  return w.tabs.find((t) => t.id === w.activeTab)?.root.sessionId;
});
const seq = Math.max(...readEvents(sid).map((e) => e.seq)) + 1000;
const para = "这是一段用来占位置的说明文字，长度大概是一两行，模拟 agent 在音频前后写的解释。".repeat(2);
const events = [
  { seq: seq + 1, ts: Date.now(), kind: "update", update: { sessionUpdate: "agent_message_chunk", messageId: "msg_scrolltest_audio", content: { type: "text", text: `${para}\n\n![测试用的声音](${a.src})\n\n${para}` } } },
  { seq: seq + 2, ts: Date.now(), kind: "turn_end" },
];
await page.evaluate(([sid, ev]) => window.__store.applyEvents(sid, ev, false), [sid, events]);
await page.waitForTimeout(1500);

const state = () =>
  page.evaluate(() => {
    const sc = [...document.querySelectorAll("[data-chat-scroller]")].find((x) => !x.closest(".invisible"));
    const au = sc.querySelector("audio");
    const r = au?.getBoundingClientRect();
    const v = sc.getBoundingClientRect();
    return {
      off: sc.scrollHeight - sc.clientHeight - sc.scrollTop,
      button: !!document.querySelector("button svg.lucide-arrow-down"),
      // The player's middle, if it's on screen and nothing (the composer) is over it
      audio: r && r.height && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === au && r.y > v.y && r.bottom < v.bottom ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null,
    };
  });
const s0 = await state();
if (!s0.audio) throw new Error("no audio player on screen");
if (s0.off > 2) throw new Error(`not at the bottom before the drag (${Math.round(s0.off)}px off)`);
const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
const drag = async (x, from, to) => {
  const n = Math.max(4, Math.round(Math.abs(to - from) / 8));
  for (let i = 1; i <= n; i++) {
    await touch("touchMove", x, from + ((to - from) * i) / n);
    await page.waitForTimeout(16);
  }
};
const { x, y } = s0.audio;
await touch("touchStart", x, y);
await drag(x, y, y + a.up);
await page.waitForTimeout(a.hold);
await drag(x, y + a.up, y + 2 * a.up);
const down = await state();
await touch("touchEnd", x, y);
await page.waitForTimeout(1000);
const after = await state();
// Pulled back: each scroll put on the end again, so the chat ends near the end whatever the drag
const left = after.off > a.up && after.button;
console.log(
  `drag from the audio player, ${2 * a.up}px with a ${a.hold}ms hold: ${Math.round(down.off)}px off the bottom with the finger down; 1s after lifting ${Math.round(after.off)}px, button ${after.button ? "shown" : "hidden"}`,
);

// Back down to the end, again from the player: the chat must follow the bottom again
let back = true;
if (left) {
  const s1 = await state();
  if (s1.audio) {
    await touch("touchStart", s1.audio.x, s1.audio.y);
    await drag(s1.audio.x, s1.audio.y, s1.audio.y - (s1.off + 60));
    await touch("touchEnd", s1.audio.x, s1.audio.y);
    await page.waitForTimeout(1000);
    const s2 = await state();
    back = s2.off <= 2 && !s2.button;
    console.log(`dragged back down from the player: ${Math.round(s2.off)}px off the bottom, button ${s2.button ? "shown" : "hidden"}`);
  } else console.log("(the player is off screen or covered after the drag, back-down check skipped: use a smaller --up)");
}
await browser.close();
process.exit(left && back ? 0 : 1);
