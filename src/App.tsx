import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FileExplorer } from "./components/FileExplorer";
import { Icon } from "./components/Icon";
import {
  Menu,
  menuBelow,
  type MenuItem,
  type OpenMenu,
} from "./components/Menu";
import { NotePane, type NotePaneHandle } from "./components/NotePane";
import { Outline } from "./components/Outline";
import { Palette, type PaletteItem } from "./components/Palette";
import { SearchPane } from "./components/SearchPane";
import {
  SettingsDialog,
  type SettingsSection,
} from "./components/SettingsDialog";
import { StartPane } from "./components/StartPane";
import { TabBar } from "./components/TabBar";
import { UnsavedDialog } from "./components/UnsavedDialog";
import { WindowBar, type TopMenu } from "./components/WindowBar";
import { WindowButtons } from "./components/WindowButtons";
import { useDebouncedValue } from "./hooks/useDebouncedValue";
import { useDocuments } from "./hooks/useDocuments";
import { useDraftWriting, useRecovery } from "./hooks/useRecovery";
import { useVault } from "./hooks/useVault";
import { getErrorMessage } from "./lib/errors";
import { withoutFrontmatter } from "./lib/frontmatter";
import type { IconName } from "./lib/icons";
import { cachedImage, loadImage } from "./lib/images";
import { openMarkdownLink } from "./lib/links";
import type { LinkSuggestion, NoteContext } from "./lib/noteContext";
import { findSection, readOutline } from "./lib/outline";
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
  findVaultRoot,
  glassAtStart,
  hasBareWindow,
  hasWindowBar,
  isSecondaryWindow,
  isTauri,
  listObsidianVaults,
  loadPreferences,
  openInObsidian,
  openNewWindow,
  persistPreferences,
  quitApp,
  revealInFinder,
  setGlass,
  setNativeTheme,
  syncNativeMenu,
  takeOpenedPaths,
  takeWindowHandoff,
  type NativeMenuState,
} from "./lib/platform";
import {
  addRecentFile,
  DEFAULT_PREFERENCES,
  normalizePreferences,
  removeRecentFile,
} from "./lib/preferences";
import {
  acceleratorFor,
  commandFor,
  describeHotkey,
  FORMATS,
  hotkeysWith,
  isMac,
  windowCommandFor,
  type CommandId,
  type FormatId,
} from "./lib/shortcuts";
import {
  isDirty,
  isNote,
  isPristine,
  toTransferredTab,
  type NoteTab,
} from "./lib/tabs";
import { linkTextFor, resolveFile, splitLink, type TreeRow } from "./lib/vault";
import type { KnownVault, Preferences, Vault, ViewMode } from "./types";
import "./styles/theme.css";
import "./styles/layout.css";
import "./styles/controls.css";
import "./styles/note.css";

const VIEW_MODES: [ViewMode, IconName, string][] = [
  ["source", "code-xml", "Source"],
  ["live", "pen-line", "Live"],
  ["split", "columns-2", "Split"],
  ["preview", "book-open", "Preview"],
];

const FORMAT_NAMES: Record<FormatId, string> = {
  bold: "Bold",
  italic: "Italic",
  link: "Insert link",
  "toggle-task": "Toggle checkbox",
  "insert-table": "Insert table",
};

/** Something to do once the tab `id` is on the screen. */
interface PendingVisit {
  id: number;
  title?: boolean;
  format?: FormatId;
  find?: "find" | "replace";
  line?: number;
  match?: string;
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

/** The vaults Obsidian knows, and those the user added in the settings. */
function withAddedVaults(found: KnownVault[], added: string[]): KnownVault[] {
  const missing = added.filter(
    (path) => !found.some((vault) => vault.path === path),
  );
  return [...found, ...missing.map((path) => ({ path, name: baseName(path) }))];
}

function App() {
  const [preferences, setPreferences] = useState(DEFAULT_PREFERENCES);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [systemIsDark, setSystemIsDark] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("Appearance");
  const [palette, setPalette] = useState<"notes" | "commands" | null>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [sidebarView, setSidebarView] = useState<"files" | "search">("files");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocus, setSearchFocus] = useState(0);
  const [foundVaults, setFoundVaults] = useState<KnownVault[]>([]);
  // Set while the settings wait for a new hotkey. All others then rest.
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [pendingVisit, setPendingVisit] = useState<PendingVisit | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [focusCount, setFocusCount] = useState(0);
  const panesRef = useRef(new Map<number, NotePaneHandle>());
  const folderClosedRef = useRef(false);
  const skipPersistRef = useRef(false);

