import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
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
  onOpen: (path: string, newTab: boolean) => void;
  onNewNote: () => void;
  onRefresh: () => void;
  onRowMenu: (row: TreeRow, event: MouseEvent) => void;
}

export function FileExplorer({
  vault,
  activePath,
  onOpen,
  onNewNote,
  onRefresh,
  onRowMenu,
}: FileExplorerProps) {
  const treeRef = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => buildTree(vault.files), [vault]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded]);
  const activeKey =
    vault.files.find((file) => file.path === activePath)?.relative ?? null;
  // Only one row takes part in Tab order. Arrow keys move between rows.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const tabStop =
    rows.find((row) => row.key === focusKey)?.key ??
    rows.find((row) => row.key === activeKey)?.key ??
    rows[0]?.key;

  useEffect(() => {
    if (!activeKey) return;
    setExpanded((current) => new Set([...current, ...foldersAbove(activeKey)]));
    setFocusKey(activeKey);
  }, [activeKey]);

  useEffect(() => {
    treeRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeKey, rows]);

  function toggle(key: string, open = !expanded.has(key)) {
    setExpanded((current) => {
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
        else onOpen(row.note!.path, event.metaKey || event.ctrlKey);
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
          onClick={() => setExpanded(new Set())}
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
                : onOpen(row.note!.path, event.metaKey || event.ctrlKey)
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
