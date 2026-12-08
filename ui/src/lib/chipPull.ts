import { create } from "zustand";

/*
 * One gesture for a floating browser's three shapes (asked for: shrinking and growing are the same interaction, either
 * can end in any shape). Held by an edge, of the floating box (Panes.tsx FloatPane, SessionBrowser.tsx PanelFloat) or
 * of its minimized chip (components/ChipGrow.tsx), it is at every move whichever the pointer asks for now:
 *   chip:  pulled PAST_LIMIT smaller than the box's smallest size, or a chip not pulled out that far yet;
 *   dock:  pulled PAST_LIMIT past the largest box there is room for (its page size's largest, or the area's edge on the
 *          side pulled): back in the split as a column;
 *   float: anything else, the box following the pointer.
 * So it is one rule both ways: past the smallest it is the chip, past the largest the split (asked for). A band along
 * the area's bottom before was a place to find: pulled far down it often didn't dock, and a rule on the pulled rect's
 * shape before that was a puzzle.
 * Letting go keeps what it is then. While held, nothing but the picture changes: box and chip turn into each other
 * (lib/morph.ts); as the split the box fades where it is and an empty frame grows from it to the column it will be
 * (scaling the box itself onto a column of another shape stretched the page: asked for, ugly); the layout docks only
 * when let go (asked for: docking at once moved the chat with no hint of what was coming).
 */

/** How far (px) the pointer goes past the box's smallest or largest size before it turns into the chip or the split:
 *  a little overshoot at a limit is just the drag ending there. A chip opens after the same distance (ChipGrow). */
export const PAST_LIMIT = 40;

/** How the dock preview's frame moves between the box (or chip) and its column: an empty frame, so it changes its
 *  box, not a transform, and nothing in it is stretched. */
export const FRAME_MOVE =
  "left 220ms cubic-bezier(0.2, 0, 0, 1), top 220ms cubic-bezier(0.2, 0, 0, 1), right 220ms cubic-bezier(0.2, 0, 0, 1), width 220ms cubic-bezier(0.2, 0, 0, 1), height 220ms cubic-bezier(0.2, 0, 0, 1), opacity 220ms ease-out";

/** What a held floating browser is (above). */
export type PullMode = "chip" | "float" | "dock";

/** How a held floating browser is drawn (useChipPull): "in" the box as its chip, "out" the box with its chip still drawn,
 *  "dock" the box or chip as the preview of its docked column. */
export type PullShow = "out" | "in" | "dock";

/**
 * Floating browsers in such a gesture, by pane id or panel key, and how they are drawn (PullShow). Gone once let go and
 * the box or the chip has settled.
 */
export const useChipPull = create<Record<string, PullShow>>(() => ({}));

export function setChipPull(key: string, v: PullShow | undefined) {
  const s = useChipPull.getState();
  if (s[key] === v) return;
  if (v) useChipPull.setState({ [key]: v });
  else {
    const { [key]: _, ...rest } = s;
    useChipPull.setState(rest, true);
  }
}
