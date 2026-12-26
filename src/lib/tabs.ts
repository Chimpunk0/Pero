import type {
  LineSeparator,
  RecoveryDraft,
  TextDocument,
  TransferredTab,
} from "../types";
import { folderOf, isMarkdownName } from "./paths";

/** One open note. Every tab keeps its own text, so switching loses nothing. */
export interface NoteTab {
  /** Changes when the tab shows another file, which starts a fresh editor. */
  id: number;
  path: string | null;
  name: string;
  content: string;
  /** True once the user chose a name for a note without a file. */
  named: boolean;
  /** The text last read from or written to disk. */
  savedContent: string;
  revision: string | null;
  lineSeparator: LineSeparator;
  /** Where Save should start for a note that is not on disk yet. */
  folder: string | null;
  back: string[];
  forward: string[];
  /** A different version noticed on disk that the user has to decide about. */
  diskRevision: string | null;
  /** The disk version the user chose not to load. Save asks for a new file. */
  keptOver: string | null;
}

export interface TabsState {
  tabs: NoteTab[];
  activeId: number;
  /** Open tab ids from most recently active to least recently active. */
  order: number[];
  nextId: number;
}

/** The line ending a file uses, or mostly uses if there are several kinds. */
export function detectLineSeparator(content: string): LineSeparator {
  const all = content.match(/\n/g)?.length ?? 0;
  const windows = content.match(/\r\n/g)?.length ?? 0;
  if (windows * 2 > all) return "\r\n";
  return all === 0 && content.includes("\r") ? "\r" : "\n";
}

const BLANK = {
  path: null,
  name: "Untitled.md",
  content: "",
  named: false,
  savedContent: "",
  revision: null,
  lineSeparator: "\n",
  folder: null,
  back: [],
  forward: [],
  diskRevision: null,
  keptOver: null,
} satisfies Omit<NoteTab, "id">;

export type NewTab = Partial<Omit<NoteTab, "id">>;

export const INITIAL_TABS: TabsState = {
  tabs: [{ ...BLANK, id: 0 }],
  activeId: 0,
  order: [0],
  nextId: 1,
};

function syncOrder(
  order: number[],
  tabs: NoteTab[],
  activeId: number,
): number[] {
  const present = new Set(tabs.map((tab) => tab.id));
  const rest = order.filter((id) => id !== activeId && present.has(id));
  const seen = new Set([activeId, ...rest]);
  const missing = tabs.map((tab) => tab.id).filter((id) => !seen.has(id));
  return present.has(activeId)
    ? [activeId, ...rest, ...missing]
    : [...rest, ...missing];
}

export function activateTab(state: TabsState, id: number): TabsState {
  if (!state.tabs.some((tab) => tab.id === id)) return state;
  return {
    ...state,
    activeId: id,
    order: syncOrder(state.order, state.tabs, id),
  };
}

/** Open tabs ordered from most recently active to oldest. */
export function recentTabs(state: TabsState): NoteTab[] {
  const byId = new Map(state.tabs.map((tab) => [tab.id, tab]));
  return syncOrder(state.order, state.tabs, state.activeId)
    .map((id) => byId.get(id))
    .filter((tab): tab is NoteTab => tab !== undefined);
}

export function fromDisk(file: TextDocument): NewTab {
  return {
    path: file.path,
    name: file.name,
    content: file.contents,
    savedContent: file.contents,
    revision: file.revision,
    lineSeparator: detectLineSeparator(file.contents),
    folder: folderOf(file.path),
  };
}

export function toDraft(tab: NoteTab): RecoveryDraft {
  const { path, name, content, savedContent, revision, lineSeparator } = tab;
  return { path, name, content, savedContent, revision, lineSeparator };
}

export function toTransferredTab(tab: NoteTab): TransferredTab {
  const {
    path,
    name,
    named,
    content,
    savedContent,
    revision,
    lineSeparator,
    folder,
  } = tab;
  return {
    path,
    name,
    named,
    content,
    savedContent,
    revision,
    lineSeparator,
    folder,
  };
}

/** False for plain text and code, which are shown as they are. */
export const isNote = (tab: NoteTab) =>
  tab.path === null || isMarkdownName(tab.name);

export const isDirty = (tab: NoteTab) => tab.content !== tab.savedContent;

/** An untouched new note can be replaced without anyone missing it. */
export const isPristine = (tab: NoteTab) =>
  tab.path === null &&
  !tab.named &&
  tab.content === "" &&
  tab.savedContent === "";

