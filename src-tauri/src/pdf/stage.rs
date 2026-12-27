//! Staging directory management: template, vendored `mitex`, and copied images.
//!
//! Typst runs with `--root` pointed at this staging folder. We always **copy**
//! validated image bytes in (never symlink), because Typst follows symlinks
//! outside `--root`.

use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_IMAGE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_TEMPLATE_BYTES: u64 = 256 * 1024;
const TEMPLATE_TYP: &str = include_str!("template.typ");

/// Starter `.typ` configuration file created when the user clicks "Create template file…".
pub const STARTER_USER_TEMPLATE: &str = r#"// Custom Typst PDF settings for Pero.
// Reference this file in a note's frontmatter with:
//   pdf-template: pdf-style.typ
//
// Everything inside `setup(body)` overrides Pero's built-in PDF style,
// similar to a LaTeX preamble.

#let setup(body) = {
  // Base text font and size
  // set text(font: ("New Computer Modern", "Georgia"), size: 10.5pt)

  // Page margins (e.g. (x: 2.2cm, y: 2.2cm) or 2cm)
  // set page(margin: (x: 2.4cm, y: 2.4cm))

  // Line height (`leading`) and gap between paragraphs (`spacing`)
  set par(leading: 0.78em, spacing: 1.15em)

  // Heading sizes and spacing around headings
  show heading.where(level: 1): set text(size: 14.5pt)
  show heading.where(level: 1): set block(above: 1.9em, below: 0.85em, sticky: true)

  show heading.where(level: 2): set text(size: 12.5pt)
  show heading.where(level: 2): set block(above: 1.6em, below: 0.7em, sticky: true)

  show heading.where(level: 3): set text(size: 11pt)
  show heading.where(level: 3): set block(above: 1.3em, below: 0.55em, sticky: true)

  // List spacing
  // set list(spacing: 0.65em)
  // set enum(spacing: 0.65em)

  body
}
"#;

const MITEX_FILES: &[(&str, &[u8])] = &[
    ("typst.toml", include_bytes!("mitex/typst.toml")),
    ("lib.typ", include_bytes!("mitex/lib.typ")),
    ("mitex.typ", include_bytes!("mitex/mitex.typ")),
    ("mitex.wasm", include_bytes!("mitex/mitex.wasm")),
    ("specs/mod.typ", include_bytes!("mitex/specs/mod.typ")),
    (
        "specs/prelude.typ",
        include_bytes!("mitex/specs/prelude.typ"),
    ),
    (
        "specs/latex/standard.typ",
        include_bytes!("mitex/specs/latex/standard.typ"),
    ),
];

/// Image formats Typst can embed natively.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TypstImageKind {
    Png,
    Jpg,
    Gif,
    Webp,
    Svg,
}

impl TypstImageKind {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
            Self::Svg => "svg",
        }
    }
}

/// Inspects file bytes to determine the true image format. A JPEG renamed to
/// `.png` would crash Typst if staged with the wrong extension.
pub fn detect_image_kind(bytes: &[u8]) -> Option<TypstImageKind> {
    if bytes.len() >= 8 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        return Some(TypstImageKind::Png);
    }
    if bytes.len() >= 3 && bytes[..3] == [0xFF, 0xD8, 0xFF] {
        return Some(TypstImageKind::Jpg);
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some(TypstImageKind::Gif);
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(TypstImageKind::Webp);
    }
    // Check for UTF-8 SVG near the beginning of the file.
    let prefix = &bytes[..bytes.len().min(1024)];
    if !prefix.contains(&0) {
        if let Ok(text) = std::str::from_utf8(prefix) {
            let trimmed = text.trim_start_matches('\u{feff}').trim_start();
            if trimmed.starts_with("<svg")
                || (trimmed.starts_with("<?xml") && trimmed.contains("<svg"))
                || (trimmed.starts_with("<!DOCTYPE svg") || trimmed.starts_with("<!doctype svg"))
            {
                return Some(TypstImageKind::Svg);
            }
        }
    }
    None
}

/// Outcome of attempting to stage a local image file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StagedImage {
    /// Relative path inside the staging root (e.g. `images/<hash>.png`).
    Ready(String),
    /// Human-readable reason to display in a placeholder box.
    Unsupported(String),
}

pub struct StagingDir {
    pub root: PathBuf,
    pub package_dir: PathBuf,
    pub cache_dir: PathBuf,
    images_dir: PathBuf,
    /// Maps `(source_path, size, mtime_nanos)` to staged relative path.
    copied: HashMap<(String, u64, u128), String>,
    /// Tracks the last staged custom `.typ` template `(path, size, mtime_nanos)`.
    staged_template: Option<(String, u64, u128)>,
}

