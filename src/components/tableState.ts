import {
  Annotation,
  StateEffect,
  StateField,
  Text,
  type EditorState,
} from "@codemirror/state";

/** Text for the note. Its lines are joined as the file does it when saving. */
export const tableLines = (text: string) => Text.of(text.split("\n"));

/** Marks changes made by the table itself, which already has the focus. */
export const byTable = Annotation.define<boolean>();

export const showMarkdown = StateEffect.define<number>();

/** The lines around a position, up to the next empty line on both sides. */
function blockAround(doc: Text, position: number) {
  let first = doc.lineAt(position);
  let last = first;
  while (first.text.trim() && first.number > 1) {
    const above = doc.line(first.number - 1);
    if (!above.text.trim()) break;
    first = above;
  }
  while (last.text.trim() && last.number < doc.lines) {
    const below = doc.line(last.number + 1);
    if (!below.text.trim()) break;
    last = below;
  }
  return { from: first.from, to: last.to };
}

/**
 * Tables are shown as a grid. The exception is a table being typed as
 * Markdown: it stays text until the cursor leaves it.
 */
export const typedBlock = StateField.define<{
  from: number;
  to: number;
} | null>({
  create: () => null,
  update(value, transaction) {
    if (transaction.annotation(byTable)) return null;
    const { head } = transaction.newSelection.main;
    for (const effect of transaction.effects)
      if (effect.is(showMarkdown))
        return blockAround(transaction.newDoc, effect.value);
    const typed =
      (transaction.isUserEvent("input") || transaction.isUserEvent("delete")) &&
      !transaction.isUserEvent("input.paste") &&
      !transaction.isUserEvent("input.drop");
    if (transaction.docChanged && typed)
      return blockAround(transaction.newDoc, head);
    if (!value) return null;
    const from = transaction.changes.mapPos(value.from, -1);
    const to = transaction.changes.mapPos(value.to, 1);
    return head >= from && head <= to ? { from, to } : null;
  },
});

export function isTableText(state: EditorState, from: number, to: number) {
  const typed = state.field(typedBlock, false);
  if (typed && typed.from <= to && typed.to >= from) return true;
  // A search result inside a table has to be visible.
  const { main } = state.selection;
  return !main.empty && main.from >= from && main.to <= to;
}
