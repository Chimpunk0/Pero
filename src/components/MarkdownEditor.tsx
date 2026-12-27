import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  selectAll,
  undo,
} from "@codemirror/commands";
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkupCommand,
  markdown,
  markdownLanguage,
} from "@codemirror/lang-markdown";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import {
  Annotation,
  Compartment,
  EditorState,
  type Extension,
} from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder,
  rectangularSelection,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import {
  insertLink,
  insertPageBreak,
  toggleMark,
  toggleTask,
} from "../lib/formatting";
import { frontmatterLength } from "../lib/frontmatter";
import { indentationOf } from "../lib/indentation";
import {
  DISCONNECTED,
  noteContext,
  type NoteContext,
} from "../lib/noteContext";
import { obsidianMarkdown } from "../lib/obsidian";
import type { FormatId } from "../lib/shortcuts";
import type { LineSeparator } from "../types";
import { livePreviewExtension } from "./livePreview";
import { editingState } from "./liveState";
import { formatTableCell, insertTable } from "./tableCommands";
import {
  focusTitle,
  noteLinkCompletion,
  noteTitle,
  sourceProperties,
} from "./noteExtensions";

export type EditorAction = "undo" | "redo" | "select-all";

export interface MarkdownEditorHandle {
  focus: () => void;
  find: (replace?: boolean) => void;
  /** Scrolls to a 1-based line and places the cursor there. */
  revealLine: (line: number, match?: string) => void;
  /** Shows a newer version of the note from disk. Not an edit to undo. */
  setText: (text: string) => void;
  /** Selects the title, if the note can still be named. */
  focusTitle: () => boolean;
  format: (id: FormatId) => void;
  toggleTaskAt: (from: number, checked: boolean) => boolean;
  applyChange: (change: { from: number; to: number; insert: string }) => void;
  edit: (action: EditorAction) => void;
  paste: (text: string) => void;
}

interface MarkdownEditorProps {
  /** The text to start with. Later changes from outside use `setText`. */
  value: string;
  isDark: boolean;
  livePreview: boolean;
  /** Set for text and code files. They get no Markdown features. */
  fileName?: string;
  /** False while another tab is in front. */
  visible?: boolean;
  /** Shown above the text, unless undefined. */
  title?: string;
  /** Set while the title can be changed. */
  onRename?: (title: string) => void;
  context?: NoteContext;
  fontSize?: number;
  writingWidth?: number;
  lineSeparator?: LineSeparator;
  onChange: (value: string) => void;
}

// Colors live in theme.css, so light and dark need no separate styles here.
const highlightStyle = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "650" },
  { tag: [tags.link, tags.url], color: "var(--text-accent)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.quote, color: "var(--text-muted)" },
  { tag: [tags.monospace, tags.atom], color: "var(--code)" },
  { tag: [tags.comment, tags.meta], color: "var(--text-faint)" },
  { tag: tags.processingInstruction, color: "var(--text-faint)" },
]);

const codeHighlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: "var(--syntax-comment)", fontStyle: "italic" },
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.tagName],
    color: "var(--syntax-keyword)",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    color: "var(--syntax-string)",
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom, tags.escape],
    color: "var(--syntax-number)",
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.function(tags.definition(tags.variableName)),
      tags.macroName,
    ],
    color: "var(--syntax-function)",
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace],
    color: "var(--syntax-type)",
  },
  {
    tag: [
      tags.propertyName,
      tags.definition(tags.propertyName),
      tags.attributeName,
    ],
    color: "var(--syntax-property)",
  },
  { tag: tags.meta, color: "var(--text-muted)" },
  { tag: tags.heading, fontWeight: "650" },
  { tag: tags.link, textDecoration: "underline" },
  { tag: tags.invalid, color: "rgb(var(--red))" },
]);

const baseTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--text-normal)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-monospace)",
    fontSize: "calc(var(--writing-font-size, 16px) * 0.92)",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": {
    maxWidth: "calc(var(--writing-width, 700px) + 2 * var(--page-padding))",
    width: "100%",
    margin: "0 auto",
    padding: "32px var(--page-padding) 40vh",
    caretColor: "var(--caret)",
  },
  ".cm-line": { padding: "0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--caret)" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    border: "none",
    color: "var(--text-faint)",
    paddingLeft: "12px",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--text-muted)",
  },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
});

// Enter in an empty list item ends the list, as in Obsidian.
const continueMarkdown = insertNewlineContinueMarkupCommand({
  nonTightLists: false,
});

/** Marks text arriving from outside, which does not need to be saved. */
const externalChange = Annotation.define<boolean>();

