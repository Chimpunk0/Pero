import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import DOMPurify from "dompurify";
import { Marked } from "marked";
import katex from "katex";
import { createIcon, type IconName } from "./icons";
import { decodeAddress, noteAddress } from "./noteLinks";
import {
  escapeHtml,
  findTag,
  obsidianMarkdown,
  readObsidianInline,
  readTag,
  type ObsidianInline,
} from "./obsidian";
import {
  frontmatterLength,
  parseProperties,
  withoutFrontmatter,
} from "./frontmatter";

/** Obsidian's callout types, grouped by the color and icon they share. */
const CALLOUTS: [tone: string, icon: IconName, types: string[]][] = [
  ["note", "pencil", ["note"]],
  ["info", "info", ["info"]],
  ["todo", "circle-check", ["todo"]],
  ["abstract", "clipboard-list", ["abstract", "summary", "tldr"]],
  ["tip", "flame", ["tip", "hint", "important"]],
  ["success", "check", ["success", "check", "done"]],
  ["question", "circle-question-mark", ["question", "help", "faq"]],
  ["warning", "triangle-alert", ["warning", "caution", "attention"]],
  ["failure", "x", ["failure", "fail", "missing"]],
  ["danger", "zap", ["danger", "error"]],
  ["bug", "bug", ["bug"]],
  ["example", "list", ["example"]],
  ["quote", "quote", ["quote", "cite"]],
];

const calloutFor = (type: string) =>
  CALLOUTS.find(([, , types]) => types.includes(type)) ?? CALLOUTS[0];

function renderInline(token: ObsidianInline): string {
  switch (token.kind) {
    case "highlight":
      return `<mark>${marked.parseInline(token.text, { async: false })}</mark>`;
    case "math":
      return `<span class="math-source" data-display="false">${escapeHtml(token.text)}</span>`;
    case "image":
      return `<img data-image="${escapeHtml(token.target.trim())}" alt="${escapeHtml(token.size)}">`;
    default:
      return `<a class="internal-link${token.kind === "embed" ? " internal-embed" : ""}" data-link="${escapeHtml(token.target)}">${escapeHtml(token.text)}</a>`;
  }
}

