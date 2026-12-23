import { memo, useMemo } from "react";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import type { SaveState } from "../hooks/useDocuments";
import { withoutFrontmatter } from "../lib/frontmatter";

/** Debounces word/line counting locally so typing does not trigger a second App render. */
export const StatusBar = memo(function StatusBar({
  content,
  isNote,
  hasPath,
  isDirty,
  saveState,
}: {
  content: string;
  isNote: boolean;
  hasPath: boolean;
  isDirty: boolean;
  saveState: SaveState;
}) {
  const settledContent = useDebouncedValue(content, 140);
  // Notes are measured in words, everything else in lines.
  const length = useMemo(() => {
    const count = isNote
      ? (withoutFrontmatter(settledContent).match(/\S+/gu)?.length ?? 0)
      : settledContent.split(/\r\n|\n|\r/).length;
    const unit = isNote ? "word" : "line";
    return `${count.toLocaleString()} ${unit}${count === 1 ? "" : "s"}`;
  }, [settledContent, isNote]);

  const statusText =
    saveState === "saving"
      ? "Saving…"
      : isDirty
        ? "Edited"
        : saveState === "saved"
          ? "Saved"
          : hasPath
            ? "Up to date"
            : "Not saved yet";

  return (
    <footer className="status-bar">
      <span className={`save-status status-${saveState}`} aria-live="polite">
        {statusText}
      </span>
      <span>{length}</span>
      <span>{content.length.toLocaleString()} characters</span>
    </footer>
  );
});
