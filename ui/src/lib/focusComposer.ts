/**
 * Put the cursor at the end of a message box, once it is drawn: what was shown just now mounts a frame or more later (a
 * folded right column takes 300ms to say what is in it, lib/compose.ts). `id`: the textarea's data-composer, asked again
 * each frame, as the pane may not exist yet either.
 */
export function focusComposer(id: () => string | undefined, tries = 60) {
  const at = id();
  const box = at ? document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(at)}"]`) : null;
  if (box) {
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  } else if (tries > 0) requestAnimationFrame(() => focusComposer(id, tries - 1));
}
