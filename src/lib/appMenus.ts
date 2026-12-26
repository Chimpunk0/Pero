import { getCurrentWindow } from "@tauri-apps/api/window";
import { menuBelow, type MenuItem, type OpenMenu } from "../components/Menu";
import type { NotePaneHandle } from "../components/NotePane";
import type { SettingsSection } from "../components/SettingsDialog";
import type { TopMenu } from "../components/WindowBar";
import type { IconName } from "./icons";
import { folderOf, joinPath, withoutExtension } from "./paths";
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
import type { KnownVault, RecentFile, ViewMode } from "../types";

export const VIEW_MODES: [ViewMode, IconName, string][] = [
  ["source", "code-xml", "Source"],
  ["live", "pen-line", "Live"],
  ["split", "columns-2", "Split"],
  ["preview", "book-open", "Preview"],
];

export const FORMAT_NAMES: Record<FormatId, string> = {
  bold: "Bold",
  italic: "Italic",
  link: "Insert link",
  "toggle-task": "Toggle checkbox",
  "insert-table": "Insert table",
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

export function runEditorEdit(
  action: "undo" | "redo" | "cut" | "copy" | "paste" | "select-all",
  pane: NotePaneHandle | undefined,
) {
  const focused = document.activeElement;
  const isField =
    focused instanceof HTMLInputElement ||
    focused instanceof HTMLTextAreaElement;
  if (action === "cut" || action === "copy") {
    if (!isField) pane?.focus();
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
          pane?.paste(text);
        }
      })
      .catch(() => {
        if (!isField) pane?.focus();
        document.execCommand("paste");
      });
    return;
  }
  if (isField) {
    if (action === "select-all") focused.select();
    else document.execCommand(action);
  } else {
    pane?.edit(action);
  }
}

export function buildWindowMenus(
  helpers: MenuHelpers,
  options: {
    mode: ViewMode;
    ribbonOpen: boolean;
    blocked: boolean;
    nothingToSave: boolean;
    recentFiles: RecentFile[];
    visitRecent: (path: string) => void;
    runEdit: (
      action: "undo" | "redo" | "cut" | "copy" | "paste" | "select-all",
    ) => void;
    openSettings: (section: SettingsSection) => void;
  },
): TopMenu[] {
  const { blocked, nothingToSave, mode, recentFiles } = options;
  const barEntry = (
    id: CommandId,
    label: string,
    extra?: Partial<MenuItem>,
  ): MenuItem =>
    commandItem(helpers, id, { label, blocked, nothingToSave, ...extra });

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
            onSelect: () => options.visitRecent(file.path),
          };
        })),
    "separator",
    {
      label: "Clear Recent Notes",
      disabled: blocked || recentFiles.length === 0,
      onSelect: () => helpers.run("clear-recent"),
    },
  ];

  return [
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
        barEntry("reopen-tab", "Reopen Closed Tab"),
        {
          label: "Close Window",
          shortcut: "Ctrl+Shift+W",
          disabled: blocked,
          onSelect: () => helpers.run("close"),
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
          onSelect: () => options.runEdit("undo"),
        },
        {
          label: "Redo",
          shortcut: "Ctrl+Y",
          onSelect: () => options.runEdit("redo"),
        },
        "separator",
        {
          label: "Cut",
          shortcut: "Ctrl+X",
          onSelect: () => options.runEdit("cut"),
        },
        {
          label: "Copy",
          shortcut: "Ctrl+C",
          onSelect: () => options.runEdit("copy"),
        },
        {
          label: "Paste",
          shortcut: "Ctrl+V",
          onSelect: () => options.runEdit("paste"),
        },
        {
          label: "Select All",
          shortcut: "Ctrl+A",
          onSelect: () => options.runEdit("select-all"),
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
        barEntry("mode:preview", "Preview", { checked: mode === "preview" }),
        barEntry("toggle-reading", "Toggle Reading View"),
        "separator",
        barEntry("toggle-sidebar", "Toggle Sidebar"),
        barEntry("toggle-outline", "Toggle Outline"),
        barEntry("toggle-ribbon", "Show Ribbon", {
          checked: options.ribbonOpen,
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
          onSelect: () => helpers.attempt(getCurrentWindow().minimize()),
        },
        {
          label: "Maximize",
          onSelect: () => helpers.attempt(getCurrentWindow().toggleMaximize()),
        },
      ],
    },
    {
      id: "help",
      label: "Help",
      items: [
        {
          label: "About Pero",
          onSelect: () => options.openSettings("About"),
        },
        {
          label: "Quit Pero",
          shortcut: "Ctrl+Q",
          disabled: blocked,
          onSelect: () => helpers.run("quit"),
        },
      ],
    },
  ];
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
      ...(active.path === null ? [entry("name-note", "pencil")] : []),
      "separator",
      ...(activeIsNote ? [entry("insert-table", "table")] : []),
      entry("find", "search"),
      entry("replace"),
      "separator",
      ...(activeIsNote ? [entry("open-in-obsidian", "external-link")] : []),
      entry("copy-path", "copy"),
      entry("reveal", "folder-open"),
      // Without a menu bar, the mouse needs another way to everything else.
      ...(hasBareWindow()
        ? [
            "separator" as const,
            entry("open", "file-input"),
            entry("new-window", "external-link"),
            entry("palette", "terminal"),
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
    ],
  };
}
