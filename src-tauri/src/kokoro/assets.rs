use std::{
    env::consts::ARCH,
    fs,
    io::{self, BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
    time::Duration,
};

use bzip2::read::BzDecoder;
use sha2::{Digest, Sha256};
use tar::Archive;
use tempfile::TempDir;
use tokio::{io::AsyncWriteExt, sync::watch, task::spawn_blocking};

use crate::voice::downloads::Progress;

use super::Answer;

pub const CANCELLED: &str = "The Kokoro Heart download was cancelled.";
pub const MODEL_FOLDER: &str = "kokoro-int8-multi-lang-v1_1";
pub const C_API: &str = "libsherpa-onnx-c-api.so";
pub const ONNX_RUNTIME: &str = "libonnxruntime.so";

struct Source {
    folder: &'static str,
    url: &'static str,
    bytes: u64,
    sha256: &'static str,
}

const MODEL: Source = Source {
    folder: MODEL_FOLDER,
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2",
    bytes: 147_082_503,
    sha256: "6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c",
};

const MODEL_FILES: &[(&str, u64)] = &[
    ("model.int8.onnx", 114_261_456),
    ("voices.bin", 53_790_720),
    ("tokens.txt", 1_111),
    ("espeak-ng-data/en_dict", 166_944),
    ("espeak-ng-data/lang/gmw/en-US", 257),
    ("espeak-ng-data/phondata", 550_424),
    ("espeak-ng-data/phonindex", 39_074),
    ("espeak-ng-data/phontab", 55_796),
];

#[derive(Clone, Copy)]
pub struct Runtime {
    source: &'static Source,
    libraries: &'static [(&'static str, u64, &'static str)],
}

impl Runtime {
    pub fn current() -> Answer<Self> {
        if !cfg!(target_os = "linux") {
            return Err("The Kokoro runtime is only available on Linux.".into());
        }
        // The Kokoro frontend in v1.13.8 supports the model pack's bundled eSpeak data.
        match ARCH {
            "x86_64" => Ok(Self {
                source: &Source {
                    folder: "sherpa-onnx-v1.13.8-linux-x64-shared-lib",
                    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-linux-x64-shared-lib.tar.bz2",
                    bytes: 9_816_899,
                    sha256: "3892d184be41027e18165e67f549cd4e4cdd8dcd73ac5579e97afd55e14e30b6",
                },
                libraries: &[
                    (C_API, 5_124_192, "b8351ca1632571ac108adbb317bcc4bf7cfe84b72690e3017316b0da3e1e344f"),
                    (ONNX_RUNTIME, 27_026_609, "4b3607aebd1784b26b6f9b20e4bd974c7ab8287043e4d095cb7d2cb40b5e566e"),
                ],
            }),
            "aarch64" => Ok(Self {
                source: &Source {
                    folder: "sherpa-onnx-v1.13.8-linux-aarch64-shared-cpu-lib",
                    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-linux-aarch64-shared-cpu-lib.tar.bz2",
                    bytes: 12_595_068,
                    sha256: "fb98b80628a383909bf83626daca2e0d0ffc93bf1f7d222eaaa4282b388f072f",
                },
                libraries: &[
                    (C_API, 4_613_032, "11378e1aea169aecb59a4d41ca8da6f5ee4f3614c34a4b908dd78de7646a518d"),
                    (ONNX_RUNTIME, 34_606_912, "cfc800d4438f15e8d9017521326776ca7117d8783cb847ccccc2fc61ac4d540f"),
                ],
            }),
            _ => Err(format!("Kokoro Heart has no download for {ARCH} computers.")),
        }
    }

    pub fn installed(self, folder: &Path) -> bool {
        let libraries = Path::new(self.source.folder).join("lib");
        self.libraries.iter().all(|(name, size, _)| real_file(folder, &libraries.join(name), *size))
            && MODEL_FILES.iter().all(|(name, size)| real_file(folder, &Path::new(MODEL_FOLDER).join(name), *size))
    }

    pub fn checked_library(self, folder: &Path) -> Answer<PathBuf> {
        if !self.installed(folder) {
            return Err("The Kokoro Heart installation is incomplete.".into());
        }
        let libraries = folder.join(self.source.folder).join("lib");
        for (name, _, expected) in self.libraries {
            let opened = fs::File::open(libraries.join(name)).map_err(|error| error.to_string())?;
            let mut file = BufReader::new(opened);
            let mut hash = Sha256::new();
            while let bytes = file.fill_buf().map_err(|error| error.to_string())?
                && !bytes.is_empty()
            {
                hash.update(bytes);
                let read = bytes.len();
                file.consume(read);
            }
            if !matches_hash(hash, expected) {
                return Err("A Kokoro Heart library failed its checksum. Remove Kokoro Heart and install it again.".into());
            }
        }
        Ok(libraries.join(C_API))
    }
}

fn real_file(folder: &Path, relative: &Path, bytes: u64) -> bool {
    let mut path = folder.to_owned();
    for part in relative {
        if !fs::symlink_metadata(&path).is_ok_and(|entry| entry.is_dir()) {
            return false;
        }
        path.push(part);
    }
    fs::symlink_metadata(path).is_ok_and(|entry| entry.is_file() && entry.len() == bytes)
}

pub async fn install(
    folder: &Path,
    runtime: Runtime,
    mut cancelled: watch::Receiver<bool>,
    mut progress: impl FnMut(Progress),
) -> Answer<TempDir> {
    let parent = folder.parent().ok_or("Kokoro Heart has no data folder.")?;
    let staging_error = |error| format!("Could not prepare the Kokoro Heart download: {error}");
    fs::create_dir_all(parent).map_err(staging_error)?;
    let stage = tempfile::Builder::new().prefix(".kokoro-download-").tempdir_in(parent).map_err(staging_error)?;
    let http = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| error.without_url().to_string())?;
    let total = MODEL.bytes + runtime.source.bytes;
    let mut done = 0;
    let mut shown = 0;
    progress(Progress { done, total });
    let mut arrived = |bytes| {
        done += bytes;
        let percent = done * 100 / total;
        if shown != percent {
            shown = percent;
            progress(Progress { done, total });
        }
    };
    let work = async {
        fetch(&http, runtime.source, &stage.path().join("runtime.tar.bz2"), &mut arrived).await?;
        fetch(&http, &MODEL, &stage.path().join("model.tar.bz2"), &mut arrived).await
    };
    tokio::select! {
        biased;
        _ = cancelled.wait_for(|cancelled| *cancelled) => return Err(CANCELLED.into()),
        result = work => result?,
    }

    // The task owns the private staging folder even if its caller is dropped during extraction.
    spawn_blocking(move || {
        for (file, source) in [("runtime.tar.bz2", runtime.source), ("model.tar.bz2", &MODEL)] {
            let path = stage.path().join(file);
            let extract = || {
                let compressed = BzDecoder::new(fs::File::open(&path)?);
                unpack(CancelledRead { compressed, cancelled: &cancelled }, stage.path(), source.folder)?;
                fs::remove_file(path)
            };
            extract().map_err(
                |error| {
                    if *cancelled.borrow() { CANCELLED.into() } else { format!("Could not unpack Kokoro Heart: {error}") }
                },
            )?;
        }
        if !runtime.installed(stage.path()) {
            return Err("The Kokoro Heart download is missing required files.".into());
        }
        Ok(stage)
    })
    .await
    .map_err(|error| format!("Could not unpack Kokoro Heart: {error}"))?
}

