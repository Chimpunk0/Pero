import {
  memo,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { hotkeyLabel } from "../lib/appMenus";
import type { IconName } from "../lib/icons";
import type { CommandId, Hotkeys } from "../lib/shortcuts";
import type { TreeRow } from "../lib/vault";
import type { KnownVault, RecentFile, Vault } from "../types";
import { FileExplorer } from "./FileExplorer";
import { Icon } from "./Icon";
import { SearchPane } from "./SearchPane";
import { StartPane } from "./StartPane";

export const Ribbon = memo(function Ribbon({
  hotkeys,
  covered,
  onRun,
}: {
  hotkeys: Hotkeys;
  covered: true | undefined;
  onRun: (id: CommandId) => void;
}) {
  const iconButton = (id: CommandId, icon: IconName, label: string) => (
    <button
      className="icon-button"
      aria-label={label}
      title={[label, hotkeyLabel(hotkeys, id)].filter(Boolean).join("  ")}
      onClick={() => onRun(id)}
    >
      <Icon name={icon} />
    </button>
  );

  return (
    <nav className="ribbon" aria-label="Quick actions" inert={covered}>
      {iconButton("switcher", "file-input", "Quick switcher")}
      {iconButton("new", "square-pen", "New note")}
      {iconButton("open-folder", "folder-open", "Open folder")}
      {iconButton("palette", "terminal", "Command palette")}
    </nav>
  );
});

export const AppSidebar = memo(function AppSidebar({
  ribbonOpen,
  sidebarOpen,
  sidebarWidth,
  sidebarView,
  vault,
  vaultLoading,
  vaults,
  recentFiles,
  activePath,
  searchQuery,
  searchFocus,
  hotkeys,
  covered,
  onRun,
  onSidebarView,
  onSearchQuery,
  onOpenFolder,
  onOpenFile,
  onOpenSearchResult,
  onRowMenu,
  onVaultMenu,
  onDragWidth,
  onResizeEnd,
}: {
  ribbonOpen: boolean;
  sidebarOpen: boolean;
  sidebarWidth: number;
  sidebarView: "files" | "search";
  vault: Vault | null;
  vaultLoading: boolean;
  vaults: KnownVault[];
  recentFiles: RecentFile[];
  activePath: string | null;
  searchQuery: string;
  searchFocus: number;
  hotkeys: Hotkeys;
  covered: true | undefined;
  onRun: (id: CommandId) => void;
  onSidebarView: (view: "files" | "search") => void;
  onSearchQuery: (query: string) => void;
  onOpenFolder: (path: string) => void;
  onOpenFile: (path: string, newTab: boolean, focus?: boolean) => void;
  onOpenSearchResult: (
    path: string,
    line: number,
    match: string,
    newTab: boolean,
  ) => void;
  onRowMenu: (row: TreeRow, event: MouseEvent) => void;
  onVaultMenu: (button: HTMLElement) => void;
  onDragWidth: (width: number | null) => void;
  onResizeEnd: (width: number) => void;
}) {
  // Kept here so switching to Search and back preserves open folders.
  // Reset during render (not an effect) so FileExplorer's effect expanding
  // folders above the active note is not cleared right after it runs.
  const vaultRoot = vault?.root ?? null;
  const [expandedRoot, setExpandedRoot] = useState(vaultRoot);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (expandedRoot !== vaultRoot) {
    setExpandedRoot(vaultRoot);
    setExpanded(new Set());
  }

  const iconButton = (id: CommandId, icon: IconName, label: string) => (
    <button
      className="icon-button"
      aria-label={label}
      title={[label, hotkeyLabel(hotkeys, id)].filter(Boolean).join("  ")}
      onClick={() => onRun(id)}
    >
      <Icon name={icon} />
    </button>
  );

  // Remembered as a preference only at the end, not for every pixel. The mouse
  // can stop between two pixels, but Rust only accepts whole numbers.
  function resizeSidebar(event: ReactPointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget;
    const start = event.clientX - sidebarWidth;
    handle.setPointerCapture(event.pointerId);
    const width = (move: PointerEvent) =>
      Math.round(Math.min(480, Math.max(200, move.clientX - start)));
    const finish = (commitWidth?: number) => {
      if (commitWidth !== undefined) onResizeEnd(commitWidth);
      onDragWidth(null);
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
    };
    handle.onpointermove = (move) => onDragWidth(width(move));
    handle.onpointerup = (end) => finish(width(end));
    handle.onpointercancel = () => finish();
  }

  if (!sidebarOpen) return null;

  return (
    <div className="left-pane" inert={covered}>
      <header className="sidebar-header" data-tauri-drag-region>
        {iconButton("toggle-sidebar", "panel-left", "Hide sidebar")}
        {vault && (
          <>
            <button
              className="icon-button"
              aria-label="Files"
              title="Files"
              aria-pressed={sidebarView === "files"}
              onClick={() => onSidebarView("files")}
            >
              <Icon name="folder" />
            </button>
            <button
              className="icon-button"
              aria-label="Search"
              title={["Search", hotkeyLabel(hotkeys, "search")]
                .filter(Boolean)
                .join("  ")}
              aria-pressed={sidebarView === "search"}
              onClick={() => onRun("search")}
            >
              <Icon name="search" />
            </button>
          </>
        )}
      </header>
      <div className="left-body">
        {ribbonOpen && (
          <Ribbon hotkeys={hotkeys} covered={covered} onRun={onRun} />
        )}
        <aside className="sidebar" aria-label="Sidebar">
          {!vault ? (
            <StartPane
              vaults={vaults}
              recentFiles={recentFiles}
              loading={vaultLoading}
              onChooseFolder={() => onRun("open-folder")}
              onOpenVault={onOpenFolder}
              onOpenFile={(path, newTab) => onOpenFile(path, newTab)}
            />
          ) : sidebarView === "search" ? (
            <SearchPane
              vault={vault}
              query={searchQuery}
              onQueryChange={onSearchQuery}
              focusRequest={searchFocus}
              onOpen={onOpenSearchResult}
            />
          ) : (
            <FileExplorer
              key={vault.root}
              vault={vault}
              activePath={activePath}
              expanded={expanded}
              onExpandedChange={setExpanded}
              // The focus stays in the list, to look through several notes.
              onOpen={(path, newTab) => onOpenFile(path, newTab, false)}
              onNewNote={() => onRun("new")}
              onRefresh={() => onRun("refresh-folder")}
              onRowMenu={onRowMenu}
            />
          )}
          <footer className="sidebar-footer">
            {vault && (
              <button
                className="vault-switcher"
                aria-haspopup="menu"
                title={vault.root}
                onClick={(event) => onVaultMenu(event.currentTarget)}
              >
                <Icon name="chevrons-up-down" size={14} />
                <span>{vault.name}</span>
              </button>
            )}
            <span className="spacer" />
            {iconButton("settings", "settings", "Settings")}
          </footer>
          <div
            className="resize-handle"
            aria-hidden="true"
            onPointerDown={resizeSidebar}
          />
        </aside>
      </div>
    </div>
  );
});
