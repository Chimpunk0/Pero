import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent,
  type SetStateAction,
} from "react";
import {
  buildTree,
  foldersAbove,
  visibleRows,
  type TreeRow,
} from "../lib/vault";
import type { Vault } from "../types";
import { Icon } from "./Icon";

interface FileExplorerProps {
  vault: Vault;
  activePath: string | null;
  expanded: ReadonlySet<string>;
  onExpandedChange: Dispatch<SetStateAction<ReadonlySet<string>>>;
  onOpen: (path: string, newTab: boolean) => void;
  onNewNote: () => void;
  onRefresh: () => void;
  onRowMenu: (row: TreeRow, event: MouseEvent) => void;
}

export function FileExplorer({
  vault,
  activePath,
  expanded,
  onExpandedChange,
  onOpen,
  onNewNote,
  onRefresh,
  onRowMenu,
}: FileExplorerProps) {
  const treeRef = useRef<HTMLDivElement>(null);
  const scrollTargetRef = useRef<string | null>(null);
  const tree = useMemo(() => buildTree(vault.files), [vault]);
  const keyByPath = useMemo(
    () => new Map(vault.files.map((file) => [file.path, file.relative])),
    [vault],
  );
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded]);
  const activeKey = activePath ? (keyByPath.get(activePath) ?? null) : null;
  // Only one row takes part in Tab order. Arrow keys move between rows.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const tabStop =
    rows.find((row) => row.key === focusKey)?.key ??
    rows.find((row) => row.key === activeKey)?.key ??
    rows[0]?.key;

  useEffect(() => {
    if (!activeKey) return;
    scrollTargetRef.current = activeKey;
    onExpandedChange((current) => {
      const above = foldersAbove(activeKey);
      if (above.every((folder) => current.has(folder))) return current;
      return new Set([...current, ...above]);
    });
    setFocusKey(activeKey);
  }, [activeKey, onExpandedChange]);

  // Only scroll to the active note when it changed, never when the user
  // manually expands or collapses another folder.
  useEffect(() => {
    if (!scrollTargetRef.current || scrollTargetRef.current !== activeKey)
      return;
    const selected = treeRef.current?.querySelector('[aria-selected="true"]');
    if (!selected) return;
    selected.scrollIntoView?.({ block: "nearest" });
    scrollTargetRef.current = null;
  }, [activeKey, rows]);

  function toggle(key: string, open = !expanded.has(key)) {
    onExpandedChange((current) => {
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function focusRow(row: TreeRow | undefined) {
    if (!row) return;
    setFocusKey(row.key);
    treeRef.current
      ?.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.key)}"]`)
      ?.focus();
  }

  function press(event: KeyboardEvent, row: TreeRow, index: number) {
    const isOpen = expanded.has(row.key);
    switch (event.key) {
      case "ArrowDown":
        focusRow(rows[index + 1]);
        break;
      case "ArrowUp":
        focusRow(rows[index - 1]);
        break;
      case "Home":
        focusRow(rows[0]);
        break;
      case "End":
        focusRow(rows.at(-1));
        break;
      case "ArrowRight":
        if (row.folder && !isOpen) toggle(row.key, true);
        else if (row.folder) focusRow(rows[index + 1]);
        break;
      case "ArrowLeft":
        if (row.folder && isOpen) toggle(row.key, false);
        else
          focusRow(
            rows.find(({ key }) => key === foldersAbove(row.key).at(-1)),
          );
        break;
      case "Enter":
      case " ":
        if (row.folder) toggle(row.key);
        else onOpen(row.note!.path, !(event.metaKey || event.ctrlKey));
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return (
    <>
      <div className="pane-actions">
        <button className="icon-button" title="New note" onClick={onNewNote}>
          <Icon name="square-pen" />
          <span className="sr-only">New note</span>
        </button>
        <button
          className="icon-button"
          title="Collapse all folders"
          onClick={() => onExpandedChange(new Set())}
        >
          <Icon name="chevrons-down-up" />
          <span className="sr-only">Collapse all folders</span>
        </button>
        <button
          className="icon-button"
          title="Refresh folder"
          onClick={onRefresh}
        >
          <Icon name="refresh-cw" size={16} />
          <span className="sr-only">Refresh folder</span>
        </button>
      </div>
      <div
        ref={treeRef}
        className="file-tree"
        role="tree"
        aria-label={`Notes in ${vault.name}`}
      >
        {rows.map((row, index) => (
          <div
            key={row.key}
            className="tree-row"
            role="treeitem"
            data-key={row.key}
            aria-level={row.depth + 1}
            aria-expanded={row.folder ? expanded.has(row.key) : undefined}
            aria-selected={row.key === activeKey}
            tabIndex={row.key === tabStop ? 0 : -1}
            title={row.name}
            onClick={(event) =>
              row.folder
                ? toggle(row.key)
                : onOpen(row.note!.path, !(event.metaKey || event.ctrlKey))
            }
            onContextMenu={(event) => {
              event.preventDefault();
              onRowMenu(row, event);
            }}
            onKeyDown={(event) => press(event, row, index)}
          >
            {Array.from({ length: row.depth }, (_, level) => (
              <span key={level} className="tree-guide" />
            ))}
            <span className="tree-arrow">
              {row.folder && <Icon name="chevron-right" size={14} />}
            </span>
            <span className="tree-name">{row.name}</span>
          </div>
        ))}
        {rows.length === 0 && (
          <p className="pane-empty">
            No notes or text files in this folder yet.
          </p>
        )}
        {vault.truncated && (
          <p className="pane-empty">
            This folder is very large, so some notes are not listed.
          </p>
        )}
      </div>
    </>
  );
}
