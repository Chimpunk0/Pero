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
        .is_some_and(|value| {
            MARKDOWN_EXTENSIONS
                .iter()
                .any(|known| value.eq_ignore_ascii_case(known))
        })
}

/// Some Windows programs start text files with this invisible mark.
const BYTE_ORDER_MARK: &[u8] = "\u{feff}".as_bytes();

fn starts_with_mark(path: &Path) -> bool {
    let mut start = [0; BYTE_ORDER_MARK.len()];
    fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut start))
        .is_ok_and(|_| start == BYTE_ORDER_MARK)
}

/// A fingerprint of the contents. It changes as soon as a single byte does.
fn revision_for_bytes(contents: &[u8]) -> String {
    // `write!` needs this to add to a `String`. It is imported only here,
    // because the rest of this file uses the `Write` for files.
    use std::fmt::Write;

    // 32 bytes, each written as two characters.
    let mut revision = String::with_capacity(64);
    for byte in Sha256::digest(contents) {
        write!(revision, "{byte:02x}").expect("adding to a String cannot fail");
    }
    revision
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

/// Saving replaces the old file with a new one. This gives the new file what
/// belongs to the old one: its permissions, its creation date (Obsidian sorts
/// by it), and extra details such as Finder tags.
fn keep_details(old: &Path, new: &NamedTempFile) -> std::io::Result<()> {
    let metadata = fs::metadata(old)?;
    #[cfg(unix)]
    for name in xattr::list(old)? {
        // macOS manages some of these itself and does not let apps set them.
        if let Ok(Some(value)) = xattr::get(old, &name) {
            let _ = xattr::set(new.path(), &name, &value);
        }
    }
    #[cfg(target_os = "macos")]
    if let Ok(created) = metadata.created() {
        use std::os::macos::fs::FileTimesExt;
        let times = fs::FileTimes::new().set_created(created);
        let _ = new.as_file().set_times(times);
    }
    // Last, because a file without write permission allows no other changes.
    new.as_file().set_permissions(metadata.permissions())
}

/// Replacing a file only needs permission for its folder. Without this check,
/// a file marked as read-only would be overwritten anyway.
fn ensure_writable(path: &Path) -> Result<(), String> {
    match fs::OpenOptions::new().write(true).open(path) {
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => Err(
            "This file is read-only or locked. Your text was not written. Use Save As to choose a new location."
                .into(),
        ),
        // Any other problem is reported by the steps that follow.
        _ => Ok(()),
    }
}

/// Who may read a file that Pero creates. Existing files keep their setting.
#[derive(Clone, Copy, PartialEq)]
pub enum Access {
    /// The usual setting of the system, as for files made by other apps.
    Normal,
    /// Only the user, for Pero's own files with unsaved text and settings.
    Private,
}

fn temporary_file(folder: &Path, access: Access) -> std::io::Result<NamedTempFile> {
    #[cfg(unix)]
    if access == Access::Normal {
        use std::os::unix::fs::PermissionsExt;
        // The system removes what the user's own settings do not allow.
        return tempfile::Builder::new()
            .permissions(fs::Permissions::from_mode(0o666))
            .tempfile_in(folder);
    }
    // On Windows, the folder decides who may read a new file.
    #[cfg(not(unix))]
    let _ = access;
    tempfile::Builder::new().tempfile_in(folder)
}

/// Writes to a temporary file first, so a crash never leaves half a file.
pub fn atomic_write(
    path: &Path,
    contents: &[u8],
    expected_revision: Option<&str>,
    access: Access,
) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.exists() {
        return Err("The destination folder does not exist.".into());
    }

    ensure_writable(path)?;

    let mut temporary = temporary_file(parent, access)
        .map_err(|error| format!("Could not create a safe temporary file: {error}"))?;
    temporary
        .write_all(contents)
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|error| format!("Could not write the file safely: {error}"))?;
    if path.exists() {
        keep_details(path, &temporary)
            .map_err(|error| format!("Could not preserve the file's details: {error}"))?;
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
    let path = PathBuf::from(path);

    ensure_revision_matches(&path, expected_revision)?;

    // `read` hides the mark from the editor. Put it back if the file had one.
    let mut bytes = Vec::new();
    if starts_with_mark(&path) {
        bytes.extend_from_slice(BYTE_ORDER_MARK);
    }
    bytes.extend_from_slice(contents.as_bytes());
    // The same limit as in `read`, so every saved file can be opened again.
    if bytes.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err("This note is larger than Pero's 16 MB safety limit.".into());
    }

    atomic_write(&path, &bytes, expected_revision, Access::Normal)?;
    document_from_path(&path, contents.to_string(), revision_for_bytes(&bytes))
}

fn trash_with(
    path: &Path,
    expected_revision: Option<&str>,
    mover: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "The file was not found. It may have already been moved or deleted.".to_string()
        } else {
            format!("Could not inspect the file: {error}")
        }
    })?;
    if metadata.is_dir()
        || (metadata.file_type().is_symlink()
            && fs::metadata(path).is_ok_and(|target| target.is_dir()))
    {
        return Err("Pero only deletes individual files, not folders.".into());
    }
    if !metadata.file_type().is_symlink() {
        if let Some(expected) = expected_revision {
            let current = fs::read(path)
                .map_err(|error| format!("Could not verify the current file: {error}"))?;
            if revision_for_bytes(&current) != expected {
                return Err(
                    "The file changed on disk after you opened it. It was not moved to the Trash."
                        .into(),
                );
            }
        }
    }
    mover(path)
}

