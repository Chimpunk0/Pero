//! Pure Markdown-to-Typst converter with Obsidian compatibility.
//!
//! This module does no disk I/O. Every piece of prose is emitted inside a
//! Typst string literal (`#text("…")`, `#raw("…")`, etc.), and every fallible
//! math expression or image is hoisted to a top-level `#let _fN = …` line so
//! Typst diagnostics always map back to a specific line in `main.typ`, even
//! inside lists, quotes, callouts, and tables.

use pulldown_cmark::{Alignment, CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfDefaults {
    pub style: String,
    pub paper: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedDocSettings {
    pub style: String,
    pub paper: String,
    pub font_size: Option<f64>,
    pub margins: String,
    pub spacing: String,
    pub template: String,
    pub title: String,
    pub subtitle: String,
    pub author: String,
    pub date: String,
    pub lang: String,
    pub region: String,
    pub toc: bool,
    pub numbering: bool,
    pub cover: bool,
}

/// Information about a hoisted single-line binding (`#let _fN = …`) that can
/// fail inside Typst (a LaTeX formula or an image). If Typst reports an error
/// on `typst_line`, we replace that binding line with `fallback_typst`.
#[derive(Clone, Debug)]
pub struct FallibleItem {
    pub typst_line: usize,
    pub fallback_typst: String,
    pub description: String,
    pub is_formula: bool,
}

/// Result of converting a Markdown note into a self-contained Typst file.
#[derive(Clone, Debug)]
pub struct ConversionResult {
    pub typst: String,
    pub unresolved_images: Vec<String>,
    pub fallibles: Vec<FallibleItem>,
    pub warnings: Vec<String>,
    pub settings: ResolvedDocSettings,
}

/// Image resolution entry passed into the converter.
#[derive(Clone, Debug)]
pub enum ImageEntry {
    /// Relative path inside the Typst staging root (e.g. `images/abc.png`).
    Staged(String),
    /// Placeholder text to display when the image is missing or unsupported.
    Placeholder(String),
}

/// Escapes any Rust string into a valid Typst string literal `"..."`.
pub fn typst_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str(r"\\"),
            '"' => out.push_str(r#"\""#),
            '\n' => out.push_str(r"\n"),
            '\r' => out.push_str(r"\r"),
            '\t' => out.push_str(r"\t"),
            c if (c as u32) < 0x20 || c == '\u{7f}' => {
                out.push_str(&format!("\\u{{{:x}}}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn typst_text(text: &str) -> String {
    if text.is_empty() {
        String::new()
    } else {
        format!("#text({})", typst_string(text))
    }
}

/// Parses top-level YAML frontmatter keys, ignoring indented nested keys so
/// Rust stays in step with `src/lib/frontmatter.ts`.
fn split_frontmatter(markdown: &str) -> (BTreeMap<String, String>, &str) {
    let normalized = markdown.strip_prefix('\u{feff}').unwrap_or(markdown);
    let Some(first_nl) = normalized.find('\n') else {
        return (BTreeMap::new(), normalized);
    };
    let first_line = normalized[..first_nl].trim_end_matches('\r');
    let Some(after_dashes) = first_line.strip_prefix("---") else {
        return (BTreeMap::new(), normalized);
    };
    if !after_dashes.chars().all(|ch| ch == ' ' || ch == '\t') {
        return (BTreeMap::new(), normalized);
    }
    let after_open = &normalized[first_nl + 1..];

    let mut offset = 0;
    let mut end_of_yaml = None;
    let mut body_start = None;
    for line in after_open.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]).trim();
        if trimmed == "---" {
            end_of_yaml = Some(offset);
            body_start = Some(offset + line.len());
            break;
        }
        offset += line.len();
    }
    let (Some(yaml_end), Some(body_offset)) = (end_of_yaml, body_start) else {
        return (BTreeMap::new(), normalized);
    };

    let yaml = &after_open[..yaml_end];
    let mut props = BTreeMap::new();
    for line in yaml.lines() {
        // Ignore indented lines (nested objects or list items) and comments.
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('-') {
            continue;
        }
        if let Some((key, value)) = trimmed.split_once(':') {
            let key = unquote(key).to_ascii_lowercase();
            let raw_val = value.trim();
            // Skip block scalars / flow objects / inline lists.
            if raw_val.starts_with(['|', '>', '&', '*', '{', '[']) {
                continue;
            }
            let value = unquote(raw_val);
            if !key.is_empty() && !value.is_empty() {
                props.insert(key, value);
            }
        }
    }
    (props, &after_open[body_offset..])
}

fn unquote(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_bool(value: Option<&String>, default: bool) -> bool {
    match value.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("true" | "yes" | "on" | "1") => true,
        Some("false" | "no" | "off" | "0") => false,
        _ => default,
    }
}

fn valid_style(value: &str) -> &'static str {
    match value.to_ascii_lowercase().as_str() {
        "report" => "report",
        "clean" => "clean",
        _ => "academic",
    }
}

fn valid_paper(value: &str) -> &'static str {
    match value.to_ascii_lowercase().as_str() {
        "us-letter" | "letter" => "us-letter",
        _ => "a4",
    }
}

fn valid_margins(value: &str) -> &'static str {
    match value.to_ascii_lowercase().as_str() {
        "narrow" => "narrow",
        "wide" => "wide",
        _ => "normal",
    }
}

fn valid_spacing(value: &str) -> &'static str {
    match value.to_ascii_lowercase().as_str() {
        "compact" => "compact",
        "relaxed" => "relaxed",
        _ => "normal",
    }
}

/// Parses `11`, `11pt`, or `10.5pt` into a clamped point size (`8.0..=16.0`).
fn parse_font_size_pt(value: Option<&String>) -> Option<f64> {
    let raw = value?.trim();
    let numeric = raw
        .strip_suffix("pt")
        .or_else(|| raw.strip_suffix("PT"))
        .unwrap_or(raw)
        .trim();
    let parsed = numeric.parse::<f64>().ok()?;
    if !parsed.is_finite() {
        return None;
    }
    Some(parsed.clamp(8.0, 16.0))
}

/// Splits a BCP-47-like language tag (e.g. `en-US`, `cs`, `cs_CZ`) into
/// Typst's separate `lang` (2-3 ASCII letters) and `region` (2 ASCII letters).
fn parse_lang_and_region(value: &str) -> (String, String) {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return (String::new(), String::new());
    }
    let mut parts = trimmed.split(['-', '_']);
    let Some(lang_raw) = parts.next() else {
        return (String::new(), String::new());
    };
    if !(2..=3).contains(&lang_raw.len()) || !lang_raw.chars().all(|c| c.is_ascii_alphabetic()) {
        return (String::new(), String::new());
    }
    let lang = lang_raw.to_ascii_lowercase();
    let region = parts
        .find(|part| part.len() == 2 && part.chars().all(|c| c.is_ascii_alphabetic()))
        .map(|part| part.to_ascii_uppercase())
        .unwrap_or_default();
    (lang, region)
}