  const { recentFiles, theme, transparency } = preferences;
  const hotkeys = useMemo(
    () => hotkeysWith(preferences.hotkeys),
    [preferences.hotkeys],
  );
  const hotkeyLabel = (id: CommandId) => {
    const hotkey = hotkeys[id];
    return hotkey ? describeHotkey(hotkey) : undefined;
  };
  const vaults = useMemo(
    () => withAddedVaults(foundVaults, preferences.addedVaults),
    [foundVaults, preferences.addedVaults],
  );
  const isDark = theme === "dark" || (theme === "system" && systemIsDark);
  const setPreference = useCallback((change: Partial<Preferences>) => {
    skipPersistRef.current = false;
    setPreferences((current) => ({ ...current, ...change }));
  }, []);
  const setMode = useCallback(
    (viewMode: ViewMode) => setPreference({ viewMode }),
    [setPreference],
  );

  const recovery = useRecovery(setError);
  // Until a recovered draft is restored or discarded, nothing else happens.
  const ready = preferencesLoaded && recovery.ready;
  const vault = useVault(setError);
  const documents = useDocuments({
    ready,
    autoSave: preferences.autoSave,
    defaultFolder: vault.vault?.root ?? null,
    onError: setError,
    onFileUsed: (file) =>
      setPreferences((current) => ({
        ...current,
        recentFiles: addRecentFile(current.recentFiles, file),
      })),
    onFileMissing: (path) =>
      setPreferences((current) => ({
        ...current,
        recentFiles: removeRecentFile(current.recentFiles, path),
      })),
    onFileCreated: () => void vault.refresh(),
    onTextReplaced: (id, text) => panesRef.current.get(id)?.setText(text),
  });
  const { active, state } = documents;
  const activeIsNote = isNote(active);
  // Text and code files have no modes. They look like Source.
  const mode = activeIsNote ? preferences.viewMode : "source";
  const drafts = useDraftWriting(recovery, state.tabs, setError);
  const blocked = !ready || documents.busy;

  // --------------------------------------------------- Starting and closing

  useEffect(() => {
    let current = true;
    void loadPreferences()
      .then((loaded) => {
        if (current) setPreferences(loaded);
      })
      .catch((cause) => {
        if (current)
          setError(
            `Preferences could not be loaded: ${getErrorMessage(cause)}`,
          );
      })
      .finally(() => {
        if (current) setPreferencesLoaded(true);
      });
    return () => {
      current = false;
    };
  }, []);