/// Moves a single file (never a folder) to the system Trash.
pub fn trash_file(path: &str, expected_revision: Option<&str>) -> Result<(), String> {
    trash_with(Path::new(path), expected_revision, |target| {
        #[cfg(target_os = "macos")]
        let context = {
            use trash::macos::{DeleteMethod, TrashContextExtMacos};
            let mut context = trash::TrashContext::default();
            context.set_delete_method(DeleteMethod::NsFileManager);
            context
        };
        #[cfg(not(target_os = "macos"))]
        let context = trash::TrashContext::default();
        context
            .delete(target)
            .map_err(|error| format!("Could not move the file to the Trash: {error}"))
    })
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
    fn a_revision_is_the_sha_256_of_the_contents() {
        assert_eq!(
            revision_for_bytes(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn markdown_extensions_ignore_upper_and_lower_case() {
        assert!(is_markdown(Path::new("README.MD")));
        assert!(is_markdown(Path::new("note.Markdown")));
        assert!(!is_markdown(Path::new("note.txt")));
        assert!(!is_markdown(Path::new("md")));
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

    #[cfg(target_os = "macos")]
    #[test]
    fn saving_keeps_the_creation_date_and_finder_tags() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("note.md");
        fs::write(&path, "first").unwrap();
        let tags = "com.apple.metadata:_kMDItemUserTags";
        xattr::set(&path, tags, b"red").unwrap();
        let created = fs::metadata(&path).unwrap().created().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));

        write(path.to_str().unwrap(), "second", None).unwrap();
        let metadata = fs::metadata(&path).unwrap();
        assert_eq!(metadata.created().unwrap(), created);
        assert!(metadata.modified().unwrap() > created);
        assert_eq!(xattr::get(&path, tags).unwrap().unwrap(), b"red");
    }

    #[cfg(unix)]
    #[test]
    fn new_notes_get_the_usual_permissions_and_recovery_stays_private() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempdir().unwrap();
        let mode = |name: &str| {
            let metadata = fs::metadata(directory.path().join(name)).unwrap();
            metadata.permissions().mode() & 0o777
        };
        fs::write(directory.path().join("other-app.md"), "").unwrap();
        write(directory.path().join("note.md").to_str().unwrap(), "", None).unwrap();
        assert_eq!(mode("note.md"), mode("other-app.md"));

        let recovery = directory.path().join("recovery.json");
        atomic_write(&recovery, b"[]", None, Access::Private).unwrap();
        assert_eq!(mode("recovery.json"), 0o600);
    }

    #[test]
    fn read_only_files_are_not_overwritten() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("note.md");
        fs::write(&path, "original").unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions).unwrap();
        let error = write(path.to_str().unwrap(), "my edit", None).unwrap_err();
        assert!(error.contains("read-only"));
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
    }

    #[test]
    fn the_size_limit_includes_the_byte_order_mark() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("note.txt");
        fs::write(&path, "\u{feff}small").unwrap();
        let largest = "a".repeat(MAX_DOCUMENT_BYTES as usize);
        let error = write(path.to_str().unwrap(), &largest, None).unwrap_err();
        assert!(error.contains("16 MB"));
        assert_eq!(fs::read_to_string(path).unwrap(), "\u{feff}small");
    }

    #[test]
    fn trash_refuses_folders_missing_files_and_stale_revisions() {
        let directory = tempdir().unwrap();
        let subfolder = directory.path().join("notes");
        fs::create_dir(&subfolder).unwrap();
        assert!(trash_with(&subfolder, None, |_| Ok(()))
            .unwrap_err()
            .contains("not folders"));

        let missing = directory.path().join("missing.md");
        assert!(trash_with(&missing, None, |_| Ok(()))
            .unwrap_err()
            .contains("not found"));

        let note = directory.path().join("note.md");
        fs::write(&note, "original").unwrap();
        let opened = read(note.to_str().unwrap()).unwrap();
        fs::write(&note, "changed outside").unwrap();
        assert!(trash_with(&note, Some(&opened.revision), |_| Ok(()))
            .unwrap_err()
            .contains("changed on disk"));

        let latest = read(note.to_str().unwrap()).unwrap();
        let mut trashed = None;
        trash_with(&note, Some(&latest.revision), |target| {
            trashed = Some(target.to_path_buf());
            Ok(())
        })
        .unwrap();
        assert_eq!(trashed.as_deref(), Some(note.as_path()));
    }

    #[cfg(unix)]
    #[test]
    fn trash_targets_symlink_instead_of_its_target_and_rejects_dir_links() {
        let directory = tempdir().unwrap();
        let original = directory.path().join("original.md");
        fs::write(&original, "keep me").unwrap();
        let file_link = directory.path().join("alias.md");
        std::os::unix::fs::symlink(&original, &file_link).unwrap();

        let mut trashed = None;
        trash_with(&file_link, None, |target| {
            trashed = Some(target.to_path_buf());
            Ok(())
        })
        .unwrap();
        assert_eq!(trashed.as_deref(), Some(file_link.as_path()));

        let subfolder = directory.path().join("folder");
        fs::create_dir(&subfolder).unwrap();
        let dir_link = directory.path().join("folder-link");
        std::os::unix::fs::symlink(&subfolder, &dir_link).unwrap();
        assert!(trash_with(&dir_link, None, |_| Ok(()))
            .unwrap_err()
            .contains("not folders"));
    }
}
