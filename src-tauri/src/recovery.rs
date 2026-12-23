use crate::document::{atomic_write, Access};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::Path, sync::Mutex};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDraft {
    path: Option<String>,
    name: String,
    content: String,
    saved_content: String,
    revision: Option<String>,
    line_separator: String,
}

impl RecoveryDraft {
    pub fn new(
        path: Option<String>,
        name: String,
        content: String,
        saved_content: String,
        revision: Option<String>,
        line_separator: String,
    ) -> Self {
        Self {
            path,
            name,
            content,
            saved_content,
            revision,
            line_separator,
        }
    }
}

#[derive(Default)]
struct Drafts {
    /// Whether the drafts from last time have been read from the disk.
    loaded: bool,
    by_window: BTreeMap<String, Vec<RecoveryDraft>>,
}

impl Drafts {
    /// Reads the drafts from last time, unless that has already worked. They
    /// belong to the main window, which offers to restore them.
    fn ensure_loaded(&mut self, path: &Path) -> Result<(), String> {
        if !self.loaded {
            let drafts = load(path)?;
            if !drafts.is_empty() {
                self.by_window.insert("main".into(), drafts);
            }
            self.loaded = true;
        }
        Ok(())
    }

    /// Replaces the drafts of one window and returns its previous ones.
    fn replace(&mut self, window: &str, drafts: Vec<RecoveryDraft>) -> Vec<RecoveryDraft> {
        let previous = if drafts.is_empty() {
            self.by_window.remove(window)
        } else {
            self.by_window.insert(window.to_string(), drafts)
        };
        previous.unwrap_or_default()
    }
}

/// Keeps each open window's unsaved drafts separate in memory, and writes them
/// together into `recovery.json` so closing one window never erases another's.
///
/// Both functions hold the lock until they are done with the file. Otherwise
/// two windows saving at once could write in the wrong order, and the older
/// drafts would win.
#[derive(Default)]
pub struct RecoveryStore(Mutex<Drafts>);

impl RecoveryStore {
    /// Returns the drafts from last time, for the main window.
    pub fn load(&self, path: &Path) -> Result<Vec<RecoveryDraft>, String> {
        let mut store = self.0.lock().unwrap();
        store.ensure_loaded(path)?;
        Ok(store.by_window.get("main").cloned().unwrap_or_default())
    }

    /// Replaces the drafts of one window and keeps those of all others.
    pub fn save(
        &self,
        path: &Path,
        window: &str,
        drafts: Vec<RecoveryDraft>,
    ) -> Result<(), String> {
        let mut store = self.0.lock().unwrap();
        // A file that cannot be read may still hold somebody's text, so it is
        // left alone. The main window tells the user about it in `load`.
        if store.ensure_loaded(path).is_err() {
            return Ok(());
        }
        // Most windows have nothing unsaved most of the time.
        if drafts.is_empty() && !store.by_window.contains_key(window) {
            return Ok(());
        }
        let previous = store.replace(window, drafts);
        let all: Vec<_> = store.by_window.values().flatten().cloned().collect();
        let result = save(path, &all);
        if result.is_err() {
            // The file still has the previous drafts. Remember the same, so
            // that the next attempt is not mistaken for "nothing changed".
            store.replace(window, previous);
        }
        result
    }
}

/// Older versions of Pero stored one draft instead of a list. Reading both
/// shapes means an update never hides somebody's unsaved text.
#[derive(Deserialize)]
#[serde(untagged)]
enum StoredDrafts {
    Many(Vec<RecoveryDraft>),
    One(RecoveryDraft),
}

