use std::{
    fs,
    io::{BufWriter, Read, Write},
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

use crate::agentd::{ApiError, Client, accepted, understood};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::open_workspace_file;

const STALLED_AFTER: Duration = Duration::from_secs(10);
const MAX_IMAGE: usize = 8 * 1024 * 1024;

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

#[derive(Debug, Deserialize, Serialize)]
pub struct VideoThumbnail {
    pub data: Option<String>,
    pub duration: Option<f64>,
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
        #[cfg(any(windows, target_os = "linux"))]
        if let Some(kind) = preview_type(path)
            && let Some(file) = self.open_local_file(path)
        {
            let name = path.to_owned();
            if let Ok(Some(preview)) = tokio::task::spawn_blocking(move || local_preview(file, name, kind)).await {
                return Ok(preview);
            }
        }
        // Older daemons ignore the extra query parameter and return the usual JSON preview.
        let url = route("/preview", path) + "&image=binary";
        let request = self.request(Method::GET, &url)?.timeout(STALLED_AFTER).header("accept-encoding", "gzip");
        let response = accepted(request.send().await?).await?;
        let binary = response.headers().get("content-type").is_some_and(|kind| kind == "application/octet-stream");
        if binary {
            return image_preview(path, &bounded_body(response, MAX_IMAGE + 32 * 1024).await?);
        }
        // Older servers send Base64 in JSON, which can take a third more space than the image.
        let body = bounded_body(response, 12 * 1024 * 1024).await?;
        serde_json::from_slice(&body).map_err(|error| ApiError::Refused(format!("Invalid Library preview: {error}")))
    }

    /// Use the same workspace and permissions as Save, without writing a copy to Downloads.
    pub async fn library_document(&self, path: &str) -> Result<Vec<u8>, ApiError> {
        let ext = Path::new(path).extension().and_then(|value| value.to_str()).unwrap_or_default().to_ascii_lowercase();
        if !matches!(ext.as_str(), "pdf" | "xlsx" | "docx" | "pptx" | "zip") {
            return Err(ApiError::Refused("No document preview for this file type.".into()));
        }
        let request = self.request(Method::GET, &route("/content", path))?.timeout(STALLED_AFTER);
        bounded_body(accepted(request.send().await?).await?, 5_000_000).await
    }

    pub async fn library_video_thumbnail(&self, path: &str) -> Result<VideoThumbnail, ApiError> {
        understood(self.call(Method::GET, &route("/thumbnail", path), None).await?)
    }

    pub async fn delete_library_file(&self, path: &str) -> Result<(), ApiError> {
        match self.call(Method::DELETE, &route("", path), None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    fn open_local_file(&self, path: &str) -> Option<fs::File> {
        open_workspace_file(&self.local_workspace()?, path)
    }

    /// Never replaces a file in the folder: a name that is taken gets a number.
    pub async fn save_library_file(&self, path: &str, folder: &Path) -> Result<PathBuf, ApiError> {
        let name = Path::new(path).file_name().ok_or_else(|| ApiError::Refused(format!("{path} is not a file")))?;
        #[cfg(any(windows, target_os = "linux"))]
        if let Some(source) = self.open_local_file(path) {
            let size = source.metadata()?.len();
            let wanted = folder.join(name);
            return tokio::task::spawn_blocking(move || copy_local(source, size, &wanted))
                .await
                .map_err(|error| ApiError::Storage(error.to_string()))?;
        }
        let request = self.request(Method::GET, &route("/content", path))?.header("accept-encoding", "gzip");
        let mut content = timeout(STALLED_AFTER, async { accepted(request.send().await?).await }).await.map_err(|_| stalled())??;
        let mut file = download(folder)?;
        if compressed(&content)? {
            file.write_all(&bounded_body(content, 8 * 1024 * 1024).await?)?;
        } else {
            let mut output = BufWriter::with_capacity(256 * 1024, file.as_file_mut());
            while let Some(chunk) = timeout(STALLED_AFTER, content.chunk()).await.map_err(|_| stalled())?? {
                output.write_all(&chunk)?;
            }
            output.flush()?;
        }
        keep(file, &folder.join(name))
    }
}

fn compressed(response: &reqwest::Response) -> Result<bool, ApiError> {
    match response.headers().get("content-encoding") {
        None => Ok(false),
        Some(value) if value == "identity" => Ok(false),
        Some(value) if value == "gzip" => Ok(true),
        _ => Err(ApiError::Refused("Unsupported Library transfer encoding.".into())),
    }
}

// Only previews and small compressed documents are buffered. Ordinary downloads stream to disk.
async fn bounded_body(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, ApiError> {
    let gzip = compressed(&response)?;
    let capacity = limit + if gzip { 32 * 1024 } else { 0 };
    let mut bytes = Vec::with_capacity(response.content_length().unwrap_or(0).min(capacity as u64) as usize);
    while let Some(chunk) = timeout(STALLED_AFTER, response.chunk()).await.map_err(|_| stalled())?? {
        if chunk.len() > capacity - bytes.len() {
            return Err(ApiError::Refused("Library response exceeded the size limit.".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    if gzip { decompress(&bytes, limit) } else { Ok(bytes) }
}

fn decompress(bytes: &[u8], limit: usize) -> Result<Vec<u8>, ApiError> {
    let mut decoded = Vec::new();
    flate2::read::MultiGzDecoder::new(bytes).take(limit as u64 + 1).read_to_end(&mut decoded)?;
    if decoded.len() > limit {
        return Err(ApiError::Refused("Compressed Library response exceeded the size limit.".into()));
    }
    Ok(decoded)
}

fn image_preview(path: &str, frame: &[u8]) -> Result<FilePreview, ApiError> {
    use base64::{Engine as _, prelude::BASE64_STANDARD};
    let invalid = || ApiError::Refused("The image preview is incomplete or invalid.".into());
    let end = frame.iter().position(|&byte| byte == b'\n').ok_or_else(invalid)?;
    let file: LibraryFile = serde_json::from_slice(&frame[..end]).map_err(|_| invalid())?;
    let bytes = &frame[end + 1..];
    if file.path != path || !file.r#type.starts_with("image/") || file.size != bytes.len() as u64 || bytes.len() > MAX_IMAGE {
        return Err(invalid());
    }
    Ok(FilePreview { file, preview: Preview::Image { data: BASE64_STANDARD.encode(bytes) } })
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

#[cfg(any(windows, target_os = "linux"))]
fn preview_type(path: &str) -> Option<&'static str> {
    Some(match Path::new(path).extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "htm" | "html" => "text/html",
        "md" => "text/markdown",
        "txt" => "text/plain",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

#[cfg(any(windows, target_os = "linux"))]
fn local_preview(file: fs::File, path: String, kind: &str) -> Option<FilePreview> {
    use base64::{Engine as _, prelude::BASE64_STANDARD};
    #[cfg(target_os = "linux")]
    use std::os::unix::fs::MetadataExt;
    #[cfg(windows)]
    use std::os::windows::fs::MetadataExt;
    use time::{OffsetDateTime, macros::format_description};

    let stat = file.metadata().ok()?;
    // Node's fs.Stats.mtime rounds fractional milliseconds when creating the Date in the listing.
    #[cfg(windows)]
    let millis = (i128::from(stat.last_write_time()) - 116_444_736_000_000_000) as f64 / 10_000.0;
    #[cfg(target_os = "linux")]
    let millis = stat.mtime() as f64 * 1_000.0 + stat.mtime_nsec() as f64 / 1_000_000.0;
    let modified = OffsetDateTime::from_unix_timestamp_nanos((millis + 0.5).floor() as i128 * 1_000_000).ok()?;
    let modified_at = modified.format(format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z")).ok()?;
    let size = stat.len();
    let image = kind.starts_with("image/");
    let limit = if image { 8 * 1024 * 1024 } else { 256 * 1024 };
    let mut bytes = Vec::with_capacity(size.min(limit) as usize + 1);
    file.take(limit + 1).read_to_end(&mut bytes).ok()?;
    let truncated = bytes.len() > limit as usize;
    bytes.truncate(limit as usize);
    let preview = if image {
        if truncated { Preview::None { reason: NoPreview::TooLarge } } else { Preview::Image { data: BASE64_STANDARD.encode(bytes) } }
    } else if bytes.contains(&0) {
        Preview::None { reason: NoPreview::NotSupported }
    } else {
        let text = String::from_utf8(bytes).ok()?;
        Preview::Text { text: text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text), truncated }
    };
    Some(FilePreview { file: LibraryFile { path, r#type: kind.to_owned(), size, modified_at }, preview })
}

#[cfg(target_os = "linux")]
pub(crate) fn workspace_root(workspace: &crate::agentd::LocalFiles) -> Option<fs::File> {
    use rustix::fs::{CWD, Mode, OFlags, ResolveFlags, openat2};
    use std::os::unix::fs::MetadataExt;
    let root = &workspace.root;
    if !root.is_absolute() {
        return None;
    }
    let dir = openat2(CWD, root, OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC, Mode::empty(), ResolveFlags::NO_SYMLINKS).ok()?;
    let dir = fs::File::from(dir);
    let stat = dir.metadata().ok()?;
    (format!("{}:{}", stat.dev(), stat.ino()) == workspace.identity).then_some(dir)
}

#[cfg(target_os = "linux")]
fn open_workspace_file(workspace: &crate::agentd::LocalFiles, path: &str) -> Option<fs::File> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    let dir = workspace_root(workspace)?;
    if path.len() > 4096 || path.split('/').any(|part| matches!(part, "" | "." | "..")) {
        return None;
    }
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOCTTY;
    let file = fs::File::from(openat2(dir, path, flags, Mode::empty(), ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS).ok()?);
    file.metadata().ok()?.is_file().then_some(file)
}

#[cfg(any(windows, target_os = "linux"))]
fn copy_local(source: fs::File, size: u64, wanted: &Path) -> Result<PathBuf, ApiError> {
    use std::io::copy;
    let mut file = download(wanted.parent().unwrap())?;
    #[cfg(windows)]
    let mut reader = std::io::BufReader::with_capacity(512 * 1024, source.take(size));
    #[cfg(target_os = "linux")]
    let mut reader = source.take(size);
    if copy(&mut reader, file.as_file_mut())? != size {
        return Err(ApiError::Storage("the file was cut short while it was copied".into()));
    }
    keep(file, wanted)
}

fn download(folder: &Path) -> std::io::Result<NamedTempFile> {
    fs::create_dir_all(folder)?;
    let mut builder = Builder::new();
    #[cfg(unix)]
    builder.permissions(Permissions::from_mode(0o666));
    builder.prefix(".skydocked-").tempfile_in(folder)
}

fn keep(mut file: NamedTempFile, wanted: &Path) -> Result<PathBuf, ApiError> {
    file.as_file().sync_all()?;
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

#[cfg(test)]
mod transfer_tests {
    use super::*;

    #[test]
    fn compressed_documents_require_a_complete_stream_and_bounded_output() {
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gzip.write_all(b"hello").unwrap();
        let bytes = gzip.finish().unwrap();
        assert_eq!(decompress(&bytes, 5).unwrap(), b"hello");
        assert!(decompress(&bytes, 4).is_err());
        assert!(decompress(&bytes[..bytes.len() - 1], 5).is_err());
        assert!(decompress(&[bytes.as_slice(), b"trailing garbage"].concat(), 30).is_err());
    }

    #[test]
    fn binary_images_require_matching_metadata_and_complete_bytes() {
        let header = br#"{"path":"photo.png","type":"image/png","size":3,"modifiedAt":"2026-12-01T00:00:00.000Z"}"#;
        let frame = [header.as_slice(), b"\n\0\n\xff"].concat();
        let result = image_preview("photo.png", &frame).unwrap();
        assert_eq!(result.preview, Preview::Image { data: "AAr/".into() });
        assert!(image_preview("photo.png", header).is_err());
        assert!(image_preview("other.png", &frame).is_err());
        assert!(image_preview("photo.png", &frame[..frame.len() - 1]).is_err());
        assert!(image_preview("photo.png", b"{}\nimage").is_err());
    }
}

#[cfg(all(target_os = "linux", test))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn preview_dates_round_to_the_nearest_millisecond_like_the_listing() {
        use std::time::{Duration, UNIX_EPOCH};
        let file = tempfile::tempfile().unwrap();
        for (micros, expected) in [(999_499, "1970-01-01T00:00:00.999Z"), (999_500, "1970-01-01T00:00:01.000Z")] {
            file.set_modified(UNIX_EPOCH + Duration::from_micros(micros)).unwrap();
            let shown = local_preview(file.try_clone().unwrap(), "notes.txt".into(), "text/plain").unwrap();
            assert_eq!(shown.file.modified_at, expected);
        }
    }

    #[test]
    fn local_reads_reject_symlinks_and_non_files() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("workspace");
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::write(root.join("docs/report.pdf"), b"report").unwrap();
        fs::write(home.path().join("outside"), b"other").unwrap();
        symlink(&root, home.path().join("linked-root")).unwrap();
        symlink("docs", root.join("link")).unwrap();
        symlink("docs/report.pdf", root.join("alias")).unwrap();
        symlink("../outside", root.join("escape")).unwrap();
        use std::os::unix::fs::MetadataExt;
        let stat = fs::metadata(&root).unwrap();
        let mut workspace =
            crate::agentd::LocalFiles { root: home.path().join("linked-root"), identity: format!("{}:{}", stat.dev(), stat.ino()) };
        assert!(open_workspace_file(&workspace, "docs/report.pdf").is_none());
        workspace.root = root;
        for path in [
            "",
            ".",
            "docs",
            "../outside",
            "docs/../docs/report.pdf",
            "docs//report.pdf",
            "/outside",
            "alias",
            "link/report.pdf",
            "escape",
            "missing",
        ] {
            assert!(open_workspace_file(&workspace, path).is_none(), "{path}");
        }
        assert!(open_workspace_file(&workspace, "docs/report.pdf").is_some());
        workspace.identity = "0:0".to_owned();
        assert!(open_workspace_file(&workspace, "docs/report.pdf").is_none());
    }

    #[test]
    fn local_copies_stop_at_the_original_size_and_discard_partial_files() {
        let home = tempfile::tempdir().unwrap();
        let src = home.path().join("source");
        let folder = home.path().join("downloads");
        let dest = folder.join("report.pdf");
        fs::write(&src, b"firstmore").unwrap();
        let source = || fs::File::open(&src).unwrap();
        assert!(copy_local(source(), 12, &dest).is_err());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        assert_eq!(copy_local(source(), 5, &dest).unwrap(), dest);
        let next = copy_local(source(), 9, &dest).unwrap();
        assert_eq!(next, folder.join("report (1).pdf"));
        assert_eq!(fs::read(dest).unwrap(), b"first");
        assert_eq!(fs::read(next).unwrap(), b"firstmore");
    }
}
