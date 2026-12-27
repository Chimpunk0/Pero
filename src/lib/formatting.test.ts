import { afterEach, describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";
import {
  insertLink,
  insertPageBreak,
  toggleMark,
  toggleTask,
} from "./formatting";

let view: EditorView;
afterEach(() => view.destroy());

/** Runs a command. `|` marks the cursor, or both ends of the selection. */
function run(command: Command, marked: string): string {
  const [before, ...rest] = marked.split("|");
  const doc = before + rest.join("");
  const head = before.length + (rest.length > 1 ? rest[0].length : 0);
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.single(before.length, head),
    }),
  });
  command(view);
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc();
  return from === to
    ? `${text.slice(0, from)}|${text.slice(from)}`
    : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

describe("formatting shortcuts", () => {
  it("adds and removes bold around a selection", () => {
    expect(run(toggleMark("**"), "a |word| b")).toBe("a **|word|** b");
    expect(run(toggleMark("**"), "a **|word|** b")).toBe("a |word| b");
    expect(run(toggleMark("**"), "a |**word**| b")).toBe("a |word| b");
  });

  it("uses the word at the cursor", () => {
    expect(run(toggleMark("**"), "a wo|rd b")).toBe("a **wo|rd** b");
    expect(run(toggleMark("**"), "a **wo|rd** b")).toBe("a wo|rd b");
  });

  it("starts formatted text where there is no word", () => {
    expect(run(toggleMark("**"), "a | b")).toBe("a **|** b");
  });

  it("does not mistake bold for italics", () => {
    expect(run(toggleMark("*"), "**|word|**")).toBe("***|word|***");
    expect(run(toggleMark("*"), "***|word|***")).toBe("**|word|**");
    expect(run(toggleMark("*"), "|***word***|")).toBe("|**word**|");
  });

  it("inserts links ready for the address or the name", () => {
    expect(run(insertLink, "see |site| now")).toBe("see [site](|) now");
    expect(run(insertLink, "see |")).toBe("see [|]()");
  });

  it("turns lines into tasks and ticks them", () => {
    expect(run(toggleTask, "buy milk|")).toBe("- [ ] buy milk|");
    expect(run(toggleTask, "- buy milk|")).toBe("- [ ] buy milk|");
    expect(run(toggleTask, "- [ ] buy milk|")).toBe("- [x] buy milk|");
    expect(run(toggleTask, "  1. [x] buy milk|")).toBe("  1. [ ] buy milk|");
    expect(run(toggleTask, "|one\n\ntwo|")).toBe("- [ ] |one\n\n- [ ] two|");
  });

  it("inserts a page break without splitting frontmatter", () => {
    expect(run(insertPageBreak, "|---\ntitle: Test\n---\n\nBody")).toBe(
      "---\ntitle: Test\n---\n\n<!-- pagebreak -->\n\n|\nBody",
    );
    expect(run(insertPageBreak, "Line one|")).toBe(
      "Line one\n\n<!-- pagebreak -->\n\n|",
    );
  });
});
