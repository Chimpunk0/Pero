import { describe, expect, it } from "vitest";
import { indentationOf } from "./indentation";
import { loadLanguage } from "./languages";

const languageOf = async (name: string) =>
  (await loadLanguage(name))?.language.name;

describe("languages", () => {
  it("recognises a file by its name", async () => {
    expect(await languageOf("main.rs")).toBe("rust");
    expect(await languageOf("script.py")).toBe("python");
    expect(await languageOf("App.tsx")).toBe("typescript");
    expect(await loadLanguage("Dockerfile")).not.toBeNull();
  });

  it("uses a similar language for endings it does not know", async () => {
    expect(await languageOf("tsconfig.jsonc")).toBe("json");
    expect(await languageOf("books.base")).toBe("yaml");
    expect(await loadLanguage("setup.zsh")).not.toBeNull();
    expect(await loadLanguage("QUERY.SQL")).not.toBeNull();
  });

  it("shows everything else as plain text", async () => {
    expect(await loadLanguage("todo.txt")).toBeNull();
    expect(await loadLanguage("LICENSE")).toBeNull();
  });
});

describe("indentation", () => {
  it("continues what the file already uses", () => {
    expect(indentationOf("a.js", "if (a) {\n  b;\n    c;\n}")).toBe("  ");
    expect(indentationOf("a.py", "def a():\n    pass")).toBe("    ");
    expect(indentationOf("a.c", "int a;\n\tint b;")).toBe("\t");
    expect(indentationOf("a.js", "/**\n * Text\n */\nif (a)\n    b;")).toBe(
      "    ",
    );
  });

  it("starts new files with a sensible choice", () => {
    expect(indentationOf("main.rs", "")).toBe("    ");
    expect(indentationOf("Makefile", "all:")).toBe("\t");
  });
});
