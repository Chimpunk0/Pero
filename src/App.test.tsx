// @ts-expect-error -- Node.js is only available in tests.
import { readFileSync } from "node:fs";
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import "@testing-library/jest-dom/vitest";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { DEFAULT_PREFERENCES } from "./lib/preferences";
import { FORMATS } from "./lib/shortcuts";
import type { NoteContext } from "./lib/noteContext";
import * as platform from "./lib/platform";
import type { TextDocument, Preferences, RecoveryDraft } from "./types";

const native = vi.hoisted(() => ({
  onClose: null as
    null | ((event: { preventDefault: () => void }) => Promise<void>),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  close: vi.fn().mockResolvedValue(undefined),
  destroy: vi.fn().mockResolvedValue(undefined),
  minimize: vi.fn().mockResolvedValue(undefined),
  onResized: null as null | (() => void),
  maximized: false,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name, handler) => {
    native.listeners.set(name, handler);
    return Promise.resolve(() => native.listeners.delete(name));
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: "main",
    listen: vi.fn((name, handler) => {
      native.listeners.set(name, handler);
      return Promise.resolve(() => native.listeners.delete(name));
    }),
    setTitle: vi.fn().mockResolvedValue(undefined),
    close: native.close,
    destroy: native.destroy,
    minimize: native.minimize,
    toggleMaximize: async () => {
      native.maximized = !native.maximized;
      native.onResized?.();
    },
    isMaximized: async () => native.maximized,
    onResized: async (handler: () => void) => {
      native.onResized = handler;
      return () => (native.onResized = null);
    },
    onCloseRequested: vi.fn((handler) => {
      // Like Tauri, close the window unless the handler prevents it.
      native.onClose = async (event) => {
        let prevented = false;
        await handler({
          preventDefault() {
            prevented = true;
            event.preventDefault();
          },
        });
        if (!prevented) await native.destroy();
      };
      return Promise.resolve(() => {
        native.onClose = null;
      });
    }),
  }),
}));

const format = vi.hoisted(() => vi.fn());
const revealLine = vi.hoisted(() => vi.fn());
const editorRenders = vi.hoisted(() => new Map<string, number>());

// Like the real editor, this one owns its text after it has started. Changes
// from outside only arrive through `setText`.
vi.mock("./components/MarkdownEditor", () => ({
  MarkdownEditor: forwardRef<
    unknown,
    {
      value: string;
      onChange: (value: string) => void;
      title?: string;
      onRename?: (title: string) => void;
    }
  >(function MockEditor({ value, onChange, title, onRename }, ref) {
    const [text, setText] = useState(value);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const key = title ?? value;
    editorRenders.set(key, (editorRenders.get(key) ?? 0) + 1);
    useImperativeHandle(ref, () => ({
      focus: () => textareaRef.current?.focus(),
      find: () => undefined,
      revealLine,
      focusTitle: () => true,
      format,
      edit: () => undefined,
      paste: () => undefined,
      setText,
    }));
    return (
      <>
        {onRename && (
          <input
            aria-label="Note name"
            value={title ?? ""}
            onChange={(event) => onRename(event.currentTarget.value)}
          />
        )}
        <textarea
          ref={textareaRef}
          aria-label="Markdown source editor"
          value={text}
          onChange={(event) => {
            setText(event.currentTarget.value);
            onChange(event.currentTarget.value);
          }}
        />
      </>
    );
  }),
}));

// Shows the plain text. A click follows the first [[link]] in it.
vi.mock("./components/MarkdownPreview", () => ({
  MarkdownPreview: forwardRef<
    unknown,
    { content: string; context?: NoteContext }
  >(function MockPreview({ content, context }, _ref) {
    const link = /\[\[(.+?)\]\]/.exec(content)?.[1];
    return (
      <div
        aria-label="Markdown preview"
        onClick={() => link && context?.openLink(link, false)}
      >
        {content}
      </div>
    );
  }),
}));

vi.mock("./lib/platform", async () => {
  const actual =
    await vi.importActual<typeof import("./lib/platform")>("./lib/platform");
  return {
    ...actual,
    isTauri: vi.fn(() => false),
    isSecondaryWindow: vi.fn(() => false),
    hasBareWindow: vi.fn(() => false),
    syncNativeMenu: vi.fn().mockResolvedValue(undefined),
    loadPreferences: vi.fn(),
    loadRecovery: vi.fn(),
    persistRecovery: vi.fn(),
    persistPreferences: vi.fn(),
    chooseFile: vi.fn(),
    chooseFolder: vi.fn(),
    chooseSavePath: vi.fn(),
    readTextFile: vi.fn(),
    writeTextFile: vi.fn(),
    trashFile: vi.fn(),
    listVault: vi.fn(),
    searchVault: vi.fn(),
    findVaultRoot: vi.fn(),
    listObsidianVaults: vi.fn(),
    takeOpenedPaths: vi.fn(),
    takeWindowHandoff: vi.fn(),
    openNewWindow: vi.fn(),
    quitApp: vi.fn(),
    openInObsidian: vi.fn(),
    glassAtStart: vi.fn(),
    appVersion: vi.fn().mockResolvedValue("1.2.3"),
    setGlass: vi.fn(),
  };
});

/** Files on the pretend disk. Writing changes them, like the Rust side. */
let disk: Record<string, string>;

