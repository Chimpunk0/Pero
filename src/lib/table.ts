// Markdown tables as rows and columns. These functions only turn text into
// other text, so everything about the table format can be read and tested here.

export type Align = "left" | "center" | "right" | null;

export interface Table {
  align: Align[];
  /** Cell texts as written in the note. The first row holds the headings. */
  rows: string[][];
}

interface Cell {
  /** Everything between two pipes. */
  start: number;
  end: number;
  /** The same without the spaces around the text. */
  from: number;
  to: number;
}

/** Finds the cells of one line. `\|` is a pipe inside a cell. */
function splitRow(line: string): Cell[] {
  const cells: Cell[] = [];
  let start = /^\s*\|?/.exec(line)![0].length;
  const add = (end: number) => {
    const text = line.slice(start, end);
    const from = start + (text.length - text.trimStart().length);
    cells.push({
      start,
      end,
      from: Math.min(from, end),
      to: Math.max(start + text.trimEnd().length, Math.min(from, end)),
    });
  };
  for (let index = start; index < line.length; index += 1) {
    if (line[index] === "\\") index += 1;
    else if (line[index] === "|") {
      add(index);
      start = index + 1;
    }
  }
  if (line.slice(start).trim()) add(line.length);
  return cells;
}

const alignOf = (cell: string): Align => {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : right ? "right" : left ? "left" : null;
};

export function parseTable(source: string): Table {
  const [head, line, ...body] = source.split("\n");
  const texts = (row: string) =>
    splitRow(row).map(({ from, to }) => row.slice(from, to));
  const headings = texts(head);
  const align = texts(line ?? "").map(alignOf);
  return {
    align: headings.map((_, column) => align[column] ?? null),
    // Short rows are filled up and extra cells ignored, as when rendering.
    rows: [headings, ...body.map(texts)].map((row) =>
      headings.map((_, column) => row[column] ?? ""),
    ),
  };
}

/**
 * True when a row has more text than the table has columns. Markdown does not
 * show such text, and writing the table again would delete it.
 */
export function hidesText(source: string): boolean {
  const [head, , ...body] = source.split("\n");
  const columns = splitRow(head).length;
  return body.some((row) =>
    splitRow(row)
      .slice(columns)
      .some(({ from, to }) => from < to),
  );
}

export function writeTable({ align, rows }: Table): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const dashes = align.map(
    (side) =>
      ({ left: ":---", center: ":---:", right: "---:", none: "---" })[
        side ?? "none"
      ],
  );
  const [head, ...body] = rows;
  return [head, dashes, ...body].map(line).join("\n");
}

export function emptyTable(columns: number, rows: number): string {
  const row = () => Array.from({ length: columns }, () => "");
  return writeTable({
    align: Array.from({ length: columns }, () => null),
    rows: Array.from({ length: rows + 1 }, row),
  });
}

/** Row 0 is the first line; the line with dashes comes after it. */
const lineOf = (row: number) => (row === 0 ? 0 : row + 1);

/**
 * The smallest change that puts `text` into a cell, so the rest of the table
 * keeps the spacing somebody gave it.
 */
export function changeCell(
  source: string,
  row: number,
  column: number,
  text: string,
): { from: number; to: number; insert: string } {
  const lines = source.split("\n");
  const line = lines[lineOf(row)] ?? "";
  const cell = splitRow(line)[column];
  const closed = /^\s*\|.*[^\\]\|\s*$/.test(line);
  if (!cell || !closed) {
    const table = parseTable(source);
    table.rows[row][column] = text;
    return { from: 0, to: source.length, insert: writeTable(table) };
  }
  const offset = lines
    .slice(0, lineOf(row))
    .reduce((sum, { length }) => sum + length + 1, 0);
  return cell.from === cell.to
    ? {
        from: offset + cell.start,
        to: offset + cell.end,
        insert: ` ${text} `,
      }
    : { from: offset + cell.from, to: offset + cell.to, insert: text };
}

/** The cell at a position in the source, for a cursor moving into a table. */
export function cellAt(
  source: string,
  position: number,
): { row: number; column: number } {
  const lines = source.slice(0, position).split("\n");
  const line = lines.length - 1;
  const cells = splitRow(source.split("\n")[line]);
  const found = cells.findIndex(({ end }) => lines[line].length <= end);
  return {
    row: line === 0 ? 0 : Math.max(1, line - 1),
    column: found < 0 ? Math.max(0, cells.length - 1) : found,
  };
}

/** Where a cell starts in the source. */
export function cellStart(source: string, row: number, column: number): number {
  const lines = source.split("\n");
  const before = lines
    .slice(0, lineOf(row))
    .reduce((sum, { length }) => sum + length + 1, 0);
  const line = lines[lineOf(row)] ?? "";
  return Math.min(
    source.length,
    before + (splitRow(line)[column]?.from ?? line.length),
  );
}

/** What people see while editing: real pipes and real line breaks. */
export function toField(text: string): string {
  return text.replace(/\\\|/g, "|").replace(/<br\s*\/?>/gi, "\n");
}

/** A table row must stay on one line, and pipes would end the cell. */
export function fromField(value: string): string {
  const text = value
    .trim()
    // Two backslashes are one real backslash, so only an odd number of them
    // keeps the pipe from ending the cell.
    .replace(/(\\*)\|/g, (match, slashes: string) =>
      slashes.length % 2 ? match : `${slashes}\\|`,
    )
    .replace(/\r?\n/g, "<br>");
  // A single backslash at the end would swallow the pipe after it.
  return /(^|[^\\])(\\\\)*\\$/.test(text) ? `${text} ` : text;
}

const inserted = <T>(list: T[], index: number, item: T) => [
  ...list.slice(0, index),
  item,
  ...list.slice(index),
];
const without = <T>(list: T[], index: number) =>
  list.filter((_, position) => position !== index);

export function addRow(table: Table, index: number): Table {
  const row = table.align.map(() => "");
  return { ...table, rows: inserted(table.rows, index, row) };
}

export function removeRow(table: Table, index: number): Table {
  return { ...table, rows: without(table.rows, index) };
}

export function addColumn(table: Table, index: number): Table {
  return {
    align: inserted(table.align, index, null),
    rows: table.rows.map((row) => inserted(row, index, "")),
  };
}

export function removeColumn(table: Table, index: number): Table {
  return {
    align: without(table.align, index),
    rows: table.rows.map((row) => without(row, index)),
  };
}

export function alignColumn(table: Table, index: number, align: Align): Table {
  return {
    ...table,
    align: table.align.map((side, column) => (column === index ? align : side)),
  };
}
