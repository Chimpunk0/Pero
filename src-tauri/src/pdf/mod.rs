//! Typst-backed PDF preview and export subsystem.
//!
//! Architecture ("Path 3"):
//! - Pero converts Markdown + Obsidian syntax to Typst in pure Rust (`convert.rs`).
//! - Uses a managed official Typst binary (or an existing system install) (`binary.rs`, `install.rs`).
//! - Stages validated images and a vendored `mitex` package into an isolated temp folder (`stage.rs`).
//! - Runs one sandboxed `typst watch` per window for instant live SVG page previews, and
//!   one-shot `typst compile` for PDF export (`watch.rs`).

pub mod binary;
pub mod convert;
pub mod install;
pub mod stage;
pub mod watch;

use crate::document::{atomic_write, Access};
use convert::PdfDefaults;
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use watch::{PdfUpdateResponse, WatchSession};

const MAX_STOPPED_SESSIONS: usize = 32;

#[derive(Default)]
struct WindowPdfSlot {
    session: Option<WatchSession>,
    last_seq: u64,
    stopped_sessions: VecDeque<String>,
}

impl WindowPdfSlot {
    fn is_stopped(&self, session_id: &str) -> bool {
        self.stopped_sessions.iter().any(|id| id == session_id)
    }

    fn mark_stopped(&mut self, session_id: String) {
        if !self.is_stopped(&session_id) {
            self.stopped_sessions.push_back(session_id);
            while self.stopped_sessions.len() > MAX_STOPPED_SESSIONS {
                self.stopped_sessions.pop_front();
            }
        }
    }
}

/// Holds one independently locked PDF session slot per Pero window label so
/// work in one window (or stopping a session) never blocks another window.
#[derive(Default)]
pub struct PdfSessions {
    slots: Mutex<HashMap<String, Arc<Mutex<WindowPdfSlot>>>>,
}

impl PdfSessions {
    fn slot_for(&self, label: &str) -> Result<Arc<Mutex<WindowPdfSlot>>, String> {
        let mut map = self
            .slots
            .lock()
            .map_err(|_| "PDF preview sessions are unavailable.".to_string())?;
        Ok(map
            .entry(label.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(WindowPdfSlot::default())))
            .clone())
    }

    pub fn stop_window(&self, label: &str, session_id: Option<&str>) {
        let slot = {
            let Ok(mut map) = self.slots.lock() else {
                return;
            };
            if session_id.is_none() {
                map.remove(label)
            } else {
                map.get(label).cloned()
            }
        };
        let Some(slot) = slot else {
            return;
        };
        if let Ok(mut guard) = slot.lock() {
            if let Some(target_id) = session_id {
                guard.mark_stopped(target_id.to_string());
                if guard
                    .session
                    .as_ref()
                    .is_some_and(|session| session.session_id() == target_id)
                {
                    if let Some(mut session) = guard.session.take() {
                        session.stop();
                    }
                    guard.last_seq = 0;
                }
            } else {
                if let Some(mut session) = guard.session.take() {
                    session.stop();
                }
                guard.last_seq = 0;
            }
        };
    }

    pub fn stop_all(&self) {
        let all: Vec<Arc<Mutex<WindowPdfSlot>>> = {
            let Ok(mut map) = self.slots.lock() else {
                return;
            };
            map.drain().map(|(_, slot)| slot).collect()
        };
        for slot in all {
            if let Ok(mut guard) = slot.lock() {
                if let Some(mut session) = guard.session.take() {
                    session.stop();
                }
            }
        }
    }
}

pub fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|error| format!("Could not locate Pero's data folder: {error}"))
}

pub fn staging_base_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("pdf-staging"))
}

pub fn cleanup_on_startup(app: &AppHandle) {
    if let Ok(base) = staging_base_dir(app) {
        stage::cleanup_stale_runs(&base);
    }
}

#[tauri::command]
pub async fn typst_status(app: AppHandle) -> Result<binary::TypstStatus, String> {
    let data_dir = app_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || binary::status(&data_dir))
        .await
        .map_err(|error| format!("Could not check Typst status: {error}"))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowInstallProgress {
    window_label: String,
    phase: &'static str,
    downloaded: u64,
    total: Option<u64>,
}

#[tauri::command]
pub async fn install_typst(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<binary::TypstStatus, String> {
    let data_dir = app_data_dir(&app)?;
    let label = window.label().to_string();
    let app_for_events = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        install::install_typst(&data_dir, |progress| {
            let payload = WindowInstallProgress {
                window_label: label.clone(),
                phase: progress.phase,
                downloaded: progress.downloaded,
                total: progress.total,
            };
            let _ = app_for_events.emit_to(&label, "typst-install-progress", &payload);
        })?;
        Ok::<_, String>(binary::status(&data_dir))
    })
    .await
    .map_err(|error| format!("Could not complete Typst installation: {error}"))?
}