function documentAt(path: string): TextDocument {
  if (!(path in disk)) throw new Error("The file was not found.");
  const contents = disk[path];
  return {
    path,
    name: path.split("/").pop()!,
    contents,
    revision: `revision of ${contents}`,
  };
}

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  editorRenders.clear();
  native.listeners.clear();
  native.close.mockResolvedValue(undefined);
  native.destroy.mockResolvedValue(undefined);
  disk = {};
  native.maximized = false;
  vi.mocked(platform.isTauri).mockReturnValue(false);
  vi.mocked(platform.isSecondaryWindow).mockReturnValue(false);
  vi.mocked(platform.hasBareWindow).mockReturnValue(false);
  vi.mocked(platform.loadRecovery).mockResolvedValue([]);
  vi.mocked(platform.persistRecovery).mockResolvedValue();
  vi.mocked(platform.loadPreferences).mockResolvedValue(DEFAULT_PREFERENCES);
  vi.mocked(platform.persistPreferences).mockResolvedValue();
  vi.mocked(platform.chooseFile).mockResolvedValue(null);
  vi.mocked(platform.chooseFolder).mockResolvedValue(null);
  vi.mocked(platform.chooseSavePath).mockResolvedValue(null);
  vi.mocked(platform.findVaultRoot).mockResolvedValue(null);
  vi.mocked(platform.listObsidianVaults).mockResolvedValue([]);
  vi.mocked(platform.takeOpenedPaths).mockResolvedValue([]);
  vi.mocked(platform.takeWindowHandoff).mockResolvedValue(null);
  vi.mocked(platform.openNewWindow).mockResolvedValue();
  vi.mocked(platform.quitApp).mockImplementation(() => native.close());
  vi.mocked(platform.openInObsidian).mockResolvedValue();
  vi.mocked(platform.glassAtStart).mockReturnValue(null);
  vi.mocked(platform.setGlass).mockResolvedValue();
  vi.mocked(platform.readTextFile).mockImplementation(async (path) =>
    documentAt(path),
  );
  vi.mocked(platform.writeTextFile).mockImplementation(
    async (path, contents, expected, current) => {
      // The same promise Rust makes: never replace a version nobody has seen.
      if (path === current && path in disk) {
        if (documentAt(path).revision !== expected)
          throw new Error("The file changed on disk after you opened it.");
      }
      disk[path] = contents;
      return documentAt(path);
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

async function renderReady(preferences: Partial<Preferences> = {}) {
  vi.mocked(platform.loadPreferences).mockResolvedValue({
    ...DEFAULT_PREFERENCES,
    ...preferences,
  });
  const result = render(<App />);
  await waitFor(() =>
    expect(result.container.querySelector(".workspace")).not.toHaveAttribute(
      "inert",
    ),
  );
  // Let the notes from the last session arrive.
  await act(async () => {});
  return result;
}

/** Hidden tabs keep their editors, so look only at the visible one. */
const editor = () =>
  document.querySelector<HTMLTextAreaElement>(
    ".note-pane:not([hidden]) textarea",
  )!;
const type = (value: string) =>
  fireEvent.change(editor(), { target: { value } });
const tabs = () =>
  screen
    .getAllByRole("tab")
    .filter((tab) => tab.classList.contains("tab-name"))
    .map((tab) => tab.textContent);
const showTab = (label: string) =>
  fireEvent.click(
    screen
      .getAllByRole("tab")
      .find((candidate) => candidate.textContent === label)!,
  );
const press = (key: string, more: KeyboardEventInit = {}) =>
  fireEvent.keyDown(window, { key, metaKey: true, ...more });
const answer = (name: string) =>
  within(screen.getByRole("alertdialog")).getByRole("button", { name });
const chooseMenu = (payload: string) =>
  act(async () => native.listeners.get("menu-action")?.({ payload }));

async function openFile(path: string) {
  vi.mocked(platform.chooseFile).mockResolvedValueOnce(path);
  press("O", { shiftKey: true });
  await waitFor(() => expect(editor()).toHaveValue(disk[path]));
}

describe("document lifecycle", () => {
  it("keeps unsaved text in its own tab when a new note is started", async () => {
    await renderReady();
    type("draft");
    press("n");
    expect(tabs()).toEqual(["Untitled (unsaved changes)", "Untitled"]);
    expect(editor()).toHaveValue("");
    showTab("Untitled (unsaved changes)");
    expect(editor()).toHaveValue("draft");
    expect(screen.getByText("Edited")).toBeTruthy();
  });

  it("keeps unsaved text when Save As is cancelled", async () => {
    await renderReady();
    type("still here");
    press("s");
    await waitFor(() => expect(platform.chooseSavePath).toHaveBeenCalledOnce());
    expect(editor()).toHaveValue("still here");
    expect(platform.writeTextFile).not.toHaveBeenCalled();
  });

  it("opens a selected Markdown file in place of the untouched new note", async () => {
    disk["/me/notes/opened.md"] = "# Opened";
    await renderReady();
    await openFile("/me/notes/opened.md");
    expect(tabs()).toEqual(["opened"]);
    const title = document.querySelector(".view-title")!;
    expect(title).toHaveAttribute("title", "/me/notes/opened.md");
    expect(title).toHaveTextContent("me / notes / opened");
    expect(document.title).toBe("opened — Pero");
  });

  it("never replaces unsaved text when another file is opened", async () => {
    disk["/notes/other.md"] = "other text";
    await renderReady();
    type("draft");
    await openFile("/notes/other.md");
    expect(tabs()).toEqual(["Untitled (unsaved changes)", "other"]);
    showTab("Untitled (unsaved changes)");
    expect(editor()).toHaveValue("draft");
  });

  it("shows a file that is already open instead of opening it twice", async () => {
    Object.assign(disk, { "/a.md": "text a", "/b.md": "text b" });
    await renderReady();
    await openFile("/a.md");
    type("text a, edited");
    await openFile("/b.md");
    vi.mocked(platform.chooseFile).mockResolvedValueOnce("/a.md");
    press("O", { shiftKey: true });
    await waitFor(() => expect(editor()).toHaveValue("text a, edited"));
    expect(tabs()).toEqual(["a (unsaved changes)", "b"]);
  });

  it("reports a file that cannot be opened and forgets it", async () => {
    await renderReady({
      recentFiles: [{ path: "/gone.md", name: "gone.md", openedAt: 1 }],
    });
    fireEvent.click(screen.getByRole("button", { name: /gone/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not found");
    expect(screen.queryByRole("button", { name: /gone/ })).toBeNull();
    expect(editor()).toHaveValue("");
  });

  it("starts a new note in the folder that is open", async () => {
    vi.mocked(platform.listVault).mockResolvedValue({
      root: "/vault",
      name: "vault",
      files: [],
      truncated: false,
    });
    await renderReady({ vaultPath: "/vault" });
    await screen.findByRole("button", { name: "vault" });
    press("n");
    type("idea");
    press("s");
    await waitFor(() =>
      expect(platform.chooseSavePath).toHaveBeenCalledWith(
        "Untitled.md",
        "/vault",
      ),
    );
  });
});

describe("closing tabs", () => {
  it("closes a saved note without questions and leaves an empty note", async () => {
    disk["/a.md"] = "text a";
    await renderReady();
    await openFile("/a.md");
    press("w");
    await waitFor(() => expect(tabs()).toEqual(["Untitled"]));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before closing unsaved text, and Cancel or Escape keeps it", async () => {
    await renderReady();
    type("draft");
    press("w");
    await waitFor(() => expect(answer("Cancel")).toHaveFocus());
    await act(async () => fireEvent.click(answer("Cancel")));
    expect(editor()).toHaveValue("draft");

    press("w");
    await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editor()).toHaveValue("draft");
  });

  it("closes unsaved text after an explicit Discard, without writing it", async () => {
    disk["/a.md"] = "text a";
    await renderReady();
    await openFile("/a.md");
    type("unwanted");
    press("w");
    await screen.findByRole("alertdialog");
    await act(async () => fireEvent.click(answer("Discard")));
    expect(tabs()).toEqual(["Untitled"]);
    expect(disk["/a.md"]).toBe("text a");
  });

  it("saves before closing when asked to", async () => {
    disk["/a.md"] = "text a";
    await renderReady();
    await openFile("/a.md");
    type("better");
    press("w");
    await screen.findByRole("alertdialog");
    await act(async () => fireEvent.click(answer("Save")));
    await waitFor(() => expect(tabs()).toEqual(["Untitled"]));
    expect(disk["/a.md"]).toBe("better");
  });

  it("keeps the tab open when saving did not work", async () => {
    disk["/a.md"] = "text a";
    await renderReady();
    await openFile("/a.md");
    type("precious");
    vi.mocked(platform.writeTextFile).mockRejectedValue("Disk is full.");
    press("w");
    await screen.findByRole("alertdialog");
    await act(async () => fireEvent.click(answer("Save")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Disk is full.");
    expect(tabs()).toEqual(["a (unsaved changes)"]);
    expect(editor()).toHaveValue("precious");
  });
  it("reopens a closed saved tab with Shift+Mod+T", async () => {
    Object.assign(disk, { "/a.md": "alpha", "/b.md": "beta" });
    await renderReady({ openFiles: ["/a.md", "/b.md"], activeFile: "/b.md" });
    await waitFor(() => expect(tabs()).toEqual(["a", "b"]));
    press("w");
    await waitFor(() => expect(tabs()).toEqual(["a"]));
    press("T", { shiftKey: true });
    await waitFor(() => expect(tabs()).toEqual(["a", "b"]));
    expect(editor()).toHaveValue("beta");
  });
});

describe("keyboard shortcuts", () => {
  it("switches modes by physical digit key on localized keyboards", async () => {
    await renderReady();
    const shortcuts = [
      ["Digit1", "+", "Source"],
      ["Digit2", "ľ", "Live"],
      ["Digit3", "š", "Split"],
      ["Digit4", "č", "Preview"],
    ] as const;

    for (const [code, key, mode] of shortcuts) {
      fireEvent.keyDown(window, { code, key, metaKey: true });
      expect(
        screen.getByRole("button", { name: `View mode: ${mode}` }),
      ).toBeTruthy();
    }
  });

  it("opens the quick switcher with the keyboard and finds a note in it", async () => {
    disk["/notes/Garden plan.md"] = "tomatoes";
    const user = userEvent.setup();
    await renderReady({
      recentFiles: [
        { path: "/notes/Garden plan.md", name: "Garden plan.md", openedAt: 2 },
        { path: "/notes/Taxes.md", name: "Taxes.md", openedAt: 1 },
      ],
    });
    press("o");
    await user.keyboard("gp{Enter}");
    await waitFor(() => expect(editor()).toHaveValue("tomatoes"));
    expect(screen.queryByRole("dialog", { name: "Quick switcher" })).toBeNull();
  });
});

describe("editor controls", () => {
  it("chooses a view from the menu and restores focus", async () => {
    const user = userEvent.setup();
    await renderReady();
    await user.click(screen.getByRole("button", { name: "View mode: Live" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Split/ }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      screen.getByRole("button", { name: "View mode: Split" }),
    ).toHaveFocus();
  });

  it("changes and persists appearance from settings", async () => {
    const user = userEvent.setup();
    await renderReady();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("tab", { name: "Appearance" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Dark theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    await waitFor(() =>
      expect(platform.persistPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({ theme: "dark" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Close settings" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("applies saved sizes and persists changes", async () => {
    const { container } = await renderReady({
      fontSize: 18,
      writingWidth: 900,
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("slider", { name: /Text size/ })).toHaveValue("18");
    fireEvent.change(screen.getByRole("slider", { name: /Text size/ }), {
      target: { value: "20" },
    });
    fireEvent.change(screen.getByRole("slider", { name: /Writing width/ }), {
      target: { value: "1000" },
    });
    expect(container.querySelector("main")).toHaveStyle({
      "--writing-font-size": "20px",
      "--writing-width": "1000px",
    });
    await waitFor(() =>
      expect(platform.persistPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({ fontSize: 20, writingWidth: 1000 }),
      ),
    );
  });

  it("saves the sidebar width in whole pixels and cancels cleanly", async () => {
    const { container } = await renderReady({ sidebarWidth: 270 });
    const handle = container.querySelector<HTMLElement>(".resize-handle")!;
    // The test browser has no pointer capture.
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { clientX: 270 });
    fireEvent.pointerMove(handle, { clientX: 310 });
    fireEvent.pointerCancel(handle);
    expect(container.querySelector("main")).toHaveStyle({
      "--sidebar-width": "270px",
    });

    // The mouse can stop between two pixels, but Rust only takes whole ones.
    fireEvent.pointerDown(handle, { clientX: 270 });
    fireEvent.pointerMove(handle, { clientX: 280.265625 });
    expect(container.querySelector("main")).toHaveStyle({
      "--sidebar-width": "280px",
    });
    fireEvent.pointerUp(handle, { clientX: 280.265625 });
    await waitFor(() =>
      expect(platform.persistPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({ sidebarWidth: 280 }),
      ),
    );
  });
});

it("shows the version in the settings", async () => {
  await renderReady();
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("tab", { name: "About" }));
  expect(await screen.findByText("Version 1.2.3")).toBeTruthy();
});

describe("native menu", () => {
  it("closes Settings before handling native Quit", async () => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    const user = userEvent.setup();
    await renderReady();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await chooseMenu("quit");
    expect(native.close).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("publishes the selected mode and save availability", async () => {
    await renderReady();
    type("draft");
    fireEvent.keyDown(window, { key: "3", code: "Digit3", metaKey: true });
    await waitFor(() =>
      expect(platform.syncNativeMenu).toHaveBeenLastCalledWith(
        [],
        expect.objectContaining({
          mode: "split",
          blocked: false,
          ribbonOpen: false,
        }),
      ),
    );
    const state = () => vi.mocked(platform.syncNativeMenu).mock.lastCall![1];
    expect(state().disabled).not.toContain("save");
    expect(state().disabled).not.toContain("name-note");
    expect(state().disabled).toContain("search");
    expect(state().hotkeys.new).toBe("CmdOrCtrl+N");
  });

  it("runs a command once when a key press also arrives through the menu", async () => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    await renderReady();
    press("s", { code: "KeyS", altKey: true });
    await chooseMenu("toggle-sidebar");
    expect(document.querySelector(".sidebar")).toBeNull();
  });

  it("offers every command of the menu bar", () => {
    const menu = readFileSync("src-tauri/src/menu.rs", "utf8");
    const ids = [...menu.matchAll(/(?:item|check)\(\s*"([^"]+)"/g)].map(
      ([, id]) => id,
    );
    expect(ids).toContain("switcher");
    expect(new Set(ids).size).toBeGreaterThan(20);
    const app = readFileSync("src/App.tsx", "utf8");
    for (const id of ids.filter((id) => !/^mode:/.test(id)))
      expect(app + FORMATS.map((format) => `id: "${format}"`)).toContain(
        `id: "${id}"`,
      );
  });
});

describe("a window without title bar and menu bar", () => {
  const button = (name: string) => screen.getByRole("button", { name });
  beforeEach(() => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    vi.mocked(platform.hasBareWindow).mockReturnValue(true);
  });

  it("has its own window buttons", async () => {
    await renderReady();
    fireEvent.click(button("Minimize"));
    expect(native.minimize).toHaveBeenCalledOnce();
    fireEvent.click(button("Maximize"));
    await waitFor(() => expect(button("Restore")).toBeVisible());
    fireEvent.click(button("Close"));
    expect(native.close).toHaveBeenCalledOnce();
  });

  it("leaves the buttons to the system elsewhere", async () => {
    vi.mocked(platform.hasBareWindow).mockReturnValue(false);
    await renderReady();
    expect(screen.queryByRole("button", { name: "Minimize" })).toBeNull();
    press("q");
    expect(native.close).not.toHaveBeenCalled();
  });

  it.each([
    ["q", {}],
    ["W", { shiftKey: true }],
  ] as const)(
    "handles window close hotkey in bare window: %s",
    async (key, more) => {
      vi.mocked(platform.hasBareWindow).mockReturnValue(true);
      await renderReady();
      press(key, more);
      expect(native.close).toHaveBeenCalledOnce();
    },
  );

  it("offers the other commands in the menu with the three dots", async () => {
    await renderReady();
    fireEvent.click(button("More actions"));
    fireEvent.click(screen.getByRole("menuitem", { name: /command palette/i }));
    expect(
      screen.getByRole("dialog", { name: "Command palette" }),
    ).toBeTruthy();
  });

  it("exposes About, Close window, and Quit in the command palette", async () => {
    const user = userEvent.setup();
    await renderReady();
    press("p");
    await user.click(screen.getByRole("option", { name: "About Pero" }));
    expect(screen.getByRole("tab", { name: "About" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(button("Close settings"));

    press("p");
    await user.click(screen.getByRole("option", { name: "Close window" }));
    expect(native.close).toHaveBeenCalledOnce();
  });
});

describe("file safety regressions", () => {
  it("keeps edits typed while another file is being read", async () => {
    let finish!: (value: TextDocument) => void;
    vi.mocked(platform.chooseFile).mockResolvedValue("/notes/other.md");
    vi.mocked(platform.readTextFile).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await renderReady();
    press("O", { shiftKey: true });
    await waitFor(() => expect(platform.readTextFile).toHaveBeenCalledOnce());
    type("new draft");
    await act(async () =>
      finish({
        path: "/notes/other.md",
        name: "other.md",
        contents: "other text",
        revision: "hash",
      }),
    );
    expect(tabs()).toEqual(["Untitled (unsaved changes)", "other"]);
    showTab("Untitled (unsaved changes)");
    expect(editor()).toHaveValue("new draft");
  });

  it("keeps revision protection when Save As selects the current path", async () => {
    disk["/notes/current.md"] = "original";
    vi.mocked(platform.chooseSavePath).mockResolvedValue("/notes/current.md");
    await renderReady();
    await openFile("/notes/current.md");
    type("edit");
    press("s", { shiftKey: true });
    await waitFor(() =>
      expect(platform.writeTextFile).toHaveBeenCalledWith(
        "/notes/current.md",
        "edit",
        "revision of original",
        "/notes/current.md",
      ),
    );
  });

  it("keeps edits typed during a save marked as unsaved", async () => {
    disk["/a.md"] = "one";
    await renderReady();
    await openFile("/a.md");
    let finish!: () => void;
    vi.mocked(platform.writeTextFile).mockImplementation(
      (path, contents) =>
        new Promise((resolve) => {
          finish = () => {
            disk[path] = contents;
            resolve(documentAt(path));
          };
        }),
    );
    type("two");
    press("s");
    await waitFor(() => expect(platform.writeTextFile).toHaveBeenCalledOnce());
    type("two and three");
    await act(async () => finish());
    expect(editor()).toHaveValue("two and three");
    expect(screen.getByText("Edited")).toBeTruthy();
  });
});

describe("automatic saving", () => {
  const later = () => act(() => vi.advanceTimersByTimeAsync(2000));

  it("is off until the user turns it on", async () => {
    disk["/a.md"] = "one";
    await renderReady();
    await openFile("/a.md");
    vi.useFakeTimers();
    type("two");
    await later();
    expect(platform.writeTextFile).not.toHaveBeenCalled();
  });

  it("saves notes with a file, and leaves new notes for the user to place", async () => {
    disk["/a.md"] = "one";
    await renderReady({ autoSave: true });
    await openFile("/a.md");
    vi.useFakeTimers();
    type("two");
    press("n");
    type("no file yet");
    await later();
    expect(disk).toEqual({ "/a.md": "two" });
    expect(platform.writeTextFile).toHaveBeenCalledOnce();
    expect(platform.chooseSavePath).not.toHaveBeenCalled();
    expect(tabs()).toEqual(["a", "Untitled (unsaved changes)"]);
  });

  it("leaves the original alone while Save As is open", async () => {
    disk["/a.md"] = "one";
    await renderReady({ autoSave: true });
    await openFile("/a.md");
    let choose = (_path: string | null) => {};
    vi.mocked(platform.chooseSavePath).mockImplementationOnce(
      () => new Promise((resolve) => (choose = resolve)),
    );
    vi.useFakeTimers();
    type("only for the copy");
    press("s", { shiftKey: true });
    await later();
    expect(disk["/a.md"]).toBe("one");
    await act(async () => choose("/copy.md"));
    await later();
    expect(disk).toEqual({ "/a.md": "one", "/copy.md": "only for the copy" });
  });

  it("stops at a conflict and never overwrites the other version", async () => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    disk["/a.md"] = "one";
    await renderReady({ autoSave: true, openFiles: ["/a.md"] });
    await waitFor(() => expect(editor()).toHaveValue("one"));
    vi.useFakeTimers();
    type("mine");
    disk["/a.md"] = "theirs";
    await later();
    await later();
    expect(disk["/a.md"]).toBe("theirs");
    expect(editor()).toHaveValue("mine");
    expect(
      screen.getByRole("region", { name: "File changed on disk" }),
    ).toBeTruthy();
    expect(
      vi.mocked(platform.writeTextFile).mock.calls.length,
    ).toBeLessThanOrEqual(1);
  });
});

describe("recovery", () => {
  const draft: RecoveryDraft = {
    path: "/note.md",
    name: "note.md",
    content: "recovered text",
    savedContent: "old text",
    revision: "old-hash",
    lineSeparator: "\n",
  };

  it("offers the draft before allowing file actions and restores it without writing the note", async () => {
    vi.mocked(platform.loadRecovery).mockResolvedValue([draft]);
    render(<App />);
    const restore = await screen.findByRole("button", {
      name: "Restore draft",
    });
    press("n");
    expect(tabs()).toEqual(["Untitled"]);
    expect(platform.persistRecovery).not.toHaveBeenCalled();
    fireEvent.click(restore);
    expect(editor()).toHaveValue("recovered text");
    expect(screen.getByText("Edited")).toBeTruthy();
    expect(platform.writeTextFile).not.toHaveBeenCalled();
    fireEvent(window, new Event("blur"));
    await waitFor(() =>
      expect(platform.persistRecovery).toHaveBeenCalledWith([draft]),
    );
  });

  it("restores several notes, each in its own tab", async () => {
    vi.mocked(platform.loadRecovery).mockResolvedValue([
      draft,
      { ...draft, path: null, name: "Untitled.md", content: "loose idea" },
    ]);
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore draft" }),
    );
    expect(tabs()).toEqual([
      "note (unsaved changes)",
      "Untitled (unsaved changes)",
    ]);
    expect(editor()).toHaveValue("loose idea");
  });

  it("does not let last session's files replace a restored draft", async () => {
    disk["/note.md"] = "old text";
    vi.mocked(platform.loadPreferences).mockResolvedValue({
      ...DEFAULT_PREFERENCES,
      openFiles: ["/note.md"],
      activeFile: "/note.md",
    });
    vi.mocked(platform.loadRecovery).mockResolvedValue([draft]);
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore draft" }),
    );
    await act(async () => {});
    expect(tabs()).toEqual(["note (unsaved changes)"]);
    expect(editor()).toHaveValue("recovered text");
  });

  it("keeps showing the restored draft while other files come back", async () => {
    disk["/other.md"] = "other text";
    vi.mocked(platform.loadPreferences).mockResolvedValue({
      ...DEFAULT_PREFERENCES,
      openFiles: ["/other.md"],
      activeFile: "/other.md",
    });
    vi.mocked(platform.loadRecovery).mockResolvedValue([draft]);
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore draft" }),
    );
    await waitFor(() => expect(tabs()).toHaveLength(2));
    expect(editor()).toHaveValue("recovered text");
  });

  it("keeps the offered draft when the window closes before a decision", async () => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    vi.mocked(platform.loadRecovery).mockResolvedValue([draft]);
    render(<App />);
    await screen.findByRole("button", { name: "Restore draft" });
    const preventDefault = vi.fn();
    await act(async () => native.onClose!({ preventDefault }));
    expect(preventDefault).not.toHaveBeenCalled();
    expect(native.destroy).toHaveBeenCalledOnce();
    expect(platform.persistRecovery).not.toHaveBeenCalled();
    expect(platform.writeTextFile).not.toHaveBeenCalled();
  });

  it("discards only the recovery copy", async () => {
    vi.mocked(platform.loadRecovery).mockResolvedValue([draft]);
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Discard draft" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Recover unsaved note" }),
      ).toBeNull(),
    );
    expect(platform.persistRecovery).toHaveBeenCalledWith([]);
    expect(platform.writeTextFile).not.toHaveBeenCalled();
    expect(editor()).toHaveValue("");
  });

  it("never writes drafts over a recovery file it could not read", async () => {
    vi.mocked(platform.loadRecovery).mockRejectedValue(
      new Error("The recovery draft is damaged."),
    );
    await renderReady();
    expect(screen.getByRole("alert")).toHaveTextContent("damaged");
    type("new text");
    fireEvent(window, new Event("blur"));
    await act(async () => {});
    expect(platform.persistRecovery).not.toHaveBeenCalled();
  });

  it("writes the latest drafts of all tabs and clears them after saving", async () => {
    vi.mocked(platform.chooseSavePath).mockResolvedValue("/saved.md");
    await renderReady();
    type("first");
    press("n");
    type("second");
    await waitFor(() =>
      expect(platform.persistRecovery).toHaveBeenLastCalledWith([
        expect.objectContaining({ content: "first" }),
        expect.objectContaining({ content: "second" }),
      ]),
    );
    press("s");
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
    await waitFor(() =>
      expect(platform.persistRecovery).toHaveBeenLastCalledWith([
        expect.objectContaining({ content: "first" }),
      ]),
    );
  });

  it("does not write an empty recovery file from a clean window", async () => {
    await renderReady();
    fireEvent(window, new Event("blur"));
    await act(async () => {});
    expect(platform.persistRecovery).not.toHaveBeenCalled();
  });
});

describe("closing the window", () => {
  beforeEach(() => vi.mocked(platform.isTauri).mockReturnValue(true));

  /** Starts closing. The result settles once every question is answered. */
  function closeWindow() {
    let closing!: Promise<void>;
    act(() => {
      closing = native.onClose!({ preventDefault: vi.fn() });
    });
    return async () => {
      await act(async () => {
        await closing;
      });
    };
  }

  it("clears recovery before a confirmed close", async () => {
    await renderReady();
    type("draft");
    const closed = closeWindow();
    await screen.findByRole("alertdialog");
    fireEvent.click(answer("Discard"));
    await closed();
    expect(platform.persistRecovery).toHaveBeenLastCalledWith([]);
    expect(native.destroy).toHaveBeenCalledOnce();
  });

  it("closes at once when everything is saved, and is allowed to", async () => {
    disk["/a.md"] = "text a";
    await renderReady({ openFiles: ["/a.md"] });
    await closeWindow()();
    expect(native.destroy).toHaveBeenCalledOnce();
    // Tauri refuses this call without a permission, which mocks cannot show.
    const capabilities: string = readFileSync(
      "src-tauri/capabilities/default.json",
      "utf8",
    );
    expect(capabilities).toContain('"core:window:allow-destroy"');
  });

  it("asks about every unsaved tab, and one Cancel keeps the window open", async () => {
    await renderReady();
    type("first");
    await chooseMenu("new");
    type("second");
    const closed = closeWindow();
    await screen.findByRole("alertdialog");
    expect(editor()).toHaveValue("first");
    await act(async () => fireEvent.click(answer("Discard")));
    await screen.findByRole("alertdialog");
    expect(editor()).toHaveValue("second");
    await act(async () => fireEvent.click(answer("Cancel")));
    await closed();
    expect(native.destroy).not.toHaveBeenCalled();
    // Choosing Discard counts only if the window really closes.
    expect(tabs()).toEqual([
      "Untitled (unsaved changes)",
      "Untitled (unsaved changes)",
    ]);
    fireEvent(window, new Event("blur"));
    await waitFor(() =>
      expect(platform.persistRecovery).toHaveBeenLastCalledWith([
        expect.objectContaining({ content: "first" }),
        expect.objectContaining({ content: "second" }),
      ]),
    );
  });

  it("keeps the drafts when the window refuses to close", async () => {
    await renderReady();
    type("draft");
    native.destroy.mockRejectedValue("not allowed");
    const closed = closeWindow();
    await screen.findByRole("alertdialog");
    fireEvent.click(answer("Discard"));
    await closed();
    expect(await screen.findByRole("alert")).toHaveTextContent("not allowed");
    expect(platform.persistRecovery).toHaveBeenLastCalledWith([
      expect.objectContaining({ content: "draft" }),
    ]);
  });
});

describe("changes by other apps", () => {
  const focusWindow = () =>
    act(async () => {
      fireEvent(window, new Event("focus"));
    });

  beforeEach(() => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    disk["/note.md"] = "original";
  });

  async function renderNote() {
    await renderReady({ openFiles: ["/note.md"], activeFile: "/note.md" });
    await waitFor(() => expect(editor()).toHaveValue("original"));
  }

  it("follows the file while there is nothing unsaved", async () => {
    await renderNote();
    disk["/note.md"] = "edited in Obsidian";
    await focusWindow();
    await waitFor(() => expect(editor()).toHaveValue("edited in Obsidian"));
    expect(
      screen.queryByRole("region", { name: "File changed on disk" }),
    ).toBeNull();
    expect(screen.queryByText("Edited")).toBeNull();
    // Saving afterwards must build on the new version, not on the old one.
    type("edited in Obsidian and here");
    await chooseMenu("save");
    await waitFor(() =>
      expect(disk["/note.md"]).toBe("edited in Obsidian and here"),
    );
  });

  it("keeps local edits and requires Save As after acknowledging an external change", async () => {
    await renderNote();
    type("my edits");
    disk["/note.md"] = "external";
    await focusWindow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Keep my changes" }),
    );
    expect(editor()).toHaveValue("my edits");
    await chooseMenu("save");
    await waitFor(() => expect(platform.chooseSavePath).toHaveBeenCalled());
    expect(platform.writeTextFile).not.toHaveBeenCalled();
    await focusWindow();
    expect(
      screen.queryByRole("region", { name: "File changed on disk" }),
    ).toBeNull();
    expect(disk["/note.md"]).toBe("external");
  });

  it("offers a choice when saving finds a newer version", async () => {
    await renderNote();
    type("my edits");
    disk["/note.md"] = "external";
    await chooseMenu("save");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "changed on disk",
    );
    expect(
      await screen.findByRole("region", { name: "File changed on disk" }),
    ).toBeTruthy();
    expect(disk["/note.md"]).toBe("external");
    expect(editor()).toHaveValue("my edits");
  });

  it("offers another place when closing a note that changed elsewhere", async () => {
    await renderNote();
    type("my edits");
    disk["/note.md"] = "external";
    await focusWindow();
    await screen.findByRole("region", { name: "File changed on disk" });
    vi.mocked(platform.chooseSavePath).mockResolvedValueOnce("/mine.md");
    press("w");
    await screen.findByRole("alertdialog");
    await act(async () => fireEvent.click(answer("Save")));
    await waitFor(() => expect(tabs()).toEqual(["Untitled"]));
    expect(disk).toEqual({ "/note.md": "external", "/mine.md": "my edits" });
  });

  it("requires confirmation before reloading over unsaved edits", async () => {
    await renderNote();
    type("local");
    disk["/note.md"] = "external";
    await focusWindow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload from disk" }),
    );
    await screen.findByRole("alertdialog");
    await act(async () => fireEvent.click(answer("Cancel")));
    expect(editor()).toHaveValue("local");
    fireEvent.click(screen.getByRole("button", { name: "Reload from disk" }));
    await screen.findByRole("alertdialog");
    await act(async () => fireEvent.click(answer("Discard")));
    await waitFor(() => expect(editor()).toHaveValue("external"));
  });

  it("keeps the text of a note whose file disappeared", async () => {
    await renderNote();
    delete disk["/note.md"];
    await focusWindow();
    expect(
      await screen.findByRole("region", { name: "File changed on disk" }),
    ).toBeTruthy();
    expect(editor()).toHaveValue("original");
  });
});

describe("starting", () => {
  it("brings back the notes from last time lazily and skips missing ones", async () => {
    Object.assign(disk, {
      "/a.md": "text a",
      "/b.md": "text b",
      "/c.md": "text c",
    });
    await renderReady({
      openFiles: ["/a.md", "/gone.md", "/b.md", "/c.md"],
      activeFile: "/a.md",
    });
    await waitFor(() => expect(tabs()).toEqual(["a", "b", "c"]));
    expect(editor()).toHaveValue("text a");
    expect(document.querySelectorAll(".note-pane")).toHaveLength(1);
    showTab("b");
    expect(document.querySelectorAll(".note-pane")).toHaveLength(2);
    expect(editor()).toHaveValue("text b");
    expect(screen.queryByRole("alert")).toBeNull();

    // Typing in the active tab must not re-render visited hidden tabs.
    const hiddenBefore = editorRenders.get("a") ?? 0;
    type("text b1");
    type("text b12");
    type("text b123");
    expect(editorRenders.get("a")).toBe(hiddenBefore);
  });

  it("opens files sent by Finder, at the start and later on", async () => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    Object.assign(disk, { "/a.md": "text a", "/b.md": "text b" });
    vi.mocked(platform.takeOpenedPaths).mockResolvedValueOnce([
      { path: "/a.md", isFolder: false },
    ]);
    await renderReady();
    await waitFor(() => expect(tabs()).toEqual(["a"]));
    type("text a, edited");
    vi.mocked(platform.takeOpenedPaths).mockResolvedValueOnce([
      { path: "/b.md", isFolder: false },
    ]);
    await act(async () =>
      native.listeners.get("paths-opened")!({ payload: null }),
    );
    await waitFor(() => expect(tabs()).toEqual(["a (unsaved changes)", "b"]));
    expect(editor()).toHaveValue("text b");
  });
});

