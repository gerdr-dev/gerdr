// With a chat open, rotate across the phone breakpoint and back. Check identity, since a fresh
// chat can restore a draft and look identical while remeasuring the entire transcript.
//   node rotate.mjs [--tab=3] [--width=844] [--rounds=2] [--webkit]
//   --panel=hosted: a CodeView panel in the debug instance’s default project, with a chat open.
import { webkit } from "playwright-core";
import { args, launch, open, tab, useStore } from "./lib.mjs";

const a = args({ width: 844, rounds: 2 });
const portrait = { width: 390, height: a.width };
const landscape = { width: a.width, height: 390 };
async function launchWebKit() {
  const browser = await webkit.launch({ executablePath: process.env.WEBKIT_PATH });
  const page = await browser.newPage({ viewport: portrait, isMobile: true, hasTouch: true });
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10000));
  return { browser, page };
}

const { browser, page } = await (a.webkit ? launchWebKit() : launch({ ...portrait, mobile: true }));
try {
  await open(page);
  if (a.panel) {
    await useStore(page);
    await page.evaluate((name) => {
      window.__store.setWorkPanel("default", name);
      window.__store.setMode("work");
    }, a.panel);
    await page.waitForFunction((name) => window.__store.get().codeHosts["default/" + name], a.panel);
    await page.waitForTimeout(2000);
  }
  if (a.tab) {
    await tab(page, a.tab);
    await page.waitForTimeout(1500);
  }
  for (let i = 0; i < a.rounds; i++) {
    for (const size of [landscape, portrait]) {
      const before = await page.evaluateHandle((name) => {
        // The hosting panel is hidden behind Code. Its teardown can briefly expose a loader
        // even while all the chat nodes below survive, so check the root as well.
        const host = name && document.querySelector(`[data-gerdr-mount="default~${CSS.escape(name)}"]`);
        if (name && !host) throw Error("Missing panel root");
        const loaders = new Set();
        const list = [...document.querySelectorAll("[data-chat-scroller]")].find((el) => {
          const r = el.getBoundingClientRect();
          return r.right > 0 && r.left < innerWidth && getComputedStyle(el).visibility === "visible";
        });
        const pane = list.closest("[data-pane-id]");
        const input = pane.querySelector("textarea");
        if (!input) throw Error("Open a chat with a composer first");
        const atEnd = list.scrollHeight - list.clientHeight - list.scrollTop <= 2;
        const rows = new Set(list.querySelectorAll("[data-chat-key]"));
        const added = new Set();
        const observer = new MutationObserver((records) => {
          for (const rec of records)
            for (const node of rec.addedNodes) {
              if (node.nodeType !== 1) continue;
              node.querySelectorAll('[style*="__gerdr_spin"]').forEach((el) => loaders.add(el));
              if (node.matches("[data-chat-key]")) added.add(node);
              node.querySelectorAll("[data-chat-key]").forEach((el) => added.add(el));
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return { host, loaders, pane, list, input, atEnd, rows, added, observer };
      }, a.panel);
      await page.setViewportSize(size);
      await page.waitForTimeout(1000);
      const result = await before.evaluate(({ host, loaders, pane, list, input, atEnd, rows, added, observer }) => {
        observer.disconnect();
        const current = document.querySelector(`[data-pane-id="${pane.dataset.paneId}"]`);
        const sc = current.querySelector("[data-chat-scroller]");
        const r = sc.getBoundingClientRect();
        return {
          hostKept: !host || host.isConnected,
          loaders: loaders.size,
          pane: pane === current,
          list: list === sc,
          input: input === current.querySelector("textarea"),
          endPreserved: !atEnd || sc.scrollHeight - sc.clientHeight - sc.scrollTop <= 2,
          visible: r.width > 0 && r.right > 0 && r.left < innerWidth && getComputedStyle(sc).visibility === "visible",
          retainedRows: [...rows].filter((el) => sc.contains(el)).length,
          oldRows: rows.size,
          addedRowsAllTabs: added.size,
        };
      });
      await before.dispose();
      console.log(browser.browserType().name(), size.width, JSON.stringify(result));
      if (!result.hostKept || result.loaders || !result.pane || !result.list || !result.input || !result.visible || !result.endPreserved)
        process.exitCode = 1;
    }
  }
} finally {
  await browser.close();
}