#[tauri::command]
pub fn pdf_extract_images(markdown: String) -> Vec<String> {
    convert::extract_image_targets(&markdown)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfUpdateRequest {
    pub session_id: String,
    pub seq: u64,
    pub markdown: String,
    pub fallback_title: String,
    pub defaults: PdfDefaults,
    pub resolved_images: HashMap<String, Option<String>>,
    pub template_path: Option<String>,
}

#[tauri::command]
pub async fn pdf_update(
    window: WebviewWindow,
    app: AppHandle,
    request: PdfUpdateRequest,
) -> Result<Option<PdfUpdateResponse>, String> {
    let data_dir = app_data_dir(&app)?;
    let staging_base = staging_base_dir(&app)?;
    let label = window.label().to_string();
    let app_for_task = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let Some(found) = binary::find_typst(&data_dir) else {
            return Err("Typst is not installed yet.".into());
        };
        let slot = app_for_task.state::<PdfSessions>().slot_for(&label)?;
        let mut guard = slot
            .lock()
            .map_err(|_| "PDF preview session is unavailable.".to_string())?;

        // Drop updates for a session that already closed or out-of-order sequences.
        if guard.is_stopped(&request.session_id) {
            return Ok(None);
        }
        let same_session = guard
            .session
            .as_ref()
            .is_some_and(|session| session.session_id() == request.session_id);
        if same_session && request.seq <= guard.last_seq {
            return Ok(None);
        }

        if same_session {
            if let Some(ref mut session) = guard.session {
                match session.update(
                    &request.markdown,
                    &request.fallback_title,
                    &request.defaults,
                    &request.resolved_images,
                    request.template_path.as_deref(),
                ) {
                    Ok(response) => {
                        guard.last_seq = request.seq;
                        return Ok(Some(response));
                    }
                    Err(_) => {
                        if let Some(mut dead) = guard.session.take() {
                            dead.stop();
                        }
                    }
                }
            }
        } else if let Some(mut old) = guard.session.take() {
            old.stop();
        }

        let target_label = label.clone();
        let app_for_events = app_for_task.clone();
        let mut session = WatchSession::start(
            label.clone(),
            request.session_id.clone(),
            found.path,
            &staging_base,
            move |event| {
                let _ = app_for_events.emit_to(&target_label, "pdf-pages", &event);
            },
        )?;
        let response = session.update(
            &request.markdown,
            &request.fallback_title,
            &request.defaults,
            &request.resolved_images,
            request.template_path.as_deref(),
        )?;
        guard.session = Some(session);
        guard.last_seq = request.seq;
        Ok(Some(response))
    })
    .await
    .map_err(|error| format!("Could not update PDF preview: {error}"))?
}

#[tauri::command]
pub async fn read_pdf_page(
    window: WebviewWindow,
    app: AppHandle,
    page: usize,
) -> Result<tauri::ipc::Response, String> {
    let label = window.label().to_string();
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slot = app_for_task.state::<PdfSessions>().slot_for(&label)?;
        let guard = slot
            .lock()
            .map_err(|_| "PDF preview session is unavailable.".to_string())?;
        let session = guard
            .session
            .as_ref()
            .ok_or_else(|| "No active PDF preview session.".to_string())?;
        session.read_page(page).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|error| format!("Could not read preview page: {error}"))?
}

#[tauri::command]
pub async fn pdf_stop(
    window: WebviewWindow,
    app: AppHandle,
    session_id: Option<String>,
) -> Result<(), String> {
    let label = window.label().to_string();
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app_for_task
            .state::<PdfSessions>()
            .stop_window(&label, session_id.as_deref());
    })
    .await
    .map_err(|error| format!("Could not stop PDF preview: {error}"))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPdfRequest {
    pub destination: String,
    pub markdown: String,
    pub fallback_title: String,
    pub defaults: PdfDefaults,
    pub resolved_images: HashMap<String, Option<String>>,
    pub template_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPdfResult {
    pub warnings: Vec<String>,
}

#[tauri::command]
pub async fn create_pdf_template(destination: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dest = Path::new(&destination);
        let is_typ = dest
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("typ"));
        if !is_typ {
            return Err("Template files must end with `.typ`.".into());
        }
        atomic_write(
            dest,
            stage::STARTER_USER_TEMPLATE.as_bytes(),
            None,
            Access::Normal,
        )
    })
    .await
    .map_err(|error| format!("Could not create template file: {error}"))?
}

#[tauri::command]
pub async fn export_pdf(
    app: AppHandle,
    request: ExportPdfRequest,
) -> Result<ExportPdfResult, String> {
    let data_dir = app_data_dir(&app)?;
    let staging_base = staging_base_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(found) = binary::find_typst(&data_dir) else {
            return Err("Typst is not installed yet. Install Typst first to export a PDF.".into());
        };
        let compiled = watch::compile_pdf_bytes(
            &found.path,
            &staging_base,
            &request.markdown,
            &request.fallback_title,
            &request.defaults,
            &request.resolved_images,
            request.template_path.as_deref(),
        )?;
        let dest = Path::new(&request.destination);
        atomic_write(dest, &compiled.bytes, None, Access::Normal)?;
        Ok(ExportPdfResult {
            warnings: compiled.warnings,
        })
    })
    .await
    .map_err(|error| format!("Could not export PDF: {error}"))?
}
