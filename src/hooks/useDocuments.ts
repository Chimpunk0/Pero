import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { fileNameFor, folderOf, isMarkdownName } from "../lib/paths";
import {
  chooseFile,
  chooseSavePath,
  isTauri,
  readTextFile,
  trashFile,
  writeTextFile,
} from "../lib/platform";
import {
  activateTab,
  activeTab,
  addTab,
  detectLineSeparator,
  fromDisk,
  historyAfter,
  INITIAL_TABS,
  isDirty,
  isPristine,
  neighbourTab,
  removeTab,
  replaceTab,
  restoreTabs,
  updateTab,
  type NewTab,
  type NoteTab,
  type TabsState,
} from "../lib/tabs";
import type { TextDocument, RecoveryDraft, TransferredTab } from "../types";

export type UnsavedDecision = "save" | "discard" | "cancel";
export type SaveState = "ready" | "saving" | "saved" | "error";

export interface UnsavedQuestion {
  name: string;
  /** Completes the sentence "Save them before …?" */
  reason: string;
  /** False when saving makes no sense, such as before reloading a file. */
  canSave: boolean;
}

export interface TrashQuestion {
  name: string;
  hasUnsaved: boolean;
  isMarkdown: boolean;
}

interface Options {
  /** False until the user has decided about a recovered draft. */
  ready: boolean;
  autoSave: boolean;
  /** Where Save should start for a new note. */
  defaultFolder: string | null;
  onError: (message: string | null) => void;
  onFileUsed: (file: { path: string; name: string }) => void;
  onFileMissing: (path: string) => void;
  /** Called after a note appears at a new place on disk. */
  onFileCreated: () => void;
  /** Must update the editor at once, before the user can type again. */
  onTextReplaced: (id: number, text: string) => void;
}

const AUTO_SAVE_DELAY = 1500;
const DISK_CHECK_INTERVAL = 5000;
const MAX_CLOSED_TABS = 15;
const UNAVAILABLE = "unavailable";

/**
 * Owns every open note: opening, saving, closing, and noticing changes made by
 * other apps.
 *
 * Three rules protect the text:
 * 1. A tab with unsaved text is never replaced. Other notes open beside it.
 * 2. Reads and writes run one after another, so none can use stale information.
 * 3. Rust refuses to write when the file no longer matches `revision`.
 */
