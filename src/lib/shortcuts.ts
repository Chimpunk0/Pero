import type { ViewMode } from "../types";

/** Commands that change the text at the cursor. */
export const FORMATS = [
  "bold",
  "italic",
  "link",
  "toggle-task",
  "insert-table",
  "insert-page-break",
] as const;
export type FormatId = (typeof FORMATS)[number];

export type CommandId =
  | "new"
  | "new-tab"
  | "new-window"
  | "move-tab-to-new-window"
  | "name-note"
  | "open"
  | "open-folder"
  | "close-folder"
  | "refresh-folder"
  | "switcher"
  | "palette"
  | "save"
  | "save-as"
  | "export-pdf"
  | "close-tab"
  | "reopen-tab"
  | "next-tab"
  | "previous-tab"
  | "back"
  | "forward"
  | "find"
  | "replace"
  | "search"
  | "toggle-reading"
  | "toggle-sidebar"
  | "toggle-outline"
  | "toggle-ribbon"
  | "settings"
  | "about"
  | "close-window"
  | "quit"
  | "clear-recent"
  | "copy-path"
  | "delete-file"
  | "reveal"
  | "open-in-obsidian"
  | FormatId
  | `mode:${ViewMode}`;

/**
 * A hotkey is written like "Mod+Shift+O". "Mod" is ⌘ on a Mac and Ctrl
 * elsewhere. The last part is a letter, a digit, or the browser's name for a
 * physical key, such as "ArrowLeft". An empty text means no hotkey.
 */
export type Hotkeys = Partial<Record<CommandId, string>>;

// These follow Obsidian where Obsidian has a hotkey.
export const DEFAULT_HOTKEYS: Hotkeys = {
  new: "Mod+N",
  "new-tab": "Mod+T",
  "new-window": "Mod+Shift+N",
  "name-note": "F2",
  switcher: "Mod+O",
  palette: "Mod+P",
  open: "Mod+Shift+O",
  "open-folder": "Mod+Alt+Shift+O",
  save: "Mod+S",
  "save-as": "Mod+Shift+S",
  "export-pdf": "Mod+Shift+E",
  "close-tab": "Mod+W",
  "reopen-tab": "Mod+Shift+T",
  "next-tab": "Ctrl+Tab",
  "previous-tab": "Ctrl+Shift+Tab",
  back: "Mod+Alt+ArrowLeft",
  forward: "Mod+Alt+ArrowRight",
  find: "Mod+F",
  replace: "Mod+Alt+F",
  search: "Mod+Shift+F",
  "toggle-reading": "Mod+E",
  "toggle-sidebar": "Mod+Alt+S",
  "toggle-outline": "Mod+Alt+O",
  settings: "Mod+Comma",
  "mode:source": "Mod+1",
  "mode:live": "Mod+2",
  "mode:split": "Mod+3",
  "mode:preview": "Mod+4",
  "mode:pdf": "Mod+5",
  bold: "Mod+B",
  italic: "Mod+I",
  link: "Mod+K",
  "toggle-task": "Mod+L",
};

/** The standard hotkeys together with the user's own choices. */
export function hotkeysWith(changes: Hotkeys): Hotkeys {
  return { ...DEFAULT_HOTKEYS, ...changes };
}

export const isMac = /Mac/.test(navigator.platform);

/** Away from the Mac, Control and "Mod" are the same key. */
const comparable = (hotkey: string) =>
  isMac ? hotkey : hotkey.replace("Ctrl", "Mod");

const MODIFIER_KEYS = ["Meta", "Control", "Alt", "Shift", "CapsLock", "Dead"];

/** The hotkey being pressed, or null while only modifiers are held. */
export function hotkeyFrom(event: KeyboardEvent): string | null {
  const { code, key } = event;
  let name = code;
  if (/^[a-z]$/i.test(key) && !event.altKey) {
    // People remember letters, which move around between keyboard layouts.
    name = key.toUpperCase();
  } else if (/^(Key|Digit)/.test(code)) {
    // Option changes letters on a Mac, and some layouts need Shift for
    // digits, so here the physical key is the better answer.
    name = code.replace(/^(Key|Digit)/, "");
  } else if (key === ",") name = "Comma";
  else if (MODIFIER_KEYS.includes(key) && !/^F\d/.test(code)) return null;
  if (!name) return null;
  return [
    ((isMac && event.metaKey) ||
      (!isMac && (event.ctrlKey || event.metaKey))) &&
      "Mod",
    isMac && event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    name,
  ]
    .filter(Boolean)
    .join("+");
}

export function commandFor(
  event: KeyboardEvent,
  hotkeys: Hotkeys,
): CommandId | null {
  const pressed = hotkeyFrom(event);
  return pressed ? commandUsing(pressed, hotkeys) : null;
}

export function commandUsing(
  hotkey: string,
  hotkeys: Hotkeys,
): CommandId | null {
  const entry = Object.entries(hotkeys).find(
    ([, used]) => used && comparable(used) === hotkey,
  );
  return entry ? (entry[0] as CommandId) : null;
}

/** These two are fixed. Where there is a menu bar, it takes care of them. */
export function windowCommandFor(event: KeyboardEvent): string | null {
  const pressed = hotkeyFrom(event);
  if (pressed === "Mod+Q") return "quit";
  return pressed === "Mod+Shift+W" ? "close" : null;
}

// The system or the text field itself needs these.
const RESERVED = [
  ...["A", "C", "V", "X", "Z", "Y", "H", "M", "Q"].map((key) => `Mod+${key}`),
  "Mod+Shift+Z",
  "Mod+Shift+W",
  "Mod+Alt+H",
];

/** Explains why a hotkey cannot be used, or returns null when it can. */
export function problemWith(hotkey: string): string | null {
  if (RESERVED.includes(hotkey))
    return `${describeHotkey(hotkey)} is needed for something else.`;
  if (/^(Mod|Ctrl)\+/.test(hotkey) || /(^|\+)F\d+$/.test(hotkey)) return null;
  return `Start with ${isMac ? "⌘ or ⌃" : "Ctrl"}, so typing keeps working.`;
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
};

export function describeHotkey(hotkey: string): string {
  const parts = hotkey.split("+");
  const key = parts.pop()!;
  const label = KEY_LABELS[key] ?? key;
  if (!isMac)
    return [
      ...parts.map((part) => (part === "Mod" ? "Ctrl" : part)),
      label,
    ].join("+");
  const has = (name: string, sign: string) =>
    parts.includes(name) ? sign : "";
  return `${has("Ctrl", "⌃")}${has("Alt", "⌥")}${has("Shift", "⇧")}${has("Mod", "⌘")}${label}`;
}

/** The same hotkey in the notation of the native menu. */
export function acceleratorFor(hotkey: string): string {
  const names: Record<string, string> = { Mod: "CmdOrCtrl", Ctrl: "Control" };
  return hotkey
    .split("+")
    .map((part) => names[part] ?? part)
    .join("+");
}
