import { frontmatterLength, parseProperties } from "./frontmatter";
import type { PdfMargins, PdfPaper, PdfSpacing, PdfStyle } from "../types";

export const PDF_STYLES: [PdfStyle, string][] = [
  ["academic", "Academic"],
  ["report", "Report"],
  ["clean", "Clean"],
];

export const PDF_PAPERS: [PdfPaper, string][] = [
  ["a4", "A4"],
  ["us-letter", "US Letter"],
];

export const PDF_MARGINS: [PdfMargins, string][] = [
  ["narrow", "Narrow"],
  ["normal", "Normal"],
  ["wide", "Wide"],
];

export const PDF_SPACINGS: [PdfSpacing, string][] = [
  ["compact", "Compact"],
  ["normal", "Normal"],
  ["relaxed", "Relaxed"],
];

export const MIN_PDF_FONT_SIZE = 8;
export const MAX_PDF_FONT_SIZE = 16;

export function defaultFontSizeFor(style: PdfStyle): number {
  return style === "clean" ? 10 : 10.5;
}

export interface PdfNoteSettings {
  style: PdfStyle;
  paper: PdfPaper;
  fontSize: number;
  hasCustomFontSize: boolean;
  margins: PdfMargins;
  spacing: PdfSpacing;
  template: string | null;
  toc: boolean;
  numbering: boolean;
  cover: boolean;
  /** False when existing frontmatter uses complex YAML that Pero refuses to rewrite. */
  editable: boolean;
}

const BOOL_TRUE = new Set(["true", "yes", "on", "1"]);
const BOOL_FALSE = new Set(["false", "no", "off", "0"]);

function asStyle(value: string | undefined, fallback: PdfStyle): PdfStyle {
  const lower = value?.trim().toLowerCase();
  if (lower === "academic" || lower === "report" || lower === "clean")
    return lower;
  return fallback;
}

function asPaper(value: string | undefined, fallback: PdfPaper): PdfPaper {
  const lower = value?.trim().toLowerCase();
  if (lower === "a4") return "a4";
  if (lower === "us-letter" || lower === "letter") return "us-letter";
  return fallback;
}

function asBool(value: string | undefined, fallback: boolean): boolean {
  const lower = value?.trim().toLowerCase();
  if (!lower) return fallback;
  if (BOOL_TRUE.has(lower)) return true;
  if (BOOL_FALSE.has(lower)) return false;
  return fallback;
}

function asMargins(value: string | undefined): PdfMargins {
  const lower = value?.trim().toLowerCase();
  if (lower === "narrow" || lower === "wide") return lower;
  return "normal";
}

function asSpacing(value: string | undefined): PdfSpacing {
  const lower = value?.trim().toLowerCase();
  if (lower === "compact" || lower === "relaxed") return lower;
  return "normal";
}

function parseFontSize(value: string | undefined): number | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/pt$/i, "").trim();
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return (
    Math.round(
      Math.min(MAX_PDF_FONT_SIZE, Math.max(MIN_PDF_FONT_SIZE, num)) * 2,
    ) / 2
  );
}

export function formatFontSizePt(size: number): string {
  return Number.isInteger(size) ? `${size}pt` : `${size.toFixed(1)}pt`;
}

export function readPdfSettings(
  content: string,
  defaults: { pdfStyle: PdfStyle; pdfPaper: PdfPaper },
): PdfNoteSettings {
  const normalized = content.replace(/\r\n?/g, "\n");
  const len = frontmatterLength(normalized);
  if (len === 0) {
    return {
      style: defaults.pdfStyle,
      paper: defaults.pdfPaper,
      fontSize: defaultFontSizeFor(defaults.pdfStyle),
      hasCustomFontSize: false,
      margins: "normal",
      spacing: "normal",
      template: null,
      toc: false,
      numbering: false,
      cover: false,
      editable: true,
    };
  }

  const parsed = parseProperties(normalized.slice(0, len));
  if (parsed === null) {
    return {
      style: defaults.pdfStyle,
      paper: defaults.pdfPaper,
      fontSize: defaultFontSizeFor(defaults.pdfStyle),
      hasCustomFontSize: false,
      margins: "normal",
      spacing: "normal",
      template: null,
      toc: false,
      numbering: false,
      cover: false,
      editable: false,
    };
  }

  const map = new Map<string, string>();
  for (const prop of parsed) {
    if (!prop.isList && prop.values.length > 0) {
      map.set(prop.name.toLowerCase(), prop.values[0]);
    }
  }

  const style = asStyle(map.get("pdf-style"), defaults.pdfStyle);
  const customFontSize = parseFontSize(map.get("pdf-font-size"));
  const templateRaw = map.get("pdf-template")?.trim() ?? "";

  return {
    style,
    paper: asPaper(map.get("pdf-paper"), defaults.pdfPaper),
    fontSize: customFontSize ?? defaultFontSizeFor(style),
    hasCustomFontSize: customFontSize !== null,
    margins: asMargins(map.get("pdf-margins")),
    spacing: asSpacing(map.get("pdf-spacing")),
    template: templateRaw || null,
    toc: asBool(map.get("pdf-toc"), false),
    numbering: asBool(map.get("pdf-numbering"), false),
    cover: asBool(map.get("pdf-cover"), false),
    editable: true,
  };
}

