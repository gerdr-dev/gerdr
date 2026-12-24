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
/**
 * The list when a panel splits it into blocks (core Stack) that scroll by themselves. Their scrollbars belong at the
 * column's edge too, but nothing inside can draw over the list's own gutter, so they stood 10px in, on the rows (the
 * person, 2026-12-24). The list keeps that room as plain padding instead, and a block's scroller (BLOCK_SCROLLER)
 * reaches over it and keeps the 6px and the gutter itself: the rows are where they were. Coarse pointers: scrollbars
 * overlay there, no gutter to keep.
 */
export const LIST_OF_BLOCKS =
  "has-[[data-region]]:[--list-edge:10px] pointer-coarse:has-[[data-region]]:[--list-edge:6px] has-[[data-region]]:pr-[var(--list-edge)] has-[[data-region]]:[scrollbar-gutter:auto]";
/** A block's body in that list: a child of it that scrolls (its class has overflow-y-auto). */
export const BLOCK_SCROLLER = "[&>.overflow-y-auto]:-mr-[var(--list-edge,0px)] [&>.overflow-y-auto]:pr-1.5 [&>.overflow-y-auto]:[scrollbar-gutter:stable]";
