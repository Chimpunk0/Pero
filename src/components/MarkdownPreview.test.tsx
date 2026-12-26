import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DISCONNECTED } from "../lib/noteContext";
import { MarkdownPreview } from "./MarkdownPreview";

afterEach(cleanup);

it("renders Markdown and updates when the text changes", () => {
  const source = "| Item | Value |\n| :--- | ---: |\n| Note | **42** |";
  const { rerender } = render(<MarkdownPreview content={source} />);
  expect(screen.getByRole("cell", { name: "42" })).toBeTruthy();
  rerender(<MarkdownPreview content={source.replace("42", "43")} />);
  expect(screen.queryByRole("cell", { name: "42" })).toBeNull();
  expect(screen.getByRole("cell", { name: "43" })).toBeTruthy();
});

it("sends every kind of link to the right place", () => {
  const context = {
    ...DISCONNECTED,
    openLink: vi.fn(),
    openTag: vi.fn(),
    openExternal: vi.fn(),
  };
  render(
    <MarkdownPreview
      content={
        "[[Ideas|idea]] [beside](other.md) [part](#later) #topic [site](https://example.com)"
      }
      context={context}
    />,
  );
  const link = (name: string) => screen.getByRole("link", { name });

  fireEvent.click(link("idea"));
  expect(context.openLink).toHaveBeenLastCalledWith("Ideas", false);
  fireEvent.click(link("idea"), { metaKey: true });
  expect(context.openLink).toHaveBeenLastCalledWith("Ideas", true);
  fireEvent.click(link("beside"));
  expect(context.openLink).toHaveBeenLastCalledWith("./other.md", false);
  fireEvent.click(link("part"));
  expect(context.openLink).toHaveBeenLastCalledWith("#later", false);
  fireEvent.keyDown(link("#topic"), { key: "Enter" });
  expect(context.openTag).toHaveBeenLastCalledWith("topic");
  fireEvent.click(link("site"));
  expect(context.openExternal).toHaveBeenLastCalledWith("https://example.com");
  expect(context.openLink).toHaveBeenCalledTimes(4);
});

it("shows the note title and says when a note is empty", () => {
  render(<MarkdownPreview content="  " title="Plan" />);
  expect(screen.getByText("Plan")).toHaveClass("inline-title");
  expect(screen.getByText("This note is empty.")).toBeTruthy();
});

it("toggles task checkboxes and reverts if the edit is rejected", () => {
  const onToggleTask = vi.fn(() => true);
  render(
    <MarkdownPreview
      content={"- [ ] Buy milk\n- [x] Walk dog"}
      onToggleTask={onToggleTask}
    />,
  );
  const [first, second] = screen.getAllByRole("checkbox");
  expect(first).not.toBeDisabled();
  fireEvent.click(first);
  expect(onToggleTask).toHaveBeenCalledWith(2, true);
  expect(first.closest("li")).toHaveClass("task-complete");

  onToggleTask.mockReturnValueOnce(false);
  fireEvent.click(second);
  expect(onToggleTask).toHaveBeenCalledWith(17, false);
  expect(second).toBeChecked();
});

it("restores keyboard focus to the toggled checkbox after re-rendering", () => {
  const { rerender } = render(
    <MarkdownPreview
      content={"- [ ] First\n- [ ] Second"}
      onToggleTask={() => true}
    />,
  );
  const [first] = screen.getAllByRole("checkbox");
  first.focus();
  expect(document.activeElement).toBe(first);
  rerender(
    <MarkdownPreview
      content={"- [x] First\n- [ ] Second"}
      onToggleTask={() => true}
    />,
  );
  const [updatedFirst] = screen.getAllByRole("checkbox");
  expect(updatedFirst).toBeChecked();
  expect(document.activeElement).toBe(updatedFirst);
});