fn heading_num(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn is_pagebreak_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.eq_ignore_ascii_case("<!-- pagebreak -->")
        || trimmed.eq_ignore_ascii_case("<!--pagebreak-->")
        || trimmed.eq_ignore_ascii_case("\\pagebreak")
        || trimmed.eq_ignore_ascii_case("\\newpage")
    {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("<div")
        && (lower.contains("page-break")
            || lower.contains("break-before")
            || lower.contains("break-after"))
        && lower.ends_with("</div>")
}

/// Detects a CommonMark opening code fence. A backtick fence's info string
/// cannot contain backticks (so ```` ```code``` ```` is inline code, not a fence).
fn opening_fence(trimmed_start: &str) -> Option<(char, usize)> {
    let first = trimmed_start.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = trimmed_start.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let info = &trimmed_start[count..];
    if first == '`' && info.contains('`') {
        return None;
    }
    Some((first, count))
}

/// Removes Obsidian `%%...%%` comments outside code fences and inline code spans.
fn strip_obsidian_comments(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut fence: Option<(char, usize)> = None;
    let mut in_comment = false;

    for line in body.split_inclusive('\n') {
        let stripped = line.trim_end_matches(&['\r', '\n'][..]);
        let trimmed_start = stripped.trim_start();

        if !in_comment {
            if let Some((fence_char, fence_len)) = fence {
                out.push_str(line);
                let count = trimmed_start
                    .chars()
                    .take_while(|&c| c == fence_char)
                    .count();
                if count >= fence_len && trimmed_start[count..].trim().is_empty() {
                    fence = None;
                }
                continue;
            }
            if let Some(opened) = opening_fence(trimmed_start) {
                fence = Some(opened);
                out.push_str(line);
                continue;
            }
        }

        let bytes = line.as_bytes();
        let mut i = 0;
        let mut inline_code_ticks = 0usize;
        while i < bytes.len() {
            if in_comment {
                if bytes[i] == b'%' && i + 1 < bytes.len() && bytes[i + 1] == b'%' {
                    in_comment = false;
                    i += 2;
                } else {
                    i += 1;
                }
                continue;
            }
            if bytes[i] == b'`' {
                let start = i;
                while i < bytes.len() && bytes[i] == b'`' {
                    i += 1;
                }
                let run = i - start;
                if inline_code_ticks == 0 {
                    inline_code_ticks = run;
                } else if inline_code_ticks == run {
                    inline_code_ticks = 0;
                }
                out.push_str(&line[start..i]);
                continue;
            }
            if inline_code_ticks == 0
                && bytes[i] == b'%'
                && i + 1 < bytes.len()
                && bytes[i + 1] == b'%'
            {
                in_comment = true;
                i += 2;
                continue;
            }
            let ch = line[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// Replaces standalone page-break markers with a rare sentinel paragraph outside
/// fenced code blocks so `pulldown-cmark` preserves them cleanly as top-level blocks.
const PAGEBREAK_SENTINEL: &str = "\u{e000}PERO_PAGEBREAK\u{e000}";

fn preprocess_body(body: &str) -> String {
    let without_comments = strip_obsidian_comments(body);
    let mut out = String::with_capacity(without_comments.len());
    let mut fence: Option<(char, usize)> = None;

    for line in without_comments.split_inclusive('\n') {
        let stripped = line.trim_end_matches(&['\r', '\n'][..]);
        let trimmed_start = stripped.trim_start();

        if let Some((fence_char, fence_len)) = fence {
            out.push_str(line);
            let count = trimmed_start
                .chars()
                .take_while(|&c| c == fence_char)
                .count();
            if count >= fence_len && trimmed_start[count..].trim().is_empty() {
                fence = None;
            }
            continue;
        }

        if let Some(opened) = opening_fence(trimmed_start) {
            fence = Some(opened);
            out.push_str(line);
            continue;
        }

        if is_pagebreak_line(stripped) {
            let leading_len = stripped.len() - trimmed_start.len();
            let leading = &stripped[..leading_len];
            if leading.is_empty() {
                out.push('\n');
                out.push_str(PAGEBREAK_SENTINEL);
                out.push_str("\n\n");
            } else {
                // Indented inside a list or nested block: keep indentation so it stays non-top-level.
                out.push_str(leading);
                out.push_str(PAGEBREAK_SENTINEL);
                out.push('\n');
            }
        } else {
            out.push_str(line);
        }
    }
    out
}

fn is_image_name(target: &str) -> bool {
    let clean = target.trim().split('#').next().unwrap_or("").trim();
    let Some((_, ext)) = clean.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "avif" | "ico"
    )
}

fn is_remote_url(target: &str) -> bool {
    let lower = target.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn is_safe_link_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

/// Parses Obsidian size specifiers like `300` or `310x69` into Typst pt dimensions.
fn parse_image_size(spec: &str) -> (Option<String>, Option<String>) {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return (None, None);
    }
    if let Some((w, h)) = trimmed.split_once(['x', 'X']) {
        let width = w
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|v| *v > 0.0 && *v <= 5000.0);
        let height = h
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|v| *v > 0.0 && *v <= 5000.0);
        if let (Some(w), Some(h)) = (width, height) {
            return (
                Some(format!("{:.1}pt", w * 0.75)),
                Some(format!("{:.1}pt", h * 0.75)),
            );
        }
    }
    if let Ok(w) = trimmed.parse::<f64>() {
        if w > 0.0 && w <= 5000.0 {
            return (Some(format!("{:.1}pt", w * 0.75)), None);
        }
    }
    (None, None)
}

fn is_br_tag(tag_lower: &str) -> bool {
    let inner = tag_lower
        .trim()
        .strip_prefix('<')
        .and_then(|s| s.strip_suffix('>'))
        .unwrap_or("")
        .trim();
    inner == "br" || inner == "br/" || inner.starts_with("br ") || inner.starts_with("br/")
}

/// Strips `<!-- ... -->`, `<style>...</style>`, and `<script>...</script>` blocks
/// across multiple lines (ASCII case-insensitive).
fn strip_hidden_html_sections(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;

    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        let next_comment = lower.find("<!--");
        let next_style = lower.find("<style");
        let next_script = lower.find("<script");

        let earliest = [
            next_comment.map(|i| (i, "-->")),
            next_style.map(|i| (i, "</style>")),
            next_script.map(|i| (i, "</script>")),
        ]
        .into_iter()
        .flatten()
        .min_by_key(|(idx, _)| *idx);

        let Some((start, end_marker)) = earliest else {
            out.push_str(rest);
            break;
        };

        out.push_str(&rest[..start]);
        let after = &lower[start..];
        if let Some(end_rel) = after.find(end_marker) {
            rest = &rest[start + end_rel + end_marker.len()..];
        } else {
            // Unclosed comment/style/script: drop the remainder of this HTML block.
            break;
        }
    }
    out
}

fn decode_basic_entities(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

/// Converts an HTML fragment (already buffered across an entire HTML block)
/// into Typst markup, preserving visible text and inline `<br>` linebreaks while
/// dropping comments, `<style>`, `<script>`, and standalone layout `<br>` spam.
fn render_html_fragment(html: &str, inline: bool) -> String {
    let cleaned = strip_hidden_html_sections(html);
    if cleaned.trim().is_empty() {
        return String::new();
    }

    if inline {
        let lower = cleaned.trim().to_ascii_lowercase();
        if is_br_tag(&lower) {
            return "#linebreak()".into();
        }
    }

    let mut segments: Vec<String> = Vec::new();
    let mut current_text = String::new();
    let mut saw_visible_text = false;
    let mut chars = cleaned.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '<' {
            let mut tag = String::from('<');
            for next in chars.by_ref() {
                tag.push(next);
                if next == '>' {
                    break;
                }
            }
            let lower = tag.to_ascii_lowercase();
            if is_br_tag(&lower) {
                if !current_text.is_empty() {
                    let decoded = decode_basic_entities(&current_text);
                    if !decoded.trim().is_empty() {
                        saw_visible_text = true;
                    }
                    segments.push(typst_text(&decoded));
                    current_text.clear();
                }
                segments.push("#linebreak()".into());
            }
        } else {
            current_text.push(ch);
        }
    }

    if !current_text.is_empty() {
        let decoded = decode_basic_entities(&current_text);
        let text = if inline {
            decoded
        } else {
            decoded.trim().to_string()
        };
        if !text.trim().is_empty() {
            saw_visible_text = true;
            segments.push(typst_text(&text));
        }
    }

    if !inline && !saw_visible_text {
        // Standalone blocks made purely of `<br>` / layout tags produce nothing.
        return String::new();
    }

    // Drop leading/trailing `#linebreak()` in block HTML.
    if !inline {
        while segments.first().is_some_and(|s| s == "#linebreak()") {
            segments.remove(0);
        }
        while segments.last().is_some_and(|s| s == "#linebreak()") {
            segments.pop();
        }
    }

    segments.concat()
}

/// Detects Obsidian callout prefix `[!type][+-]?` at the start of a blockquote line.
/// Returns `(kind, rest_after_marker)`.
fn split_callout_prefix(text: &str) -> Option<(String, &str)> {
    let trimmed = text.trim_start();
    let rest = trimmed.strip_prefix("[!")?;
    let close = rest.find(']')?;
    let kind = rest[..close].trim();
    if kind.is_empty()
        || !kind
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let after = &rest[close + 1..];
    let after = after
        .strip_prefix('+')
        .or_else(|| after.strip_prefix('-'))
        .unwrap_or(after);
    Some((kind.to_ascii_lowercase(), after.trim_start_matches(' ')))
}

fn default_callout_title(kind: &str) -> String {
    let mut chars = kind.chars();
    match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str().to_lowercase()),
        None => String::new(),
    }
}

