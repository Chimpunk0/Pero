import { redo, undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  Annotation,
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  Text,
} from "@codemirror/state";
import { EditorView, keymap, WidgetType } from "@codemirror/view";
import { loadImages, renderMarkdown } from "../lib/markdown";
import type { NoteContext } from "../lib/noteContext";
import { followLink } from "../lib/noteLinks";
import type { FormatId } from "../lib/shortcuts";
import {
  addColumn,
  addRow,
  alignColumn,
  cellAt,
  cellStart,
  changeCell,
  emptyTable,
  fromField,
  hidesText,
  parseTable,
  removeColumn,
  removeRow,
  toField,
  writeTable,
  type Table,
} from "../lib/table";

/** Text for the note. Its lines are joined as the file does it when saving. */
const lines = (text: string) => Text.of(text.split("\n"));

/** Marks changes made by the table itself, which already has the focus. */
const byTable = Annotation.define<boolean>();

// ----------------------------------------------------- Table or Markdown?

const showMarkdown = StateEffect.define<number>();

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
const typedBlock = StateField.define<{ from: number; to: number } | null>({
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

// -------------------------------------------------------------- The widget

const editors = new WeakMap<HTMLElement, TableEditor>();

export class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly context: NoteContext,
  ) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source && other.context === this.context;
  }
  toDOM(view: EditorView) {
    return new TableEditor(view, this.source, this.context).dom;
  }
  updateDOM(dom: HTMLElement) {
    return editors.get(dom)?.follow(this.source, this.context) ?? false;
  }
  ignoreEvent() {
    return true;
  }
}

interface Position {
  row: number;
  column: number;
}

/** One table on the screen. A cell turns into a text field while edited. */
class TableEditor {
  readonly dom = document.createElement("div");
  private table: Table;
  private active: Position | null = null;
  private field: HTMLTextAreaElement | null = null;
  /** Whether text was selected before the latest click. */
  private hasSelection = false;

  constructor(
    private readonly view: EditorView,
    private source: string,
    private context: NoteContext,
  ) {
    this.table = parseTable(source);
    this.dom.className = "cm-live-rendered-block cm-live-table markdown-body";
    editors.set(this.dom, this);
    this.dom.addEventListener("mousedown", (event) => {
      const { field } = this;
      this.hasSelection =
        field !== null && field.selectionStart !== field.selectionEnd;
      if (event.target === this.field) return;
      // Leave the scrollbar draggable, and the text cursor where it is.
      if ((event.target as Element).closest("th, td, button"))
        event.preventDefault();
    });
    this.dom.addEventListener("click", (event) => this.click(event));
    this.dom.addEventListener("contextmenu", (event) => this.menu(event));
    this.dom.addEventListener("keydown", (event) => this.press(event));
    this.render();
  }

  /** Called when the note changes. False asks for a new widget instead. */
  follow(source: string, context: NoteContext): boolean {
    if (source === this.source && context === this.context) return true;
    if (!this.active) return false;
    // Undo, for example, changes the table while a cell is being edited.
    this.context = context;
    if (source === this.source) return true;
    this.source = source;
    this.table = parseTable(source);
    // The note is being updated right now, so only redraw the table.
    if (this.show(this.active, "end")) return true;
    window.setTimeout(() => this.view.focus());
    return false;
  }

  private get start() {
    return this.view.posAtDOM(this.dom);
  }

  private cells() {
    return Array.from(this.dom.querySelectorAll<HTMLElement>("th, td"));
  }

  private render() {
    this.field = null;
    const frame = document.createElement("div");
    frame.className = "table-frame";
    // The same sanitizer as in Reading view, also for HTML inside cells.
    frame.innerHTML = renderMarkdown(this.source, this.context);
    frame.append(
      this.addButton("table-add-column", "Add column", () =>
        this.rebuild(addColumn(this.table, this.table.align.length), {
          row: 0,
          column: this.table.align.length,
        }),
      ),
      this.addButton("table-add-row", "Add row", () =>
        this.rebuild(addRow(this.table, this.table.rows.length), {
          row: this.table.rows.length,
          column: 0,
        }),
      ),
    );
    this.dom.replaceChildren(frame);
    loadImages(frame, this.context.loadImage, () => this.view.requestMeasure());
    this.view.requestMeasure();
  }

