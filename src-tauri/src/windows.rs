//! Creates Pero's windows and decides which one gets a file opened elsewhere.
//!
//! The first window is called `main`. It brings back the notes from last time
//! and offers to restore unsaved text. All other windows start empty.

use crate::{glass, opened, preferences};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};
use tauri::{AppHandle, Emitter, Manager, Theme, WebviewWindow, WebviewWindowBuilder};

/// Whether files opened from outside Pero should open as a new tab in an
/// existing window (true) or in a new window (false).
pub struct OpenPreference(pub AtomicBool);

impl Default for OpenPreference {
    fn default() -> Self {
        Self(AtomicBool::new(true))
    }
}

/// Gives every secondary window a unique label: `window-1`, `window-2`, ...
pub struct WindowCounter(AtomicU64);

impl Default for WindowCounter {
    fn default() -> Self {
        Self(AtomicU64::new(1))
    }
}

pub fn next_window_label(app: &AppHandle) -> String {
    let number = app
        .state::<WindowCounter>()
        .0
        .fetch_add(1, Ordering::Relaxed);
    format!("window-{number}")
}

pub fn preferences_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join("preferences.json"))
        .map_err(|error| format!("Could not locate the preferences folder: {error}"))
}

/// Picks the best existing window: the focused one, else `main`, else any open window.
pub fn target_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    if let Some(focused) = windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
    {
        return Some(focused.clone());
    }
    if let Some(main) = windows.get("main") {
        return Some(main.clone());
    }
    windows.values().next().cloned()
}

fn focus_window(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// Keeps the paths for one specific window and notifies only that window.
pub fn hand_over_to(app: &AppHandle, label: &str, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    app.state::<opened::OpenedPaths>().add_for(label, paths);
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.emit("paths-opened", ());
    }
}

/// Routes files opened from outside Pero (file manager, CLI, macOS Finder)
/// either to a new tab in the active window or to a brand new window.
pub fn handle_external_paths(app: &AppHandle, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        if let Some(window) = target_window(app) {
            focus_window(&window);
        } else if let Ok(path) = preferences_path(app) {
            let prefs = preferences::load(&path);
            let _ = open_window(app, "main", &prefs.theme, prefs.transparency);
        }
        return;
    }

    let open_in_new_tab = app.state::<OpenPreference>().0.load(Ordering::Relaxed);
    if let Some(window) = open_in_new_tab.then(|| target_window(app)).flatten() {
        hand_over_to(app, window.label(), paths);
        focus_window(&window);
        return;
    }

    let label = if app.webview_windows().is_empty() {
        "main".to_string()
    } else {
        next_window_label(app)
    };
    app.state::<opened::OpenedPaths>().add_for(&label, paths);
    let prefs = preferences_path(app)
        .map(|path| preferences::load(&path))
        .unwrap_or_default();
    let _ = open_window(app, &label, &prefs.theme, prefs.transparency);
}

/// Replaces the title bar with an invisible one. The interface draws its own
/// window buttons. A window without "decorations" would be simpler, but it
/// also loses its shadow and the edges for changing its size.
#[cfg(target_os = "linux")]
fn remove_title_bar(window: &WebviewWindow) -> tauri::Result<()> {
    use gtk::prelude::*;

    let nothing = gtk::Box::new(gtk::Orientation::Horizontal, 0);
    // Otherwise it appears together with the window.
    nothing.set_no_show_all(true);
    window.gtk_window()?.set_titlebar(Some(&nothing));
    Ok(())
}

/// Opens a Pero window based on `tauri.conf.json`. This happens here because
/// only the running program can find out if the system offers frosted glass.
pub fn open_window(
    app: &AppHandle,
    label: &str,
    theme: &str,
    transparency: bool,
) -> tauri::Result<WebviewWindow> {
    let glass = app.try_state::<glass::Glass>();
    // What the interface reads: null without glass, or whether it is on.
    let state = match &glass {
        Some(_) => transparency.to_string(),
        None => "null".into(),
    };
    let mut config = app.config().app.windows[0].clone();
    config.label = label.to_string();
    config.center = label == "main";

    let window = WebviewWindowBuilder::from_config(app, &config)?
        // On Windows, Pero draws the menu bar and window buttons in one bar.
        // Tauri keeps the shadow and resize borders for undecorated windows there.
        .decorations(!cfg!(windows))
        // An opaque window is less work to draw, but it stays that way until
        // it is closed. So this does not depend on the setting.
        .transparent(glass.is_some())
        // On Linux, the window needs some changes before it is shown.
        .visible(!cfg!(target_os = "linux"))
        // The glass is light or dark too, and should not follow the system
        // when another theme was chosen.
        .theme(match theme {
            "light" => Some(Theme::Light),
            "dark" => Some(Theme::Dark),
            _ => None,
        })
        // Tells the interface about glass and window role before it draws anything.
        .initialization_script(format!(
            "window.__PERO_GLASS__ = {state}; window.__PERO_SECONDARY__ = {};",
            label != "main"
        ))
        .build()?;
    #[cfg(target_os = "linux")]
    remove_title_bar(&window)?;
    if let Some(glass) = glass {
        glass.prepare(&window, transparency)?;
    }
    #[cfg(target_os = "linux")]
    window.show()?;
    Ok(window)
}