fn looks_already_numbered(heading: &str) -> bool {
    let trimmed = heading.trim_start();
    let digits = trimmed.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 {
        return false;
    }
    let rest = &trimmed[digits..];
    rest.starts_with(". ")
        || rest.starts_with(") ")
        || (rest.starts_with('.') && rest[1..].chars().next().is_some_and(|c| c.is_ascii_digit()))
}

/// Scans heading events once to determine:
/// - whether a single leading plain-text H1 should be promoted to the document title
/// - whether headings already carry manual numbers
struct HeadingPlan {
    promote_first_h1_as_title: Option<String>,
    already_numbered: bool,
}

fn analyze_headings(events: &[Event<'_>], has_explicit_title: bool) -> HeadingPlan {
    let mut headings: Vec<(u8, String, bool)> = Vec::new();
    let mut in_heading: Option<(u8, String, bool)> = None;
    let mut saw_content_before_first_heading = false;

    for event in events {
        match event {
            Event::Start(Tag::Heading { level, .. }) => {
                in_heading = Some((heading_num(*level), String::new(), false));
            }
            Event::End(TagEnd::Heading(_)) => {
                if let Some(h) = in_heading.take() {
                    headings.push(h);
                }
            }
            Event::Text(text) | Event::Code(text) => {
                if let Some((_, ref mut buf, _)) = in_heading {
                    buf.push_str(text);
                } else if headings.is_empty()
                    && !text.trim().is_empty()
                    && text.trim() != PAGEBREAK_SENTINEL
                {
                    saw_content_before_first_heading = true;
                }
            }
            Event::InlineMath(_) | Event::DisplayMath(_) | Event::Start(Tag::Image { .. }) => {
                if let Some((_, _, ref mut has_complex)) = in_heading {
                    *has_complex = true;
                } else if headings.is_empty() {
                    saw_content_before_first_heading = true;
                }
            }
            _ => {}
        }
    }

    let h1_count = headings.iter().filter(|(lvl, _, _)| *lvl == 1).count();
    let promote_first_h1_as_title = if !has_explicit_title
        && !saw_content_before_first_heading
        && h1_count == 1
        && headings
            .first()
            .is_some_and(|(lvl, _, complex)| *lvl == 1 && !*complex)
    {
        let title = headings[0].1.trim().to_string();
        if title.is_empty() {
            None
        } else {
            Some(title)
        }
    } else {
        None
    };

    let body_headings = if promote_first_h1_as_title.is_some() {
        &headings[1..]
    } else {
        &headings[..]
    };

    let numbered_count = body_headings
        .iter()
        .filter(|(_, text, _)| looks_already_numbered(text))
        .count();
    let already_numbered = !body_headings.is_empty() && numbered_count * 2 >= body_headings.len();

    HeadingPlan {
        promote_first_h1_as_title,
        already_numbered,
    }
}

/// Splits plain text containing `==highlighted==` spans into segments.
fn emit_text_with_highlights(text: &str, out: &mut String) {
    let mut rest = text;
    while let Some(start) = rest.find("==") {
        let after_start = &rest[start + 2..];
        if let Some(end) = after_start.find("==") {
            let inner = &after_start[..end];
            if !inner.is_empty()
                && !inner.starts_with(char::is_whitespace)
                && !inner.ends_with(char::is_whitespace)
                && !inner.contains('\n')
            {
                out.push_str(&typst_text(&rest[..start]));
                out.push_str("#pero-highlight[");
                out.push_str(&typst_text(inner));
                out.push(']');
                rest = &after_start[end + 2..];
                continue;
            }
        }
        out.push_str(&typst_text(&rest[..start + 2]));
        rest = after_start;
    }
    out.push_str(&typst_text(rest));
}

/// Checks for LaTeX directives that `mitex` cannot safely compile in offline PDFs:
/// - `\iftypst` runs raw Typst code (can hang)
/// - `\ref`, `\eqref`, `\cite`, `\cref`, `\autoref` fail in mitex because `\label`
///   and bibliographies are not emitted, pointing only inside `mitex/specs/latex/standard.typ`.
fn unsupported_math_directive(latex: &str) -> Option<&'static str> {
    let lower = latex.to_ascii_lowercase();
    for (needle, name) in [
        ("\\iftypst", "\\iftypst"),
        ("\\eqref", "\\eqref"),
        ("\\ref{", "\\ref"),
        ("\\cite", "\\cite"),
        ("\\cref{", "\\cref"),
        ("\\autoref{", "\\autoref"),
    ] {
        if lower.contains(needle) {
            return Some(name);
        }
    }
    None
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Container {
    Paragraph,
    Heading,
    BlockQuote,
    Callout,
    List,
    Item,
    Table,
    TableHead,
    TableRow,
    TableCell,
    Link,
    Image,
    Emphasis,
    Strong,
    Strikethrough,
    CodeBlock,
    HtmlBlock,
    Footnote,
}

struct PendingImage {
    target: String,
    is_wikilink: bool,
    has_pothole: bool,
    alt_or_size: String,
}

struct ListBuffer {
    start: Option<u64>,
    items: Vec<String>,
}

struct TableBuffer {
    alignments: Vec<Alignment>,
    header_cells: Vec<String>,
    body_rows: Vec<Vec<String>>,
    current_row: Vec<String>,
    in_head: bool,
}

struct HoistedDef {
    binding_line: String,
    fallback_line: String,
    description: String,
    is_formula: bool,
}

struct Converter<'a> {
    images: &'a HashMap<String, ImageEntry>,
    unresolved: Vec<String>,
    unresolved_seen: HashSet<String>,
    hoisted: Vec<HoistedDef>,
    warnings: Vec<String>,
    out: String,
    buffers: Vec<String>,
    containers: Vec<Container>,
    list_stack: Vec<ListBuffer>,
    pending_image: Option<PendingImage>,
    pending_link_url: Option<String>,
    pending_link_is_wiki: bool,
    pending_code_lang: Option<String>,
    code_buf: String,
    html_block_buf: Option<String>,
    table: Option<TableBuffer>,
    footnotes: HashMap<String, String>,
    footnote_order: Vec<String>,
    current_footnote: Option<String>,
    heading_stack: Vec<u8>,
    skip_first_heading: bool,
    skipped_first_heading: bool,
    in_skipped_heading: bool,
    quote_depth: usize,
    suppress_paragraph_newlines: bool,
}

impl<'a> Converter<'a> {
    fn current_buf(&mut self) -> &mut String {
        self.buffers.last_mut().unwrap_or(&mut self.out)
    }

    fn push_buf(&mut self) {
        self.buffers.push(String::new());
    }

