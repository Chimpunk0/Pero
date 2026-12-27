//! Downloads, verifies, and unpacks the pinned official Typst binary.

use super::binary::{managed_binary_path, probe_version, BINARY_NAME, PINNED_VERSION};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tempfile::NamedTempFile;

/// Guards against two installs running at the same time in the same app.
static INSTALL_LOCK: Mutex<()> = Mutex::new(());

const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_BINARY_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Clone, Copy, Debug)]
pub struct ReleaseAsset {
    pub url: &'static str,
    pub sha256: &'static str,
    pub approx_size_mb: u32,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub phase: &'static str,
    pub downloaded: u64,
    pub total: Option<u64>,
}

/// Official `typst/typst` v0.15.1 release asset and verified SHA-256 digest for
/// this operating system and CPU architecture.
pub fn current_asset() -> Option<ReleaseAsset> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return Some(ReleaseAsset {
        url: "https://github.com/typst/typst/releases/download/v0.15.1/typst-aarch64-apple-darwin.tar.xz",
        sha256: "48f62ed034aa3a7978309579ac6ca00045e2ef0da73114e8af27cfd8e74dc05a",
        approx_size_mb: 16,
    });
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return Some(ReleaseAsset {
        url: "https://github.com/typst/typst/releases/download/v0.15.1/typst-x86_64-apple-darwin.tar.xz",
        sha256: "7f9fdd9584866245de9a79e0add8f9236fae6f40a8a45e2c4771ccc14db4e0fa",
        approx_size_mb: 17,
    });
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    return Some(ReleaseAsset {
        url: "https://github.com/typst/typst/releases/download/v0.15.1/typst-x86_64-unknown-linux-musl.tar.xz",
        sha256: "a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c",
        approx_size_mb: 17,
    });
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    return Some(ReleaseAsset {
        url: "https://github.com/typst/typst/releases/download/v0.15.1/typst-aarch64-unknown-linux-musl.tar.xz",
        sha256: "5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee",
        approx_size_mb: 16,
    });
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    return Some(ReleaseAsset {
        url: "https://github.com/typst/typst/releases/download/v0.15.1/typst-x86_64-pc-windows-msvc.zip",
        sha256: "19ce3551153c2fe7ee9fa2f95208310c8f4d3209fedb699e0333faf8913f6736",
        approx_size_mb: 19,
    });
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    return Some(ReleaseAsset {
        url: "https://github.com/typst/typst/releases/download/v0.15.1/typst-aarch64-pc-windows-msvc.zip",
        sha256: "4ab28e1b71ec3184d38d580ab797f499b6770d952b6b19167be5cea5c2662e14",
        approx_size_mb: 18,
    });
    #[allow(unreachable_code)]
    None
}

fn hex_digest(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(out, "{byte:02x}").expect("writing to String cannot fail");
    }
    out
}

/// Copies up to `limit` bytes from `reader` into `writer`, returning the SHA-256 hex digest.
fn copy_limited_with_hash(
    mut reader: impl Read,
    mut writer: impl Write,
    limit: u64,
    mut on_chunk: impl FnMut(u64),
) -> Result<(u64, String), String> {
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut written: u64 = 0;

    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| format!("Could not read downloaded data: {error}"))?;
        if count == 0 {
            break;
        }
        written = written
            .checked_add(count as u64)
            .ok_or_else(|| "The downloaded file is too large.".to_string())?;
        if written > limit {
            return Err("The downloaded archive exceeded Pero's safety size limit.".into());
        }
        hasher.update(&buffer[..count]);
        writer
            .write_all(&buffer[..count])
            .map_err(|error| format!("Could not write the downloaded archive: {error}"))?;
        on_chunk(written);
    }

    writer
        .flush()
        .map_err(|error| format!("Could not finish writing the downloaded archive: {error}"))?;
    Ok((written, hex_digest(&hasher.finalize())))
}

/// Copies up to `limit` bytes from `reader` into `writer`.
fn copy_limited(mut reader: impl Read, mut writer: impl Write, limit: u64) -> Result<u64, String> {
    let mut buffer = [0u8; 64 * 1024];
    let mut written: u64 = 0;
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| format!("Could not read the Typst archive: {error}"))?;
        if count == 0 {
            break;
        }
        written = written
            .checked_add(count as u64)
            .ok_or_else(|| "The Typst binary is too large.".to_string())?;
        if written > limit {
            return Err("The unpacked Typst binary exceeded Pero's safety size limit.".into());
        }
        writer
            .write_all(&buffer[..count])
            .map_err(|error| format!("Could not unpack the Typst binary: {error}"))?;
    }
    writer
        .flush()
        .map_err(|error| format!("Could not finish unpacking the Typst binary: {error}"))?;
    Ok(written)
}

