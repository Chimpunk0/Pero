use crate::document::{atomic_write, Access};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    pub path: String,
    pub name: String,
    opened_at: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Preferences {
    pub theme: String,
    /// Frosted glass, on systems that have it.
    pub transparency: bool,
    view_mode: String,
    pub recent_files: Vec<RecentFile>,
    font_size: u16,
    writing_width: u16,
    /// The folder shown in the sidebar.
    vault_path: Option<String>,
    sidebar_open: bool,
    sidebar_width: u16,
    outline_open: bool,
    auto_save: bool,
    ribbon_open: bool,
    /// Hotkeys the user changed, by command. An empty text means "none".
    hotkeys: BTreeMap<String, String>,
    /// Obsidian vaults the user added by hand.
    added_vaults: Vec<String>,
    /// Notes to bring back at the next launch, in tab order.
    open_files: Vec<String>,
    active_file: Option<String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            transparency: true,
            view_mode: "live".into(),
            recent_files: Vec::new(),
            font_size: 16,
            writing_width: 700,
            vault_path: None,
            sidebar_open: true,
            sidebar_width: 270,
            outline_open: false,
            auto_save: false,
            ribbon_open: false,
            hotkeys: BTreeMap::new(),
            added_vaults: Vec::new(),
            open_files: Vec::new(),
            active_file: None,
        }
    }
}

fn normalized(mut preferences: Preferences) -> Preferences {
    preferences.font_size = preferences.font_size.clamp(12, 24);
    preferences.writing_width = preferences.writing_width.clamp(600, 1100);
    preferences.sidebar_width = preferences.sidebar_width.clamp(200, 480);
    preferences.open_files.truncate(30);
    if !["system", "light", "dark"].contains(&preferences.theme.as_str()) {
        preferences.theme = "system".into();
    }
    if !["source", "live", "split", "preview"].contains(&preferences.view_mode.as_str()) {
        preferences.view_mode = "live".into();
    }
    preferences.recent_files.retain(|file| {
        !file.path.trim().is_empty() && !file.name.trim().is_empty() && file.opened_at.is_finite()
    });
    preferences.recent_files.sort_by(|a, b| {
        b.opened_at
            .partial_cmp(&a.opened_at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut seen_paths = HashSet::new();
    preferences
        .recent_files
        .retain(|file| seen_paths.insert(file.path.clone()));
    preferences.recent_files.truncate(10);
    preferences
}

pub fn load(path: &Path) -> Preferences {
    let Ok(contents) = fs::read_to_string(path) else {
        return Preferences::default();
    };
    serde_json::from_str::<Preferences>(&contents)
        .map(normalized)
        .unwrap_or_default()
}

pub fn save(path: &Path, preferences: Preferences) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create the preferences folder: {error}"))?;
    }
    let json = serde_json::to_vec_pretty(&normalized(preferences))
        .map_err(|error| format!("Could not encode preferences: {error}"))?;
    atomic_write(path, &json, None, Access::Private)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn corrupt_preferences_fall_back_to_defaults() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("preferences.json");
        fs::write(&path, "not json").unwrap();
        let preferences = load(&path);
        assert_eq!(preferences.theme, "system");
        assert_eq!(preferences.view_mode, "live");
    }

    #[test]
    fn old_preferences_keep_theme_and_receive_writing_defaults() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("preferences.json");
        fs::write(
            &path,
            r#"{"theme":"dark","viewMode":"source","recentFiles":[]}"#,
        )
        .unwrap();
        let loaded = load(&path);
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.view_mode, "source");
        assert_eq!(loaded.font_size, 16);
        assert_eq!(loaded.writing_width, 700);
        assert!(loaded.sidebar_open);
        assert!(loaded.transparency);
        assert!(!loaded.auto_save);
        assert!(!loaded.ribbon_open);
        assert!(loaded.hotkeys.is_empty());
    }

    #[test]
    fn preferences_round_trip() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("nested").join("preferences.json");
        let preferences = Preferences {
            font_size: 18,
            writing_width: 900,
            theme: "dark".into(),
            view_mode: "split".into(),
            recent_files: vec![RecentFile {
                path: "/tmp/note.md".into(),
                name: "note.md".into(),
                opened_at: 10.0,
            }],
            vault_path: Some("/notes".into()),
            sidebar_open: false,
            open_files: vec!["/tmp/note.md".into()],
            ribbon_open: true,
            hotkeys: BTreeMap::from([("new".into(), "Mod+J".into())]),
            added_vaults: vec!["/vault".into()],
            ..Preferences::default()
        };
        save(&path, preferences).unwrap();
        let loaded = load(&path);
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.font_size, 18);
        assert_eq!(loaded.writing_width, 900);
        assert_eq!(loaded.recent_files.len(), 1);
        assert_eq!(loaded.vault_path.as_deref(), Some("/notes"));
        assert_eq!(loaded.open_files, ["/tmp/note.md"]);
        assert!(!loaded.sidebar_open);
        assert!(loaded.ribbon_open);
        assert_eq!(loaded.hotkeys["new"], "Mod+J");
        assert_eq!(loaded.added_vaults, ["/vault"]);
    }

    #[test]
    fn duplicate_recent_paths_are_removed_even_when_separated() {
        let preferences = Preferences {
            recent_files: vec![
                RecentFile {
                    path: "/a.md".into(),
                    name: "new a".into(),
                    opened_at: 3.0,
                },
                RecentFile {
                    path: "/b.md".into(),
                    name: "b".into(),
                    opened_at: 2.0,
                },
                RecentFile {
                    path: "/a.md".into(),
                    name: "old a".into(),
                    opened_at: 1.0,
                },
            ],
            ..Preferences::default()
        };
        let normalized = normalized(preferences);
        assert_eq!(normalized.recent_files.len(), 2);
        assert_eq!(normalized.recent_files[0].name, "new a");
    }
}