async fn fetch(http: &reqwest::Client, source: &Source, target: &Path, arrived: &mut impl FnMut(u64)) -> Answer {
    let failed = |error: reqwest::Error| format!("Could not download Kokoro Heart: {}", error.without_url());
    let damaged = "The Kokoro Heart download failed its checksum. Try downloading it again.";
    let mut response = http.get(source.url).send().await.and_then(reqwest::Response::error_for_status).map_err(failed)?;
    if response.content_length().is_some_and(|length| length != source.bytes) {
        return Err(damaged.into());
    }
    let writing = |error| format!("Could not save the Kokoro Heart download: {error}");
    let mut file = tokio::fs::File::create_new(target).await.map_err(writing)?;
    let mut hash = Sha256::new();
    let mut received = 0;
    while let Some(bytes) = response.chunk().await.map_err(failed)? {
        received += bytes.len() as u64;
        if received > source.bytes {
            return Err(damaged.into());
        }
        hash.update(&bytes);
        file.write_all(&bytes).await.map_err(writing)?;
        arrived(bytes.len() as u64);
    }
    if received != source.bytes || !matches_hash(hash, source.sha256) {
        return Err(damaged.into());
    }
    file.flush().await.map_err(writing)
}

fn matches_hash(hash: Sha256, expected: &str) -> bool {
    let actual: String = hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    actual == expected
}

