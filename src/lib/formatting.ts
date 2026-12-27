import { EditorSelection, type ChangeSpec } from "@codemirror/state";
import type { Command } from "@codemirror/view";
import { frontmatterLength } from "./frontmatter";

/** Adds or removes marks such as `**` around the selection or current word. */
export function toggleMark(mark: string): Command {
  return (view) => {
    const { state } = view;
    const size = mark.length;
    const change = state.changeByRange((range) => {
      const word = range.empty ? state.wordAt(range.head) : null;
      const from = word?.from ?? range.from;
      const to = word?.to ?? range.to;
      const inside = state.sliceDoc(from, to);
      const before = state.sliceDoc(Math.max(0, from - size), from);
      const after = state.sliceDoc(to, to + size);
      // `*` next to another `*` belongs to bold text, not to italics.
      const single = mark.length === 1;
      const partOfLonger =
        single &&
        state.sliceDoc(Math.max(0, from - 2), from) === mark + mark &&
        state.sliceDoc(Math.max(0, from - 3), from) !== mark.repeat(3);

      if (before === mark && after === mark && !partOfLonger) {
        return {
          changes: [
            { from: from - size, to: from },
            { from: to, to: to + size },
          ],
          range: EditorSelection.range(range.anchor - size, range.head - size),
        };
      }
      if (
        inside.length > size * 2 &&
        inside.startsWith(mark) &&
        inside.endsWith(mark) &&
        !(
          single &&
          inside.startsWith(mark + mark) &&
          !inside.startsWith(mark.repeat(3))
        )
      ) {
        return {
          changes: [
            { from, to: from + size },
            { from: to - size, to },
          ],
          range: EditorSelection.range(from, to - size * 2),
        };
      }
      return {
        changes: [
          { from, insert: mark },
          { from: to, insert: mark },
        ],
        range: EditorSelection.range(range.anchor + size, range.head + size),
      };
    });
    view.dispatch(state.update(change, { userEvent: "input" }));
    return true;
  };
}

/** Turns the selection into `[selection]()` with the cursor on the address. */
export const insertLink: Command = (view) => {
  const { state } = view;
  view.dispatch(
    state.update(
      state.changeByRange((range) => {
        const text = state.sliceDoc(range.from, range.to);
        const cursor = text ? range.to + 3 : range.from + 1;
        return {
          changes: {
            from: range.from,
            to: range.to,
            insert: `[${text}]()`,
          },
          range: EditorSelection.cursor(cursor),
        };
      }),
      { userEvent: "input" },
    ),
  );
  return true;
};

/** Text becomes a task, and a task switches between open and done. */
export const toggleTask: Command = (view) => {
  const { state } = view;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (
      let number = state.doc.lineAt(range.from).number;
      number <= last;
      number += 1
    ) {
      if (seen.has(number)) continue;
      seen.add(number);
      const line = state.doc.line(number);
      if (!line.text.trim() && last !== number) continue;
      const task = /^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)\]/.exec(line.text);
      if (task) {
        const at = line.from + task[1].length;
        changes.push({
          from: at,
          to: at + 1,
          insert: task[2] === " " ? "x" : " ",
        });
        continue;
      }
      const list = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(line.text);
      const indent = /^\s*/.exec(line.text)![0].length;
      changes.push(
        list
          ? { from: line.from + list[0].length, insert: "[ ] " }
          : { from: line.from + indent, insert: "- [ ] " },
      );
    }
  }
  const change = state.changes(changes);
  view.dispatch({
    changes: change,
    selection: state.selection.map(change, 1),
    userEvent: "input.task",
  });
  return true;
};

/** Inserts a standalone page-break marker recognized by PDF preview and export. */
export const insertPageBreak: Command = (view) => {
  const { state } = view;
  const docText = state.doc.toString();
  const fmEnd = frontmatterLength(docText);
  const rawHead = state.selection.main.head;
  const marker = "<!-- pagebreak -->";

  // Never insert inside YAML frontmatter; place cleanly right after it instead.
  if (fmEnd > 0 && rawHead <= fmEnd) {
    const afterFm = Math.min(fmEnd + 1, state.doc.length);
    const hasNewlineAfter = docText[fmEnd] === "\n";
    const insert = `${hasNewlineAfter ? "\n" : "\n\n"}${marker}\n\n`;
    const cursor = afterFm + insert.length;
    view.dispatch({
      changes: { from: afterFm, to: afterFm, insert },
      selection: EditorSelection.cursor(cursor),
      userEvent: "input",
    });
    return true;
  }

  const line = state.doc.lineAt(rawHead);
  let from = line.to;
  let insert = `\n\n${marker}\n\n`;
  if (line.text.trim() === "") {
    from = line.from;
    const prevBlank =
      line.number === 1 || state.doc.line(line.number - 1).text.trim() === "";
    insert = `${prevBlank ? "" : "\n"}${marker}\n\n`;
  }
  const cursor = from + insert.length;
  view.dispatch({
    changes: { from, to: line.to, insert },
    selection: EditorSelection.cursor(cursor),
    userEvent: "input",
  });
  return true;
};
