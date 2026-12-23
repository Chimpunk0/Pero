mod document;
mod glass;
mod menu;
mod opened;
mod preferences;
mod recovery;
mod single_instance;
mod vault;

use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, State, Theme, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

/// Whether files opened from outside Pero should open as a new tab in an
/// existing window (true) or in a new window (false).
struct OpenPreference(AtomicBool);

/// Gives every secondary window a unique label: `window-1`, `window-2`, ...
struct WindowCounter(AtomicU64);

fn next_window_label(app: &AppHandle) -> String {
    let number = app
        .state::<WindowCounter>()
        .0
        .fetch_add(1, Ordering::Relaxed);
    format!("window-{number}")
}

fn preferences_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join("preferences.json"))
        .map_err(|error| format!("Could not locate the preferences folder: {error}"))
}

#[tauri::command]
async fn read_text_file(path: String) -> Result<document::TextDocument, String> {
    tauri::async_runtime::spawn_blocking(move || document::read(&path))
        .await
        .map_err(|error| format!("The file task could not be completed: {error}"))?
}

#[tauri::command]
async fn write_text_file(
    path: String,
    contents: String,
    expected_revision: Option<String>,
    current_document_path: Option<String>,
) -> Result<document::TextDocument, String> {
    tauri::async_runtime::spawn_blocking(move || {
        document::write_from_document(
            &path,
            &contents,
            expected_revision.as_deref(),
            current_document_path.as_deref(),
        )
    })
    .await
    .map_err(|error| format!("The file task could not be completed: {error}"))?
}

#[tauri::command]
fn file_exists(path: PathBuf) -> bool {
    path.exists()
}

#[tauri::command]
async fn load_preferences(app: AppHandle) -> Result<preferences::Preferences, String> {
    let path = preferences_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || preferences::load(&path))
        .await
        .map_err(|error| format!("Preferences could not be loaded: {error}"))
}

#[tauri::command]
async fn save_preferences(
    window: WebviewWindow,
    app: AppHandle,
    preferences: preferences::Preferences,
) -> Result<(), String> {
    let path = preferences_path(&app)?;
    let label = window.label().to_string();
    let is_main = label == "main";
    let saved = tauri::async_runtime::spawn_blocking(move || {
        preferences::save_for_window(&path, preferences, is_main)
    })
    .await
    .map_err(|error| format!("Preferences could not be saved: {error}"))??;
    app.state::<OpenPreference>()
        .0
        .store(saved.open_in_new_tab, Ordering::Relaxed);
    for (other_label, other) in app.webview_windows() {
        if other_label != label {
            let _ = other.emit("preferences-changed", &saved);
        }
    }
    Ok(())
}

