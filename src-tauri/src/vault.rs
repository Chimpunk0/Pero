//! Looks at a folder of notes (a "vault") as a whole.
//!
//! Everything in this module only reads. Writing notes stays in `document.rs`,
//! so there is a single place to check when thinking about file safety.

use crate::document::{is_markdown, MAX_DOCUMENT_BYTES};
use serde::Serialize;
use std::{
    fs,
    ops::Range,
    path::{Path, PathBuf},
};

// Limits keep Pero responsive when someone opens a huge folder by accident.
const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 32;
const MAX_IMAGE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_FILES_WITH_MATCHES: usize = 200;
const MAX_MATCHES_PER_FILE: usize = 20;
const EXCERPT_BEFORE: usize = 40;
const EXCERPT_LENGTH: usize = 180;

const IMAGE_EXTENSIONS: [&str; 9] = [
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico",
];

/// Files listed beside the notes. Any other text file can still be opened, but
/// listing files nobody can edit would only get in the way.
#[rustfmt::skip]
const TEXT_EXTENSIONS: &[&str] = &[
    // Text and data
    "txt", "text", "log", "csv", "tsv", "rst", "adoc", "org", "tex", "bib", "diff", "patch",
    // Settings
    "json", "jsonc", "json5", "yaml", "yml", "toml", "ini", "cfg", "conf", "properties", "env",
    // Web
    "html", "htm", "xml", "css", "scss", "sass", "less", "js", "mjs", "cjs", "jsx", "ts", "mts",
    "cts", "tsx", "vue", "svelte", "php",
    // Programming languages
    "rs", "py", "pyi", "rb", "go", "java", "kt", "kts", "scala", "groovy", "gradle", "swift", "c",
    "h", "cc", "cpp", "cxx", "hh", "hpp", "m", "mm", "cs", "fs", "dart", "lua", "r", "jl", "pl",
    "pm", "zig", "hs", "ml", "ex", "exs", "erl", "clj", "lisp", "el", "nix", "asm", "s", "sql",
    "graphql", "proto", "cmake",
    // Scripts
    "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd",
];
const TEXT_NAMES: [&str; 5] = ["makefile", "dockerfile", "license", "readme", "gemfile"];

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FileKind {
    Note,
    Text,
    Image,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultFile {
    path: String,
    /// Path below the vault folder, always written with `/`.
    relative: String,
    kind: FileKind,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Vault {
    root: String,
    name: String,
    files: Vec<VaultFile>,
    /// True when a limit above stopped the listing early.
    truncated: bool,
}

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

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownVault {
    path: String,
    name: String,
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn has_extension(path: &Path, extensions: &[&str]) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| extensions.contains(&value.to_lowercase().as_str()))
}

fn kind_of(path: &Path) -> Option<FileKind> {
    if is_markdown(path) {
        Some(FileKind::Note)
    } else if has_extension(path, &IMAGE_EXTENSIONS) {
        Some(FileKind::Image)
    } else if has_extension(path, TEXT_EXTENSIONS)
        || TEXT_NAMES.contains(&display_name(path).to_lowercase().as_str())
    {
        Some(FileKind::Text)
    } else {
        None
    }
}

fn open_folder(path: &str) -> Result<PathBuf, String> {
    let root = fs::canonicalize(path)
        .map_err(|_| "The folder was not found. It may have been moved or deleted.".to_string())?;
    if root.is_dir() {
        Ok(root)
    } else {
        Err("The selected path is not a folder.".into())
    }
}

/// Collects the notes, text files and images below `root`. Hidden folders such
/// as `.obsidian`, `.git` and `.trash` are skipped, and so are linked folders,
/// because a link pointing at its own parent would never end.
fn collect(root: &Path) -> (Vec<(PathBuf, FileKind)>, bool) {
    let mut found = Vec::new();
    let mut folders = vec![(root.to_path_buf(), 0)];
    let mut visited = 0;
    let mut truncated = false;

    while let Some((folder, depth)) = folders.pop() {
        // One unreadable folder should not hide the rest of the vault.
        let Ok(entries) = fs::read_dir(&folder) else {
            continue;
        };
        // Tools such as Cargo mark folders full of generated files this way.
        if folder.join("CACHEDIR.TAG").is_file() {
            continue;
        }
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_ENTRIES {
                return (found, true);
            }
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') || name == "node_modules" {
                continue;
            }
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if file_type.is_dir() {
                if depth < MAX_DEPTH {
                    folders.push((path, depth + 1));
                } else {
                    truncated = true;
                }
            } else if let Some(kind) = kind_of(&path) {
                // `is_file` follows links, so a linked folder is left out here.
                if path.is_file() {
                    found.push((path, kind));
                }
            }
        }
    }
    (found, truncated)
}

