//! Checks one release channel for a newer Skydocked, and installs it only when its signature verifies.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Manager, Runtime, Url};
use tauri_plugin_updater::{Error, Update, Updater, UpdaterBuilder, UpdaterExt};
use tempfile::NamedTempFile;

const RELEASES: &str = "https://github.com/l0cky12/Skydocked/releases";
const PLACEHOLDER_KEY: &str = "REPLACE_WITH_THE_UPDATER_PUBLIC_KEY";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReleaseChannel {
    Stable,
    Nightly,
}

impl ReleaseChannel {
    /// Stable reads the newest full release. Nightly reads the release that the rolling `nightly` tag points at.
    pub fn endpoint(self) -> Url {
        let path = match self {
            Self::Stable => "latest/download/latest.json",
            Self::Nightly if cfg!(windows) => "download/nightly/windows.json",
            Self::Nightly => "download/nightly/latest.json",
        };
        format!("{RELEASES}/{path}").parse().expect("the release address is a URL")
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Offer {
    pub version: String,
    pub notes: String,
    pub date: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub done: u64,
    pub total: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Trouble {
    /// This build carries the placeholder public key, so it could never verify an update.
    Unconfigured,
    /// The channel has no release manifest.
    Unpublished,
    Offline,
    /// The signature is missing, made by another key, names another version, or does not match the package.
    Signature,
    /// A Bot started to work after the user chose to restart. The download stays ready.
    Busy,
    /// The release changed between the check and the install.
    Changed,
    Failed,
}

#[derive(Debug, Serialize)]
pub struct Problem {
    pub kind: Trouble,
    pub message: String,
}

impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        let kind = match &error {
            Error::ReleaseNotFound => Trouble::Unpublished,
            Error::Reqwest(error) if error.is_connect() || error.is_timeout() => Trouble::Offline,
            Error::Minisign(_)
            | Error::Base64(_)
            | Error::SignatureUtf8(_)
            | Error::SignedVersionMismatch { .. }
            | Error::MissingSignedVersion => Trouble::Signature,
            _ => Trouble::Failed,
        };
        Self { kind, message: error.to_string() }
    }
}

pub fn for_channel<R: Runtime>(app: &AppHandle<R>, channel: ReleaseChannel) -> Result<Updater, Problem> {
    let configured = app.config().plugins.0.get("updater").and_then(|updater| updater.get("pubkey")).and_then(|key| key.as_str());
    if configured.is_none_or(|key| key == PLACEHOLDER_KEY) {
        let message = "this build has no public key for update signatures".to_owned();
        return Err(Problem { kind: Trouble::Unconfigured, message });
    }
    let mut builder = give_up_when_stalled(app.updater_builder().endpoints(vec![channel.endpoint()])?, Duration::from_secs(60));
    if cfg!(windows) && (channel == ReleaseChannel::Nightly) != crate::NIGHTLY {
        return Err(changed());
    }
    if cfg!(target_os = "linux") {
        builder = builder.executable_path(image(app)?).target("linux-x86_64-appimage");
    }
    Ok(builder.build()?)
}

/// The plugin sets no limit on a download. After a lost connection it would wait forever, and block every later check.
pub fn give_up_when_stalled(builder: UpdaterBuilder, limit: Duration) -> UpdaterBuilder {
    builder.configure_client(move |client| client.connect_timeout(limit).read_timeout(limit))
}

pub async fn check(updater: &Updater) -> Result<Option<Offer>, Problem> {
    Ok(updater.check().await?.map(offer))
}

fn offer(update: Update) -> Offer {
    Offer {
        version: update.version,
        notes: update.body.unwrap_or_default(),
        date: update.raw_json.get("pub_date").and_then(|date| date.as_str()).map(str::to_owned),
    }
}

/// Installs `version` only if the channel still offers it, so the user gets the release whose notes they read.
pub async fn install(updater: &Updater, version: &str, mut on_progress: impl FnMut(Progress)) -> Result<(), Problem> {
    let update = updater
        .check()
        .await?
        .filter(|update| update.version == version)
        .ok_or_else(|| Problem { kind: Trouble::Changed, message: format!("the channel no longer offers {version}") })?;
    let mut done = 0;
    update
        .download_and_install(
            |chunk, total| {
                done += chunk as u64;
                on_progress(Progress { done, total });
            },
            || {},
        )
        .await?;
    Ok(())
}

impl From<io::Error> for Problem {
    fn from(error: io::Error) -> Self {
        Self { kind: Trouble::Failed, message: error.to_string() }
    }
}

fn changed() -> Problem {
    Problem { kind: Trouble::Changed, message: "The update is no longer available at that version".into() }
}

/// Also true where `image` refuses to update, such as behind a link.
pub fn is_appimage<R: Runtime>(app: &AppHandle<R>) -> bool {
    #[cfg(target_os = "linux")]
    {
        let env = app.env();
        std::env::current_exe()
            .is_ok_and(|running| crate::autostart::program(running.clone(), env.appimage, env.appdir).is_appimage(&running))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        false
    }
}

pub fn image<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, Problem> {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        let running = std::env::current_exe()?;
        let env = app.env();
        if crate::autostart::program(running.clone(), env.appimage.clone(), env.appdir).is_appimage(&running)
            && let Some(path) = env.appimage.map(PathBuf::from)
            && path.is_absolute()
            && path.is_file()
            && !path.is_symlink()
        {
            return Ok(path);
        }
    }
    let _ = app;
    Err(Problem { kind: Trouble::Failed, message: "Updating needs the Linux x86_64 AppImage in a writable folder.".into() })
}

