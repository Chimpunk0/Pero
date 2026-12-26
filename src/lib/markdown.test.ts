import { describe, expect, it, vi } from "vitest";
import { loadImages, renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("renders common Markdown", () => {
    const html = renderMarkdown("# Title\n\n**strong** and `code`");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>strong</strong>");
    expect(html).toContain("<code>code</code>");
  });

  it("removes executable HTML and event handlers", () => {
    const html = renderMarkdown(
      '<script>alert(1)</script><img src="x" onerror="alert(2)">',
    );
    expect(html).not.toContain("script");
    expect(html).not.toContain("onerror");
  });

  it("removes dangerous URLs", () => {
    const html = renderMarkdown("[unsafe](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
  });

  it("opens web links outside the webview safely", () => {
    const html = renderMarkdown("[site](https://example.com)");
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("keeps fragment links inside the preview", () => {
    const html = renderMarkdown("[section](#section)");
    expect(html).toContain('href="#section"');
    expect(html).not.toContain('target="_blank"');
  });

  it("reads encoded links to headings", () => {
    expect(renderMarkdown("[Jump](#My%20Heading)")).toContain(
      'href="#My Heading"',
    );
  });

  it("does not let a note disguise where a link leads", () => {
    const html = renderMarkdown(
      '<a href="https://good.example" data-live-href="https://bad.example">x</a>',
    );
    expect(html).not.toContain("bad.example");
  });

  it("keeps safe task checkboxes but removes interactive inputs", () => {
    const html = renderMarkdown(
      '- [x] done\n\n<input type="text" value="secret">',
    );
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("disabled");
    expect(html).not.toContain('type="text"');
    expect(html).not.toContain("secret");
  });
});

it("renders Obsidian inline syntax without interpreting it inside code", () => {
  const html = renderMarkdown(
    "[[folder/note|Alias]] ==**important**== $x^2$\n\n`[[literal]] ==literal== $x$`",
  );
  const root = document.createElement("div");
  root.innerHTML = html;
  const link = root.querySelector<HTMLElement>(".internal-link")!;
  expect(link.textContent).toBe("Alias");
  expect(link.dataset.link).toBe("folder/note");
  expect(root.querySelector("mark strong")?.textContent).toBe("important");
  expect(root.querySelectorAll(".katex")).toHaveLength(1);
  expect(root.querySelector("code")?.textContent).toBe(
    "[[literal]] ==literal== $x$",
  );
});

it("renders nested callout content, note links and local pictures without real addresses", () => {
  const html = renderMarkdown(
    "> [!warning]- **Careful**\n> Text with [[Note]].\n>\n> - item\n\n[local](note.md) ![diagram](assets/diagram.png) ![[other.png]]",
  );
  const root = document.createElement("div");
  root.innerHTML = html;
  expect(
    root.querySelector(".callout-warning .callout-title strong")?.textContent,
  ).toBe("Careful");
  expect(root.querySelector(".callout li")?.textContent).toBe("item");
  // The webview must never load or visit local paths by itself.
  expect(root.querySelectorAll("a[href], img[src]")).toHaveLength(0);
  expect(
    Array.from(root.querySelectorAll("a"), (link) => link.dataset.link),
  ).toEqual(["Note", "./note.md"]);
  expect(
    Array.from(root.querySelectorAll("img"), (image) => image.dataset.image),
  ).toEqual(["./assets/diagram.png", "other.png"]);
});

it("marks links to notes that do not exist", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(
    "[[Here]] [[Missing]] [m](missing%20too.md)",
    {
      linkExists: (link) => link === "Here",
    },
  );
  const links = Array.from(root.querySelectorAll<HTMLElement>("a"));
  expect(links.map((link) => link.classList.contains("is-unresolved"))).toEqual(
    [false, true, true],
  );
  expect(links[2].dataset.link).toBe("./missing too.md");
});

it("never gives the webview a local address, even from raw HTML", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(
    '<img src="file:///etc/a.png"> ![b](file:///etc/b.png) ![c](/etc/c.png) <a href="file:///etc/hosts">d</a> <a href="https://example.com" data-link="note">e</a>',
  );
  expect(root.querySelector("img[src], a[href^='file:']")).toBeNull();
  // A web link cannot pretend to be a note link either.
  const web = root.querySelector<HTMLElement>("a[href]")!;
  expect(web.dataset.link).toBeUndefined();
});

