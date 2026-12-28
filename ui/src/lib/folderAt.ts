// What each folder pane (PaneLeaf.file with folder) shows: the file or folder selected in it, or a record. Beside the
// layout, not in it: the layout is saved and shared between devices, and a file picked on the computer would open over
// the list on the phone, or a folder opened tomorrow would come up on today's file rather than on what changed since.
// Outside the component so that back / forward (actions/nav.ts) can count a selection as a step and return to it.
import { create } from "zustand";
import type { PaneLeaf } from "./layout";

/** sel: a path, null = the folder itself. rec: a record's id, shown in place of sel. */
export type FolderAt = { sel: string | null; rec: string | null };
export const AT_ROOT: FolderAt = { sel: null, rec: null };

/** Which folder a pane shows: opening another one in the same pane leaves the selection made in the first behind. */
export const folderId = (f: NonNullable<PaneLeaf["file"]>) => `${f.host ?? ""}:${f.path}`;

export const useFolderAt = create<Record<string, { of: string; at: FolderAt }>>(() => ({}));

/** undefined: nothing was selected in it yet */
export const folderAt = (pane: string, of: string): FolderAt | undefined => {
  const x = useFolderAt.getState()[pane];
  return x?.of === of ? x.at : undefined;
};

export const setFolderAt = (pane: string, of: string, at: FolderAt) => useFolderAt.setState({ [pane]: { of, at } });