describe("a folder of notes", () => {
  const note = (relative: string) => ({
    path: `/vault/${relative}`,
    relative,
    kind: "note" as const,
  });

  beforeEach(() => {
    vi.mocked(platform.listVault).mockResolvedValue({
      root: "/vault",
      name: "vault",
      files: [note("Home.md"), note("Projects/Garden.md")],
      truncated: false,
    });
    Object.assign(disk, {
      "/vault/Home.md": "home text",
      "/vault/Projects/Garden.md": "garden text",
    });
  });

  it("shows text and code files without the tools for notes", async () => {
    vi.mocked(platform.listVault).mockResolvedValue({
      root: "/vault",
      name: "vault",
      files: [
        note("Home.md"),
        { ...note("main.rs"), kind: "text" },
        { ...note("photo.png"), kind: "image" },
      ],
      truncated: false,
    });
    disk["/vault/main.rs"] = "// # Not a heading\nfn main() {}";
    await renderReady({ vaultPath: "/vault", viewMode: "preview" });
    expect(screen.queryByText("photo.png")).toBeNull();
    fireEvent.click(await screen.findByText("main.rs"));
    // Reading view is chosen, but there is nothing to render in a program.
    await waitFor(() => expect(editor()).toHaveValue(disk["/vault/main.rs"]));
    expect(screen.queryByLabelText("Markdown preview")).toBeNull();
    expect(screen.queryByLabelText(/^View mode/)).toBeNull();
    expect(await screen.findByText("2 lines")).toBeTruthy();

    type("fn main() { run(); }");
    press("s");
    await waitFor(() =>
      expect(disk["/vault/main.rs"]).toBe("fn main() { run(); }"),
    );
    // The chosen view is still there for the next note.
    fireEvent.click(screen.getByText("Home"));
    expect(await screen.findByLabelText("Markdown preview")).toBeTruthy();
  });

  it("keeps a named note that is still empty", async () => {
    await renderReady({ vaultPath: "/vault" });
    await screen.findByText("Home");
    press("o");
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "Brand new" },
    });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(tabs()).toEqual(["Brand new"]);
    press("t");
    expect(tabs()).toEqual(["Brand new", "Untitled"]);
  });

  it("keeps links of a note from elsewhere out of the open folder", async () => {
    disk["/other/Log.md"] = "See [[Home]]";
    disk["/other/Home.md"] = "the other home";
    await renderReady({ vaultPath: "/vault", viewMode: "preview" });
    await screen.findByText("Projects");
    vi.mocked(platform.chooseFile).mockResolvedValueOnce("/other/Log.md");
    press("o", { shiftKey: true });
    fireEvent.click(
      await screen.findByText("See [[Home]]", { selector: "div" }),
    );
    expect(
      await screen.findByText("the other home", { selector: "div" }),
    ).toBeTruthy();
    expect(screen.queryByText("home text")).toBeNull();
  });

  it("opens every note that gets a tab of its own", async () => {
    await renderReady({ vaultPath: "/vault" });
    fireEvent.click(await screen.findByText("Projects"));
    const second = await screen.findByText("Garden");
    fireEvent.click(screen.getByText("Home"));
    // Before the first file has been read.
    fireEvent.click(second);
    await waitFor(() => expect(tabs()).toEqual(["Home", "Garden"]));
  });

  it("follows links to headings written after the note was opened", async () => {
    disk["/vault/Home.md"] = "[[#Later]]";
    await renderReady({ vaultPath: "/vault", viewMode: "split" });
    fireEvent.click(await screen.findByText("Home"));
    await waitFor(() => expect(editor()).toHaveValue("[[#Later]]"));
    revealLine.mockClear();
    type("[[#Later]]\n\n## Later");
    fireEvent.click(await screen.findByText(/## Later/, { selector: "div" }));
    await waitFor(() => expect(revealLine).toHaveBeenCalledWith(3, undefined));
  });

  it("starts Save As beside the file after it was saved", async () => {
    await renderReady({ vaultPath: "/vault" });
    await screen.findByText("Home");
    press("t");
    type("idea");
    vi.mocked(platform.chooseSavePath).mockResolvedValueOnce("/other/Idea.md");
    press("s");
    await waitFor(() => expect(tabs()).toEqual(["Idea"]));
    press("s", { shiftKey: true });
    await waitFor(() =>
      expect(platform.chooseSavePath).toHaveBeenLastCalledWith(
        "Idea.md",
        "/other",
      ),
    );
  });

  it("opens a new tab for writing, also from the reading view", async () => {
    await renderReady({ viewMode: "preview" });
    press("t");
    await waitFor(() =>
      expect(screen.queryByLabelText("Markdown preview")).toBeNull(),
    );
  });

  it("browses notes in one tab, with a way back", async () => {
    await renderReady({ vaultPath: "/vault" });
    fireEvent.click(await screen.findByText("Home"));
    await waitFor(() => expect(editor()).toHaveValue("home text"));
    fireEvent.click(screen.getByText("Projects"));
    fireEvent.click(await screen.findByText("Garden"), { metaKey: true });
    await waitFor(() => expect(editor()).toHaveValue("garden text"));
    expect(tabs()).toEqual(["Garden"]);
    expect(document.querySelector(".view-title")).toHaveTextContent(
      "Projects / Garden",
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(editor()).toHaveValue("home text"));
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(editor()).toHaveValue("garden text"));
  });

  it("shows the Obsidian vault around a note opened on its own", async () => {
    vi.mocked(platform.findVaultRoot).mockResolvedValue("/vault");
    await renderReady({ openFiles: ["/vault/Home.md"] });
    expect(await screen.findByRole("button", { name: "vault" })).toBeTruthy();
    expect(platform.listVault).toHaveBeenCalledWith("/vault");
  });

  it("searches all notes and opens a result", async () => {
    vi.mocked(platform.searchVault).mockResolvedValue([
      {
        path: "/vault/Projects/Garden.md",
        relative: "Projects/Garden.md",
        matches: [{ line: 1, text: "garden text" }],
      },
    ]);
    const user = userEvent.setup();
    await renderReady({ vaultPath: "/vault" });
    await user.click(await screen.findByRole("button", { name: "Search" }));
    await user.type(
      screen.getByRole("searchbox", { name: "Search in all notes" }),
      "garden",
    );
    expect(await screen.findByText("1 result in 1 note")).toBeTruthy();
    expect(platform.searchVault).toHaveBeenLastCalledWith("/vault", "garden");
    await user.click(
      document.querySelector<HTMLElement>(".search-hit button")!,
    );
    await waitFor(() => expect(editor()).toHaveValue("garden text"));
  });

  it("keeps expanded folders when switching to Search and back", async () => {
    await renderReady({ vaultPath: "/vault" });
    fireEvent.click(await screen.findByText("Projects"));
    expect(await screen.findByText("Garden")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    expect(await screen.findByText("Garden")).toBeTruthy();
  });

  it("reveals the active note even when its folder finishes loading afterward", async () => {
    let finishVault!: (value: {
      root: string;
      name: string;
      files: ReturnType<typeof note>[];
      truncated: boolean;
    }) => void;
    vi.mocked(platform.findVaultRoot).mockResolvedValue("/vault");
    vi.mocked(platform.listVault).mockImplementationOnce(
      () => new Promise((resolve) => (finishVault = resolve)),
    );
    await renderReady({ openFiles: ["/vault/Projects/Garden.md"] });
    await waitFor(() => expect(editor()).toHaveValue("garden text"));
    await act(async () =>
      finishVault({
        root: "/vault",
        name: "vault",
        files: [note("Home.md"), note("Projects/Garden.md")],
        truncated: false,
      }),
    );
    const item = await screen.findByRole("treeitem", { name: "Garden" });
    expect(item).toHaveAttribute("aria-selected", "true");
  });
});

