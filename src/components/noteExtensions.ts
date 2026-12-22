import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { StateField, type EditorState, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { frontmatterLength } from "../lib/frontmatter";
import { noteContext } from "../lib/noteContext";
import { allowedInName } from "../lib/paths";

/** Where the properties at the top of a note end, or 0 without any. */
export function propertiesEnd(doc: Text): number {
  // CodeMirror counts every line break as one character, whatever is on disk.
  return frontmatterLength(doc.sliceString(0, 65_536, "\n"));
}

class NoteTitle extends WidgetType {
  constructor(readonly title: string) {
    super();
  }
  eq(other: NoteTitle) {
    return other.title === this.title;
  }
  toDOM() {
    const title = document.createElement("div");
    title.className = "inline-title";
    title.textContent = this.title;
    return title;
  }
}

/** The title of a note without a file yet. Typing in it names the note. */
class EditableTitle extends WidgetType {
  constructor(
    readonly title: string,
    readonly onRename: (title: string) => void,
  ) {
    super();
  }
  eq(other: EditableTitle) {
    return other.title === this.title;
  }
  toDOM(view: EditorView) {
    const input = document.createElement("input");
    input.className = "inline-title";
    input.value = this.title;
    input.placeholder = "Untitled";
    input.spellcheck = false;
    input.setAttribute("aria-label", "Note name");
    input.addEventListener("input", () => {
      const allowed = allowedInName(input.value);
      if (allowed !== input.value) input.value = allowed;
      this.onRename(input.value);
    });
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (!["Enter", "Escape", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      view.focus();
    });
    return input;
  }
  updateDOM(input: HTMLElement) {
    if (!(input instanceof HTMLInputElement)) return false;
    // While somebody is typing, the field knows best.
    if (document.activeElement !== input) input.value = this.title;
    return true;
  }
  ignoreEvent() {
    return true;
  }
}

/** Selects the name of a note that can still be named. */
export function focusTitle(view: EditorView): boolean {
  const input =
    view.contentDOM.querySelector<HTMLInputElement>("input.inline-title");
  if (!input) return false;
  view.scrollDOM.scrollTop = 0;
  input.focus();
  input.select();
  return true;
}

/** Shows the file name as a large title that scrolls along with the text. */
export function noteTitle(title: string, onRename?: (title: string) => void) {
  return EditorView.decorations.of(
    Decoration.set(
      Decoration.widget({
        widget: onRename
          ? new EditableTitle(title, onRename)
          : new NoteTitle(title),
        block: true,
        side: -10,
      }).range(0),
    ),
  );
}

// Without this, Markdown reads the last property as a large heading.
function propertyLines(state: EditorState) {
  const end = propertiesEnd(state.doc);
  if (!end) return Decoration.none;
  const line = Decoration.line({ class: "cm-property-line" });
  const last = state.doc.lineAt(end).number;
  return Decoration.set(
    Array.from({ length: last }, (_, index) =>
      line.range(state.doc.line(index + 1).from),
    ),
  );
}

export const sourceProperties = StateField.define({
  create: propertyLines,
  update: (value, transaction) =>
    transaction.docChanged ? propertyLines(transaction.state) : value,
  provide: (field) => EditorView.decorations.from(field),
});

/** Suggests notes from the folder after typing `[[`. */
export function completeNoteLink(
  context: CompletionContext,
): CompletionResult | null {
  const typed = context.matchBefore(/\[\[[^[\]\n|#]*$/);
  if (!typed) return null;
  const { suggestions } = context.state.facet(noteContext);
  if (suggestions.length === 0) return null;
  const options = suggestions.map(({ link, folder }): Completion => ({
    label: link,
    detail: folder,
    apply(view, _completion, from, to) {
      // The closing brackets are usually there already.
      const closed = view.state.sliceDoc(to, to + 2) === "]]";
      view.dispatch({
        changes: { from, to, insert: closed ? link : `${link}]]` },
        selection: { anchor: from + link.length + 2 },
        userEvent: "input.complete",
      });
    },
  }));
  return { from: typed.from + 2, options, validFor: /^[^[\]\n|#]*$/ };
}

export const noteLinkCompletion = autocompletion({
  override: [completeNoteLink],
  icons: false,
});
