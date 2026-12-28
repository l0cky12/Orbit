use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

#[cfg(unix)]
use std::{fs::Permissions, os::unix::fs::PermissionsExt};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use tempfile::{Builder, NamedTempFile};
use tokio::time::timeout;
use url::form_urlencoded;

use crate::agentd::{ApiError, Client, understood};

const STALLED_AFTER: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFile {
    pub path: String,
    pub r#type: String,
    pub size: u64,
    pub modified_at: String,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct LibraryFiles {
    pub files: Vec<LibraryFile>,
    pub truncated: bool,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct FilePreview {
    pub file: LibraryFile,
    pub preview: Preview,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Preview {
    Text { text: String, truncated: bool },
    Image { data: String },
    None { reason: NoPreview },
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NoPreview {
    TooLarge,
    NotSupported,
}

impl Client {
    pub async fn library_files(&self) -> Result<LibraryFiles, ApiError> {
        understood(self.call(Method::GET, "/v1/library", None).await?)
    }

    pub async fn preview_library_file(&self, path: &str) -> Result<FilePreview, ApiError> {
        understood(self.call(Method::GET, &route("/preview", path), None).await?)
    }

    pub async fn delete_library_file(&self, path: &str) -> Result<(), ApiError> {
        match self.call(Method::DELETE, &route("", path), None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    /// Never replaces a file in the folder: a name that is taken gets a number.
    pub async fn save_library_file(&self, path: &str, folder: &Path) -> Result<PathBuf, ApiError> {
        let name = Path::new(path).file_name().ok_or_else(|| ApiError::Refused(format!("{path} is not a file")))?;
        let mut content = timeout(STALLED_AFTER, self.open(&route("/content", path))).await.map_err(|_| stalled())??;
        fs::create_dir_all(folder)?;
        let mut builder = Builder::new();
        #[cfg(unix)]
        builder.permissions(Permissions::from_mode(0o666));
        let mut file = builder.prefix(".orbit-").tempfile_in(folder)?;
        while let Some(chunk) = timeout(STALLED_AFTER, content.chunk()).await.map_err(|_| stalled())?? {
            file.write_all(&chunk)?;
        }
        file.as_file().sync_all()?;
        keep(file, &folder.join(name))
    }
}

/// A Linux desktop that never set up its user folders names no Downloads folder.
pub fn downloads_folder(named: Option<PathBuf>, home: Option<PathBuf>) -> Result<PathBuf, ApiError> {
    named.or_else(|| Some(home?.join("Downloads"))).ok_or_else(|| ApiError::Storage("this computer has no Downloads folder".to_owned()))
}

fn route(action: &str, path: &str) -> String {
    let query = form_urlencoded::Serializer::new(String::new()).append_pair("path", path).finish();
    format!("/v1/library{action}?{query}")
}

fn stalled() -> ApiError {
    ApiError::Unreachable("agentd stopped sending the file".to_owned())
}

fn keep(mut file: NamedTempFile, wanted: &Path) -> Result<PathBuf, ApiError> {
    let mut target = wanted.to_owned();
    let mut number = 0;
    loop {
        match file.persist_noclobber(&target) {
            Ok(_) => return Ok(target),
            Err(refused) if refused.error.kind() == std::io::ErrorKind::AlreadyExists => file = refused.file,
            Err(refused) => return Err(refused.error.into()),
        }
        number += 1;
        target = numbered(wanted, number);
    }
}

fn numbered(wanted: &Path, number: u32) -> PathBuf {
    let mut name = wanted.file_stem().unwrap_or_default().to_owned();
    name.push(format!(" ({number})"));
    if let Some(extension) = wanted.extension() {
        name.push(".");
        name.push(extension);
    }
    wanted.with_file_name(name)
}