describe("naming a note", () => {
  it("uses the name in the tab and suggests it when saving", async () => {
    vi.mocked(platform.chooseSavePath).mockResolvedValue("/notes/Trip.md");
    await renderReady();
    fireEvent.change(screen.getByLabelText("Note name"), {
      target: { value: "Trip" },
    });
    expect(tabs()).toEqual(["Trip"]);
    type("packing");
    press("s");
    await waitFor(() => expect(disk["/notes/Trip.md"]).toBe("packing"));
    expect(platform.chooseSavePath).toHaveBeenCalledWith("Trip.md", null);
    // A file keeps its name, because other notes may link to it.
    expect(screen.queryByLabelText("Note name")).toBeNull();
  });

  it("does not replace a note that only has a name so far", async () => {
    disk["/notes/a.md"] = "a";
    await renderReady();
    fireEvent.change(screen.getByLabelText("Note name"), {
      target: { value: "Trip" },
    });
    await openFile("/notes/a.md");
    expect(tabs()).toEqual(["Trip", "a"]);
  });
});

describe("the ribbon", () => {
  it("is hidden until it is turned on, and Settings stay in the sidebar", async () => {
    const user = userEvent.setup();
    await renderReady();
    expect(screen.queryByRole("navigation")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("switch", { name: "Show ribbon" }));
    const ribbon = screen.getByRole("navigation", { name: "Quick actions" });
    expect(within(ribbon).queryByRole("button", { name: "Settings" })).toBe(
      null,
    );
    await waitFor(() =>
      expect(platform.persistPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({ ribbonOpen: true }),
      ),
    );
  });

  it("places the ribbon inside the center pane below the tab bar when the sidebar is closed", async () => {
    await renderReady({ ribbonOpen: true, sidebarOpen: false });
    const ribbon = screen.getByRole("navigation", { name: "Quick actions" });
    expect(ribbon.closest(".center.has-inline-ribbon")).toBeTruthy();
    expect(ribbon.closest(".center-body")).toBeTruthy();
  });
});