it("recognizes tags like Obsidian does", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(
    "#idea and #home/garden, issue #123, C#sharp, `#code`\n\n# Heading",
  );
  expect(
    Array.from(
      root.querySelectorAll<HTMLElement>("[data-tag]"),
      (tag) => tag.dataset.tag,
    ),
  ).toEqual(["idea", "home/garden"]);
  expect(root.querySelector("h1")?.textContent).toBe("Heading");
});

describe("properties", () => {
  const note =
    '---\ntags: [a, b]\nrelated: "[[Ideas]]"\ndone: true\nempty:\n---\n\nText';

  it("shows simple properties above the text", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(note, { properties: true });
    const names = Array.from(root.querySelectorAll("dt"), (e) => e.textContent);
    expect(names).toEqual(["tags", "related", "done", "empty"]);
    expect(root.querySelectorAll("dd [data-tag]")).toHaveLength(2);
    expect(root.querySelector<HTMLElement>("dd [data-link]")).toHaveProperty(
      "dataset.link",
      "Ideas",
    );
    expect(root.querySelector("dd input")).toHaveProperty("checked", true);
    expect(root.querySelector("p")?.textContent).toBe("Text");
    expect(root.querySelector("h2, hr")).toBeNull();
  });

  it("keeps HTML in properties inert", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(
      "---\n<img src=x onerror=alert(1)>: <script>alert(2)</script>\nlink: javascript:alert(3)\n---\n",
      { properties: true },
    );
    expect(root.querySelector("img, script, a[href]")).toBeNull();
    expect(root.textContent).toContain("<script>alert(2)</script>");
  });

  it("shows complex YAML as written", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("---\na:\n  b: 1\n---\n", {
      properties: true,
    });
    expect(root.querySelector(".properties pre")?.textContent).toBe(
      "a:\n  b: 1",
    );
  });
});

describe("pictures", () => {
  it("understands sizes in both notations", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("![[a.png|300]] ![Photo|200x100](b.png)");
    const [first, second] = root.querySelectorAll("img");
    expect(first.getAttribute("width")).toBe("300");
    expect(first.alt).toBe("a.png");
    expect(second.getAttribute("width")).toBe("200");
    expect(second.getAttribute("height")).toBe("100");
    expect(second.alt).toBe("Photo");
  });

  it("loads found pictures and names the missing ones", async () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("![[found.png]] ![[lost.png]]");
    loadImages(root, async (source) =>
      source === "found.png" ? "blob:found" : null,
    );
    await vi.waitFor(() =>
      expect(root.querySelector(".missing-image")?.textContent).toBe(
        "Image not found: lost.png",
      ),
    );
    expect(root.querySelector("img")?.getAttribute("src")).toBe("blob:found");
  });
});

it("keeps scripts and unsafe formula commands inert in extended syntax", () => {
  const html = renderMarkdown(
    "[[<img src=x onerror=alert(1)>|<script>alert(1)</script>]]\n\n> [!tip] <img src=x onerror=alert(2)>\n> ==<script>alert(3)</script>==\n\n$\\href{javascript:alert(4)}{click}$\n\n$$\n\\htmlClass{unsafe}{x}\n$$",
  );
  const root = document.createElement("div");
  root.innerHTML = html;
  expect(
    root.querySelector("script, [onerror], a[href^='javascript:'], .unsafe"),
  ).toBeNull();
});

