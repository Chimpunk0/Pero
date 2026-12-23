//! Looks for text inside the notes of a vault. Like `vault.rs`, it only reads.

use crate::{
    document::MAX_DOCUMENT_BYTES,
    vault::{collect, open_folder, relative_name, FileKind},
};
use serde::Serialize;
use std::{fs, ops::Range};

// Limits keep the list of results short enough to be useful.
const MAX_FILES_WITH_MATCHES: usize = 200;
const MAX_MATCHES_PER_FILE: usize = 20;
const EXCERPT_BEFORE: usize = 40;
const EXCERPT_LENGTH: usize = 180;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    /// 1-based, like the line numbers shown in the editor.
    line: usize,
    text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    path: String,
    relative: String,
    matches: Vec<SearchMatch>,
}

/// Finds `needle` in `line`, ignoring upper and lower case. The needle has to be
/// in lower case already. Returns how many characters are in front of the match.
fn find_ignoring_case(line: &str, needle: &str) -> Option<usize> {
    let lowered = line.to_lowercase();
    let index = lowered.find(needle)?;
    Some(lowered[..index].chars().count())
}

/// Cuts a long line down to the part around the match. Works on characters
/// instead of bytes, so accented letters are never split in half.
fn excerpt(line: &str, match_start: usize) -> String {
    let start = match_start.saturating_sub(EXCERPT_BEFORE);
    let mut rest = line.chars().skip(start);
    let text: String = rest.by_ref().take(EXCERPT_LENGTH).collect();
    let before = if start > 0 { "…" } else { "" };
    let after = if rest.next().is_some() { "…" } else { "" };
    format!("{before}{text}{after}")
}

/// Finds the lines of the properties block that list tags. There, `#` is left
/// out: `tags: [work, idea]` or `tags:` followed by lines such as `- work`.
fn tag_property_lines(contents: &str) -> Range<usize> {
    // Some Windows programs put an invisible mark in front.
    let contents = contents.trim_start_matches('\u{feff}');
    let mut lines = contents.lines().enumerate();
    if lines
        .next()
        .is_none_or(|(_, line)| line.trim_end() != "---")
    {
        return 0..0;
    }
    let mut start = None;
    for (index, line) in lines {
        let is_item = line.trim_start().starts_with("- ");
        if let (Some(start), false) = (start, is_item) {
            return start..index;
        }
        if line.trim_end() == "---" {
            break;
        }
        if line.starts_with("tags:") || line.starts_with("tag:") {
            start = Some(index);
        }
    }
    0..0
}

fn matches_in(contents: &str, needle: &str) -> Vec<SearchMatch> {
    let tag = needle.strip_prefix('#').filter(|tag| !tag.is_empty());
    // Most files contain no match. In plain English text, one look at the whole
    // file finds that out much faster than going through the lines. A tag may
    // be listed without its `#`, so here only the word itself has to appear.
    if contents.is_ascii()
        && !contents
            .to_ascii_lowercase()
            .contains(tag.unwrap_or(needle))
    {
        return Vec::new();
    }
    let tag_lines = tag.map_or(0..0, |_| tag_property_lines(contents));
    let lists_tag = |line: &str| {
        line.to_lowercase()
            .split(|character: char| character.is_whitespace() || "[],\"'".contains(character))
            .any(|word| Some(word) == tag)
    };
    contents
        .lines()
        .enumerate()
        .filter_map(|(index, line)| {
            let line = line.trim();
            let match_start = find_ignoring_case(line, needle).or_else(|| {
                // The tag is somewhere in this line, so show it from the start.
                (tag_lines.contains(&index) && lists_tag(line)).then_some(0)
            })?;
            Some(SearchMatch {
                line: index + 1,
                text: excerpt(line, match_start),
            })
        })
        .take(MAX_MATCHES_PER_FILE)
        .collect()
}

