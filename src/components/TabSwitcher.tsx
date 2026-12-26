import { useEffect, useRef } from "react";
import { isMac } from "../lib/shortcuts";
import { isDirty, isNote, type NoteTab } from "../lib/tabs";
import { withoutExtension } from "../lib/paths";
import type { HoldModifier } from "../hooks/useTabSwitcher";

const modifierLabel = (modifier: HoldModifier) => {
  if (modifier === "Meta") return isMac ? "⌘" : "Ctrl";
  if (modifier === "Alt") return isMac ? "⌥" : "Alt";
  return isMac ? "⌃" : "Ctrl";
};

/** Quick-switcher-style popup for cycling open tabs by recency. */
export function TabSwitcher({
  items,
  selected,
  activeId,
  modifier,
  detailFor,
  onSelect,
  onChoose,
  onCancel,
}: {
  items: NoteTab[];
  selected: number;
  activeId: number;
  modifier: HoldModifier;
  detailFor: (tab: NoteTab) => string;
  onSelect: (index: number) => void;
  onChoose: (id: number) => void;
  onCancel: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  return (
    <div
      className="palette-backdrop"
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <div
        className="palette tab-switcher"
        role="dialog"
        aria-modal="true"
        aria-label="Switch tab"
      >
        <div
          ref={listRef}
          className="palette-list"
          role="listbox"
          aria-label="Open tabs"
        >
          {items.map((tab, index) => {
            const label = isNote(tab) ? withoutExtension(tab.name) : tab.name;
            const detail = detailFor(tab);
            const dirty = isDirty(tab);
            const current = tab.id === activeId;
            return (
              <div
                key={tab.id}
                className="palette-item"
                role="option"
                aria-selected={index === selected}
                onPointerMove={() => onSelect(index)}
                onPointerDown={(event) => {
                  // On macOS, Ctrl+click normally triggers a context menu
                  // instead of a click event, so handle selection on pointerdown.
                  if (event.button !== 0) return;
                  event.preventDefault();
                  onChoose(tab.id);
                }}
              >
                {dirty && (
                  <span
                    className="tab-switcher-dot"
                    aria-label="Unsaved changes"
                  />
                )}
                <span>{label}</span>
                {detail && <small>{detail}</small>}
                {current && <kbd>Current</kbd>}
              </div>
            );
          })}
        </div>
        <footer className="palette-help" aria-hidden="true">
          <span>
            <b>Tab / ⇧Tab</b> to cycle
          </span>
          <span>
            release <b>{modifierLabel(modifier)}</b> to switch
          </span>
          <span>
            <b>esc</b> to cancel
          </span>
        </footer>
      </div>
    </div>
  );
}