function changedPart(before: string, after: string) {
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < shortest - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end += 1;
  return {
    from: start,
    to: before.length - end,
    insert: after.slice(start, after.length - end),
  };
}

const modeExtension = (livePreview: boolean, fileName?: string) =>
  livePreview
    ? livePreviewExtension
    : [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        fileName === undefined ? sourceProperties : [],
      ];

/** Everything that depends on what kind of text this is. */
const noteLanguage: Extension = [
  markdown({
    base: markdownLanguage,
    extensions: [obsidianMarkdown],
    addKeymap: false,
  }),
  syntaxHighlighting(highlightStyle),
  placeholder("Start writing…"),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ spellcheck: "true" }),
];

const PROSE = /\.(txt|text|log)$/i;

function fileLanguage(
  fileName: string,
  text: string,
  language: Extension = [],
): Extension {
  const prose = PROSE.test(fileName);
  return [
    language,
    syntaxHighlighting(codeHighlightStyle),
    indentUnit.of(indentationOf(fileName, text)),
    EditorState.tabSize.of(4),
    // Long lines of code are easier to read when they stay in one piece.
    prose ? EditorView.lineWrapping : [],
    EditorView.contentAttributes.of({ spellcheck: String(prose) }),
    EditorView.editorAttributes.of({ class: "cm-text-file" }),
  ];
}

const titleExtension = (title?: string, onRename?: (title: string) => void) =>
  title ? noteTitle(title, onRename) : [];

const formats: Record<FormatId, (view: EditorView) => unknown> = {
  bold: toggleMark("**"),
  italic: toggleMark("*"),
  link: insertLink,
  "toggle-task": toggleTask,
  "insert-table": insertTable,
  "insert-page-break": insertPageBreak,
};

const describeEditor = (livePreview: boolean, fileName?: string) =>
  EditorView.contentAttributes.of({
    "aria-label":
      fileName !== undefined
        ? "Text editor"
        : livePreview
          ? "Markdown live preview editor"
          : "Markdown source editor",
  });

export const MarkdownEditor = forwardRef<
  MarkdownEditorHandle,
  MarkdownEditorProps
