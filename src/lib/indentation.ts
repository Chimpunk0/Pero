const TABS_EXPECTED = /(^makefile|\.mk|\.go)$/i;

/**
 * What the Tab key should insert: whatever the file already uses. In some
 * files, such as a Makefile, the wrong choice would break them.
 */
export function indentationOf(fileName: string, text: string): string {
  let narrowest = 0;
  // The beginning says enough, and a large file opens faster this way.
  const start = text.slice(0, 50_000);
  for (const [line, space] of start.matchAll(/^([\t ]+)\S/gm)) {
    if (line.startsWith("\t")) return "\t";
    // One space is usually a comment such as " * text", not an indentation.
    if (space.length > 1 && (!narrowest || space.length < narrowest))
      narrowest = space.length;
  }
  if (narrowest) return " ".repeat(Math.min(narrowest, 8));
  return TABS_EXPECTED.test(fileName) ? "\t" : "    ";
}
