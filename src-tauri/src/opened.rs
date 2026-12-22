//! Remembers files handed to Pero from outside the window: double-clicked in
//! Finder, dropped onto the window, or passed on the command line.
//!
//! macOS may deliver a file before the interface has finished loading, so the
//! paths wait here until the interface asks for them.

use serde::Serialize;
use std::{path::PathBuf, sync::Mutex};

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedPath {
    path: String,
    is_folder: bool,
}

#[derive(Default)]
pub struct OpenedPaths(Mutex<Vec<PathBuf>>);

impl OpenedPaths {
    pub fn add(&self, paths: impl IntoIterator<Item = PathBuf>) {
        self.0.lock().unwrap().extend(paths);
    }

    /// Returns the waiting paths and empties the list, so each is opened once.
    pub fn take(&self) -> Vec<OpenedPath> {
        std::mem::take(&mut *self.0.lock().unwrap())
            .into_iter()
            .map(|path| OpenedPath {
                is_folder: path.is_dir(),
                path: path.to_string_lossy().into_owned(),
            })
            .collect()
    }
}

/// Turns `pero note.md` into full paths. Options such as `--flag` are ignored.
pub fn from_arguments(arguments: impl Iterator<Item = String>) -> Vec<PathBuf> {
    arguments
        .filter(|argument| !argument.starts_with('-'))
        .filter_map(|argument| std::path::absolute(argument).ok())
        .filter(|path| path.exists())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_handed_over_once_with_their_type() {
        let folder = tempfile::tempdir().unwrap();
        let note = folder.path().join("note.md");
        std::fs::write(&note, "").unwrap();
        let opened = OpenedPaths::default();
        opened.add([note.clone(), folder.path().to_path_buf()]);
        let taken = opened.take();
        assert_eq!(taken[0].path, note.to_string_lossy());
        assert!(!taken[0].is_folder);
        assert!(taken[1].is_folder);
        assert!(opened.take().is_empty());
    }

    #[test]
    fn arguments_keep_existing_paths_only() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().to_string_lossy().into_owned();
        let arguments = ["--flag".into(), "missing.md".into(), path];
        assert_eq!(
            from_arguments(arguments.into_iter()),
            [folder.path().to_path_buf()]
        );
    }
}
