import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { fuzzyMatch } from "../lib/fuzzy";
import { isMac } from "../lib/shortcuts";

export interface PaletteItem {
  id: string;
  label: string;
  /** Smaller text beside the label, such as the folder of a note. */
  detail?: string;
  shortcut?: string;
}

const MAX_RESULTS = 80;

function Label({ text, positions }: { text: string; positions: number[] }) {
  if (positions.length === 0) return text;
  const marked = new Set(positions);
  return Array.from(text, (_, index) => index).map((index) =>
    marked.has(index) ? <b key={index}>{text[index]}</b> : text[index],
  );
}

/** The search box behind both the quick switcher and the command palette. */
export function Palette({
  label,
  placeholder,
  items,
  canCreate = false,
  onChoose,
  onCreate,
  onClose,
}: {
  label: string;
  placeholder: string;
  items: PaletteItem[];
  canCreate?: boolean;
  onChoose: (item: PaletteItem, newTab: boolean) => void;
  onCreate?: (name: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    const found = [];
    for (const item of items) {
      const match = fuzzyMatch(query, item.label);
      if (match) {
        found.push({ item, ...match });
        continue;
      }
      // "proj/idea" may also match the folder, but names come first.
      const path = item.detail && `${item.detail}/${item.label}`;
      const wider = path ? fuzzyMatch(query, path) : null;
      if (wider) found.push({ item, score: wider.score - 2000, positions: [] });
    }
    // Without a query the given order is kept, because sorting is stable.
    return found.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS);
  }, [items, query]);

  useEffect(() => setSelected(0), [query]);
  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  function press(event: KeyboardEvent) {
    const newTab = event.metaKey || event.ctrlKey;
    if (event.key === "Escape") onClose();
    else if (event.key === "ArrowDown")
      setSelected((selected + 1) % Math.max(results.length, 1));
    else if (event.key === "ArrowUp")
      setSelected(
        (selected - 1 + results.length) % Math.max(results.length, 1),
      );
    else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      const name = query.trim();
      if (canCreate && name && (event.shiftKey || results.length === 0))
        onCreate?.(name);
      else if (results[selected]) onChoose(results[selected].item, newTab);
    } else if (event.key !== "Tab") return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      className="palette-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={press}
      >
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={
            results[selected] ? `palette-${selected}` : undefined
          }
          aria-label={placeholder}
          placeholder={placeholder}
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div
          ref={listRef}
          id="palette-list"
          className="palette-list"
          role="listbox"
          aria-label={label}
        >
          {results.map(({ item, positions }, index) => (
            <div
              key={item.id}
              id={`palette-${index}`}
              className="palette-item"
              role="option"
              aria-selected={index === selected}
              onPointerMove={() => setSelected(index)}
              onClick={(event) =>
                onChoose(item, event.metaKey || event.ctrlKey)
              }
            >
              <span>
                <Label text={item.label} positions={positions} />
              </span>
              {item.detail && <small>{item.detail}</small>}
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </div>
          ))}
          {results.length === 0 && (
            <p className="pane-empty">
              {canCreate && query.trim()
                ? `No note found. Press Enter to create “${query.trim()}”.`
                : "Nothing found."}
            </p>
          )}
        </div>
        <footer className="palette-help" aria-hidden="true">
          <span>
            <b>↑↓</b> to navigate
          </span>
          <span>
            <b>↵</b> to {canCreate ? "open" : "use"}
          </span>
          {canCreate && (
            <>
              <span>
                <b>{isMac ? "⌘↵" : "Ctrl+↵"}</b> to open in new tab
              </span>
              <span>
                <b>⇧↵</b> to create
              </span>
            </>
          )}
          <span>
            <b>esc</b> to dismiss
          </span>
        </footer>
      </div>
    </div>
  );
}