export function activeTab(state: TabsState): NoteTab {
  return state.tabs.find((tab) => tab.id === state.activeId) ?? state.tabs[0];
}

/** Opens a tab after the active one, or in place of an untouched new note. */
export function addTab(state: TabsState, tab: NewTab): TabsState {
  const current = activeTab(state);
  if (isPristine(current)) return replaceTab(state, current.id, tab);
  const id = state.nextId;
  const position = state.tabs.indexOf(current) + 1;
  const tabs = [
    ...state.tabs.slice(0, position),
    { ...BLANK, ...tab, id },
    ...state.tabs.slice(position),
  ];
  return {
    tabs,
    activeId: id,
    order: syncOrder(state.order, tabs, id),
    nextId: id + 1,
  };
}

/**
 * Adds saved session files in a single update without activating every tab,
 * so hidden tabs stay unmounted until the user opens them.
 */
export function restoreTabs(
  state: TabsState,
  files: TextDocument[],
  activePath: string | null,
): TabsState {
  const seen = new Set(
    state.tabs.flatMap((tab) => (tab.path ? [tab.path] : [])),
  );
  const incoming = files.filter((file) => {
    if (seen.has(file.path)) return false;
    seen.add(file.path);
    return true;
  });
  if (incoming.length === 0) return state;

  const current = activeTab(state);
  let nextId = state.nextId;
  const added = incoming.map((file) => ({
    ...BLANK,
    ...fromDisk(file),
    id: nextId++,
  }));
  const position = state.tabs.indexOf(current);
  const tabs = isPristine(current)
    ? state.tabs.flatMap((tab) => (tab.id === current.id ? added : [tab]))
    : [
        ...state.tabs.slice(0, position + 1),
        ...added,
        ...state.tabs.slice(position + 1),
      ];
  const wanted =
    activePath !== null
      ? tabs.find((tab) => tab.path === activePath)?.id
      : undefined;
  const keepCurrent = isDirty(current) || current.named;
  const activeId = keepCurrent ? state.activeId : (wanted ?? added.at(-1)!.id);
  return {
    tabs,
    activeId,
    order: syncOrder(state.order, tabs, activeId),
    nextId,
  };
}

/** Shows another note in an existing tab, with a new id and undo history. */
export function replaceTab(
  state: TabsState,
  oldId: number,
  tab: NewTab,
): TabsState {
  const id = state.nextId;
  const tabs = state.tabs.map((current) =>
    current.id === oldId ? { ...BLANK, ...tab, id } : current,
  );
  const activeId = state.activeId === oldId ? id : state.activeId;
  const renamed = state.order.map((entry) => (entry === oldId ? id : entry));
  return {
    tabs,
    activeId,
    order: syncOrder(renamed, tabs, activeId),
    nextId: id + 1,
  };
}

export function updateTab(
  state: TabsState,
  id: number,
  change: Partial<NoteTab>,
): TabsState {
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === id ? { ...tab, ...change } : tab,
    ),
  };
}

/** Closing the last tab leaves an empty note, never an empty window. */
export function removeTab(state: TabsState, id: number): TabsState {
  const position = state.tabs.findIndex((tab) => tab.id === id);
  if (position < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) {
    return {
      tabs: [{ ...BLANK, id: state.nextId }],
      activeId: state.nextId,
      order: [state.nextId],
      nextId: state.nextId + 1,
    };
  }
  const activeId =
    state.activeId === id
      ? tabs[Math.min(position, tabs.length - 1)].id
      : state.activeId;
  return {
    ...state,
    tabs,
    activeId,
    order: syncOrder(state.order, tabs, activeId),
  };
}

export function neighbourTab(state: TabsState, step: 1 | -1): number {
  const position = state.tabs.findIndex((tab) => tab.id === state.activeId);
  const count = state.tabs.length;
  return state.tabs[(position + step + count) % count].id;
}

/**
 * Where Back and Forward lead after a tab moves on from `previous`. The most
 * recent entry of each list is the last one.
 */
export function historyAfter(
  previous: NoteTab,
  direction?: "back" | "forward",
): Pick<NoteTab, "back" | "forward"> {
  const here = previous.path ? [previous.path] : [];
  if (direction === "back")
    return {
      back: previous.back.slice(0, -1),
      forward: [...previous.forward, ...here],
    };
  return {
    back: [...previous.back, ...here],
    forward: direction === "forward" ? previous.forward.slice(0, -1) : [],
  };
}
