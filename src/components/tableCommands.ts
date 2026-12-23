import { syntaxTree } from "@codemirror/language";
import { EditorSelection, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { FormatId } from "../lib/shortcuts";
import { emptyTable, parseTable } from "../lib/table";
import { tableAt, tableFor } from "./tableEditor";
import { byTable, tableLines, typedBlock } from "./tableState";

/** Moving the cursor onto a table continues inside of it. */
const enterTables = EditorView.updateListener.of((update) => {
  if (!update.selectionSet && !update.focusChanged) return;
  if (update.transactions.some((step) => step.annotation(byTable))) return;
  const { view } = update;
  if (!view.hasFocus || !view.state.selection.main.empty) return;
  // CodeMirror cannot be changed again before this update is finished.
  window.setTimeout(() => {
    const { main } = view.state.selection;
    if (view.hasFocus && main.empty) tableAt(view, main.head)?.enter(main.head);
  });
});

/** The arrow keys walk into a table instead of jumping over it. */
const walkInto = (step: 1 | -1) => (view: EditorView) => {
  const { doc, selection } = view.state;
  const { head, empty } = selection.main;
  const line = doc.lineAt(head);
  const next = line.number + step;
  if (!empty || next < 1 || next > doc.lines) return false;
  // A long line can take up several rows. Leave it from the outer one only.
  const here = view.coordsAtPos(head);
  const edge = view.coordsAtPos(step < 0 ? line.from : line.to);
  if (here && edge && Math.abs(here.top - edge.top) > 4) return false;
  const table = tableAt(view, doc.line(next).from);
  if (!table || table.covers(head)) return false;
  table.enterFrom(step);
  return true;
};

/** Enter after the line with dashes turns the text into a table. */
function finishHeader(view: EditorView): boolean {
  const { state } = view;
  const { head, empty } = state.selection.main;
  if (!empty || !state.field(typedBlock, false)) return false;
  let node = syntaxTree(state).resolveInner(head, -1);
  while (node.name !== "Table" && node.parent) node = node.parent;
  if (node.name !== "Table" || node.to !== head) return false;
  const { from } = state.doc.lineAt(node.from);
  const table = parseTable(state.doc.sliceString(from, head, "\n"));
  if (table.rows.length > 1) return false;
  const row = `\n| ${table.align.map(() => "").join(" | ")} |`;
  view.dispatch({
    changes: { from: head, insert: tableLines(row) },
    selection: { anchor: head + 1 },
    annotations: byTable.of(true),
    userEvent: "input.table",
  });
  tableAt(view, from)?.edit(1, 0);
  return true;
}

/** Adds an empty table at the cursor, with empty lines around it. */
export function insertTable(view: EditorView) {
  const { state } = view;
  const { doc } = state;
  const line = doc.lineAt(state.selection.main.head);
  const blank = !line.text.trim();
  const textAt = (number: number) =>
    number >= 1 && number <= doc.lines ? doc.line(number).text.trim() : "";
  const before = blank ? (textAt(line.number - 1) ? "\n" : "") : "\n\n";
  const after = textAt(line.number + 1) ? "\n" : "";
  const from = blank ? line.from : line.to;
  const start = from + before.length;
  view.dispatch({
    changes: {
      from,
      to: line.to,
      insert: tableLines(before + emptyTable(2, 2) + after),
    },
    selection: EditorSelection.cursor(start + 2),
    annotations: byTable.of(true),
    scrollIntoView: true,
    userEvent: "input.table",
  });
  view.focus();
  tableAt(view, start)?.edit(0, 0);
}

/** Formats the cell being edited. False when no table has the focus. */
export function formatTableCell(view: EditorView, id: FormatId): boolean {
  const dom = document.activeElement?.closest<HTMLElement>(".cm-live-table");
  if (!dom || !view.contentDOM.contains(dom)) return false;
  tableFor(dom)?.format(id);
  return true;
}

export const tableEditing = [
  typedBlock,
  enterTables,
  Prec.high(
    keymap.of([
      { key: "Enter", run: finishHeader },
      { key: "ArrowUp", run: walkInto(-1) },
      { key: "ArrowDown", run: walkInto(1) },
    ]),
  ),
];
