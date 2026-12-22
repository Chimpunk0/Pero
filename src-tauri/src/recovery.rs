use crate::document::{atomic_write, Access};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDraft {
    path: Option<String>,
    name: String,
    content: String,
    saved_content: String,
    revision: Option<String>,
    line_separator: String,
}

/// Older versions of Pero stored one draft instead of a list. Reading both
/// shapes means an update never hides somebody's unsaved text.
#[derive(Deserialize)]
#[serde(untagged)]
enum StoredDrafts {
    Many(Vec<RecoveryDraft>),
    One(RecoveryDraft),
}

pub fn load(path: &Path) -> Result<Vec<RecoveryDraft>, String> {
    match fs::read(path) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(StoredDrafts::Many(drafts)) => Ok(drafts),
            Ok(StoredDrafts::One(draft)) => Ok(vec![draft]),
            Err(_) => Err(
                "The recovery draft is damaged. Its file has been kept for manual recovery.".into(),
            ),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("Could not read the recovery draft: {error}")),
    }
}

/// Replaces all stored drafts. An empty list removes the recovery file.
pub fn save(path: &Path, drafts: &[RecoveryDraft]) -> Result<(), String> {
    if drafts.is_empty() {
        return match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("Could not remove the recovery draft: {error}")),
        };
    }
    if drafts
        .iter()
        .any(|draft| !["\n", "\r\n", "\r"].contains(&draft.line_separator.as_str()))
    {
        return Err("Invalid recovery line separator.".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let bytes = serde_json::to_vec(drafts).map_err(|error| error.to_string())?;
    atomic_write(path, &bytes, None, Access::Private)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(name: &str, content: &str) -> RecoveryDraft {
        RecoveryDraft {
            path: None,
            name: name.into(),
            content: content.into(),
            saved_content: String::new(),
            revision: None,
            line_separator: "\n".into(),
        }
    }

    #[test]
    fn keeps_a_draft_for_every_unsaved_tab() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        save(&path, &[draft("a.md", "first"), draft("b.md", "second")]).unwrap();
        let contents: Vec<_> = load(&path)
            .unwrap()
            .into_iter()
            .map(|draft| draft.content)
            .collect();
        assert_eq!(contents, ["first", "second"]);
    }

    #[test]
    fn reads_the_single_draft_written_by_older_versions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        fs::write(&path, serde_json::to_vec(&draft("a.md", "old")).unwrap()).unwrap();
        let drafts = load(&path).unwrap();
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].content, "old");
    }

    #[test]
    fn draft_survives_restart_and_can_be_discarded_without_touching_note() {
        let directory = tempfile::tempdir().unwrap();
        let note = directory.path().join("note.md");
        let path = directory.path().join("recovery.json");
        fs::write(&note, "original").unwrap();
        let draft = RecoveryDraft {
            path: Some(note.to_string_lossy().into_owned()),
            name: "note.md".into(),
            content: "unsaved changes".into(),
            saved_content: "original".into(),
            revision: Some("old revision".into()),
            line_separator: "\r\n".into(),
        };
        save(&path, &[draft]).unwrap();
        let restored = load(&path).unwrap().remove(0);
        assert_eq!(restored.content, "unsaved changes");
        assert_eq!(restored.revision.as_deref(), Some("old revision"));
        assert_eq!(restored.line_separator, "\r\n");
        save(&path, &[]).unwrap();
        assert!(load(&path).unwrap().is_empty());
        assert_eq!(fs::read_to_string(note).unwrap(), "original");
    }

    #[test]
    fn damaged_draft_is_reported_and_preserved() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        fs::write(&path, "damaged").unwrap();
        assert!(load(&path).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "damaged");
    }
}