/**
 * Computes a minimal CodeMirror change (in normalized `\n` document coordinates)
 * to set or remove one simple `key: value` property in YAML frontmatter.
 * Returns `null` if existing frontmatter is too complex to rewrite safely.
 */
export function computePropertyEdit(
  content: string,
  key: string,
  value: string | null,
): { from: number; to: number; insert: string } | null {
  const normalized = content.replace(/\r\n?/g, "\n");
  const len = frontmatterLength(normalized);
  const safeKey = key.trim();

  if (len === 0) {
    if (value === null) return null;
    const prefix = `---\n${safeKey}: ${value}\n---\n`;
    const spacer = normalized.startsWith("\n") || normalized === "" ? "" : "\n";
    return { from: 0, to: 0, insert: `${prefix}${spacer}` };
  }

  const block = normalized.slice(0, len);
  if (parseProperties(block) === null) return null;

  const lines = block.split("\n");
  // lines[0] is "---", lines[lines.length - 1] is "---".
  const escapedKey = safeKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^${escapedKey}\\s*:`, "i");

  let offset = lines[0].length + 1;
  for (let i = 1; i < lines.length - 1; i += 1) {
    const line = lines[i];
    const lineEnd = offset + line.length;
    if (!/^[ \t]/.test(line) && pattern.test(line.trim())) {
      // Include any indented list-item lines belonging to this key.
      let blockEnd = lineEnd;
      let j = i + 1;
      while (j < lines.length - 1 && /^\s*-\s+/.test(lines[j])) {
        blockEnd += 1 + lines[j].length;
        j += 1;
      }
      if (value === null) {
        return { from: offset, to: blockEnd + 1, insert: "" };
      }
      return { from: offset, to: blockEnd, insert: `${safeKey}: ${value}` };
    }
    offset = lineEnd + 1;
  }

  if (value === null) return null;
  // Insert right before the closing `---` line.
  const closingStart = len - lines[lines.length - 1].length;
  return {
    from: closingStart,
    to: closingStart,
    insert: `${safeKey}: ${value}\n`,
  };
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
const REMOTE_URL = /^https?:\/\//i;

/**
 * Extracts local image targets (`![[...]]` and `![](...)`) outside code fences
 * so the frontend can resolve vault paths before calling Rust.
 */
export function collectLocalImageTargets(markdown: string): string[] {
  const targets = new Set<string>();
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (fenceChar) {
      let count = 0;
      while (trimmed[count] === fenceChar) count += 1;
      if (count >= fenceLen && trimmed.slice(count).trim() === "") {
        fenceChar = null;
      }
      continue;
    }
    const open = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fenceChar = open[1][0];
      fenceLen = open[1].length;
      continue;
    }

    for (const match of line.matchAll(/!\[\[([^\]\n]+)\]\]/g)) {
      const rawTarget = match[1].split("|")[0].replace(/\\$/, "").trim();
      if (rawTarget && !REMOTE_URL.test(rawTarget) && IMAGE_EXT.test(rawTarget))
        targets.add(rawTarget);
    }
    for (const match of line.matchAll(/!\[[^\]]*\]\(([^)\n]+)\)/g)) {
      let rawTarget = match[1].trim();
      if (rawTarget.startsWith("<") && rawTarget.endsWith(">")) {
        rawTarget = rawTarget.slice(1, -1).trim();
      } else {
        rawTarget = rawTarget.split(/\s+"/)[0].trim();
      }
      if (rawTarget && !REMOTE_URL.test(rawTarget)) {
        targets.add(rawTarget);
      }
    }
  }

  return [...targets];
}

export function styleLabel(style: PdfStyle): string {
  return PDF_STYLES.find(([value]) => value === style)?.[1] ?? "Academic";
}

export function paperLabel(paper: PdfPaper): string {
  return PDF_PAPERS.find(([value]) => value === paper)?.[1] ?? "A4";
}