#[cfg(unix)]
fn extract_binary_from_archive(archive_path: &Path, dest: &mut File) -> Result<(), String> {
    let file =
        File::open(archive_path).map_err(|error| format!("Could not open archive: {error}"))?;
    let decoder = lzma_rust2::XzReader::new(file, true);
    let mut archive = tar::Archive::new(decoder);
    let entries = archive
        .entries()
        .map_err(|error| format!("Could not read the Typst archive: {error}"))?;

    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not inspect archive entry: {error}"))?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry
            .path()
            .map_err(|error| format!("Could not read archive entry path: {error}"))?;
        if path.file_name().and_then(|name| name.to_str()) == Some(BINARY_NAME) {
            copy_limited(entry, dest, MAX_BINARY_BYTES)?;
            return Ok(());
        }
    }
    Err(format!(
        "The downloaded archive did not contain `{BINARY_NAME}`."
    ))
}

#[cfg(windows)]
fn extract_binary_from_archive(archive_path: &Path, dest: &mut File) -> Result<(), String> {
    let file =
        File::open(archive_path).map_err(|error| format!("Could not open archive: {error}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|error| format!("Could not read the Typst zip archive: {error}"))?;

    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("Could not inspect zip entry: {error}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(enclosed) = entry.enclosed_name() else {
            continue;
        };
        if enclosed.file_name().and_then(|name| name.to_str()) == Some(BINARY_NAME) {
            copy_limited(entry, dest, MAX_BINARY_BYTES)?;
            return Ok(());
        }
    }
    Err(format!(
        "The downloaded archive did not contain `{BINARY_NAME}`."
    ))
}

fn verify_and_unpack(
    archive_path: &Path,
    actual_sha256: &str,
    expected_sha256: &str,
    install_dir: &Path,
    verify_binary: bool,
) -> Result<PathBuf, String> {
    if !actual_sha256.eq_ignore_ascii_case(expected_sha256) {
        return Err(
            "The downloaded Typst archive failed its SHA-256 verification check and was discarded."
                .into(),
        );
    }

    fs::create_dir_all(install_dir)
        .map_err(|error| format!("Could not create the Typst folder: {error}"))?;

    let mut temp_bin = NamedTempFile::new_in(install_dir)
        .map_err(|error| format!("Could not create a temporary file for Typst: {error}"))?;
    extract_binary_from_archive(archive_path, temp_bin.as_file_mut())?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(temp_bin.path(), fs::Permissions::from_mode(0o755))
            .map_err(|error| format!("Could not mark Typst as executable: {error}"))?;
    }

    // Close the open write handle before executing or renaming (especially on Windows).
    let staged_path = temp_bin.into_temp_path();
    let final_path = install_dir.join(BINARY_NAME);

    if verify_binary {
        probe_version(&staged_path)?;
    }

    staged_path
        .persist(&final_path)
        .map_err(|error| format!("Could not move Typst into place: {}", error.error))?;

    Ok(final_path)
}

