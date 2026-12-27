use crate::preferences::RecentFile;
use std::collections::HashMap;
use tauri::{
    menu::{
        CheckMenuItem, CheckMenuItemBuilder, IsMenuItem, MenuBuilder, MenuItem, MenuItemBuilder,
        PredefinedMenuItem, Submenu, SubmenuBuilder,
    },
    AppHandle, Wry,
};

/// What the interface tells the menu. Hotkeys are only listed in
/// `src/lib/shortcuts.ts` and in the user's settings, never here.
#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MenuState {
    pub mode: String,
    pub ribbon_open: bool,
    /// True while a dialog or a file operation has to finish first.
    pub blocked: bool,
    /// Commands that make no sense right now.
    pub disabled: Vec<String>,
    /// Hotkeys by command, such as "new" and "CmdOrCtrl+N".
    pub hotkeys: HashMap<String, String>,
}

impl MenuState {
    fn allows(&self, id: &str) -> bool {
        !self.blocked && !self.disabled.iter().any(|other| other == id)
    }
}

// Only duplicate filenames need a path. Keep names readable in normal use.
fn recent_label(file: &RecentFile, files: &[RecentFile]) -> String {
    if files.iter().filter(|other| other.name == file.name).count() > 1 {
        let parent = std::path::Path::new(&file.path)
            .parent()
            .unwrap_or_else(|| std::path::Path::new(""));
        format!("{} — {}", file.name, parent.display())
    } else {
        file.name.clone()
    }
}

/// Tries to build an entry with its hotkey. The menu does not know every key
/// there is, and an entry without a hotkey is better than no menu at all.
fn with_hotkey<T>(
    state: &MenuState,
    id: &str,
    build: impl Fn(Option<&String>) -> tauri::Result<T>,
) -> tauri::Result<T> {
    build(state.hotkeys.get(id)).or_else(|_| build(None))
}

/// An entry that runs a command. The id is the one used in `App.tsx`.
fn entry(
    app: &AppHandle,
    state: &MenuState,
    id: &str,
    label: &str,
) -> tauri::Result<MenuItem<Wry>> {
    with_hotkey(state, id, |hotkey| {
        let mut item = MenuItemBuilder::with_id(id, label).enabled(state.allows(id));
        if let Some(hotkey) = hotkey {
            item = item.accelerator(hotkey);
        }
        item.build(app)
    })
}

/// An entry with a check mark in front of it.
fn check_entry(
    app: &AppHandle,
    state: &MenuState,
    id: &str,
    label: &str,
    checked: bool,
) -> tauri::Result<CheckMenuItem<Wry>> {
    with_hotkey(state, id, |hotkey| {
        let mut item = CheckMenuItemBuilder::with_id(id, label)
            .enabled(state.allows(id))
            .checked(checked);
        if let Some(hotkey) = hotkey {
            item = item.accelerator(hotkey);
        }
        item.build(app)
    })
}

fn recent_menu(
    app: &AppHandle,
    state: &MenuState,
    files: &[RecentFile],
) -> tauri::Result<Submenu<Wry>> {
    let mut menu = SubmenuBuilder::new(app, "Open Recent");
    if files.is_empty() {
        let empty = MenuItemBuilder::new("No recent notes").enabled(false);
        menu = menu.item(&empty.build(app)?);
    }
    for file in files {
        let id = format!("recent:{}", file.path);
        menu = menu.item(&entry(app, state, &id, &recent_label(file, files))?);
    }
    let clear = MenuItemBuilder::with_id("clear-recent", "Clear Recent Notes")
        .enabled(!state.blocked && !files.is_empty())
        .build(app)?;
    menu.separator().item(&clear).build()
}

