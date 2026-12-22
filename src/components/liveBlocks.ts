import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { noteContext } from "../lib/noteContext";
import { editingState, selectionTouches } from "./liveState";
import { RenderedBlock, type BlockKind } from "./liveWidgets";
import { propertiesEnd } from "./noteExtensions";
import { isTableText, TableWidget } from "./tableEditor";

// Blocks change the height of a note. CodeMirror needs to know them all to
// place the scrollbar, even those far outside of the screen. So this file goes
// through the whole note, but skips the text inside of paragraphs.

interface Block {
  /** "hidden" is a line that disappears, such as the ``` around code. */
  kind: BlockKind | "table" | "hidden";
  from: number;
  to: number;
  /** The Markdown is shown while the cursor is in here. */
  area: { from: number; to: number };
}

const startsLine = (state: EditorState, position: number) =>
  state.doc.lineAt(position).from === position;

export function isMathBlock(state: EditorState, { from, to }: SyntaxNodeRef) {
  return (
    state.sliceDoc(from, from + 2) === "$$" &&
    /^\$\$\s*\n[\s\S]+\n\$\$\s*$/.test(state.sliceDoc(from, to)) &&
    startsLine(state, from)
  );
}

export function isCallout(state: EditorState, { from, to }: SyntaxNodeRef) {
  return (
    /^>\s*\[![\w-]+\]/.test(state.sliceDoc(from, Math.min(to, from + 200))) &&
    startsLine(state, from)
  );
}

/** The start of a table that is drawn as a grid, or null for one in a list. */
export function tableStart(state: EditorState, { from }: SyntaxNodeRef) {
  const line = state.doc.lineAt(from);
  return /^ {0,3}$/.test(state.sliceDoc(line.from, from)) ? line.from : null;
}

/** The lines with ``` around code, which Live mode can hide. */
export function fencesOf(state: EditorState, { node }: SyntaxNodeRef) {
  return node
    .getChildren("CodeMark")
    .map((mark) => state.doc.lineAt(mark.from))
    .map((line) => ({
      line,
      // Nested fences keep the marks of their list or quote.
      canHide: /^\s*(`{3,}|~{3,})/.test(line.text),
    }));
}

function findBlocks(state: EditorState): Block[] {
  const blocks: Block[] = [];
  const add = (
    kind: Block["kind"],
    from: number,
    to: number,
    area = { from, to },
  ) => blocks.push({ kind, from, to, area });
  // Only a picture on a line of its own is a block.
  const hasPicture = ({ from, to }: SyntaxNodeRef) =>
    /^!\[/m.test(state.sliceDoc(from, to));

  const properties = propertiesEnd(state.doc);
  if (properties) add("properties", 0, properties);

  // CodeMirror reads long notes step by step in the background. Never make it
  // finish here. This runs again when more of the note is known.
  syntaxTree(state).iterate({
    // The result says whether to look inside.
    enter(node) {
      const { name, from, to } = node;
      // The properties are YAML. Whatever Markdown sees in there is wrong.
      if (from < properties) return name === "Document";
      if (name === "Paragraph") {
        if (!isMathBlock(state, node)) return hasPicture(node);
        add("math", from, to);
        return false;
      }
      if (name === "Blockquote" && isCallout(state, node)) {
        add("callout", from, to);
        return false;
      }
      if (name === "FencedCode") {
        for (const { line, canHide } of fencesOf(state, node))
          if (canHide) add("hidden", line.from, line.to, { from, to });
        return false;
      }
      if (name === "Table") {
        const start = tableStart(state, node);
        if (start === null) return true;
        add("table", start, to);
        // Shown as text, a table can still contain a picture.
        return isTableText(state, start, to);
      }
      if (name === "HorizontalRule" && startsLine(state, from))
        add("rule", from, to);
      if (name === "Image") {
        const line = state.doc.lineAt(from);
        if (node.node.getChild("URL") && line.from === from && line.to === to)
          add("image", from, to);
        return false;
      }
      if (name.startsWith("SetextHeading")) {
        // The line of === or --- below the text of a heading.
        const underline = node.node.lastChild;
        if (
          underline?.name === "HeaderMark" &&
          startsLine(state, underline.from)
        )
          add("hidden", underline.from, state.doc.lineAt(underline.from).to, {
            from,
            to,
          });
        return hasPicture(node);
      }
      return !name.startsWith("ATXHeading") && name !== "CodeBlock";
    },
  });
  return blocks;
}

const isRevealed = (state: EditorState, { kind, from, to, area }: Block) =>
  kind === "table"
    ? isTableText(state, from, to)
    : selectionTouches(state, area.from, area.to);

function draw(state: EditorState, { kind, from, to }: Block) {
  if (kind === "hidden")
    return Decoration.replace({ block: true }).range(from, to);
  const source = state.sliceDoc(from, to);
  const context = state.facet(noteContext);
  const widget =
    kind === "table"
      ? new TableWidget(source, context)
      : new RenderedBlock(source, from, kind, context);
  return Decoration.replace({ block: true, widget }).range(from, to);
}

const drawBlocks = (state: EditorState) =>
  Decoration.set(
    findBlocks(state)
      .filter((block) => !isRevealed(state, block))
      .map((block) => draw(state, block)),
    true,
  );

export const liveBlocks = StateField.define({
  create: drawBlocks,
  update(value, transaction) {
    const { startState, state } = transaction;
    return transaction.docChanged ||
      transaction.selection ||
      startState.field(editingState, false) !==
        state.field(editingState, false) ||
      startState.facet(noteContext) !== state.facet(noteContext) ||
      syntaxTree(startState) !== syntaxTree(state)
      ? drawBlocks(state)
      : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
