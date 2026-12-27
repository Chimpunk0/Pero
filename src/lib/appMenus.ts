import { menuBelow, type MenuItem, type OpenMenu } from "../components/Menu";
import type { IconName } from "./icons";
import { joinPath, withoutExtension } from "./paths";
import {
  hasBareWindow,
  isTauri,
  openNewWindow,
  revealInFinder,
} from "./platform";
import {
  describeHotkey,
  isMac,
  type CommandId,
  type FormatId,
  type Hotkeys,
} from "./shortcuts";
import type { NoteTab } from "./tabs";
import { linkTextFor, type TreeRow, type VaultIndex } from "./vault";
import type { KnownVault, ViewMode } from "../types";

export const VIEW_MODES: [ViewMode, IconName, string][] = [
  ["source", "code-xml", "Source"],
  ["live", "pen-line", "Live"],
  ["split", "columns-2", "Split"],
  ["preview", "book-open", "Preview"],
  ["pdf", "files", "Pages"],
];

export const FORMAT_NAMES: Record<FormatId, string> = {
  bold: "Bold",
  italic: "Italic",
  link: "Insert link",
  "toggle-task": "Toggle checkbox",
  "insert-table": "Insert table",
  "insert-page-break": "Insert page break",
};

export const REVEAL_LABEL = isMac ? "Reveal in Finder" : "Show in file manager";

export interface CommandEntry {
  id: CommandId;
  name: string;
  run: () => void;
  available?: boolean;
}

export interface MenuHelpers {
  byId: Map<CommandId, CommandEntry>;
  hotkeys: Hotkeys;
  run: (id: string) => void;
  attempt: (action: Promise<void>) => void;
}

export function hotkeyLabel(hotkeys: Hotkeys, id: CommandId) {
  const hotkey = hotkeys[id];
  return hotkey ? describeHotkey(hotkey) : undefined;
}

function commandItem(
  helpers: MenuHelpers,
  id: CommandId,
  extra: Partial<MenuItem> & {
    blocked?: boolean;
    nothingToSave?: boolean;
  } = {},
): MenuItem {
  const { blocked = false, nothingToSave = false, ...rest } = extra;
  const command = helpers.byId.get(id)!;
  return {
    label: command.name,
    shortcut: hotkeyLabel(helpers.hotkeys, id),
    disabled:
      blocked ||
      command.available === false ||
      (id === "save" && nothingToSave),
    onSelect: () => helpers.run(id),
    ...rest,
  };
}

export function buildNoteMenu(
  button: HTMLElement,
  helpers: MenuHelpers,
  active: NoteTab,
  activeIsNote: boolean,
): OpenMenu {
  const entry = (id: CommandId, icon?: IconName) =>
    commandItem(helpers, id, { icon });
  return menuBelow(button, {
    label: "Note actions",
    align: "right",
    items: [
      entry("save"),
      entry("save-as"),
      ...(activeIsNote && isTauri() ? [entry("export-pdf", "file-down")] : []),
      ...(active.path === null ? [entry("name-note", "pencil")] : []),
      "separator",
      ...(activeIsNote
        ? [entry("insert-table", "table"), entry("insert-page-break")]
        : []),
      entry("find", "search"),
      entry("replace"),
      "separator",
      ...(activeIsNote ? [entry("open-in-obsidian", "external-link")] : []),
      entry("copy-path", "copy"),
      entry("reveal", "folder-open"),
      ...(isTauri() ? [entry("delete-file", "trash-2")] : []),
      // Without a menu bar, the mouse needs another way to everything else.
      ...(hasBareWindow()
        ? [
            "separator" as const,
            entry("open", "file-input"),
            entry("open-folder", "folder-open"),
            entry("new-window", "external-link"),
            entry("palette", "terminal"),
            entry("settings", "settings"),
          ]
        : []),
    ],
  });
}

export function buildModeMenu(
  button: HTMLElement,
  hotkeys: Hotkeys,
  mode: ViewMode,
  setMode: (mode: ViewMode) => void,
): OpenMenu {
  return menuBelow(button, {
    label: "View mode",
    align: "right",
    items: VIEW_MODES.map(([value, icon, label]) => ({
      label,
      icon,
      checked: mode === value,
      shortcut: hotkeyLabel(hotkeys, `mode:${value}`),
      onSelect: () => setMode(value),
    })),
  });
}