export function useDocuments(options: Options) {
  const [state, setState] = useState(INITIAL_TABS);
  // React state updates arrive later. The ref always holds the newest text,
  // which matters when a file operation finishes while the user is typing.
  const stateRef = useRef(state);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [question, setQuestion] = useState<UnsavedQuestion | null>(null);
  const answerRef = useRef<((answer: UnsavedDecision) => void) | null>(null);
  const [trashQuestion, setTrashQuestion] = useState<TrashQuestion | null>(
    null,
  );
  const trashAnswerRef = useRef<((confirm: boolean) => void) | null>(null);
  const [trashing, setTrashing] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("ready");
  const saveStateTimer = useRef<number | undefined>(undefined);
  const [closedPaths, setClosedPaths] = useState<string[]>([]);
  const closedPathsRef = useRef(closedPaths);
  closedPathsRef.current = closedPaths;

  useEffect(() => () => window.clearTimeout(saveStateTimer.current), []);

  // Only one dialog may be open at a time.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const openRequestRef = useRef(0);

  const change = useCallback((update: (state: TabsState) => TabsState) => {
    stateRef.current = update(stateRef.current);
    setState(stateRef.current);
  }, []);

  const find = (id: number) =>
    stateRef.current.tabs.find((tab) => tab.id === id);

  const report = (message: string | null) =>
    optionsRef.current.onError(message);

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queueRef.current.then(task);
    queueRef.current = result.catch(() => undefined);
    return result;
  }

  /** Runs something that shows dialogs. Does nothing while one is open. */
  async function exclusively<T>(task: () => Promise<T>): Promise<T | null> {
    if (busyRef.current || !optionsRef.current.ready) return null;
    busyRef.current = true;
    setBusy(true);
    try {
      return await task();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const showSaveState = useCallback((next: SaveState) => {
    window.clearTimeout(saveStateTimer.current);
    setSaveState(next);
    if (next === "saved")
      saveStateTimer.current = window.setTimeout(
        () => setSaveState("ready"),
        1600,
      );
  }, []);

  const activate = useCallback(
    (id: number) => {
      if (stateRef.current.tabs.some((tab) => tab.id === id))
        change((current) => activateTab(current, id));
    },
    [change],
  );

  const showNeighbour = useCallback(
    (step: 1 | -1) => activate(neighbourTab(stateRef.current, step)),
    [activate],
  );

  const edit = useCallback(
    (id: number, content: string) => {
      if (
        stateRef.current.tabs.find((tab) => tab.id === id)?.content === content
      )
        return;
      change((current) => updateTab(current, id, { content }));
      showSaveState("ready");
    },
    [change, showSaveState],
  );

  /** Names a note that has no file yet. Save then suggests this name. */
  const rename = useCallback(
    (id: number, title: string) => {
      if (stateRef.current.tabs.find((tab) => tab.id === id)?.path === null)
        change((current) =>
          updateTab(current, id, { name: fileNameFor(title), named: true }),
        );
    },
    [change],
  );

  function create(note: NewTab = {}): NoteTab | null {
    if (!optionsRef.current.ready || busyRef.current) return null;
    change((current) => addTab(current, note));
    return activeTab(stateRef.current);
  }

  // ---------------------------------------------------------------- Opening

  async function open(
    path: string,
    {
      newTab = false,
      direction,
    }: { newTab?: boolean; direction?: "back" | "forward" } = {},
  ): Promise<NoteTab | null> {
    if (!optionsRef.current.ready || busyRef.current) return null;
    // Clicking several notes quickly should end on the last one. Notes that
    // each get a tab of their own do not compete.
    if (!newTab) openRequestRef.current += 1;
    const request = openRequestRef.current;
    const alreadyOpen = stateRef.current.tabs.find((tab) => tab.path === path);
    if (alreadyOpen) {
      activate(alreadyOpen.id);
      return alreadyOpen;
    }
    report(null);
    let file: TextDocument;
    try {
      file = await enqueue(() => readTextFile(path));
    } catch (cause) {
      const message = getErrorMessage(cause);
      if (/not found/i.test(message)) optionsRef.current.onFileMissing(path);
      report(`Could not open the file: ${message}`);
      if (direction) {
        const { id, [direction]: list } = activeTab(stateRef.current);
        const rest = list.filter((entry) => entry !== path);
        change((state) => updateTab(state, id, { [direction]: rest }));
      }
      return null;
    }
    if (!newTab && request !== openRequestRef.current) return null;

    // Rust reports the real path, which can differ from a shortcut to it.
    const duplicate = stateRef.current.tabs.find(
      (tab) => tab.path === file.path,
    );
    if (duplicate) {
      activate(duplicate.id);
      return duplicate;
    }
    const current = activeTab(stateRef.current);
    const canReuse = newTab
      ? isPristine(current)
      : !isDirty(current) && !current.named;
    if (canReuse) {
      change((state) =>
        replaceTab(state, current.id, {
          ...fromDisk(file),
          ...historyAfter(current, direction),
        }),
      );
    } else change((state) => addTab(state, fromDisk(file)));
    optionsRef.current.onFileUsed(file);
    showSaveState("ready");
    return activeTab(stateRef.current);
  }

  async function chooseAndOpen() {
    let path: string | null = null;
    try {
      path = await exclusively(() => chooseFile());
    } catch (cause) {
      report(getErrorMessage(cause));
    }
    if (path) return open(path, { newTab: true });
    return null;
  }

  function travel(direction: "back" | "forward") {
    const path = activeTab(stateRef.current)[direction].at(-1);
    return path ? open(path, { direction }) : Promise.resolve(null);
  }

  /** Brings back the notes from last time. Missing files are skipped. */
  async function restoreSession(paths: string[], active: string | null) {
    const unique = Array.from(new Set(paths)).filter(
      (path) => !stateRef.current.tabs.some((tab) => tab.path === path),
    );
    const files = (
      await Promise.all(
        unique.map((path) =>
          enqueue(() => readTextFile(path)).catch(() => null),
        ),
      )
    ).filter((file): file is TextDocument => file !== null);
    if (files.length > 0) change((state) => restoreTabs(state, files, active));
  }

  function restoreDrafts(drafts: RecoveryDraft[]) {
    for (const draft of drafts) change((state) => addTab(state, draft));
  }

  /** Adopts a tab moved from another window, preserving any unsaved edits. */
  function adoptTransferred(tab: TransferredTab) {
    change((state) => addTab(state, tab));
  }

  /** Removes a tab that was just moved into another window. */
  function detach(id: number) {
    change((state) => removeTab(state, id));
  }

  // ----------------------------------------------------------------- Saving

  function write(id: number, destination?: string): Promise<boolean> {
    return enqueue(async () => {
      const tab = find(id);
      const path = destination ?? tab?.path;
      if (!tab || !path) return false;
      const { content } = tab;
      showSaveState("saving");
      try {
        const saved = await writeTextFile(
          path,
          content,
          tab.revision,
          tab.path,
        );
        change((state) => {
          const next = updateTab(state, id, {
            path: saved.path,
            name: saved.name,
            named: false,
            folder: folderOf(saved.path),
            savedContent: content,
            revision: saved.revision,
            diskRevision: null,
            keptOver: null,
          });
          // Saving over a note open in another tab: keep the saved one only.
          const twin = next.tabs.find(
            (other) =>
              other.id !== id && other.path === saved.path && !isDirty(other),
          );
          return twin ? removeTab(next, twin.id) : next;
        });
        if (saved.path !== tab.path) {
          optionsRef.current.onFileUsed(saved);
          optionsRef.current.onFileCreated();
        }
        showSaveState("saved");
        return true;
      } catch (cause) {
        const message = getErrorMessage(cause);
        if (/changed on disk|deleted or moved/i.test(message)) {
          change((state) =>
            updateTab(state, id, { diskRevision: UNAVAILABLE }),
          );
          // Find out which version is there now, so Keep refers to that one.
          void checkDisk(id);
        }
        showSaveState("error");
        report(`Could not save the file: ${message}`);
        return false;
      }
    });
  }

  /** Asks for a location when the note needs one, then writes it. */
  async function saveNow(id: number, saveAs: boolean): Promise<boolean> {
    const tab = find(id);
    if (!tab) return false;
    report(null);
    if (tab.path && !saveAs && !tab.keptOver) return write(id);
    try {
      const destination = await chooseSavePath(
        tab.name,
        tab.folder ?? optionsRef.current.defaultFolder,
      );
      return destination ? write(id, destination) : false;
    } catch (cause) {
      showSaveState("error");
      report(`Could not save the file: ${getErrorMessage(cause)}`);
      return false;
    }
  }

  async function save(saveAs = false): Promise<boolean> {
    const tab = activeTab(stateRef.current);
    return (await exclusively(() => saveNow(tab.id, saveAs))) ?? false;
  }

  useEffect(() => {
    // Somebody choosing a place in Save As may want to leave the original as
    // it is, so wait until the dialog is closed.
    if (!options.autoSave || !options.ready || busy) return;
    const hasPending = state.tabs.some(
      (tab) => tab.path && isDirty(tab) && !tab.diskRevision && !tab.keptOver,
    );
    if (!hasPending) return;
    const timer = window.setTimeout(() => {
      if (busyRef.current) return;
      for (const tab of stateRef.current.tabs) {
        // Notes without a file, and notes changed elsewhere, need a decision.
        if (tab.path && isDirty(tab) && !tab.diskRevision && !tab.keptOver)
          void write(tab.id);
      }
    }, AUTO_SAVE_DELAY);
    return () => window.clearTimeout(timer);
    // `state` restarts the countdown after every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, options.autoSave, options.ready, busy]);

  // ---------------------------------------------------------------- Closing

  function ask(next: UnsavedQuestion): Promise<UnsavedDecision> {
    setQuestion(next);
    return new Promise((resolve) => {
      answerRef.current = resolve;
    });
  }

  const answer = useCallback((decision: UnsavedDecision) => {
    setQuestion(null);
    answerRef.current?.(decision);
    answerRef.current = null;
  }, []);

  /** True once the text of a tab is saved, or given up on purpose. */
  async function settle(id: number, reason: string): Promise<boolean> {
    const tab = find(id);
    if (!tab || !isDirty(tab)) return true;
    const canAutoSave =
      optionsRef.current.autoSave &&
      tab.path &&
      !tab.diskRevision &&
      !tab.keptOver;
    if (!canAutoSave || !(await write(id))) {
      activate(id);
      const decision = await ask({ name: tab.name, reason, canSave: true });
      if (decision !== "save") return decision === "discard";
      // The file changed meanwhile, so the text needs a place of its own.
      const conflict = Boolean(find(id)?.diskRevision);
      if (!(await saveNow(id, conflict))) return false;
    }
    const after = find(id);
    if (after && isDirty(after)) {
      report(
        "New edits were made while saving. Save once more before continuing.",
      );
      return false;
    }
    return true;
  }

  async function close(ids: number[]) {
    await exclusively(async () => {
      for (const id of ids) {
        if (!(await settle(id, "closing it"))) return;
        const closedPath = find(id)?.path;
        change((state) => removeTab(state, id));
        if (closedPath)
          setClosedPaths((list) =>
            [...list.filter((entry) => entry !== closedPath), closedPath].slice(
              -MAX_CLOSED_TABS,
            ),
          );
      }
    });
  }

  function answerTrash(confirm: boolean) {
    setTrashQuestion(null);
    trashAnswerRef.current?.(confirm);
    trashAnswerRef.current = null;
  }

  /** Confirms and moves a single file to the system Trash, then closes its tab. */
  async function trash(path: string, name: string): Promise<boolean> {
    const result = await exclusively(async () => {
      const openTab = stateRef.current.tabs.find((tab) => tab.path === path);
      const confirmed = await new Promise<boolean>((resolve) => {
        trashAnswerRef.current = resolve;
        setTrashQuestion({
          name,
          hasUnsaved: openTab ? isDirty(openTab) : false,
          isMarkdown: isMarkdownName(name),
        });
      });
      if (!confirmed) return false;
      const confirmedContent = stateRef.current.tabs.find(
        (tab) => tab.path === path,
      )?.content;
      setTrashing(true);
      report(null);
      try {
        await enqueue(() => {
          const latest = stateRef.current.tabs.find((tab) => tab.path === path);
          return trashFile(path, latest?.revision ?? null);
        });
      } catch (cause) {
        report(getErrorMessage(cause));
        return false;
      } finally {
        setTrashing(false);
      }
      const latest = stateRef.current.tabs.find((tab) => tab.path === path);
      if (latest) {
        if (
          confirmedContent !== undefined &&
          latest.content !== confirmedContent
        ) {
          // New edits arrived while trashing; keep them as an unsaved note.
          change((current) =>
            updateTab(current, latest.id, {
              path: null,
              named: true,
              savedContent: "",
              revision: null,
              diskRevision: null,
              keptOver: null,
            }),
          );
        } else {
          change((current) => removeTab(current, latest.id));
        }
      }
      setClosedPaths((list) => list.filter((entry) => entry !== path));
      optionsRef.current.onFileMissing(path);
      optionsRef.current.onFileCreated();
      return true;
    });
    return result === true;
  }

  /** Reopens the most recently closed saved file in a new tab. */
  async function reopenClosed(): Promise<NoteTab | null> {
    const remaining = [...closedPathsRef.current];
    while (remaining.length > 0) {
      const path = remaining.pop()!;
      if (stateRef.current.tabs.some((tab) => tab.path === path)) continue;
      setClosedPaths(remaining);
      return open(path, { newTab: true });
    }
    setClosedPaths([]);
    return null;
  }

  /**
   * Settles every tab before the window closes. Returns the tabs as they were
   * agreed on, or null when the user wants to stay.
   */
  async function settleAll(reason: string): Promise<NoteTab[] | null> {
    return exclusively(async () => {
      for (const { id } of stateRef.current.tabs) {
        if (!(await settle(id, reason))) return null;
      }
      return stateRef.current.tabs;
    });
  }

  // ------------------------------------------------- Changes by other apps

  function adopt(id: number, file: TextDocument) {
    const tab = find(id);
    if (!tab) return;
    const fresh = {
      content: file.contents,
      savedContent: file.contents,
      revision: file.revision,
      diskRevision: null,
      keptOver: null,
    };
    if (tab.lineSeparator === detectLineSeparator(file.contents)) {
      change((state) => updateTab(state, id, fresh));
      optionsRef.current.onTextReplaced(id, file.contents);
    } else {
      // The editor fixes its line endings when it starts, so start a new one.
      change((state) =>
        replaceTab(state, id, { ...tab, ...fromDisk(file), ...fresh }),
      );
    }
  }

  const checkDisk = useCallback((id: number) => {
    return enqueue(async () => {
      const before = find(id);
      if (!before?.path) return;
      const file = await readTextFile(before.path).catch(() => null);
      const tab = find(id);
      if (!tab) return;
      const revision = file?.revision ?? UNAVAILABLE;
      if (revision === tab.revision) {
        if (tab.diskRevision || tab.keptOver)
          change((state) =>
            updateTab(state, id, { diskRevision: null, keptOver: null }),
          );
      } else if (file && (!isDirty(tab) || file.contents === tab.content)) {
        // Nothing of the user's would be lost, so simply follow the file.
        // This keeps Pero in step with Obsidian when both show one note.
        adopt(id, file);
      } else if (revision !== tab.keptOver && revision !== tab.diskRevision) {
        change((state) =>
          updateTab(state, id, { diskRevision: revision, keptOver: null }),
        );
      }
    });
    // Only refs and stable functions are used above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { id: activeId, path: activePath } = activeTab(state);
  useEffect(() => {
    if (!isTauri() || !options.ready || !activePath) return;
    const check = () => {
      if (!document.hidden && !busyRef.current) void checkDisk(activeId);
    };
    check();
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, DISK_CHECK_INTERVAL);
    return () => {
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, [activeId, activePath, checkDisk, options.ready]);

  /** Loads the version on disk, after asking when that would lose edits. */
  async function reload(id: number) {
    await exclusively(async () => {
      const tab = find(id);
      if (!tab?.path) return;
      if (isDirty(tab)) {
        const decision = await ask({
          name: tab.name,
          reason: "loading the version on disk",
          canSave: false,
        });
        if (decision !== "discard") return;
      }
      try {
        const path = tab.path;
        const file = await enqueue(() => readTextFile(path));
        if (find(id)?.content === tab.content) adopt(id, file);
        else report("Reloading was cancelled because you made new edits.");
      } catch (cause) {
        report(`Could not open the file: ${getErrorMessage(cause)}`);
      }
    });
  }

  /** Keeps the user's text. Saving will ask for a different file. */
  const keepMine = useCallback(
    (id: number) => {
      change((state) => {
        const tab = state.tabs.find((candidate) => candidate.id === id);
        return updateTab(state, id, {
          keptOver: tab?.diskRevision ?? null,
          diskRevision: null,
        });
      });
    },
    [change],
  );

  return {
    state,
    stateRef,
    active: activeTab(state),
    busy,
    busyRef,
    question,
    answer,
    trashQuestion,
    answerTrash,
    trashing,
    saveState,
    canReopen: closedPaths.some(
      (path) => !state.tabs.some((tab) => tab.path === path),
    ),
    activate,
    showNeighbour,
    edit,
    rename,
    create,
    open,
    chooseAndOpen,
    travel,
    restoreSession,
    restoreDrafts,
    adoptTransferred,
    detach,
    save,
    close,
    trash,
    reopenClosed,
    settleAll,
    reload,
    keepMine,
  };
}