  // Look again when the settings open, in case a vault was added in Obsidian.
  useEffect(() => {
    void listObsidianVaults()
      .then(setFoundVaults)
      .catch(() => undefined);
  }, [settingsOpen]);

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
    if (!isTauri()) return;
    const stopPrefs = listen<Preferences>(
      "preferences-changed",
      ({ payload }) => {
        const next = normalizePreferences(payload);
        skipPersistRef.current = true;
        setPreferences((current) => ({
          ...current,
          theme: next.theme,
          transparency: next.transparency,
          fontSize: next.fontSize,
          writingWidth: next.writingWidth,
          autoSave: next.autoSave,
          openInNewTab: next.openInNewTab,
          ribbonOpen: next.ribbonOpen,
          hotkeys: next.hotkeys,
          addedVaults: next.addedVaults,
          recentFiles: next.recentFiles,
        }));
      },
    );
    const stopFocus = listen("window-focused", () =>
      setFocusCount((count) => count + 1),
    );
    return () => {
      void stopPrefs.then((unlisten) => unlisten());
      void stopFocus.then((unlisten) => unlisten());
    };
  }, []);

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
    if (!sessionReady || vault.loading) return;
    if (skipPersistRef.current) {
      skipPersistRef.current = false;
      return;
    }
    void persistPreferences({
      ...preferences,
      vaultPath,
      openFiles: JSON.parse(openFiles),
      activeFile: active.path,
    }).catch((cause) =>
      setError(`Preferences could not be saved: ${getErrorMessage(cause)}`),
    );
  }, [
    preferences,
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

  // ------------------------------------------------------------- Appearance

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemIsDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
  }, [isDark]);

  useEffect(() => {
    if (preferencesLoaded) void setNativeTheme(theme).catch(() => undefined);
  }, [theme, preferencesLoaded]);

  useEffect(() => {
    if (preferencesLoaded) void setGlass(transparency).catch(() => undefined);
  }, [transparency, preferencesLoaded]);

  const activeIsDirty = isDirty(active);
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
      const imagePath = (source: string) =>
        (belongsTo(vault.vault, tab)
          ? resolveFile(vault.index, source, relative)?.path
          : null) ?? (tab.path ? joinPath(folderOf(tab.path), source) : null);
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
      };
    },
    [vault.vault, vault.index, suggestions],
  );

  // --------------------------------------------------------------- Commands

  const attempt = (action: Promise<void>) =>
    void action.catch((cause) => setError(getErrorMessage(cause)));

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

  const commands: {
    id: CommandId;
    name: string;
    run: () => void;
    available?: boolean;
  }[] = [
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
      id: "close-tab",
      name: "Close current tab",
      run: () => void documents.close([active.id]),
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
      id: "reveal",
      name: isMac ? "Reveal in Finder" : "Show in file manager",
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
  ];

  function openSettings(section: SettingsSection = "Appearance") {
    setSettingsSection(section);
    setSettingsOpen(true);
  }

  function find(replace: boolean) {
    if (mode === "preview") setMode("live");
    setPendingVisit({ id: active.id, find: replace ? "replace" : "find" });
  }

  function run(id: string) {
    if (!ready || documents.busyRef.current) return;
    // Close everything that could cover the result of the command.
    setMenu(null);
    if (id !== "settings") setSettingsOpen(false);
    if (id !== "switcher" && id !== "palette") setPalette(null);
    if (id.startsWith("recent:"))
      void visit(id.slice("recent:".length), { newTab: true });
    else if (id === "close") attempt(getCurrentWindow().close());
    else if (id === "quit")
      attempt(isTauri() ? quitApp() : getCurrentWindow().close());
    else {
      const command = commands.find((entry) => entry.id === id);
      if (command?.available !== false) command?.run();
    }
  }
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

  useEffect(() => {
    if (recordingHotkey) return;
    const press = (event: KeyboardEvent) => {
      const command =
        commandFor(event, hotkeys) ??
        (hasBareWindow() || hasWindowBar() ? windowCommandFor(event) : null);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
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
  }, [hotkeys, recordingHotkey]);

  useEffect(() => {
    if (!isTauri()) return;
    const stop = listen<string>("menu-action", ({ payload }) =>
      runFromRef.current("menu", payload),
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

  const menuEntry = (id: CommandId, icon?: IconName) => {
    const command = commands.find((entry) => entry.id === id)!;
    return {
      label: command.name,
      icon,
      shortcut: hotkeyLabel(id),
      disabled: command.available === false,
      onSelect: () => run(id),
    };
  };

  function runEdit(
    action: "undo" | "redo" | "cut" | "copy" | "paste" | "select-all",
  ) {
    const focused = document.activeElement;
    const isField =
      focused instanceof HTMLInputElement ||
      focused instanceof HTMLTextAreaElement;
    if (action === "cut" || action === "copy") {
      if (!isField) panesRef.current.get(active.id)?.focus();
      document.execCommand(action);
      return;
    }
    if (action === "paste") {
      void navigator.clipboard
        .readText()
        .then((text) => {
          if (isField) {
            const start = focused.selectionStart ?? focused.value.length;
            const end = focused.selectionEnd ?? focused.value.length;
            focused.setRangeText(text, start, end, "end");
            focused.dispatchEvent(new Event("input", { bubbles: true }));
          } else {
            panesRef.current.get(active.id)?.paste(text);
          }
        })
        .catch(() => {
          if (!isField) panesRef.current.get(active.id)?.focus();
          document.execCommand("paste");
        });
      return;
    }
    if (isField) {
      if (action === "select-all") focused.select();
      else document.execCommand(action);
    } else {
      panesRef.current.get(active.id)?.edit(action);
    }
  }

  const barEntry = (
    id: CommandId,
    label: string,
    extra?: Partial<MenuItem>,
  ): MenuItem => {
    const command = commands.find((entry) => entry.id === id)!;
    return {
      label,
      shortcut: hotkeyLabel(id),
      disabled:
        blocked ||
        command.available === false ||
        (id === "save" && nothingToSave),
      onSelect: () => run(id),
      ...extra,
    };
  };

  const recentItems: (MenuItem | "separator")[] = [
    ...(recentFiles.length === 0
      ? [{ label: "No recent notes", disabled: true }]
      : recentFiles.map((file) => {
          const duplicate =
            recentFiles.filter((other) => other.name === file.name).length > 1;
          return {
            label: duplicate
              ? `${file.name} — ${folderOf(file.path)}`
              : file.name,
            disabled: blocked,
            onSelect: () => void visit(file.path, { newTab: true }),
          };
        })),
    "separator",
    {
      label: "Clear Recent Notes",
      disabled: blocked || recentFiles.length === 0,
      onSelect: () => run("clear-recent"),
    },
  ];

  const windowMenus: TopMenu[] = hasWindowBar()
    ? [
        {
          id: "file",
          label: "File",
          items: [
            barEntry("new", "New Note"),
            barEntry("new-tab", "New Tab"),
            barEntry("new-window", "New Window"),
            barEntry("switcher", "Quick Switcher…"),
            barEntry("open", "Open File…"),
            barEntry("open-folder", "Open Folder…"),
            { label: "Open Recent", items: recentItems },
            "separator",
            barEntry("name-note", "Name Note"),
            barEntry("save", "Save"),
            barEntry("save-as", "Save As…"),
            "separator",
            barEntry("open-in-obsidian", "Open in Obsidian"),
            "separator",
            barEntry("close-tab", "Close Tab"),
            {
              label: "Close Window",
              shortcut: "Ctrl+Shift+W",
              disabled: blocked,
              onSelect: () => run("close"),
            },
          ],
        },
        {
          id: "edit",
          label: "Edit",
          items: [
            {
              label: "Undo",
              shortcut: "Ctrl+Z",
              onSelect: () => runEdit("undo"),
            },
            {
              label: "Redo",
              shortcut: "Ctrl+Y",
              onSelect: () => runEdit("redo"),
            },
            "separator",
            {
              label: "Cut",
              shortcut: "Ctrl+X",
              onSelect: () => runEdit("cut"),
            },
            {
              label: "Copy",
              shortcut: "Ctrl+C",
              onSelect: () => runEdit("copy"),
            },
            {
              label: "Paste",
              shortcut: "Ctrl+V",
              onSelect: () => runEdit("paste"),
            },
            {
              label: "Select All",
              shortcut: "Ctrl+A",
              onSelect: () => runEdit("select-all"),
            },
            "separator",
            barEntry("find", "Find…"),
            barEntry("replace", "Find and Replace…"),
            barEntry("search", "Search in Folder…"),
          ],
        },
        {
          id: "format",
          label: "Format",
          items: [
            barEntry("bold", "Bold"),
            barEntry("italic", "Italic"),
            barEntry("link", "Link"),
            barEntry("toggle-task", "Checkbox"),
            "separator",
            barEntry("insert-table", "Insert Table"),
          ],
        },
        {
          id: "view",
          label: "View",
          items: [
            barEntry("palette", "Command Palette…"),
            "separator",
            barEntry("mode:source", "Source", { checked: mode === "source" }),
            barEntry("mode:live", "Live", { checked: mode === "live" }),
            barEntry("mode:split", "Split", { checked: mode === "split" }),
            barEntry("mode:preview", "Preview", {
              checked: mode === "preview",
            }),
            barEntry("toggle-reading", "Toggle Reading View"),
            "separator",
            barEntry("toggle-sidebar", "Toggle Sidebar"),
            barEntry("toggle-outline", "Toggle Outline"),
            barEntry("toggle-ribbon", "Show Ribbon", {
              checked: preferences.ribbonOpen,
            }),
            "separator",
            barEntry("back", "Back"),
            barEntry("forward", "Forward"),
            "separator",
            barEntry("settings", "Settings…"),
          ],
        },
        {
          id: "window",
          label: "Window",
          items: [
            {
              label: "Minimize",
              onSelect: () => attempt(getCurrentWindow().minimize()),
            },
            {
              label: "Maximize",
              onSelect: () => attempt(getCurrentWindow().toggleMaximize()),
            },
          ],
        },
        {
          id: "help",
          label: "Help",
          items: [
            {
              label: "About Pero",
              onSelect: () => openSettings("About"),
            },
            {
              label: "Quit Pero",
              shortcut: "Ctrl+Q",
              disabled: blocked,
              onSelect: () => run("quit"),
            },
          ],
        },
      ]
    : [];

  function showNoteMenu(button: HTMLElement) {
    setMenu(
      menuBelow(button, {
        label: "Note actions",
        align: "right",
        items: [
          menuEntry("save"),
          menuEntry("save-as"),
          ...(active.path === null ? [menuEntry("name-note", "pencil")] : []),
          "separator",
          ...(activeIsNote ? [menuEntry("insert-table", "table")] : []),
          menuEntry("find", "search"),
          menuEntry("replace"),
          "separator",
          ...(activeIsNote
            ? [menuEntry("open-in-obsidian", "external-link")]
            : []),
          menuEntry("reveal", "folder-open"),
          // Without a menu bar, the mouse needs another way to everything else.
          ...(hasBareWindow()
            ? [
                "separator" as const,
                menuEntry("open", "file-input"),
                menuEntry("new-window", "external-link"),
                menuEntry("palette", "terminal"),
              ]
            : []),
        ],
      }),
    );
  }

  function showModeMenu(button: HTMLElement) {
    setMenu(
      menuBelow(button, {
        label: "View mode",
        align: "right",
        items: VIEW_MODES.map(([value, icon, label]) => ({
          label,
          icon,
          checked: mode === value,
          shortcut: hotkeyLabel(`mode:${value}`),
          onSelect: () => setMode(value),
        })),
      }),
    );
  }

  function showVaultMenu(button: HTMLElement) {
    setMenu(
      menuBelow(button, {
        label: "Folders",
        items: [
          ...vaults.map((entry) => ({
            label: entry.name,
            icon: "vault" as const,
            checked: entry.path === vaultPath,
            onSelect: () => void openFolder(entry.path),
          })),
          ...(vaults.length > 0 ? ["separator" as const] : []),
          menuEntry("open-folder", "folder-open"),
          menuEntry("close-folder", "x"),
        ],
      }),
    );
  }

  function showTabMenu(tab: NoteTab, event: MouseEvent) {
    const others = state.tabs.filter((other) => other.id !== tab.id);
    setMenu({
      label: `Tab ${withoutExtension(tab.name)}`,
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: "Close", onSelect: () => void documents.close([tab.id]) },
        {
          label: "Close others",
          disabled: others.length === 0,
          onSelect: () => void documents.close(others.map(({ id }) => id)),
        },
        ...(isTauri()
          ? [
              {
                label: "Move to new window",
                icon: "external-link" as const,
                disabled: others.length === 0,
                onSelect: () => void moveTabToNewWindow(tab),
              },
            ]
          : []),
        "separator",
        {
          label: isMac ? "Reveal in Finder" : "Show in file manager",
          icon: "folder-open",
          disabled: tab.path === null,
          onSelect: () => attempt(revealInFinder(tab.path!)),
        },
      ],
    });
  }

  function showRowMenu(row: TreeRow, event: MouseEvent) {
    const root = vault.vault!.root;
    const path = row.note?.path ?? joinPath(root, row.key);
    setMenu({
      label: row.name,
      x: event.clientX,
      y: event.clientY,
      items: [
        ...(row.note
          ? [
              {
                label: "Open in new tab",
                icon: "plus" as const,
                onSelect: () => void visit(path, { newTab: true }),
              },
              ...(isTauri()
                ? [
                    {
                      label: "Open in new window",
                      icon: "external-link" as const,
                      onSelect: () =>
                        attempt(
                          openNewWindow({
                            path,
                            vaultPath: vault.vaultRef.current?.root ?? null,
                          }),
                        ),
                    },
                  ]
                : []),
            ]
          : [
              {
                label: "New note here",
                icon: "square-pen" as const,
                onSelect: () => createNote({ folder: path }),
              },
            ]),
        ...(row.note?.kind === "note"
          ? [
              {
                label: "Copy link",
                icon: "file-text" as const,
                onSelect: () =>
                  attempt(
                    navigator.clipboard.writeText(
                      `[[${linkTextFor(vault.index, row.note!)}]]`,
                    ),
                  ),
              },
              {
                label: "Open in Obsidian",
                icon: "external-link" as const,
                onSelect: () => attempt(showInObsidian(path)),
              },
            ]
          : []),
        {
          label: isMac ? "Reveal in Finder" : "Show in file manager",
          icon: "folder-open" as const,
          onSelect: () => attempt(revealInFinder(path)),
        },
      ],
    });
  }

  // Remembered as a preference only at the end, not for every pixel. The mouse
  // can stop between two pixels, but Rust only accepts whole numbers.
  function resizeSidebar(event: ReactPointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget;
    const start = event.clientX - preferences.sidebarWidth;
    handle.setPointerCapture(event.pointerId);
    const width = (move: PointerEvent) =>
      Math.round(Math.min(480, Math.max(200, move.clientX - start)));
    handle.onpointermove = (move) => setDragWidth(width(move));
    handle.onpointerup = (end) => {
      setPreference({ sidebarWidth: width(end) });
      setDragWidth(null);
      handle.onpointermove = handle.onpointerup = null;
    };
  }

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

  const settledContent = useDebouncedValue(active.content, 140);
  // Notes are measured in words, everything else in lines.
  const length = useMemo(() => {
    const count = activeIsNote
      ? (withoutFrontmatter(settledContent).match(/\S+/gu)?.length ?? 0)
      : settledContent.split(/\r\n|\n|\r/).length;
    const unit = activeIsNote ? "word" : "line";
    return `${count.toLocaleString()} ${unit}${count === 1 ? "" : "s"}`;
  }, [settledContent, activeIsNote]);
  const headings = useMemo(
    () =>
      preferences.outlineOpen && activeIsNote
        ? readOutline(settledContent)
        : [],
    [preferences.outlineOpen, settledContent, activeIsNote],
  );

  const relativePath = relativeTo(vault.vault, active.path);
  const breadcrumb = active.path
    ? relativePath === null
      ? shortFolder(active.path)
      : folderOf(relativePath).split("/").filter(Boolean).join(" / ")
    : "";
  const [, modeIcon, modeName] = VIEW_MODES.find(([value]) => value === mode)!;
  const statusText =
    documents.saveState === "saving"
      ? "Saving…"
      : activeIsDirty
        ? "Edited"
        : documents.saveState === "saved"
          ? "Saved"
          : active.path
            ? "Up to date"
            : "Not saved yet";

  const iconButton = (id: CommandId, icon: IconName, label: string) => (
    <button
      className="icon-button"
      aria-label={label}
      title={[label, hotkeyLabel(id)].filter(Boolean).join("  ")}
      disabled={commands.find((entry) => entry.id === id)?.available === false}
      onClick={() => run(id)}
    >
      <Icon name={icon} />
    </button>
  );
  const sidebarToggle = iconButton(
    "toggle-sidebar",
    "panel-left",
    preferences.sidebarOpen ? "Hide sidebar" : "Show sidebar",
  );
  const covered = documents.question ? true : undefined;

  const shell = (
    <main
      className={`app-shell${isTauri() && isMac ? " has-traffic-lights" : ""}${hasBareWindow() ? " has-window-buttons" : ""}`}
      aria-busy={documents.busy}
      style={
        {
          "--writing-font-size": `${preferences.fontSize}px`,
          "--writing-width": `${preferences.writingWidth}px`,
          "--sidebar-width": `${dragWidth ?? preferences.sidebarWidth}px`,
        } as CSSProperties
      }
    >
      {preferences.ribbonOpen && (
        <nav className="ribbon" aria-label="Quick actions" inert={covered}>
          <div className="ribbon-top" data-tauri-drag-region />
          {iconButton("switcher", "file-input", "Quick switcher")}
          {iconButton("new", "square-pen", "New note")}
          {iconButton("open-folder", "folder-open", "Open folder")}
          {iconButton("palette", "terminal", "Command palette")}
        </nav>
      )}

      {preferences.sidebarOpen && (
        <aside className="sidebar" aria-label="Sidebar" inert={covered}>
          <header className="sidebar-header" data-tauri-drag-region>
            {sidebarToggle}
            {vault.vault && (
              <>
                <button
                  className="icon-button"
                  aria-label="Files"
                  title="Files"
                  aria-pressed={sidebarView === "files"}
                  onClick={() => setSidebarView("files")}
                >
                  <Icon name="folder" />
                </button>
                <button
                  className="icon-button"
                  aria-label="Search"
                  title={["Search", hotkeyLabel("search")]
                    .filter(Boolean)
                    .join("  ")}
                  aria-pressed={sidebarView === "search"}
                  onClick={() => run("search")}
                >
                  <Icon name="search" />
                </button>
              </>
            )}
          </header>
          {!vault.vault ? (
            <StartPane
              vaults={vaults}
              recentFiles={recentFiles}
              loading={vault.loading}
              onChooseFolder={() => run("open-folder")}
              onOpenVault={(path) => void openFolder(path)}
              onOpenFile={(path, newTab) => void visit(path, { newTab })}
            />
          ) : sidebarView === "search" ? (
            <SearchPane
              vault={vault.vault}
              query={searchQuery}
              onQueryChange={setSearchQuery}
              focusRequest={searchFocus}
              onOpen={(path, line, match, newTab) =>
                void visit(path, { line, match, newTab })
              }
            />
          ) : (
            <FileExplorer
              key={vault.vault.root}
              vault={vault.vault}
              activePath={active.path}
              // The focus stays in the list, to look through several notes.
              onOpen={(path, newTab) =>
                void visit(path, { newTab, focus: false })
              }
              onNewNote={() => run("new")}
              onRefresh={() => run("refresh-folder")}
              onRowMenu={showRowMenu}
            />
          )}
          <footer className="sidebar-footer">
            {vault.vault && (
              <button
                className="vault-switcher"
                aria-haspopup="menu"
                title={vault.vault.root}
                onClick={(event) => showVaultMenu(event.currentTarget)}
              >
                <Icon name="chevrons-up-down" size={14} />
                <span>{vault.vault.name}</span>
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
      )}

      <div className="center">
        <header className="tab-bar" data-tauri-drag-region inert={covered}>
          {!preferences.sidebarOpen && sidebarToggle}
          <TabBar
            tabs={state.tabs}
            activeId={state.activeId}
            onActivate={documents.activate}
            onClose={(id) => void documents.close([id])}
            onNew={() => run("new-tab")}
            onTabMenu={showTabMenu}
            onTearOut={
              isTauri() ? (tab) => void moveTabToNewWindow(tab) : undefined
            }
          />
          <span className="spacer" data-tauri-drag-region />
          {iconButton(
            "toggle-outline",
            "panel-right",
            preferences.outlineOpen ? "Hide outline" : "Show outline",
          )}
        </header>

        {recovery.offered.length > 0 && (
          <div
            className="banner"
            role="region"
            aria-label="Recover unsaved note"
          >
            <span>
              Recover unsaved changes to{" "}
              <strong>
                {recovery.offered.map((draft) => draft.name).join(", ")}
              </strong>
              ?
            </span>
            <button
              className="button primary"
              onClick={() => {
                documents.restoreDrafts(recovery.offered);
                recovery.acceptOffered();
                if (mode === "preview") setMode("live");
              }}
            >
              Restore draft
            </button>
            <button
              className="button"
              onClick={() => void recovery.discardOffered()}
            >
              Discard draft
            </button>
          </div>
        )}
        {ready && active.diskRevision && (
          <div
            className="banner"
            role="region"
            aria-label="File changed on disk"
            inert={covered}
          >
            <span>
              This file changed or became unavailable on disk. Your text is
              safe.
            </span>
            <button
              className="button"
              disabled={documents.busy}
              onClick={() => void documents.reload(active.id)}
            >
              Reload from disk
            </button>
            <button
              className="button primary"
              disabled={documents.busy}
              onClick={() => documents.keepMine(active.id)}
            >
              Keep my changes
            </button>
          </div>
        )}
        {active.keptOver && (
          <div className="banner" role="status" inert={covered}>
            <span>
              Your changes are kept. Save to a different file to preserve both
              versions.
            </span>
            <button
              className="button primary"
              disabled={documents.busy}
              onClick={() => run("save-as")}
            >
              Save my version as…
            </button>
          </div>
        )}
        {error && (
          <div className="banner error" role="alert" inert={covered}>
            <span>{error}</span>
            <button
              className="icon-button"
              aria-label="Dismiss error"
              onClick={() => setError(null)}
            >
              <Icon name="x" />
            </button>
          </div>
        )}

        <header className="view-header" inert={covered}>
          {iconButton("back", "arrow-left", "Back")}
          {iconButton("forward", "arrow-right", "Forward")}
          <div className="view-title" title={active.path ?? "Not saved yet"}>
            {breadcrumb && (
              <span className="view-folder">{breadcrumb} /&nbsp;</span>
            )}
            <span>{withoutExtension(active.name)}</span>
          </div>
          {activeIsNote && (
            <button
              className="icon-button"
              aria-label={`View mode: ${modeName}`}
              title={`View mode: ${modeName}`}
              aria-haspopup="menu"
              onClick={(event) => showModeMenu(event.currentTarget)}
            >
              <Icon name={modeIcon} />
            </button>
          )}
          <button
            className="icon-button"
            aria-label="More actions"
            title="More actions"
            aria-haspopup="menu"
            onClick={(event) => showNoteMenu(event.currentTarget)}
          >
            <Icon name="ellipsis-vertical" />
          </button>
        </header>

        <div className="workspace" inert={covered || !ready ? true : undefined}>
          {state.tabs.map((tab) => (
            <NotePane
              key={tab.id}
              ref={(pane) => {
                if (pane) panesRef.current.set(tab.id, pane);
                else panesRef.current.delete(tab.id);
              }}
              tab={tab}
              active={tab.id === state.activeId}
              mode={preferences.viewMode}
              isDark={isDark}
              fontSize={preferences.fontSize}
              writingWidth={preferences.writingWidth}
              createContext={createContext}
              onChange={documents.edit}
              onRename={documents.rename}
            />
          ))}
          {isPristine(active) && mode !== "preview" && (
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
                  <kbd>{hotkeyLabel(id)}</kbd>
                </button>
              ))}
            </div>
          )}
        </div>

        <footer className="status-bar">
          <span
            className={`save-status status-${documents.saveState}`}
            aria-live="polite"
          >
            {statusText}
          </span>
          <span>{length}</span>
          <span>{active.content.length.toLocaleString()} characters</span>
        </footer>
      </div>

      {preferences.outlineOpen && (
        <aside className="outline-pane" aria-label="Outline" inert={covered}>
          <header className="outline-header" data-tauri-drag-region="deep">
            <h2>Outline</h2>
          </header>
          <Outline
            headings={headings}
            onSelect={({ line }) =>
              panesRef.current.get(active.id)?.reveal(line)
            }
          />
        </aside>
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
                    shortcut: hotkeyLabel(id),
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
      {menu && <Menu menu={menu} onClose={() => setMenu(null)} />}
      <SettingsDialog
        open={settingsOpen}
        initialSection={settingsSection}
        settings={preferences}
        hasGlass={glassAtStart() !== null}
        commands={commands}
        foundVaults={foundVaults}
        onChange={setPreference}
        onAddVault={() => void addVault()}
        onRecording={setRecordingHotkey}
        onClose={() => setSettingsOpen(false)}
      />
      {documents.question && (
        <UnsavedDialog
          question={documents.question}
          onAnswer={documents.answer}
        />
      )}
    </main>
  );

  if (!hasWindowBar()) return shell;
  return (
    <div className="window-frame">
      <WindowBar
        menus={windowMenus}
        activeMenu={menu?.source ?? null}
        disabled={blocked || Boolean(covered)}
        onOpenMenu={setMenu}
        onError={setError}
      />
      {shell}
    </div>
  );
}

export default App;