struct CancelledRead<'a, R> {
    compressed: R,
    cancelled: &'a watch::Receiver<bool>,
}

impl<R: Read> Read for CancelledRead<'_, R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        if *self.cancelled.borrow() {
            return Err(io::Error::other(CANCELLED));
        }
        self.compressed.read(bytes)
    }
}

fn unpack(compressed: impl Read, target: &Path, folder: &str) -> io::Result<()> {
    for entry in Archive::new(compressed).entries()? {
        let mut entry = entry?;
        let path = entry.path()?;
        let mut parts = path.components();
        let in_folder = parts.next() == Some(Component::Normal(folder.as_ref())) && parts.all(|part| matches!(part, Component::Normal(_)));
        let kind = entry.header().entry_type();
        if !in_folder || !(kind.is_file() || kind.is_dir()) || !entry.unpack_in(target)? {
            return Err(io::Error::other("Unexpected Kokoro Heart archive entry"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn archive_with(path: &str, kind: tar::EntryType) -> Vec<u8> {
        let mut archive = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_ustar();
        // Set the field directly because the tar builder rejects traversal before writing.
        header.as_ustar_mut().unwrap().name[..path.len()].copy_from_slice(path.as_bytes());
        header.set_entry_type(kind);
        header.set_mode(0o600);
        header.set_size(0);
        header.set_link_name("/tmp").unwrap();
        header.set_cksum();
        archive.append(&header, io::empty()).unwrap();
        archive.into_inner().unwrap()
    }

    #[test]
    fn extraction_only_accepts_regular_entries_inside_the_expected_folder() {
        let data = tempfile::tempdir().unwrap();
        let good = archive_with("model/weights", tar::EntryType::Regular);
        unpack(good.as_slice(), data.path(), "model").unwrap();
        assert!(data.path().join("model/weights").is_file());
        for (path, kind) in [
            ("model/../escaped", tar::EntryType::Regular),
            ("/model/absolute", tar::EntryType::Regular),
            ("other/weights", tar::EntryType::Regular),
            ("model/link", tar::EntryType::Symlink),
            ("model/link", tar::EntryType::Link),
        ] {
            let bad = archive_with(path, kind);
            assert!(unpack(bad.as_slice(), data.path(), "model").is_err(), "{path} {kind:?}");
        }
        assert!(!data.path().join("escaped").exists());
        assert!(!data.path().join("model/link").exists());
    }

    #[tokio::test]
    async fn cancellation_before_the_first_byte_removes_the_staging_directory() {
        let data = tempfile::tempdir().unwrap();
        let runtime =
            Runtime { source: &Source { folder: "fixture", url: "https://example.invalid/runtime", bytes: 1, sha256: "" }, libraries: &[] };
        let (cancel, cancelled) = watch::channel(false);
        let result = install(&data.path().join("kokoro"), runtime, cancelled, |progress| {
            assert_eq!(progress.done, 0);
            assert_eq!(progress.total, MODEL.bytes + 1);
            cancel.send_replace(true);
        })
        .await;
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert!(data.path().read_dir().unwrap().next().is_none());
    }

    #[test]
    fn installed_file_checks_do_not_follow_links() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path();
        fs::create_dir(root.join("real")).unwrap();
        fs::write(root.join("real/weights"), b"1234").unwrap();
        #[cfg(unix)]
        let links_files = {
            use std::os::unix::fs::symlink;
            symlink(root.join("real"), root.join("alias")).unwrap();
            symlink(root.join("real/weights"), root.join("fake")).unwrap();
            true
        };
        // Any user of Windows can make a junction. A link to a file needs an administrator, which the Windows job in CI is.
        #[cfg(windows)]
        let links_files = {
            let link = std::process::Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/J"])
                .args([root.join("alias"), root.join("real")])
                .output();
            assert!(link.unwrap().status.success());
            std::os::windows::fs::symlink_file(root.join("real/weights"), root.join("fake")).is_ok()
        };
        assert!(real_file(root, Path::new("real/weights"), 4));
        assert!(!real_file(root, Path::new("real/weights"), 5));
        assert!(root.join("alias/weights").exists());
        assert!(!real_file(root, Path::new("alias/weights"), 4));
        assert_eq!(root.join("fake").exists(), links_files);
        assert!(!real_file(root, Path::new("fake"), 4));
    }
}
