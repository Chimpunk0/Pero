import { describe, expect, it } from "vitest";
import {
  fileNameFor,
  folderOf,
  isInside,
  joinPath,
  shortFolder,
  withoutExtension,
} from "./paths";

describe("file names", () => {
  it("turns a title into a safe file name", () => {
    expect(fileNameFor("Shopping list")).toBe("Shopping list.md");
    expect(fileNameFor("notes.md")).toBe("notes.md");
    expect(fileNameFor("version 1.2")).toBe("version 1.2.md");
    expect(fileNameFor("../secret")).toBe("secret.md");
    expect(fileNameFor("a/b:c")).toBe("abc.md");
    expect(fileNameFor("  ")).toBe("Untitled.md");
  });

  it("keeps the ending of a text or code file", () => {
    expect(fileNameFor("todo.txt")).toBe("todo.txt");
    expect(fileNameFor("main.rs")).toBe("main.rs");
    expect(fileNameFor("Meeting with Dr.Novak")).toBe(
      "Meeting with Dr.Novak.md",
    );
  });

  it("follows relative paths, but never above the top folder", () => {
    expect(joinPath("/notes/a", "../b/c.md")).toBe("/notes/b/c.md");
    expect(joinPath("/a", "../../b.md")).toBe("/b.md");
    expect(joinPath("sub", "../b.md")).toBe("b.md");
    expect(joinPath("C:\\notes", "./x/y.md")).toBe("C:\\notes\\x\\y.md");
    expect(joinPath("", "x.md")).toBe("x.md");
  });

  it("handles both kinds of separators for folders and extensions", () => {
    expect(folderOf("/a/b/c.md")).toBe("/a/b");
    expect(folderOf("C:\\notes\\c.md")).toBe("C:\\notes");
    expect(shortFolder("/a/b/c/d.md")).toBe("b / c");
    expect(withoutExtension("v1.2 notes.MD")).toBe("v1.2 notes");
  });

  it("does not mistake similar folder names for a parent folder", () => {
    expect(isInside("/notes", "/notes/a.md")).toBe(true);
    expect(isInside("/notes/", "/notes/a.md")).toBe(true);
    expect(isInside("/notes", "/notes-old/a.md")).toBe(false);
  });
});