  private addButton(className: string, label: string, run: () => void) {
    const button = document.createElement("button");
    button.className = `table-add ${className}`;
    button.setAttribute("aria-label", label);
    button.title = label;
    button.textContent = "+";
    button.tabIndex = -1;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      run();
    });
    return button;
  }

  // ---------------------------------------------------------------- Editing

  /** Draws the table with a text field in one cell. */
  private show({ row, column }: Position, cursor: "end" | number): boolean {
    this.active = { row, column };
    this.render();
    const cell = this.cells()[row * this.table.align.length + column];
    if (!cell || !this.isRegular()) return false;
    this.mount(cell, cursor);
    this.field?.focus({ preventScroll: true });
    return true;
  }

  /** Never guess if the rendered table has another shape than ours. */
  private isRegular() {
    const { align, rows } = this.table;
    return (
      this.cells().length === rows.length * align.length &&
      !hidesText(this.source)
    );
  }

  edit(row: number, column: number, cursor: "end" | number = "end") {
    if (!this.show({ row, column }, cursor)) {
      this.markdown();
      return;
    }
    // The note's cursor follows, so changing the view keeps the place.
    this.view.dispatch({
      selection: { anchor: this.start + cellStart(this.source, row, column) },
      annotations: byTable.of(true),
    });
    this.field?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  private mount(cell: HTMLElement, cursor: "end" | number) {
    const { row, column } = this.active!;
    const value = toField(this.table.rows[row][column]);
    // An invisible copy of the text gives the cell its size.
    const copy = document.createElement("span");
    copy.className = "table-field-size";
    copy.setAttribute("aria-hidden", "true");
    const field = document.createElement("textarea");
    field.className = "table-field";
    field.rows = 1;
    field.value = value;
    field.setAttribute(
      "aria-label",
      `${row === 0 ? "Heading" : `Row ${row}`}, column ${column + 1}`,
    );
    const measure = () => {
      copy.textContent = `${field.value}\u200b`;
      this.view.requestMeasure();
    };
    measure();
    const wrapper = document.createElement("div");
    wrapper.className = "table-field-box";
    wrapper.append(copy, field);
    cell.classList.add("is-editing");
    cell.replaceChildren(wrapper);
    field.addEventListener("input", () => {
      measure();
      this.store(field.value);
    });
    field.addEventListener("blur", () => {
      // The whole window lost the focus, or another cell took over.
      if (document.activeElement === field || this.field !== field) return;
      this.active = null;
      this.render();
    });
    this.field = field;
    const position = cursor === "end" ? value.length : cursor;
    field.setSelectionRange(position, position);
  }

  /** Writes the text of the active cell into the note, at every key press. */
  private store(value: string) {
    const { row, column } = this.active!;
    const change = changeCell(this.source, row, column, fromField(value));
    const { start } = this;
    this.source =
      this.source.slice(0, change.from) +
      change.insert +
      this.source.slice(change.to);
    this.table = parseTable(this.source);
    this.view.dispatch({
      changes: {
        from: start + change.from,
        to: start + change.to,
        insert: lines(change.insert),
      },
      annotations: byTable.of(true),
      userEvent: "input.type",
    });
  }

  /** Replaces the table after adding, removing or aligning something. */
  private rebuild(table: Table, next: Position) {
    if (!this.isRegular()) {
      this.markdown();
      return;
    }
    const { start, source } = this;
    this.source = writeTable(table);
    this.table = table;
    // Without an active cell, the note would draw a new widget.
    this.active = next;
    this.view.dispatch({
      changes: {
        from: start,
        to: start + source.length,
        insert: lines(this.source),
      },
      annotations: byTable.of(true),
      userEvent: "input.table",
    });
    this.render();
    this.edit(
      Math.min(next.row, table.rows.length - 1),
      Math.min(next.column, table.align.length - 1),
    );
  }

  /** Changes the text of the active cell for hotkeys such as bold. */
  format(id: FormatId) {
    const { field } = this;
    if (!field) return;
    const { selectionStart: from, selectionEnd: to, value } = field;
    const text = value.slice(from, to);
    if (id === "link") {
      field.setRangeText(`[${text}]()`, from, to, "end");
      const at = text ? to + 3 : from + 1;
      field.setSelectionRange(at, at);
    } else if (id === "bold" || id === "italic") {
      const mark = id === "bold" ? "**" : "*";
      const size = mark.length;
      // How many stars surround the text: 1 is italic, 2 is bold, 3 is both.
      const before = /\**$/.exec(value.slice(0, from))![0].length;
      const after = /^\**/.exec(value.slice(to))![0].length;
      const stars = Math.min(before, after);
      if (id === "bold" ? stars >= 2 : stars % 2 === 1) {
        field.setRangeText(text, from - size, to + size, "select");
      } else {
        field.setRangeText(mark + text + mark, from, to, "select");
        field.setSelectionRange(from + size, to + size);
      }
    } else return;
    field.dispatchEvent(new Event("input"));
  }

  // -------------------------------------------------------- Mouse and keys

  private positionOf(target: EventTarget | null): Position | null {
    const cell = (target as Element).closest<HTMLElement>("th, td");
    const index = cell ? this.cells().indexOf(cell) : -1;
    const columns = this.table.align.length;
    return index < 0
      ? null
      : { row: Math.floor(index / columns), column: index % columns };
  }

  private click(event: MouseEvent) {
    if (event.target === this.field) return;
    if (followLink(event, this.context)) return;
    const place = this.positionOf(event.target);
    if (!place) return;
    event.preventDefault();
    this.edit(place.row, place.column, this.clicked(event, place));
  }

  /** The clicked letter, as long as the cell shows exactly what it holds. */
  private clicked(event: MouseEvent, { row, column }: Position) {
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const node = range?.startContainer;
    return node?.nodeType === Node.TEXT_NODE &&
      node.textContent === toField(this.table.rows[row][column])
      ? range!.startOffset
      : "end";
  }

  private press(event: KeyboardEvent) {
    if (event.isComposing) return;
    const { field, active } = this;
    if (!field || !active) {
      // The scroll region around the table can be reached with Tab.
      if (event.key !== "Enter" || followLink(event, this.context)) return;
      event.preventDefault();
      this.edit(0, 0);
      return;
    }
    const { row, column } = active;
    const { rows, align } = this.table;
    const lastRow = rows.length - 1;
    const lastColumn = align.length - 1;
    const command = event.metaKey || event.ctrlKey;
    const single = field.value.length === 0 || field.clientHeight < 40;
    const atStart = field.selectionStart === 0 && field.selectionEnd === 0;
    const atEnd =
      field.selectionStart === field.value.length &&
      field.selectionEnd === field.value.length;

    const action = (): (() => void) | null => {
      if (command) {
        const key = event.key.toLowerCase();
        if (key === "z")
          return () => (event.shiftKey ? redo(this.view) : undo(this.view));
        return key === "y" ? () => redo(this.view) : null;
      }
      // Some keyboards need Option for this one, so it comes first.
      if (event.key === "|") return () => this.typePipe(field);
      if (event.altKey) return null;
      switch (event.key) {
        case "Escape":
          return () => this.leave("below");
        case "Tab":
          if (event.shiftKey) {
            if (column > 0) return () => this.edit(row, column - 1);
            return row > 0
              ? () => this.edit(row - 1, lastColumn)
              : () => undefined;
          }
          if (column < lastColumn) return () => this.edit(row, column + 1);
          return () => this.goDown(row, 0);
        case "Enter":
          if (event.shiftKey) return null;
          if (row < lastRow) return () => this.edit(row + 1, column);
          // As in a list, Enter in an empty last row ends the table.
          return row > 1 && rows[row].every((text) => !text)
            ? () => {
                this.rebuild(removeRow(this.table, row), active);
                this.leave("below");
              }
            : () => this.goDown(row, 0);
        case "ArrowDown":
          if (event.shiftKey || !(single || atEnd)) return null;
          return row < lastRow
            ? () => this.edit(row + 1, column)
            : () => this.leave("below");
        case "ArrowUp":
          if (event.shiftKey || !(single || atStart)) return null;
          return row > 0
            ? () => this.edit(row - 1, column)
            : () => this.leave("above");
        case "ArrowLeft":
          if (event.shiftKey || !atStart) return null;
          if (column > 0) return () => this.edit(row, column - 1);
          return row > 0 ? () => this.edit(row - 1, lastColumn) : null;
        case "ArrowRight":
          if (event.shiftKey || !atEnd) return null;
          if (column < lastColumn) return () => this.edit(row, column + 1, 0);
          return row < lastRow ? () => this.edit(row + 1, 0, 0) : null;
        default:
          return null;
      }
    };
    const run = action();
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  }

  /**
   * Somebody used to Markdown may type the lines between the cells. They lead
   * to the next cell. "\\|", links and code still get a real "|".
   */
  private typePipe(field: HTMLTextAreaElement) {
    const { selectionStart: from, selectionEnd: to, value } = field;
    const before = value.slice(0, from);
    const inLink = before.lastIndexOf("[[") > before.lastIndexOf("]]");
    const inCode = before.split("`").length % 2 === 0;
    const escaped = before.endsWith("\\");
    if (inLink || inCode || escaped) {
      field.setRangeText("|", escaped ? from - 1 : from, to, "end");
      field.dispatchEvent(new Event("input"));
      return;
    }
    const { row, column } = this.active!;
    const isLast = column === this.table.align.length - 1;
    if (before.trim() && !isLast) this.edit(row, column + 1);
  }

  /** Enter and Tab continue in a new row at the end of the table. */
  private goDown(row: number, column: number) {
    if (row < this.table.rows.length - 1) this.edit(row + 1, column);
    else
      this.rebuild(addRow(this.table, this.table.rows.length), {
        row: row + 1,
        column,
      });
  }

  private leave(side: "above" | "below") {
    const { view, start } = this;
    const end = start + this.source.length;
    const { doc } = view.state;
    let anchor: number;
    let changes;
    if (side === "above") {
      if (start === 0) {
        changes = { from: 0, insert: view.state.lineBreak };
        anchor = 0;
      } else anchor = start - 1;
    } else {
      // Text directly below a table would become its next row. So continue
      // after an empty line, and add one where it is missing.
      const next = doc.lineAt(end).number + 1;
      const below = next <= doc.lines ? doc.line(next) : null;
      if (below?.text.trim()) anchor = below.from;
      else if (below && next < doc.lines) anchor = doc.line(next + 1).from;
      else {
        const missing = below ? 1 : 2;
        changes = {
          from: below ? below.to : end,
          insert: lines("\n".repeat(missing)),
        };
        anchor = changes.from + missing;
      }
    }
    view.dispatch({
      changes,
      selection: { anchor },
      annotations: byTable.of(true),
      scrollIntoView: true,
      userEvent: changes ? "input.table" : "select",
    });
    view.focus();
  }

  /** Shows the pipes and dashes until the cursor leaves the table. */
  private markdown() {
    const { view, start } = this;
    const at = this.active ?? { row: 0, column: 0 };
    view.dispatch({
      selection: {
        anchor: start + cellStart(this.source, at.row, at.column),
      },
      effects: showMarkdown.of(start),
    });
    view.focus();
  }

  private menu(event: MouseEvent) {
    const place = this.positionOf(event.target);
    // Keep the usual Copy and Paste menu for selected text. A right-click
    // alone also selects a word on a Mac, and that does not count.
    if (!place || (event.target === this.field && this.hasSelection)) return;
    event.preventDefault();
    const { row, column } = place;
    const { table } = this;
    const change = (
      label: string,
      run: () => [Table, Position],
      off = false,
    ) => ({
      label,
      disabled: off,
      onSelect: () => this.rebuild(...run()),
    });
    this.context.openMenu({
      label: "Table",
      x: event.clientX,
      y: event.clientY,
      items: [
        change(
          "Add row above",
          () => [addRow(table, row), place],
          // The first row always holds the headings.
          row === 0,
        ),
        change("Add row below", () => [
          addRow(table, row + 1),
          { row: row + 1, column },
        ]),
        change("Add column before", () => [addColumn(table, column), place]),
        change("Add column after", () => [
          addColumn(table, column + 1),
          { row, column: column + 1 },
        ]),
        "separator",
        ...(["left", "center", "right"] as const).map((side) => ({
          ...change(`Align ${side}`, () => [
            alignColumn(table, column, side),
            place,
          ]),
          checked: (table.align[column] ?? "left") === side,
        })),
        "separator",
        change("Delete row", () => [removeRow(table, row), place], row === 0),
        change(
          "Delete column",
          () => [removeColumn(table, column), place],
          table.align.length === 1,
        ),
        { label: "Delete table", onSelect: () => this.remove() },
        "separator",
        { label: "Edit as Markdown", onSelect: () => this.markdown() },
      ],
    });
  }

  private remove() {
    const { view, start } = this;
    view.dispatch({
      changes: { from: start, to: start + this.source.length },
      selection: { anchor: start },
      userEvent: "delete.table",
    });
    view.focus();
  }

  /** Puts the cursor into the cell at a position of the note. */
  enter(position: number) {
    const { row, column } = cellAt(this.source, position - this.start);
    this.edit(Math.min(row, this.table.rows.length - 1), column);
  }

  enterFrom(step: 1 | -1) {
    this.edit(step > 0 ? 0 : this.table.rows.length - 1, 0);
  }

  covers(position: number) {
    const { start } = this;
    return position >= start && position <= start + this.source.length;
  }
}

// ---------------------------------------------------- Between note and table

function tableAt(view: EditorView, position: number) {
  return Array.from(
    view.contentDOM.querySelectorAll<HTMLElement>(".cm-live-table"),
    (dom) => editors.get(dom),
  ).find((table) => table?.covers(position));
}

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
    changes: { from: head, insert: lines(row) },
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
      insert: lines(before + emptyTable(2, 2) + after),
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
  editors.get(dom)?.format(id);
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