describe("copy path", () => {
  it("copies the note path from the note menu, tab menu, and sidebar menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    disk["/vault/Home.md"] = "home text";
    await renderReady({
      vaultPath: "/vault",
      openFiles: ["/vault/Home.md"],
      activeFile: "/vault/Home.md",
    });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenLastCalledWith("/vault/Home.md");

    fireEvent.contextMenu(screen.getByRole("tab", { name: /Home/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenLastCalledWith("/vault/Home.md");

    fireEvent.contextMenu(
      await screen.findByRole("treeitem", { name: "Home" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenLastCalledWith("/vault/Home.md");
  });
});

describe("recent-tab switcher", () => {
  beforeEach(() => {
    disk["/notes/a.md"] = "alpha";
    disk["/notes/b.md"] = "beta";
    disk["/notes/c.md"] = "gamma";
  });

  it("opens on Ctrl+Tab with the most recently used tab first and switches on keyup", async () => {
    await renderReady({
      openFiles: ["/notes/a.md", "/notes/b.md", "/notes/c.md"],
      activeFile: "/notes/c.md",
    });
    showTab("a");
    showTab("b");
    // Recency order is now: b (active), a (most recent other), c.
    fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Switch tab" });
    const options = within(dialog).getAllByRole("option");
    expect(options.map((el) => el.querySelector("span")?.textContent)).toEqual([
      "a",
      "c",
      "b",
    ]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    // Stepping once moves to c, releasing Control activates it.
    fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true });
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyUp(window, { key: "Control" });
    expect(screen.queryByRole("dialog", { name: "Switch tab" })).toBeNull();
    expect(editor()).toHaveValue("gamma");
  });

  it("cancels on Escape and supports classic tab-order cycling in Settings", async () => {
    await renderReady({
      openFiles: ["/notes/a.md", "/notes/b.md", "/notes/c.md"],
      activeFile: "/notes/a.md",
    });
    fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Switch tab" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Switch tab" })).toBeNull();
    expect(editor()).toHaveValue("alpha");

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Editor" }));
    fireEvent.click(screen.getByRole("button", { name: "Tab order" }));
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));

    fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Switch tab" })).toBeNull();
    expect(editor()).toHaveValue("beta");
  });

  it("handles Shift+Tab, key repeat, blur cancel, swallows unrelated keys, and focuses unmounted tabs", async () => {
    await renderReady({
      openFiles: ["/notes/a.md", "/notes/b.md", "/notes/c.md"],
      activeFile: "/notes/c.md",
    });
    // /notes/a.md has never been mounted yet.
    fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Switch tab" });
    const options = within(dialog).getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    // An unrelated hotkey while the switcher is open must not close the tab.
    fireEvent.keyDown(window, { key: "w", code: "KeyW", metaKey: true });
    expect(tabs()).toEqual(["a", "b", "c"]);

    // Repeated Tab steps forward, Shift+Tab steps backward.
    fireEvent.keyDown(window, {
      key: "Tab",
      code: "Tab",
      ctrlKey: true,
      repeat: true,
    });
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(window, {
      key: "Tab",
      code: "Tab",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    // Window blur cancels cleanly without switching.
    fireEvent(window, new Event("blur"));
    expect(screen.queryByRole("dialog", { name: "Switch tab" })).toBeNull();
    expect(editor()).toHaveValue("gamma");

    // Selecting an unmounted restored tab via pointerdown activates and focuses it.
    fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true });
    const nextDialog = screen.getByRole("dialog", { name: "Switch tab" });
    const firstOption = within(nextDialog).getAllByRole("option")[0];
    fireEvent.pointerDown(firstOption, { button: 0 });
    await waitFor(() => expect(editor()).toHaveValue("alpha"));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
  });
});

