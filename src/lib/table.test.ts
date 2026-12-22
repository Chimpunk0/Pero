import { describe, expect, it } from "vitest";
import {
  addColumn,
  addRow,
  alignColumn,
  cellAt,
  cellStart,
  changeCell,
  emptyTable,
  fromField,
  hidesText,
  parseTable,
  removeColumn,
  removeRow,
  toField,
  writeTable,
} from "./table";

const SOURCE = "| Name | Age |\n| :--- | ---: |\n| Ann | 31 |";

function withCell(source: string, row: number, column: number, text: string) {
  const { from, to, insert } = changeCell(source, row, column, text);
  return source.slice(0, from) + insert + source.slice(to);
}

describe("tables", () => {
  it("reads and writes a table without losing anything", () => {
    const table = parseTable(SOURCE);
    expect(table.align).toEqual(["left", "right"]);
    expect(table.rows).toEqual([
      ["Name", "Age"],
      ["Ann", "31"],
    ]);
    expect(writeTable(table)).toBe(SOURCE);
  });

  it("reads tables without outer pipes and with uneven rows", () => {
    const table = parseTable("a | b\n--- | ---\n1\n1 | 2 | 3");
    expect(table.rows).toEqual([
      ["a", "b"],
      ["1", ""],
      ["1", "2"],
    ]);
  });

  it("keeps escaped pipes inside their cell", () => {
    const table = parseTable("| a |\n| --- |\n| x \\| y |");
    expect(table.rows[1]).toHaveLength(1);
    expect(toField(table.rows[1][0])).toBe("x | y");
    expect(fromField("x | y")).toBe("x \\| y");
  });

  it("keeps line breaks inside a cell", () => {
    expect(fromField("one\ntwo")).toBe("one<br>two");
    expect(toField("one<br>two")).toBe("one\ntwo");
  });

  it("changes one cell and leaves the spacing of the others", () => {
    const spaced = "| Name   | Age |\n|--------|-----|\n| Ann    | 31  |";
    expect(withCell(spaced, 1, 1, "32")).toBe(
      "| Name   | Age |\n|--------|-----|\n| Ann    | 32  |",
    );
    expect(withCell("a | b\n--- | ---\n1", 1, 1, "2")).toBe(
      "| a | b |\n| --- | --- |\n| 1 | 2 |",
    );
  });

  it("keeps pipes after backslashes inside their cell", () => {
    const typed = "C:\\\\|D";
    const changed = withCell(SOURCE, 1, 0, fromField(typed));
    const [name, age] = parseTable(changed).rows[1];
    expect(toField(name)).toBe(typed);
    expect(age).toBe("31");
  });

  it("notices text that Markdown hides, which a rewrite would delete", () => {
    expect(hidesText(SOURCE)).toBe(false);
    expect(hidesText("| a |\n| --- |\n| 1 | |")).toBe(false);
    expect(hidesText("| a |\n| --- |\n| 1 | hidden |")).toBe(true);
  });

  it("fills an empty cell", () => {
    const table = emptyTable(2, 1);
    expect(parseTable(withCell(table, 1, 1, "x")).rows).toEqual([
      ["", ""],
      ["", "x"],
    ]);
  });

  it("adds and removes rows and columns", () => {
    const table = parseTable(SOURCE);
    expect(addRow(table, 2).rows).toHaveLength(3);
    expect(removeRow(addRow(table, 1), 1)).toEqual(table);
    expect(addColumn(table, 1).rows[1]).toEqual(["Ann", "", "31"]);
    expect(removeColumn(addColumn(table, 1), 1)).toEqual(table);
    expect(alignColumn(table, 0, "center").align).toEqual(["center", "right"]);
    // The table it started from never changes.
    expect(writeTable(table)).toBe(SOURCE);
  });

  it("finds the cell at a position", () => {
    expect(cellAt(SOURCE, SOURCE.indexOf("Ann"))).toEqual({
      row: 1,
      column: 0,
    });
    expect(cellAt(SOURCE, SOURCE.indexOf("31"))).toEqual({ row: 1, column: 1 });
    expect(cellAt(SOURCE, cellStart(SOURCE, 0, 1))).toEqual({
      row: 0,
      column: 1,
    });
  });
});
