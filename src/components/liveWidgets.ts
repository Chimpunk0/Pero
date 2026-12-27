import { EditorView, WidgetType } from "@codemirror/view";
import { loadImages, renderMarkdown } from "../lib/markdown";
import type { NoteContext } from "../lib/noteContext";
import { followLink } from "../lib/noteLinks";

// What Live mode draws in place of the Markdown.
//
// `eq` tells CodeMirror that something on the screen can stay as it is. The
// place in the note is not part of it, because it changes with every letter
// typed above. When it is needed, `posAtDOM` finds the current place.

export class RenderedInline extends WidgetType {
  constructor(
    readonly source: string,
    /** Links and images depend on which other files exist. */
    readonly context: NoteContext,
  ) {
    super();
  }
  eq(other: RenderedInline) {
    return other.source === this.source && other.context === this.context;
  }
  toDOM(view: EditorView) {
    const span = document.createElement("span");
    span.className = "cm-live-rendered-inline";
    const content = document.createElement("template");
    content.innerHTML = renderMarkdown(this.source, this.context);
    const paragraph = content.content.querySelector("p");
    span.append(...Array.from((paragraph ?? content.content).childNodes));
    loadImages(span, this.context.loadImage, () => view.requestMeasure());
    span.addEventListener("mousedown", (event) => event.preventDefault());
    span.addEventListener("click", (event) => {
      if (followLink(event, this.context)) return;
      view.dispatch({ selection: { anchor: view.posAtDOM(span) + 1 } });
      view.focus();
    });
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

export class TaskCheckbox extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  eq(other: TaskCheckbox) {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView) {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = this.checked;
    checkbox.className = "cm-live-checkbox";
    checkbox.setAttribute(
      "aria-label",
      this.checked ? "Mark task incomplete" : "Mark task complete",
    );
    // Keep the writing cursor in place while toggling a task.
    checkbox.addEventListener("mousedown", (event) => event.preventDefault());
    checkbox.addEventListener("click", (event) => {
      event.stopPropagation();
      const from = view.posAtDOM(checkbox);
      view.dispatch({
        changes: {
          from,
          to: from + 3,
          insert: this.checked ? "[ ]" : "[x]",
        },
        userEvent: "input.task",
      });
    });
    return checkbox;
  }

  ignoreEvent() {
    return true;
  }
}

export class Bullet extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-live-bullet";
    bullet.textContent = "•";
    bullet.setAttribute("aria-hidden", "true");
    return bullet;
  }
}

export type BlockKind =
  "rule" | "pagebreak" | "image" | "callout" | "math" | "properties";

export class RenderedBlock extends WidgetType {
  constructor(
    readonly source: string,
    readonly kind: BlockKind,
    readonly context: NoteContext,
  ) {
    super();
  }

  eq(other: RenderedBlock) {
    return (
      other.source === this.source &&
      other.kind === this.kind &&
      other.context === this.context
    );
  }

  toDOM(view: EditorView) {
    const block = document.createElement("div");
    block.className = `cm-live-rendered-block cm-live-${this.kind} markdown-body`;
    if (this.kind === "pagebreak") {
      const label = document.createElement("span");
      label.textContent = "Page break";
      block.append(label);
    } else {
      // Use the same sanitizer as Reading view.
      block.innerHTML = renderMarkdown(this.source, {
        ...this.context,
        properties: this.kind === "properties",
      });
    }
    block.tabIndex = 0;
    block.setAttribute("role", "group");
    block.setAttribute(
      "aria-label",
      `${this.kind === "rule" ? "Horizontal rule" : this.kind === "pagebreak" ? "Page break" : this.kind.charAt(0).toUpperCase() + this.kind.slice(1)}. Activate to edit Markdown.`,
    );
    block.title = "Click to edit Markdown";
    const edit = () => {
      view.dispatch({
        selection: {
          anchor:
            view.posAtDOM(block) +
            (this.kind === "math" ? 2 : 0) +
            (this.kind === "properties" ? 4 : 0),
        },
        scrollIntoView: this.kind !== "properties",
      });
      view.focus();
    };
    block.addEventListener("mousedown", (event) => event.preventDefault());
    block.addEventListener("click", (event) => {
      if (followLink(event, this.context)) return;
      event.preventDefault();
      edit();
    });
    block.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (followLink(event, this.context)) return;
      event.preventDefault();
      edit();
    });
    loadImages(block, this.context.loadImage, () => view.requestMeasure());
    return block;
  }

  ignoreEvent() {
    return true;
  }
}
