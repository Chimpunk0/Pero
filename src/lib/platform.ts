import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  ExportPdfResult,
  KnownVault,
  OpenedPath,
  PdfPaper,
  PdfStyle,
  PdfUpdateResponse,
  Preferences,
  RecoveryDraft,
  SearchHit,
  TextDocument,
  ThemePreference,
  TransferredTab,
  TypstStatus,
  Vault,
  WindowHandoff,
} from "../types";
import {
  baseName,
  hasEnding,
  isMarkdownName,
  joinPath,
  withoutExtension,
} from "./paths";
import { normalizePreferences } from "./preferences";

const PREFERENCES_KEY = "pero.preferences";
let preferenceWriteQueue: Promise<void> = Promise.resolve();
let pendingPreferences: Preferences | null = null;
let flushingPreferences = false;

export function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

const isLinux = /Linux/.test(navigator.platform);
const isWindows = /Win/.test(navigator.platform);

/** On Linux and Windows, Pero has no menu bar and draws its own window buttons. */
export function hasBareWindow(): boolean {
  return isTauri() && (isLinux || isWindows);
}

/** The version in `tauri.conf.json`. The browser preview has none. */
export async function appVersion(): Promise<string | null> {
  return isTauri() ? getVersion() : null;
}

/** Whether frosted glass was on at the start. Null when the system has none. */
export function glassAtStart(): boolean | null {
  const glass = "__PERO_GLASS__" in window ? window.__PERO_GLASS__ : null;
  return typeof glass === "boolean" ? glass : null;
}

/** True for extra windows opened alongside the main Pero window. */
export function isSecondaryWindow(): boolean {
  return "__PERO_SECONDARY__" in window && window.__PERO_SECONDARY__ === true;
}

/** Lets the sidebar be see-through, or paints it in its plain color. */
export function paintGlass(on: boolean): void {
  if (on) document.documentElement.dataset.glass = isLinux ? "clear" : "tinted";
  else delete document.documentElement.dataset.glass;
}

/** Turns the glass on or off, both here and in the system. */
export async function setGlass(on: boolean): Promise<void> {
  const isOn = document.documentElement.dataset.glass !== undefined;
  if (glassAtStart() === null || on === isOn) return;
  paintGlass(on);
  await invoke("show_glass", { on });
}

/** The glass belongs to the system, so the system has to know the theme. */
export async function setNativeTheme(theme: ThemePreference): Promise<void> {
  // The glass on Linux has no color of its own.
  if (isTauri() && !isLinux)
    await getCurrentWindow().setTheme(theme === "system" ? null : theme);
}

export async function loadPreferences(): Promise<Preferences> {
  if (isTauri()) {
    return normalizePreferences(await invoke("load_preferences"));
  }

  try {
    const stored = localStorage.getItem(PREFERENCES_KEY);
    return normalizePreferences(stored ? JSON.parse(stored) : null);
  } catch {
    return normalizePreferences(null);
  }
}

export async function persistPreferences(
  preferences: Preferences,
): Promise<void> {
  if (isTauri()) {
    // Keep only the newest waiting snapshot so rapid changes (such as dragging
    // a slider) always land in order without queuing stale intermediate writes.
    pendingPreferences = preferences;
    if (flushingPreferences) return preferenceWriteQueue;
    flushingPreferences = true;
    preferenceWriteQueue = preferenceWriteQueue
      .catch(() => undefined)
      .then(async () => {
        let lastError: unknown;
        try {
          while (pendingPreferences !== null) {
            const next = pendingPreferences;
            pendingPreferences = null;
            try {
              await invoke<void>("save_preferences", { preferences: next });
              lastError = undefined;
            } catch (error) {
              lastError = error;
            }
          }
        } finally {
          flushingPreferences = false;
        }
        if (lastError !== undefined) throw lastError;
      });
    return preferenceWriteQueue;
  }

  localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
}

export async function chooseFile(): Promise<string | null> {
  if (!isTauri()) {
    throw new Error("Opening files is available in the desktop app.");
  }

  const selection = await open({
    multiple: false,
    directory: false,
    // Every file can be chosen. Rust checks if there is text inside.
    title: "Open file",
  });

  return typeof selection === "string" ? selection : null;
}

export async function chooseFolder(
  title = "Open a folder of notes",
): Promise<string | null> {
  if (!isTauri()) {
    throw new Error("Opening folders is available in the desktop app.");
  }

  const selection = await open({
    multiple: false,
    directory: true,
    title,
  });

  return typeof selection === "string" ? selection : null;
}

