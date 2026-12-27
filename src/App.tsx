import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppBanners } from "./components/AppBanners";
import { AppSidebar, Ribbon } from "./components/AppSidebar";
import { Icon } from "./components/Icon";
import { Menu, type OpenMenu } from "./components/Menu";
import { NotePane, type NotePaneHandle } from "./components/NotePane";
import { OutlinePane } from "./components/Outline";
import { Palette, type PaletteItem } from "./components/Palette";
import {
  SettingsDialog,
  type SettingsSection,
} from "./components/SettingsDialog";
import { StatusBar } from "./components/StatusBar";
import { TabBar } from "./components/TabBar";
import { TabSwitcher } from "./components/TabSwitcher";
import { TrashDialog } from "./components/TrashDialog";
import { UnsavedDialog } from "./components/UnsavedDialog";
import { ViewHeader } from "./components/ViewHeader";
import { WindowButtons } from "./components/WindowButtons";
import { useDocuments } from "./hooks/useDocuments";
import { usePreferences } from "./hooks/usePreferences";
import { useDraftWriting, useRecovery } from "./hooks/useRecovery";
import { useTabSwitcher } from "./hooks/useTabSwitcher";
import { useVault } from "./hooks/useVault";
import {
  buildModeMenu,
  buildNoteMenu,
  buildRowMenu,
  buildTabMenu,
  buildVaultMenu,
  FORMAT_NAMES,
  hotkeyLabel,
  REVEAL_LABEL,
  VIEW_MODES,
  type CommandEntry,
} from "./lib/appMenus";
import { getErrorMessage } from "./lib/errors";
import { cachedImage, loadImage } from "./lib/images";
import { openMarkdownLink } from "./lib/links";
import type { LinkSuggestion, NoteContext } from "./lib/noteContext";
import { findSection, type Heading } from "./lib/outline";
import {
  baseName,
  fileNameFor,
  folderOf,
  hasEnding,
  isInside,
  isMarkdownName,
  joinPath,
  shortFolder,
  withoutExtension,
} from "./lib/paths";
import {
  chooseFolder,
  chooseNewPdfTemplatePath,
  choosePdfExportPath,
  choosePdfTemplatePath,
  createPdfTemplate,
  exportPdf,
  findVaultRoot,
  glassAtStart,
  hasBareWindow,
  isSecondaryWindow,
  isTauri,
  listObsidianVaults,
  openInObsidian,
  openNewWindow,
  pdfExtractImages,
  quitApp,
  revealInFinder,
  syncNativeMenu,
  takeOpenedPaths,
  takeWindowHandoff,
  typstStatus,
  type NativeMenuState,
} from "./lib/platform";
import { collectLocalImageTargets, readPdfSettings } from "./lib/pdfSettings";
import {
  acceleratorFor,
  commandFor,
  FORMATS,
  isMac,
  windowCommandFor,
  type CommandId,
  type FormatId,
} from "./lib/shortcuts";
import {
  isDirty,
  isNote,
  isPristine,
  recentTabs,
  toTransferredTab,
  type NoteTab,
} from "./lib/tabs";
import { linkTextFor, resolveFile, splitLink, type TreeRow } from "./lib/vault";
import type { Vault } from "./types";
import "./styles/theme.css";
import "./styles/layout.css";
import "./styles/controls.css";
import "./styles/note.css";

/** Something to do once the tab `id` is on the screen. */
interface PendingVisit {
  id: number;
  title?: boolean;
  format?: FormatId;
  find?: "find" | "replace";
  line?: number;
  match?: string;
}

const EMPTY_COMMANDS: CommandEntry[] = [];

/** Keeps a callback identity stable across renders while calling the latest version. */
function useStable<Args extends unknown[], Result>(
  fn: (...args: Args) => Result,
) {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: Args) => ref.current(...args), []);
}

/** The path of a note below the vault folder, or null when it is elsewhere. */
function relativeTo(vault: Vault | null, path: string | null): string | null {
  if (!vault || !path || !isInside(vault.root, path)) return null;
  return path.slice(vault.root.length + 1).replace(/\\/g, "/");
}

/**
 * Whether links in a note lead into the open folder. A file from somewhere else
 * has its own surroundings, even if the folder has files with the same names.
 */
const belongsTo = (vault: Vault | null, tab: NoteTab) =>
  vault !== null && (tab.path === null || isInside(vault.root, tab.path));

/** True for a link such as "report.pdf", but not for one to a note. */
const isOtherFile = (target: string) =>
  hasEnding(target) && !isMarkdownName(target);

