//! Manages a long-running `typst watch` preview process per window and
//! one-shot `typst compile` PDF exports with generation tracking, fallible
//! item recovery, and hang timeouts.

use super::{
    binary::{clean_path, sandboxed_command},
    convert::{
        markdown_to_typst, replace_line, FallibleItem, ImageEntry, PdfDefaults, ResolvedDocSettings,
    },
    stage::{StagedImage, StagingDir},
};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tempfile::NamedTempFile;

const COMPILE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RETRY_CAP: usize = 64;

/// Strictly increasing page revision across all watcher restarts so the
/// frontend never skips reloading a fresh page with a reused revision number.
static NEXT_REVISION: AtomicU64 = AtomicU64::new(1);

fn next_revision() -> u64 {
    NEXT_REVISION.fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfDocSettingsDto {
    pub style: String,
    pub paper: String,
    pub font_size: Option<f64>,
    pub margins: String,
    pub spacing: String,
    pub template: String,
    pub title: String,
    pub subtitle: String,
    pub author: String,
    pub date: String,
    pub lang: String,
    pub region: String,
    pub toc: bool,
    pub numbering: bool,
    pub cover: bool,
}

impl From<ResolvedDocSettings> for PdfDocSettingsDto {
    fn from(value: ResolvedDocSettings) -> Self {
        Self {
            style: value.style,
            paper: value.paper,
            font_size: value.font_size,
            margins: value.margins,
            spacing: value.spacing,
            template: value.template,
            title: value.title,
            subtitle: value.subtitle,
            author: value.author,
            date: value.date,
            lang: value.lang,
            region: value.region,
            toc: value.toc,
            numbering: value.numbering,
            cover: value.cover,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPagesEvent {
    pub window_label: String,
    pub session_id: String,
    pub revision: u64,
    pub page_count: usize,
    pub error: Option<String>,
    pub warning: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfUpdateResponse {
    pub missing_targets: Vec<String>,
    pub settings: PdfDocSettingsDto,
}

pub struct CompiledPdf {
    pub bytes: Vec<u8>,
    pub warnings: Vec<String>,
}

struct WatchShared {
    pages: Vec<PathBuf>,
    revision: u64,
    generation: u64,
    last_typst: String,
    fallibles: Vec<FallibleItem>,
    max_retries: usize,
    retries: usize,
    base_warnings: Vec<String>,
    recovery_warnings: Vec<String>,
    stopped: bool,
}

pub struct WatchSession {
    window_label: String,
    session_id: String,
    typst_binary: PathBuf,
    staging: StagingDir,
    pages_dir: PathBuf,
    main_typ: PathBuf,
    child: Arc<Mutex<Option<Child>>>,
    on_event: Arc<dyn Fn(PdfPagesEvent) + Send + Sync + 'static>,
    shared: Arc<Mutex<WatchShared>>,
}

impl WatchSession {
    pub fn start(
        window_label: String,
        session_id: String,
        typst_binary: PathBuf,
        staging_base: &Path,
        on_event: impl Fn(PdfPagesEvent) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let staging = StagingDir::create(staging_base)?;
        let pages_dir = staging.root.join("pages");
        fs::create_dir_all(&pages_dir)
            .map_err(|error| format!("Could not create PDF pages folder: {error}"))?;
        let main_typ = staging.root.join("main.typ");

        let shared = Arc::new(Mutex::new(WatchShared {
            pages: Vec::new(),
            revision: 0,
            generation: 0,
            last_typst: String::new(),
            fallibles: Vec::new(),
            max_retries: 0,
            retries: 0,
            base_warnings: Vec::new(),
            recovery_warnings: Vec::new(),
            stopped: false,
        }));

        Ok(Self {
            window_label,
            session_id,
            typst_binary,
            staging,
            pages_dir,
            main_typ,
            child: Arc::new(Mutex::new(None)),
            on_event: Arc::new(on_event),
            shared,
        })
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    fn spawn_watcher(&mut self, spawn_generation: u64) -> Result<(), String> {
        let output_pattern = self.pages_dir.join("page-{p}-{t}.svg");
        let mut command = sandboxed_command(
            &self.typst_binary,
            "watch",
            &self.staging.root,
            &self.staging.package_dir,
            &self.staging.cache_dir,
        );
        command
            .arg("--root")
            .arg(clean_path(&self.staging.root))
            .arg("--format")
            .arg("svg")
            .arg(clean_path(&self.main_typ))
            .arg(clean_path(&output_pattern))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let mut child = command
            .spawn()
            .map_err(|error| format!("Could not start Typst preview watcher: {error}"))?;
        // Record watcher PID so a crash can clean up an orphaned watcher on next launch.
        let _ = fs::write(
            self.staging.root.join("watcher.pid"),
            child.id().to_string(),
        );
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Could not capture Typst output.".to_string())?;

        if let Ok(mut guard) = self.child.lock() {
            *guard = Some(child);
        }

        let (tx, rx) = mpsc::channel::<String>();
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                match line {
                    Ok(text) => {
                        if tx.send(text).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        let shared = Arc::clone(&self.shared);
        let child_handle = Arc::clone(&self.child);
        let pages_dir = self.pages_dir.clone();
        let main_typ = self.main_typ.clone();
        let on_event = Arc::clone(&self.on_event);
        let window_label = self.window_label.clone();
        let session_id = self.session_id.clone();

        thread::spawn(move || {
            let mut compiling_generation = spawn_generation;
            let mut last_completed_generation: u64 = 0;
            let mut compiling_since: Option<Instant> = Some(Instant::now());

            loop {
                let line = match rx.recv_timeout(Duration::from_millis(250)) {
                    Ok(line) => line,
                    Err(RecvTimeoutError::Timeout) => {
                        if shared.lock().is_ok_and(|s| s.stopped) {
                            break;
                        }
                        if compiling_since.is_some_and(|start| start.elapsed() > COMPILE_TIMEOUT) {
                            kill_child(&child_handle);
                            let event = make_error_event(
                                &shared,
                                &window_label,
                                &session_id,
                                "Typst preview timed out after 30 seconds.".into(),
                            );
                            if let Some(event) = event {
                                on_event(event);
                            }
                            break;
                        }
                        // Typst can finish its first compile before its file watcher is active,
                        // missing an edit or recovery write. Retry writing until it catches up.
                        if compiling_since.is_none() {
                            if let Ok(state) = shared.lock() {
                                if !state.stopped && last_completed_generation < state.generation {
                                    let _ = write_atomic_text(&main_typ, &state.last_typst);
                                }
                            }
                        }
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => {
                        let event = make_error_event(
                            &shared,
                            &window_label,
                            &session_id,
                            "The Typst preview process stopped unexpectedly.".into(),
                        );
                        if let Some(event) = event {
                            on_event(event);
                        }
                        break;
                    }
                };

                if shared.lock().is_ok_and(|s| s.stopped) {
                    break;
                }

                if line.contains("compiling ...") {
                    compiling_since = Some(Instant::now());
                    if let Ok(state) = shared.lock() {
                        compiling_generation = state.generation;
                    }
                    continue;
                }

                if line.contains("compiled successfully") || line.contains("compiled with warnings")
                {
                    compiling_since = None;
                    let pages = collect_latest_pages(&pages_dir);
                    let event = {
                        let Ok(mut state) = shared.lock() else {
                            break;
                        };
                        if state.stopped {
                            break;
                        }
                        last_completed_generation = compiling_generation;
                        if compiling_generation < state.generation {
                            let _ = write_atomic_text(&main_typ, &state.last_typst);
                            None
                        } else if let Some(pages) = pages {
                            state.revision = next_revision();
                            state.pages = pages;
                            let warning =
                                combine_warnings(&state.base_warnings, &state.recovery_warnings);
                            Some(PdfPagesEvent {
                                window_label: window_label.clone(),
                                session_id: session_id.clone(),
                                revision: state.revision,
                                page_count: state.pages.len(),
                                error: None,
                                warning,
                            })
                        } else {
                            Some(PdfPagesEvent {
                                window_label: window_label.clone(),
                                session_id: session_id.clone(),
                                revision: state.revision,
                                page_count: state.pages.len(),
                                error: Some("Could not read the rendered preview pages.".into()),
                                warning: None,
                            })
                        }
                    };
                    if let Some(event) = event {
                        on_event(event);
                    }
                } else if line.contains("compiled with errors") {
                    compiling_since = None;
                    let mut diag = String::new();
                    let mut saw_next_compile = false;
                    while let Ok(next) = rx.recv_timeout(Duration::from_millis(75)) {
                        if next.contains("compiling ...") {
                            saw_next_compile = true;
                            break;
                        }
                        diag.push_str(&next);
                        diag.push('\n');
                    }

                    if saw_next_compile {
                        compiling_since = Some(Instant::now());
                        if let Ok(state) = shared.lock() {
                            compiling_generation = state.generation;
                        }
                    }

                    let event = {
                        let Ok(mut state) = shared.lock() else {
                            break;
                        };
                        if state.stopped {
                            break;
                        }
                        last_completed_generation = compiling_generation;
                        // Never apply an error from an older generation to newer text.
                        if compiling_generation < state.generation {
                            if !saw_next_compile {
                                let _ = write_atomic_text(&main_typ, &state.last_typst);
                            }
                            continue;
                        }
                        if let Some(patched) = try_recover_fallible(&mut state, &diag) {
                            state.generation += 1;
                            let _ = write_atomic_text(&main_typ, &patched);
                            None
                        } else {
                            Some(PdfPagesEvent {
                                window_label: window_label.clone(),
                                session_id: session_id.clone(),
                                revision: state.revision,
                                page_count: state.pages.len(),
                                error: Some(summarize_error(&diag)),
                                warning: None,
                            })
                        }
                    };
                    if let Some(event) = event {
                        on_event(event);
                    }
                }
            }
        });

        Ok(())
    }

    pub fn update(
        &mut self,
        markdown: &str,
        fallback_title: &str,
        defaults: &PdfDefaults,
        resolved_images: &HashMap<String, Option<String>>,
        template_path: Option<&str>,
    ) -> Result<PdfUpdateResponse, String> {
        let mut need_spawn = false;
        if let Ok(mut guard) = self.child.lock() {
            if let Some(ref mut child) = *guard {
                if let Ok(Some(_)) = child.try_wait() {
                    *guard = None;
                    return Err("The Typst preview process stopped unexpectedly.".into());
                }
            } else {
                need_spawn = true;
            }
        }

        let mut extra_warnings = Vec::new();
        let has_custom_template = match self.staging.stage_template(template_path) {
            Ok(active) => active,
            Err(reason) => {
                extra_warnings.push(reason);
                false
            }
        };

        let staged_map = stage_image_map(&mut self.staging, resolved_images);
        let mut conversion = markdown_to_typst(
            markdown,
            fallback_title,
            defaults,
            &staged_map,
            has_custom_template,
        );
        if !extra_warnings.is_empty() {
            extra_warnings.extend(conversion.warnings);
            conversion.warnings = extra_warnings;
        }

        let current_generation = {
            let mut state = self
                .shared
                .lock()
                .map_err(|_| "PDF preview state is unavailable.".to_string())?;
            state.generation += 1;
            state.last_typst = conversion.typst.clone();
            state.max_retries = conversion.fallibles.len().min(MAX_RETRY_CAP);
            state.fallibles = conversion.fallibles;
            state.retries = 0;
            state.base_warnings = conversion.warnings;
            state.recovery_warnings.clear();
            write_atomic_text(&self.main_typ, &state.last_typst)?;
            state.generation
        };

        if need_spawn {
            self.spawn_watcher(current_generation)?;
        }

        Ok(PdfUpdateResponse {
            missing_targets: conversion.unresolved_images,
            settings: conversion.settings.into(),
        })
    }

    pub fn read_page(&self, page_number: usize) -> Result<Vec<u8>, String> {
        if page_number == 0 {
            return Err("Page numbers start at 1.".into());
        }
        let path = {
            let state = self
                .shared
                .lock()
                .map_err(|_| "PDF preview state is unavailable.".to_string())?;
            state
                .pages
                .get(page_number - 1)
                .cloned()
                .ok_or_else(|| format!("Page {page_number} is not available."))?
        };
        fs::read(&path).map_err(|error| format!("Could not read preview page: {error}"))
    }

    pub fn stop(&mut self) {
        if let Ok(mut state) = self.shared.lock() {
            state.stopped = true;
        }
        kill_child(&self.child);
    }
}

impl Drop for WatchSession {
    fn drop(&mut self) {
        self.stop();
    }
}

fn kill_child(child_handle: &Arc<Mutex<Option<Child>>>) {
    if let Ok(mut guard) = child_handle.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn make_error_event(
    shared: &Arc<Mutex<WatchShared>>,
    window_label: &str,
    session_id: &str,
    error: String,
) -> Option<PdfPagesEvent> {
    let state = shared.lock().ok()?;
    if state.stopped {
        return None;
    }
    Some(PdfPagesEvent {
        window_label: window_label.to_string(),
        session_id: session_id.to_string(),
        revision: state.revision,
        page_count: state.pages.len(),
        error: Some(error),
        warning: None,
    })
}

fn combine_warnings(base: &[String], recovery: &[String]) -> Option<String> {
    let mut all: Vec<&str> = Vec::new();
    for item in base.iter().chain(recovery.iter()) {
        if !all.contains(&item.as_str()) {
            all.push(item.as_str());
        }
    }
    if all.is_empty() {
        None
    } else if all.len() == 1 {
        Some(all[0].to_string())
    } else {
        Some(format!("{} (+{} more)", all[0], all.len() - 1))
    }
}

/// Runs a one-shot `typst compile` into PDF bytes with a kill timeout,
/// automatically falling back on broken formulas or corrupt images.
pub fn compile_pdf_bytes(
    typst_binary: &Path,
    staging_base: &Path,
    markdown: &str,
    fallback_title: &str,
    defaults: &PdfDefaults,
    resolved_images: &HashMap<String, Option<String>>,
    template_path: Option<&str>,
) -> Result<CompiledPdf, String> {
    let mut staging = StagingDir::create(staging_base)?;
    let mut warnings = Vec::new();
    let has_custom_template = match staging.stage_template(template_path) {
        Ok(active) => active,
        Err(reason) => {
            warnings.push(reason);
            false
        }
    };
    let staged_map = stage_image_map(&mut staging, resolved_images);
    let conversion = markdown_to_typst(
        markdown,
        fallback_title,
        defaults,
        &staged_map,
        has_custom_template,
    );

    let export_typ = staging.root.join("main.typ");
    let output_pdf = staging.root.join("output.pdf");

    let mut current_typst = conversion.typst;
    let mut fallibles = conversion.fallibles;
    warnings.extend(conversion.warnings);
    let max_retries = fallibles.len().min(MAX_RETRY_CAP);

    for attempt in 0..=max_retries {
        write_atomic_text(&export_typ, &current_typst)?;

        let mut command = sandboxed_command(
            typst_binary,
            "compile",
            &staging.root,
            &staging.package_dir,
            &staging.cache_dir,
        );
        command
            .arg("--root")
            .arg(clean_path(&staging.root))
            .arg("--format")
            .arg("pdf")
            .arg(clean_path(&export_typ))
            .arg(clean_path(&output_pdf))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let (success, stderr) = run_with_timeout(command, COMPILE_TIMEOUT)?;
        if success {
            let bytes = fs::read(&output_pdf)
                .map_err(|error| format!("Could not read the compiled PDF: {error}"))?;
            return Ok(CompiledPdf { bytes, warnings });
        }

        if attempt < max_retries {
            if let Some(line) = extract_error_line(&stderr) {
                if let Some(pos) = fallibles.iter().position(|item| item.typst_line == line) {
                    let item = fallibles.remove(pos);
                    if let Some(patched) =
                        replace_line(&current_typst, item.typst_line, &item.fallback_typst)
                    {
                        warnings.push(format!("Skipped invalid {}", item.description));
                        current_typst = patched;
                        continue;
                    }
                }
            } else if let Some((patched, count)) =
                fallback_all_remaining_formulas(&current_typst, &mut fallibles)
            {
                warnings.push(format!(
                    "Fell back to raw text for {count} formula(s) after a math engine error"
                ));
                current_typst = patched;
                continue;
            }
        }

        return Err(summarize_error(&stderr));
    }

    Err("Typst could not compile this document to PDF.".into())
}

fn run_with_timeout(
    mut command: std::process::Command,
    timeout: Duration,
) -> Result<(bool, String), String> {
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not run Typst: {error}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let out_thread = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut s) = stdout {
            let _ = s.read_to_end(&mut buf);
        }
    });
    let err_thread = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut s) = stderr {
            let _ = s.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if start.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_thread.join();
                    let _ = err_thread.join();
                    return Err("PDF compilation timed out after 30 seconds.".into());
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = out_thread.join();
                let _ = err_thread.join();
                return Err(format!("Could not wait for Typst: {error}"));
            }
        }
    };

    let _ = out_thread.join();
    let stderr_text = err_thread.join().unwrap_or_default();
    Ok((status.success(), stderr_text))
}

fn stage_image_map(
    staging: &mut StagingDir,
    resolved_images: &HashMap<String, Option<String>>,
) -> HashMap<String, ImageEntry> {
    let mut staged = HashMap::with_capacity(resolved_images.len());
    for (target, maybe_path) in resolved_images {
        let entry = match maybe_path {
            Some(path) => match staging.stage_image(path) {
                StagedImage::Ready(rel) => ImageEntry::Staged(rel),
                StagedImage::Unsupported(reason) => ImageEntry::Placeholder(reason),
            },
            None => ImageEntry::Placeholder(format!("Image not found: {target}")),
        };
        staged.insert(target.clone(), entry);
    }
    staged
}

/// Atomically replaces `path` using a unique temporary file in the same folder.
fn write_atomic_text(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Could not locate Typst staging folder.".to_string())?;
    let mut temp = NamedTempFile::new_in(parent)
        .map_err(|error| format!("Could not create Typst source file: {error}"))?;
    temp.write_all(content.as_bytes())
        .map_err(|error| format!("Could not write Typst source file: {error}"))?;
    temp.flush()
        .map_err(|error| format!("Could not finish writing Typst source file: {error}"))?;
    temp.persist(path)
        .map_err(|error| format!("Could not update Typst source file: {}", error.error))?;
    Ok(())
}

/// Parses `page-<p>-<t>.svg` into `(page, total)`.
fn parse_page_filename(name: &str) -> Option<(usize, usize)> {
    let stem = name.strip_prefix("page-")?.strip_suffix(".svg")?;
    let (p, t) = stem.split_once('-')?;
    let page = p.parse::<usize>().ok()?;
    let total = t.parse::<usize>().ok()?;
    if page >= 1 && total >= 1 && page <= total {
        Some((page, total))
    } else {
        None
    }
}

/// Inspects `pages_dir`, determines the current page total from the newest file,
/// removes stale sets from earlier compiles, and returns sorted page paths.
fn collect_latest_pages(pages_dir: &Path) -> Option<Vec<PathBuf>> {
    let entries = fs::read_dir(pages_dir).ok()?;
    let mut parsed: Vec<(PathBuf, usize, usize, SystemTime)> = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some((page, total)) = parse_page_filename(name) else {
            continue;
        };
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        parsed.push((path, page, total, modified));
    }

    if parsed.is_empty() {
        return Some(Vec::new());
    }

    let latest_total = parsed
        .iter()
        .max_by_key(|(_, _, _, modified)| *modified)
        .map(|(_, _, total, _)| *total)?;

    let mut current: Vec<(usize, PathBuf)> = Vec::new();
    for (path, page, total, _) in parsed {
        if total == latest_total {
            current.push((page, path));
        } else {
            let _ = fs::remove_file(&path);
        }
    }

    current.sort_by_key(|(page, _)| *page);
    if current.len() != latest_total {
        return None;
    }
    Some(current.into_iter().map(|(_, path)| path).collect())
}

/// Extracts the 1-based line number from a Typst diagnostic pointing at `main.typ:<line>:<col>`.
pub fn extract_error_line(stderr: &str) -> Option<usize> {
    for line in stderr.lines() {
        if let Some(pos) = line.find("main.typ:") {
            let after = &line[pos + "main.typ:".len()..];
            let num_str: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(num) = num_str.parse::<usize>() {
                if num > 0 {
                    return Some(num);
                }
            }
        }
    }
    None
}

fn fallback_all_remaining_formulas(
    typst: &str,
    fallibles: &mut Vec<FallibleItem>,
) -> Option<(String, usize)> {
    let mut patched = typst.to_string();
    let mut count = 0usize;
    fallibles.retain(|item| {
        if item.is_formula {
            if let Some(next) = replace_line(&patched, item.typst_line, &item.fallback_typst) {
                patched = next;
                count += 1;
                return false;
            }
        }
        true
    });
    (count > 0).then_some((patched, count))
}

fn try_recover_fallible(state: &mut WatchShared, diag: &str) -> Option<String> {
    if state.retries >= state.max_retries {
        return None;
    }
    if let Some(line) = extract_error_line(diag) {
        let pos = state
            .fallibles
            .iter()
            .position(|item| item.typst_line == line)?;
        let item = state.fallibles.remove(pos);
        let patched = replace_line(&state.last_typst, item.typst_line, &item.fallback_typst)?;
        state.retries += 1;
        state.last_typst = patched.clone();
        state
            .recovery_warnings
            .push(format!("Skipped invalid {}", item.description));
        return Some(patched);
    }
    let (patched, count) =
        fallback_all_remaining_formulas(&state.last_typst, &mut state.fallibles)?;
    state.retries += 1;
    state.last_typst = patched.clone();
    state.recovery_warnings.push(format!(
        "Fell back to raw text for {count} formula(s) after a math engine error"
    ));
    Some(patched)
}

fn summarize_error(stderr: &str) -> String {
    for line in stderr.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("error:") {
            let msg = rest.trim();
            if !msg.is_empty() {
                return format!("Typst error: {msg}");
            }
        }
    }
    "Typst could not compile this document.".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_main_typ_error_line_from_human_diagnostics() {
        let diag = "\
error: unknown variable: foo
  ┌─ ../../../tmp/run-1/main.typ:42:5
  │
42 │ #foo()
";
        assert_eq!(extract_error_line(diag), Some(42));
        assert_eq!(summarize_error(diag), "Typst error: unknown variable: foo");
    }

    #[test]
    fn parses_page_filenames_and_rejects_unrelated_files() {
        assert_eq!(parse_page_filename("page-1-5.svg"), Some((1, 5)));
        assert_eq!(parse_page_filename("page-5-5.svg"), Some((5, 5)));
        assert_eq!(parse_page_filename("page-6-5.svg"), None);
        assert_eq!(parse_page_filename("page-0-5.svg"), None);
        assert_eq!(parse_page_filename("other.svg"), None);
    }

    #[test]
    fn compiles_real_markdown_and_recovers_from_bad_math_and_images_when_typst_is_provided() {
        let Ok(typst) = std::env::var("PERO_TEST_TYPST") else {
            return;
        };
        let typst_path = PathBuf::from(typst);
        let staging_base = tempfile::tempdir().unwrap();
        let md = "\
---
title: Pero Real Typst Test
author: Test Author
lang: en-US
pdf-style: academic
pdf-paper: a4
pdf-toc: true
pdf-numbering: true
pdf-cover: true
---

## Introduction

Hello with ==highlight==, [[Wiki Link|alias]], one<br>two, partial $\\frac{\\partial f}{\\partial x}$, set $A \\cap B \\oplus C$, $\\hbar$, and inline math $E = mc^2$, and ($x$).

> [!tip] My **formatted** callout
> Inside a callout with **bold** and `code`.

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

<!-- pagebreak -->

#### Deep Subheading A

#### Deep Subheading B

- [x] Finished task
- [ ] Open task

| A | B |
| :--- | ---: |
| 1 | 2 |

```sql
SELECT * FROM users;
```
";
        let custom_dir = tempfile::tempdir().unwrap();
        let custom_tpl = custom_dir.path().join("custom.typ");
        fs::write(&custom_tpl, crate::pdf::stage::STARTER_USER_TEMPLATE).unwrap();

        let compiled = compile_pdf_bytes(
            &typst_path,
            staging_base.path(),
            md,
            "Fallback",
            &PdfDefaults::default(),
            &HashMap::new(),
            Some(custom_tpl.to_str().unwrap()),
        )
        .expect("real Typst compile with custom template and partial derivatives should succeed");
        assert!(compiled.bytes.starts_with(b"%PDF-"));
        assert!(compiled.bytes.len() > 2000);
        assert!(
            compiled.warnings.is_empty(),
            "expected no warnings: {:?}",
            compiled.warnings
        );

        // Broken math inside a list, quote, and table — plus 8 broken formulas — must all recover.
        let broken_math_md = "\
# Recovery test

- Item with bad math $\\notarealcommandA$
> Quote with bad math $\\notarealcommandB$

| Col |
| --- |
| $\\notarealcommandC$ |

$\\notarealcommandD$ $\\notarealcommandE$ $\\notarealcommandF$ $\\notarealcommandG$ $\\notarealcommandH$
";
        let recovered = compile_pdf_bytes(
            &typst_path,
            staging_base.path(),
            broken_math_md,
            "Math",
            &PdfDefaults::default(),
            &HashMap::new(),
            None,
        )
        .expect("8 broken formulas across containers should recover cleanly");
        assert!(recovered.bytes.starts_with(b"%PDF-"));
        assert_eq!(recovered.warnings.len(), 8);

        // Corrupt PNG (valid PNG magic header, garbage body) must recover to a placeholder box.
        let img_dir = tempfile::tempdir().unwrap();
        let corrupt_png = img_dir.path().join("broken.png");
        fs::write(
            &corrupt_png,
            [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 1, 2, 3],
        )
        .unwrap();
        let mut resolved = HashMap::new();
        resolved.insert(
            "broken.png".into(),
            Some(corrupt_png.to_string_lossy().into_owned()),
        );
        let recovered_img = compile_pdf_bytes(
            &typst_path,
            staging_base.path(),
            "Before\n\n![[broken.png|300]]\n\nAfter\n",
            "Image",
            &PdfDefaults::default(),
            &resolved,
            None,
        )
        .expect("corrupt PNG should recover cleanly to a placeholder");
        assert!(recovered_img.bytes.starts_with(b"%PDF-"));
        assert!(!recovered_img.warnings.is_empty());

        // Math with `\label` + `\eqref` must not break compilation.
        let eqref_md =
            "$$x \\label{eq:a}$$\n\nSee $\\eqref{eq:a}$ and $\\ref{eq:a}$ and $\\cite{knuth}$.\n";
        let eqref_pdf = compile_pdf_bytes(
            &typst_path,
            staging_base.path(),
            eqref_md,
            "EqRef",
            &PdfDefaults::default(),
            &HashMap::new(),
            None,
        )
        .expect("formulas with \\eqref/\\ref/\\cite should compile cleanly");
        assert!(eqref_pdf.bytes.starts_with(b"%PDF-"));
        assert!(!eqref_pdf.warnings.is_empty());

        // Live watch session renders multi-page SVGs, handles an early edit during
        // the first compile, and shrinks cleanly when shortened.
        let (tx, rx) = mpsc::channel();
        let mut session = WatchSession::start(
            "main".into(),
            "sess-1".into(),
            typst_path,
            staging_base.path(),
            move |event| {
                let _ = tx.send(event);
            },
        )
        .expect("watch session should start");

        session
            .update(
                "# Initial\n",
                "Watch",
                &PdfDefaults::default(),
                &HashMap::new(),
                None,
            )
            .expect("initial watch update should succeed");
        thread::sleep(Duration::from_millis(50));
        session
            .update(
                "# Page One\n\n<!-- pagebreak -->\n\n# Page Two\n",
                "Watch",
                &PdfDefaults::default(),
                &HashMap::new(),
                None,
            )
            .expect("early edit during first compile should succeed");

        let mut saw_two_pages = false;
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            if let Ok(event) = rx.recv_timeout(Duration::from_millis(200)) {
                if event.session_id == "sess-1" && event.page_count == 2 && event.error.is_none() {
                    saw_two_pages = true;
                    break;
                }
            }
        }
        assert!(
            saw_two_pages,
            "expected 2 rendered SVG pages after early edit"
        );
        let svg1 = session.read_page(1).expect("page 1 should be readable");
        assert!(String::from_utf8_lossy(&svg1).contains("<svg"));

        session
            .update(
                "# Only Page One\n",
                "Watch",
                &PdfDefaults::default(),
                &HashMap::new(),
                None,
            )
            .expect("shrink update should succeed");

        let mut saw_one_page = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(event) = rx.recv_timeout(Duration::from_millis(200)) {
                if event.session_id == "sess-1" && event.page_count == 1 && event.error.is_none() {
                    saw_one_page = true;
                    break;
                }
            }
        }
        assert!(saw_one_page, "expected document to shrink to 1 SVG page");
        session.stop();
    }
}
