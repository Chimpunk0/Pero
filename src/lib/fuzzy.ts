export interface FuzzyMatch {
  score: number;
  /** Positions of the matched letters, used to highlight them. */
  positions: number[];
}

/**
 * Checks that all letters of `query` appear in `text` in order. Letters at the
 * start of a word or right after the previous match score higher, so "gs"
 * prefers "Getting Started" over "things".
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const needle = query.normalize("NFC").toLowerCase().replace(/\s+/g, "");
  const haystack = text.toLowerCase();
  if (!needle) return { score: 0, positions: [] };

  // Letters in a row are what people usually mean. At the start of a word they
  // always win; in the middle of one, the first letters of words may be better.
  const plain = query.trim().toLowerCase();
  const anywhere = haystack.indexOf(plain);
  if (anywhere >= 0) {
    let start = anywhere;
    while (start >= 0 && !startsWord(text, start))
      start = haystack.indexOf(plain, start + 1);
    const at = start >= 0 ? start : anywhere;
    return {
      score:
        start >= 0
          ? 1000 - at - text.length
          : 10 * (plain.length - 1) - Math.min(at, 10) - text.length / 10,
      positions: Array.from(plain, (_, offset) => at + offset),
    };
  }

  const positions: number[] = [];
  let score = 0;
  let from = 0;
  for (const letter of needle) {
    const found = haystack.indexOf(letter, from);
    if (found < 0) return null;
    if (startsWord(text, found)) score += 10;
    if (positions.at(-1) === found - 1) score += 8;
    score -= Math.min(found - from, 10);
    positions.push(found);
    from = found + 1;
  }
  return { score: score - text.length / 10, positions };
}

function startsWord(text: string, index: number): boolean {
  return index === 0 || /[\s/_\-.]/.test(text[index - 1]);
}
