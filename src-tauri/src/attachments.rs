use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};

use base64::{Engine as _, prelude::BASE64_STANDARD};
use reqwest::{Method, header::CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, PhysicalPosition, Window, async_runtime};
use url::form_urlencoded;

use crate::{
    agentd::{ApiError, Client, accepted, understood},
    windows::MAIN,
};

#[cfg(target_os = "linux")]
pub(crate) mod picker;

#[cfg(target_os = "linux")]
#[derive(Deserialize)]
pub(crate) struct Batch {
    pub(crate) id: String,
    pub(crate) count: usize,
}

const SAVE_LIMIT: Duration = Duration::from_secs(600);

const MAX_FILES: usize = 10;
const MAX_SIZE: u64 = 100_000_000;
const CHUNK_BYTES: usize = 1_000_000;

static NEXT_ID: AtomicU32 = AtomicU32::new(0);

/// Where somebody dropped files on a window. Each file follows under its id when it is read.
#[derive(Clone, Serialize)]
struct FileDrop {
    x: f64,
    y: f64,
    ids: Vec<u32>,
}

#[derive(Clone, Serialize)]
struct FileChunk {
    id: u32,
    data: String,
}

#[derive(Clone, Serialize)]
struct DroppedFile {
    id: u32,
    name: String,
    size: u64,
    ok: bool,
}

/// WebKitGTK does not let a page read dropped files, so the shell does. The page hears of the drop before the first
/// file is read, so that the files go to the Bot they were dropped on. Quick Chat takes no files.
pub fn send_drop(window: &Window, at: PhysicalPosition<f64>, paths: &[PathBuf]) {
    let files = numbered(paths);
    let ids = files.iter().map(|(id, _)| *id).collect();
    let drop = FileDrop { x: at.x, y: at.y, ids };
    if window.emit_to(window.label(), "files-dropped", drop).is_err() || window.label() != MAIN {
        return;
    }
    let window = window.clone();
    async_runtime::spawn_blocking(move || {
        let send = |chunk| window.emit_to(window.label(), "file-chunk", chunk).map_err(io::Error::other);
        for file in read_all(files, send) {
            let _ = window.emit_to(window.label(), "file-read", file);
        }
    });
}

/// A dropped link arrives as a path too, but not as an absolute one.
fn numbered(paths: &[PathBuf]) -> Vec<(u32, PathBuf)> {
    let files = paths.iter().filter(|path| path.is_absolute());
    files.map(|path| (NEXT_ID.fetch_add(1, Ordering::Relaxed), path.clone())).collect()
}

fn read_all(files: Vec<(u32, PathBuf)>, mut send: impl FnMut(FileChunk) -> io::Result<()>) -> impl Iterator<Item = DroppedFile> {
    files.into_iter().enumerate().map(move |(index, (id, path))| {
        let name = path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned();
        let size = if index < MAX_FILES { read(&path, id, &mut send).ok() } else { None };
        DroppedFile { id, name, size: size.unwrap_or(1), ok: size.is_some_and(|n| n <= MAX_SIZE) }
    })
}

fn read(path: &Path, id: u32, send: &mut impl FnMut(FileChunk) -> io::Result<()>) -> io::Result<u64> {
    // The window puts this character in place of bytes that are not UTF-8, so the path can name another file.
    if path.to_string_lossy().contains(char::REPLACEMENT_CHARACTER) {
        return Err(io::ErrorKind::InvalidFilename.into());
    }
    let about = fs::metadata(path)?;
    if !about.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let size = about.len();
    if size > MAX_SIZE {
        return Ok(size);
    }
    let mut file = File::open(path)?;
    let mut left = size as usize;
    let mut bytes = vec![0; left.min(CHUNK_BYTES)];
    while left > 0 {
        let chunk = &mut bytes[..left.min(CHUNK_BYTES)];
        file.read_exact(chunk)?;
        send(FileChunk { id, data: BASE64_STANDARD.encode(&*chunk) })?;
        left -= chunk.len();
    }
    Ok(size)
}

#[derive(Deserialize)]
struct Saved {
    path: String,
}

