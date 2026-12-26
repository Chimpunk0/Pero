import {
  LanguageDescription,
  type LanguageSupport,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";

// This file is only loaded together with the first code file, and each
// language only when it is needed. Notes start just as fast as before.

/** Endings CodeMirror does not know, and a similar one that it does. */
const SIMILAR = new Map([
  ["base", "yaml"],
  ["zsh", "sh"],
  ["jsonc", "json"],
  ["json5", "json"],
  ["htm", "html"],
  ["conf", "ini"],
  ["env", "ini"],
]);

/** Finds the colors for a file by its name. Null means plain text. */
export async function loadLanguage(
  fileName: string,
): Promise<LanguageSupport | null> {
  const ending = fileName.split(".").pop()!.toLowerCase();
  const similar = SIMILAR.get(ending);
  const name = similar
    ? `file.${similar}`
    : // Some endings are only known in lower case, such as "R" and "SQL".
      fileName.slice(0, fileName.length - ending.length) + ending;
  const found =
    LanguageDescription.matchFilename(languages, fileName) ??
    LanguageDescription.matchFilename(languages, name);
  return found ? found.load() : null;
}