fn load(path: &Path) -> Result<Vec<RecoveryDraft>, String> {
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
fn save(path: &Path, drafts: &[RecoveryDraft]) -> Result<(), String> {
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

    /// The names of all drafts in the file, sorted.
    fn names_on_disk(path: &Path) -> Vec<String> {
        let mut names: Vec<_> = load(path).unwrap().into_iter().map(|d| d.name).collect();
        names.sort();
        names
    }

    #[test]
    fn clearing_one_windows_drafts_keeps_another_windows_drafts() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        let store = RecoveryStore::default();
        store.save(&path, "main", vec![draft("a.md", "")]).unwrap();
        store
            .save(&path, "window-1", vec![draft("b.md", "")])
            .unwrap();
        assert_eq!(names_on_disk(&path), ["a.md", "b.md"]);

        store.save(&path, "window-1", Vec::new()).unwrap();
        assert_eq!(names_on_disk(&path), ["a.md"]);

        // The file goes away together with the last draft.
        store.save(&path, "main", Vec::new()).unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn another_window_does_not_erase_drafts_waiting_to_be_restored() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        save(&path, &[draft("last-time.md", "unsaved")]).unwrap();

        let store = RecoveryStore::default();
        assert_eq!(store.load(&path).unwrap().len(), 1);
        store.save(&path, "window-1", Vec::new()).unwrap();
        assert_eq!(names_on_disk(&path), ["last-time.md"]);

        store
            .save(&path, "window-1", vec![draft("new.md", "")])
            .unwrap();
        assert_eq!(names_on_disk(&path), ["last-time.md", "new.md"]);

        // "Discard" in the main window only removes what it was offered.
        store.save(&path, "main", Vec::new()).unwrap();
        assert_eq!(names_on_disk(&path), ["new.md"]);
    }

    #[test]
    fn a_window_that_saves_before_the_main_window_loads_erases_nothing() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        save(&path, &[draft("last-time.md", "unsaved")]).unwrap();

        let store = RecoveryStore::default();
        store
            .save(&path, "window-1", vec![draft("new.md", "")])
            .unwrap();
        assert_eq!(names_on_disk(&path), ["last-time.md", "new.md"]);

        // The main window is only offered the drafts from last time.
        let offered = store.load(&path).unwrap();
        assert_eq!(offered.len(), 1);
        assert_eq!(offered[0].name, "last-time.md");
    }

    #[test]
    fn saving_never_touches_a_damaged_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        fs::write(&path, "damaged").unwrap();

        let store = RecoveryStore::default();
        assert!(store.load(&path).is_err());
        store.save(&path, "window-1", Vec::new()).unwrap();
        store
            .save(&path, "window-1", vec![draft("new.md", "")])
            .unwrap();
        store.save(&path, "main", Vec::new()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "damaged");
    }

    #[test]
    fn nothing_is_written_when_there_was_and_is_no_draft() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        let store = RecoveryStore::default();
        store.load(&path).unwrap();
        // Any write or delete would change this file.
        fs::write(&path, "untouched").unwrap();
        store.save(&path, "window-1", Vec::new()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "untouched");
    }

    #[test]
    fn a_failed_save_can_be_tried_again() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        let store = RecoveryStore::default();
        store.save(&path, "main", vec![draft("a.md", "")]).unwrap();

        // A folder in place of the file makes removing it fail.
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(store.save(&path, "main", Vec::new()).is_err());
        assert!(store.save(&path, "main", Vec::new()).is_err());

        fs::remove_dir(&path).unwrap();
        fs::write(&path, "[]").unwrap();
        store.save(&path, "main", Vec::new()).unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn windows_saving_at_the_same_time_do_not_lose_the_newest_drafts() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recovery.json");
        let store = RecoveryStore::default();
        // The threads may borrow `store` and `path`, because the scope waits
        // for all of them to finish.
        std::thread::scope(|scope| {
            for window in ["main", "window-1", "window-2", "window-3"] {
                let (store, path) = (&store, &path);
                scope.spawn(move || {
                    for version in 1..=20 {
                        let newest = draft(window, &version.to_string());
                        store.save(path, window, vec![newest]).unwrap();
                    }
                });
            }
        });
        let drafts = load(&path).unwrap();
        assert_eq!(drafts.len(), 4);
        assert!(drafts.iter().all(|draft| draft.content == "20"));
    }
}
