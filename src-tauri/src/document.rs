use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub const MAX_DOCUMENT_BYTES: u64 = 16 * 1024 * 1024;
const MARKDOWN_EXTENSIONS: [&str; 4] = ["md", "markdown", "mdown", "mkd"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDocument {
    path: String,
    name: String,
    contents: String,
    revision: String,
}

pub fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| MARKDOWN_EXTENSIONS.contains(&value.to_lowercase().as_str()))
}

/// Some Windows programs start text files with this invisible mark.
const BYTE_ORDER_MARK: &[u8] = "\u{feff}".as_bytes();

fn starts_with_mark(path: &Path) -> bool {
    let mut start = [0; BYTE_ORDER_MARK.len()];
    fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut start))
        .is_ok_and(|_| start == BYTE_ORDER_MARK)
}

fn revision_for_bytes(contents: &[u8]) -> String {
    Sha256::digest(contents)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn document_from_path(
    path: &Path,
    contents: String,
    revision: String,
) -> Result<TextDocument, String> {
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("Could not resolve the file path: {error}"))?;
    let name = canonical
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .ok_or_else(|| "The selected path does not have a file name.".to_string())?;
    Ok(TextDocument {
        path: canonical.to_string_lossy().into_owned(),
        name,
        contents,
        revision,
    })
}

pub fn read(path: &str) -> Result<TextDocument, String> {
    let path = PathBuf::from(path);
    let metadata = fs::metadata(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "The file was not found. It may have been moved or deleted.".to_string()
        } else {
            format!("Could not inspect the file: {error}")
        }
    })?;
    if !metadata.is_file() {
        return Err("The selected path is not a file.".into());
    }
    if metadata.len() > MAX_DOCUMENT_BYTES {
        return Err("This note is larger than Pero's 16 MB safety limit.".into());
    }

    let bytes = fs::read(&path).map_err(|error| format!("Could not read the file: {error}"))?;
    // The name says little about what is inside, so look at the contents.
    // Pictures, programs and the like contain zero bytes. Text never does.
    if bytes.contains(&0) {
        return Err("This is not a text file. Pero did not modify it.".into());
    }
    let revision = revision_for_bytes(&bytes);
    let mut contents = String::from_utf8(bytes)
        .map_err(|_| "This file is not valid UTF-8 text. Pero did not modify it.".to_string())?;
    if contents.starts_with('\u{feff}') {
        contents.remove(0);
    }
    document_from_path(&path, contents, revision)
}

fn ensure_revision_matches(path: &Path, expected_revision: Option<&str>) -> Result<(), String> {
    if !path.exists() && expected_revision.is_some() {
        return Err(
            "The file was deleted or moved after you opened it. Your text was not written. Use Save As to choose a new location."
                .into(),
        );
    }
    if path.exists() {
        if let Some(expected) = expected_revision {
            let current = fs::read(path)
                .map_err(|error| format!("Could not verify the current file: {error}"))?;
            if revision_for_bytes(&current) != expected {
                return Err(
                    "The file changed on disk after you opened it. Your text was not overwritten. Open the file again, or use Save As to keep both versions."
                        .into(),
                );
            }
        }
    }
    Ok(())
}

pub fn atomic_write(
    path: &Path,
    contents: &[u8],
    expected_revision: Option<&str>,
) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.exists() {
        return Err("The destination folder does not exist.".into());
    }

    let existing_permissions = fs::metadata(path)
        .ok()
        .map(|metadata| metadata.permissions());
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|error| format!("Could not create a safe temporary file: {error}"))?;
    temporary
        .write_all(contents)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|error| format!("Could not write the file safely: {error}"))?;
    if let Some(permissions) = existing_permissions {
        temporary
            .as_file()
            .set_permissions(permissions)
            .map_err(|error| format!("Could not preserve file permissions: {error}"))?;
    }
    ensure_revision_matches(path, expected_revision)?;
    temporary
        .persist(path)
        .map_err(|error| format!("Could not replace the file safely: {}", error.error))?;
    #[cfg(unix)]
    let _ = fs::File::open(parent).and_then(|directory| directory.sync_all());
    Ok(())
}

// Save As must retain conflict protection when an alias points to the open file.
// Resolve existing destinations before writing so a symlink itself is not replaced.
pub fn write_from_document(
    path: &str,
    contents: &str,
    expected_revision: Option<&str>,
    current_document_path: Option<&str>,
) -> Result<TextDocument, String> {
    let destination = if Path::new(path).exists() {
        fs::canonicalize(path).map_err(|error| error.to_string())?
    } else {
        PathBuf::from(path)
    };
    let same_document = current_document_path.is_none_or(|original| {
        Path::new(path) == Path::new(original)
            || fs::canonicalize(original).is_ok_and(|original| original == destination)
    });
    write(
        destination
            .to_str()
            .ok_or("The file path is not valid UTF-8.")?,
        contents,
        if same_document {
            expected_revision
        } else {
            None
        },
    )
}

