// A pane's ⋯ menu → "Open a browser on the right": the pane narrows while the menu is still fading out, and the fading
// menu jumped along with its button, over the chat (a user's recording). It has to fade out where it was.
//   node menujump.mjs          (needs no conversation: it opens terminals)
// Then the menu is opened again, to check it does follow its button to the new place once open.
import fs from "node:fs";
import path from "node:path";
import { DIR, PORT, launch } from "./lib.mjs";

const { browser, page } = await launch({ width: 1400, height: 900 });
const tok = fs.readFileSync(path.join(DIR, "token"), "utf8").trim();
await page.goto(`http://127.0.0.1:${PORT}/auth?token=${tok}&next=/`);
await page.locator("[data-pane-id]").first().waitFor({ timeout: 30000 });
await page.waitForTimeout(1500);
// In a tab of its own with two terminals (a new-session screen is replaced by the browser instead of split; splitting a
// tab's only pane mounts it anew, which takes the menu away at once).
await page.locator('button:has(svg.lucide-square-terminal), button:has(svg.lucide-terminal)').first().click();
const dots = page.locator('[data-pane-id]:visible button[data-slot="dropdown-menu-trigger"]:has(svg.lucide-ellipsis)').last();
await page.waitForTimeout(1500);
await dots.click();
await page.locator('[role="menuitem"]').first().click();
await page.waitForTimeout(1500);
const button = await dots.elementHandle();
const buttonX = () => button.evaluate((b) => Math.round(b.getBoundingClientRect().right));
const menuRight = () => page.evaluate(() => Math.round(document.querySelector('[role="menu"]').parentElement.getBoundingClientRect().right));

await button.click();
await page.waitForTimeout(500);
const before = { button: await buttonX(), menu: await menuRight() };
await page.evaluate(() => {
  window.__menu = [];
  const tick = () => {
    const m = document.querySelector('[role="menu"]');
    if (m) window.__menu.push([m.dataset.state, Math.round(m.parentElement.getBoundingClientRect().right), +getComputedStyle(m).opacity]);
    requestAnimationFrame(tick);
  };
  tick();
});
await page.locator('[role="menuitem"]:has(svg.lucide-globe)').first().click();
await page.waitForTimeout(800);
const frames = (await page.evaluate(() => window.__menu)).filter((f) => f[0] === "closed");
const after = await buttonX();
const jumped = frames.filter((f) => Math.abs(f[1] - before.menu) > 2);
console.log("button", before.button, "→", after, "; fading frames (right edge, opacity):", frames.map((f) => `${f[1]}@${f[2].toFixed(2)}`).join(" "));

await button.click();
await page.waitForTimeout(500);
const again = await menuRight();
const follows = Math.abs(again - after - (before.menu - before.button)) <= 2;
console.log("opened again: right edge", again, follows ? "(at its button)" : "(NOT at its button)");
await browser.close();
if (after === before.button || !frames.length) throw new Error("the pane didn't narrow, or no fade was seen: nothing was tested");
console.log(jumped.length ? `BAD: the fading menu moved in ${jumped.length} frames` : "OK: the menu faded out where it was");
process.exit(jumped.length || !follows ? 1 : 0);
