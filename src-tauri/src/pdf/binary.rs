//! Finds a working Typst binary and configures it to run safely offline.

use serde::Serialize;
use std::{
    env,
    ffi::OsStr,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};

static CACHED_TYPST: Mutex<Option<FoundTypst>> = Mutex::new(None);

pub const PINNED_VERSION: &str = "0.15.1";
const MIN_VERSION: (u32, u32, u32) = (0, 15, 0);

#[cfg(windows)]
pub const BINARY_NAME: &str = "typst.exe";
#[cfg(not(windows))]
pub const BINARY_NAME: &str = "typst";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BinarySource {
    Managed,
    System,
}

impl BinarySource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Managed => "managed",
            Self::System => "system",
        }
    }
}

#[derive(Clone, Debug)]
pub struct FoundTypst {
    pub path: PathBuf,
    pub version: String,
    pub source: BinarySource,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypstStatus {
    pub available: bool,
    pub version: Option<String>,
    pub source: Option<String>,
    pub download_supported: bool,
    pub download_size_mb: u32,
}

/// Where Pero keeps its own downloaded Typst binary.
pub fn managed_binary_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join("typst")
        .join(PINNED_VERSION)
        .join(BINARY_NAME)
}

/// Removes Windows' `\\?\` prefix, which some command-line tools reject.
pub fn clean_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(stripped) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{stripped}"));
        }
        if let Some(stripped) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path.to_path_buf()
}

/// Creates a `Command` that never flashes a console window on Windows and
/// drops any inherited `TYPST_*` environment variables.
pub fn base_command(program: &Path) -> Command {
    let mut command = Command::new(clean_path(program));
    for (key, _) in env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("TYPST_")
        {
            command.env_remove(key);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Creates a Typst `Command` locked down to the staging folder with no network access.
pub fn sandboxed_command(
    program: &Path,
    subcommand: &str,
    staging_root: &Path,
    package_dir: &Path,
    cache_dir: &Path,
) -> Command {
    let mut command = base_command(program);
    command.current_dir(clean_path(staging_root));
    // Point proxies at the discard port so Typst cannot fetch packages over the network.
    for var in [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
    ] {
        command.env(var, "http://127.0.0.1:9");
    }
    command.env("NO_PROXY", "");
    command.env("no_proxy", "");
    command.arg(subcommand);
    command.arg("--package-path");
    command.arg(clean_path(package_dir));
    command.arg("--package-cache-path");
    command.arg(clean_path(cache_dir));
    command
}

/// Parses `typst 0.15.1 (...)` into `("0.15.1", (0, 15, 1))`.
pub fn parse_version(output: &str) -> Option<(String, (u32, u32, u32))> {
    let line = output.lines().next()?.trim();
    let rest = line.strip_prefix("typst")?.trim();
    let token = rest.split_whitespace().next()?;
    let core = token.split('-').next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((token.to_string(), (major, minor, patch)))
}

/// Runs `<candidate> --version` and returns its version string if it meets the minimum.
pub fn probe_version(candidate: &Path) -> Result<String, String> {
    if !candidate.is_file() {
        return Err("Typst binary was not found at this path.".into());
    }
    let output = base_command(candidate)
        .arg("--version")
        .output()
        .map_err(|error| format!("Could not run Typst: {error}"))?;
    if !output.status.success() {
        return Err("Typst returned an error when checking its version.".into());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let Some((version, parsed)) = parse_version(&stdout) else {
        return Err(format!(
            "Could not understand Typst's version output: {}",
            stdout.trim()
        ));
    };
    if parsed < MIN_VERSION {
        return Err(format!(
            "Typst {version} is too old. Pero needs Typst {}.{}.{} or newer.",
            MIN_VERSION.0, MIN_VERSION.1, MIN_VERSION.2
        ));
    }
    Ok(version)
}

fn system_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths) {
            // Skip relative PATH entries (such as `.` or empty segments).
            if dir.is_absolute() {
                candidates.push(dir.join(BINARY_NAME));
            }
        }
    }

    // Apps launched from Finder or a desktop launcher often have a minimal PATH.
    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(BINARY_NAME));
        candidates.push(PathBuf::from("/usr/local/bin").join(BINARY_NAME));
    }
    #[cfg(target_os = "linux")]
    {
        candidates.push(PathBuf::from("/usr/local/bin").join(BINARY_NAME));
        candidates.push(PathBuf::from("/usr/bin").join(BINARY_NAME));
    }

    if let Some(home) = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        candidates.push(home.join(".cargo").join("bin").join(BINARY_NAME));
        #[cfg(target_os = "linux")]
        candidates.push(home.join(".local").join("bin").join(BINARY_NAME));
    }

    // Remove duplicates while preserving priority order.
    let mut seen = Vec::<PathBuf>::new();
    candidates.retain(|candidate| {
        if seen.iter().any(|other| other == candidate) {
            false
        } else {
            seen.push(candidate.clone());
            true
        }
    });
    candidates
}

/// Clears the cached Typst discovery result (for example after installing).
pub fn clear_cache() {
    if let Ok(mut guard) = CACHED_TYPST.lock() {
        *guard = None;
    }
}

/// Finds Pero's managed Typst binary first, then falls back to a system install.
/// Successful lookups are cached so updates do not re-run `typst --version`.
pub fn find_typst(app_data_dir: &Path) -> Option<FoundTypst> {
    let managed = managed_binary_path(app_data_dir);
    if let Ok(guard) = CACHED_TYPST.lock() {
        if let Some(ref cached) = *guard {
            if cached.path.is_file()
                && (cached.source == BinarySource::Managed || !managed.is_file())
            {
                return Some(cached.clone());
            }
        }
    }

    let found = if let Ok(version) = probe_version(&managed) {
        Some(FoundTypst {
            path: managed,
            version,
            source: BinarySource::Managed,
        })
    } else {
        system_candidates().into_iter().find_map(|candidate| {
            if candidate.file_name() == Some(OsStr::new(BINARY_NAME)) {
                probe_version(&candidate).ok().map(|version| FoundTypst {
                    path: candidate,
                    version,
                    source: BinarySource::System,
                })
            } else {
                None
            }
        })
    };

    if let Some(ref found) = found {
        if let Ok(mut guard) = CACHED_TYPST.lock() {
            *guard = Some(found.clone());
        }
    }
    found
}

pub fn status(app_data_dir: &Path) -> TypstStatus {
    let download_supported = super::install::current_asset().is_some();
    let download_size_mb = super::install::current_asset()
        .map(|asset| asset.approx_size_mb)
        .unwrap_or(0);
    match find_typst(app_data_dir) {
        Some(found) => TypstStatus {
            available: true,
            version: Some(found.version),
            source: Some(found.source.as_str().to_string()),
            download_supported,
            download_size_mb,
        },
        None => TypstStatus {
            available: false,
            version: None,
            source: None,
            download_supported,
            download_size_mb,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_typst_version_lines() {
        assert_eq!(
            parse_version("typst 0.15.1 (abcdef01)\n"),
            Some(("0.15.1".into(), (0, 15, 1)))
        );
        assert_eq!(
            parse_version("typst 0.15.0-rc1"),
            Some(("0.15.0-rc1".into(), (0, 15, 0)))
        );
        assert_eq!(parse_version("something else"), None);
    }

    #[test]
    fn rejects_older_typst_versions() {
        let (_, parsed) = parse_version("typst 0.12.0").unwrap();
        assert!(parsed < MIN_VERSION);
        let (_, parsed) = parse_version("typst 0.15.1").unwrap();
        assert!(parsed >= MIN_VERSION);
    }
}
