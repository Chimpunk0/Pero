import { describe, expect, it, vi } from "vitest";

/** Loads the module as if Pero ran on another system. */
async function on(platform: "MacIntel" | "Win32") {
  vi.resetModules();
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  return import("./shortcuts");
}

const press = (key: string, code: string, modifiers: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { key, code, ...modifiers });

describe("hotkeys", () => {
  it("finds the command for a key press", async () => {
    const { commandFor, DEFAULT_HOTKEYS } = await on("MacIntel");
    const find = (event: KeyboardEvent) => commandFor(event, DEFAULT_HOTKEYS);
    expect(find(press("n", "KeyN", { metaKey: true }))).toBe("new");
    expect(find(press("O", "KeyO", { metaKey: true, shiftKey: true }))).toBe(
      "open",
    );
    expect(find(press("Tab", "Tab", { ctrlKey: true }))).toBe("next-tab");
    expect(find(press(",", "Comma", { metaKey: true }))).toBe("settings");
    expect(find(press("n", "KeyN"))).toBeNull();
    expect(find(press("Meta", "MetaLeft", { metaKey: true }))).toBeNull();
  });

  it("follows letters, but physical keys where letters change", async () => {
    const { hotkeyFrom } = await on("MacIntel");
    // Y and Z trade places on Czech and German keyboards.
    expect(hotkeyFrom(press("z", "KeyY", { metaKey: true }))).toBe("Mod+Z");
    // Option turns O into another letter.
    expect(
      hotkeyFrom(press("ø", "KeyO", { metaKey: true, altKey: true })),
    ).toBe("Mod+Alt+O");
    // Czech keyboards need Shift to type digits.
    expect(hotkeyFrom(press("+", "Digit1", { metaKey: true }))).toBe("Mod+1");
  });

  it("treats Ctrl as the main key away from the Mac", async () => {
    const { commandFor, DEFAULT_HOTKEYS, describeHotkey } = await on("Win32");
    const find = (event: KeyboardEvent) => commandFor(event, DEFAULT_HOTKEYS);
    expect(find(press("n", "KeyN", { ctrlKey: true }))).toBe("new");
    expect(find(press("Tab", "Tab", { ctrlKey: true }))).toBe("next-tab");
    expect(describeHotkey("Mod+Alt+O")).toBe("Ctrl+Alt+O");
  });

  it("combines the user's choices with the standard hotkeys", async () => {
    const { commandUsing, hotkeysWith } = await on("MacIntel");
    const hotkeys = hotkeysWith({ new: "", palette: "Mod+J" });
    expect(commandUsing("Mod+N", hotkeys)).toBeNull();
    expect(commandUsing("Mod+J", hotkeys)).toBe("palette");
    expect(commandUsing("Mod+P", hotkeys)).toBeNull();
    expect(commandUsing("Mod+S", hotkeys)).toBe("save");
  });

  it("keeps ordinary typing and system hotkeys free", async () => {
    const { DEFAULT_HOTKEYS, problemWith } = await on("MacIntel");
    expect(problemWith("K")).toContain("⌘");
    expect(problemWith("Shift+K")).toContain("⌘");
    expect(problemWith("Mod+C")).toContain("needed");
    expect(problemWith("Mod+J")).toBeNull();
    expect(problemWith("F5")).toBeNull();
    for (const hotkey of Object.values(DEFAULT_HOTKEYS))
      expect(problemWith(hotkey)).toBeNull();
  });

  it("never gives one standard hotkey to two commands", async () => {
    const { DEFAULT_HOTKEYS } = await on("MacIntel");
    const used = Object.values(DEFAULT_HOTKEYS);
    expect(new Set(used).size).toBe(used.length);
  });

  it("describes hotkeys for people and for the native menu", async () => {
    const { acceleratorFor, describeHotkey } = await on("MacIntel");
    expect(describeHotkey("Mod+Alt+Shift+O")).toBe("⌥⇧⌘O");
    expect(describeHotkey("Mod+Alt+ArrowLeft")).toBe("⌥⌘←");
    expect(acceleratorFor("Mod+Shift+O")).toBe("CmdOrCtrl+Shift+O");
    expect(acceleratorFor("Ctrl+Tab")).toBe("Control+Tab");
  });
});
