//! Remembers files and tabs handed to each Pero window: double-clicked in the
//! file manager, dropped onto a window, passed on the command line, or moved
//! out of another window.
//!
//! A window may receive files before its interface has finished loading, so
//! everything waits here under the window's label until it asks for them.

use crate::recovery::RecoveryDraft;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedPath {
    path: String,
    is_folder: bool,
}

/// A tab moved out of another window, including any unsaved edits.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferredTab {
    pub path: Option<String>,
    pub name: String,
    pub named: bool,
    pub content: String,
    pub saved_content: String,
    pub revision: Option<String>,
    pub line_separator: String,
    pub folder: Option<String>,
}

impl TransferredTab {
    /// Returns a recovery draft when the moved tab has unsaved text.
    pub fn to_recovery_draft(&self) -> Option<RecoveryDraft> {
        (self.content != self.saved_content).then(|| {
            RecoveryDraft::new(
                self.path.clone(),
                self.name.clone(),
                self.content.clone(),
                self.saved_content.clone(),
                self.revision.clone(),
                self.line_separator.clone(),
            )
        })
    }
}

/// Initial state handed to a newly created secondary window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowHandoff {
    pub tab: Option<TransferredTab>,
    pub vault_path: Option<String>,
}

#[derive(Default)]
struct Inbox {
    paths: HashMap<String, Vec<PathBuf>>,
    handoffs: HashMap<String, WindowHandoff>,
}

#[derive(Default)]
pub struct OpenedPaths(Mutex<Inbox>);

impl OpenedPaths {
    pub fn add_for(&self, label: &str, paths: impl IntoIterator<Item = PathBuf>) {
        self.0
            .lock()
            .unwrap()
            .paths
            .entry(label.to_string())
            .or_default()
            .extend(paths);
    }

    /// Returns the waiting paths for `label` without removing them.
    pub fn paths_for(&self, label: &str) -> Vec<PathBuf> {
        self.0
            .lock()
            .unwrap()
            .paths
            .get(label)
            .cloned()
            .unwrap_or_default()
    }

    /// Returns the waiting paths for `label` and empties its list, so each is
    /// opened once.
    pub fn take_for(&self, label: &str) -> Vec<OpenedPath> {
        self.0
            .lock()
            .unwrap()
            .paths
            .remove(label)
            .unwrap_or_default()
            .into_iter()
            .map(|path| OpenedPath {
                is_folder: path.is_dir(),
                path: path.to_string_lossy().into_owned(),
            })
            .collect()
    }

    pub fn set_handoff(&self, label: &str, handoff: WindowHandoff) {
        self.0
            .lock()
            .unwrap()
            .handoffs
            .insert(label.to_string(), handoff);
    }

    pub fn take_handoff(&self, label: &str) -> Option<WindowHandoff> {
        self.0.lock().unwrap().handoffs.remove(label)
    }

    pub fn remove_window(&self, label: &str) {
        let mut inbox = self.0.lock().unwrap();
        inbox.paths.remove(label);
        inbox.handoffs.remove(label);
    }
}

/// Turns `pero note.md` into full paths relative to `cwd`. Options such as
/// `--flag` are ignored.
pub fn from_arguments_in(arguments: impl Iterator<Item = String>, cwd: &Path) -> Vec<PathBuf> {
    arguments
        .filter(|argument| !argument.starts_with('-'))
        .filter_map(|argument| {
            let path = PathBuf::from(argument);
            let full = if path.is_absolute() {
                path
            } else {
                cwd.join(path)
            };
            std::path::absolute(full).ok()
        })
        .filter(|path| path.exists())
        .collect()
}

/// Turns `pero note.md` into full paths using the current working directory.
pub fn from_arguments(arguments: impl Iterator<Item = String>) -> Vec<PathBuf> {
    match std::env::current_dir() {
        Ok(cwd) => from_arguments_in(arguments, &cwd),
        Err(_) => arguments
            .filter(|argument| !argument.starts_with('-'))
            .filter_map(|argument| std::path::absolute(argument).ok())
            .filter(|path| path.exists())
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_handed_over_once_per_window_with_their_type() {
        let folder = tempfile::tempdir().unwrap();
        let note = folder.path().join("note.md");
        std::fs::write(&note, "").unwrap();
        let opened = OpenedPaths::default();
        opened.add_for("main", [note.clone(), folder.path().to_path_buf()]);
        assert_eq!(
            opened.paths_for("main"),
            [note.clone(), folder.path().to_path_buf()]
        );
        assert!(opened.take_for("window-1").is_empty());
        let taken = opened.take_for("main");
        assert_eq!(taken[0].path, note.to_string_lossy());
        assert!(!taken[0].is_folder);
        assert!(taken[1].is_folder);
        assert!(opened.take_for("main").is_empty());
    }

    #[test]
    fn handoff_is_delivered_once_to_its_target_window() {
        let opened = OpenedPaths::default();
        let tab = TransferredTab {
            path: None,
            name: "Draft.md".into(),
            named: true,
            content: "hello".into(),
            saved_content: String::new(),
            revision: None,
            line_separator: "\n".into(),
            folder: None,
        };
        assert!(tab.to_recovery_draft().is_some());
        opened.set_handoff(
            "window-1",
            WindowHandoff {
                tab: Some(tab.clone()),
                vault_path: Some("/vault".into()),
            },
        );
        assert!(opened.take_handoff("main").is_none());
        let received = opened.take_handoff("window-1").unwrap();
        assert_eq!(received.tab, Some(tab));
        assert_eq!(received.vault_path.as_deref(), Some("/vault"));
        assert!(opened.take_handoff("window-1").is_none());
    }

    #[test]
    fn arguments_resolve_relative_paths_against_given_directory() {
        let folder = tempfile::tempdir().unwrap();
        let note = folder.path().join("note.md");
        std::fs::write(&note, "").unwrap();
        let arguments = ["--flag".into(), "missing.md".into(), "note.md".into()];
        assert_eq!(
            from_arguments_in(arguments.into_iter(), folder.path()),
            [note]
        );
    }
}