    fn pop_buf(&mut self) -> String {
        self.buffers.pop().unwrap_or_default()
    }

    fn record_unresolved(&mut self, target: &str) {
        if self.unresolved_seen.insert(target.to_string()) {
            self.unresolved.push(target.to_string());
        }
    }

    /// Registers a fallible expression at the top of `main.typ` as `#let _fN = …`
    /// and returns `#_fN;` for inline/block insertion anywhere in the document.
    fn hoist_fallible(
        &mut self,
        expr: String,
        fallback_expr: String,
        description: String,
        is_formula: bool,
    ) -> String {
        let id = self.hoisted.len();
        let name = format!("_f{id}");
        self.hoisted.push(HoistedDef {
            binding_line: format!("#let {name} = {expr}"),
            fallback_line: format!("#let {name} = {fallback_expr}"),
            description,
            is_formula,
        });
        format!("#{name};")
    }

    fn emit_image(
        &mut self,
        target: &str,
        is_wikilink: bool,
        has_pothole: bool,
        alt_or_size: &str,
    ) {
        // In Markdown tables, obsidian pipes are escaped as `[[img.png\|300]]`.
        let clean_target = target.trim().trim_end_matches('\\').trim();
        if clean_target.is_empty() {
            return;
        }

        if is_wikilink && !is_image_name(clean_target) {
            let label = if has_pothole && !alt_or_size.trim().is_empty() {
                alt_or_size.trim()
            } else {
                clean_target
            };
            self.emit_placeholder(&format!("Embedded note: {label}"));
            return;
        }

        let (size_spec, alt_text) = if is_wikilink {
            if !has_pothole {
                ("", "")
            } else {
                let (w, h) = parse_image_size(alt_or_size);
                if w.is_some() || h.is_some() {
                    (alt_or_size.trim(), "")
                } else {
                    ("", alt_or_size.trim())
                }
            }
        } else if let Some((alt, maybe_size)) = alt_or_size.rsplit_once('|') {
            let (w, h) = parse_image_size(maybe_size);
            if w.is_some() || h.is_some() {
                (maybe_size.trim(), alt.trim())
            } else {
                ("", alt_or_size.trim())
            }
        } else {
            ("", alt_or_size.trim())
        };

        if is_remote_url(clean_target) {
            let label = if alt_text.is_empty() {
                format!("Remote image omitted in offline PDF: {clean_target}")
            } else {
                format!("Remote image ({alt_text}) omitted in offline PDF")
            };
            self.warnings.push(label.clone());
            self.emit_placeholder(&label);
            return;
        }

        let entry = self.images.get(clean_target).cloned();
        let Some(entry) = entry else {
            self.record_unresolved(clean_target);
            let msg = format!("Image not found: {clean_target}");
            self.warnings.push(msg.clone());
            self.emit_placeholder(&msg);
            return;
        };

        match entry {
            ImageEntry::Placeholder(reason) => {
                self.warnings.push(reason.clone());
                self.emit_placeholder(&reason);
            }
            ImageEntry::Staged(staged_path) => {
                let (width, height) = parse_image_size(size_spec);
                // Construct `image(...)` directly on this hoisted line in `main.typ`
                // so a corrupt image reports a `main.typ` line and recovers cleanly.
                let img_call = match (&width, &height) {
                    (Some(w), Some(h)) => format!(
                        "image({}, width: {w}, height: {h}, fit: \"contain\")",
                        typst_string(&staged_path)
                    ),
                    (Some(w), None) => {
                        format!("image({}, width: {w})", typst_string(&staged_path))
                    }
                    _ => format!("image({})", typst_string(&staged_path)),
                };
                let max_width = match (&width, &height) {
                    (Some(w), None) => w.as_str(),
                    _ => "auto",
                };
                let expr = format!(
                    "pero-figure({img_call}, max-width: {max_width}, alt: {})",
                    typst_string(alt_text)
                );
                let fallback = format!(
                    "pero-placeholder({})",
                    typst_string(&format!("Image could not be rendered: {clean_target}"))
                );
                let ref_token =
                    self.hoist_fallible(expr, fallback, format!("image `{clean_target}`"), false);
                self.current_buf().push_str(&ref_token);
            }
        }
    }

    fn emit_placeholder(&mut self, label: &str) {
        let expr = format!("#pero-placeholder({})", typst_string(label));
        self.current_buf().push_str(&expr);
    }

    fn emit_math(&mut self, latex: &str, display: bool) {
        if let Some(directive) = unsupported_math_directive(latex) {
            self.warnings.push(format!(
                "Skipped formula containing unsupported {directive} directive"
            ));
            let fallback = if display {
                format!("#pero-code({}, lang: none)", typst_string(latex))
            } else {
                format!("#pero-inline-code({})", typst_string(latex))
            };
            self.current_buf().push_str(&fallback);
            return;
        }

        let expr = if display {
            format!("pero-mimath({})", typst_string(latex))
        } else {
            format!("pero-mi({})", typst_string(latex))
        };
        let fallback = if display {
            format!("pero-code({}, lang: none)", typst_string(latex))
        } else {
            format!("pero-inline-code({})", typst_string(latex))
        };
        let ref_token = self.hoist_fallible(expr, fallback, "formula".into(), true);
        self.current_buf().push_str(&ref_token);
    }

    fn emit_table(&mut self, table: TableBuffer) {
        let cols = table.alignments.len().max(table.header_cells.len()).max(
            table
                .body_rows
                .iter()
                .map(|row| row.len())
                .max()
                .unwrap_or(0),
        );
        if cols == 0 {
            return;
        }
        let align_list: Vec<&str> = (0..cols)
            .map(
                |i| match table.alignments.get(i).copied().unwrap_or(Alignment::None) {
                    Alignment::Center => "center",
                    Alignment::Right => "right",
                    Alignment::Left | Alignment::None => "left",
                },
            )
            .collect();

        let buf = self.current_buf();
        buf.push_str("#block(above: 0.9em, below: 0.9em)[\n#table(\n");
        buf.push_str(&format!("  columns: {cols},\n"));
        buf.push_str(&format!("  align: ({}),\n", align_list.join(", ")));

        if !table.header_cells.is_empty() {
            buf.push_str("  table.header(\n");
            for i in 0..cols {
                let cell = table.header_cells.get(i).map(|s| s.as_str()).unwrap_or("");
                buf.push_str(&format!("    [*{}*],\n", cell.trim()));
            }
            buf.push_str("  ),\n");
        }
        for row in &table.body_rows {
            for i in 0..cols {
                let cell = row.get(i).map(|s| s.as_str()).unwrap_or("");
                buf.push_str(&format!("  [{}],\n", cell.trim()));
            }
        }
        buf.push_str(")\n]\n\n");
    }

