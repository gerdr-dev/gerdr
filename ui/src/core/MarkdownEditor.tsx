import { lazy, Suspense } from "react";
import type { MarkdownEditorProps } from "@/components/editor/MarkdownEditor";

export type { MarkdownEditorApi, MarkdownEditorProps, MarkdownLink, EditorMenu, EditorMenuItem } from "@/components/editor/MarkdownEditor";

// tiptap is fetched only when an editor is first drawn, not with every page that imports @gerdr/core
const Editor = lazy(() => import("@/components/editor/MarkdownEditor"));

/**
 * Gerdr's Markdown editor (components/editor/MarkdownEditor.tsx), the one the artifacts folder edits .md files with:
 * a panel's page edits its Markdown the same way, adding its own blocks, menus and nodes through props.
 */
export function MarkdownEditor(props: MarkdownEditorProps) {
  return (
    <Suspense fallback={null}>
      <Editor {...props} />
    </Suspense>
  );
}
