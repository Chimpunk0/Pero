import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { loadRecovery, persistRecovery } from "../lib/platform";
import { isDirty, toDraft, type NoteTab } from "../lib/tabs";
import type { RecoveryDraft } from "../types";

const SAVE_DELAY = 350;

/** Offers unsaved text from last time. The notes are never touched here. */
export function useRecovery(onError: (message: string) => void) {
  const [loaded, setLoaded] = useState(false);
  /** Drafts from last time, waiting for Restore or Discard. */
  const [offered, setOffered] = useState<RecoveryDraft[]>([]);
  const writingRef = useRef({ allowed: true, closing: false });

  useEffect(() => {
    let active = true;
    void loadRecovery()
      .then((drafts) => {
        if (active) setOffered(drafts);
      })
      .catch((cause) => {
        // Never overwrite a file that may still hold somebody's text.
        writingRef.current.allowed = false;
        if (active)
          onError(`Recovery is unavailable: ${getErrorMessage(cause)}`);
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [onError]);

  const discardOffered = useCallback(async () => {
    try {
      await persistRecovery([]);
      setOffered([]);
    } catch (cause) {
      onError(
        `Could not discard the recovery draft: ${getErrorMessage(cause)}`,
      );
    }
  }, [onError]);

  return {
    ready: loaded && offered.length === 0,
    offered,
    acceptOffered: () => setOffered([]),
    discardOffered,
    writingRef,
  };
}

/** Copies unsaved text to a separate file, so a crash does not lose it. */
export function useDraftWriting(
  { ready, writingRef }: ReturnType<typeof useRecovery>,
  tabs: NoteTab[],
  onError: (message: string) => void,
) {
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!ready || !writingRef.current.allowed) return;
    const store = () => {
      if (writingRef.current.closing) return;
      window.clearTimeout(timerRef.current);
      void persistRecovery(tabs.filter(isDirty).map(toDraft)).catch((cause) =>
        onError(
          `The recovery draft could not be saved: ${getErrorMessage(cause)}`,
        ),
      );
    };
    timerRef.current = window.setTimeout(store, SAVE_DELAY);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") store();
    };
    window.addEventListener("blur", store);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timerRef.current);
      window.removeEventListener("blur", store);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [tabs, ready, writingRef, onError]);

  return useMemo(
    () => ({
      /** Stops writing and removes the drafts, right before closing. */
      async finish() {
        window.clearTimeout(timerRef.current);
        writingRef.current.closing = true;
        if (writingRef.current.allowed) await persistRecovery([]);
      },
      /** Undoes `finish` when closing did not work out after all. */
      resume(current: NoteTab[]) {
        writingRef.current.closing = false;
        const drafts = current.filter(isDirty).map(toDraft);
        if (writingRef.current.allowed && drafts.length > 0)
          void persistRecovery(drafts).catch(() => undefined);
      },
    }),
    [writingRef],
  );
}
