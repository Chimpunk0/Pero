import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DISCONNECTED } from "../lib/noteContext";
import { PdfPane } from "./PdfPane";

afterEach(cleanup);

describe("PdfPane", () => {
  it("shows desktop-only notice in browser preview mode", () => {
    render(
      <PdfPane
        active={true}
        content="# Hello"
        title="Hello"
        pdfStyle="academic"
        pdfPaper="a4"
        context={DISCONNECTED}
        onApplyChange={vi.fn()}
        onExportPdf={vi.fn()}
        onInsertPageBreak={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "Live PDF pages and export are available in the desktop app.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Academic · A4" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
  });

  it("opens the layout options menu and reflects frontmatter overrides", async () => {
    const user = userEvent.setup();
    const openMenu = vi.fn();
    render(
      <PdfPane
        active={true}
        content={"---\npdf-style: report\npdf-paper: us-letter\n---\n# Hello"}
        title="Hello"
        pdfStyle="academic"
        pdfPaper="a4"
        context={{ ...DISCONNECTED, openMenu }}
        onApplyChange={vi.fn()}
        onExportPdf={vi.fn()}
        onInsertPageBreak={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: "Report · US Letter" });
    await user.click(button);
    expect(openMenu).toHaveBeenCalledTimes(1);
    const menu = openMenu.mock.calls[0][0];
    expect(menu.label).toBe("Page layout options");
  });

  it("updates pdf-font-size via the toolbar font stepper", async () => {
    const user = userEvent.setup();
    const onApplyChange = vi.fn();
    render(
      <PdfPane
        active={true}
        content="# Hello"
        title="Hello"
        pdfStyle="academic"
        pdfPaper="a4"
        context={DISCONNECTED}
        onApplyChange={onApplyChange}
        onExportPdf={vi.fn()}
        onInsertPageBreak={vi.fn()}
      />,
    );
    expect(screen.getByText("10.5pt")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Increase PDF font size" }),
    );
    expect(onApplyChange).toHaveBeenCalledWith({
      from: 0,
      to: 0,
      insert: "---\npdf-font-size: 11pt\n---\n\n",
    });
  });
});
