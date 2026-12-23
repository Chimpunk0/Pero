import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownEditor } from "./MarkdownEditor";

// CodeMirror gives its first parse a 20 ms Date budget, which can flake on a
// busy machine. Freezing only Date keeps real timers working while finishing
// the initial parse deterministically.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

// Every kind of formatting Live mode knows, including unusual places for it.
// Two short notes, because CodeMirror only draws what fits on the screen.
const TEXT = `---
title: Test
tags: [one, two]
---

# Heading **bold**

Setext heading
===

Text with **bold**, *italic*, ***both***, ~~gone~~, ==marked== and \`code\`.
A [[Note|wiki link]], a #tag, a [site](https://example.com "title"),
a [note](Other%20note.md), [sic], \\*escaped\\* and $x^2$.

- plain item
- item with $a_1$ and **bold**
  - nested *item*
- [ ] open task
- [x] done task
1. [ ] numbered task
2. second

> A quote with **bold**
> and a second line
`;
const BLOCKS = `> [!tip] Callout
> with **text**

$$
E = mc^2
$$

![Picture](picture.png)

Text above
![Between](two.png)
text below

\`\`\`js
const code = "**not bold**";
\`\`\`

- list with code
  \`\`\`
  inside
  \`\`\`

    indented code

| A | B |
| --- | ---: |
| **1** | [[Link]] |

* * *

The [[end]] of the *note*
`;

function open(text: string) {
  const { getByLabelText } = render(
    createElement(MarkdownEditor, {
      value: text,
      isDark: false,
      livePreview: true,
      onChange: () => undefined,
    }),
  );
  return EditorView.findFromDOM(
    getByLabelText("Markdown live preview editor"),
  )!;
}

/** What is on the screen, one entry per line or block. */
const rows = (view: EditorView) =>
  Array.from(view.contentDOM.children, (row) => {
    const copy = row.cloneNode(true) as HTMLElement;
    // The inside of a formula is up to KaTeX, and very long.
    for (const formula of copy.querySelectorAll(".rendered-math"))
      formula.textContent = formula.querySelector("annotation")!.textContent;
    // CodeMirror numbers its own styles, and the numbers may change.
    return copy.outerHTML.replace(/ ?ͼ\w+/g, "").replace(/ class=""/g, "");
  });

/** Rows that look different from before, without the mark of the active line. */
const changes = (view: EditorView, before: string[]) =>
  rows(view)
    .map((row) => row.replace(" cm-activeLine", ""))
    .filter((row) => !before.includes(row));

describe.each([
  ["text", TEXT],
  ["blocks", BLOCKS],
])("Live mode for a note with %s", (_name, note) => {
  it("fits on the simulated screen", () => {
    expect(open(note).dom.querySelector(".cm-gap")).toBeNull();
  });

  it("looks as before", () => {
    expect(rows(open(note)).join("\n")).toMatchSnapshot();
  });

  // Only what changes is recorded, so the list stays readable.
  it("reveals the same Markdown as before for a cursor in each line", () => {
    const view = open(note);
    const before = rows(view);
    const revealed: Record<string, string[]> = {};
    for (let number = 1; number <= view.state.doc.lines; number += 1) {
      const { from, to, length, text } = view.state.doc.line(number);
      for (const position of new Set([from, from + (length >> 1), to])) {
        view.dispatch({ selection: { anchor: position } });
        revealed[`${number}:${position - from} ${text}`] = changes(
          view,
          before,
        );
      }
    }
    expect(revealed).toMatchSnapshot();
  });

  it("reveals the same Markdown as before for a selection", () => {
    const view = open(note);
    const before = rows(view);
    const third = Math.floor(note.length / 3);
    view.dispatch({ selection: { anchor: third, head: 2 * third } });
    expect(changes(view, before)).toMatchSnapshot();
  });
});

it("keeps what is drawn while typing above, and still finds its place", () => {
  const view = open(
    "Top\n\n- [ ] one\n- [ ] two\n\n$x$ and $x$\n\n$$\ny\n$$\n\nEnd",
  );
  const find = (selector: string) =>
    Array.from(view.dom.querySelectorAll<HTMLElement>(selector));
  const drawn = ".cm-live-checkbox, .cm-live-rendered-inline, .cm-live-math";
  const before = find(drawn);
  expect(before).toHaveLength(5);
  view.dispatch({ changes: { from: 0, insert: "More words\n\n" } });
  // Drawing a formula again takes long, and pictures would flicker.
  expect(find(drawn)).toEqual(before);
  expect(find(drawn).every((dom, index) => dom === before[index])).toBe(true);

  fireEvent.click(find(".cm-live-checkbox")[1]);
  expect(view.state.sliceDoc()).toContain("- [ ] one\n- [x] two");
  fireEvent.click(find(".cm-live-rendered-inline")[1]);
  const text = view.state.sliceDoc();
  expect(view.state.selection.main.head).toBe(text.lastIndexOf("$x$") + 1);
  fireEvent.click(find(".cm-live-math")[0]);
  expect(view.state.selection.main.head).toBe(text.indexOf("$$") + 2);
});

it("hides the address of a link that goes on in the next line", () => {
  const view = open('A [site](https://example.com\n"The title") here\n\nEnd');
  const lines = () =>
    Array.from(view.contentDOM.children, (line) => line.textContent);
  expect(lines()).toEqual(["A site", " here", "", "End"]);
  view.dispatch({ selection: { anchor: 4 } });
  expect(lines()[1]).toBe('"The title") here');
});

it("updates blocks below the place that is edited", () => {
  const view = open(`Text\n\n${BLOCKS}`);
  const before = rows(view);
  // Three backticks turn everything below into code, up to the next fence.
  view.dispatch({ changes: { from: 6, insert: "```\n" } });
  expect(view.dom.querySelector(".cm-live-callout, .cm-live-math")).toBeNull();
  view.dispatch({ changes: { from: 6, to: 10 }, selection: { anchor: 5 } });
  expect(changes(view, before)).toEqual([]);
});
