use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{Emitter, PhysicalPosition, Window, async_runtime};

use crate::{
    agentd::{ApiError, Client, understood},
    windows::MAIN,
};

const SAVE_LIMIT: Duration = Duration::from_secs(30);

/// The page refuses more files and larger files (app/src/core/attachments/files.ts), and the first bytes tell it the type.
const MAX_FILES: usize = 10;
const MAX_SIZE: u64 = 10_000_000;
const HEAD_BYTES: u64 = 4096;

static NEXT_ID: AtomicU32 = AtomicU32::new(0);

/// Where somebody dropped files on a window. Each file follows under its id when it is read.
#[derive(Clone, Serialize)]
struct FileDrop {
    x: f64,
    y: f64,
    ids: Vec<u32>,
}

#[derive(Clone, Serialize)]
struct DroppedFile {
    id: u32,
    name: String,
    size: u64,
    /// One character for each byte, or nothing when the file was not read.
    data: Option<String>,
}

/// WebKitGTK does not let a page read dropped files, so the shell does. The page hears of the drop before the first
/// file is read, so that the files go to the Bot they were dropped on. Quick Chat takes no files.
pub fn send_drop(window: &Window, at: PhysicalPosition<f64>, paths: &[PathBuf]) {
    let files = numbered(paths);
    let ids = files.iter().map(|(id, _)| *id).collect();
    let _ = window.emit_to(window.label(), "files-dropped", FileDrop { x: at.x, y: at.y, ids });
    if window.label() != MAIN {
        return;
    }
    let window = window.clone();
    async_runtime::spawn_blocking(move || {
        for file in read_all(files) {
            let _ = window.emit_to(window.label(), "file-read", file);
        }
    });
}

/// A dropped link arrives as a path too, but not as an absolute one.
fn numbered(paths: &[PathBuf]) -> Vec<(u32, PathBuf)> {
    let files = paths.iter().filter(|path| path.is_absolute());
    files.map(|path| (NEXT_ID.fetch_add(1, Ordering::Relaxed), path.clone())).collect()
}

fn read_all(files: Vec<(u32, PathBuf)>) -> impl Iterator<Item = DroppedFile> {
    files.into_iter().enumerate().map(|(index, (id, path))| {
        let name = path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned();
        let content = if index < MAX_FILES { read(&path).ok() } else { None };
        let (size, data) = content.map_or((1, None), |(size, bytes)| (size, Some(text_of(&bytes))));
        DroppedFile { id, name, size, data }
    })
}

/// Each byte as the character 256 above it. JSON escapes none of those, while a zero byte as itself takes six bytes,
/// and a page does not get an event of some hundred megabytes.
fn text_of(bytes: &[u8]) -> String {
    bytes.iter().filter_map(|byte| char::from_u32(0x100 + u32::from(*byte))).collect()
}

fn read(path: &Path) -> io::Result<(u64, Vec<u8>)> {
    // The window puts this character in place of bytes that are not UTF-8, so the path can name another file.
    if path.to_string_lossy().contains(char::REPLACEMENT_CHARACTER) {
        return Err(io::ErrorKind::InvalidFilename.into());
    }
    let about = fs::metadata(path)?;
    if !about.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let size = about.len();
    let mut bytes = Vec::new();
    File::open(path)?.take(if size > MAX_SIZE { HEAD_BYTES } else { size }).read_to_end(&mut bytes)?;
    Ok((size, bytes))
}

#[derive(Deserialize)]
struct Saved {
    path: String,
}

impl Client {
    /// Saves a file for a message in the workspace and returns its path there. The data is Base64.
    pub async fn save_attachment(&self, name: &str, data: &str) -> Result<String, ApiError> {
        let body = json!({ "name": name, "data": data });
        let saved: Saved = understood(self.call_within(SAVE_LIMIT, Method::POST, "/v1/attachments", Some(body)).await?)?;
        Ok(saved.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drop_is_read_without_folders_links_and_the_rest_of_a_large_file() {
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
            huge,
            folder.path().to_path_buf(),
            folder.path().join("gone.txt"),
            file("caf\u{fffd}.txt", b"another file"),
            PathBuf::from("https://example.com/page"),
        ];
        let read: Vec<_> = read_all(numbered(&paths)).collect();
        let found: Vec<_> =
            read.iter().map(|file| (file.name.as_str(), file.size, file.data.as_ref().map(|data| data.chars().count()))).collect();
        let folder_name = folder.path().file_name().unwrap().to_str().unwrap();
        let unread = [(folder_name, 1, None), ("gone.txt", 1, None), ("caf\u{fffd}.txt", 1, None)];
        assert_eq!(found[..2], [("a b.bin", 4, Some(4)), ("huge.pdf", MAX_SIZE + 1, Some(4096))]);
        assert_eq!(found[2..], unread);
        assert_eq!(read[0].data.as_deref(), Some("\u{100}\u{17f}\u{180}\u{1ff}"));
    }

    #[test]
    fn only_as_many_files_as_a_message_can_have_are_read() {
        let folder = tempfile::tempdir().unwrap();
        let paths: Vec<_> = (0..12).map(|at| folder.path().join(format!("{at}.txt"))).collect();
        paths.iter().for_each(|path| fs::write(path, "x").unwrap());
        let read: Vec<_> = read_all(numbered(&paths)).collect();
        assert_eq!((read.len(), read.iter().filter(|file| file.data.is_some()).count()), (12, 10));
    }
}
