use crate::document::{atomic_write, Access};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
    sync::Mutex,
};

/// Keeps two windows from overwriting each other when they save at once.
static SAVE_LOCK: Mutex<()> = Mutex::new(());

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
    /// Opens files from the file manager in a new tab of an existing window.
    pub open_in_new_tab: bool,
    /// How Ctrl+Tab moves between open tabs ("recent" or "order").
    tab_cycling: String,
    /// Default document style for Typst PDF preview and export.
    pdf_style: String,
    /// Default paper size for Typst PDF preview and export ("a4" or "us-letter").
    pdf_paper: String,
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
            open_in_new_tab: true,
            tab_cycling: "recent".into(),
            pdf_style: "academic".into(),
            pdf_paper: "a4".into(),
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
    if !["source", "live", "split", "preview", "pdf"].contains(&preferences.view_mode.as_str()) {
        preferences.view_mode = "live".into();
    }
    if !["recent", "order"].contains(&preferences.tab_cycling.as_str()) {
        preferences.tab_cycling = "recent".into();
    }
    if !["academic", "report", "clean"].contains(&preferences.pdf_style.as_str()) {
        preferences.pdf_style = "academic".into();
    }
    if !["a4", "us-letter"].contains(&preferences.pdf_paper.as_str()) {
        preferences.pdf_paper = "a4".into();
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

/// Reads every setting on its own. If one has the wrong type, only that one
/// goes back to its default, and the user keeps all the others.
fn parse(contents: &str) -> Preferences {
    let Ok(Value::Object(mut settings)) = serde_json::from_str(contents) else {
        return Preferences::default();
    };
    settings.retain(|name, value| {
        // Settings that are missing get their default, so an object with just
        // this one can only fail because of its value.
        let alone = Map::from_iter([(name.clone(), value.clone())]);
        serde_json::from_value::<Preferences>(Value::Object(alone)).is_ok()
    });
    serde_json::from_value(Value::Object(settings)).unwrap_or_default()
}

pub fn load(path: &Path) -> Preferences {
    fs::read_to_string(path)
        .map(|contents| normalized(parse(&contents)))
        .unwrap_or_default()
}

/// Saves preferences and returns the normalized copy. Secondary windows keep
/// the main window's saved session (`open_files`, `active_file`, `vault_path`)
/// intact while still sharing settings and recent files.
///
/// The recent files are taken as they are. Every window already knows the full
/// list, and adding the stored ones again would undo "Clear Recent Notes".
pub fn save_for_window(
    path: &Path,
    mut preferences: Preferences,
    is_main: bool,
) -> Result<Preferences, String> {
    let _guard = SAVE_LOCK.lock().unwrap();
    if !is_main {
        let existing = load(path);
        preferences.vault_path = existing.vault_path;
        preferences.open_files = existing.open_files;
        preferences.active_file = existing.active_file;
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create the preferences folder: {error}"))?;
    }
    let normalized = normalized(preferences);
    let json = serde_json::to_vec_pretty(&normalized)
        .map_err(|error| format!("Could not encode preferences: {error}"))?;
    atomic_write(path, &json, None, Access::Private)?;
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn save(path: &Path, preferences: Preferences) -> Result<(), String> {
        save_for_window(path, preferences, true).map(|_| ())
    }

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
    fn one_wrong_setting_does_not_reset_the_others() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("preferences.json");
        fs::write(
            &path,
            r#"{
                "theme": "dark",
                "fontSize": "large",
                "sidebarOpen": null,
                "sidebarWidth": 300,
                "recentFiles": [{"path": "/a.md", "name": "a.md", "openedAt": 1}],
                "hotkeys": {"new": "Mod+J"},
                "addedVaults": ["/vault"],
                "fromANewerVersion": true
            }"#,
        )
        .unwrap();
        let loaded = load(&path);
        // The two wrong ones have their defaults.
        assert_eq!(loaded.font_size, 16);
        assert!(loaded.sidebar_open);
        // Everything else is still there.
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.sidebar_width, 300);
        assert_eq!(loaded.recent_files.len(), 1);
        assert_eq!(loaded.hotkeys["new"], "Mod+J");
        assert_eq!(loaded.added_vaults, ["/vault"]);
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
        assert!(loaded.open_in_new_tab);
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

    #[test]
    fn secondary_window_saves_settings_without_overwriting_main_session() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("preferences.json");
        save(
            &path,
            Preferences {
                theme: "light".into(),
                open_in_new_tab: true,
                vault_path: Some("/vault".into()),
                open_files: vec!["/vault/a.md".into(), "/vault/b.md".into()],
                active_file: Some("/vault/b.md".into()),
                ..Preferences::default()
            },
        )
        .unwrap();

        let saved = save_for_window(
            &path,
            Preferences {
                theme: "dark".into(),
                open_in_new_tab: false,
                vault_path: None,
                open_files: vec!["/other.md".into()],
                active_file: Some("/other.md".into()),
                ..Preferences::default()
            },
            false,
        )
        .unwrap();

        assert_eq!(saved.theme, "dark");
        assert!(!saved.open_in_new_tab);
        assert_eq!(saved.vault_path.as_deref(), Some("/vault"));
        assert_eq!(saved.open_files, ["/vault/a.md", "/vault/b.md"]);
        assert_eq!(saved.active_file.as_deref(), Some("/vault/b.md"));
    }

    #[test]
    fn secondary_window_can_clear_the_recent_files() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("preferences.json");
        save(
            &path,
            Preferences {
                recent_files: vec![RecentFile {
                    path: "/a.md".into(),
                    name: "a.md".into(),
                    opened_at: 1.0,
                }],
                ..Preferences::default()
            },
        )
        .unwrap();

        let saved = save_for_window(&path, Preferences::default(), false).unwrap();
        assert!(saved.recent_files.is_empty());
        assert!(load(&path).recent_files.is_empty());
    }
}
