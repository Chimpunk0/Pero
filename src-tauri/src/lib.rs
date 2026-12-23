mod document;
mod glass;
mod menu;
mod opened;
mod preferences;
mod recovery;
mod vault;

use std::path::PathBuf;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, State, Theme, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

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
    app: AppHandle,
    preferences: preferences::Preferences,
) -> Result<(), String> {
    let path = preferences_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || preferences::save(&path, preferences))
        .await
        .map_err(|error| format!("Preferences could not be saved: {error}"))?
}

#[tauri::command]
async fn load_recovery(app: AppHandle) -> Result<Vec<recovery::RecoveryDraft>, String> {
    let path = preferences_path(&app)?.with_file_name("recovery.json");
    tauri::async_runtime::spawn_blocking(move || recovery::load(&path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_recovery(app: AppHandle, drafts: Vec<recovery::RecoveryDraft>) -> Result<(), String> {
    let path = preferences_path(&app)?.with_file_name("recovery.json");
    tauri::async_runtime::spawn_blocking(move || recovery::save(&path, &drafts))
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
fn take_opened_paths(opened: State<opened::OpenedPaths>) -> Vec<opened::OpenedPath> {
    opened.take()
}

/// Keeps the paths and tells the interface to come and collect them.
fn hand_over(app: &AppHandle, paths: Vec<PathBuf>) {
    app.state::<opened::OpenedPaths>().add(paths);
    let _ = app.emit("paths-opened", ());
}

#[tauri::command]
fn sync_native_menu(
    app: AppHandle,
    recent_files: Vec<preferences::RecentFile>,
    state: menu::MenuState,
) -> Result<(), String> {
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

/// Opens the window described in `tauri.conf.json`. This happens here because
/// only the running program can find out if the system offers frosted glass.
fn open_window(app: &AppHandle, theme: &str, transparency: bool) -> tauri::Result<()> {
    let glass = glass::Glass::find();
    // What the interface reads: null without glass, or whether it is on.
    let state = match &glass {
        Some(_) => transparency.to_string(),
        None => "null".into(),
    };
    let window = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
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
        // Tells the interface about it before it draws anything.
        .initialization_script(format!("window.__PERO_GLASS__ = {state};"))
        .build()?;
    #[cfg(target_os = "linux")]
    remove_title_bar(&window)?;
    if let Some(glass) = glass {
        glass.prepare(&window, transparency)?;
        app.manage(glass);
    }
    #[cfg(target_os = "linux")]
    window.show()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let preferences = preferences::load(&preferences_path(app.handle())?);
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
                .add(opened::from_arguments(std::env::args().skip(1)));
            open_window(app.handle(), &preferences.theme, preferences.transparency)?;
            Ok(())
        })
        .manage(opened::OpenedPaths::default())
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                hand_over(window.app_handle(), paths.clone());
            }
        })
        .on_menu_event(|app, event| {
            let _ = app.emit("menu-action", event.id().as_ref());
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
            take_opened_paths
        ])
        .build(tauri::generate_context!())
        .expect("error while starting Pero")
        .run(|_app, _event| {
            // macOS reports double-clicked files as an event, not an argument.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                let paths = urls.iter().filter_map(|url| url.to_file_path().ok());
                hand_over(_app, paths.collect());
            }
        });
}
