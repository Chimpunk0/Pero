import type {
  PdfPaper,
  PdfStyle,
  Preferences,
  RecentFile,
  TabCycling,
  ThemePreference,
  ViewMode,
} from "../types";
import type { Hotkeys } from "./shortcuts";

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  transparency: true,
  viewMode: "live",
  recentFiles: [],
  fontSize: 16,
  writingWidth: 700,
  vaultPath: null,
  sidebarOpen: true,
  sidebarWidth: 270,
  outlineOpen: false,
  autoSave: false,
  openInNewTab: true,
  tabCycling: "recent",
  pdfStyle: "academic",
  pdfPaper: "a4",
  ribbonOpen: false,
  hotkeys: {},
  addedVaults: [],
  openFiles: [],
  activeFile: null,
};

const themes: ThemePreference[] = ["system", "light", "dark"];
const modes: ViewMode[] = ["source", "live", "split", "preview", "pdf"];
const tabCyclings: TabCycling[] = ["recent", "order"];
const pdfStyles: PdfStyle[] = ["academic", "report", "clean"];
const pdfPapers: PdfPaper[] = ["a4", "us-letter"];

export function normalizePreferences(value: unknown): Preferences {
  if (!value || typeof value !== "object") return { ...DEFAULT_PREFERENCES };

  const candidate = value as Partial<Preferences>;
  return {
    theme: themes.includes(candidate.theme as ThemePreference)
      ? (candidate.theme as ThemePreference)
      : DEFAULT_PREFERENCES.theme,
    transparency: validFlag(
      candidate.transparency,
      DEFAULT_PREFERENCES.transparency,
    ),
    viewMode: modes.includes(candidate.viewMode as ViewMode)
      ? (candidate.viewMode as ViewMode)
      : DEFAULT_PREFERENCES.viewMode,
    recentFiles: normalizeRecentFiles(candidate.recentFiles),
    fontSize: validNumber(
      candidate.fontSize,
      12,
      24,
      DEFAULT_PREFERENCES.fontSize,
    ),
    writingWidth: validNumber(
      candidate.writingWidth,
      600,
      1100,
      DEFAULT_PREFERENCES.writingWidth,
    ),
    vaultPath: validPath(candidate.vaultPath),
    sidebarOpen: validFlag(
      candidate.sidebarOpen,
      DEFAULT_PREFERENCES.sidebarOpen,
    ),
    sidebarWidth: validNumber(
      candidate.sidebarWidth,
      200,
      480,
      DEFAULT_PREFERENCES.sidebarWidth,
    ),
    outlineOpen: validFlag(
      candidate.outlineOpen,
      DEFAULT_PREFERENCES.outlineOpen,
    ),
    autoSave: validFlag(candidate.autoSave, DEFAULT_PREFERENCES.autoSave),
    openInNewTab: validFlag(
      candidate.openInNewTab,
      DEFAULT_PREFERENCES.openInNewTab,
    ),
    tabCycling: tabCyclings.includes(candidate.tabCycling as TabCycling)
      ? (candidate.tabCycling as TabCycling)
      : DEFAULT_PREFERENCES.tabCycling,
    pdfStyle: pdfStyles.includes(candidate.pdfStyle as PdfStyle)
      ? (candidate.pdfStyle as PdfStyle)
      : DEFAULT_PREFERENCES.pdfStyle,
    pdfPaper: pdfPapers.includes(candidate.pdfPaper as PdfPaper)
      ? (candidate.pdfPaper as PdfPaper)
      : DEFAULT_PREFERENCES.pdfPaper,
    ribbonOpen: validFlag(candidate.ribbonOpen, DEFAULT_PREFERENCES.ribbonOpen),
    hotkeys: validHotkeys(candidate.hotkeys),
    addedVaults: Array.isArray(candidate.addedVaults)
      ? candidate.addedVaults.filter((path) => validPath(path))
      : [],
    openFiles: Array.isArray(candidate.openFiles)
      ? candidate.openFiles.filter((path) => validPath(path)).slice(0, 30)
      : [],
    activeFile: validPath(candidate.activeFile),
  };
}

function validHotkeys(value: unknown): Hotkeys {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, hotkey]) => typeof hotkey === "string"),
  );
}

function validPath(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function validFlag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeRecentFiles(value: unknown): RecentFile[] {
  if (!Array.isArray(value)) return [];

  const unique = new Map<string, RecentFile>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<RecentFile>;
    if (
      typeof candidate.path !== "string" ||
      candidate.path.trim() === "" ||
      typeof candidate.name !== "string" ||
      candidate.name.trim() === ""
    ) {
      continue;
    }

    const normalizedPath = candidate.path.trim();
    if (!unique.has(normalizedPath)) {
      unique.set(normalizedPath, {
        path: normalizedPath,
        name: candidate.name.trim(),
        openedAt:
          typeof candidate.openedAt === "number" &&
          Number.isFinite(candidate.openedAt)
            ? candidate.openedAt
            : 0,
      });
    }
  }

  return [...unique.values()]
    .sort((a, b) => b.openedAt - a.openedAt)
    .slice(0, 10);
}

export function addRecentFile(
  recentFiles: RecentFile[],
  file: Omit<RecentFile, "openedAt">,
  openedAt = Date.now(),
): RecentFile[] {
  return normalizeRecentFiles([
    { ...file, openedAt },
    ...recentFiles.filter((recent) => recent.path !== file.path),
  ]);
}

export function removeRecentFile(
  recentFiles: RecentFile[],
  path: string,
): RecentFile[] {
  return recentFiles.filter((recent) => recent.path !== path);
}

function validNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.min(max, Math.max(min, value)))
    : fallback;
}
