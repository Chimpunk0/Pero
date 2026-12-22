import { createRef } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";

afterEach(cleanup);

function show(value: string, fileName?: string) {
  const ref = createRef<MarkdownEditorHandle>();
  const onChange = vi.fn();
  const editor = (name?: string) => (
    <MarkdownEditor
      ref={ref}
      value={value}
      fileName={name}
      isDark={false}
      livePreview={false}
      onChange={onChange}
    />
  );
  const { container, rerender } = render(editor(fileName));
  const view = EditorView.findFromDOM(
    container.querySelector<HTMLElement>(".cm-editor")!,
  )!;
  return {
    container,
    onChange,
    view,
    rename: (name?: string) => rerender(editor(name)),
  };
}

describe("text and code files", () => {
  it("colors code once its language has arrived", async () => {
    const { container, onChange } = show("fn main() {}\n// done", "main.rs");
    expect(container.querySelector(".cm-line span")).toBeNull();
    await waitFor(() =>
      expect(container.querySelector(".cm-line span")).toHaveTextContent("fn"),
    );
    expect(container.querySelector(".cm-lineNumbers")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not read Markdown in plain text", () => {
    const text = "---\ntitle: x\n---\n# not a heading **bold**";
    const { container, view } = show(text, "todo.txt");
    expect(container.querySelector(".cm-line span")).toBeNull();
    expect(container.querySelector(".cm-property-line")).toBeNull();
    expect(view.state.selection.main.head).toBe(0);
  });

  it("keeps text, cursor and undo when a note is saved as code", async () => {
    const { container, rename, view } = show("let a");
    view.dispatch({ changes: { from: 5, insert: " = 1;" } });
    view.dispatch({ selection: { anchor: 3 } });
    rename("main.js");
    await waitFor(() =>
      expect(container.querySelector(".cm-line span")).toHaveTextContent("let"),
    );
    expect(view.state.doc.toString()).toBe("let a = 1;");
    expect(view.state.selection.main.head).toBe(3);
    expect(container.querySelector(".cm-text-file")).toBeTruthy();
    rename(undefined);
    expect(container.querySelector(".cm-text-file")).toBeNull();
  });
});
