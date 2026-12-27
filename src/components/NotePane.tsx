import {
  forwardRef,
  memo,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import type { NoteContext } from "../lib/noteContext";
import { readOutline } from "../lib/outline";
import { withoutExtension } from "../lib/paths";
import type { FormatId } from "../lib/shortcuts";
import { isNote, type NoteTab } from "../lib/tabs";
import type { PdfPaper, PdfStyle, ViewMode } from "../types";
import {
  MarkdownEditor,
  type EditorAction,
  type MarkdownEditorHandle,
} from "./MarkdownEditor";
import { MarkdownPreview, type MarkdownPreviewHandle } from "./MarkdownPreview";
import { PdfPane } from "./PdfPane";

export interface NotePaneHandle {
  focus: () => void;
  find: (replace: boolean) => void;
  setText: (text: string) => void;
  /** Selects the title, or focuses the text if it has a fixed name. */
  focusTitle: () => void;
  format: (id: FormatId) => void;
  edit: (action: EditorAction) => void;
  paste: (text: string) => void;
  /** Scrolls to a 1-based line, and selects `match` when it is there. */
  reveal: (line: number, match?: string) => void;
}

interface NotePaneProps {
  tab: NoteTab;
  active: boolean;
  mode: ViewMode;
  isDark: boolean;
  fontSize: number;
  writingWidth: number;
  pdfStyle: PdfStyle;
  pdfPaper: PdfPaper;
  createContext: (tab: NoteTab) => NoteContext;
  onChange: (id: number, content: string) => void;
  onRename: (id: number, title: string) => void;
  onExportPdf: () => void;
  onInsertPageBreak: () => void;
  onCreatePdfTemplate: (onSelected: (templateValue: string) => void) => void;
  onChoosePdfTemplate: (onSelected: (templateValue: string) => void) => void;
  onEditPdfTemplate: (templateValue: string) => void;
}

/**
 * One open note or text file. Hidden tabs stay alive, so coming back finds the same scroll
 * position, cursor and undo history.
 */
export const NotePane = memo(
  forwardRef<NotePaneHandle, NotePaneProps>(function NotePane(
    {
      tab,
      active,
      mode: chosenMode,
      isDark,
      fontSize,
      writingWidth,
      pdfStyle,
      pdfPaper,
      createContext,
      onChange,
      onRename,
      onExportPdf,
      onInsertPageBreak,
      onCreatePdfTemplate,
      onChoosePdfTemplate,
      onEditPdfTemplate,
    },
    ref,
  ) {
    // Only notes have something to render. Other files are always plain text.
    const note = isNote(tab);
    const mode = note ? chosenMode : "source";
    const editorRef = useRef<MarkdownEditorHandle>(null);
    const previewRef = useRef<MarkdownPreviewHandle>(null);
    const settledContent = useDebouncedValue(tab.content, 140);
    const showsPreview = mode === "split" || mode === "preview";
    const showsPdf = mode === "pdf";
    const title =
      note && mode !== "split" ? withoutExtension(tab.name) : undefined;
    // Only the location decides where links lead, not the text of the note.
    const context = useMemo(
      () => createContext(tab),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [createContext, tab.id, tab.path],
    );

    const applyChange = useCallback(
      (change: { from: number; to: number; insert: string }) => {
        editorRef.current?.applyChange(change);
      },
      [],
    );

    useImperativeHandle(ref, () => ({
      focus: () => editorRef.current?.focus(),
      find: (replace) => editorRef.current?.find(replace),
      setText: (text) => editorRef.current?.setText(text),
      focusTitle: () => {
        if (!editorRef.current?.focusTitle()) editorRef.current?.focus();
      },
      format: (id) => editorRef.current?.format(id),
      edit: (action) => editorRef.current?.edit(action),
      paste: (text) => editorRef.current?.paste(text),
      reveal: (line, match) => {
        if (mode !== "preview") editorRef.current?.revealLine(line, match);
        if (showsPreview) {
          // The preview has no line numbers, so go to the heading above.
          const headings = readOutline(tab.content);
          const index = headings.findLastIndex(
            (heading) => heading.line <= line,
          );
          previewRef.current?.revealHeading(index);
        }
      },
    }));

    // Restored tabs start working once they are shown for the first time.
    const shownRef = useRef(false);
    if (active) shownRef.current = true;
    if (!shownRef.current) return null;

    return (
      <div className={`note-pane mode-${mode}`} hidden={!active}>
        <section className="editor-pane" hidden={mode === "preview"}>
          <MarkdownEditor
            ref={editorRef}
            value={tab.content}
            isDark={isDark}
            livePreview={mode === "live" || mode === "pdf"}
            fileName={note ? undefined : tab.name}
            visible={active && mode !== "preview"}
            title={title}
            onRename={
              tab.path === null ? (name) => onRename(tab.id, name) : undefined
            }
            context={note ? context : undefined}
            fontSize={fontSize}
            writingWidth={writingWidth}
            lineSeparator={tab.lineSeparator}
            onChange={(content) => onChange(tab.id, content)}
          />
        </section>
        {showsPreview && (
          <MarkdownPreview
            ref={previewRef}
            content={settledContent}
            title={title}
            context={context}
            onToggleTask={(from, checked) =>
              editorRef.current?.toggleTaskAt(from, checked) ?? false
            }
          />
        )}
        {showsPdf && active && (
          <PdfPane
            active={active}
            content={tab.content}
            title={withoutExtension(tab.name)}
            pdfStyle={pdfStyle}
            pdfPaper={pdfPaper}
            context={context}
            onApplyChange={applyChange}
            onExportPdf={onExportPdf}
            onInsertPageBreak={onInsertPageBreak}
            onCreateTemplate={onCreatePdfTemplate}
            onChooseTemplate={onChoosePdfTemplate}
            onEditTemplate={onEditPdfTemplate}
          />
        )}
      </div>
    );
  }),
);