describe("move to trash", () => {
  beforeEach(() => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    vi.mocked(platform.trashFile).mockResolvedValue();
    disk["/vault/Home.md"] = "home text";
    disk["/vault/Projects/Garden.md"] = "garden text";
  });

  it("confirms, moves a single file to Trash, closes its tab, and never offers it for folders", async () => {
    await renderReady({
      vaultPath: "/vault",
      openFiles: ["/vault/Home.md"],
      activeFile: "/vault/Home.md",
    });

    // Folders do not show Move to Trash.
    fireEvent.contextMenu(
      await screen.findByRole("treeitem", { name: "Projects" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Move to Trash" }),
    ).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });

    // Edit Home so the dialog warns about unsaved changes, then cancel first.
    type("edited home");
    fireEvent.contextMenu(screen.getByRole("tab", { name: /Home/i }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Trash" }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Move to Trash?" });
    expect(dialog).toHaveTextContent(/Home\.md/);
    expect(dialog).toHaveTextContent(/Unsaved changes/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(platform.trashFile).not.toHaveBeenCalled();

    // Confirm moving to Trash.
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Trash" }),
    );
    const confirmDialog = screen.getByRole("alertdialog", {
      name: "Move to Trash?",
    });
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: "Move to Trash" }),
    );
    await waitFor(() =>
      expect(platform.trashFile).toHaveBeenCalledWith(
        "/vault/Home.md",
        "revision of home text",
      ),
    );
    expect(tabs()).toEqual(["Untitled"]);
  });

  it("keeps the tab open and reports an error when trashing fails", async () => {
    vi.mocked(platform.trashFile).mockRejectedValueOnce(
      new Error("The file changed on disk after you opened it."),
    );
    await renderReady({
      openFiles: ["/vault/Home.md"],
      activeFile: "/vault/Home.md",
    });
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Trash" }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Move to Trash?" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Move to Trash" }),
    );
    expect(
      await screen.findByText(/The file changed on disk after you opened it/),
    ).toBeTruthy();
    expect(tabs()).toEqual(["Home"]);
  });

  it("keeps edits as an unsaved note if text changes while trashing is pending", async () => {
    let finishTrash!: () => void;
    vi.mocked(platform.trashFile).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishTrash = resolve;
        }),
    );
    await renderReady({
      openFiles: ["/vault/Home.md"],
      activeFile: "/vault/Home.md",
    });
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Trash" }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Move to Trash?" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Move to Trash" }),
    );
    await waitFor(() => expect(platform.trashFile).toHaveBeenCalledOnce());
    // Workspace is inert while trashing, and even a programmatic edit is preserved.
    expect(document.querySelector(".workspace")).toHaveAttribute("inert");
    type("saved at last second");
    await act(async () => finishTrash());
    await waitFor(() => expect(editor()).toHaveValue("saved at last second"));
    expect(tabs()).toEqual(["Home (unsaved changes)"]);
  });
});

