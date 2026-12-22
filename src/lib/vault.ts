import type { VaultFile } from "../types";
import { baseName, folderOf, joinPath, withoutExtension } from "./paths";

/** Natural order, so "Note 2" comes before "Note 10". */
const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
}).compare;

export interface FolderNode {
  name: string;
  /** Path below the vault folder. The top folder is "". */
  relative: string;
  folders: FolderNode[];
  notes: VaultFile[];
}

/** Turns the flat list from Rust into nested folders for the file explorer. */
export function buildTree(files: VaultFile[]): FolderNode {
  const root: FolderNode = { name: "", relative: "", folders: [], notes: [] };
  const known = new Map<string, FolderNode>([["", root]]);

  function folderFor(relative: string): FolderNode {
    const existing = known.get(relative);
    if (existing) return existing;
    const node: FolderNode = {
      name: baseName(relative),
      relative,
      folders: [],
      notes: [],
    };
    known.set(relative, node);
    folderFor(folderOf(relative)).folders.push(node);
    return node;
  }

  for (const file of files) {
    if (file.kind !== "image")
      folderFor(folderOf(file.relative)).notes.push(file);
  }
  for (const folder of known.values()) {
    folder.folders.sort((a, b) => byName(a.name, b.name));
    folder.notes.sort((a, b) =>
      byName(baseName(a.relative), baseName(b.relative)),
    );
  }
  return root;
}

export interface TreeRow {
  key: string;
  name: string;
  depth: number;
  folder: FolderNode | null;
  note: VaultFile | null;
}

/** Lists only the rows visible with the given folders expanded. */
export function visibleRows(
  folder: FolderNode,
  expanded: ReadonlySet<string>,
  depth = 0,
): TreeRow[] {
  const rows: TreeRow[] = [];
  for (const child of folder.folders) {
    rows.push({
      key: child.relative,
      name: child.name,
      depth,
      folder: child,
      note: null,
    });
    if (expanded.has(child.relative))
      rows.push(...visibleRows(child, expanded, depth + 1));
  }
  for (const note of folder.notes) {
    rows.push({
      key: note.relative,
      name: withoutExtension(baseName(note.relative)),
      depth,
      folder: null,
      note,
    });
  }
  return rows;
}

/** Every folder above a file: "a/b/c.md" gives "a" and "a/b". */
export function foldersAbove(relative: string): string[] {
  const parts = relative.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

// Links and file names may differ in case, and macOS can store accented
// letters in a decomposed form. Compare one normalized spelling.
function lookupKey(relative: string): string {
  return withoutExtension(relative.replace(/\\/g, "/"))
    .normalize("NFC")
    .toLowerCase();
}

export interface VaultIndex {
  byPath: Map<string, VaultFile>;
  byName: Map<string, VaultFile[]>;
}

export function indexVault(files: VaultFile[]): VaultIndex {
  const index: VaultIndex = { byPath: new Map(), byName: new Map() };
  for (const file of files) {
    const key = lookupKey(file.relative);
    // "README.md" wins over a text file named "readme".
    if (index.byPath.get(key)?.kind !== "note" || file.kind === "note")
      index.byPath.set(key, file);
    const name = baseName(key);
    const sameName = index.byName.get(name);
    if (sameName) sameName.push(file);
    else index.byName.set(name, [file]);
  }
  return index;
}

/**
 * Finds the file a link points to, in the same order Obsidian does: the exact
 * path in the vault, then a matching name, preferring files close to the note
 * containing the link.
 */
export function resolveFile(
  index: VaultIndex,
  target: string,
  fromRelative: string | null,
): VaultFile | null {
  const folder = fromRelative === null ? "" : folderOf(fromRelative);
  if (/^\.\.?\//.test(target)) {
    const beside = index.byPath.get(lookupKey(joinPath(folder, target)));
    if (beside || target.startsWith("../")) return beside ?? null;
  }
  const key = lookupKey(target.replace(/^(\.?\/)+/, ""));
  if (!key) return null;
  const exact = index.byPath.get(key);
  if (exact) return exact;
  const candidates = (index.byName.get(baseName(key)) ?? []).filter((file) =>
    `/${lookupKey(file.relative)}`.endsWith(`/${key}`),
  );
  const distance = (file: VaultFile) =>
    // "README.md" wins over a text file named "README".
    (file.kind === "note" ? 0 : 100_000) +
    (folderOf(file.relative) === folder ? 0 : 10_000) +
    file.relative.length;
  return candidates.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

/** Splits "Note#Heading" into the note and the place inside it. */
export function splitLink(link: string): { target: string; section: string } {
  const hash = link.indexOf("#");
  return hash < 0
    ? { target: link.trim(), section: "" }
    : { target: link.slice(0, hash).trim(), section: link.slice(hash + 1) };
}

/** The shortest link text that still points to exactly one note. */
export function linkTextFor(index: VaultIndex, file: VaultFile): string {
  const path = withoutExtension(file.relative);
  const sameName = index.byName.get(baseName(lookupKey(path))) ?? [];
  return sameName.length > 1 ? path : baseName(path);
}
