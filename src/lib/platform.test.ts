import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { save } from "@tauri-apps/plugin-dialog";
import {
  chooseSavePath,
  loadRecovery,
  persistPreferences,
  persistRecovery,
  glassAtStart,
  paintGlass,
  setGlass,
} from "./platform";
import { DEFAULT_PREFERENCES } from "./preferences";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(() => {
  delete (window as Window & { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
  localStorage.clear();
});

describe("Save As filenames", () => {
  it.each(["note.md", "note.markdown", "note.mdown", "note.mkd", "note.MD"])(
    "preserves the supported extension of %s",
    async (name) => {
      Object.assign(window, { __TAURI_INTERNALS__: {} });
      vi.mocked(save).mockResolvedValue(`/notes/${name}`);
      expect(await chooseSavePath(name)).toBe(`/notes/${name}`);
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ defaultPath: name }),
      );
    },
  );

  it("starts in the folder of the note", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    vi.mocked(save).mockResolvedValue(null);
    expect(await chooseSavePath("Idea.md", "/notes")).toBeNull();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "/notes/Idea.md" }),
    );
  });

  it("adds .md when the selected name has no extension", async () => {
    const invoke = vi.fn().mockResolvedValue(false);
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
    vi.mocked(save).mockResolvedValue("/notes/new note");
    expect(await chooseSavePath("Untitled.md")).toBe("/notes/new note.md");
    vi.mocked(save).mockResolvedValue("/notes/version 1.2");
    expect(await chooseSavePath("Untitled.md")).toBe("/notes/version 1.2.md");
  });

  it("never replaces a note the dialog did not ask about", async () => {
    const invoke = vi.fn().mockResolvedValue(true);
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
    vi.mocked(save).mockResolvedValue("/notes/todo");
    await expect(chooseSavePath("Untitled.md")).rejects.toThrow(
      "already exists",
    );
  });

  it("leaves the names of other files alone", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    vi.mocked(save).mockResolvedValue("/code/Makefile");
    expect(await chooseSavePath("Makefile")).toBe("/code/Makefile");
    vi.mocked(save).mockResolvedValue("/notes/list.txt");
    expect(await chooseSavePath("Untitled.md")).toBe("/notes/list.txt");
  });
});

describe("browser recovery storage", () => {
  it("serializes snapshots and deletion in the requested order", async () => {
    const draft = {
      path: null,
      name: "Untitled.md",
      content: "first",
      savedContent: "",
      revision: null,
      lineSeparator: "\n" as const,
    };
    const latest = [
      { ...draft, content: "latest" },
      { ...draft, content: "another tab" },
    ];
    const first = persistRecovery([draft]);
    const second = persistRecovery(latest);
    await Promise.all([first, second]);
    expect(await loadRecovery()).toEqual(latest);
    await persistRecovery([]);
    expect(await loadRecovery()).toEqual([]);
  });

  it("still reads the single draft written by older versions", async () => {
    const draft = {
      path: "/note.md",
      name: "note.md",
      content: "unsaved",
      savedContent: "saved",
      revision: "hash",
      lineSeparator: "\n",
    };
    localStorage.setItem("pero.recovery", JSON.stringify(draft));
    expect(await loadRecovery()).toEqual([draft]);
  });

  it("reports a malformed draft without deleting it", async () => {
    localStorage.setItem(
      "pero.recovery",
      JSON.stringify({ content: "valuable text" }),
    );
    await expect(loadRecovery()).rejects.toThrow("damaged");
    expect(localStorage.getItem("pero.recovery")).toContain("valuable text");
  });
});

describe("frosted glass", () => {
  afterEach(() => {
    delete (window as Window & { __PERO_GLASS__?: unknown }).__PERO_GLASS__;
    delete document.documentElement.dataset.glass;
  });

  const setUp = (glass: boolean | null) => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    Object.assign(window, {
      __PERO_GLASS__: glass,
      __TAURI_INTERNALS__: { invoke },
    });
    paintGlass(glassAtStart() === true);
    return invoke;
  };
  const isPainted = () => document.documentElement.dataset.glass !== undefined;

  it("stays away when the system has none", async () => {
    const invoke = setUp(null);
    await setGlass(true);
    expect(isPainted()).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("turns off and on again, here and in the system", async () => {
    const invoke = setUp(true);
    expect(isPainted()).toBe(true);
    // The setting is what the window started with, so nothing has to change.
    await setGlass(true);
    expect(invoke).not.toHaveBeenCalled();

    for (const on of [false, true]) {
      await setGlass(on);
      expect(isPainted()).toBe(on);
      expect(invoke.mock.lastCall?.slice(0, 2)).toEqual(["show_glass", { on }]);
    }
  });
});

describe("preference writes", () => {
  it("coalesces rapid saves so only the newest waiting snapshot is written", async () => {
    let finishFirst!: () => void;
    const savedSizes: number[] = [];
    const invoke = vi.fn(
      (_cmd: string, args: { preferences: typeof DEFAULT_PREFERENCES }) => {
        savedSizes.push(args.preferences.fontSize);
        if (savedSizes.length === 1)
          return new Promise<void>((resolve) => (finishFirst = resolve));
        return Promise.resolve();
      },
    );
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } });

    const first = persistPreferences({ ...DEFAULT_PREFERENCES, fontSize: 17 });
    await vi.waitFor(() => expect(savedSizes).toEqual([17]));
    const middle = persistPreferences({ ...DEFAULT_PREFERENCES, fontSize: 18 });
    const latest = persistPreferences({ ...DEFAULT_PREFERENCES, fontSize: 20 });
    finishFirst();
    await Promise.all([first, middle, latest]);
    expect(savedSizes).toEqual([17, 20]);
  });
});