    fn convert_events(&mut self, events: &[Event<'_>]) {
        let mut index = 0;
        while index < events.len() {
            let event = &events[index];

            // Handle skipped leading H1 (promoted to document title).
            if self.in_skipped_heading {
                if matches!(event, Event::End(TagEnd::Heading(_))) {
                    self.in_skipped_heading = false;
                }
                index += 1;
                continue;
            }

            // Capture full HTML block before stripping comments/styles/tags.
            if self.html_block_buf.is_some() {
                match event {
                    Event::Html(html) => {
                        if let Some(ref mut buf) = self.html_block_buf {
                            buf.push_str(html);
                        }
                    }
                    Event::End(TagEnd::HtmlBlock) => {
                        self.containers.pop();
                        let raw = self.html_block_buf.take().unwrap_or_default();
                        let rendered = render_html_fragment(&raw, false);
                        if !rendered.is_empty() {
                            let buf = self.current_buf();
                            buf.push_str(&rendered);
                            buf.push_str("\n\n");
                        }
                    }
                    _ => {}
                }
                index += 1;
                continue;
            }

            // Capture alt text for images.
            if self.pending_image.is_some() {
                match event {
                    Event::Text(text) | Event::Code(text) => {
                        if let Some(ref mut img) = self.pending_image {
                            img.alt_or_size.push_str(text);
                        }
                    }
                    Event::End(TagEnd::Image) => {
                        let img = self.pending_image.take().unwrap();
                        self.containers.pop();
                        self.emit_image(
                            &img.target,
                            img.is_wikilink,
                            img.has_pothole,
                            &img.alt_or_size,
                        );
                    }
                    _ => {}
                }
                index += 1;
                continue;
            }

            // Capture raw code block text.
            if self.containers.last() == Some(&Container::CodeBlock) {
                match event {
                    Event::Text(text) => self.code_buf.push_str(text),
                    Event::End(TagEnd::CodeBlock) => {
                        self.containers.pop();
                        let code = std::mem::take(&mut self.code_buf);
                        let code = code.strip_suffix('\n').unwrap_or(&code);
                        let lang_arg = match self.pending_code_lang.take() {
                            Some(lang) if !lang.is_empty() => typst_string(&lang),
                            _ => "none".to_string(),
                        };
                        let buf = self.current_buf();
                        buf.push_str(&format!(
                            "#pero-code({}, lang: {lang_arg})\n\n",
                            typst_string(code)
                        ));
                    }
                    _ => {}
                }
                index += 1;
                continue;
            }

            // Detect Obsidian callouts at the start of a BlockQuote.
            if let Event::Start(Tag::BlockQuote(_)) = event {
                if let Some(callout) = detect_callout_in_events(events, index) {
                    let end_index = find_matching_blockquote_end(events, index);
                    self.containers.push(Container::Callout);
                    self.quote_depth += 1;

                    // Render formatted callout title (or capitalized kind fallback).
                    let title_typst = if callout.title_events.is_empty() {
                        typst_text(&default_callout_title(&callout.kind))
                    } else {
                        self.push_buf();
                        self.convert_events(&callout.title_events);
                        let rendered = self.pop_buf();
                        if rendered.trim().is_empty() {
                            typst_text(&default_callout_title(&callout.kind))
                        } else {
                            rendered.trim().to_string()
                        }
                    };

                    // Build body events excluding the consumed first-line header.
                    let mut inner_events: Vec<Event<'_>> = Vec::new();
                    for (pos, inner) in events.iter().enumerate().take(end_index).skip(index + 1) {
                        if pos >= callout.header_start && pos < callout.header_end {
                            continue;
                        }
                        inner_events.push(inner.clone());
                    }

                    self.push_buf();
                    self.convert_events(&inner_events);
                    let body = self.pop_buf();
                    self.quote_depth -= 1;
                    self.containers.pop();

                    let buf = self.current_buf();
                    buf.push_str(&format!(
                        "#pero-callout({}, [{}], [\n{}\n])\n\n",
                        typst_string(&callout.kind),
                        title_typst,
                        body.trim()
                    ));
                    index = end_index + 1;
                    continue;
                }
            }

            match event {
                Event::Start(tag) => self.start_tag(tag),
                Event::End(tag) => self.end_tag(tag),
                Event::Text(text) => {
                    let trimmed = text.trim();
                    if trimmed == PAGEBREAK_SENTINEL {
                        if self.buffers.is_empty()
                            && self.list_stack.is_empty()
                            && self.quote_depth == 0
                            && self.table.is_none()
                        {
                            self.suppress_paragraph_newlines = true;
                            self.out.push_str("#pagebreak(weak: true)\n");
                        }
                    } else if self.pending_link_is_wiki {
                        let buf = self.current_buf();
                        buf.push_str(&typst_text(text));
                    } else {
                        let mut snippet = String::new();
                        emit_text_with_highlights(text, &mut snippet);
                        self.current_buf().push_str(&snippet);
                    }
                }
                Event::Code(code) => {
                    let expr = format!("#pero-inline-code({})", typst_string(code));
                    self.current_buf().push_str(&expr);
                }
                Event::InlineMath(math) => {
                    self.emit_math(math, false);
                }
                Event::DisplayMath(math) => {
                    self.emit_math(math, true);
                }
                Event::SoftBreak => {
                    self.current_buf().push(' ');
                }
                Event::HardBreak => {
                    self.current_buf().push_str("#linebreak()");
                }
                Event::Rule => {
                    self.current_buf().push_str("#pero-hr()\n\n");
                }
                Event::TaskListMarker(checked) => {
                    let expr = if *checked {
                        "#pero-checkbox(true)"
                    } else {
                        "#pero-checkbox(false)"
                    };
                    self.current_buf().push_str(expr);
                }
                Event::FootnoteReference(label) => {
                    let key = label.to_string();
                    if !self.footnote_order.contains(&key) {
                        self.footnote_order.push(key.clone());
                    }
                    let num = self
                        .footnote_order
                        .iter()
                        .position(|item| item == &key)
                        .map(|i| i + 1)
                        .unwrap_or(1);
                    self.current_buf().push_str(&format!(
                        "#super[#text({})]",
                        typst_string(&num.to_string())
                    ));
                }
                Event::InlineHtml(html) => {
                    let rendered = render_html_fragment(html, true);
                    if !rendered.is_empty() {
                        self.current_buf().push_str(&rendered);
                    }
                }
                Event::Html(html) => {
                    // Fallback for HTML outside an explicit `HtmlBlock` wrapper.
                    let rendered = render_html_fragment(html, false);
                    if !rendered.is_empty() {
                        let buf = self.current_buf();
                        buf.push_str(&rendered);
                        buf.push_str("\n\n");
                    }
                }
            }

            index += 1;
        }
    }

    fn start_tag(&mut self, tag: &Tag<'_>) {
        match tag {
            Tag::Paragraph => {
                self.containers.push(Container::Paragraph);
                self.suppress_paragraph_newlines = false;
            }
            Tag::Heading { level, .. } => {
                let raw = heading_num(*level);
                if self.skip_first_heading && !self.skipped_first_heading && raw == 1 {
                    self.skipped_first_heading = true;
                    self.in_skipped_heading = true;
                    return;
                }
                // Stack of source levels guarantees sibling headings keep the same level
                // and prevents level jumps (such as `##` -> `####` creating `0.1.0.1`).
                while self.heading_stack.last().is_some_and(|&top| top >= raw) {
                    self.heading_stack.pop();
                }
                self.heading_stack.push(raw);
                let normalized = (self.heading_stack.len() as u8).clamp(1, 6);
                self.containers.push(Container::Heading);
                self.current_buf()
                    .push_str(&format!("#heading(level: {normalized})["));
            }
            Tag::BlockQuote(_) => {
                self.containers.push(Container::BlockQuote);
                self.quote_depth += 1;
                self.push_buf();
            }
            Tag::HtmlBlock => {
                self.containers.push(Container::HtmlBlock);
                self.html_block_buf = Some(String::new());
            }
            Tag::CodeBlock(kind) => {
                self.containers.push(Container::CodeBlock);
                self.code_buf.clear();
                self.pending_code_lang = match kind {
                    CodeBlockKind::Fenced(info) => {
                        let lang = info.split_whitespace().next().unwrap_or("").trim();
                        if lang.is_empty() {
                            None
                        } else {
                            Some(lang.to_string())
                        }
                    }
                    CodeBlockKind::Indented => None,
                };
            }
            Tag::List(start) => {
                self.containers.push(Container::List);
                self.list_stack.push(ListBuffer {
                    start: *start,
                    items: Vec::new(),
                });
            }
            Tag::Item => {
                self.containers.push(Container::Item);
                self.push_buf();
            }
            Tag::Emphasis => {
                self.containers.push(Container::Emphasis);
                self.current_buf().push_str("#emph[");
            }
            Tag::Strong => {
                self.containers.push(Container::Strong);
                self.current_buf().push_str("#strong[");
            }
            Tag::Strikethrough => {
                self.containers.push(Container::Strikethrough);
                self.current_buf().push_str("#strike[");
            }
            Tag::Link {
                link_type,
                dest_url,
                ..
            } => {
                self.containers.push(Container::Link);
                let is_wiki = matches!(link_type, pulldown_cmark::LinkType::WikiLink { .. });
                self.pending_link_is_wiki = is_wiki;
                self.pending_link_url = Some(dest_url.to_string());
                self.push_buf();
            }
            Tag::Image {
                link_type,
                dest_url,
                ..
            } => {
                self.containers.push(Container::Image);
                let (is_wikilink, has_pothole) = match link_type {
                    pulldown_cmark::LinkType::WikiLink { has_pothole } => (true, *has_pothole),
                    _ => (false, false),
                };
                self.pending_image = Some(PendingImage {
                    target: dest_url.to_string(),
                    is_wikilink,
                    has_pothole,
                    alt_or_size: String::new(),
                });
            }
            Tag::Table(alignments) => {
                self.containers.push(Container::Table);
                self.table = Some(TableBuffer {
                    alignments: alignments.clone(),
                    header_cells: Vec::new(),
                    body_rows: Vec::new(),
                    current_row: Vec::new(),
                    in_head: false,
                });
            }
            Tag::TableHead => {
                self.containers.push(Container::TableHead);
                if let Some(ref mut table) = self.table {
                    table.in_head = true;
                    table.current_row.clear();
                }
            }
            Tag::TableRow => {
                self.containers.push(Container::TableRow);
                if let Some(ref mut table) = self.table {
                    table.current_row.clear();
                }
            }
            Tag::TableCell => {
                self.containers.push(Container::TableCell);
                self.push_buf();
            }
            Tag::FootnoteDefinition(label) => {
                self.containers.push(Container::Footnote);
                self.current_footnote = Some(label.to_string());
                self.push_buf();
            }
            _ => {}
        }
    }

    fn end_tag(&mut self, tag: &TagEnd) {
        match tag {
            TagEnd::Paragraph => {
                self.containers.pop();
                if self.suppress_paragraph_newlines {
                    self.suppress_paragraph_newlines = false;
                } else {
                    self.current_buf().push_str("\n\n");
                }
            }
            TagEnd::Heading(_) => {
                self.containers.pop();
                self.current_buf().push_str("]\n\n");
            }
            TagEnd::BlockQuote(_) => {
                self.containers.pop();
                self.quote_depth = self.quote_depth.saturating_sub(1);
                let body = self.pop_buf();
                let buf = self.current_buf();
                buf.push_str(&format!("#pero-quote([\n{}\n])\n\n", body.trim()));
            }
            TagEnd::List(_) => {
                self.containers.pop();
                if let Some(list) = self.list_stack.pop() {
                    if !list.items.is_empty() {
                        let is_task_list = list
                            .items
                            .iter()
                            .all(|item| item.starts_with("#pero-checkbox("));
                        let buf = self.current_buf();
                        if is_task_list {
                            buf.push_str("#list(marker: none,\n");
                        } else if let Some(start) = list.start {
                            if start != 1 {
                                buf.push_str(&format!("#enum(start: {start},\n"));
                            } else {
                                buf.push_str("#enum(\n");
                            }
                        } else {
                            buf.push_str("#list(\n");
                        }
                        for item in &list.items {
                            buf.push_str("  [\n");
                            buf.push_str(item);
                            buf.push_str("\n  ],\n");
                        }
                        buf.push_str(")\n\n");
                    }
                }
            }
            TagEnd::Item => {
                self.containers.pop();
                let body = self.pop_buf();
                if let Some(list) = self.list_stack.last_mut() {
                    list.items.push(body.trim().to_string());
                }
            }
            TagEnd::Emphasis | TagEnd::Strong | TagEnd::Strikethrough => {
                self.containers.pop();
                self.current_buf().push(']');
            }
            TagEnd::Link => {
                self.containers.pop();
                let label = self.pop_buf();
                let url = self.pending_link_url.take().unwrap_or_default();
                let is_wiki = self.pending_link_is_wiki;
                self.pending_link_is_wiki = false;

                let buf = self.current_buf();
                if is_wiki {
                    let clean_url = url.trim().trim_end_matches('\\').trim();
                    if label.trim().is_empty() || label == typst_text(&url) {
                        let pretty = clean_url
                            .trim_start_matches('#')
                            .replace("#^", " > ")
                            .replace('#', " > ");
                        buf.push_str(&typst_text(&pretty));
                    } else {
                        buf.push_str(&label);
                    }
                } else if is_safe_link_url(&url) {
                    buf.push_str(&format!("#link({}, [{}])", typst_string(&url), label));
                } else {
                    buf.push_str(&label);
                }
            }
            TagEnd::TableCell => {
                self.containers.pop();
                let cell = self.pop_buf();
                if let Some(ref mut table) = self.table {
                    if table.in_head {
                        table.header_cells.push(cell);
                    } else {
                        table.current_row.push(cell);
                    }
                }
            }
            TagEnd::TableHead => {
                self.containers.pop();
                if let Some(ref mut table) = self.table {
                    table.in_head = false;
                }
            }
            TagEnd::TableRow => {
                self.containers.pop();
                if let Some(ref mut table) = self.table {
                    let row = std::mem::take(&mut table.current_row);
                    table.body_rows.push(row);
                }
            }
            TagEnd::Table => {
                self.containers.pop();
                if let Some(table) = self.table.take() {
                    self.emit_table(table);
                }
            }
            TagEnd::FootnoteDefinition => {
                self.containers.pop();
                let body = self.pop_buf();
                if let Some(label) = self.current_footnote.take() {
                    self.footnotes.insert(label, body.trim().to_string());
                }
            }
            _ => {}
        }
    }
}

struct DetectedCallout<'a> {
    kind: String,
    title_events: Vec<Event<'a>>,
    header_start: usize,
    header_end: usize,
}