impl Client {
    /// Saves a file for a message in the workspace and returns its path there.
    pub async fn save_attachment(&self, name: &str, data: &[u8]) -> Result<String, ApiError> {
        if data.len() as u64 > MAX_SIZE {
            return Err(ApiError::Refused("Attachments can be up to 100 MB.".into()));
        }
        let query = form_urlencoded::Serializer::new(String::new()).append_pair("name", name).finish();
        let request = self
            .request(Method::PUT, &format!("/v1/attachments?{query}"))?
            .timeout(SAVE_LIMIT)
            .header(CONTENT_TYPE, "application/octet-stream")
            .body(data.to_vec());
        let saved: Saved = understood(accepted(request.send().await?).await?.json().await?)?;
        Ok(saved.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drop_skips_folders_links_and_oversized_files() {
        let folder = tempfile::tempdir().unwrap();
        let file = |name: &str, content: &[u8]| {
            let path = folder.path().join(name);
            fs::write(&path, content).unwrap();
            path
        };
        let huge = file("huge.pdf", b"%PDF-1.7\n");
        File::options().write(true).open(&huge).unwrap().set_len(MAX_SIZE + 1).unwrap();
        let paths = [
            file("a b.bin", &[0, 127, 128, 255]),
            file("empty.txt", &[]),
            huge,
            folder.path().to_path_buf(),
            folder.path().join("gone.txt"),
            file("caf\u{fffd}.txt", b"another file"),
            PathBuf::from("https://example.com/page"),
        ];
        let mut chunks = Vec::new();
        let read: Vec<_> = read_all(numbered(&paths), |chunk| {
            chunks.push((chunk.id, chunk.data));
            Ok(())
        })
        .collect();
        let found: Vec<_> = read.iter().map(|file| (file.name.as_str(), file.size, file.ok)).collect();
        let folder_name = folder.path().file_name().unwrap().to_str().unwrap();
        let unread = [(folder_name, 1, false), ("gone.txt", 1, false), ("caf\u{fffd}.txt", 1, false)];
        assert_eq!(found[..3], [("a b.bin", 4, true), ("empty.txt", 0, true), ("huge.pdf", MAX_SIZE + 1, false)]);
        assert_eq!(found[3..], unread);
        assert_eq!(chunks, [(read[0].id, "AH+A/w==".to_owned())]);
    }

    #[test]
    fn a_100_mb_drop_arrives_in_bounded_chunks() {
        let file = tempfile::NamedTempFile::new().unwrap();
        file.as_file().set_len(100_000_000).unwrap();
        let mut received = 0;
        let read = read_all(vec![(42, file.path().to_owned())], |chunk| {
            assert_eq!(chunk.id, 42);
            let bytes = BASE64_STANDARD.decode(chunk.data).unwrap();
            assert!(bytes.len() <= CHUNK_BYTES);
            received += bytes.len();
            Ok(())
        })
        .next()
        .unwrap();
        assert!(read.ok);
        assert_eq!(read.size, 100_000_000);
        assert_eq!(received, 100_000_000);
    }

    #[test]
    fn a_drop_that_fails_after_one_chunk_is_unreadable() {
        let file = tempfile::NamedTempFile::new().unwrap();
        file.as_file().set_len(CHUNK_BYTES as u64 + 1).unwrap();
        let read = read_all(vec![(42, file.path().to_owned())], |_| file.as_file().set_len(0)).next().unwrap();
        assert!(!read.ok);
    }

    #[test]
    fn only_as_many_files_as_a_message_can_have_are_read() {
        let folder = tempfile::tempdir().unwrap();
        let paths: Vec<_> = (0..12).map(|at| folder.path().join(format!("{at}.txt"))).collect();
        paths.iter().for_each(|path| fs::write(path, "x").unwrap());
        let mut count = 0;
        let read: Vec<_> = read_all(numbered(&paths), |_| {
            count += 1;
            Ok(())
        })
        .collect();
        assert_eq!((read.len(), read.iter().filter(|file| file.ok).count(), count), (12, 10, 10));
    }
}
