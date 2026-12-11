/**
 * The sidebar column's scrollbar gutter, kept by its list (UnifiedSidebar's scroller) and by every row level with it:
 * the list's header (SidebarChrome ListHeader) and the blocks' headers under it (core sections Shell). The list's 4px
 * scrollbar (index.css) took its width from the content only while it showed, so the +s, dates and badges moved 4px left
 * once the list grew long enough to scroll, off the header's button above them (the person, 2026-12-11: "有滚动条的
 * 状态下，整个 icon 都左移了"). Kept always and everywhere alike, they line up either way; where scrollbars overlay the
 * content (phones) the gutter is 0 in the list and in the rows alike. scrollbar-gutter works on overflow:hidden too, so a
 * row that never scrolls keeps the same gutter (components/Inbox.tsx does the same for its header).
 */
export const SCROLL_GUTTER = "overflow-hidden [scrollbar-gutter:stable]";
/** The same for the list itself, which scrolls. */
export const SCROLLER_GUTTER = "[scrollbar-gutter:stable]";
