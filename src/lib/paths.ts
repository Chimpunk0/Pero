// Small helpers for file paths. Pero runs on macOS and Windows, so both
// kinds of separators are understood everywhere.

const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;

// Endings somebody may type as part of a name. "Version 1.2" has none of them
// and stays a note. The longer list of files shown in a folder is in vault.rs.
const TYPED_ENDING =
  /\.(txt|log|csv|json|ya?ml|toml|ini|html?|xml|css|scss|jsx?|tsx?|mjs|vue|php|rs|py|rb|go|java|kt|swift|c|h|cc|cpp|hpp|cs|lua|r|jl|sql|tex|sh|zsh|bat|ps1)$/i;

export function isMarkdownName(name: string): boolean {
  return MARKDOWN.test(name);
}

export function withoutExtension(name: string): string {
  return name.replace(MARKDOWN, "");
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The folder containing `path`, without a trailing separator. */
export function folderOf(path: string): string {
  const end = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return end < 0 ? "" : path.slice(0, end);
}

/** Joins a relative link to a folder, resolving `.` and `..` on the way. */
export function joinPath(folder: string, relative: string): string {
  const separator = folder.includes("\\") ? "\\" : "/";
  const parts = folder.split(/[\\/]/);
  if (folder === "") parts.pop();
  for (const part of relative.split(/[\\/]/)) {
    if (part === "" || part === ".") continue;
    // Nothing is above "/", which is the empty part at the start.
    if (part === "..") {
      if (parts.length > 1 || parts[0] !== "") parts.pop();
    } else parts.push(part);
  }
  return parts.join(separator);
}

/** The last few folders above a file, for showing where a note lives. */
export function shortFolder(path: string, count = 2): string {
  return (
    folderOf(path).split(/[\\/]/).filter(Boolean).slice(-count).join(" / ") ||
    "/"
  );
}

/** Removes characters that cannot be part of a file name. */
export function allowedInName(name: string): string {
  const forbidden = /Win/.test(navigator.platform)
    ? /[\\/:*?"<>|\n\r\t]/g
    : /[\\/:\n\r\t]/g;
  // A dot at the start would hide the file.
  return name.replace(forbidden, "").replace(/^[.\s]+/, "");
}

/** True for "main.rs" and "file.pdf", but not for "Version 1.2". */
export function hasEnding(name: string): boolean {
  return /\.[a-z][a-z\d]{0,9}$/i.test(name);
}

/** The file name for a title somebody typed. Without an ending it is a note. */
export function fileNameFor(title: string): string {
  const name = allowedInName(title).trim() || "Untitled";
  return isMarkdownName(name) || TYPED_ENDING.test(name) ? name : `${name}.md`;
}

export function isInside(folder: string, path: string): boolean {
  const root = folder.replace(/[\\/]+$/, "");
  return path.startsWith(root) && /^[\\/]/.test(path.slice(root.length));
}