pub fn write(
    path: &str,
    contents: &str,
    expected_revision: Option<&str>,
) -> Result<TextDocument, String> {
    if contents.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err("This note is larger than Pero's 16 MB safety limit.".into());
    }
    let path = PathBuf::from(path);

    ensure_revision_matches(&path, expected_revision)?;

    // `read` hides the mark from the editor. Put it back if the file had one.
    let mut bytes = Vec::new();
    if starts_with_mark(&path) {
        bytes.extend_from_slice(BYTE_ORDER_MARK);
    }
    bytes.extend_from_slice(contents.as_bytes());

    atomic_write(&path, &bytes, expected_revision)?;
    document_from_path(&path, contents.to_string(), revision_for_bytes(&bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn reads_and_atomically_replaces_markdown() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("note.md");
        fs::write(&path, "first").unwrap();
        let opened = read(path.to_str().unwrap()).unwrap();
        let saved = write(path.to_str().unwrap(), "second", Some(&opened.revision)).unwrap();
        assert_eq!(saved.contents, "second");
        assert_eq!(fs::read_to_string(path).unwrap(), "second");
    }

    #[test]
    fn save_as_to_another_file_does_not_compare_unrelated_revisions() {
        let directory = tempdir().unwrap();
        let original = directory.path().join("original.md");
        let copy = directory.path().join("copy.md");
        fs::write(&original, "original").unwrap();
        let opened = read(original.to_str().unwrap()).unwrap();
        write_from_document(
            copy.to_str().unwrap(),
            "my edit",
            Some(&opened.revision),
            Some(&opened.path),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(copy).unwrap(), "my edit");
        assert_eq!(fs::read_to_string(original).unwrap(), "original");
    }

    #[cfg(unix)]
    #[test]
    fn save_as_through_symlink_still_detects_external_changes() {
        let directory = tempdir().unwrap();
        let original = directory.path().join("original.md");
        let alias = directory.path().join("alias.md");
        fs::write(&original, "original").unwrap();
        std::os::unix::fs::symlink(&original, &alias).unwrap();
        let opened = read(original.to_str().unwrap()).unwrap();
        fs::write(&original, "external edit").unwrap();
        let error = write_from_document(
            alias.to_str().unwrap(),
            "my edit",
            Some(&opened.revision),
            Some(&opened.path),
        )
        .unwrap_err();
        assert!(error.contains("changed on disk"));
        assert_eq!(fs::read_to_string(original).unwrap(), "external edit");
        assert!(fs::symlink_metadata(alias)
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[test]
    fn opens_and_saves_any_text_file() {
        let directory = tempdir().unwrap();
        for name in ["todo.txt", "main.rs", "Makefile", ".gitignore"] {
            let path = directory.path().join(name);
            fs::write(&path, "first").unwrap();
            let opened = read(path.to_str().unwrap()).unwrap();
            assert_eq!(opened.name, name);
            write(path.to_str().unwrap(), "second", Some(&opened.revision)).unwrap();
            assert_eq!(fs::read_to_string(path).unwrap(), "second");
        }
    }

    #[test]
    fn rejects_files_that_are_not_text() {
        let directory = tempdir().unwrap();
        // The name does not matter, only what is inside.
        let path = directory.path().join("picture.txt");
        fs::write(&path, b"PNG\0\0data").unwrap();
        assert!(read(path.to_str().unwrap())
            .unwrap_err()
            .contains("not a text file"));
    }

    #[test]
    fn keeps_the_byte_order_mark_of_a_file() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("windows.txt");
        fs::write(&path, "\u{feff}first").unwrap();
        let opened = read(path.to_str().unwrap()).unwrap();
        assert_eq!(opened.contents, "first");
        let saved = write(path.to_str().unwrap(), "second", Some(&opened.revision)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "\u{feff}second");
        // The new revision has to fit the file, or the next save would fail.
        write(path.to_str().unwrap(), "third", Some(&saved.revision)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "\u{feff}third");
    }

    #[test]
    fn reports_missing_files_without_modifying_anything() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("missing.md");
        assert!(read(path.to_str().unwrap())
            .unwrap_err()
            .contains("not found"));
        assert!(!path.exists());
    }

    #[test]
    fn rejects_non_utf8_notes() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("binary.md");
        fs::write(&path, [0xff, 0xfe, 0xfd]).unwrap();
        assert!(read(path.to_str().unwrap()).unwrap_err().contains("UTF-8"));
    }

    #[test]
    fn refuses_to_overwrite_a_changed_file() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("note.md");
        fs::write(&path, "original").unwrap();
        let opened = read(path.to_str().unwrap()).unwrap();
        fs::write(&path, "changed!").unwrap();
        let error = write(path.to_str().unwrap(), "my edit", Some(&opened.revision)).unwrap_err();
        assert!(error.contains("changed on disk"));
        assert_eq!(fs::read_to_string(path).unwrap(), "changed!");
    }

    #[test]
    fn refuses_to_recreate_a_file_deleted_elsewhere() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("note.md");
        fs::write(&path, "original").unwrap();
        let opened = read(path.to_str().unwrap()).unwrap();
        fs::remove_file(&path).unwrap();
        let error = write(path.to_str().unwrap(), "my edit", Some(&opened.revision)).unwrap_err();
        assert!(error.contains("deleted or moved"));
        assert!(!path.exists());
    }
}
