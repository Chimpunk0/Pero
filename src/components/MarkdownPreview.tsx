import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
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
  /** Toggles a task marker at a CodeMirror offset; returns false if stale. */
  onToggleTask?: (from: number, checked: boolean) => boolean;
}

export const MarkdownPreview = forwardRef<
  MarkdownPreviewHandle,
  MarkdownPreviewProps
>(function MarkdownPreview(
  { content, title, context = DISCONNECTED, onToggleTask },
  ref,
) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusedTaskRef = useRef<string | null>(null);
  const onToggleTaskRef = useRef(onToggleTask);
  onToggleTaskRef.current = onToggleTask;
  const interactiveTasks = onToggleTask !== undefined;
  const isEmpty = content.trim() === "";
  // An object with the same HTML must stay the same object, otherwise React
  // would replace the page and lose the pictures already loaded into it.
  const html = useMemo(
    () => ({
      __html: renderMarkdown(content, {
        ...context,
        properties: true,
        interactiveTasks,
      }),
    }),
    [content, context, interactiveTasks],
  );

  useEffect(() => {
    if (bodyRef.current) loadImages(bodyRef.current, context.loadImage);
  }, [html, context]);

  // Replacing innerHTML after a debounced task toggle drops keyboard focus to
  // document.body; restore focus to the same checkbox without scrolling.
  useLayoutEffect(() => {
    const taskFrom = focusedTaskRef.current;
    if (
      !taskFrom ||
      !bodyRef.current ||
      document.activeElement !== document.body
    )
      return;
    bodyRef.current
      .querySelector<HTMLInputElement>(`input[data-task-from="${taskFrom}"]`)
      ?.focus({ preventScroll: true });
  }, [html]);

  // Checkboxes live inside dangerouslySetInnerHTML, so React's synthetic
  // onChange does not fire for them; listen directly on the container.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !interactiveTasks) return;
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target;
      focusedTaskRef.current =
        target instanceof HTMLInputElement
          ? (target.dataset.taskFrom ?? null)
          : null;
    };
    const handleFocusOut = () => {
      focusedTaskRef.current = null;
    };
    const handleChange = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      const raw = target.dataset.taskFrom;
      const toggle = onToggleTaskRef.current;
      if (!raw || !toggle) return;
      const from = Number(raw);
      if (!Number.isInteger(from)) return;
      const checked = target.checked;
      if (toggle(from, checked)) {
        target.closest("li")?.classList.toggle("task-complete", checked);
        target.setAttribute(
          "aria-label",
          checked ? "Mark task incomplete" : "Mark task complete",
        );
      } else {
        target.checked = !checked;
      }
    };
    body.addEventListener("focusin", handleFocusIn);
    body.addEventListener("focusout", handleFocusOut);
    body.addEventListener("change", handleChange);
    return () => {
      body.removeEventListener("focusin", handleFocusIn);
      body.removeEventListener("focusout", handleFocusOut);
      body.removeEventListener("change", handleChange);
    };
  }, [interactiveTasks, isEmpty]);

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