describe("transparent sidebars", () => {
  const openSettings = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    return user;
  };
  const name = "Transparent sidebars";

  it("can be turned off, and the choice is remembered", async () => {
    vi.mocked(platform.glassAtStart).mockReturnValue(true);
    await renderReady();
    const user = await openSettings();
    await user.click(screen.getByRole("switch", { name }));
    expect(platform.setGlass).toHaveBeenLastCalledWith(false);
    await waitFor(() =>
      expect(platform.persistPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({ transparency: false }),
      ),
    );
  });

  it("are not offered where the system has no glass", async () => {
    await renderReady();
    await openSettings();
    expect(screen.queryByRole("switch", { name })).toBeNull();
  });
});

describe("changing hotkeys", () => {
  const openHotkeys = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("tab", { name: "Hotkeys" }));
    return user;
  };
  const change = (name: string) =>
    screen.getByRole("button", {
      name: new RegExp(`^Change the hotkey for ${name}, now`),
    });

  it("records a new hotkey and uses it at once", async () => {
    await renderReady();
    const user = await openHotkeys();
    await user.click(change("Toggle left sidebar"));
    press("j");
    expect(document.querySelector(".sidebar")).toBeTruthy();
    expect(change("Toggle left sidebar")).toHaveTextContent("Ctrl+J");
    press("j");
    await waitFor(() => expect(document.querySelector(".sidebar")).toBeNull());
    await waitFor(() =>
      expect(platform.persistPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({ hotkeys: { "toggle-sidebar": "Mod+J" } }),
      ),
    );
  });

  it("asks before taking a hotkey from another command", async () => {
    await renderReady();
    const user = await openHotkeys();
    await user.click(change("Toggle outline"));
    press("n");
    expect(tabs()).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Create new note");
    expect(change("Create new note")).toHaveTextContent("Ctrl+N");
    await user.click(screen.getByText("Use it here instead"));
    expect(change("Create new note")).toHaveTextContent("None");
    expect(change("Toggle outline")).toHaveTextContent("Ctrl+N");
  });

  it("formats text only while the note has the focus", async () => {
    await renderReady();
    press("b");
    expect(format).not.toHaveBeenCalled();
    editor().focus();
    press("b");
    await waitFor(() => expect(format).toHaveBeenCalledWith("bold"));
  });
});

