import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { withoutExtension } from "../lib/paths";
import { isDirty, type NoteTab } from "../lib/tabs";
import { Icon } from "./Icon";

const DRAG_THRESHOLD = 8;
const DETACH_BELOW = 36;
const DETACH_ABOVE = 24;

interface DragState {
  tab: NoteTab;
  x: number;
  y: number;
  detached: boolean;
}

export const TabBar = memo(function TabBar({
  tabs,
  activeId,
  onActivate,
  onClose,
  onNew,
  onTabMenu,
  onTearOut,
}: {
  tabs: NoteTab[];
  activeId: number;
  onActivate: (id: number) => void;
  onClose: (id: number) => void;
  onNew: () => void;
  onTabMenu: (tab: NoteTab, event: MouseEvent) => void;
  onTearOut?: (tab: NoteTab) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const suppressedClickRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  useEffect(() => {
    listRef.current
      ?.querySelector(".tab.is-active")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  useEffect(() => () => cleanupRef.current?.(), []);

  function startDrag(tab: NoteTab, event: ReactPointerEvent<HTMLDivElement>) {
    if (!onTearOut || tabs.length <= 1 || event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".tab-close")) return;

    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let detached = false;

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
      cleanupRef.current = null;
      setDrag(null);
      if (moved) {
        suppressedClickRef.current = true;
        window.setTimeout(() => {
          suppressedClickRef.current = false;
        }, 0);
      }
      if (commit && detached) onTearOut(tab);
    };

    const onMove = (move: PointerEvent) => {
      if (!moved) {
        if (
          Math.hypot(move.clientX - startX, move.clientY - startY) <
          DRAG_THRESHOLD
        )
          return;
        moved = true;
      }
      const rect = listRef.current?.getBoundingClientRect();
      const top = rect?.top ?? 0;
      const bottom = rect?.bottom ?? 40;
      detached =
        move.clientY > bottom + DETACH_BELOW ||
        move.clientY < top - DETACH_ABOVE ||
        move.clientX <= 0 ||
        move.clientY <= 0 ||
        move.clientX >= window.innerWidth ||
        move.clientY >= window.innerHeight;
      setDrag({ tab, x: move.clientX, y: move.clientY, detached });
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key === "Escape") finish(false);
    };

    cleanupRef.current?.();
    cleanupRef.current = () => finish(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);
  }

  function moveTabFocus(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    const target =
      listRef.current?.querySelectorAll<HTMLElement>(".tab-name")[next];
    target?.focus();
    onActivate(tabs[next].id);
  }

  return (
    <>
      <div
        className="tab-list"
        role="tablist"
        aria-label="Open notes"
        ref={listRef}
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          const dirty = isDirty(tab);
          const name = withoutExtension(tab.name);
          const dragging = drag?.tab.id === tab.id;
          return (
            <div
              key={tab.id}
              className={`tab${active ? " is-active" : ""}${dirty ? " is-dirty" : ""}${dragging ? " is-dragging" : ""}${dragging && drag.detached ? " is-detaching" : ""}`}
              title={tab.path ?? "Not saved yet"}
              onPointerDown={(event) => startDrag(tab, event)}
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
                tabIndex={active ? 0 : -1}
                onKeyDown={(event) => moveTabFocus(event, index)}
                onClick={() => {
                  if (!suppressedClickRef.current) onActivate(tab.id);
                }}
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
      {drag?.detached && (
        <div
          className="tab-detach-preview"
          role="status"
          aria-live="polite"
          style={{
            left: `${Math.min(Math.max(12, drag.x + 14), window.innerWidth - 220)}px`,
            top: `${Math.min(Math.max(12, drag.y + 14), window.innerHeight - 48)}px`,
          }}
        >
          <Icon name="external-link" size={14} />
          <span>{withoutExtension(drag.tab.name)}</span>
          <small>New window</small>
        </div>
      )}
    </>
  );
});