fn relative_name(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn list(path: &str) -> Result<Vault, String> {
    let root = open_folder(path)?;
    let (found, truncated) = collect(&root);
    let mut files: Vec<VaultFile> = found
        .into_iter()
        .map(|(path, kind)| VaultFile {
            relative: relative_name(&root, &path),
            path: path.to_string_lossy().into_owned(),
            kind,
        })
        .collect();
    // A stable order lets the interface notice when nothing has changed.
    files.sort_by(|a, b| a.relative.cmp(&b.relative));
    Ok(Vault {
        name: display_name(&root),
        root: root.to_string_lossy().into_owned(),
        files,
        truncated,
    })
}

/// Cuts a long line down to the part around the match. Works on characters
/// instead of bytes, so accented letters are never split in half.
fn excerpt(line: &str, needle: &str) -> String {
    let line = line.trim();
    let lowered = line.to_lowercase();
    let match_start = lowered
        .find(needle)
        .map(|index| lowered[..index].chars().count())
        .unwrap_or(0);
    let start = match_start.saturating_sub(EXCERPT_BEFORE);
    let length = line.chars().count();
    let text: String = line.chars().skip(start).take(EXCERPT_LENGTH).collect();
    format!(
        "{}{}{}",
        if start > 0 { "…" } else { "" },
        text,
        if start + EXCERPT_LENGTH < length {
            "…"
        } else {
            ""
        }
    )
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
    let tag_lines = tag.map_or(0..0, |_| tag_property_lines(contents));
    let lists_tag = |line: &str| {
        line.split(|character: char| character.is_whitespace() || "[],\"'".contains(character))
            .any(|word| Some(word) == tag)
    };
    contents
        .lines()
        .enumerate()
        .filter(|(index, line)| {
            let line = line.to_lowercase();
            line.contains(needle) || (tag_lines.contains(index) && lists_tag(&line))
        })
        .take(MAX_MATCHES_PER_FILE)
        .map(|(index, line)| SearchMatch {
            line: index + 1,
            text: excerpt(line, needle),
        })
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

/// Walks up from a note to the folder Obsidian marked with `.obsidian`.
pub fn find_root(note: &str) -> Option<String> {
    Path::new(note)
        .ancestors()
        .skip(1)
        .find(|folder| folder.join(".obsidian").is_dir())
        .map(|folder| folder.to_string_lossy().into_owned())
}

/// Reads the list of vaults Obsidian keeps for its own vault switcher. If
/// Obsidian is missing or changes its format, the list is simply empty.
pub fn known_to_obsidian(settings: &Path) -> Vec<KnownVault> {
    let Some(json) = fs::read(settings)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
    else {
        return Vec::new();
    };
    let Some(vaults) = json.get("vaults").and_then(|value| value.as_object()) else {
        return Vec::new();
    };
    let mut found: Vec<(u64, KnownVault)> = vaults
        .values()
        .filter_map(|vault| {
            let path = PathBuf::from(vault.get("path")?.as_str()?);
            let last_opened = vault.get("ts").and_then(|value| value.as_u64());
            path.is_dir().then(|| {
                (
                    last_opened.unwrap_or(0),
                    KnownVault {
                        name: display_name(&path),
                        path: path.to_string_lossy().into_owned(),
                    },
                )
            })
        })
        .collect();
    found.sort_by_key(|(last_opened, _)| std::cmp::Reverse(*last_opened));
    found.into_iter().map(|(_, vault)| vault).collect()
}

/// Loads a picture used in a note. Only image files are allowed, so a note
/// cannot use this to pull other files into the window.
pub fn read_image(path: &str) -> Result<Vec<u8>, String> {
    let path = Path::new(path);
    if !has_extension(path, &IMAGE_EXTENSIONS) {
        return Err("Only image files can be shown inside a note.".into());
    }
    let metadata = fs::metadata(path).map_err(|_| "The image was not found.".to_string())?;
    if !metadata.is_file() {
        return Err("The image was not found.".into());
    }
    if metadata.len() > MAX_IMAGE_BYTES {
        return Err("This image is larger than Pero's 32 MB limit.".into());
    }
    fs::read(path).map_err(|error| format!("Could not read the image: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{tempdir, TempDir};

    fn vault_with(files: &[(&str, &str)]) -> TempDir {
        let directory = tempdir().unwrap();
        for (name, contents) in files {
            let path = directory.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, contents).unwrap();
        }
        directory
    }

    fn path_of(directory: &TempDir) -> &str {
        directory.path().to_str().unwrap()
    }

    #[test]
    fn lists_notes_text_and_images_but_not_hidden_or_unrelated_files() {
        let vault = vault_with(&[
            ("Home.md", ""),
            ("Projects/Pero.markdown", ""),
            ("Projects/shot.PNG", ""),
            ("Projects/film.mp4", ""),
            ("code/Makefile", ""),
            ("code/main.rs", ""),
            ("code/target/CACHEDIR.TAG", ""),
            ("code/target/generated.rs", ""),
            (".obsidian/workspace.md", ""),
            ("node_modules/pkg/README.md", ""),
        ]);
        let listed = list(path_of(&vault)).unwrap();
        let names: Vec<_> = listed
            .files
            .iter()
            .map(|file| (file.relative.as_str(), file.kind))
            .collect();
        assert_eq!(
            names,
            [
                ("Home.md", FileKind::Note),
                ("Projects/Pero.markdown", FileKind::Note),
                ("Projects/shot.PNG", FileKind::Image),
                ("code/Makefile", FileKind::Text),
                ("code/main.rs", FileKind::Text),
            ]
        );
        assert!(!listed.truncated);
    }

    #[test]
    fn reports_a_missing_folder() {
        assert!(list("/definitely/not/here")
            .unwrap_err()
            .contains("not found"));
    }

    #[cfg(unix)]
    #[test]
    fn linked_folders_cannot_cause_an_endless_walk() {
        let vault = vault_with(&[("notes/a.md", "")]);
        std::os::unix::fs::symlink(vault.path(), vault.path().join("notes/loop")).unwrap();
        assert_eq!(list(path_of(&vault)).unwrap().files.len(), 1);
    }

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
        let text = excerpt(&line, "needle");
        assert!(text.starts_with('…') && text.ends_with('…'));
        assert!(text.contains("needle"));
        assert!(text.chars().count() <= EXCERPT_LENGTH + 2);
    }

    #[test]
    fn finds_the_obsidian_vault_around_a_note() {
        let vault = vault_with(&[
            (".obsidian/app.json", "{}"),
            ("Projects/Deep/note.md", "text"),
        ]);
        let note = vault.path().join("Projects/Deep/note.md");
        assert_eq!(
            find_root(note.to_str().unwrap()).as_deref(),
            Some(path_of(&vault))
        );
        let outside = vault_with(&[("note.md", "text")]);
        let note = outside.path().join("note.md");
        assert_eq!(find_root(note.to_str().unwrap()), None);
    }

    #[test]
    fn reads_obsidians_vault_list_newest_first_and_skips_missing_folders() {
        let folder = vault_with(&[("Old/a.md", ""), ("New/a.md", "")]);
        let settings = folder.path().join("obsidian.json");
        let path = |name: &str| folder.path().join(name).to_string_lossy().into_owned();
        fs::write(
            &settings,
            serde_json::json!({"vaults": {
                "1": {"path": path("Old"), "ts": 1},
                "2": {"path": path("New"), "ts": 2, "open": true},
                "3": {"path": path("Gone"), "ts": 3}
            }})
            .to_string(),
        )
        .unwrap();
        let names: Vec<_> = known_to_obsidian(&settings)
            .into_iter()
            .map(|vault| vault.name)
            .collect();
        assert_eq!(names, ["New", "Old"]);

        fs::write(&settings, "not json").unwrap();
        assert!(known_to_obsidian(&settings).is_empty());
        assert!(known_to_obsidian(&folder.path().join("missing.json")).is_empty());
    }

    #[test]
    fn only_image_files_can_be_loaded_as_images() {
        let vault = vault_with(&[("pic.png", "bytes"), ("secret.txt", "private")]);
        let path = |name: &str| vault.path().join(name).to_string_lossy().into_owned();
        assert_eq!(read_image(&path("pic.png")).unwrap(), b"bytes");
        assert!(read_image(&path("secret.txt")).is_err());
        assert!(read_image(&path("missing.png")).is_err());
    }
}