>(function MarkdownEditor(
  {
    value,
    isDark,
    livePreview,
    fileName,
    visible = true,
    title,
    onRename,
    context = DISCONNECTED,
    lineSeparator = "\n",
    onChange,
    fontSize,
    writingWidth,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onRenameRef = useRef(onRename);
  onRenameRef.current = onRename;
  const canRename = onRename !== undefined;
  const makeTitle = () =>
    titleExtension(
      title,
      canRename ? (name) => onRenameRef.current?.(name) : undefined,
    );

  // A compartment is a part of the editor setup that can be swapped later.
  const compartments = useRef({
    history: new Compartment(),
    theme: new Compartment(),
    language: new Compartment(),
    mode: new Compartment(),
    label: new Compartment(),
    title: new Compartment(),
    context: new Compartment(),
  }).current;

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    find: (replace = false) => {
      const view = viewRef.current;
      if (!view) return;
      view.focus();
      openSearchPanel(view);
      if (replace)
        view.dom
          .querySelector<HTMLInputElement>('.cm-search input[name="replace"]')
          ?.focus();
    },
    focusTitle: () => viewRef.current !== null && focusTitle(viewRef.current),
    format: (id) => {
      const view = viewRef.current;
      if (!view || formatTableCell(view, id)) return;
      view.focus();
      formats[id](view);
    },
    toggleTaskAt: (from, checked) => {
      const view = viewRef.current;
      if (!view || from < 0 || from + 3 > view.state.doc.length) return false;
      const marker = view.state.sliceDoc(from, from + 3);
      if (!/^\[[ xX]\]$/.test(marker)) return false;
      const next = checked ? "[x]" : "[ ]";
      if (marker === next) return false;
      view.dispatch({
        changes: { from, to: from + 3, insert: next },
        userEvent: "input.task",
      });
      return true;
    },
    applyChange: ({ from, to, insert }) => {
      const view = viewRef.current;
      if (!view) return;
      const len = view.state.doc.length;
      const clampedFrom = Math.max(0, Math.min(from, len));
      const clampedTo = Math.max(clampedFrom, Math.min(to, len));
      view.dispatch({
        changes: { from: clampedFrom, to: clampedTo, insert },
        userEvent: "input",
      });
    },
    edit: (action) => {
      const view = viewRef.current;
      if (!view) return;
      view.focus();
      ({ undo, redo, "select-all": selectAll })[action](view);
    },
    paste: (text) => {
      const view = viewRef.current;
      if (!view) return;
      view.focus();
      view.dispatch(view.state.replaceSelection(text));
    },
    revealLine: (number, match) => {
      const view = viewRef.current;
      if (!view) return;
      const { doc } = view.state;
      const line = doc.line(Math.min(Math.max(number, 1), doc.lines));
      const found = match
        ? line.text.toLowerCase().indexOf(match.toLowerCase())
        : -1;
      const selection =
        found >= 0
          ? {
              anchor: line.from + found,
              head: line.from + found + match!.length,
            }
          : { anchor: line.to };
      view.dispatch({
        selection,
        effects: EditorView.scrollIntoView(line.from, {
          y: found >= 0 ? "center" : "start",
          yMargin: 24,
        }),
      });
      view.focus();
    },
    setText: (text) => {
      const view = viewRef.current;
      if (!view) return;
      // Replace only what differs, so the cursor and scroll position stay put
      // when another app saves a small change to the same note.
      view.dispatch({
        changes: changedPart(
          view.state.doc.toString(),
          view.state.toText(text).toString(),
        ),
        annotations: externalChange.of(true),
      });
      // Older edits belong to a text that is gone. Undoing one could put
      // letters in the middle of the new text, so Undo starts from here.
      for (const extension of [[], history()])
        view.dispatch({
          effects: compartments.history.reconfigure(extension),
        });
    },
  }));

  useEffect(() => {
    if (!hostRef.current) return;

    // CodeMirror understands every kind of line ending and counts each as one
    // character. The file's own kind is put back when the text leaves here.
    // Start below the properties, where people want to write.
    const text = value.replace(/\r\n?/g, "\n");
    const properties = fileName === undefined ? frontmatterLength(text) : 0;
    const state = EditorState.create({
      doc: value,
      selection: {
        anchor: properties && Math.min(properties + 1, text.length),
      },
      extensions: [
        compartments.history.of(history()),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        rectangularSelection(),
        crosshairCursor(),
        search({ top: true }),
        compartments.language.of(
          fileName === undefined ? noteLanguage : fileLanguage(fileName, value),
        ),
        // Stays in place for every file, because it does not survive being
        // removed while somebody types. Code files have no notes to suggest.
        noteLinkCompletion,
        keymap.of([
          ...closeBracketsKeymap,
          { key: "Enter", run: continueMarkdown },
          { key: "Backspace", run: deleteMarkupBackward },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          const external = update.transactions.some((transaction) =>
            transaction.annotation(externalChange),
          );
          if (update.docChanged && !external)
            onChangeRef.current(
              update.state.doc.sliceString(0, undefined, lineSeparator),
            );
        }),
        baseTheme,
        editingState,
        compartments.theme.of(EditorView.darkTheme.of(isDark)),
        compartments.context.of(noteContext.of(context)),
        compartments.label.of(describeEditor(livePreview, fileName)),
        compartments.title.of(makeTitle()),
        compartments.mode.of(modeExtension(livePreview, fileName)),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The editor owns its document. See `setText` for changes from outside.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A note saved as "main.rs" turns into code, and the other way round. The
  // colors arrive a moment later, because each language is loaded on demand.
  useEffect(() => {
    const show = (language: Extension) =>
      viewRef.current?.dispatch({
        effects: compartments.language.reconfigure(language),
      });
    if (fileName === undefined) {
      show(noteLanguage);
      return;
    }
    const text = viewRef.current?.state.doc.toString() ?? "";
    show(fileLanguage(fileName, text));
    let current = true;
    void import("../lib/languages")
      .then(({ loadLanguage }) => loadLanguage(fileName))
      .then((language) => {
        if (current && language) show(fileLanguage(fileName, text, language));
      })
      // Without colors, the file can still be read and edited.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [fileName, compartments]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.theme.reconfigure(EditorView.darkTheme.of(isDark)),
    });
  }, [isDark, compartments]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.context.reconfigure(noteContext.of(context)),
    });
  }, [context, compartments]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.title.reconfigure(makeTitle()),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, canRename, compartments]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        compartments.mode.reconfigure(modeExtension(livePreview, fileName)),
        compartments.label.reconfigure(describeEditor(livePreview, fileName)),
      ],
    });
  }, [livePreview, fileName, compartments]);

  useEffect(() => {
    // Sizes changed outside CodeMirror; refresh cursor and wrap measurements.
    if (visible) viewRef.current?.requestMeasure();
  }, [fontSize, writingWidth, visible]);

  return <div className="editor-host" ref={hostRef} />;
});
