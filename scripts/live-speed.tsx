// Measures how long the editor takes for one key press or cursor move.
//
// Run `npm run dev` and open http://localhost:1420/scripts/live-speed.html in
// Safari, which draws pages the same way as Pero does on a Mac. The page is
// only for development and never becomes part of the app.

import { EditorView } from "@codemirror/view";
import { createRoot } from "react-dom/client";
import { MarkdownEditor } from "../src/components/MarkdownEditor";
import "katex/dist/katex.min.css";
import "../src/styles/theme.css";
import "../src/styles/layout.css";
import "../src/styles/controls.css";
import "../src/styles/note.css";

const SENTENCES = `This is an ordinary paragraph with **some** formatted
words and a [[Link]] in it, about as long as in a real note. It goes on for a
while, mentions a #tag, and finally ends here. `;

/** Mostly text, like most notes. */
const TEXT = `## Section

${(SENTENCES.repeat(2) + "\n\n").repeat(4)}- one point
- another *point*

> [!tip] A callout
> with text

`;

/** Far more tables, callouts and formulas than anybody would use. */
const BLOCKS = `## Section

Some **bold** text with *style*, a [[Link]], \`code\` and a [site](https://example.com).

- [ ] task one
- [x] task two with ==marks==
- plain #tag

> a quote

| A | B |
| --- | --- |
| 1 | 2 |

> [!tip] A callout
> with text

$$
E = mc^2
$$

`;
const SIZES = [100, 300, 1000];
const ROUNDS = 25;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const median = (list: number[]) =>
  list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

/** Runs something several times and returns the usual time in milliseconds. */
async function measure(view: EditorView, action: (round: number) => void) {
  const times: number[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    const start = performance.now();
    action(round);
    // Asking for the height makes the browser finish the layout.
    void view.contentDOM.offsetHeight;
    times.push(performance.now() - start);
    await pause(20);
  }
  return median(times);
}

async function test(section: string, kilobytes: number, livePreview: boolean) {
  const host = document.createElement("div");
  host.style.cssText = "position: fixed; inset: 50% 0 0 0";
  document.body.append(host);
  const root = createRoot(host);
  root.render(
    <MarkdownEditor
      value={section.repeat(Math.ceil((kilobytes * 1024) / section.length))}
      isDark={false}
      livePreview={livePreview}
      onChange={() => undefined}
    />,
  );
  await pause(300);
  const view = EditorView.findFromDOM(host)!;
  view.focus();
  // The worst place is the end, once the whole note has been read.
  for (let step = 0; step < 12; step += 1) {
    view.dispatch({
      selection: { anchor: view.state.doc.length },
      scrollIntoView: true,
    });
    await pause(200);
  }
  const place = view.state.doc.length;
  view.dispatch({ changes: { from: place, insert: "x".repeat(ROUNDS + 1) } });
  const move = await measure(view, (round) =>
    view.dispatch({ selection: { anchor: place + round } }),
  );
  const type = await measure(view, (round) =>
    view.dispatch({
      changes: { from: place + round, insert: "x" },
      selection: { anchor: place + round + 1 },
      userEvent: "input.type",
    }),
  );
  root.unmount();
  host.remove();
  return { move, type };
}

const output = document.createElement("pre");
output.style.cssText = "margin: 24px; font: 15px/1.6 ui-monospace, monospace";
document.getElementById("root")!.append(output);
const print = (line: string) => {
  output.textContent += `${line}\n`;
};

print("Milliseconds. One frame on the screen is 16.\n");
print("Note      Mode      Size    Move cursor   Type");
for (const [name, section] of [
  ["Text", TEXT],
  ["Blocks", BLOCKS],
])
  for (const live of [false, true])
    for (const size of SIZES) {
      const { move, type } = await test(section, size, live);
      print(
        [
          name.padEnd(9),
          (live ? "Live" : "Source").padEnd(8),
          `${size} KB`.padStart(7),
          String(Math.round(move)).padStart(12),
          String(Math.round(type)).padStart(7),
        ].join(" "),
      );
    }
print("\nDone.");
