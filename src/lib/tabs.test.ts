import { describe, expect, it } from "vitest";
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
  recentTabs,
  removeTab,
  replaceTab,
  restoreTabs,
  updateTab,
  type TabsState,
} from "./tabs";

const file = (path: string, contents = path) =>
  fromDisk({ path, name: path.slice(1), contents, revision: "r" });
const open = (...paths: string[]) =>
  paths.reduce((state, path) => addTab(state, file(path)), INITIAL_TABS);
const paths = (state: TabsState) => state.tabs.map((tab) => tab.path);

describe("line endings", () => {
  it("follows the majority when a file mixes them", () => {
    expect(detectLineSeparator("a\r\nb\r\nc\n")).toBe("\r\n");
    expect(detectLineSeparator("a\nb\nc\r\n")).toBe("\n");
    expect(detectLineSeparator("a\rb")).toBe("\r");
    // A progress bar in a log is not a line ending.
    expect(detectLineSeparator("10%\r20%\ndone\n")).toBe("\n");
    expect(detectLineSeparator("")).toBe("\n");
  });
});

describe("tabs", () => {
  it("puts the first note in place of the untouched new note", () => {
    expect(paths(open("/a.md"))).toEqual(["/a.md"]);
  });

  it("opens new tabs right after the active one", () => {
    const state = open("/a.md", "/b.md");
    const first = { ...state, activeId: state.tabs[0].id };
    expect(paths(addTab(first, file("/c.md")))).toEqual([
      "/a.md",
      "/c.md",
      "/b.md",
    ]);
  });

  it("keeps a new note as soon as it has text", () => {
    const typed = updateTab(INITIAL_TABS, 0, { content: "x" });
    expect(isPristine(activeTab(typed))).toBe(false);
    expect(addTab(typed, file("/a.md")).tabs).toHaveLength(2);
  });

  it("activates a neighbour after closing, and never leaves zero tabs", () => {
    let state = open("/a.md", "/b.md", "/c.md");
    state = removeTab(state, state.tabs[2].id);
    expect(activeTab(state).path).toBe("/b.md");
    state = removeTab(state, state.tabs[0].id);
    expect(activeTab(state).path).toBe("/b.md");
    state = removeTab(state, state.tabs[0].id);
    expect(state.tabs).toHaveLength(1);
    expect(isPristine(activeTab(state))).toBe(true);
    expect(removeTab(state, 12345)).toBe(state);
  });

  it("gives every shown file its own id, so editors never mix texts", () => {
    const state = open("/a.md");
    const next = replaceTab(state, activeTab(state).id, file("/b.md"));
    expect(activeTab(next).id).not.toBe(activeTab(state).id);
    expect(activeTab(next).path).toBe("/b.md");
  });

  it("walks through the tabs in a circle", () => {
    const state = open("/a.md", "/b.md", "/c.md");
    const [a, b] = state.tabs.map((tab) => tab.id);
    expect(neighbourTab(state, 1)).toBe(a);
    expect(neighbourTab(state, -1)).toBe(b);
  });

  it("notices line endings and unsaved text", () => {
    expect(file("/a.md", "a\r\nb").lineSeparator).toBe("\r\n");
    const state = updateTab(open("/a.md"), 1, { content: "changed" });
    expect(isDirty(activeTab(state))).toBe(true);
  });

  it("restores saved session files in one step without pulling away from edits", () => {
    const doc = (path: string) => ({
      path,
      name: path.slice(1),
      contents: path,
      revision: "r",
    });
    const restored = restoreTabs(
      INITIAL_TABS,
      [doc("/a.md"), doc("/b.md"), doc("/a.md")],
      "/a.md",
    );
    expect(paths(restored)).toEqual(["/a.md", "/b.md"]);
    expect(activeTab(restored).path).toBe("/a.md");

    const dirty = updateTab(INITIAL_TABS, 0, { content: "draft" });
    const withDraft = restoreTabs(dirty, [doc("/a.md")], "/a.md");
    expect(paths(withDraft)).toEqual([null, "/a.md"]);
    expect(activeTab(withDraft).content).toBe("draft");
  });

  it("tracks open tabs by recency across activations, replacements, and closes", () => {
    let state = open("/a.md", "/b.md", "/c.md");
    expect(recentTabs(state).map((tab) => tab.path)).toEqual([
      "/c.md",
      "/b.md",
      "/a.md",
    ]);
    state = activateTab(state, state.tabs[0].id);
    expect(recentTabs(state).map((tab) => tab.path)).toEqual([
      "/a.md",
      "/c.md",
      "/b.md",
    ]);
    // Replacing a tab keeps its position in the recency order.
    state = replaceTab(state, state.tabs[0].id, file("/d.md"));
    expect(recentTabs(state).map((tab) => tab.path)).toEqual([
      "/d.md",
      "/c.md",
      "/b.md",
    ]);
    state = removeTab(state, state.tabs[2].id);
    expect(recentTabs(state).map((tab) => tab.path)).toEqual([
      "/d.md",
      "/b.md",
    ]);
  });
});

describe("history", () => {
  it("goes back and forward like a browser", () => {
    const [, b] = [file("/a.md"), file("/b.md")];
    let state = open("/a.md");
    const visit = (note: ReturnType<typeof file>, way?: "back" | "forward") => {
      const current = activeTab(state);
      state = replaceTab(state, current.id, {
        ...note,
        ...historyAfter(current, way),
      });
    };
    visit(b);
    expect(activeTab(state).back).toEqual(["/a.md"]);
    visit(file("/a.md"), "back");
    expect(activeTab(state)).toMatchObject({ back: [], forward: ["/b.md"] });
    visit(b, "forward");
    expect(activeTab(state)).toMatchObject({ back: ["/a.md"], forward: [] });
    visit(file("/a.md"), "back");
    visit(file("/c.md"));
    // Going somewhere new forgets the way forward.
    expect(activeTab(state)).toMatchObject({ back: ["/a.md"], forward: [] });
  });
});