pub fn cache<R: Runtime>(app: &AppHandle<R>, channel: ReleaseChannel) -> Result<PathBuf, Problem> {
    let folder = crate::folder_in_use(app.path().app_cache_dir().map_err(io::Error::other)?);
    fs::create_dir_all(&folder)?;
    Ok(folder.join(match channel {
        ReleaseChannel::Stable => "stable.pending",
        ReleaseChannel::Nightly => "preview.pending",
    }))
}

// One rename commits the manifest and the already verified bytes together. A failed
// refresh leaves the previous download usable, even if the process was killed.
const MANIFEST_LIMIT: usize = 1024 * 1024;
const IMAGE_LIMIT: usize = 512 * 1024 * 1024;

fn is_package(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x7fELF") || (cfg!(windows) && bytes.starts_with(b"MZ"))
}

pub async fn stage(updater: &Updater, path: &Path, version: &str, mut on_progress: impl FnMut(Progress)) -> Result<Offer, Problem> {
    let update = updater.check().await?.filter(|update| update.version == version).ok_or_else(changed)?;
    let manifest = serde_json::to_vec(&update.raw_json).map_err(io::Error::other)?;
    if manifest.len() > MANIFEST_LIMIT {
        return Err(changed());
    }
    let mut done = 0;
    let bytes = update
        .download(
            |chunk, total| {
                done += chunk as u64;
                on_progress(Progress { done, total });
            },
            || {},
        )
        .await?;
    if bytes.len() > IMAGE_LIMIT || !is_package(&bytes) {
        return Err(changed());
    }
    let mut file = NamedTempFile::new_in(path.parent().unwrap())?;
    file.write_all(&(manifest.len() as u32).to_le_bytes())?;
    file.write_all(&manifest)?;
    file.write_all(&bytes)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|err| err.error)?;
    Ok(offer(update))
}

fn read_pending(updater: &Updater, path: &Path) -> Result<Option<(Update, Vec<u8>)>, Problem> {
    let mut file = match fs::File::open(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    let mut header = [0; 4];
    file.read_exact(&mut header)?;
    let length = u32::from_le_bytes(header) as usize;
    if length > MANIFEST_LIMIT {
        return Err(changed());
    }
    let mut manifest = vec![0; length];
    file.read_exact(&mut manifest)?;
    let Some(update) = updater.restore_update(serde_json::from_slice(&manifest).map_err(io::Error::other)?)? else {
        let _ = fs::remove_file(path);
        return Ok(None);
    };
    let mut bytes = Vec::new();
    file.take(IMAGE_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
    update.verify(&bytes)?;
    if bytes.len() > IMAGE_LIMIT || !is_package(&bytes) {
        return Err(changed());
    }
    Ok(Some((update, bytes)))
}

#[cfg(windows)]
pub async fn install_windows(
    updater: &Updater,
    path: &Path,
    version: &str,
    check: impl AsyncFnOnce() -> Result<(), Problem>,
) -> Result<(), Problem> {
    let (update, bytes) =
        read_pending(updater, path)?.filter(|(update, bytes)| update.version == version && bytes.starts_with(b"MZ")).ok_or_else(changed)?;
    check().await?;
    update.install(bytes)?;
    Ok(())
}

pub fn cached(updater: &Updater, path: &Path) -> Result<Option<Offer>, Problem> {
    match read_pending(updater, path) {
        Ok(pending) => Ok(pending.map(|(update, _)| offer(update))),
        Err(problem) => {
            let _ = fs::remove_file(path);
            Err(problem)
        }
    }
}

#[cfg(target_os = "linux")]
pub fn rehearse(database: Option<std::ffi::OsString>) -> bool {
    let Ok(running) = std::env::current_exe() else { return false };
    let library = running.parent().unwrap().join("../lib/skydocked");
    std::process::Command::new(library.join("node"))
        .arg(library.join("scripts/preview-check.mjs"))
        .args(database)
        .status()
        .is_ok_and(|status| status.success())
}

pub async fn activate(
    updater: &Updater,
    path: &Path,
    program: &Path,
    version: &str,
    check: impl AsyncFnOnce(&Path) -> Result<(), Problem>,
) -> Result<(), Problem> {
    let (_, bytes) = read_pending(updater, path)?.filter(|(update, _)| update.version == version).ok_or_else(changed)?;
    // Stage on the same filesystem. Neither running code nor the last working
    // image is truncated if the disk fills up or the app exits midway.
    let folder = program.parent().ok_or_else(changed)?;
    let mut next = NamedTempFile::new_in(folder)?;
    next.write_all(&bytes)?;
    next.as_file().set_permissions(program.metadata()?.permissions())?;
    next.as_file().sync_all()?;
    // Close the writable descriptor before Linux executes the candidate.
    let next = next.into_temp_path();
    check(&next).await?;
    let backup = tempfile::tempdir_in(folder)?;
    let link = backup.path().join("previous");
    fs::hard_link(program, &link)?;
    fs::rename(link, program.with_added_extension("previous"))?;
    next.persist(program).map_err(|err| err.error)?;
    let _ = fs::remove_file(path);
    Ok(())
}
