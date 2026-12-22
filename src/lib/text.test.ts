import { describe, expect, it } from "vitest";
import {
  frontmatterLength,
  parseProperties,
  withoutFrontmatter,
} from "./frontmatter";
import { fuzzyMatch } from "./fuzzy";
import { findSection, readOutline } from "./outline";
import { folderOf, joinPath, shortFolder, withoutExtension } from "./paths";

describe("frontmatter", () => {
  it("only counts at the very top of a note", () => {
    expect(withoutFrontmatter("---\na: 1\n---\n\nText")).toBe("\nText");
    expect(withoutFrontmatter("---\r\na: 1\r\n---\r\nText")).toBe("Text");
    expect(frontmatterLength("---\n---\nText")).toBe(7);
    expect(frontmatterLength("Text\n---\na: 1\n---")).toBe(0);
    expect(frontmatterLength("---\nnever closed")).toBe(0);
  });

  it("reads the shapes Obsidian writes", () => {
    expect(
      parseProperties(
        '---\ntags:\n  - a\n  - "b c"\naliases: [One, "Two, three"]\nurl: https://example.com/x:y\nempty:\n# note\n---',
      ),
    ).toEqual([
      { name: "tags", values: ["a", "b c"], isList: true },
      { name: "aliases", values: ["One", "Two, three"], isList: true },
      { name: "url", values: ["https://example.com/x:y"], isList: false },
      { name: "empty", values: [], isList: false },
    ]);
  });

  it("leaves complicated YAML to the plain view", () => {
    expect(parseProperties("---\na:\n  b: 1\n---")).toBeNull();
    expect(parseProperties("---\ntext: |\n  long\n---")).toBeNull();
  });
});

describe("outline", () => {
  const note = [
    "---",
    "title: x",
    "---",
    "# One **bold**",
    "```",
    "# not a heading",
    "```",
    "#tag",
    "## Two ##",
    "Underlined",
    "===",
    "text ^block-1",
  ].join("\n");

  it("lists real headings with their lines", () => {
    expect(readOutline(note)).toEqual([
      { level: 1, text: "One bold", line: 4 },
      { level: 2, text: "Two", line: 9 },
      { level: 1, text: "Underlined", line: 10 },
    ]);
  });

  it("finds the place a link points to", () => {
    expect(findSection(note, "two")).toBe(9);
    expect(findSection(note, "One bold#Two")).toBe(9);
    expect(findSection(note, "^block-1")).toBe(12);
    expect(findSection(note, "missing")).toBeNull();
  });
});

describe("fuzzy search", () => {
  const best = (query: string, ...names: string[]) =>
    names
      .map((name) => ({ name, match: fuzzyMatch(query, name) }))
      .filter(({ match }) => match)
      .sort((a, b) => b.match!.score - a.match!.score)
      .map(({ name }) => name);

  it("prefers whole words, then the first letters of words", () => {
    expect(best("plan", "Explanation", "Garden plan")).toEqual([
      "Garden plan",
      "Explanation",
    ]);
    expect(best("gs", "things", "Getting Started")[0]).toBe("Getting Started");
    // The better place counts, even when it is not the first one.
    expect(fuzzyMatch("plan", "Explain plan")?.positions[0]).toBe(8);
    expect(best("xyz", "Garden plan")).toEqual([]);
  });

  it("reports the letters to highlight", () => {
    expect(fuzzyMatch("gp", "Garden plan")?.positions).toEqual([0, 7]);
  });
});

describe("paths", () => {
  it("handles both kinds of separators", () => {
    expect(folderOf("/a/b/c.md")).toBe("/a/b");
    expect(folderOf("C:\\notes\\c.md")).toBe("C:\\notes");
    expect(joinPath("/a/b", "../c d.md")).toBe("/a/c d.md");
    expect(joinPath("C:\\notes", "./x/y.md")).toBe("C:\\notes\\x\\y.md");
    expect(joinPath("", "x.md")).toBe("x.md");
    expect(shortFolder("/a/b/c/d.md")).toBe("b / c");
    expect(withoutExtension("v1.2 notes.MD")).toBe("v1.2 notes");
  });
});
