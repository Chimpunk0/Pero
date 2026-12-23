import { memo, useMemo } from "react";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { readOutline, type Heading } from "../lib/outline";

/** Debounces outline parsing locally so typing does not trigger a second App render. */
export const OutlinePane = memo(function OutlinePane({
  content,
  isNote,
  covered,
  onSelect,
}: {
  content: string;
  isNote: boolean;
  covered: true | undefined;
  onSelect: (heading: Heading) => void;
}) {
  const settled = useDebouncedValue(content, 140);
  const headings = useMemo(
    () => (isNote ? readOutline(settled) : []),
    [isNote, settled],
  );
  // Start at the left edge even when a note only uses smaller headings.
  const top =
    headings.length > 0
      ? Math.min(...headings.map((heading) => heading.level))
      : 1;

  return (
    <aside className="outline-pane" aria-label="Outline" inert={covered}>
      <header className="outline-header" data-tauri-drag-region="deep">
        <h2>Outline</h2>
      </header>
      <nav className="outline" aria-label="Outline">
        {headings.length === 0 && (
          <p className="pane-empty">Headings in this note appear here.</p>
        )}
        {headings.map((heading) => (
          <button
            key={heading.line}
            style={{ paddingLeft: 12 + (heading.level - top) * 14 }}
            title={heading.text}
            onClick={() => onSelect(heading)}
          >
            {heading.text || "Untitled heading"}
          </button>
        ))}
      </nav>
    </aside>
  );
});
