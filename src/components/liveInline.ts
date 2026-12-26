import { syntaxTree } from "@codemirror/language";
import type { Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
  type WidgetType,
} from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { noteContext } from "../lib/noteContext";
import { noteAddress } from "../lib/noteLinks";
import { readObsidianInline } from "../lib/obsidian";
import { fencesOf, isCallout, isMathBlock, tableStart } from "./liveBlocks";
import { selectionTouches } from "./liveState";
import { Bullet, RenderedInline, TaskCheckbox } from "./liveWidgets";
import { propertiesEnd } from "./noteExtensions";
import { isTableText } from "./tableState";

// Everything inside of lines. It never changes how many lines there are, so
// CodeMirror allows to do this only for the part of the note on the screen.
// That keeps typing fast, however long the note is.

const INLINE_CLASSES: Record<string, string> = {
  StrongEmphasis: "cm-live-strong",
  Emphasis: "cm-live-emphasis",
  Strikethrough: "cm-live-strike",
  InlineCode: "cm-live-code",
};
const INLINE_MARKS = ["EmphasisMark", "StrikethroughMark", "CodeMark"];

function drawVisible(view: EditorView) {
  const { state, viewport } = view;
  const { doc } = state;
  const context = state.facet(noteContext);
  const properties = propertiesEnd(doc);
  const ranges: Range<Decoration>[] = [];
  const hidden: Range<Decoration>[] = [];
  const lineClasses = new Map<number, Set<string>>();
  const lineDepths = new Map<number, number>();

  const mark = (
    from: number,
    to: number,
    className: string,
    attributes?: Record<string, string>,
  ) => {
    if (from < to)
      ranges.push(
        Decoration.mark({ class: className, attributes }).range(from, to),
      );
  };
  const hide = (from: number, to: number, widget?: WidgetType) => {
    if (from >= to) return;
    const range = Decoration.replace({ widget }).range(from, to);
    ranges.push(range);
    hidden.push(range);
  };
  /** Shows the marks in grey around the cursor, and hides them elsewhere. */
  const hideUnless = (editing: boolean, from: number, to: number) => {
    if (editing) mark(from, to, "cm-live-syntax");
    else hide(from, to);
  };
  const lineClass = (position: number, className: string) => {
    const { from } = doc.lineAt(position);
    const classes = lineClasses.get(from) ?? new Set<string>();
    classes.add(className);
    lineClasses.set(from, classes);
  };
  /** The numbers of the lines between two places, as far as they are visible. */
  const linesBetween = (from: number, to: number) => {
    const first = doc.lineAt(Math.max(from, viewport.from)).number;
    const last = doc.lineAt(Math.min(to, viewport.to)).number;
    return Array.from(
      { length: Math.max(0, last - first + 1) },
      (_, index) => first + index,
    );
  };
  const touches = (from: number, to: number) =>
    selectionTouches(state, from, to);

  if (properties && touches(0, properties))
    for (const number of linesBetween(0, properties))
      lineClass(doc.line(number).from, "cm-property-line");

  /** Formats one part of the note. Returns false to skip what is inside. */
  function format(ref: SyntaxNodeRef): boolean {
    const { node, name, from, to } = ref;
    // The properties are YAML. Whatever Markdown sees in there is wrong.
    if (from < properties) return name === "Document";

    // Blocks are drawn in liveBlocks.ts. While one is edited, all of its
    // Markdown is shown as it is.
    if (name === "Image") return false;
    if (name === "Paragraph" && isMathBlock(state, ref)) return false;
    if (name === "Blockquote" && isCallout(state, ref)) return false;
    if (name === "Table") {
      const start = tableStart(state, ref);
      if (start !== null && !isTableText(state, start, to)) return false;
      for (const number of linesBetween(from, to))
        lineClass(doc.line(number).from, "cm-live-table-source");
    }
    if (name === "FencedCode" || name === "CodeBlock") {
      formatCode(ref);
      return false;
    }

    if (name === "ObsidianTag") {
      mark(from, to, "cm-live-tag", {
        "data-tag": state.sliceDoc(from + 1, to),
        title: "⌘/Ctrl-click to search for this tag",
      });
      return false;
    }
    if (name === "ObsidianInline") {
      const source = state.sliceDoc(from, to);
      if (!touches(from, to))
        hide(from, to, new RenderedInline(source, context));
      else if (readObsidianInline(source)?.kind === "highlight")
        mark(from, to, "cm-live-highlight");
      else mark(from, to, "cm-live-syntax");
      return false;
    }

    const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
    if (heading) lineClass(from, `cm-live-heading cm-live-h${heading[1]}`);
    if (name === "HeaderMark") {
      const { parent } = node;
      if (touches(parent!.from, parent!.to)) mark(from, to, "cm-live-syntax");
      else if (parent!.name.startsWith("ATX")) {
        const after = state.sliceDoc(to, doc.lineAt(to).to);
        hide(from, to + /^\s*/.exec(after)![0].length);
      }
    }

    if (name === "Blockquote")
      for (const number of linesBetween(from, to))
        lineClass(doc.line(number).from, "cm-live-quote");
    if (name === "QuoteMark") {
      const line = doc.lineAt(from);
      if (touches(line.from, line.to)) mark(from, to, "cm-live-syntax");
      else hide(from, to + (state.sliceDoc(to, to + 1) === " " ? 1 : 0));
    }

    if (name === "ListItem") {
      const line = doc.lineAt(from);
      lineClass(from, "cm-live-list");
      let depth = 0;
      for (let parent = node.parent; parent; parent = parent.parent)
        if (parent.name === "ListItem") depth += 1;
      if (depth > 0) {
        lineDepths.set(
          line.from,
          Math.max(lineDepths.get(line.from) ?? 0, depth),
        );
        const listMark = node.getChild("ListMark");
        const task = node.getChild("Task")?.getChild("TaskMarker");
        const syntaxEnd = task ? task.to : (listMark?.to ?? from);
        if (
          from > line.from &&
          /^[ \t]+$/.test(state.sliceDoc(line.from, from)) &&
          !touches(line.from, syntaxEnd)
        )
          hide(line.from, from);
      }
    }
    if (name === "ListMark") {
      const task = node.parent?.getChild("Task")?.getChild("TaskMarker");
      const unordered = /^[-*+]$/.test(state.sliceDoc(from, to));
      if (task && unordered) {
        if (touches(from, task.to)) mark(from, to, "cm-live-syntax");
        else hide(from, to + 1);
      } else if (unordered && !touches(from, to)) hide(from, to, new Bullet());
      else mark(from, to, "cm-live-syntax");
    }
    if (name === "TaskMarker") {
      const checked = /[xX]/.test(state.sliceDoc(from, to));
      if (checked) lineClass(from, "cm-live-task-checked");
      if (touches(from, to)) mark(from, to, "cm-live-syntax");
      else hide(from, to, new TaskCheckbox(checked));
      return false;
    }

    if (INLINE_CLASSES[name]) {
      mark(from, to, INLINE_CLASSES[name]);
      const editing = touches(from, to);
      for (let child = node.firstChild; child; child = child.nextSibling)
        if (INLINE_MARKS.includes(child.name))
          hideUnless(editing, child.from, child.to);
      return name !== "InlineCode";
    }
    if (name === "Link") formatLink(ref);
    if (name === "Escape" && !touches(from, to)) hide(from, from + 1);
    return true;
  }

  function formatCode(ref: SyntaxNodeRef) {
    const { name, from, to } = ref;
    const fences = name === "FencedCode" ? fencesOf(state, ref) : [];
    const isHidden = (number: number) =>
      !touches(from, to) &&
      fences.some(({ line, canHide }) => canHide && line.number === number);
    const start = doc.lineAt(from).number;
    const end = doc.lineAt(to).number;
    const firstShown = isHidden(start) ? start + 1 : start;
    const lastShown = isHidden(end) ? end - 1 : end;
    for (const number of linesBetween(from, to)) {
      const line = doc.line(number);
      lineClass(line.from, "cm-live-codeblock");
      if (fences.some((fence) => fence.line.number === number))
        lineClass(line.from, "cm-live-fence");
      if (number === firstShown)
        lineClass(line.from, "cm-live-codeblock-start");
      if (number === lastShown) lineClass(line.from, "cm-live-codeblock-end");
    }
  }

  function formatLink({ node, from, to }: SyntaxNodeRef) {
    // The marks are "[", "]", "(" and ")". The label is between the first two.
    const [open, close] = node.getChildren("LinkMark");
    // Without an address it is only text in brackets, such as [sic] or [^1].
    const url = node.getChild("URL");
    if (!open || !close || !url) return;
    const href = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "");
    const external = /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
    const editing = touches(from, to);
    const note = external ? "" : noteAddress(href);
    mark(
      open.to,
      close.from,
      external
        ? "cm-live-link external-link"
        : `cm-live-link internal-link${context.linkExists(note) ? "" : " is-unresolved"}`,
      {
        ...(external ? { "data-live-href": href } : { "data-link": note }),
        ...(editing
          ? { title: "⌘/Ctrl-click to open link" }
          : { "data-rendered": "" }),
      },
    );
    hideUnless(editing, open.from, open.to);
    // The title may be on the next line. Hiding the line break as well would
    // change the number of lines, which is not allowed here.
    for (let start = close.from; start < to;) {
      const line = doc.lineAt(start);
      hideUnless(editing, start, Math.min(to, line.to));
      start = line.to + 1;
    }
  }

  // Very long lines have several visible parts, and may touch the same piece
  // of Markdown more than once. Format it only the first time.
  const known = new Map<string, boolean>();
  for (const { from, to } of view.visibleRanges)
    syntaxTree(state).iterate({
      from,
      to,
      enter(ref) {
        const key = `${ref.name} ${ref.from} ${ref.to}`;
        const inside = known.get(key) ?? format(ref);
        known.set(key, inside);
        return inside;
      },
    });

  for (const [from, classes] of lineClasses) {
    const depth = lineDepths.get(from);
    ranges.push(
      Decoration.line({
        class: Array.from(classes).join(" "),
        ...(depth ? { attributes: { style: `--list-depth: ${depth}` } } : {}),
      }).range(from),
    );
  }
  return {
    decorations: Decoration.set(ranges, true),
    hidden: Decoration.set(hidden, true),
  };
}

class LiveInline {
  decorations: DecorationSet;
  hidden: DecorationSet;

  constructor(view: EditorView) {
    ({ decorations: this.decorations, hidden: this.hidden } =
      drawVisible(view));
  }
  update({ view, transactions, viewportChanged }: ViewUpdate) {
    // Typing, moving the cursor, scrolling, or more of the note being read.
    if (transactions.length > 0 || viewportChanged)
      ({ decorations: this.decorations, hidden: this.hidden } =
        drawVisible(view));
  }
}

export const liveInline = ViewPlugin.fromClass(LiveInline, {
  decorations: (plugin) => plugin.decorations,
  // The cursor jumps over hidden text in one step.
  provide: (plugin) =>
    EditorView.atomicRanges.of(
      (view) => view.plugin(plugin)?.hidden ?? Decoration.none,
    ),
});
