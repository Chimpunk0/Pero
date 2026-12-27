import { describe, expect, it } from "vitest";
import {
  collectLocalImageTargets,
  computePropertyEdit,
  readPdfSettings,
} from "./pdfSettings";

function apply(
  text: string,
  edit: { from: number; to: number; insert: string } | null,
): string {
  if (!edit) return text;
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
}

describe("pdfSettings", () => {
  const defaults = { pdfStyle: "academic" as const, pdfPaper: "a4" as const };

  it("reads defaults when a note has no frontmatter", () => {
    expect(readPdfSettings("# Hello\n", defaults)).toEqual({
      style: "academic",
      paper: "a4",
      fontSize: 10.5,
      hasCustomFontSize: false,
      margins: "normal",
      spacing: "normal",
      template: null,
      toc: false,
      numbering: false,
      cover: false,
      editable: true,
    });
  });

  it("reads pdf-* properties from simple frontmatter", () => {
    const md = [
      "---",
      "title: My Report",
      "pdf-style: report",
      "pdf-paper: us-letter",
      "pdf-font-size: 11.5pt",
      "pdf-margins: wide",
      "pdf-spacing: relaxed",
      "pdf-template: styles/school.typ",
      "pdf-toc: true",
      "pdf-numbering: true",
      "pdf-cover: true",
      "---",
      "",
      "Body",
    ].join("\n");
    expect(readPdfSettings(md, defaults)).toEqual({
      style: "report",
      paper: "us-letter",
      fontSize: 11.5,
      hasCustomFontSize: true,
      margins: "wide",
      spacing: "relaxed",
      template: "styles/school.typ",
      toc: true,
      numbering: true,
      cover: true,
      editable: true,
    });
  });

  it("marks complex YAML frontmatter as not editable and refuses to rewrite it", () => {
    const md = "---\nmeta:\n  nested: { a: 1 }\n---\nBody";
    expect(readPdfSettings(md, defaults).editable).toBe(false);
    expect(computePropertyEdit(md, "pdf-toc", "true")).toBeNull();
  });

  it("creates, updates, and removes a single property cleanly", () => {
    const created = apply(
      "Hello world",
      computePropertyEdit("Hello world", "pdf-style", "report"),
    );
    expect(created).toBe("---\npdf-style: report\n---\n\nHello world");

    const updated = apply(
      created,
      computePropertyEdit(created, "pdf-style", "clean"),
    );
    expect(updated).toBe("---\npdf-style: clean\n---\n\nHello world");

    const added = apply(
      updated,
      computePropertyEdit(updated, "pdf-toc", "true"),
    );
    expect(added).toBe(
      "---\npdf-style: clean\npdf-toc: true\n---\n\nHello world",
    );

    const removed = apply(added, computePropertyEdit(added, "pdf-toc", null));
    expect(removed).toBe("---\npdf-style: clean\n---\n\nHello world");

    const listInput = "---\npdf-style:\n  - a\n  - b\ntitle: Keep\n---\nBody";
    const listReplaced = apply(
      listInput,
      computePropertyEdit(listInput, "pdf-style", "report"),
    );
    expect(listReplaced).toBe("---\npdf-style: report\ntitle: Keep\n---\nBody");
  });

  it("collects Obsidian and standard local images while ignoring code blocks and remote URLs", () => {
    const md = [
      "![[Pasted image 1.png|300]]",
      "![[Note Embed]]",
      "![diagram](./figs/arch.svg)",
      "![remote](https://example.com/pic.png)",
      "```md",
      "![[InsideCode.png]]",
      "```",
    ].join("\n");
    expect(collectLocalImageTargets(md)).toEqual([
      "Pasted image 1.png",
      "./figs/arch.svg",
    ]);
  });
});
