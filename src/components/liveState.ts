import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

// A freshly opened note is shown completely formatted. Markdown appears once
// the user places the cursor, selects, or types something.
const startEditing = StateEffect.define<null>();
export const editingState = StateField.define<boolean>({
  create: () => false,
  update: (value, transaction) =>
    value ||
    transaction.docChanged ||
    transaction.selection !== undefined ||
    transaction.effects.some((effect) => effect.is(startEditing)),
  provide: () =>
    EditorView.focusChangeEffect.of((_state, focusing) =>
      focusing ? startEditing.of(null) : null,
    ),
});

/** Whether the Markdown between two places is shown, because of the cursor. */
export function selectionTouches(state: EditorState, from: number, to: number) {
  if (!state.field(editingState, false)) return false;
  return state.selection.ranges.some((range) =>
    range.empty
      ? range.head >= from && range.head <= to
      : range.from < to && range.to > from,
  );
}
