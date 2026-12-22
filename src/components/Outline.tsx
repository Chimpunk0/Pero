import type { Heading } from "../lib/outline";

export function Outline({
  headings,
  onSelect,
}: {
  headings: Heading[];
  onSelect: (heading: Heading) => void;
}) {
  // Start at the left edge even when a note only uses smaller headings.
  const top = Math.min(...headings.map((heading) => heading.level));
  return (
    <nav className="outline" aria-label="Outline">
      <h2 className="pane-title">Outline</h2>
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
  );
}