/// Finds notes and text files containing `query`, ignoring upper and lower case.
pub fn search(path: &str, query: &str) -> Result<Vec<SearchHit>, String> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let root = open_folder(path)?;
    let (mut files, _) = collect(&root);
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut hits = Vec::new();
    for (path, kind) in files {
        if kind == FileKind::Image
            || fs::metadata(&path).map_or(true, |data| data.len() > MAX_DOCUMENT_BYTES)
        {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        // Only files that are not text contain zero bytes. `document::read`
        // refuses to open them, so there is no use in finding them.
        if bytes.contains(&0) {
            continue;
        }
        let matches = matches_in(&String::from_utf8_lossy(&bytes), &needle);
        if matches.is_empty() {
            continue;
        }
        hits.push(SearchHit {
            relative: relative_name(&root, &path),
            path: path.to_string_lossy().into_owned(),
            matches,
        });
        if hits.len() == MAX_FILES_WITH_MATCHES {
            break;
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::tests::{path_of, vault_with};

    #[test]
    fn search_ignores_case_and_reports_line_numbers() {
        let vault = vault_with(&[
            ("a.md", "first\nSecond ČAJ line\nthird"),
            ("b.md", "nothing here"),
        ]);
        let hits = search(path_of(&vault), " čaj ").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].relative, "a.md");
        assert_eq!(hits[0].matches[0].line, 2);
        assert_eq!(hits[0].matches[0].text, "Second ČAJ line");
        assert!(search(path_of(&vault), "   ").unwrap().is_empty());
    }

    #[test]
    fn searching_a_tag_also_finds_it_in_the_properties() {
        let lines = |contents: &str| -> Vec<usize> {
            matches_in(contents, "#work")
                .iter()
                .map(|found| found.line)
                .collect()
        };
        assert_eq!(lines("---\ntags: [Work, idea]\n---\nand #work"), [2, 4]);
        assert_eq!(
            lines("---\ntags:\n  - work\n  - working\ntitle: work\n---\nwork"),
            [3]
        );
        assert_eq!(lines("\u{feff}---\ntags: work\n---"), [2]);
        assert!(lines("tags: work").is_empty());
    }

    #[test]
    fn long_lines_are_shortened_around_the_match() {
        let line = format!("{}needle{}", "é".repeat(500), "ž".repeat(500));
        let text = &matches_in(&line, "needle")[0].text;
        assert!(text.starts_with('…') && text.ends_with('…'));
        assert!(text.contains("needle"));
        assert!(text.chars().count() <= EXCERPT_LENGTH + 2);
    }

    #[test]
    fn finds_text_in_lines_with_and_without_accents() {
        assert_eq!(find_ignoring_case("Hello World", "hello"), Some(0));
        assert_eq!(find_ignoring_case("Hello World", "o w"), Some(4));
        assert_eq!(find_ignoring_case("Hello World", "world"), Some(6));
        assert_eq!(find_ignoring_case("Hi", "hello"), None);
        // The position counts characters, not bytes.
        assert_eq!(find_ignoring_case("ČAJ a Káva", "a k"), Some(4));
        assert_eq!(find_ignoring_case("ČAJ a Káva", "káva"), Some(6));
        assert_eq!(find_ignoring_case("caj", "čaj"), None);
    }

    #[test]
    fn plain_and_accented_files_give_the_same_results() {
        // The accent at the end turns off the quick look at the whole file.
        for ending in ["", "\né"] {
            let lines = |contents: &str, needle: &str| -> Vec<usize> {
                matches_in(&format!("{contents}{ending}"), needle)
                    .iter()
                    .map(|found| found.line)
                    .collect()
            };
            assert_eq!(lines("one\nTWO\ntwo three", "two"), [2, 3]);
            assert!(lines("one\ntwo", "four").is_empty());
            // Text that only appears across two lines is not a match.
            assert!(lines("one\ntwo", "one two").is_empty());
            assert_eq!(lines("---\ntags: [Work]\n---", "#work"), [2]);
            assert!(lines("work", "#work").is_empty());
        }
    }

    #[test]
    fn indented_lines_are_shown_without_the_space_around_them() {
        let line = format!("{}Needle  ", " ".repeat(300));
        assert_eq!(matches_in(&line, "needle")[0].text, "Needle");
    }

    #[test]
    fn files_that_are_not_text_are_skipped() {
        let vault = vault_with(&[("a.md", "needle"), ("b.txt", "needle\0needle")]);
        let hits = search(path_of(&vault), "needle").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].relative, "a.md");
    }
}