it("styles tasks consistently and leaves ordinary lists and currency alone", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(
    "- [x] Done\n- [ ] Todo\n- Ordinary\n\nCosts $10 and $20.",
  );
  expect(root.querySelectorAll(".task-item")).toHaveLength(2);
  expect(root.querySelectorAll(".task-complete")).toHaveLength(1);
  expect(
    root.querySelector(".task-complete input")?.hasAttribute("disabled"),
  ).toBe(true);
  expect(root.querySelector(".katex")).toBeNull();
});

it("enables task checkboxes with CodeMirror offsets when interactive", () => {
  const source =
    "---\r\ndone: true\r\n---\r\n\r\n- [ ] First\r\n- [x] Second\r\n";
  const normalized = source.replace(/\r\n/g, "\n");
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(source, {
    properties: true,
    interactiveTasks: true,
  });
  const propBox = root.querySelector<HTMLInputElement>(".properties input")!;
  expect(propBox.disabled).toBe(true);
  expect(propBox.dataset.taskFrom).toBeUndefined();

  const tasks = Array.from(
    root.querySelectorAll<HTMLInputElement>("li input.task-checkbox"),
  );
  expect(tasks).toHaveLength(2);
  expect(tasks.every((box) => !box.disabled)).toBe(true);
  expect(Number(tasks[0].dataset.taskFrom)).toBe(normalized.indexOf("[ ]"));
  expect(Number(tasks[1].dataset.taskFrom)).toBe(normalized.indexOf("[x]"));
});

it("keeps checkboxes enabled when another task item is empty", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown("- [ ] First\n- [ ] \n- [x] Third", {
    interactiveTasks: true,
  });
  const tasks = Array.from(
    root.querySelectorAll<HTMLInputElement>("li input.task-checkbox"),
  );
  expect(tasks).toHaveLength(2);
  expect(tasks.every((box) => !box.disabled)).toBe(true);
  expect(Number(tasks[0].dataset.taskFrom)).toBe(2);
  expect(Number(tasks[1].dataset.taskFrom)).toBe(21);
});

it("keeps checkboxes disabled if raw HTML makes task counts ambiguous", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(
    '- [ ] Real task\n- <input type="checkbox" data-gfm-task=""> Raw box',
    { interactiveTasks: true },
  );
  const inputs = Array.from(
    root.querySelectorAll<HTMLInputElement>("input.task-checkbox"),
  );
  expect(inputs.every((box) => box.disabled)).toBe(true);
});

it("renders aligned Markdown tables with inline formatting and keyboard scrolling", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(
    "| Item | Note | Value |\n| :--- | :---: | ---: |\n| **First** | A \\| B | 42 |\n| Second | ==important== | $x^2$ |",
  );
  const scroll = root.querySelector(".table-scroll")!;
  expect(scroll.getAttribute("tabindex")).toBe("0");
  expect(scroll.getAttribute("role")).toBe("region");
  expect(root.querySelectorAll("thead th")).toHaveLength(3);
  expect(root.querySelectorAll("tbody tr")).toHaveLength(2);
  const headers = root.querySelectorAll("th");
  expect(Array.from(headers, (cell) => cell.getAttribute("align"))).toEqual([
    "left",
    "center",
    "right",
  ]);
  expect(headers[0].getAttribute("scope")).toBe("col");
  expect(root.querySelector("td strong")?.textContent).toBe("First");
  expect(root.querySelectorAll("td")[1].textContent).toBe("A | B");
  expect(root.querySelector("td mark")?.textContent).toBe("important");
  expect(root.querySelector("td .katex")).toBeTruthy();
});

it("keeps incomplete tables and fenced examples as source text", () => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(
    "| A | B |\n| one | two |\n\n```md\n| A | B |\n| --- | --- |\n| a | b |\n```",
  );
  expect(root.querySelector("table")).toBeNull();
  expect(root.querySelector("code")?.textContent).toContain("| --- | --- |");
});
