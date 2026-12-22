import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DISCONNECTED } from "../lib/noteContext";
import { MarkdownPreview } from "./MarkdownPreview";

afterEach(cleanup);

it("shows and updates a rendered table in Preview instead of pipe-delimited source", () => {
  const source = "| Item | Value |\n| :--- | ---: |\n| Note | **42** |";
  const { rerender } = render(<MarkdownPreview content={source} />);
  const region = screen.getByRole("region", { name: "Markdown table" });
  expect(region).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Value" })).toHaveAttribute(
    "align",
    "right",
  );
  expect(
    screen.getByRole("cell", { name: "42" }).querySelector("strong"),
  ).toBeTruthy();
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
