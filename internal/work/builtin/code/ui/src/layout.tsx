import { CodeView } from "@gerdr/core";

// Code is a panel like any other: this page is Gerdr's own Code (its list of conversations, the tabs and splits, the
// terminals), drawn by CodeView. What the person adds to Code's screen goes in src/screen.tsx (hold ⌃⌥ for 2s, or ⌘K → 编辑布局, and drag),
// not here: Gerdr ships this file and keeps it current until it is edited.
export default function Layout() {
  return <CodeView />;
}
