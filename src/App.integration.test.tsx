import { EditorView } from "@codemirror/view";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { DEFAULT_PREFERENCES } from "./lib/preferences";
import * as platform from "./lib/platform";
import type { TextDocument } from "./types";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: "main",
    listen: vi.fn(() => Promise.resolve(() => undefined)),
    setTitle: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    onCloseRequested: vi.fn(() => Promise.resolve(() => undefined)),
  }),
}));

vi.mock("./lib/platform", async () => {
  const actual =
    await vi.importActual<typeof import("./lib/platform")>("./lib/platform");
  return {
    ...actual,
    isTauri: vi.fn(() => true),
    isSecondaryWindow: vi.fn(() => false),
    hasBareWindow: vi.fn(() => false),
    syncNativeMenu: vi.fn().mockResolvedValue(undefined),
    loadPreferences: vi.fn(),
    loadRecovery: vi.fn().mockResolvedValue([]),
    persistRecovery: vi.fn().mockResolvedValue(undefined),
    persistPreferences: vi.fn().mockResolvedValue(undefined),
    readTextFile: vi.fn(),
    writeTextFile: vi.fn(),
    findVaultRoot: vi.fn().mockResolvedValue(null),
    listObsidianVaults: vi.fn().mockResolvedValue([]),
    takeOpenedPaths: vi.fn().mockResolvedValue([]),
    glassAtStart: vi.fn(() => null),
    setGlass: vi.fn().mockResolvedValue(undefined),
    setNativeTheme: vi.fn().mockResolvedValue(undefined),
  };
});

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
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

it("opens, edits, saves, and follows external changes through the real editor", async () => {
  let onDisk = "# Hello";
  const doc = (): TextDocument => ({
    path: "/notes/hello.md",
    name: "hello.md",
    contents: onDisk,
    revision: `rev:${onDisk}`,
  });

  vi.mocked(platform.loadPreferences).mockResolvedValue({
    ...DEFAULT_PREFERENCES,
    openFiles: ["/notes/hello.md"],
    activeFile: "/notes/hello.md",
  });
  vi.mocked(platform.readTextFile).mockImplementation(async () => doc());
  vi.mocked(platform.writeTextFile).mockImplementation(async (_p, contents) => {
    onDisk = contents;
    return doc();
  });

  const { container } = render(<App />);
  const editorDom = await waitFor(() => {
    const dom = container.querySelector<HTMLElement>(".cm-editor");
    expect(dom).toBeTruthy();
    expect(EditorView.findFromDOM(dom!)?.state.sliceDoc()).toBe("# Hello");
    return dom!;
  });

  const view = EditorView.findFromDOM(editorDom)!;
  act(() => {
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "\n\nTyped here." },
    });
  });

  fireEvent.keyDown(window, { key: "s", metaKey: true });
  await waitFor(() => expect(onDisk).toBe("# Hello\n\nTyped here."));

  onDisk = "# Hello\n\nUpdated outside.";
  await act(async () => {
    fireEvent(window, new Event("focus"));
  });
  await waitFor(() =>
    expect(view.state.sliceDoc()).toBe("# Hello\n\nUpdated outside."),
  );
  expect(container.querySelector(".save-status")).not.toHaveTextContent(
    "Edited",
  );
});

it("toggles checkboxes in Preview mode and saves CRLF files cleanly", async () => {
  let onDisk =
    "---\r\ndone: true\r\n---\r\n\r\n- [ ] Task one\r\n- [x] Task two";
  const doc = (): TextDocument => ({
    path: "/notes/tasks.md",
    name: "tasks.md",
    contents: onDisk,
    revision: `rev:${onDisk}`,
  });

  vi.mocked(platform.loadPreferences).mockResolvedValue({
    ...DEFAULT_PREFERENCES,
    viewMode: "preview",
    openFiles: ["/notes/tasks.md"],
    activeFile: "/notes/tasks.md",
  });
  vi.mocked(platform.readTextFile).mockImplementation(async () => doc());
  vi.mocked(platform.writeTextFile).mockImplementation(async (_p, contents) => {
    onDisk = contents;
    return doc();
  });

  const { container } = render(<App />);
  const firstTask = await waitFor(() => {
    const box = container.querySelector<HTMLInputElement>(
      "li input.task-checkbox",
    );
    expect(box).toBeTruthy();
    expect(box?.disabled).toBe(false);
    return box!;
  });

  fireEvent.click(firstTask);
  await waitFor(() =>
    expect(container.querySelector(".save-status")).toHaveTextContent("Edited"),
  );

  fireEvent.keyDown(window, { key: "s", metaKey: true });
  await waitFor(() =>
    expect(onDisk).toBe(
      "---\r\ndone: true\r\n---\r\n\r\n- [x] Task one\r\n- [x] Task two",
    ),
  );
});
