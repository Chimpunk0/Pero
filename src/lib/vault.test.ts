import { describe, expect, it } from "vitest";
import type { VaultFile } from "../types";
import {
  buildTree,
  foldersAbove,
  indexVault,
  linkTextFor,
  resolveFile,
  splitLink,
  visibleRows,
} from "./vault";

const vaultOf = (...files: string[]) =>
  files.map((relative): VaultFile => ({
    path: `/vault/${relative}`,
    relative,
    kind: relative.endsWith(".md") ? "note" : "image",
  }));

describe("the file tree", () => {
  const files = vaultOf(
    "Note 10.md",
    "Note 2.md",
    "b/Deep/x.md",
    "A/one.md",
    "photo.png",
  );

  it("lists folders first, in natural order, without pictures", () => {
    const rows = visibleRows(buildTree(files), new Set());
    expect(rows.map((row) => row.name)).toEqual([
      "A",
      "b",
      "Note 2",
      "Note 10",
    ]);
  });

  it("shows the contents of expanded folders only", () => {
    const rows = visibleRows(buildTree(files), new Set(["b", "b/Deep"]));
    expect(rows.map((row) => [row.name, row.depth])).toEqual([
      ["A", 0],
      ["b", 0],
      ["Deep", 1],
      ["x", 2],
      ["Note 2", 0],
      ["Note 10", 0],
    ]);
  });

  it("knows the folders to open around a file", () => {
    expect(foldersAbove("a/b/c.md")).toEqual(["a", "a/b"]);
    expect(foldersAbove("c.md")).toEqual([]);
  });
});

describe("links between notes", () => {
  const files = vaultOf(
    "Home.md",
    "Projects/Plan.md",
    "Projects/Sub/Plan.md",
    "Journal/Plan.md",
    "Journal/cafe\u0301.md",
    "assets/map.png",
  );
  const index = indexVault(files);
  const find = (target: string, from: string | null = "Home.md") =>
    resolveFile(index, target, from)?.relative ?? null;

  it("finds notes by name, whatever the case or spelling of accents", () => {
    expect(find("home")).toBe("Home.md");
    expect(find("Home.md")).toBe("Home.md");
    expect(find("café")).toBe("Journal/cafe\u0301.md");
    expect(find("map.png")).toBe("assets/map.png");
    expect(find("Nowhere")).toBeNull();
    expect(find("")).toBeNull();
  });

  it("prefers the note beside the link when names repeat", () => {
    expect(find("Plan", "Journal/today.md")).toBe("Journal/Plan.md");
    expect(find("Plan", "Projects/Sub/today.md")).toBe("Projects/Sub/Plan.md");
    expect(find("Sub/Plan")).toBe("Projects/Sub/Plan.md");
    expect(find("Projects/Plan", "Journal/today.md")).toBe("Projects/Plan.md");
  });

  it("follows relative paths, and never matches another folder by accident", () => {
    expect(find("./Plan.md", "Journal/today.md")).toBe("Journal/Plan.md");
    expect(find("../Home.md", "Journal/today.md")).toBe("Home.md");
    expect(find("../Plan.md", "Projects/Sub/today.md")).toBe(
      "Projects/Plan.md",
    );
    expect(find("../Missing.md", "Journal/today.md")).toBeNull();
  });

  it("prefers a note to a text file with the same name", () => {
    const [note] = vaultOf("README.md");
    const text: VaultFile = {
      path: "/vault/readme",
      relative: "readme",
      kind: "text",
    };
    const index = indexVault([note, text]);
    expect(resolveFile(index, "README", null)).toBe(note);
  });

  it("writes the shortest link that is still clear", () => {
    expect(linkTextFor(index, files[0])).toBe("Home");
    expect(linkTextFor(index, files[1])).toBe("Projects/Plan");
  });

  it("separates the heading from the note", () => {
    expect(splitLink("Plan#Week 1")).toEqual({
      target: "Plan",
      section: "Week 1",
    });
    expect(splitLink("#Later")).toEqual({ target: "", section: "Later" });
    expect(splitLink("Plan")).toEqual({ target: "Plan", section: "" });
  });
});
