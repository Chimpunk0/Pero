import { EditorView } from "@codemirror/view";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { MarkdownEditor } from "./MarkdownEditor";

afterEach(cleanup);

// Every kind of formatting Live mode knows, including unusual places for it.
const NOTE = `---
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

> [!tip] Callout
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

it("shows a note with every kind of formatting as before", () => {
  expect(rows(open(NOTE)).join("\n")).toMatchSnapshot();
});

// Only what changes is recorded, so the list stays readable.
it("reveals the same Markdown as before for a cursor in each line", () => {
  const view = open(NOTE);
  const untouched = new Set(rows(view));
  const revealed: Record<string, string[]> = {};
  for (let number = 1; number <= view.state.doc.lines; number += 1) {
    const { from, length, text } = view.state.doc.line(number);
    for (const [place, offset] of [
      ["start", 0],
      ["middle", Math.floor(length / 2)],
      ["end", length],
    ] as const) {
      if (offset === 0 && place !== "start") continue;
      view.dispatch({ selection: { anchor: from + offset } });
      revealed[`${number} ${place}: ${text}`] = rows(view)
        .filter((row) => !untouched.has(row))
        // The line with the cursor looks like this everywhere.
        .map((row) => row.replace("cm-activeLine ", ""));
    }
  }
  expect(revealed).toMatchSnapshot();
});

it("reveals the same Markdown as before for a selection", () => {
  const view = open(NOTE);
  view.dispatch({
    selection: { anchor: NOTE.indexOf("A quote"), head: NOTE.indexOf("E =") },
  });
  expect(rows(view).join("\n")).toMatchSnapshot();
});

it("updates blocks below the place that is edited", () => {
  const view = open(NOTE);
  const start = NOTE.indexOf("- plain item");
  const before = rows(view);
  // Three backticks turn everything below into code, up to the next fence.
  view.dispatch({ changes: { from: start, insert: "```\n" } });
  const { contentDOM } = view;
  expect(contentDOM.querySelector(".cm-live-callout")).toBeNull();
  expect(contentDOM.querySelector(".cm-live-math")).toBeNull();
  view.dispatch({
    changes: { from: start, to: start + 4 },
    selection: { anchor: 0 },
  });
  view.dispatch({ selection: { anchor: NOTE.indexOf("\n# Heading") } });
  expect(rows(view)).toEqual(before);
});