/// Downloads and installs the official pinned Typst binary into Pero's app data folder.
pub fn install_typst(
    app_data_dir: &Path,
    mut on_progress: impl FnMut(InstallProgress),
) -> Result<PathBuf, String> {
    let _guard = INSTALL_LOCK
        .lock()
        .map_err(|_| "Typst installation is unavailable right now.".to_string())?;

    let target_path = managed_binary_path(app_data_dir);
    if probe_version(&target_path).is_ok() {
        return Ok(target_path);
    }

    let asset = current_asset().ok_or_else(|| {
        format!(
            "Automatic Typst {PINNED_VERSION} download is not available for this system. Install Typst manually and reopen Pages view."
        )
    })?;

    let install_dir = target_path
        .parent()
        .ok_or_else(|| "Could not determine the Typst install folder.".to_string())?;
    fs::create_dir_all(install_dir)
        .map_err(|error| format!("Could not create the Typst folder: {error}"))?;

    // Use `ring` to avoid pulling in `aws-lc-sys`/CMake for Windows and universal macOS builds.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_global(Some(Duration::from_secs(300)))
        .user_agent(concat!("Pero/", env!("CARGO_PKG_VERSION")))
        .build();
    let agent: ureq::Agent = config.into();

    on_progress(InstallProgress {
        phase: "downloading",
        downloaded: 0,
        total: None,
    });

    let response = agent
        .get(asset.url)
        .call()
        .map_err(|error| format!("Could not download Typst: {error}"))?;

    let total = response
        .headers()
        .get("content-length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if let Some(len) = total {
        if len > MAX_ARCHIVE_BYTES {
            return Err("The remote Typst archive exceeded Pero's safety size limit.".into());
        }
    }

    let mut archive_file = NamedTempFile::new_in(install_dir)
        .map_err(|error| format!("Could not create a temporary download file: {error}"))?;

    let mut last_reported: u64 = 0;
    let (_, actual_sha256) = copy_limited_with_hash(
        response.into_body().into_reader(),
        archive_file.as_file_mut(),
        MAX_ARCHIVE_BYTES,
        |downloaded| {
            if downloaded.saturating_sub(last_reported) >= 256 * 1024 {
                last_reported = downloaded;
                on_progress(InstallProgress {
                    phase: "downloading",
                    downloaded,
                    total,
                });
            }
        },
    )?;

    on_progress(InstallProgress {
        phase: "verifying",
        downloaded: total.unwrap_or(last_reported),
        total,
    });

    let installed = verify_and_unpack(
        archive_file.path(),
        &actual_sha256,
        asset.sha256,
        install_dir,
        true,
    )?;

    super::binary::clear_cache();

    on_progress(InstallProgress {
        phase: "ready",
        downloaded: total.unwrap_or(last_reported),
        total,
    });

    Ok(installed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn copy_limited_rejects_oversized_streams() {
        let data = [b'a'; 128];
        let mut out = Vec::new();
        let err = copy_limited_with_hash(&data[..], &mut out, 64, |_| {}).unwrap_err();
        assert!(err.contains("safety size limit"));
    }

    #[test]
    fn rejects_wrong_sha256_before_unpacking() {
        let dir = tempdir().unwrap();
        let archive = dir.path().join("fake.archive");
        fs::write(&archive, b"not even a valid archive").unwrap();
        let err = verify_and_unpack(
            &archive,
            "0000000000000000000000000000000000000000000000000000000000000000",
            "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            dir.path(),
            false,
        )
        .unwrap_err();
        assert!(err.contains("SHA-256"));
    }

    #[cfg(unix)]
    fn build_tar_xz(entries: &[(&str, &[u8])]) -> (Vec<u8>, String) {
        let mut tar_bytes = Vec::new();
        {
            let mut builder = tar::Builder::new(&mut tar_bytes);
            for (name, content) in entries {
                let mut header = tar::Header::new_gnu();
                header.set_size(content.len() as u64);
                header.set_mode(0o755);
                header.set_cksum();
                builder.append_data(&mut header, *name, *content).unwrap();
            }
            builder.finish().unwrap();
        }
        let mut xz_bytes = Vec::new();
        {
            let mut encoder =
                lzma_rust2::XzWriter::new(&mut xz_bytes, lzma_rust2::XzOptions::with_preset(0))
                    .unwrap();
            encoder.write_all(&tar_bytes).unwrap();
            encoder.finish().unwrap();
        }
        let digest = hex_digest(&Sha256::digest(&xz_bytes));
        (xz_bytes, digest)
    }

    #[cfg(unix)]
    #[test]
    fn extracts_only_the_typst_binary_from_tar_xz() {
        let dir = tempdir().unwrap();
        let (archive_bytes, digest) = build_tar_xz(&[
            ("typst-0.15.1/README.md", b"readme"),
            (
                "typst-0.15.1/typst",
                b"#!/bin/sh\necho 'typst 0.15.1 (test)'\n",
            ),
        ]);
        let archive_path = dir.path().join("typst.tar.xz");
        fs::write(&archive_path, &archive_bytes).unwrap();

        let install_dir = dir.path().join("out");
        let installed =
            verify_and_unpack(&archive_path, &digest, &digest, &install_dir, true).unwrap();
        assert_eq!(installed, install_dir.join("typst"));
        assert!(!install_dir.join("README.md").exists());
        assert_eq!(probe_version(&installed).unwrap(), "0.15.1");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_archive_missing_typst_binary() {
        let dir = tempdir().unwrap();
        let (archive_bytes, digest) = build_tar_xz(&[("typst-0.15.1/README.md", b"readme")]);
        let archive_path = dir.path().join("typst.tar.xz");
        fs::write(&archive_path, &archive_bytes).unwrap();

        let err =
            verify_and_unpack(&archive_path, &digest, &digest, dir.path(), false).unwrap_err();
        assert!(err.contains("did not contain"));
    }

    #[cfg(windows)]
    fn build_zip(entries: &[(&str, &[u8])]) -> (Vec<u8>, String) {
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options = zip::write::SimpleFileOptions::default();
            for (name, content) in entries {
                writer.start_file(*name, options).unwrap();
                writer.write_all(content).unwrap();
            }
            writer.finish().unwrap();
        }
        let zip_bytes = cursor.into_inner();
        let digest = hex_digest(&Sha256::digest(&zip_bytes));
        (zip_bytes, digest)
    }

    #[cfg(windows)]
    #[test]
    fn extracts_only_the_typst_binary_from_zip() {
        let dir = tempdir().unwrap();
        let (archive_bytes, digest) = build_zip(&[
            ("typst-0.15.1/README.md", b"readme"),
            ("typst-0.15.1/typst.exe", b"fake-exe"),
        ]);
        let archive_path = dir.path().join("typst.zip");
        fs::write(&archive_path, &archive_bytes).unwrap();

        let install_dir = dir.path().join("out");
        let installed =
            verify_and_unpack(&archive_path, &digest, &digest, &install_dir, false).unwrap();
        assert_eq!(installed, install_dir.join("typst.exe"));
        assert!(!install_dir.join("README.md").exists());
        assert_eq!(fs::read(&installed).unwrap(), b"fake-exe");
    }
}