function App() {
  const [sessionReady, setSessionReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("Appearance");
  const [palette, setPalette] = useState<"notes" | "commands" | null>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [sidebarView, setSidebarView] = useState<"files" | "search">("files");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocus, setSearchFocus] = useState(0);
  // Set while the settings wait for a new hotkey. All others then rest.
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [pendingVisit, setPendingVisit] = useState<PendingVisit | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const panesRef = useRef(new Map<number, NotePaneHandle>());
  const paneCallbacksRef = useRef(
    new Map<number, (pane: NotePaneHandle | null) => void>(),
  );
  const paneRefFor = useCallback((id: number) => {
    let callback = paneCallbacksRef.current.get(id);
    if (!callback) {
      // Keep the cached callback even when React calls ref(null) between
      // renders; replacing it would break React.memo on hidden NotePanes.
      callback = (pane) => {
        if (pane) panesRef.current.set(id, pane);
        else panesRef.current.delete(id);
      };
      paneCallbacksRef.current.set(id, callback);
    }
    return callback;
  }, []);
  const folderClosedRef = useRef(false);

  const {
    preferences,
    loaded: preferencesLoaded,
    isDark,
    hotkeys,
    foundVaults,
    vaults,
    focusCount,
    setPreference,
    setMode,
    recordRecentFile,
    forgetRecentFile,
    persistSession,
  } = usePreferences({ settingsOpen, onError: setError });

  const { recentFiles } = preferences;
  const recovery = useRecovery(setError);
  // Until a recovered draft is restored or discarded, nothing else happens.
  const ready = preferencesLoaded && recovery.ready;
  const vault = useVault(setError);
  const documents = useDocuments({
    ready,
    autoSave: preferences.autoSave,
    defaultFolder: vault.vault?.root ?? null,
    onError: setError,
    onFileUsed: recordRecentFile,
    onFileMissing: forgetRecentFile,
    onFileCreated: () => void vault.refresh(),
    onTextReplaced: (id, text) => panesRef.current.get(id)?.setText(text),
  });
  const { active, state } = documents;
  const activeIsNote = isNote(active);
  const activeIsDirty = isDirty(active);
  // Text and code files have no modes. They look like Source.
  const mode = activeIsNote ? preferences.viewMode : "source";
  const drafts = useDraftWriting(recovery, state.tabs, setError);
  const blocked = !ready || documents.busy;

  // --------------------------------------------------- Starting and closing

  const openWaitingPaths = async () => {
    // Rust keeps the paths, so nothing is lost while a dialog is open.
    if (documents.busyRef.current) return;
    const paths = await takeOpenedPaths().catch(() => []);
    for (const { path, isFolder } of paths) {
      if (isFolder) await openFolder(path);
      else await visit(path, { newTab: true });
    }
  };
  const openWaitingPathsRef = useRef(openWaitingPaths);
  openWaitingPathsRef.current = openWaitingPaths;

  const startedRef = useRef(false);
  useEffect(() => {
    if (!ready || startedRef.current) return;
    startedRef.current = true;
    if (isSecondaryWindow()) {
      void takeWindowHandoff()
        .catch(() => null)
        .then((handoff) => {
          if (handoff?.vaultPath) void vault.open(handoff.vaultPath);
          if (handoff?.tab) documents.adoptTransferred(handoff.tab);
        })
        .finally(() => setSessionReady(true));
      return;
    }
    if (preferences.vaultPath) void vault.open(preferences.vaultPath);
    void documents
      .restoreSession(preferences.openFiles, preferences.activeFile)
      .then(() => setSessionReady(true));
    // Runs once, with the preferences from disk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    if (!isTauri() || !sessionReady) return;
    const stop = listen("paths-opened", () => openWaitingPathsRef.current());
    // Ask once more, for files that arrived before the listener was in place.
    void stop.then(() => openWaitingPathsRef.current());
    return () => void stop.then((unlisten) => unlisten());
  }, [sessionReady]);

  useEffect(() => {
    if (sessionReady && !documents.busy) void openWaitingPathsRef.current();
  }, [sessionReady, documents.busy]);

  // Remember the session, but never before the last one has been restored.
  const vaultPath = vault.vault?.root ?? null;
  const openFiles = JSON.stringify(
    state.tabs.flatMap((tab) => (tab.path ? [tab.path] : [])),
  );
  useEffect(() => {
    persistSession({
      sessionReady,
      vaultLoading: vault.loading,
      vaultPath,
      openFiles,
      activeFile: active.path,
    });
  }, [
    persistSession,
    sessionReady,
    vault.loading,
    vaultPath,
    openFiles,
    active.path,
  ]);

  const closeAllowedRef = useRef(false);
  const closeWindowRef = useRef(async () => false);
  // Returns true when the window may close.
  closeWindowRef.current = async () => {
    setSettingsOpen(false);
    setPalette(null);
    const agreed = await documents.settleAll("closing Pero");
    if (!agreed) return false;
    try {
      await drafts.finish();
      const text = new Map(agreed.map((tab) => [tab.id, tab.content]));
      if (
        documents.stateRef.current.tabs.some(
          (tab) => isDirty(tab) && tab.content !== text.get(tab.id),
        )
      )
        throw new Error(
          "New edits were made while closing. Your text has been kept.",
        );
      return true;
    } catch (cause) {
      drafts.resume(documents.stateRef.current.tabs);
      setError(`Pero could not close the window: ${getErrorMessage(cause)}`);
      return false;
    }
  };
  // Keep an offered draft intact if the user closes before deciding.
  const recoveryPendingRef = useRef(false);
  recoveryPendingRef.current = !recovery.ready;

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (closeAllowedRef.current) return;
      if (!documents.stateRef.current.tabs.some(isDirty)) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    if (!isTauri())
      return () => window.removeEventListener("beforeunload", beforeUnload);

    const appWindow = getCurrentWindow();
    // Without preventDefault, Tauri closes the window after this function.
    const stop = appWindow.onCloseRequested(async (event) => {
      if (recoveryPendingRef.current) return;
      event.preventDefault();
      if (!(await closeWindowRef.current())) return;
      closeAllowedRef.current = true;
      // `close` would only ask again. `destroy` really closes the window.
      await appWindow.destroy().catch((cause) => {
        closeAllowedRef.current = false;
        drafts.resume(documents.stateRef.current.tabs);
        setError(`Pero could not close the window: ${getErrorMessage(cause)}`);
      });
    });
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      void stop.then((unlisten) => unlisten());
    };
    // Registered once. Everything that changes is read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const title = `${activeIsDirty ? "• " : ""}${withoutExtension(active.name)} — Pero`;
    document.title = title;
    // On a Mac the title is hidden, and setting it would move the window
    // buttons away from the place chosen in tauri.conf.json.
    if (isTauri() && !isMac)
      void getCurrentWindow()
        .setTitle(title)
        .catch(() => undefined);
  }, [active.name, activeIsDirty]);

  // ------------------------------------------------------ Folders and links

  const openFolder = async (path: string) => {
    folderClosedRef.current = false;
    if (await vault.open(path)) {
      setSidebarView("files");
      setPreference({ sidebarOpen: true });
    }
  };

  /** The vault around a note. Null when it is not inside of one. */
  const vaultAround = async (path: string) => {
    // Every vault has a hidden ".obsidian" folder. A vault that keeps its
    // settings elsewhere is still found through the list of vaults.
    const root = await findVaultRoot(path);
    const known = vaults.find((entry) => isInside(entry.path, path));
    return root ?? known?.path ?? null;
  };

  const showInObsidian = async (path: string) => {
    const root = await vaultAround(path);
    if (!root)
      throw new Error(
        "This note is not inside an Obsidian vault. If it should be, add the vault in Settings → Obsidian.",
      );
    await openInObsidian(path);
    // Obsidian only opens notes from vaults in its own list.
    const known = await listObsidianVaults();
    if (known.length > 0 && !known.some((entry) => isInside(entry.path, path)))
      setError(
        `Obsidian does not know the vault “${baseName(root)}” yet. Choose “Open folder as vault” in Obsidian once, then try again.`,
      );
  };

  /** Obsidian reads the file, so the newest text has to be saved first. */
  const showActiveInObsidian = async () => {
    const { id } = active;
    if ((active.path === null || activeIsDirty) && !(await documents.save()))
      return;
    const path = documents.stateRef.current.tabs.find(
      (tab) => tab.id === id,
    )?.path;
    if (path) await showInObsidian(path);
  };

  const addVault = async () => {
    try {
      const path = await chooseFolder("Choose an Obsidian vault");
      if (!path) return;
      // The message that led here may no longer be true.
      setError(null);
      if (!vaults.some((entry) => entry.path === path))
        setPreference({ addedVaults: [...preferences.addedVaults, path] });
    } catch (cause) {
      setError(getErrorMessage(cause));
    }
  };

  const pickFolder = async () => {
    try {
      const path = await chooseFolder();
      if (path) await openFolder(path);
    } catch (cause) {
      setError(getErrorMessage(cause));
    }
  };

  // Opening a note from an Obsidian vault shows the vault around it, so links
  // and images work without any setup. Closing the folder turns this off.
  useEffect(() => {
    if (!sessionReady || !active.path) return;
    let current = true;
    void vaultAround(active.path)
      .then((root) => {
        if (!current || !root) return;
        if (!vault.vaultRef.current && !folderClosedRef.current)
          void vault.open(root);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.path, sessionReady]);

  /** Opens a note and then moves to a line in it, or focuses the editor. */
  const visit = async (
    path: string,
    {
      newTab = false,
      section,
      line,
      match,
      focus = true,
    }: {
      newTab?: boolean;
      section?: string;
      line?: number;
      match?: string;
      focus?: boolean;
    } = {},
  ) => {
    const tab = await documents.open(path, { newTab });
    if (!tab) return;
    const place = section
      ? (findSection(tab.content, section) ?? undefined)
      : line;
    if (focus || place) setPendingVisit({ id: tab.id, line: place, match });
  };

  const createNote = (note: { name?: string; folder?: string | null } = {}) => {
    const tab = documents.create({
      folder: vault.vault?.root ?? null,
      // A chosen name is worth keeping, even before there is any text.
      named: note.name !== undefined,
      ...note,
    });
    if (!tab) return;
    if (preferences.viewMode === "preview") setMode("live");
    // A new note starts with its name, as in Obsidian.
    setPendingVisit({ id: tab.id, title: !note.name });
  };

  const createTab = () => {
    const tab = documents.create({ folder: vault.vault?.root ?? null });
    if (!tab) return;
    if (preferences.viewMode === "preview") setMode("live");
    setPendingVisit({ id: tab.id });
  };

  const nameNote = () => {
    if (mode === "split" || mode === "preview") setMode("live");
    setPendingVisit({ id: active.id, title: true });
  };

  const format = (id: FormatId) =>
    setPendingVisit({ id: active.id, format: id });

  useEffect(() => {
    if (!pendingVisit) return;
    const pane = panesRef.current.get(pendingVisit.id);
    if (pane && pendingVisit.id === state.activeId) {
      if (pendingVisit.title) pane.focusTitle();
      else if (pendingVisit.format) pane.format(pendingVisit.format);
      else if (pendingVisit.find) pane.find(pendingVisit.find === "replace");
      else if (pendingVisit.line)
        pane.reveal(pendingVisit.line, pendingVisit.match);
      else pane.focus();
    }
    setPendingVisit(null);
  }, [pendingVisit, state.activeId]);

  const followNoteLink = (tab: NoteTab, link: string, newTab: boolean) => {
    const { target, section } = splitLink(link);
    if (!target) {
      // `tab` is from when the note was opened. Look at the text of now.
      const now = documents.stateRef.current.tabs.find(
        ({ id }) => id === tab.id,
      );
      const line = findSection((now ?? tab).content, section);
      if (line) setPendingVisit({ id: tab.id, line });
      return;
    }
    const relative = relativeTo(vault.vault, tab.path);
    const file = belongsTo(vault.vault, tab)
      ? resolveFile(vault.index, target, relative)
      : null;
    if (file && file.kind !== "image") {
      void visit(file.path, { newTab, section });
      return;
    }
    if (file || (relative !== null && isOtherFile(target))) {
      setError(
        `Pero opens notes and text files only, not “${baseName(target)}”.`,
      );
      return;
    }
    const name = hasEnding(target) ? target : `${target}.md`;
    if (relative === null && tab.path) {
      // Outside of a folder there is no list to look in, so try beside it.
      void visit(joinPath(folderOf(tab.path), name), { newTab, section });
      return;
    }
    // Like Obsidian, a link to a missing note starts that note. It only
    // becomes a file once it is saved.
    createNote({ name: baseName(name) });
  };
  const followNoteLinkRef = useRef(followNoteLink);
  followNoteLinkRef.current = followNoteLink;

  const searchFor = (query: string | null) => {
    if (!vault.vault) {
      setError("Open a folder first to search through its notes.");
      return;
    }
    if (query !== null) setSearchQuery(query);
    setPreference({ sidebarOpen: true });
    setSidebarView("search");
    setSearchFocus((count) => count + 1);
  };
  const searchForRef = useRef(searchFor);
  searchForRef.current = searchFor;

  const suggestions = useMemo<LinkSuggestion[]>(
    () =>
      (vault.vault?.files ?? [])
        .filter((file) => file.kind === "note")
        .map((file) => ({
          link: linkTextFor(vault.index, file),
          folder: folderOf(file.relative),
        })),
    [vault.vault, vault.index],
  );

  // Changes only with the folder, so typing never rebuilds rendered links.
  const createContext = useCallback(
    (tab: NoteTab): NoteContext => {
      const relative = relativeTo(vault.vault, tab.path);
      const imagePath = (source: string) => {
        if (/^(\/|[a-zA-Z]:[\\/])/.test(source)) return source;
        return (
          (belongsTo(vault.vault, tab)
            ? resolveFile(vault.index, source, relative)?.path
            : null) ?? (tab.path ? joinPath(folderOf(tab.path), source) : null)
        );
      };
      return {
        suggestions,
        linkExists: (link) => {
          const { target } = splitLink(link);
          return (
            !target ||
            !belongsTo(vault.vault, tab) ||
            resolveFile(vault.index, target, relative) !== null
          );
        },
        openLink: (link, newTab) =>
          followNoteLinkRef.current(tab, link, newTab),
        openTag: (tag) => searchForRef.current(`#${tag}`),
        openExternal: (address) =>
          void openMarkdownLink(address).catch((cause) =>
            setError(getErrorMessage(cause)),
          ),
        openMenu: setMenu,
        cachedImage: (source) => {
          const path = imagePath(source);
          return path ? cachedImage(path) : undefined;
        },
        loadImage: async (source) => {
          const path = imagePath(source);
          return path ? loadImage(path) : null;
        },
        resolveImagePath: imagePath,
      };
    },
    [vault.vault, vault.index, suggestions],
  );

  // --------------------------------------------------------------- Commands

  const attempt = useCallback(
    (action: Promise<void>) =>
      void action.catch((cause) => setError(getErrorMessage(cause))),
    [],
  );

  const moveTabToNewWindow = async (tab: NoteTab) => {
    if (!isTauri() || documents.stateRef.current.tabs.length <= 1) return;
    if (documents.busyRef.current) return;
    try {
      await openNewWindow({
        tab: toTransferredTab(tab),
        vaultPath: vault.vaultRef.current?.root ?? null,
      });
      documents.detach(tab.id);
    } catch (cause) {
      setError(getErrorMessage(cause));
    }
  };

  function openSettings(section: SettingsSection = "Appearance") {
    setSettingsSection(section);
    setSettingsOpen(true);
  }

  function find(replace: boolean) {
    if (mode === "preview") setMode("live");
    setPendingVisit({ id: active.id, find: replace ? "replace" : "find" });
  }

  const exportingPdfRef = useRef(false);
  const exportActiveAsPdf = async () => {
    if (exportingPdfRef.current) return;
    const current = documents.stateRef.current.tabs.find(
      (tab) => tab.id === documents.stateRef.current.activeId,
    );
    if (!current || !isNote(current) || !isTauri()) return;
    exportingPdfRef.current = true;
    try {
      const status = await typstStatus();
      if (!status.available) {
        setMode("pdf");
        return;
      }
      const folder = current.path
        ? folderOf(current.path)
        : (vault.vaultRef.current?.root ?? null);
      const destination = await choosePdfExportPath(current.name, folder);
      if (!destination) return;
      const ctx = createContext(current);
      const targets = await pdfExtractImages(current.content).catch(() =>
        collectLocalImageTargets(current.content),
      );
      const resolvedImages: Record<string, string | null> = {};
      for (const target of targets) {
        resolvedImages[target] = ctx.resolveImagePath?.(target) ?? null;
      }
      const pdfSettings = readPdfSettings(current.content, {
        pdfStyle: preferences.pdfStyle,
        pdfPaper: preferences.pdfPaper,
      });
      const templatePath = pdfSettings.template
        ? (ctx.resolveImagePath?.(pdfSettings.template) ?? pdfSettings.template)
        : null;
      const result = await exportPdf(destination, {
        markdown: current.content,
        fallbackTitle: withoutExtension(current.name),
        defaults: {
          style: preferences.pdfStyle,
          paper: preferences.pdfPaper,
        },
        resolvedImages,
        templatePath,
      });
      if (result.warnings.length > 0) {
        const extra =
          result.warnings.length > 1
            ? ` (+${result.warnings.length - 1} more)`
            : "";
        setError(
          `Exported “${baseName(destination)}” with notices: ${result.warnings[0]}${extra}`,
        );
      }
    } catch (cause) {
      setError(`Could not export PDF: ${getErrorMessage(cause)}`);
    } finally {
      exportingPdfRef.current = false;
    }
  };

  const commands: CommandEntry[] = [
    { id: "new", name: "Create new note", run: () => createNote() },
    { id: "new-tab", name: "New tab", run: createTab },
    {
      id: "new-window",
      name: "New window",
      run: () => attempt(openNewWindow()),
      available: isTauri(),
    },
    {
      id: "move-tab-to-new-window",
      name: "Move tab to new window",
      run: () => void moveTabToNewWindow(active),
      available: isTauri() && state.tabs.length > 1,
    },
    {
      id: "name-note",
      name: "Name this note",
      run: nameNote,
      // Renaming a file would break the links to it, so leave that to Obsidian.
      available: active.path === null,
    },
    {
      id: "switcher",
      name: "Open quick switcher",
      run: () => setPalette("notes"),
    },
    {
      id: "palette",
      name: "Open command palette",
      run: () => setPalette("commands"),
    },
    {
      id: "open",
      name: "Open file…",
      run: () =>
        void documents
          .chooseAndOpen()
          .then((tab) => tab && setPendingVisit({ id: tab.id })),
    },
    {
      id: "open-folder",
      name: "Open folder…",
      run: () => void pickFolder(),
    },
    {
      id: "refresh-folder",
      name: "Refresh folder",
      run: () => void vault.refresh(false),
      available: vault.vault !== null,
    },
    {
      id: "close-folder",
      name: "Close folder",
      run: () => {
        folderClosedRef.current = true;
        vault.close();
        setSidebarView("files");
      },
      available: vault.vault !== null,
    },
    { id: "save", name: "Save", run: () => void documents.save() },
    {
      id: "save-as",
      name: "Save as…",
      run: () => void documents.save(true),
    },
    {
      id: "export-pdf",
      name: "Export as PDF…",
      run: () => void exportActiveAsPdf(),
      available: isTauri() && activeIsNote,
    },
    {
      id: "close-tab",
      name: "Close current tab",
      run: () => void documents.close([active.id]),
    },
    {
      id: "reopen-tab",
      name: "Reopen closed tab",
      run: () =>
        void documents
          .reopenClosed()
          .then((tab) => tab && setPendingVisit({ id: tab.id })),
      available: documents.canReopen,
    },
    {
      id: "next-tab",
      name: "Go to next tab",
      run: () => documents.showNeighbour(1),
    },
    {
      id: "previous-tab",
      name: "Go to previous tab",
      run: () => documents.showNeighbour(-1),
    },
    {
      id: "back",
      name: "Navigate back",
      run: () => void documents.travel("back"),
      available: active.back.length > 0,
    },
    {
      id: "forward",
      name: "Navigate forward",
      run: () => void documents.travel("forward"),
      available: active.forward.length > 0,
    },
    { id: "find", name: "Find in current note", run: () => find(false) },
    {
      id: "replace",
      name: "Find and replace in current note",
      run: () => find(true),
    },
    {
      id: "search",
      name: "Search in all notes",
      run: () => searchFor(null),
      available: vault.vault !== null,
    },
    {
      id: "toggle-reading",
      name: "Toggle reading view",
      run: () => setMode(mode === "preview" ? "live" : "preview"),
      available: activeIsNote,
    },
    ...VIEW_MODES.map(([value, , name]) => ({
      id: `mode:${value}` as const,
      name: `View mode: ${name}`,
      run: () => setMode(value),
      available: activeIsNote,
    })),
    {
      id: "toggle-sidebar",
      name: "Toggle left sidebar",
      run: () => setPreference({ sidebarOpen: !preferences.sidebarOpen }),
    },
    {
      id: "toggle-outline",
      name: "Toggle outline",
      run: () => setPreference({ outlineOpen: !preferences.outlineOpen }),
    },
    {
      id: "toggle-ribbon",
      name: "Toggle ribbon",
      run: () => setPreference({ ribbonOpen: !preferences.ribbonOpen }),
    },
    ...FORMATS.map((id) => ({
      id,
      name: FORMAT_NAMES[id],
      run: () => format(id),
      available: activeIsNote && mode !== "preview",
    })),
    {
      id: "open-in-obsidian",
      name:
        active.path === null || activeIsDirty
          ? "Save and open in Obsidian"
          : "Open in Obsidian",
      run: () => attempt(showActiveInObsidian()),
      available: activeIsNote,
    },
    {
      id: "copy-path",
      name: "Copy path",
      run: () => attempt(navigator.clipboard.writeText(active.path!)),
      available: active.path !== null,
    },
    {
      id: "delete-file",
      name: "Move to Trash",
      run: () => void trashPath(active.path!, active.name),
      available: isTauri() && active.path !== null,
    },
    {
      id: "reveal",
      name: REVEAL_LABEL,
      run: () => attempt(revealInFinder(active.path!)),
      available: active.path !== null,
    },
    {
      id: "clear-recent",
      name: "Clear recent notes",
      run: () => setPreference({ recentFiles: [] }),
      available: recentFiles.length > 0,
    },
    {
      id: "settings",
      name: "Open settings",
      run: () => openSettings("Appearance"),
    },
    {
      id: "about",
      name: "About Pero",
      run: () => openSettings("About"),
    },
    {
      id: "close-window",
      name: "Close window",
      run: () => attempt(getCurrentWindow().close()),
      available: isTauri(),
    },
    {
      id: "quit",
      name: "Quit Pero",
      run: () => attempt(quitApp()),
      available: isTauri(),
    },
  ];
  const commandById = new Map(commands.map((entry) => [entry.id, entry]));

  function trashPath(path: string, name: string) {
    return documents.trash(path, name).then((removed) => {
      if (removed) setPendingVisit({ id: documents.stateRef.current.activeId });
    });
  }

  function run(id: string) {
    if (!ready || documents.busyRef.current) return;
    // Close everything that could cover the result of the command.
    setMenu(null);
    tabSwitcherRef.current.cancel();
    if (id !== "settings" && id !== "about") setSettingsOpen(false);
    if (id !== "switcher" && id !== "palette") setPalette(null);
    if (id.startsWith("recent:"))
      void visit(id.slice("recent:".length), { newTab: true });
    else if (id === "close") attempt(getCurrentWindow().close());
    else if (id === "quit")
      attempt(isTauri() ? quitApp() : getCurrentWindow().close());
    else {
      const command = commandById.get(id as CommandId);
      if (command?.available !== false) command?.run();
    }
  }
  const runStable = useStable((id: CommandId) => run(id));

  // On some systems one key press arrives twice: here and through the menu.
  const lastRunRef = useRef({ id: "", from: "", time: 0 });
  const runFrom = (from: "keyboard" | "menu", id: string) => {
    const last = lastRunRef.current;
    const time = Date.now();
    if (last.id === id && last.from !== from && time - last.time < 150) return;
    lastRunRef.current = { id, from, time };
    run(id);
  };
  const runFromRef = useRef(runFrom);
  runFromRef.current = runFrom;

  const recentOpenTabs = useMemo(() => recentTabs(state), [state]);
  const tabSwitcher = useTabSwitcher({
    tabs: recentOpenTabs,
    hotkeys,
    onCommit: (id) => {
      documents.activate(id);
      setPendingVisit({ id });
    },
    onCancel: () =>
      setPendingVisit({ id: documents.stateRef.current.activeId }),
  });
  const tabSwitcherRef = useRef(tabSwitcher);
  tabSwitcherRef.current = tabSwitcher;
  const cancelTabSwitcher = useStable(() =>
    tabSwitcherRef.current.cancel(true),
  );
  const tabCyclingRef = useRef(preferences.tabCycling);
  tabCyclingRef.current = preferences.tabCycling;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  useEffect(() => {
    if (recordingHotkey) return;
    const press = (event: KeyboardEvent) => {
      if (tabSwitcherRef.current.onKeyDown(event)) return;
      const command =
        commandFor(event, hotkeys) ??
        (hasBareWindow() ? windowCommandFor(event) : null);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (
        (command === "next-tab" || command === "previous-tab") &&
        tabCyclingRef.current === "recent" &&
        !blockedRef.current &&
        !documents.busyRef.current
      ) {
        setMenu(null);
        setSettingsOpen(false);
        setPalette(null);
        if (
          tabSwitcherRef.current.start(
            command === "next-tab" ? 1 : -1,
            hotkeys[command],
          )
        )
          return;
      }
      // Bold and the like belong to the note, not to a search field.
      const isFormat = (FORMATS as readonly string[]).includes(command);
      const focused = document.activeElement;
      if (
        isFormat &&
        (focused instanceof HTMLInputElement || !focused?.closest(".note-pane"))
      )
        return;
      runFromRef.current("keyboard", command);
    };
    window.addEventListener("keydown", press, { capture: true });
    return () =>
      window.removeEventListener("keydown", press, { capture: true });
  }, [hotkeys, recordingHotkey, documents.busyRef]);

  useEffect(() => {
    if (!isTauri()) return;
    const stop = getCurrentWindow().listen<string>(
      "menu-action",
      ({ payload }) => runFromRef.current("menu", payload),
    );
    stop.catch((cause) =>
      setError(`Native menus could not connect: ${getErrorMessage(cause)}`),
    );
    return () => void stop.then((unlisten) => unlisten());
  }, []);

  const nothingToSave = active.path !== null && !activeIsDirty;
  const menuState = JSON.stringify({
    mode,
    ribbonOpen: preferences.ribbonOpen,
    blocked,
    disabled: commands
      .filter(
        ({ id, available }) =>
          available === false || (id === "save" && nothingToSave),
      )
      .map(({ id }) => id),
    // While a hotkey is being recorded, the menu must not react to it.
    hotkeys: recordingHotkey
      ? {}
      : Object.fromEntries(
          Object.entries(hotkeys)
            .filter(([, hotkey]) => hotkey)
            .map(([id, hotkey]) => [id, acceleratorFor(hotkey)]),
        ),
  } satisfies NativeMenuState);
  // As text, so the menu is only rebuilt when something in it changed.
  useEffect(() => {
    if (!preferencesLoaded) return;
    void syncNativeMenu(recentFiles, JSON.parse(menuState)).catch((cause) =>
      setError(`Native menus could not update: ${getErrorMessage(cause)}`),
    );
  }, [menuState, recentFiles, preferencesLoaded, focusCount]);

  // ------------------------------------------------------------------ Menus

  const menuHelpers = { byId: commandById, hotkeys, run, attempt };

  // App renders on every key; these stable callbacks let memoized children skip it.
  const onOpenFolder = useStable((path: string) => void openFolder(path));
  const onOpenFile = useStable(
    (path: string, newTab: boolean, focus: boolean = true) =>
      void visit(path, { newTab, focus }),
  );
  const onOpenSearchResult = useStable(
    (path: string, line: number, match: string, newTab: boolean) =>
      void visit(path, { line, match, newTab }),
  );
  const onRowMenu = useStable((row: TreeRow, event: MouseEvent) =>
    setMenu(
      buildRowMenu(
        row,
        vault.vault!.root,
        vault.index,
        { x: event.clientX, y: event.clientY },
        {
          onOpenNewTab: (path) => void visit(path, { newTab: true }),
          onCreateInFolder: (folder) => createNote({ folder }),
          onOpenInObsidian: showInObsidian,
          onTrash: (path, name) => void trashPath(path, name),
          attempt,
        },
      ),
    ),
  );
  const onVaultMenu = useStable((button: HTMLElement) =>
    setMenu(
      buildVaultMenu(button, menuHelpers, vaults, vaultPath, (path) => {
        void openFolder(path);
      }),
    ),
  );
  const onModeMenu = useStable((button: HTMLElement) =>
    setMenu(buildModeMenu(button, hotkeys, mode, setMode)),
  );
  const onNoteMenu = useStable((button: HTMLElement) =>
    setMenu(buildNoteMenu(button, menuHelpers, active, activeIsNote)),
  );
  const onCloseTab = useStable((id: number) => void documents.close([id]));
  const onNewTab = useStable(() => run("new-tab"));
  const onTabMenu = useStable((tab: NoteTab, event: MouseEvent) =>
    setMenu(
      buildTabMenu(
        tab,
        state.tabs,
        { x: event.clientX, y: event.clientY },
        {
          onClose: (ids) => void documents.close(ids),
          onMoveToNewWindow: (target) => void moveTabToNewWindow(target),
          onTrash: (path, name) => void trashPath(path, name),
          attempt,
        },
      ),
    ),
  );
  const onTearOutTab = useStable(
    (tab: NoteTab) => void moveTabToNewWindow(tab),
  );
  const onResizeEnd = useCallback(
    (sidebarWidth: number) => setPreference({ sidebarWidth }),
    [setPreference],
  );
  const onAddVault = useStable(() => void addVault());
  const onCloseSettings = useCallback(() => setSettingsOpen(false), []);
  const onSelectHeading = useStable(({ line }: Heading) =>
    panesRef.current.get(documents.stateRef.current.activeId)?.reveal(line),
  );
  const onExportPdf = useStable(() => run("export-pdf"));
  const onInsertPageBreak = useStable(() => run("insert-page-break"));
  const templateValueFor = (chosenPath: string, currentTab: NoteTab) => {
    const noteFolder = currentTab.path ? folderOf(currentTab.path) : null;
    if (noteFolder && isInside(noteFolder, chosenPath)) {
      return chosenPath.slice(noteFolder.length + 1).replace(/\\/g, "/");
    }
    const root = vault.vaultRef.current?.root ?? null;
    if (root && isInside(root, chosenPath)) {
      return chosenPath.slice(root.length + 1).replace(/\\/g, "/");
    }
    return chosenPath;
  };
  const onCreatePdfTemplate = useStable(
    (onSelected: (templateValue: string) => void) => {
      void (async () => {
        try {
          const current = documents.stateRef.current.tabs.find(
            (tab) => tab.id === documents.stateRef.current.activeId,
          );
          if (!current) return;
          const folder = current.path
            ? folderOf(current.path)
            : (vault.vaultRef.current?.root ?? null);
          const destination = await chooseNewPdfTemplatePath(folder);
          if (!destination) return;
          await createPdfTemplate(destination);
          onSelected(templateValueFor(destination, current));
          void vault.refresh();
          await visit(destination, { newTab: true });
        } catch (cause) {
          setError(`Could not create template: ${getErrorMessage(cause)}`);
        }
      })();
    },
  );
  const onChoosePdfTemplate = useStable(
    (onSelected: (templateValue: string) => void) => {
      void (async () => {
        try {
          const current = documents.stateRef.current.tabs.find(
            (tab) => tab.id === documents.stateRef.current.activeId,
          );
          if (!current) return;
          const folder = current.path
            ? folderOf(current.path)
            : (vault.vaultRef.current?.root ?? null);
          const chosen = await choosePdfTemplatePath(folder);
          if (!chosen) return;
          onSelected(templateValueFor(chosen, current));
        } catch (cause) {
          setError(`Could not choose template: ${getErrorMessage(cause)}`);
        }
      })();
    },
  );
  const onEditPdfTemplate = useStable((templateValue: string) => {
    const current = documents.stateRef.current.tabs.find(
      (tab) => tab.id === documents.stateRef.current.activeId,
    );
    if (!current) return;
    const resolved =
      createContext(current).resolveImagePath?.(templateValue) ?? templateValue;
    void visit(resolved, { newTab: true });
  });

  // --------------------------------------------------------------- Contents

  const paletteItems = useMemo<PaletteItem[]>(() => {
    if (palette !== "notes") return [];
    const seen = new Set<string>();
    const items: PaletteItem[] = [];
    const add = (path: string, detail: string) => {
      if (seen.has(path)) return;
      seen.add(path);
      const label = withoutExtension(baseName(path)).normalize("NFC");
      items.push({ id: path, label, detail });
    };
    // Recent notes come first, like in Obsidian.
    for (const { path } of recentFiles) {
      const relative = relativeTo(vault.vault, path);
      add(path, relative === null ? shortFolder(path) : folderOf(relative));
    }
    for (const file of vault.vault?.files ?? [])
      if (file.kind !== "image") add(file.path, folderOf(file.relative));
    return items;
  }, [palette, recentFiles, vault.vault]);

  const relativePath = relativeTo(vault.vault, active.path);
  const breadcrumb = active.path
    ? relativePath === null
      ? shortFolder(active.path)
      : folderOf(relativePath).split("/").filter(Boolean).join(" / ")
    : "";
  const covered =
    documents.question || documents.trashQuestion || documents.trashing
      ? true
      : undefined;
  const tauri = isTauri();

  return (
    <main
      className={`app-shell${tauri && isMac ? " has-traffic-lights" : ""}${hasBareWindow() ? " has-window-buttons" : ""}`}
      aria-busy={documents.busy}
      style={
        {
          "--writing-font-size": `${preferences.fontSize}px`,
          "--writing-width": `${preferences.writingWidth}px`,
          "--sidebar-width": `${dragWidth ?? preferences.sidebarWidth}px`,
        } as CSSProperties
      }
    >
      <AppSidebar
        ribbonOpen={preferences.ribbonOpen}
        sidebarOpen={preferences.sidebarOpen}
        sidebarWidth={preferences.sidebarWidth}
        sidebarView={sidebarView}
        vault={vault.vault}
        vaultLoading={vault.loading}
        vaults={vaults}
        recentFiles={recentFiles}
        activePath={active.path}
        searchQuery={searchQuery}
        searchFocus={searchFocus}
        hotkeys={hotkeys}
        covered={covered}
        onRun={runStable}
        onSidebarView={setSidebarView}
        onSearchQuery={setSearchQuery}
        onOpenFolder={onOpenFolder}
        onOpenFile={onOpenFile}
        onOpenSearchResult={onOpenSearchResult}
        onRowMenu={onRowMenu}
        onVaultMenu={onVaultMenu}
        onDragWidth={setDragWidth}
        onResizeEnd={onResizeEnd}
      />

      <div
        className={`center${!preferences.sidebarOpen && preferences.ribbonOpen ? " has-inline-ribbon" : ""}`}
      >
        <header className="tab-bar" data-tauri-drag-region inert={covered}>
          {!preferences.sidebarOpen && (
            <button
              className="icon-button"
              aria-label="Show sidebar"
              title={["Show sidebar", hotkeyLabel(hotkeys, "toggle-sidebar")]
                .filter(Boolean)
                .join("  ")}
              onClick={() => run("toggle-sidebar")}
            >
              <Icon name="panel-left" />
            </button>
          )}
          <TabBar
            tabs={state.tabs}
            activeId={state.activeId}
            onActivate={documents.activate}
            onClose={onCloseTab}
            onNew={onNewTab}
            onTabMenu={onTabMenu}
            onTearOut={tauri ? onTearOutTab : undefined}
          />
          <span className="spacer" data-tauri-drag-region />
          <button
            className="icon-button"
            aria-label={
              preferences.outlineOpen ? "Hide outline" : "Show outline"
            }
            title={[
              preferences.outlineOpen ? "Hide outline" : "Show outline",
              hotkeyLabel(hotkeys, "toggle-outline"),
            ]
              .filter(Boolean)
              .join("  ")}
            onClick={() => run("toggle-outline")}
          >
            <Icon name="panel-right" />
          </button>
        </header>

        <div className="center-body">
          {!preferences.sidebarOpen && preferences.ribbonOpen && (
            <Ribbon hotkeys={hotkeys} covered={covered} onRun={runStable} />
          )}
          <div className="center-main">
            <AppBanners
              ready={ready}
              busy={documents.busy}
              covered={covered}
              offered={recovery.offered}
              diskChanged={Boolean(active.diskRevision)}
              keptOver={Boolean(active.keptOver)}
              error={error}
              onRestoreDrafts={() => {
                documents.restoreDrafts(recovery.offered);
                recovery.acceptOffered();
                if (mode === "preview") setMode("live");
              }}
              onDiscardDrafts={() => void recovery.discardOffered()}
              onReload={() => void documents.reload(active.id)}
              onKeepMine={() => documents.keepMine(active.id)}
              onSaveAs={() => run("save-as")}
              onDismissError={() => setError(null)}
            />

            <ViewHeader
              name={active.name}
              path={active.path}
              breadcrumb={breadcrumb}
              isNote={activeIsNote}
              mode={mode}
              canBack={active.back.length > 0}
              canForward={active.forward.length > 0}
              hotkeys={hotkeys}
              covered={covered}
              onRun={runStable}
              onShowModeMenu={onModeMenu}
              onShowNoteMenu={onNoteMenu}
            />

            <div
              className="workspace"
              inert={covered || !ready ? true : undefined}
            >
              {state.tabs.map((tab) => (
                <NotePane
                  key={tab.id}
                  ref={paneRefFor(tab.id)}
                  tab={tab}
                  active={tab.id === state.activeId}
                  mode={preferences.viewMode}
                  isDark={isDark}
                  fontSize={preferences.fontSize}
                  writingWidth={preferences.writingWidth}
                  pdfStyle={preferences.pdfStyle}
                  pdfPaper={preferences.pdfPaper}
                  createContext={createContext}
                  onChange={documents.edit}
                  onRename={documents.rename}
                  onExportPdf={onExportPdf}
                  onInsertPageBreak={onInsertPageBreak}
                  onCreatePdfTemplate={onCreatePdfTemplate}
                  onChoosePdfTemplate={onChoosePdfTemplate}
                  onEditPdfTemplate={onEditPdfTemplate}
                />
              ))}
              {isPristine(active) && mode !== "preview" && mode !== "pdf" && (
                <div className="start-hints">
                  {(["switcher", "open", "open-folder"] as const).map((id) => (
                    <button key={id} onClick={() => run(id)}>
                      {
                        {
                          switcher: "Go to note",
                          open: "Open file",
                          "open-folder": "Open folder",
                        }[id]
                      }
                      <kbd>{hotkeyLabel(hotkeys, id)}</kbd>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <StatusBar
              content={active.content}
              isNote={activeIsNote}
              hasPath={active.path !== null}
              isDirty={activeIsDirty}
              saveState={documents.saveState}
            />
          </div>
        </div>
      </div>

      {preferences.outlineOpen && (
        <OutlinePane
          content={active.content}
          isNote={activeIsNote}
          covered={covered}
          onSelect={onSelectHeading}
        />
      )}

      {hasBareWindow() && <WindowButtons onError={setError} />}

      {palette && (
        <Palette
          key={palette}
          label={palette === "notes" ? "Quick switcher" : "Command palette"}
          placeholder={
            palette === "notes" ? "Find or create a note…" : "Select a command…"
          }
          items={
            palette === "notes"
              ? paletteItems
              : commands
                  .filter(
                    ({ id, available }) =>
                      id !== "palette" && available !== false,
                  )
                  .map(({ id, name }) => ({
                    id,
                    label: name,
                    shortcut: hotkeyLabel(hotkeys, id),
                  }))
          }
          canCreate={palette === "notes"}
          onChoose={(item, newTab) => {
            setPalette(null);
            if (palette === "notes") void visit(item.id, { newTab });
            else run(item.id);
          }}
          onCreate={(name) => {
            setPalette(null);
            createNote({ name: fileNameFor(name) });
          }}
          onClose={() => {
            setPalette(null);
            panesRef.current.get(active.id)?.focus();
          }}
        />
      )}
      {tabSwitcher.session && (
        <TabSwitcher
          items={tabSwitcher.session.items}
          selected={tabSwitcher.session.selected}
          activeId={state.activeId}
          modifier={tabSwitcher.session.modifier}
          detailFor={(tab) => {
            if (!tab.path) return "";
            const rel = relativeTo(vault.vault, tab.path);
            return rel === null ? shortFolder(tab.path) : folderOf(rel);
          }}
          onSelect={tabSwitcher.select}
          onChoose={tabSwitcher.choose}
          onCancel={cancelTabSwitcher}
        />
      )}
      {menu && <Menu menu={menu} onClose={() => setMenu(null)} />}
      <SettingsDialog
        open={settingsOpen}
        initialSection={settingsSection}
        settings={preferences}
        hasGlass={glassAtStart() !== null}
        commands={
          settingsOpen
            ? commands.filter(
                ({ id }) => id !== "close-window" && id !== "quit",
              )
            : EMPTY_COMMANDS
        }
        foundVaults={foundVaults}
        onChange={setPreference}
        onAddVault={onAddVault}
        onRecording={setRecordingHotkey}
        onClose={onCloseSettings}
      />
      {documents.question && (
        <UnsavedDialog
          question={documents.question}
          onAnswer={documents.answer}
        />
      )}
      {documents.trashQuestion && (
        <TrashDialog
          question={documents.trashQuestion}
          onAnswer={documents.answerTrash}
        />
      )}
    </main>
  );
}

export default App;
