import type { MarkdownConfig } from "@lezer/markdown";

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
}

export type ObsidianInline =
  | { kind: "wiki" | "embed"; raw: string; text: string; target: string }
  | { kind: "image"; raw: string; target: string; size: string }
  | { kind: "highlight" | "math"; raw: string; text: string };

// Shared recognition keeps Reading view and the editor's syntax tree in step.
export function readObsidianInline(source: string): ObsidianInline | null {
  const wiki = /^(!?)\[\[([^\]\n]+)\]\]/.exec(source);
  if (wiki) {
    const [target, ...alias] = wiki[2].split("|");
    const label = alias.join("|");
    if (wiki[1] && IMAGE.test(target.trim()))
      return { kind: "image", raw: wiki[0], target, size: label };
    return {
      kind: wiki[1] ? "embed" : "wiki",
      raw: wiki[0],
      // Obsidian shows "Note#Part" as "Note > Part".
      text: label || target.replace(/^#/, "").replace(/#\^?/g, " > "),
      target,
    };
  }
  const highlight = /^==(?=\S)((?:[^=\n]|=(?!=))+?)==/.exec(source);
  if (highlight)
    return { kind: "highlight", raw: highlight[0], text: highlight[1] };
  // A dollar next to whitespace or a digit after its closing delimiter is
  // ordinary prose/currency. Code spans and escapes are handled by the parsers.
  const math = /^\$(?![\s$])((?:\\[^\n]|[^$\\\n])+?)(?<!\s)\$(?!\d)/.exec(
    source,
  );
  if (math) return { kind: "math", raw: math[0], text: math[1] };
  return null;
}

/** Reads "#tag" at the start of `source`. "#123" alone is not a tag. */
export function readTag(source: string): string | null {
  const tag = /^#([\p{L}\p{N}\p{Emoji_Presentation}_/-]+)/u.exec(source);
  return tag && /[^\d]/.test(tag[1]) ? tag[1] : null;
}

/** A tag only counts at the start of a line or after a space. */
export function findTag(source: string): number {
  for (const match of source.matchAll(/(^|\s)(?=#)/g)) {
    const index = match.index + match[1].length;
    if (readTag(source.slice(index))) return index;
  }
  return -1;
}

export const obsidianMarkdown: MarkdownConfig = {
  defineNodes: ["ObsidianInline", "ObsidianTag"],
  parseInline: [
    {
      name: "ObsidianInline",
      before: "Link",
      parse(cx, next, pos) {
        if (next === 35) {
          if (pos > cx.offset && !/\s/.test(cx.slice(pos - 1, pos))) return -1;
          const tag = readTag(cx.slice(pos, cx.end));
          return tag
            ? cx.addElement(cx.elt("ObsidianTag", pos, pos + tag.length + 1))
            : -1;
        }
        if (![33, 91, 61, 36].includes(next)) return -1;
        const match = readObsidianInline(cx.slice(pos, cx.end));
        return match
          ? cx.addElement(cx.elt("ObsidianInline", pos, pos + match.raw.length))
          : -1;
      },
    },
  ],
};
