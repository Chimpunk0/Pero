import type { Hotkeys } from "./lib/shortcuts";

export type ViewMode = "source" | "live" | "split" | "preview";
export type ThemePreference = "system" | "light" | "dark";
export type TabCycling = "recent" | "order";
export type LineSeparator = "\n" | "\r\n" | "\r";

export interface RecentFile {
  path: string;
  name: string;
  openedAt: number;
}

export interface Preferences {
  theme: ThemePreference;
  /** Frosted glass, on systems that have it. */
  transparency: boolean;
  viewMode: ViewMode;
  recentFiles: RecentFile[];
  fontSize: number;
  writingWidth: number;
  vaultPath: string | null;
  sidebarOpen: boolean;
  sidebarWidth: number;
  outlineOpen: boolean;
  autoSave: boolean;
  /** Opens files from outside Pero in a new tab of an existing window. */
  openInNewTab: boolean;
  /** How Ctrl+Tab moves between open tabs. */
  tabCycling: TabCycling;
  /** The narrow bar with buttons at the left edge. */
  ribbonOpen: boolean;
  /** Only the hotkeys that differ from the standard ones. */
  hotkeys: Hotkeys;
  /** Vault folders added by hand in the settings. */
  addedVaults: string[];
  openFiles: string[];
  activeFile: string | null;
}

export interface TextDocument {
  path: string;
  name: string;
  contents: string;
  revision: string;
}

export interface RecoveryDraft {
  path: string | null;
  name: string;
  content: string;
  savedContent: string;
  revision: string | null;
  lineSeparator: LineSeparator;
}

export interface VaultFile {
  path: string;
  /** Path below the vault folder, always written with `/`. */
  relative: string;
  kind: "note" | "text" | "image";
}

export interface Vault {
  root: string;
  name: string;
  files: VaultFile[];
  truncated: boolean;
}

export interface KnownVault {
  path: string;
  name: string;
}

export interface SearchHit {
  path: string;
  relative: string;
  matches: { line: number; text: string }[];
}

export interface OpenedPath {
  path: string;
  isFolder: boolean;
}

export interface TransferredTab {
  path: string | null;
  name: string;
  named: boolean;
  content: string;
  savedContent: string;
  revision: string | null;
  lineSeparator: LineSeparator;
  folder: string | null;
}

export interface WindowHandoff {
  tab: TransferredTab | null;
  vaultPath: string | null;
}