pub fn install(
    app: &AppHandle,
    recent_files: &[RecentFile],
    state: &MenuState,
) -> tauri::Result<()> {
    // Only macOS uses a menu bar. Windows and Linux put commands in the
    // command palette and the three-dots menu instead.
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let item = |id: &str, label: &str| entry(app, state, id, label);
    let check = |id: &str, label: &str, checked: bool| check_entry(app, state, id, label, checked);
    let separator = || PredefinedMenuItem::separator(app);

    // These two are fixed, because every app uses them.
    let quit = MenuItemBuilder::with_id("quit", "Quit Pero")
        .enabled(!state.blocked)
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let close_window = MenuItemBuilder::with_id("close", "Close Window")
        .enabled(!state.blocked)
        .accelerator("CmdOrCtrl+Shift+W")
        .build(app)?;

    let file = submenu(
        app,
        "File",
        &[
            &item("new", "New Note")?,
            &item("new-tab", "New Tab")?,
            &item("new-window", "New Window")?,
            &item("switcher", "Quick Switcher…")?,
            &item("open", "Open File…")?,
            &item("open-folder", "Open Folder…")?,
            &recent_menu(app, state, recent_files)?,
            &separator()?,
            &item("name-note", "Name Note")?,
            &item("save", "Save")?,
            &item("save-as", "Save As…")?,
            &item("export-pdf", "Export as PDF…")?,
            &separator()?,
            &item("open-in-obsidian", "Open in Obsidian")?,
            &separator()?,
            &item("close-tab", "Close Tab")?,
            &item("reopen-tab", "Reopen Closed Tab")?,
            &close_window,
        ],
    )?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&item("find", "Find…")?)
        .item(&item("replace", "Find and Replace…")?)
        .item(&item("search", "Search in Folder…")?)
        .build()?;
    let format = submenu(
        app,
        "Format",
        &[
            &item("bold", "Bold")?,
            &item("italic", "Italic")?,
            &item("link", "Link")?,
            &item("toggle-task", "Checkbox")?,
            &separator()?,
            &item("insert-table", "Insert Table")?,
            &item("insert-page-break", "Insert Page Break")?,
        ],
    )?;
    let view = submenu(
        app,
        "View",
        &[
            &item("palette", "Command Palette…")?,
            &separator()?,
            &check("mode:source", "Source", state.mode == "source")?,
            &check("mode:live", "Live", state.mode == "live")?,
            &check("mode:split", "Split", state.mode == "split")?,
            &check("mode:preview", "Preview", state.mode == "preview")?,
            &check("mode:pdf", "Pages", state.mode == "pdf")?,
            &item("toggle-reading", "Toggle Reading View")?,
            &separator()?,
            &item("toggle-sidebar", "Toggle Sidebar")?,
            &item("toggle-outline", "Toggle Outline")?,
            &check("toggle-ribbon", "Show Ribbon", state.ribbon_open)?,
            &separator()?,
            &item("back", "Back")?,
            &item("forward", "Forward")?,
            &separator()?,
            &item("settings", "Settings…")?,
        ],
    )?;
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .build()?;

    // The first menu of every Mac app carries the name of the app.
    let application = SubmenuBuilder::new(app, "Pero")
        .about(None)
        .separator()
        .item(&item("settings", "Settings…")?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&application, &file, &edit, &format, &view, &window])
        .build()?;
    app.set_menu(menu)?;
    Ok(())
}

fn submenu(
    app: &AppHandle,
    title: &str,
    items: &[&dyn IsMenuItem<Wry>],
) -> tauri::Result<Submenu<Wry>> {
    SubmenuBuilder::new(app, title).items(items).build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_names_only_include_paths_when_ambiguous() {
        let files: Vec<RecentFile> = serde_json::from_value(serde_json::json!([
            {"path": "/work/note.md", "name": "note.md", "openedAt": 3},
            {"path": "/home/note.md", "name": "note.md", "openedAt": 2},
            {"path": "/work/todo.md", "name": "todo.md", "openedAt": 1}
        ]))
        .unwrap();
        assert_eq!(recent_label(&files[0], &files), "note.md — /work");
        assert_eq!(recent_label(&files[1], &files), "note.md — /home");
        assert_eq!(recent_label(&files[2], &files), "todo.md");
    }

    #[test]
    fn nothing_is_allowed_while_a_dialog_is_open() {
        let mut state: MenuState =
            serde_json::from_value(serde_json::json!({ "disabled": ["save"] })).unwrap();
        assert!(state.allows("new"));
        assert!(!state.allows("save"));
        state.blocked = true;
        assert!(!state.allows("new"));
    }
}
