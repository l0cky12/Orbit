//! Checks one release channel for a newer Skydocked, and installs it only when its signature verifies.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime, Url};
use tauri_plugin_updater::{Error, Updater, UpdaterExt};

const RELEASES: &str = "https://github.com/l0cky12/grok-bot-clone/releases";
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
    Ok(app.updater_builder().endpoints(vec![channel.endpoint()])?.build()?)
}

pub async fn check(updater: &Updater) -> Result<Option<Offer>, Problem> {
    let offer = updater.check().await?.map(|update| Offer {
        version: update.version,
        notes: update.body.unwrap_or_default(),
        date: update.raw_json.get("pub_date").and_then(|date| date.as_str()).map(str::to_owned),
    });
    Ok(offer)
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