#[tauri::command]
async fn load_recovery(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Vec<recovery::RecoveryDraft>, String> {
    // Recovery drafts belong to app startup, not to extra windows opened later.
    if window.label() != "main" {
        return Ok(Vec::new());
    }
    let path = preferences_path(&app)?.with_file_name("recovery.json");
    tauri::async_runtime::spawn_blocking(move || recovery::load(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_recovery(
    window: WebviewWindow,
    app: AppHandle,
    drafts: Vec<recovery::RecoveryDraft>,
) -> Result<(), String> {
    let combined = app
        .state::<recovery::RecoveryStore>()
        .update(window.label(), drafts);
    let path = preferences_path(&app)?.with_file_name("recovery.json");
    tauri::async_runtime::spawn_blocking(move || recovery::save(&path, &combined))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_vault(path: String) -> Result<vault::Vault, String> {
    tauri::async_runtime::spawn_blocking(move || vault::list(&path))
        .await
        .map_err(|error| format!("The folder could not be read: {error}"))?
}

#[tauri::command]
async fn search_vault(path: String, query: String) -> Result<Vec<vault::SearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || vault::search(&path, &query))
        .await
        .map_err(|error| format!("The search could not be completed: {error}"))?
}

#[tauri::command]
async fn find_vault_root(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || vault::find_root(&path))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn list_obsidian_vaults(app: AppHandle) -> Vec<vault::KnownVault> {
    let Ok(config) = app.path().config_dir() else {
        return Vec::new();
    };
    let settings = config.join("obsidian").join("obsidian.json");
    tauri::async_runtime::spawn_blocking(move || vault::known_to_obsidian(&settings))
        .await
        .unwrap_or_default()
}

/// Sends the picture as raw bytes, which is much faster than a JSON list.
#[tauri::command]
async fn read_image(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || vault::read_image(&path))
        .await
        .map_err(|error| format!("The image could not be read: {error}"))?
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
fn take_opened_paths(
    window: WebviewWindow,
    opened: State<opened::OpenedPaths>,
) -> Vec<opened::OpenedPath> {
    opened.take_for(window.label())
}

#[tauri::command]
fn take_window_handoff(
    window: WebviewWindow,
    opened: State<opened::OpenedPaths>,
) -> Option<opened::WindowHandoff> {
    opened.take_handoff(window.label())
}

/// Opens a new Pero window, optionally preloaded with a moved tab, a file path,
/// or a vault folder.
#[tauri::command]
async fn open_new_window(
    app: AppHandle,
    tab: Option<opened::TransferredTab>,
    path: Option<String>,
    vault_path: Option<String>,
) -> Result<(), String> {
    let label = next_window_label(&app);
    let prefs_path = preferences_path(&app)?;
    let prefs = tauri::async_runtime::spawn_blocking(move || preferences::load(&prefs_path))
        .await
        .map_err(|error| format!("Preferences could not be loaded: {error}"))?;

    if let Some(tab) = tab {
        if let Some(draft) = tab.to_recovery_draft() {
            let combined = app
                .state::<recovery::RecoveryStore>()
                .update(&label, vec![draft]);
            let recovery_path = preferences_path(&app)?.with_file_name("recovery.json");
            let _ = tauri::async_runtime::spawn_blocking(move || {
                recovery::save(&recovery_path, &combined)
            })
            .await;
        }
        app.state::<opened::OpenedPaths>().set_handoff(
            &label,
            opened::WindowHandoff {
                tab: Some(tab),
                vault_path,
            },
        );
    } else {
        if let Some(path) = path {
            app.state::<opened::OpenedPaths>()
                .add_for(&label, [PathBuf::from(path)]);
        }
        if vault_path.is_some() {
            app.state::<opened::OpenedPaths>().set_handoff(
                &label,
                opened::WindowHandoff {
                    tab: None,
                    vault_path,
                },
            );
        }
    }

    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let app_for_window = app.clone();
    let theme = prefs.theme.clone();
    let transparency = prefs.transparency;
    app.run_on_main_thread(move || {
        let result = open_window(&app_for_window, &label, &theme, transparency)
            .map(|_| ())
            .map_err(|error| format!("Could not open a new window: {error}"));
        let _ = tx.send(result);
    })
    .map_err(|error| format!("Could not open a new window: {error}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .unwrap_or_else(|_| Err("Could not open a new window.".to_string()))
    })
    .await
    .map_err(|error| format!("Could not open a new window: {error}"))?
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    for window in app.webview_windows().values() {
        let _ = window.close();
    }
}

/// Picks the best existing window: the focused one, else `main`, else any open window.
fn target_window(app: &AppHandle) -> Option<WebviewWindow> {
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
fn hand_over_to(app: &AppHandle, label: &str, paths: Vec<PathBuf>) {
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
fn handle_external_paths(app: &AppHandle, paths: Vec<PathBuf>) {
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

#[tauri::command]
fn sync_native_menu(
    window: WebviewWindow,
    app: AppHandle,
    recent_files: Vec<preferences::RecentFile>,
    state: menu::MenuState,
) -> Result<(), String> {
    if app.webview_windows().len() > 1 && !window.is_focused().unwrap_or(false) {
        return Ok(());
    }
    menu::install(&app, &recent_files, &state).map_err(|error| error.to_string())
}

/// Turns the frosted glass on or off while Pero is running.
#[tauri::command]
fn show_glass(window: WebviewWindow, on: bool) -> Result<(), String> {
    match window.try_state::<glass::Glass>() {
        Some(glass) => glass.show(&window, on).map_err(|error| error.to_string()),
        None => Ok(()),
    }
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
fn open_window(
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .map_err(|error| format!("Could not locate the preferences folder: {error}"))?;
            let launch = single_instance::LaunchMessage {
                cwd: std::env::current_dir()
                    .map(|path| path.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                args: std::env::args().skip(1).collect(),
            };
            let handle = app.handle().clone();
            match single_instance::start(&config_dir, &launch, move |incoming| {
                let paths =
                    opened::from_arguments_in(incoming.args.into_iter(), Path::new(&incoming.cwd));
                let app_for_main = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    handle_external_paths(&app_for_main, paths);
                });
            }) {
                single_instance::Outcome::Primary(guard) => {
                    app.manage(guard);
                }
                single_instance::Outcome::Forwarded => {
                    std::process::exit(0);
                }
                single_instance::Outcome::Standalone => {}
            }

            let preferences = preferences::load(&preferences_path(app.handle())?);
            app.state::<OpenPreference>()
                .0
                .store(preferences.open_in_new_tab, Ordering::Relaxed);
            if let Some(glass) = glass::Glass::find() {
                app.manage(glass);
            }
            menu::install(
                app.handle(),
                &preferences.recent_files,
                // The interface sends the real state once it has started.
                &menu::MenuState {
                    blocked: true,
                    ..Default::default()
                },
            )?;
            app.state::<opened::OpenedPaths>()
                .add_for("main", opened::from_arguments(std::env::args().skip(1)));
            open_window(
                app.handle(),
                "main",
                &preferences.theme,
                preferences.transparency,
            )?;
            Ok(())
        })
        .manage(opened::OpenedPaths::default())
        .manage(recovery::RecoveryStore::default())
        .manage(OpenPreference(AtomicBool::new(true)))
        .manage(WindowCounter(AtomicU64::new(1)))
        .on_window_event(|window, event| match event {
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                hand_over_to(window.app_handle(), window.label(), paths.clone());
            }
            WindowEvent::Focused(true) => {
                if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                    let _ = webview.emit("window-focused", ());
                }
            }
            WindowEvent::Destroyed => {
                let app = window.app_handle();
                app.state::<opened::OpenedPaths>()
                    .remove_window(window.label());
                if let Some(glass) = app.try_state::<glass::Glass>() {
                    glass.forget(window.label());
                }
            }
            _ => {}
        })
        .on_menu_event(|app, event| {
            if let Some(window) = target_window(app) {
                let _ = window.emit("menu-action", event.id().as_ref());
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            read_text_file,
            write_text_file,
            file_exists,
            load_preferences,
            save_preferences,
            show_glass,
            sync_native_menu,
            load_recovery,
            save_recovery,
            list_vault,
            search_vault,
            find_vault_root,
            list_obsidian_vaults,
            read_image,
            take_opened_paths,
            take_window_handoff,
            open_new_window,
            quit_app
        ])
        .build(tauri::generate_context!())
        .expect("error while starting Pero")
        .run(|_app, _event| {
            // macOS reports double-clicked files as an event, not an argument.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                let paths = urls.iter().filter_map(|url| url.to_file_path().ok());
                handle_external_paths(_app, paths.collect());
            }
        });
}
