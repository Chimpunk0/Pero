import { useEffect, useRef, type MouseEvent } from "react";
import { withoutExtension } from "../lib/paths";
import { isDirty, type NoteTab } from "../lib/tabs";
import { Icon } from "./Icon";

export function TabBar({
  tabs,
  activeId,
  onActivate,
  onClose,
  onNew,
  onTabMenu,
}: {
  tabs: NoteTab[];
  activeId: number;
  onActivate: (id: number) => void;
  onClose: (id: number) => void;
  onNew: () => void;
  onTabMenu: (tab: NoteTab, event: MouseEvent) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector(".tab.is-active")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  return (
    <>
      <div
        className="tab-list"
        role="tablist"
        aria-label="Open notes"
        ref={listRef}
      >
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          const dirty = isDirty(tab);
          const name = withoutExtension(tab.name);
          return (
            <div
              key={tab.id}
              className={`tab${active ? " is-active" : ""}${dirty ? " is-dirty" : ""}`}
              title={tab.path ?? "Not saved yet"}
              onContextMenu={(event) => {
                event.preventDefault();
                onTabMenu(tab, event);
              }}
              onAuxClick={(event) => {
                if (event.button === 1) onClose(tab.id);
              }}
            >
              <button
                className="tab-name"
                role="tab"
                aria-selected={active}
                onClick={() => onActivate(tab.id)}
              >
                {name}
                {dirty && <span className="sr-only"> (unsaved changes)</span>}
              </button>
              <button
                className="tab-close"
                aria-label={`Close ${name}`}
                onClick={() => onClose(tab.id)}
              >
                <span className="dirty-dot" aria-hidden="true" />
                <Icon name="x" size={14} />
              </button>
            </div>
          );
        })}
      </div>
      <button className="icon-button" title="New tab" onClick={onNew}>
        <Icon name="plus" />
        <span className="sr-only">New tab</span>
      </button>
    </>
  );
}
