// Whose a panel bridge message is. Every mounted page posts on gerdr's one window (lib/gerdr.ts in each panel), and a
// panel's page can now be on screen in a pane beside another panel's list (components/PanelPane.tsx) while that
// panel's own page is up too (WorkFrame). A message must reach the one that sent it: the 内容 panel's openChat taken by
// the Superagent's page would open an article's conversation in the wrong place.
//
// A bridge since 2026-12-08 names its panel (`project`): it goes to a pane of that panel on screen (the one last
// touched when there are several), else to the panel's page. An older bridge doesn't say: it is the pane's when the
// person's last press was inside one, else the page's, as it always was.

let lastPane: string | null = null;
if (typeof document !== "undefined") {
  const note = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.("[data-panel-pane]");
    lastPane = el ? el.getAttribute("data-panel-pane") : null;
  };
  document.addEventListener("pointerdown", note, true);
  document.addEventListener("keydown", note, true);
}

// Panes on screen, by panel, in the order they came up
const shown = new Map<string, string[]>();
const paneKey = new Map<string, string>();

export function panelPaneOn(key: string, pane: string, on: boolean) {
  const list = (shown.get(key) ?? []).filter((p) => p !== pane);
  if (on) list.push(pane);
  shown.set(key, list);
  if (on) paneKey.set(pane, key);
  else paneKey.delete(pane);
}

/** The pane message `m` is for, or null when it is for a panel's own page. */
export function panelMessagePane(m: { project?: unknown }): string | null {
  if (typeof m.project === "string") {
    const panes = shown.get(m.project) ?? [];
    if (!panes.length) return null;
    return lastPane && panes.includes(lastPane) ? lastPane : panes[0];
  }
  return lastPane && paneKey.has(lastPane) ? lastPane : null;
}
