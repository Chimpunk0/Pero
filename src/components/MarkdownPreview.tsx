import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type KeyboardEvent,
} from "react";
import { loadImages, renderMarkdown } from "../lib/markdown";
import { DISCONNECTED, type NoteContext } from "../lib/noteContext";
import { followLink } from "../lib/noteLinks";

export interface MarkdownPreviewHandle {
  /** Scrolls to a heading, counted from the top of the note. */
  revealHeading: (index: number) => void;
}

interface MarkdownPreviewProps {
  content: string;
  title?: string;
  context?: NoteContext;
}

export const MarkdownPreview = forwardRef<
  MarkdownPreviewHandle,
  MarkdownPreviewProps
>(function MarkdownPreview({ content, title, context = DISCONNECTED }, ref) {
  const bodyRef = useRef<HTMLDivElement>(null);
  // An object with the same HTML must stay the same object, otherwise React
  // would replace the page and lose the pictures already loaded into it.
  const html = useMemo(
    () => ({
      __html: renderMarkdown(content, { ...context, properties: true }),
    }),
    [content, context],
  );

  useEffect(() => {
    if (bodyRef.current) loadImages(bodyRef.current, context.loadImage);
  }, [html, context]);

  useImperativeHandle(ref, () => ({
    revealHeading: (index) => {
      // Headings inside quotes and lists are not part of the outline.
      const headings = Array.from(bodyRef.current?.children ?? []).filter(
        (element) => /^H[1-6]$/.test(element.tagName),
      );
      headings[index]?.scrollIntoView({ block: "start" });
    },
  }));

  function followWithKeyboard(event: KeyboardEvent) {
    if (event.key === "Enter") followLink(event.nativeEvent, context);
  }

  return (
    <section
      className="preview-pane"
      aria-label="Markdown preview"
      onClick={(event) => followLink(event.nativeEvent, context)}
      onKeyDown={followWithKeyboard}
    >
      <div className="preview-content">
        {title && <div className="inline-title">{title}</div>}
        {content.trim() === "" ? (
          <p className="preview-empty">This note is empty.</p>
        ) : (
          <div
            ref={bodyRef}
            className="markdown-body"
            dangerouslySetInnerHTML={html}
          />
        )}
      </div>
    </section>
  );
});