impl StagingDir {
    /// Creates an isolated staging workspace inside `<base_dir>/run-<pid>-<nanos>`.
    pub fn create(base_dir: &Path) -> Result<Self, String> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = base_dir.join(format!("run-{}-{stamp}", std::process::id()));
        let images_dir = root.join("images");
        let package_dir = root.join("packages");
        let cache_dir = root.join("cache");

        fs::create_dir_all(&images_dir)
            .map_err(|error| format!("Could not create PDF staging folder: {error}"))?;
        fs::create_dir_all(&cache_dir)
            .map_err(|error| format!("Could not create PDF cache folder: {error}"))?;

        fs::write(root.join("template.typ"), TEMPLATE_TYP)
            .map_err(|error| format!("Could not write PDF template: {error}"))?;

        let mitex_root = package_dir.join("preview").join("mitex").join("0.2.6");
        for (rel, bytes) in MITEX_FILES {
            let target = mitex_root.join(rel);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("Could not prepare math package folder: {error}"))?;
            }
            fs::write(&target, bytes)
                .map_err(|error| format!("Could not write math package file: {error}"))?;
        }

        Ok(Self {
            root,
            package_dir,
            cache_dir,
            images_dir,
            copied: HashMap::new(),
            staged_template: None,
        })
    }

    /// Stages a user-supplied `.typ` configuration file as `user-template.typ`.
    /// Validates extension, size, and UTF-8 text, and always copies bytes (never symlinks).
    pub fn stage_template(&mut self, source_path: Option<&str>) -> Result<bool, String> {
        let dest = self.root.join("user-template.typ");
        let Some(source_path) = source_path.filter(|s| !s.trim().is_empty()) else {
            self.staged_template = None;
            let _ = fs::remove_file(&dest);
            return Ok(false);
        };

        let path = Path::new(source_path);
        let is_typ = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("typ"));
        if !is_typ {
            return Err("Custom PDF templates must be `.typ` files.".into());
        }

        let metadata = fs::metadata(path)
            .map_err(|_| format!("Custom template not found: {}", file_label(path)))?;
        if !metadata.is_file() {
            return Err(format!("Custom template not found: {}", file_label(path)));
        }
        if metadata.len() > MAX_TEMPLATE_BYTES {
            return Err(format!(
                "Custom template exceeds Pero's 256 KB limit: {}",
                file_label(path)
            ));
        }

        let mtime = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let key = (source_path.to_string(), metadata.len(), mtime);
        if self.staged_template.as_ref() == Some(&key) && dest.is_file() {
            return Ok(true);
        }

        let bytes =
            fs::read(path).map_err(|error| format!("Could not read custom template: {error}"))?;
        if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
            return Err(format!(
                "Custom template must be valid UTF-8 text: {}",
                file_label(path)
            ));
        }
        fs::write(&dest, &bytes)
            .map_err(|error| format!("Could not stage custom template: {error}"))?;
        self.staged_template = Some(key);
        Ok(true)
    }

    /// Stages a local image by copying its verified bytes into `images/`.
    /// Reuses an existing copy when path, size, and mtime are unchanged.
    pub fn stage_image(&mut self, source_path: &str) -> StagedImage {
        let path = Path::new(source_path);
        let metadata = match fs::metadata(path) {
            Ok(meta) if meta.is_file() => meta,
            _ => return StagedImage::Unsupported(format!("Missing image: {}", file_label(path))),
        };
        if metadata.len() > MAX_IMAGE_BYTES {
            return StagedImage::Unsupported(format!(
                "Image exceeds 32 MB limit: {}",
                file_label(path)
            ));
        }
        let mtime = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let key = (source_path.to_string(), metadata.len(), mtime);
        if let Some(relative) = self.copied.get(&key) {
            if self.root.join(relative).is_file() {
                return StagedImage::Ready(relative.clone());
            }
        }

        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(_) => {
                return StagedImage::Unsupported(format!(
                    "Could not read image: {}",
                    file_label(path)
                ))
            }
        };
        let Some(kind) = detect_image_kind(&bytes) else {
            return StagedImage::Unsupported(format!(
                "Unsupported image format for PDF: {}",
                file_label(path)
            ));
        };

        let hash = hash_key(source_path, metadata.len(), mtime);
        let filename = format!("{hash}.{}", kind.extension());
        let relative = format!("images/{filename}");
        let dest = self.images_dir.join(&filename);
        if !dest.is_file() && fs::write(&dest, &bytes).is_err() {
            return StagedImage::Unsupported(format!("Could not copy image: {}", file_label(path)));
        }
        self.copied.insert(key, relative.clone());
        StagedImage::Ready(relative)
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn file_label(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn hash_key(path: &str, size: u64, mtime: u128) -> String {
    use std::fmt::Write;
    let mut hasher = Sha256::new();
    hasher.update(path.as_bytes());
    hasher.update(size.to_le_bytes());
    hasher.update(mtime.to_le_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(24);
    for byte in &digest[..12] {
        write!(out, "{byte:02x}").expect("writing to String cannot fail");
    }
    out
}

/// Removes leftover `run-*` staging folders from previous app runs,
/// terminating any orphaned `typst` watcher process recorded in `watcher.pid`.
pub fn cleanup_stale_runs(base_dir: &Path) {
    let Ok(entries) = fs::read_dir(base_dir) else {
        return;
    };
    let current_prefix = format!("run-{}-", std::process::id());
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("run-") && !name.starts_with(&current_prefix) {
            let path = entry.path();
            terminate_recorded_watcher(&path);
            let _ = fs::remove_dir_all(&path);
        }
    }
}

/// Best-effort cleanup of an orphaned `typst` watcher after an earlier crash.
/// Checks that the recorded PID actually belongs to `typst` before signaling it.
fn terminate_recorded_watcher(run_dir: &Path) {
    let Ok(text) = fs::read_to_string(run_dir.join("watcher.pid")) else {
        return;
    };
    let Ok(pid) = text.trim().parse::<u32>() else {
        return;
    };
    if pid <= 1 || pid == std::process::id() {
        return;
    }

    #[cfg(unix)]
    {
        let pid_str = pid.to_string();
        let is_typst = std::process::Command::new("ps")
            .args(["-p", &pid_str, "-o", "comm="])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .is_some_and(|out| {
                String::from_utf8_lossy(&out.stdout)
                    .to_ascii_lowercase()
                    .contains("typst")
            });
        if is_typst {
            let _ = std::process::Command::new("kill")
                .args(["-TERM", &pid_str])
                .status();
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let pid_str = pid.to_string();
        let is_typst = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid_str}"), "/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()
            .filter(|out| out.status.success())
            .is_some_and(|out| {
                String::from_utf8_lossy(&out.stdout)
                    .to_ascii_lowercase()
                    .contains("typst.exe")
            });
        if is_typst {
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid_str, "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn detects_real_image_format_from_bytes() {
        assert_eq!(
            detect_image_kind(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0]),
            Some(TypstImageKind::Png)
        );
        assert_eq!(
            detect_image_kind(&[0xFF, 0xD8, 0xFF, 0xE0]),
            Some(TypstImageKind::Jpg)
        );
        assert_eq!(detect_image_kind(b"GIF89a..."), Some(TypstImageKind::Gif));
        assert_eq!(
            detect_image_kind(b"RIFF\x00\x00\x00\x00WEBP"),
            Some(TypstImageKind::Webp)
        );
        assert_eq!(
            detect_image_kind(b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"),
            Some(TypstImageKind::Svg)
        );
        // BMP is rejected cleanly.
        assert_eq!(detect_image_kind(b"BM\x00\x00\x00\x00"), None);
    }

    #[test]
    fn stages_mislabeled_jpeg_with_jpg_extension_and_rejects_bmp() {
        let base = tempdir().unwrap();
        let src = tempdir().unwrap();
        let fake_png = src.path().join("photo.png");
        fs::write(&fake_png, [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]).unwrap();
        let bmp = src.path().join("old.bmp");
        fs::write(&bmp, b"BM12345678").unwrap();

        let mut staging = StagingDir::create(base.path()).unwrap();
        assert!(staging.root.join("template.typ").is_file());
        assert!(staging
            .package_dir
            .join("preview/mitex/0.2.6/mitex.wasm")
            .is_file());

        let staged = staging.stage_image(fake_png.to_str().unwrap());
        match staged {
            StagedImage::Ready(rel) => {
                assert!(rel.ends_with(".jpg"), "expected .jpg, got {rel}");
                assert!(staging.root.join(&rel).is_file());
            }
            other => panic!("expected Ready, got {other:?}"),
        }

        let rejected = staging.stage_image(bmp.to_str().unwrap());
        assert!(matches!(rejected, StagedImage::Unsupported(_)));
    }
}