const marked = new Marked();
marked.use({
  extensions: [
    {
      name: "obsidianInline",
      level: "inline",
      start(src) {
        const syntax = src.search(/!?\[\[|==|\$/);
        const tag = findTag(src);
        if (syntax < 0 || tag < 0) return Math.max(syntax, tag);
        return Math.min(syntax, tag);
      },
      tokenizer(src) {
        const tag = readTag(src);
        if (tag) return { type: "obsidianInline", raw: `#${tag}`, tag };
        const match = readObsidianInline(src);
        return match
          ? { type: "obsidianInline", raw: match.raw, match }
          : undefined;
      },
      renderer(token) {
        if (token.tag)
          return `<a class="tag" data-tag="${escapeHtml(token.tag)}">#${escapeHtml(token.tag)}</a>`;
        return renderInline(token.match);
      },
    },
    {
      name: "displayMath",
      level: "block",
      start(src) {
        return src.indexOf("$$");
      },
      tokenizer(src) {
        const match =
          /^ {0,3}\$\$[ \t]*\n([\s\S]+?)\n {0,3}\$\$[ \t]*(?:\n|$)/.exec(src);
        return match
          ? { type: "displayMath", raw: match[0], text: match[1] }
          : undefined;
      },
      renderer(token) {
        return `<div class="math-source" data-display="true">${escapeHtml(token.text)}</div>`;
      },
    },
  ],
  renderer: {
    checkbox({ checked }) {
      return `<input type="checkbox" disabled="" data-gfm-task=""${checked ? ' checked=""' : ""}>`;
    },
    blockquote(token) {
      const callout = /^\[!([\w-]+)\]([+-])?[^\S\n]*([^\n]*)(?:\n|$)/.exec(
        token.text,
      );
      if (!callout) return false;
      const type = callout[1].toLowerCase();
      const [tone] = calloutFor(type);
      const title = callout[3] || type.charAt(0).toUpperCase() + type.slice(1);
      const body = token.text.slice(callout[0].length);
      // Fold markers are preserved in the source; callouts stay expanded here.
      return `<aside class="callout callout-${tone}" data-callout="${escapeHtml(type)}"><div class="callout-title"><span>${marked.parseInline(title, { async: false })}</span></div>${body.trim() ? `<div class="callout-body">${marked.parse(body, { async: false })}</div>` : ""}</aside>`;
    },
  },
});

marked.setOptions({
  gfm: true,
  breaks: false,
});

interface RenderOptions {
  /** Show the YAML block at the top of a note as a list of properties. */
  properties?: boolean;
  /** Enable clicking rendered task checkboxes to toggle their Markdown. */
  interactiveTasks?: boolean;
  linkExists?: (link: string) => boolean;
  cachedImage?: (source: string) => string | undefined;
}

const taskParser = markdown({
  base: markdownLanguage,
  extensions: [obsidianMarkdown],
}).language.parser;

function findTaskMarkers(
  markdown: string,
  stripFrontmatter: boolean,
): { from: number; checked: boolean }[] {
  // CodeMirror normalizes all line breaks to "\n", so offsets must match it.
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const front = stripFrontmatter ? frontmatterLength(normalized) : 0;
  const bodyStart = front + (front > 0 && normalized[front] === "\n" ? 1 : 0);
  const body = normalized.slice(bodyStart);
  const markers: { from: number; checked: boolean }[] = [];
  taskParser.parse(body).iterate({
    enter(node) {
      if (node.name !== "TaskMarker") return;
      const text = body.slice(node.from, node.to);
      if (!/^\[[ xX]\]$/.test(text)) return;
      // Marked only turns a task marker into a checkbox when text follows on
      // the same line, so skip empty markers like "- [ ] " to keep counts aligned.
      const lineEnd = body.indexOf("\n", node.to);
      const rest = body.slice(node.to, lineEnd < 0 ? body.length : lineEnd);
      if (!/^[ \t]+\S/.test(rest)) return;
      markers.push({
        from: bodyStart + node.from,
        checked: /[xX]/.test(text),
      });
    },
  });
  return markers;
}

export function renderMarkdown(
  markdown: string,
  options: RenderOptions = {},
): string {
  const block = options.properties
    ? markdown.slice(0, frontmatterLength(markdown))
    : "";
  const rendered = marked.parse(
    block ? withoutFrontmatter(markdown) : markdown,
    { async: false },
  ) as string;
  const sanitized = DOMPurify.sanitize(rendered, {
    FORBID_TAGS: [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "button",
      "textarea",
      "select",
    ],
    // Live mode uses the second one for the address a click opens. In a note,
    // it could make a link lead somewhere else than it says.
    FORBID_ATTR: ["style", "data-live-href"],
  });

  // Everything below works on markup that is already safe.
  const template = document.createElement("template");
  template.innerHTML = sanitized;
  const content = template.content;
  if (block) content.prepend(renderProperties(block));

  prepareTables(content);
  prepareCheckboxes(content, markdown, options);
  prepareLinks(content, options);
  prepareImages(content, options);
  for (const callout of content.querySelectorAll<HTMLElement>(".callout")) {
    const [, icon] = calloutFor(callout.dataset.callout ?? "");
    callout.querySelector(".callout-title")?.prepend(createIcon(icon));
  }
  renderMath(content);

  return template.innerHTML;
}

function renderProperties(block: string): HTMLElement {
  const section = document.createElement("section");
  section.className = "properties";
  section.setAttribute("aria-label", "Properties");
  const properties = parseProperties(block);
  if (!properties) {
    const raw = document.createElement("pre");
    raw.textContent = block.split(/\r?\n/).slice(1, -1).join("\n");
    section.append(raw);
    return section;
  }
  const list = document.createElement("dl");
  for (const { name, values, isList } of properties) {
    const term = document.createElement("dt");
    term.textContent = name;
    const detail = document.createElement("dd");
    const isTag = /^tags?$/i.test(name);
    for (const value of values) {
      detail.append(
        isTag ? tagLink(value.replace(/^#/, "")) : propertyValue(value, isList),
        " ",
      );
    }
    if (values.length === 0) detail.className = "property-empty";
    if (values.length === 0) detail.textContent = "Empty";
    list.append(term, detail);
  }
  section.append(list);
  return section;
}

function tagLink(tag: string): HTMLElement {
  const link = document.createElement("a");
  link.className = "tag";
  link.dataset.tag = tag;
  link.textContent = tag;
  return link;
}

function propertyValue(value: string, inList: boolean): HTMLElement {
  if (/^(true|false)$/.test(value) && !inList) {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.toggleAttribute("checked", value === "true");
    return checkbox;
  }
  const wiki = readObsidianInline(value);
  if (wiki?.kind === "wiki" && wiki.raw === value) {
    const link = document.createElement("a");
    link.className = "internal-link";
    link.dataset.link = wiki.target;
    link.textContent = wiki.text;
    return link;
  }
  if (/^https?:\/\/\S+$/i.test(value)) {
    const link = document.createElement("a");
    link.setAttribute("href", value);
    link.textContent = value;
    return link;
  }
  const text = document.createElement("span");
  if (inList) text.className = "property-pill";
  text.textContent = value;
  return text;
}

function prepareTables(content: DocumentFragment) {
  for (const table of content.querySelectorAll("table")) {
    const scroll = document.createElement("div");
    scroll.className = "table-scroll";
    scroll.tabIndex = 0;
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "Markdown table");
    table.before(scroll);
    scroll.append(table);
    for (const header of table.querySelectorAll("thead th")) {
      header.setAttribute("scope", "col");
    }
  }
}

function prepareCheckboxes(
  content: DocumentFragment,
  markdown: string,
  options: RenderOptions,
) {
  const tasks: HTMLInputElement[] = [];
  for (const input of content.querySelectorAll<HTMLInputElement>("input")) {
    if (input.type !== "checkbox") {
      input.remove();
      continue;
    }
    const isTask =
      input.hasAttribute("data-gfm-task") && !input.closest(".properties");
    input.removeAttribute("data-gfm-task");
    input.disabled = true;
    input.removeAttribute("name");
    input.removeAttribute("value");
    input.classList.add("task-checkbox");
    const item = input.closest("li");
    item?.classList.add("task-item");
    if (input.checked) item?.classList.add("task-complete");
    if (isTask && item) tasks.push(input);
  }
  if (!options.interactiveTasks || tasks.length === 0) return;
  const markers = findTaskMarkers(markdown, Boolean(options.properties));
  if (
    tasks.length !== markers.length ||
    tasks.some((box, index) => box.checked !== markers[index].checked)
  )
    return;
  tasks.forEach((box, index) => {
    box.disabled = false;
    box.dataset.taskFrom = String(markers[index].from);
    box.setAttribute(
      "aria-label",
      box.checked ? "Mark task incomplete" : "Mark task complete",
    );
  });
}

function prepareLinks(content: DocumentFragment, options: RenderOptions) {
  for (const link of content.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = link.getAttribute("href") ?? "";
    link.removeAttribute("data-link");
    if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
      link.classList.add("external-link");
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else if (href.startsWith("#")) {
      link.setAttribute("href", decodeAddress(href));
    } else {
      link.removeAttribute("href");
      link.classList.add("internal-link");
      link.dataset.link = noteAddress(href);
    }
  }
  for (const link of content.querySelectorAll<HTMLElement>("a[data-link]")) {
    if (options.linkExists?.(link.dataset.link!) === false)
      link.classList.add("is-unresolved");
  }
  for (const link of content.querySelectorAll<HTMLElement>(
    "a[data-link], a[data-tag]",
  )) {
    link.tabIndex = 0;
    link.setAttribute("role", "link");
  }
}

function prepareImages(content: DocumentFragment, options: RenderOptions) {
  for (const image of content.querySelectorAll<HTMLImageElement>("img")) {
    const src = image.getAttribute("src");
    if (src !== null) {
      image.removeAttribute("data-image");
      if (!/^https:\/\//i.test(src) && !/^data:image\//i.test(src)) {
        image.removeAttribute("src");
        if (/^[a-z][a-z\d+.-]*:/i.test(src)) {
          image.replaceWith(missingImage(image.alt || src));
          continue;
        }
        image.dataset.image = noteAddress(src);
      }
    }
    // Obsidian writes a size after the description: ![Photo|300](photo.png)
    const size = /(?:^|\|)\s*(\d+)(?:x(\d+))?\s*$/.exec(image.alt);
    if (size) {
      image.setAttribute("width", size[1]);
      if (size[2]) image.setAttribute("height", size[2]);
      image.alt = image.alt.slice(0, size.index).trim();
    }
    const source = image.dataset.image;
    if (!source) continue;
    if (!image.alt) image.alt = source.replace(/^\.\//, "");
    const cached = options.cachedImage?.(source);
    if (cached) image.setAttribute("src", cached);
  }
}

function missingImage(label: string): HTMLElement {
  const placeholder = document.createElement("span");
  placeholder.className = "missing-image";
  placeholder.textContent = `Image not found: ${label}`;
  return placeholder;
}

/** Loads local pictures into an already displayed note. */
export function loadImages(
  container: ParentNode,
  load: (source: string) => Promise<string | null>,
  onChange?: () => void,
) {
  for (const image of container.querySelectorAll<HTMLImageElement>("img")) {
    image.addEventListener("load", () => onChange?.());
    image.addEventListener("error", () => onChange?.());
    const source = image.dataset.image;
    if (!source || image.hasAttribute("src")) continue;
    void load(source)
      .catch(() => null)
      .then((address) => {
        if (address) image.src = address;
        else image.replaceWith(missingImage(source.replace(/^\.\//, "")));
        onChange?.();
      });
  }
}

// Only KaTeX creates the styles needed for formula layout, after user HTML
// has been sanitized. trust:false prevents HTML, URLs and resource loading.
function renderMath(content: DocumentFragment) {
  for (const math of content.querySelectorAll<HTMLElement>(".math-source")) {
    katex.render(math.textContent ?? "", math, {
      displayMode: math.dataset.display === "true",
      throwOnError: false,
      trust: false,
      strict: "ignore",
      maxExpand: 1000,
      maxSize: 10,
    });
    math.classList.replace("math-source", "rendered-math");
    math.removeAttribute("data-display");
  }
}