/// Checks if a `Start(BlockQuote)` at `start_index` begins with `[!kind] ...`.
/// Collects all inline events on the first line (including bold/italic/code/math)
/// so formatted callout titles render intact.
fn detect_callout_in_events<'a>(
    events: &[Event<'a>],
    start_index: usize,
) -> Option<DetectedCallout<'a>> {
    let mut i = start_index + 1;
    if matches!(events.get(i), Some(Event::Start(Tag::Paragraph))) {
        i += 1;
    }
    let header_start = i;

    // Gather leading plain text events to parse `[!kind][+-]?`.
    let mut leading_text = String::new();
    let mut text_end = i;
    while let Some(Event::Text(text)) = events.get(text_end) {
        leading_text.push_str(text);
        text_end += 1;
        if leading_text.contains(']') {
            // Also grab any immediately following text chunk before formatting.
            while let Some(Event::Text(more)) = events.get(text_end) {
                leading_text.push_str(more);
                text_end += 1;
            }
            break;
        }
    }

    let (kind, remainder) = split_callout_prefix(&leading_text)?;
    let mut title_events: Vec<Event<'a>> = Vec::new();
    if !remainder.is_empty() {
        title_events.push(Event::Text(remainder.to_string().into()));
    }

    // Collect any remaining inline formatting events on the same first line.
    let mut j = text_end;
    while let Some(event) = events.get(j) {
        match event {
            Event::SoftBreak | Event::HardBreak => {
                j += 1;
                break;
            }
            Event::End(TagEnd::Paragraph) | Event::End(TagEnd::BlockQuote(_)) => {
                break;
            }
            other => {
                title_events.push(other.clone());
                j += 1;
            }
        }
    }

    Some(DetectedCallout {
        kind,
        title_events,
        header_start,
        header_end: j,
    })
}

