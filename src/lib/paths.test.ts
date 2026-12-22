import { describe, expect, it } from "vitest";
import { fileNameFor, isInside } from "./paths";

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

  it("does not mistake similar folder names for a parent folder", () => {
    expect(isInside("/notes", "/notes/a.md")).toBe(true);
    expect(isInside("/notes/", "/notes/a.md")).toBe(true);
    expect(isInside("/notes", "/notes-old/a.md")).toBe(false);
  });
});
