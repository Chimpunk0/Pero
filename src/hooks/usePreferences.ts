import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getErrorMessage } from "../lib/errors";
import { baseName } from "../lib/paths";
import {
  isTauri,
  listObsidianVaults,
  loadPreferences,
  persistPreferences,
  setGlass,
  setNativeTheme,
} from "../lib/platform";
import {
  addRecentFile,
  DEFAULT_PREFERENCES,
  normalizePreferences,
  removeRecentFile,
} from "../lib/preferences";
import { hotkeysWith } from "../lib/shortcuts";
import type { KnownVault, Preferences, ViewMode } from "../types";

/** The vaults Obsidian knows, and those the user added in the settings. */
function withAddedVaults(found: KnownVault[], added: string[]): KnownVault[] {
  const missing = added.filter(
    (path) => !found.some((vault) => vault.path === path),
  );
  return [...found, ...missing.map((path) => ({ path, name: baseName(path) }))];
}

interface SessionSnapshot {
  sessionReady: boolean;
  vaultLoading: boolean;
  vaultPath: string | null;
  openFiles: string;
  activeFile: string | null;
}

/**
 * Loads, applies, syncs, and saves user preferences, appearance settings, and
 * known Obsidian vaults across windows.
 */
export function usePreferences({
  settingsOpen,
  onError,
}: {
  settingsOpen: boolean;
  onError: (message: string) => void;
}) {
  const [preferences, setPreferences] = useState(DEFAULT_PREFERENCES);
  const [loaded, setLoaded] = useState(false);
  const [systemIsDark, setSystemIsDark] = useState(false);
  const [foundVaults, setFoundVaults] = useState<KnownVault[]>([]);
  const [focusCount, setFocusCount] = useState(0);
  const skipPersistRef = useRef(false);
  const lastSavedRef = useRef<string | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const setPreference = useCallback((change: Partial<Preferences>) => {
    skipPersistRef.current = false;
    setPreferences((current) => ({ ...current, ...change }));
  }, []);

  const setMode = useCallback(
    (viewMode: ViewMode) => setPreference({ viewMode }),
    [setPreference],
  );

  const recordRecentFile = useCallback(
    (file: { path: string; name: string }) => {
      skipPersistRef.current = false;
      setPreferences((current) => ({
        ...current,
        recentFiles: addRecentFile(current.recentFiles, file),
      }));
    },
    [],
  );

  const forgetRecentFile = useCallback((path: string) => {
    skipPersistRef.current = false;
    setPreferences((current) => ({
      ...current,
      recentFiles: removeRecentFile(current.recentFiles, path),
    }));
  }, []);

  useEffect(() => {
    let current = true;
    void loadPreferences()
      .then((value) => {
        if (current) setPreferences(value);
      })
      .catch((cause) => {
        if (current)
          onErrorRef.current(
            `Preferences could not be loaded: ${getErrorMessage(cause)}`,
          );
      })
      .finally(() => {
        if (current) setLoaded(true);
      });
    return () => {
      current = false;
    };
  }, []);

  const loadedVaultsRef = useRef(false);
  // Look at startup and again whenever settings open, in case a vault was added in Obsidian.
  useEffect(() => {
    if (loadedVaultsRef.current && !settingsOpen) return;
    loadedVaultsRef.current = true;
    void listObsidianVaults()
      .then(setFoundVaults)
      .catch(() => undefined);
  }, [settingsOpen]);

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
          tabCycling: next.tabCycling,
          pdfStyle: next.pdfStyle,
          pdfPaper: next.pdfPaper,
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
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemIsDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const { theme, transparency } = preferences;
  const isDark = theme === "dark" || (theme === "system" && systemIsDark);

  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
  }, [isDark]);

  useEffect(() => {
    if (loaded) void setNativeTheme(theme).catch(() => undefined);
  }, [theme, loaded]);

  useEffect(() => {
    if (loaded) void setGlass(transparency).catch(() => undefined);
  }, [transparency, loaded]);

  const hotkeys = useMemo(
    () => hotkeysWith(preferences.hotkeys),
    [preferences.hotkeys],
  );
  const vaults = useMemo(
    () => withAddedVaults(foundVaults, preferences.addedVaults),
    [foundVaults, preferences.addedVaults],
  );

  const persistSession = useCallback(
    ({
      sessionReady,
      vaultLoading,
      vaultPath,
      openFiles,
      activeFile,
    }: SessionSnapshot) => {
      if (!sessionReady || vaultLoading) return;
      const next: Preferences = {
        ...preferences,
        vaultPath,
        openFiles: JSON.parse(openFiles),
        activeFile,
      };
      const encoded = JSON.stringify(next);
      if (skipPersistRef.current) {
        skipPersistRef.current = false;
        lastSavedRef.current = encoded;
        return;
      }
      if (encoded === lastSavedRef.current) return;
      lastSavedRef.current = encoded;
      void persistPreferences(next).catch((cause) => {
        lastSavedRef.current = null;
        onErrorRef.current(
          `Preferences could not be saved: ${getErrorMessage(cause)}`,
        );
      });
    },
    [preferences],
  );

  return {
    preferences,
    loaded,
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
  };
}