fn find_matching_blockquote_end(events: &[Event<'_>], start_index: usize) -> usize {
    let mut depth = 0usize;
    for (offset, event) in events[start_index..].iter().enumerate() {
        match event {
            Event::Start(Tag::BlockQuote(_)) => depth += 1,
            Event::End(TagEnd::BlockQuote(_)) => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return start_index + offset;
                }
            }
            _ => {}
        }
    }
    events.len().saturating_sub(1)
}

/// Converts Markdown text into a complete Typst document ready to compile.
pub fn markdown_to_typst(
    markdown: &str,
    fallback_title: &str,
    defaults: &PdfDefaults,
    images: &HashMap<String, ImageEntry>,
    has_custom_template: bool,
) -> ConversionResult {
    let (props, raw_body) = split_frontmatter(markdown);
    let body = preprocess_body(raw_body);

    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_FOOTNOTES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);
    options.insert(Options::ENABLE_MATH);
    options.insert(Options::ENABLE_WIKILINKS);

    let events: Vec<Event<'_>> = Parser::new_ext(&body, options).collect();

    let explicit_title = props.get("title").cloned().unwrap_or_default();
    let heading_plan = analyze_headings(&events, !explicit_title.is_empty());

    let style = valid_style(
        props
            .get("pdf-style")
            .map(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&defaults.style),
    )
    .to_string();
    let paper = valid_paper(
        props
            .get("pdf-paper")
            .map(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&defaults.paper),
    )
    .to_string();
    let font_size = parse_font_size_pt(props.get("pdf-font-size"));
    let margins = valid_margins(props.get("pdf-margins").map(|s| s.as_str()).unwrap_or("")).into();
    let spacing = valid_spacing(props.get("pdf-spacing").map(|s| s.as_str()).unwrap_or("")).into();
    let template = props.get("pdf-template").cloned().unwrap_or_default();
    let toc = parse_bool(props.get("pdf-toc"), false);
    let cover = parse_bool(props.get("pdf-cover"), false);
    let requested_numbering = parse_bool(props.get("pdf-numbering"), false);
    let numbering = requested_numbering && !heading_plan.already_numbered;

    let title = if !explicit_title.is_empty() {
        explicit_title
    } else if let Some(promoted) = heading_plan.promote_first_h1_as_title.clone() {
        promoted
    } else if cover {
        fallback_title.to_string()
    } else {
        String::new()
    };

    let (lang, region) = props
        .get("lang")
        .map(|v| parse_lang_and_region(v))
        .unwrap_or_default();

    let settings = ResolvedDocSettings {
        style,
        paper,
        font_size,
        margins,
        spacing,
        template,
        title,
        subtitle: props.get("subtitle").cloned().unwrap_or_default(),
        author: props.get("author").cloned().unwrap_or_default(),
        date: props.get("date").cloned().unwrap_or_default(),
        lang,
        region,
        toc,
        numbering,
        cover,
    };

    let font_size_arg = match settings.font_size {
        Some(pt) => format!("{pt:.1}pt"),
        None => "auto".to_string(),
    };

    let mut header = format!(
        "#import \"template.typ\": *\n\
         #show: pero-doc.with(\n\
         \x20 style: {},\n\
         \x20 paper: {},\n\
         \x20 font-size: {font_size_arg},\n\
         \x20 margins: {},\n\
         \x20 spacing: {},\n\
         \x20 title: {},\n\
         \x20 subtitle: {},\n\
         \x20 author: {},\n\
         \x20 date: {},\n\
         \x20 lang: {},\n\
         \x20 region: {},\n\
         \x20 toc: {},\n\
         \x20 numbering: {},\n\
         \x20 cover: {},\n\
         )\n",
        typst_string(&settings.style),
        typst_string(&settings.paper),
        typst_string(&settings.margins),
        typst_string(&settings.spacing),
        typst_string(&settings.title),
        typst_string(&settings.subtitle),
        typst_string(&settings.author),
        typst_string(&settings.date),
        typst_string(&settings.lang),
        typst_string(&settings.region),
        settings.toc,
        settings.numbering,
        settings.cover,
    );
    if has_custom_template {
        header.push_str("#import \"user-template.typ\": setup as _pero-user-setup\n");
        header.push_str("#show: _pero-user-setup\n");
    }
    header.push('\n');
    let header_line_count = header.bytes().filter(|&b| b == b'\n').count();

    let mut converter = Converter {
        images,
        unresolved: Vec::new(),
        unresolved_seen: HashSet::new(),
        hoisted: Vec::new(),
        warnings: Vec::new(),
        out: String::with_capacity(body.len() * 2),
        buffers: Vec::new(),
        containers: Vec::new(),
        list_stack: Vec::new(),
        pending_image: None,
        pending_link_url: None,
        pending_link_is_wiki: false,
        pending_code_lang: None,
        code_buf: String::new(),
        html_block_buf: None,
        table: None,
        footnotes: HashMap::new(),
        footnote_order: Vec::new(),
        current_footnote: None,
        heading_stack: Vec::new(),
        skip_first_heading: heading_plan.promote_first_h1_as_title.is_some(),
        skipped_first_heading: false,
        in_skipped_heading: false,
        quote_depth: 0,
        suppress_paragraph_newlines: false,
    };

    converter.convert_events(&events);

    // Emit collected footnotes cleanly at the end of the document.
    if !converter.footnote_order.is_empty() {
        let mut any = false;
        let mut section = String::from("#pero-hr()\n#set text(size: 9pt)\n");
        for (idx, label) in converter.footnote_order.iter().enumerate() {
            if let Some(body) = converter.footnotes.get(label) {
                any = true;
                section.push_str(&format!(
                    "#block(above: 0.4em, below: 0.4em)[#super[#text({})] {}]\n",
                    typst_string(&(idx + 1).to_string()),
                    body
                ));
            }
        }
        if any {
            converter.out.push_str(&section);
        }
    }

    let mut typst = header;
    let mut fallibles = Vec::with_capacity(converter.hoisted.len());
    for (idx, def) in converter.hoisted.into_iter().enumerate() {
        let line_number = header_line_count + 1 + idx;
        typst.push_str(&def.binding_line);
        typst.push('\n');
        fallibles.push(FallibleItem {
            typst_line: line_number,
            fallback_typst: def.fallback_line,
            description: def.description,
            is_formula: def.is_formula,
        });
    }
    if !fallibles.is_empty() {
        typst.push('\n');
    }
    typst.push_str(&converter.out);

    ConversionResult {
        typst,
        unresolved_images: converter.unresolved,
        fallibles,
        warnings: converter.warnings,
        settings,
    }
}

/// Extracts local image targets using the real `pulldown-cmark` parser so
/// reference images (`![a][ref]`), parentheses in filenames, single-quoted
/// titles, and code fences are handled identically for preview and export.
pub fn extract_image_targets(markdown: &str) -> Vec<String> {
    let (_, raw_body) = split_frontmatter(markdown);
    let body = strip_obsidian_comments(raw_body);
    let mut options = Options::empty();
    options.insert(Options::ENABLE_WIKILINKS);
    let parser = Parser::new_ext(&body, options);

    let mut targets = Vec::new();
    let mut seen = HashSet::new();
    for event in parser {
        if let Event::Start(Tag::Image {
            link_type,
            dest_url,
            ..
        }) = event
        {
            let clean = dest_url.trim().trim_end_matches('\\').trim();
            let is_wiki = matches!(link_type, pulldown_cmark::LinkType::WikiLink { .. });
            if clean.is_empty() || is_remote_url(clean) {
                continue;
            }
            if is_wiki && !is_image_name(clean) {
                continue;
            }
            if seen.insert(clean.to_string()) {
                targets.push(clean.to_string());
            }
        }
    }
    targets
}

