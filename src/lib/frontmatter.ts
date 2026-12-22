// Obsidian stores note properties in a small YAML block at the very top of a
// file. Pero shows the common shapes nicely and never rewrites them.

export interface Property {
  name: string;
  values: string[];
  isList: boolean;
}

/** Returns the length of the block between the two `---` lines, or 0. */
export function frontmatterLength(content: string): number {
  if (!/^---[ \t]*\r?\n/.test(content)) return 0;
  const match = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?=\r?\n|$)/.exec(
    content,
  );
  return match ? match[0].length : 0;
}

export function withoutFrontmatter(content: string): string {
  return content.slice(frontmatterLength(content)).replace(/^\r?\n/, "");
}

function unquote(value: string): string {
  const text = value.trim();
  const quoted = /^"(.*)"$|^'(.*)'$/.exec(text);
  return quoted ? (quoted[1] ?? quoted[2]) : text;
}

/** Splits `a, "b, c"` at commas outside quotes and brackets. */
function splitInlineList(source: string): string[] {
  const parts = source.match(/(?:"[^"]*"|'[^']*'|\[\[[^\]]*\]\]|[^,])+/g) ?? [];
  return parts.map(unquote).filter(Boolean);
}

/** Returns null for YAML that is too complex to show as simple rows. */
export function parseProperties(block: string): Property[] | null {
  const lines = block.split(/\r?\n/).slice(1, -1);
  const properties: Property[] = [];
  for (const line of lines) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    const current = properties.at(-1);
    if (item) {
      if (!current || (current.values.length > 0 && !current.isList))
        return null;
      current.isList = true;
      if (item[1].trim()) current.values.push(unquote(item[1]));
      continue;
    }
    const entry = /^([^\s:#][^:]*):(?:\s+(.*))?$/.exec(line);
    if (!entry) return null;
    const value = (entry[2] ?? "").trim();
    // Multi-line text and nested objects are left to the raw view.
    if (/^[|>&*{]/.test(value)) return null;
    const list = /^\[(?!\[)(.*)\]$/.exec(value);
    properties.push({
      name: unquote(entry[1]),
      values: list
        ? splitInlineList(list[1])
        : value && value !== "[]"
          ? [unquote(value)]
          : [],
      isList: Boolean(list),
    });
  }
  return properties;
}
