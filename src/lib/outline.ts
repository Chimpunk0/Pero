import { frontmatterLength } from "./frontmatter";

export interface Heading {
  level: number;
  text: string;
  /** 1-based line number in the note. */
  line: number;
}

/** Removes Markdown marks, so "**Big** [[Note|idea]]" reads "Big idea". */
function plainText(markdown: string): string {
  return markdown
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|==|`)(.+?)\1/g, "$2")
    .replace(/(^|\W)[*_](\S.*?)[*_](?=\W|$)/g, "$1$2")
    .trim();
}

/** Lists the headings of a note, ignoring `#` inside code and properties. */
export function readOutline(content: string): Heading[] {
  const headings: Heading[] = [];
  const skip = frontmatterLength(content);
  const lines = content.split(/\r\n|\n|\r/);
  const firstLine = skip
    ? content.slice(0, skip).split(/\r\n|\n|\r/).length
    : 0;
  let fence = "";

  for (let index = firstLine; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = "";
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(
      line,
    );
    if (atx) {
      headings.push({
        level: atx[1].length,
        text: plainText(atx[2] ?? ""),
        line: index + 1,
      });
      continue;
    }
    // A line of === or --- turns the text above it into a heading.
    const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
    const above = index > firstLine ? lines[index - 1] : "";
    if (
      underline &&
      above.trim() &&
      !/^\s*([-*+>|#]|\d+[.)]\s)/.test(above) &&
      !/^ {4}/.test(above) &&
      headings.at(-1)?.line !== index
    ) {
      headings.push({
        level: underline[1][0] === "=" ? 1 : 2,
        text: plainText(above),
        line: index,
      });
    }
  }
  return headings;
}

const comparable = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** Finds the line for `[[Note#Heading]]` or `[[Note#^block]]`. */
export function findSection(content: string, section: string): number | null {
  if (section.startsWith("^")) {
    const lines = content.split(/\r\n|\n|\r/);
    const index = lines.findIndex((line) => line.trimEnd().endsWith(section));
    return index < 0 ? null : index + 1;
  }
  // "[[Note#Chapter#Part]]" names a path of headings. The last one matters.
  const wanted = comparable(section.split("#").pop() ?? "");
  return (
    readOutline(content).find((heading) => comparable(heading.text) === wanted)
      ?.line ?? null
  );
}