describe("opening a note in Obsidian", () => {
  beforeEach(() => {
    disk["/vault/Home.md"] = "home text";
    vi.mocked(platform.listVault).mockResolvedValue({
      root: "/vault",
      name: "vault",
      files: [],
      truncated: false,
    });
  });
  const run = async (label: string) => {
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
  };

  it("saves unsaved text first", async () => {
    vi.mocked(platform.findVaultRoot).mockResolvedValue("/vault");
    await renderReady({ openFiles: ["/vault/Home.md"] });
    showTab("Home");
    type("newer text");
    await run("Save and open in Obsidian");
    await waitFor(() =>
      expect(platform.openInObsidian).toHaveBeenCalledWith("/vault/Home.md"),
    );
    expect(disk["/vault/Home.md"]).toBe("newer text");
  });

  it("explains why a note outside of a vault cannot be opened", async () => {
    await renderReady({ openFiles: ["/vault/Home.md"] });
    showTab("Home");
    await run("Open in Obsidian");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Settings → Obsidian",
    );
    expect(platform.openInObsidian).not.toHaveBeenCalled();
  });

  it("recognises a vault added in the settings", async () => {
    vi.mocked(platform.chooseFolder).mockResolvedValue("/vault");
    await renderReady({ openFiles: ["/vault/Home.md"] });
    showTab("Home");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Obsidian" }));
    fireEvent.click(screen.getByText("Add vault…"));
    expect(await screen.findByText("/vault")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await run("Open in Obsidian");
    await waitFor(() =>
      expect(platform.openInObsidian).toHaveBeenCalledWith("/vault/Home.md"),
    );
  });
});

describe("multiple windows and tab tear-off", () => {
  beforeEach(() => {
    vi.mocked(platform.isTauri).mockReturnValue(true);
    disk["/notes/a.md"] = "alpha";
    disk["/notes/b.md"] = "beta";
  });

  it("lets the user toggle whether external files open in a new tab", async () => {
    await renderReady();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("tab", { name: "Editor" }));
    const toggle = screen.getByRole("switch", {
      name: "Open external files in a new tab",
    });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    await waitFor(() =>
      expect(platform.persistPreferences).toHaveBeenLastCalledWith(
        expect.objectContaining({ openInNewTab: false }),
      ),
    );
  });

  it("moves a tab with its unsaved edits to a new window from its context menu", async () => {
    await renderReady({ openFiles: ["/notes/a.md", "/notes/b.md"] });
    showTab("b");
    type("edited beta");
    fireEvent.contextMenu(screen.getByRole("tab", { name: /b/i }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move to new window" }),
    );
    await waitFor(() =>
      expect(platform.openNewWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          tab: expect.objectContaining({
            path: "/notes/b.md",
            content: "edited beta",
            savedContent: "beta",
          }),
        }),
      ),
    );
    await waitFor(() => expect(tabs()).toEqual(["a"]));
  });

  it("pops a tab into a new window when dragged below the tab bar", async () => {
    await renderReady({ openFiles: ["/notes/a.md", "/notes/b.md"] });
    const tab = screen.getByRole("tab", { name: "b" }).closest(".tab")!;
    fireEvent.pointerDown(tab, { button: 0, clientX: 120, clientY: 16 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 120 });
    expect(screen.getByRole("status")).toHaveTextContent("New window");
    fireEvent.pointerUp(window, { clientX: 120, clientY: 120 });
    await waitFor(() =>
      expect(platform.openNewWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          tab: expect.objectContaining({ path: "/notes/b.md" }),
        }),
      ),
    );
    await waitFor(() => expect(tabs()).toEqual(["a"]));
  });

  it("cancels tab tear-off when Escape is pressed", async () => {
    await renderReady({ openFiles: ["/notes/a.md", "/notes/b.md"] });
    const tab = screen.getByRole("tab", { name: "b" }).closest(".tab")!;
    fireEvent.pointerDown(tab, { button: 0, clientX: 120, clientY: 16 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 120 });
    expect(screen.getByRole("status")).toHaveTextContent("New window");
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { clientX: 120, clientY: 120 });
    expect(platform.openNewWindow).not.toHaveBeenCalled();
    expect(tabs()).toEqual(["a", "b"]);
  });

  it("starts a secondary window with its handed-off tab instead of the main session", async () => {
    vi.mocked(platform.isSecondaryWindow).mockReturnValue(true);
    vi.mocked(platform.takeWindowHandoff).mockResolvedValue({
      tab: {
        path: "/notes/b.md",
        name: "b.md",
        named: false,
        content: "unsaved beta",
        savedContent: "beta",
        revision: "revision of beta",
        lineSeparator: "\n",
        folder: "/notes",
      },
      vaultPath: null,
    });
    await renderReady({ openFiles: ["/notes/a.md"] });
    await waitFor(() => expect(tabs()).toEqual(["b (unsaved changes)"]));
    expect(editor().textContent).toBe("unsaved beta");
  });

  it("applies shared preference updates broadcast from another window", async () => {
    await renderReady({ theme: "light", openInNewTab: true });
    expect(document.documentElement.dataset.theme).toBe("light");
    const callsBefore = vi.mocked(platform.persistPreferences).mock.calls
      .length;
    await act(async () => {
      native.listeners.get("preferences-changed")!({
        payload: { ...DEFAULT_PREFERENCES, theme: "dark", openInNewTab: false },
      });
    });
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("dark"),
    );
    expect(vi.mocked(platform.persistPreferences).mock.calls.length).toBe(
      callsBefore,
    );
  });
});