export async function chooseSavePath(
  currentName: string,
  folder: string | null = null,
): Promise<string | null> {
  if (!isTauri()) {
    throw new Error("Saving files is available in the desktop app.");
  }

  const selection = await save({
    title: "Save file",
    defaultPath: folder ? joinPath(folder, currentName) : currentName,
  });

  if (!selection) return null;
  // A note named "todo" becomes "todo.md". A file such as "Makefile" has no
  // ending on purpose.
  if (!isMarkdownName(currentName) || hasEnding(baseName(selection)))
    return selection;
  const path = `${selection}.md`;
  // The dialog only asked about replacing "todo", not "todo.md".
  if (await invoke<boolean>("file_exists", { path }))
    throw new Error(
      `“${baseName(path)}” already exists. To replace it, save again and type the name with “.md”.`,
    );
  return path;
}

export async function choosePdfExportPath(
  currentName: string,
  folder: string | null = null,
): Promise<string | null> {
  if (!isTauri()) {
    throw new Error("Exporting PDFs is available in the desktop app.");
  }

  const defaultName = `${withoutExtension(currentName) || "Untitled"}.pdf`;
  const selection = await save({
    title: "Export as PDF",
    defaultPath: folder ? joinPath(folder, defaultName) : defaultName,
    filters: [{ name: "PDF Document", extensions: ["pdf"] }],
  });

  if (!selection) return null;
  if (/\.pdf$/i.test(selection)) return selection;
  const path = `${selection}.pdf`;
  if (await invoke<boolean>("file_exists", { path })) {
    throw new Error(
      `“${baseName(path)}” already exists. To replace it, export again and type the name with “.pdf”.`,
    );
  }
  return path;
}

export async function typstStatus(): Promise<TypstStatus> {
  if (!isTauri()) {
    return {
      available: false,
      version: null,
      source: null,
      downloadSupported: false,
      downloadSizeMb: 0,
    };
  }
  return invoke("typst_status");
}

export async function installTypst(): Promise<TypstStatus> {
  if (!isTauri()) {
    throw new Error("Installing Typst is available in the desktop app.");
  }
  return invoke("install_typst");
}

export async function choosePdfTemplatePath(
  folder: string | null = null,
): Promise<string | null> {
  if (!isTauri()) {
    throw new Error("Choosing templates is available in the desktop app.");
  }
  const selection = await open({
    multiple: false,
    directory: false,
    title: "Choose Typst PDF template",
    defaultPath: folder ?? undefined,
    filters: [{ name: "Typst template", extensions: ["typ"] }],
  });
  return typeof selection === "string" ? selection : null;
}

export async function chooseNewPdfTemplatePath(
  folder: string | null = null,
): Promise<string | null> {
  if (!isTauri()) {
    throw new Error("Creating templates is available in the desktop app.");
  }
  const selection = await save({
    title: "Create Typst PDF template",
    defaultPath: folder ? joinPath(folder, "pdf-style.typ") : "pdf-style.typ",
    filters: [{ name: "Typst template", extensions: ["typ"] }],
  });
  if (!selection) return null;
  if (/\.typ$/i.test(selection)) return selection;
  const path = `${selection}.typ`;
  if (await invoke<boolean>("file_exists", { path })) {
    throw new Error(
      `“${baseName(path)}” already exists. Choose a different name or pick it with “Choose template file…”.`,
    );
  }
  return path;
}

export async function createPdfTemplate(destination: string): Promise<void> {
  if (!isTauri()) {
    throw new Error("Creating templates is available in the desktop app.");
  }
  await invoke("create_pdf_template", { destination });
}

export interface PdfCompileInput {
  markdown: string;
  fallbackTitle: string;
  defaults: { style: PdfStyle; paper: PdfPaper };
  resolvedImages: Record<string, string | null>;
  templatePath: string | null;
}

export interface PdfUpdateInput extends PdfCompileInput {
  sessionId: string;
  seq: number;
}

export async function pdfExtractImages(markdown: string): Promise<string[]> {
  if (!isTauri()) return [];
  return invoke("pdf_extract_images", { markdown });
}

export async function pdfUpdate(
  request: PdfUpdateInput,
): Promise<PdfUpdateResponse | null> {
  return invoke("pdf_update", { request });
}

export async function readPdfPage(page: number): Promise<ArrayBuffer> {
  return invoke("read_pdf_page", { page });
}

export async function pdfStop(sessionId: string | null = null): Promise<void> {
  if (isTauri()) await invoke("pdf_stop", { sessionId });
}

export async function exportPdf(
  destination: string,
  request: PdfCompileInput,
): Promise<ExportPdfResult> {
  if (!isTauri()) {
    throw new Error("Exporting PDFs is available in the desktop app.");
  }
  return invoke("export_pdf", {
    request: {
      destination,
      ...request,
    },
  });
}

export async function readTextFile(path: string): Promise<TextDocument> {
  return invoke("read_text_file", { path });
}

export async function writeTextFile(
  path: string,
  contents: string,
  expectedRevision: string | null,
  currentDocumentPath: string | null = null,
): Promise<TextDocument> {
  return invoke("write_text_file", {
    path,
    contents,
    expectedRevision,
    currentDocumentPath,
  });
}