export function buildVaultMenu(
  button: HTMLElement,
  helpers: MenuHelpers,
  vaults: KnownVault[],
  vaultPath: string | null,
  onOpenFolder: (path: string) => void,
): OpenMenu {
  const entry = (id: CommandId, icon?: IconName) =>
    commandItem(helpers, id, { icon });
  return menuBelow(button, {
    label: "Folders",
    items: [
      ...vaults.map((vault) => ({
        label: vault.name,
        icon: "vault" as const,
        checked: vault.path === vaultPath,
        onSelect: () => onOpenFolder(vault.path),
      })),
      ...(vaults.length > 0 ? ["separator" as const] : []),
      entry("open-folder", "folder-open"),
      entry("close-folder", "x"),
    ],
  });
}

export function buildTabMenu(
  tab: NoteTab,
  tabs: NoteTab[],
  point: { x: number; y: number },
  actions: {
    onClose: (ids: number[]) => void;
    onMoveToNewWindow: (tab: NoteTab) => void;
    onTrash: (path: string, name: string) => void;
    attempt: (action: Promise<void>) => void;
  },
): OpenMenu {
  const others = tabs.filter((other) => other.id !== tab.id);
  return {
    label: `Tab ${withoutExtension(tab.name)}`,
    x: point.x,
    y: point.y,
    items: [
      { label: "Close", onSelect: () => actions.onClose([tab.id]) },
      {
        label: "Close others",
        disabled: others.length === 0,
        onSelect: () => actions.onClose(others.map(({ id }) => id)),
      },
      ...(isTauri()
        ? [
            {
              label: "Move to new window",
              icon: "external-link" as const,
              disabled: others.length === 0,
              onSelect: () => actions.onMoveToNewWindow(tab),
            },
          ]
        : []),
      "separator",
      {
        label: "Copy path",
        icon: "copy",
        disabled: tab.path === null,
        onSelect: () =>
          actions.attempt(navigator.clipboard.writeText(tab.path!)),
      },
      {
        label: REVEAL_LABEL,
        icon: "folder-open",
        disabled: tab.path === null,
        onSelect: () => actions.attempt(revealInFinder(tab.path!)),
      },
      ...(isTauri()
        ? [
            {
              label: "Move to Trash",
              icon: "trash-2" as const,
              disabled: tab.path === null,
              onSelect: () => actions.onTrash(tab.path!, tab.name),
            },
          ]
        : []),
    ],
  };
}

export function buildRowMenu(
  row: TreeRow,
  vaultRoot: string,
  index: VaultIndex,
  point: { x: number; y: number },
  actions: {
    onOpenNewTab: (path: string) => void;
    onCreateInFolder: (folder: string) => void;
    onOpenInObsidian: (path: string) => Promise<void>;
    onTrash: (path: string, name: string) => void;
    attempt: (action: Promise<void>) => void;
  },
): OpenMenu {
  const path = row.note?.path ?? joinPath(vaultRoot, row.key);
  return {
    label: row.name,
    x: point.x,
    y: point.y,
    items: [
      ...(row.note
        ? [
            {
              label: "Open in new tab",
              icon: "plus" as const,
              onSelect: () => actions.onOpenNewTab(path),
            },
            ...(isTauri()
              ? [
                  {
                    label: "Open in new window",
                    icon: "external-link" as const,
                    onSelect: () =>
                      actions.attempt(
                        openNewWindow({ path, vaultPath: vaultRoot }),
                      ),
                  },
                ]
              : []),
          ]
        : [
            {
              label: "New note here",
              icon: "square-pen" as const,
              onSelect: () => actions.onCreateInFolder(path),
            },
          ]),
      ...(row.note?.kind === "note"
        ? [
            {
              label: "Copy link",
              icon: "file-text" as const,
              onSelect: () =>
                actions.attempt(
                  navigator.clipboard.writeText(
                    `[[${linkTextFor(index, row.note!)}]]`,
                  ),
                ),
            },
            {
              label: "Open in Obsidian",
              icon: "external-link" as const,
              onSelect: () => actions.attempt(actions.onOpenInObsidian(path)),
            },
          ]
        : []),
      {
        label: "Copy path",
        icon: "copy",
        onSelect: () => actions.attempt(navigator.clipboard.writeText(path)),
      },
      {
        label: REVEAL_LABEL,
        icon: "folder-open" as const,
        onSelect: () => actions.attempt(revealInFinder(path)),
      },
      ...(row.note && isTauri()
        ? [
            "separator" as const,
            {
              label: "Move to Trash",
              icon: "trash-2" as const,
              onSelect: () => actions.onTrash(path, row.name),
            },
          ]
        : []),
    ],
  };
}
