---
name: gerdr-panel
description: "Build or change a Gerdr panel (面板: an app of the user's own inside a Gerdr project, a button on the left rail; its pages, menu, splits, blocks, local functions, assistant). Read before making a new panel, adding a page to one, or changing its layout, splits (分屏) or blocks (积木). Gives the layout every panel starts from: menu of pages and conversations on the left, pages and conversations as panes that split, the right column for blocks. Installing, renaming, icons and removing panels: gerdr-setup. Gerdr's own interface: gerdr-ui. Requires GERDR_ENV=1."
---

# Building a Gerdr panel

## 1. Find it, read its own rules

```bash
gerdr panel list                  # key, dir, config; the project is the current directory's, or --project <id>
gerdr panel new <name>            # a blank one, already laid out as below
```

Work in the panel's `dir`. Read there first: `README.md` (the user's rules for this panel, when there is one),
`AGENTS.md` (how a panel is made, in full), `FUNCTIONS.md` before writing a local function, and
`ui/src/gerdr-core.d.ts` for what `@gerdr/core` has. This skill is only the shape to aim for and how to check it.

## 2. The layout: start from this one

```
┌ list ───────┬ panes ────────────────────┬ right column ┐
│ menu: pages │ a page │ a conversation   │ blocks       │
│ 对话       +│        │ a browser, …     │ (assistant)  │
└─────────────┴───────────────────────────┴──────────────┘
```

- **Left**: the menu (the panel's pages), then its conversations with a + for a new one.
- **Middle**: pages, conversations, browsers and terminals are panes; the user splits and drags them.
- **Right**: a column of blocks the user arranges; its default block is the panel's assistant, there for the user's work
  in the panel (page buttons hand it tasks with `ask()`), who also changes the panel when asked. It shows one of the
  conversations listed on the left: one set, not two. Don't give a page an agent or a chat of its own.

All of it comes from `PagesView`. `ui/src/layout.tsx` is the menu and nothing else:

```tsx
import { ReceiptText } from "lucide-react";
import { Outlet } from "react-router";
import { PagesView, type PagesMenu } from "@gerdr/core";

const MENU: PagesMenu = [{ title: "财务", items: [{ to: "/", label: "待审核账单", icon: <ReceiptText /> }] }];

export default function Layout() {
  return (
    <PagesView menu={MENU}>
      <Outlet />
    </PagesView>
  );
}
```

and `ui/ui.json` keeps `"chat": true` (the assistant in the right column).

- Don't draw a sidebar, a header with tabs, a split or a chat column yourself: the panel then loses splits, dragging
  and the user's own arrangement.
- A new page is a file in `ui/src/pages/` (its name is its path) and a line in `MENU`.
- Say what the panel is for in `ui/ui.json` `"start"`: a title, a sentence, and what isn't set up yet as messages the
  user can send. It shows on the new-conversation page and in the assistant's empty chat (AGENTS.md, `ui/ui.json`).
- A list of the panel's own things (tasks, articles) instead of a menu: `<CodeView list="replace" sidebar={…} />`,
  AGENTS.md "Splits".
- A page is a pane of any width: lay it out by its box (container queries, `@container`), not the window (`md:`). Name it with
  `usePageTitle`. A step inside it (list → item) is a route, not state.
- A list or summary worth having beside other work is a part (`ui/src/pages/part/<name>.tsx`), so the user can put it
  on any panel's screen as a block.
- `ui/src/screen.tsx` is the user's own arrangement of blocks: read it again before changing it, change it only when
  they ask for a block. With one, the right column has only what it says: keep `<RightColumn><Assistant /></RightColumn>`.
- Data comes from local functions (`local/*.ts`, called with `run()`), not from you each time. Colors are the tokens in
  `ui/src/index.css`, so light and dark both work.

## 3. Check it

`gerdr panel status` lists build and runtime errors. Then look at it (**gerdr-browser**): a menu item opens as a pane,
the + starts a conversation in a pane, one can be split beside a page, and a page still reads well at half width.
Don't click what acts on real things (approve, pay, send) to test it.