export async function trashFile(
  path: string,
  expectedRevision: string | null = null,
): Promise<void> {
  if (!isTauri()) {
    throw new Error("Deleting files is available in the desktop app.");
  }
  await invoke("trash_file", { path, expectedRevision });
}

export interface NativeMenuState {
  mode: Preferences["viewMode"];
  ribbonOpen: boolean;
  /** True while a dialog or file operation has to finish first. */
  blocked: boolean;
  /** Commands that make no sense right now. */
  disabled: string[];
  /** Hotkeys by command, in the notation of the native menu. */
  hotkeys: Record<string, string>;
}

export async function syncNativeMenu(
  recentFiles: Preferences["recentFiles"],
  state: NativeMenuState,
): Promise<void> {
  if (isTauri() && !isLinux && !isWindows)
    await invoke("sync_native_menu", { recentFiles, state });
}

export async function listVault(path: string): Promise<Vault> {
  return invoke("list_vault", { path });
}

export async function searchVault(
  path: string,
  query: string,
): Promise<SearchHit[]> {
  return invoke("search_vault", { path, query });
}

/** The Obsidian vault around a note, if it lives inside one. */
export async function findVaultRoot(path: string): Promise<string | null> {
  return isTauri() ? invoke("find_vault_root", { path }) : null;
}

export async function listObsidianVaults(): Promise<KnownVault[]> {
  return isTauri() ? invoke("list_obsidian_vaults") : [];
}

export async function readImage(path: string): Promise<ArrayBuffer | null> {
  return isTauri() ? invoke("read_image", { path }) : null;
}

/** Files opened from Finder, dropped on the window, or given as arguments. */
export async function takeOpenedPaths(): Promise<OpenedPath[]> {
  return isTauri() ? invoke("take_opened_paths") : [];
}

/** Initial tab or folder handed to a newly opened secondary window. */
export async function takeWindowHandoff(): Promise<WindowHandoff | null> {
  return isTauri() ? invoke("take_window_handoff") : null;
}

/** Opens a new Pero window, optionally with a moved tab, file, or folder. */
export async function openNewWindow(
  options: {
    tab?: TransferredTab;
    path?: string;
    vaultPath?: string | null;
  } = {},
): Promise<void> {
  if (!isTauri()) {
    throw new Error("Opening new windows is available in the desktop app.");
  }
  await invoke("open_new_window", {
    tab: options.tab ?? null,
    path: options.path ?? null,
    vaultPath: options.vaultPath ?? null,
  });
}

/** Asks every open Pero window to close cleanly. */
export async function quitApp(): Promise<void> {
  if (isTauri()) await invoke("quit_app");
}

export async function revealInFinder(path: string): Promise<void> {
  await revealItemInDir(path);
}

export async function openInObsidian(path: string): Promise<void> {
  try {
    await openUrl(`obsidian://open?path=${encodeURIComponent(path)}`);
  } catch {
    throw new Error("Obsidian could not be opened. Is it installed?");
  }
}

// Serialize recovery writes so an older snapshot cannot replace a newer one.
let recoveryWriteQueue: Promise<void> = Promise.resolve();
const RECOVERY_KEY = "pero.recovery";

function isDraft(value: unknown): value is RecoveryDraft {
  if (typeof value !== "object" || value === null) return false;
  const draft = value as Partial<RecoveryDraft>;
  return (
    typeof draft.content === "string" &&
    typeof draft.savedContent === "string" &&
    typeof draft.name === "string" &&
    (draft.path === null || typeof draft.path === "string") &&
    (draft.revision === null || typeof draft.revision === "string") &&
    ["\n", "\r\n", "\r"].includes(draft.lineSeparator ?? "")
  );
}

export async function loadRecovery(): Promise<RecoveryDraft[]> {
  const value: unknown = isTauri()
    ? await invoke("load_recovery")
    : JSON.parse(localStorage.getItem(RECOVERY_KEY) ?? "[]");
  // Older versions stored a single draft instead of a list.
  const drafts = Array.isArray(value) ? value : [value];
  if (!drafts.every(isDraft)) {
    throw new Error(
      "The recovery draft is damaged. Its file has been kept for manual recovery.",
    );
  }
  return drafts;
}

/** Replaces all stored drafts. An empty list removes them. */
export function persistRecovery(drafts: RecoveryDraft[]): Promise<void> {
  recoveryWriteQueue = recoveryWriteQueue
    .catch(() => undefined)
    .then(async () => {
      if (isTauri()) await invoke("save_recovery", { drafts });
      else if (drafts.length > 0)
        localStorage.setItem(RECOVERY_KEY, JSON.stringify(drafts));
      else localStorage.removeItem(RECOVERY_KEY);
    });
  return recoveryWriteQueue;
}