/// Replaces one failing 1-based line in `typst` with its fallback expression.
pub fn replace_line(typst: &str, one_based_line: usize, replacement: &str) -> Option<String> {
    if one_based_line == 0 {
        return None;
    }
    let mut lines: Vec<&str> = typst.split('\n').collect();
    let index = one_based_line - 1;
    if index >= lines.len() {
        return None;
    }
    lines[index] = replacement;
    Some(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_typst_code_injection_attempts() {
        let md =
            r#"Hello #read("/etc/passwd") and #include "secret.typ" and $x$ *bold* // comment"#;
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(res
            .typst
            .contains(r#"#text("Hello #read(\"/etc/passwd\") and #include \"secret.typ\" and ")"#));
        assert!(!res.typst.contains("\n#read("));
        assert!(!res.typst.contains("\n#include "));
    }

    #[test]
    fn keeps_sibling_headings_at_the_same_normalized_level() {
        let md = "---\npdf-numbering: true\n---\n\n# A\n\n### B\n\n### C\n\n# D\n\n#### E\n";
        let res = markdown_to_typst(md, "Doc", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(res.typst.contains("#heading(level: 1)[#text(\"A\")]"));
        assert!(res.typst.contains("#heading(level: 2)[#text(\"B\")]"));
        assert!(res.typst.contains("#heading(level: 2)[#text(\"C\")]"));
        assert!(res.typst.contains("#heading(level: 1)[#text(\"D\")]"));
        assert!(res.typst.contains("#heading(level: 2)[#text(\"E\")]"));
    }

    #[test]
    fn skips_auto_numbering_when_headings_are_already_numbered() {
        let md = "---\npdf-numbering: true\n---\n\n## 1. Intro\n\n## 2. Methods\n";
        let res = markdown_to_typst(md, "Paper", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(!res.settings.numbering);
    }

    #[test]
    fn handles_obsidian_images_sizes_and_pagebreaks() {
        let md = "Text\n\n![[shot.png|300]]\n\n![[wide.png|310x69]]\n\n<!-- pagebreak -->\n\n<div class=\"page-break\" style=\"page-break-before: always;\"></div>\n\nNext\n";
        let mut images = HashMap::new();
        images.insert(
            "shot.png".into(),
            ImageEntry::Staged("images/aaa.png".into()),
        );
        images.insert(
            "wide.png".into(),
            ImageEntry::Staged("images/bbb.png".into()),
        );
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &images, false);
        assert!(res.unresolved_images.is_empty());
        assert!(res.typst.contains(
            "#let _f0 = pero-figure(image(\"images/aaa.png\", width: 225.0pt), max-width: 225.0pt, alt: \"\")"
        ));
        assert!(res.typst.contains(
            "#let _f1 = pero-figure(image(\"images/bbb.png\", width: 232.5pt, height: 51.8pt, fit: \"contain\"), max-width: auto, alt: \"\")"
        ));
        assert_eq!(res.typst.matches("#pagebreak(weak: true)").count(), 2);
        assert_eq!(res.fallibles.len(), 2);
    }

    #[test]
    fn hoists_math_without_stray_spaces_and_inside_containers() {
        let md = "Formula $E$, and ($x$).\n\n- List math $a+b$\n\n| Col |\n| --- |\n| $c+d$ |\n";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert_eq!(res.fallibles.len(), 4);
        assert!(res
            .typst
            .contains("#text(\"Formula \")#_f0;#text(\", and (\")#_f1;#text(\").\")"));
    }

    #[test]
    fn strips_multiline_html_comments_styles_and_obsidian_comments() {
        let md = "\
Visible before.

<!--
secret comment line 1
secret comment line 2
-->

<style>
body { color: red; }
</style>

Before %%private inline%% after.

%%
private block
%%

Visible after.
";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(res.typst.contains("Visible before."));
        assert!(res.typst.contains("Visible after."));
        assert!(!res.typst.contains("secret comment"));
        assert!(!res.typst.contains("color: red"));
        assert!(!res.typst.contains("private inline"));
        assert!(!res.typst.contains("private block"));
    }

    #[test]
    fn splits_bcp47_lang_and_region_and_ignores_indented_frontmatter_keys() {
        let md = "\
---
lang: en-US
pdf-font-size: 11.5pt
pdf-margins: wide
pdf-spacing: relaxed
pdf-template: custom.typ
meta:
  title: Nested Should Not Win
  pdf-toc: true
---

Body text.
";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), true);
        assert_eq!(res.settings.lang, "en");
        assert_eq!(res.settings.region, "US");
        assert_eq!(res.settings.font_size, Some(11.5));
        assert_eq!(res.settings.margins, "wide");
        assert_eq!(res.settings.spacing, "relaxed");
        assert_eq!(res.settings.template, "custom.typ");
        assert!(res.typst.contains("font-size: 11.5pt"));
        assert!(res
            .typst
            .contains("#import \"user-template.typ\": setup as _pero-user-setup"));
        assert_eq!(res.settings.title, "");
        assert!(!res.settings.toc);
    }

    #[test]
    fn preserves_inline_br_and_formatted_callout_titles() {
        let md = "\
one<br>two

> [!note] My **bold** title
> Body line.
";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(res
            .typst
            .contains("#text(\"one\")#linebreak()#text(\"two\")"));
        assert!(res.typst.contains(
            "#pero-callout(\"note\", [#text(\"My \")#strong[#text(\"bold\")]#text(\" title\")]"
        ));
        assert!(res.typst.contains("#text(\"Body line.\")"));
    }

    #[test]
    fn blocks_iftypst_and_unsupported_crossrefs_in_math() {
        let md = "Test $\\iftypst #while true {} \\fi$ and $\\eqref{eq:a}$ and $\\ref{fig:1}$ and $\\cite{knuth}$";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(!res.typst.contains("pero-mi("));
        assert_eq!(res.warnings.len(), 4);
    }

    #[test]
    fn parses_frontmatter_with_trailing_spaces_after_opening_fence() {
        let md = "---   \ntitle: Trimmed\npdf-toc: true\n---\n\nBody\n";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert_eq!(res.settings.title, "Trimmed");
        assert!(res.settings.toc);
        assert!(!res.typst.contains("pdf-toc"));
    }

    #[test]
    fn does_not_promote_h1_containing_math() {
        let md = "# On $x^2$ growth\n\nBody.\n";
        let res = markdown_to_typst(
            md,
            "Fallback",
            &PdfDefaults::default(),
            &HashMap::new(),
            false,
        );
        assert_eq!(res.settings.title, "");
        assert!(res
            .typst
            .contains("#heading(level: 1)[#text(\"On \")#_f0;#text(\" growth\")]"));
    }

    #[test]
    fn recognizes_pagebreak_after_inline_triple_backtick_code() {
        let md = "```inline```\n\n<!-- pagebreak -->\n\nNext\n";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(res.typst.contains("#pagebreak(weak: true)"));
    }

    #[test]
    fn extracts_reference_and_parenthesized_image_targets() {
        let md = "\
![alt][ref]
![shot](<img(1).png> 'title')
```code```
![[Pic.png|300]]
![[Note Embed]]

[ref]: diagram.svg
";
        assert_eq!(
            extract_image_targets(md),
            vec!["diagram.svg", "img(1).png", "Pic.png"]
        );
    }

    #[test]
    fn ignores_pagebreak_inside_code_blocks_and_lists() {
        let md = "```html\n<!-- pagebreak -->\n```\n\n- item\n  <!-- pagebreak -->\n";
        let res = markdown_to_typst(md, "Note", &PdfDefaults::default(), &HashMap::new(), false);
        assert!(!res.typst.contains("#pagebreak"));
        assert!(res.typst.contains("<!-- pagebreak -->"));
    }
}
