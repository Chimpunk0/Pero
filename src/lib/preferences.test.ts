import { describe, expect, it } from "vitest";
import {
  addRecentFile,
  DEFAULT_PREFERENCES,
  normalizePreferences,
  removeRecentFile,
} from "./preferences";

describe("preferences", () => {
  it("clamps writing sizes and migrates old preferences", () => {
    expect(
      normalizePreferences({
        theme: "dark",
        viewMode: "source",
        recentFiles: [],
      }),
    ).toEqual({ ...DEFAULT_PREFERENCES, theme: "dark", viewMode: "source" });
    expect(
      normalizePreferences({ fontSize: 100, writingWidth: -1 }),
    ).toMatchObject({ fontSize: 24, writingWidth: 600 });
    expect(
      normalizePreferences({ fontSize: NaN, writingWidth: Infinity }),
    ).toMatchObject({ fontSize: 16, writingWidth: 700 });
  });
  it("uses safe defaults for malformed data", () => {
    expect(normalizePreferences("broken")).toEqual(DEFAULT_PREFERENCES);
    expect(normalizePreferences({ theme: "neon", viewMode: "pages" })).toEqual(
      DEFAULT_PREFERENCES,
    );
  });

  it("keeps valid hotkeys and vaults only", () => {
    expect(
      normalizePreferences({
        ribbonOpen: 1,
        hotkeys: { new: "Mod+J", save: 4, palette: "" },
        addedVaults: ["/vault", null, ""],
      }),
    ).toEqual({
      ...DEFAULT_PREFERENCES,
      hotkeys: { new: "Mod+J", palette: "" },
      addedVaults: ["/vault"],
    });
    expect(normalizePreferences({ hotkeys: ["x"] }).hotkeys).toEqual({});
  });

  it("keeps a saved writing width instead of the new default", () => {
    expect(normalizePreferences({ writingWidth: 820 }).writingWidth).toBe(820);
  });

  it("ignores damaged session details without losing the rest", () => {
    expect(
      normalizePreferences({
        theme: "dark",
        vaultPath: "",
        sidebarOpen: "yes",
        sidebarWidth: 9999,
        autoSave: "true",
        openFiles: ["/a.md", 7, "", null, "/b.md"],
        activeFile: {},
      }),
    ).toEqual({
      ...DEFAULT_PREFERENCES,
      theme: "dark",
      sidebarWidth: 480,
      openFiles: ["/a.md", "/b.md"],
    });
  });

  it("accepts non-default view modes", () => {
    expect(normalizePreferences({ viewMode: "split" }).viewMode).toBe("split");
  });

  it("moves reopened files to the front without duplicates", () => {
    const first = addRecentFile([], { path: "/notes/a.md", name: "a.md" }, 1);
    const second = addRecentFile(
      first,
      { path: "/notes/b.md", name: "b.md" },
      2,
    );
    const reopened = addRecentFile(
      second,
      { path: "/notes/a.md", name: "a.md" },
      3,
    );
    expect(reopened.map((file) => file.name)).toEqual(["a.md", "b.md"]);
  });

  it("caps the recent list at ten items", () => {
    let files = DEFAULT_PREFERENCES.recentFiles;
    for (let index = 0; index < 15; index += 1) {
      files = addRecentFile(
        files,
        { path: `/notes/${index}.md`, name: `${index}.md` },
        index,
      );
    }
    expect(files).toHaveLength(10);
    expect(files[0].name).toBe("14.md");
  });

  it("removes a recent file without affecting the others", () => {
    const files = [
      { path: "/a.md", name: "a.md", openedAt: 2 },
      { path: "/b.md", name: "b.md", openedAt: 1 },
    ];
    expect(removeRecentFile(files, "/a.md")).toEqual([files[1]]);
  });
});
