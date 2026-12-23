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
  const writingRef = useRef({
    allowed: true,
    closing: false,
    hasDrafts: false,
  });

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
      writingRef.current.hasDrafts = false;
      setOffered([]);
    } catch (cause) {
      onError(
        `Could not discard the recovery draft: ${getErrorMessage(cause)}`,
      );
    }
  }, [onError]);

  const acceptOffered = useCallback(() => {
    writingRef.current.hasDrafts = true;
    setOffered([]);
  }, []);

  return {
    ready: loaded && offered.length === 0,
    offered,
    acceptOffered,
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
  const generationRef = useRef(0);

  useEffect(() => {
    if (!ready || !writingRef.current.allowed) return;
    const drafts = tabs.filter(isDirty).map(toDraft);
    // Avoid touching disk when this window has never had unsaved drafts.
    if (drafts.length === 0 && !writingRef.current.hasDrafts) return;
    if (drafts.length > 0) {
      generationRef.current += 1;
      writingRef.current.hasDrafts = true;
    }
    const store = () => {
      if (writingRef.current.closing) return;
      window.clearTimeout(timerRef.current);
      const generation = ++generationRef.current;
      const clearing = drafts.length === 0;
      void persistRecovery(drafts)
        .then(() => {
          // Only mark clean after disk confirms it and no newer edits arrived.
          if (clearing && generationRef.current === generation)
            writingRef.current.hasDrafts = false;
        })
        .catch((cause) =>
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
        if (writingRef.current.allowed && writingRef.current.hasDrafts) {
          generationRef.current += 1;
          await persistRecovery([]);
          writingRef.current.hasDrafts = false;
        }
      },
      /** Undoes `finish` when closing did not work out after all. */
      resume(current: NoteTab[]) {
        writingRef.current.closing = false;
        const drafts = current.filter(isDirty).map(toDraft);
        if (writingRef.current.allowed && drafts.length > 0) {
          generationRef.current += 1;
          writingRef.current.hasDrafts = true;
          void persistRecovery(drafts).catch(() => undefined);
        }
      },
    }),
    [writingRef],
  );
}
