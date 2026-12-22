import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { forgetImages } from "../lib/images";
import { listVault } from "../lib/platform";
import { indexVault, type VaultIndex } from "../lib/vault";
import type { Vault } from "../types";

const REFRESH_INTERVAL = 15000;
const NO_FILES: VaultIndex = { byPath: new Map(), byName: new Map() };

function sameFiles(a: Vault, b: Vault): boolean {
  return (
    a.root === b.root &&
    a.files.length === b.files.length &&
    a.files.every((file, index) => file.path === b.files[index].path)
  );
}

/** Keeps the list of notes in the opened folder up to date. */
export function useVault(onError: (message: string) => void) {
  const [vault, setVault] = useState<Vault | null>(null);
  const [loading, setLoading] = useState(false);
  const vaultRef = useRef(vault);
  vaultRef.current = vault;
  const requestRef = useRef(0);
  // While a folder is being opened, a refresh of the old one has to wait.
  // Otherwise it would count as the newer request and win.
  const openingRef = useRef(false);

  const load = useCallback(
    async (path: string, { quiet = false } = {}): Promise<Vault | null> => {
      const request = ++requestRef.current;
      if (!quiet) {
        openingRef.current = true;
        setLoading(true);
      }
      try {
        const next = await listVault(path);
        if (request !== requestRef.current) return null;
        // Keep the old object when nothing changed, so nothing re-renders.
        setVault((current) =>
          current && sameFiles(current, next) ? current : next,
        );
        return next;
      } catch (cause) {
        // A background refresh may fail briefly, for example on a slow drive.
        if (request === requestRef.current && !quiet)
          onError(`Could not open the folder: ${getErrorMessage(cause)}`);
        return null;
      } finally {
        if (request === requestRef.current) {
          openingRef.current = false;
          setLoading(false);
        }
      }
    },
    [onError],
  );

  const refresh = useCallback(
    async (quiet = true) => {
      if (!quiet) forgetImages();
      if (vaultRef.current && !openingRef.current)
        await load(vaultRef.current.root, { quiet });
    },
    [load],
  );

  const close = useCallback(() => {
    requestRef.current += 1;
    openingRef.current = false;
    setLoading(false);
    setVault(null);
  }, []);

  const root = vault?.root;
  useEffect(() => {
    if (!root) return;
    const update = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", update);
    const timer = window.setInterval(update, REFRESH_INTERVAL);
    return () => {
      window.removeEventListener("focus", update);
      window.clearInterval(timer);
    };
  }, [root, refresh]);

  const index = useMemo(
    () => (vault ? indexVault(vault.files) : NO_FILES),
    [vault],
  );

  return { vault, vaultRef, index, loading, open: load, refresh, close };
}
