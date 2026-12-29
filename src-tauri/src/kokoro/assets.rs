use std::{
    env::consts::ARCH,
    fs,
    io::{self, BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
    time::Duration,
};

use bzip2::read::BzDecoder;
use reqwest::{
    StatusCode,
    header::{CONTENT_RANGE, RANGE},
};
use sha2::{Digest, Sha256};
use tar::Archive;
use tempfile::TempDir;
use tokio::{io::AsyncWriteExt, sync::watch, task::spawn_blocking};

use crate::voice::downloads::Progress;

use super::{Answer, Pack};

pub const CANCELLED: &str = "The offline voice download was cancelled.";
const STAGE: &str = ".kokoro-download-";
pub const C_API: &str = "libsherpa-onnx-c-api.so";
pub const ONNX_RUNTIME: &str = "libonnxruntime.so";

struct Source<'a> {
    folder: &'static str,
    url: &'a str,
    bytes: u64,
    sha256: &'static str,
}

const LEGACY: Source<'static> = Source {
    folder: "kokoro-int8-multi-lang-v1_1",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2",
    bytes: 147_082_503,
    sha256: "6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c",
};

const PIPER: Source<'static> = Source {
    folder: "vits-piper-en_US-kristin-medium",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-kristin-medium.tar.bz2",
    bytes: 67_259_230,
    sha256: "c2206f572df2956c50b1ae3367eebce3853c663e890cba8048cd62b1e4dbe6c7",
};

const KITTEN: Source<'static> = Source {
    folder: "kitten-nano-en-v0_8-int8",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kitten-nano-en-v0_8-int8.tar.bz2",
    bytes: 31_220_690,
    sha256: "6fa5be852612ce761094ba74ee6123b4fc4acfefa79bf64dc63acae4a83af2fd",
};

const KOKORO: Source<'static> = Source {
    folder: "kokoro-multi-lang-v1_0",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2",
    bytes: 349_894_751,
    sha256: "554078e536e7f426be00f3bda601307dbc26b3baa3607af962abe61fe167c25c",
};

impl Pack {
    fn source(self) -> &'static Source<'static> {
        match self {
            Self::Kokoro => &KOKORO,
            Self::Piper => &PIPER,
            Self::Kitten => &KITTEN,
            Self::Legacy => &LEGACY,
        }
    }

    pub fn model_folder(self) -> &'static str {
        self.source().folder
    }

    pub fn weights(self) -> (&'static str, u64) {
        match self {
            Self::Kokoro => ("model.onnx", 325_560_556),
            Self::Legacy => ("model.int8.onnx", 114_261_456),
            Self::Piper => ("en_US-kristin-medium.onnx", 63_531_507),
            Self::Kitten => ("model.int8.onnx", 24_370_878),
        }
    }

    fn files(self) -> &'static [(&'static str, u64)] {
        match self {
            Self::Piper => &[("tokens.txt", 940)],
            Self::Kitten => &[("tokens.txt", 1_064), ("voices.bin", 3_276_800)],
            Self::Legacy => &[("tokens.txt", 1_111), ("voices.bin", 53_790_720)],
            Self::Kokoro => &[("tokens.txt", 687), ("voices.bin", 28_200_960), ("espeak-ng-data/lang/gmw/en", 140)],
        }
    }

    fn extraction_budget(self) -> u64 {
        match self {
            Self::Kokoro => 415_000_000,
            Self::Legacy => 200_000_000,
            Self::Piper => 100_000_000,
            Self::Kitten => 55_000_000,
        }
    }
}

const ESPEAK_FILES: &[(&str, u64)] = &[
    ("espeak-ng-data/en_dict", 166_944),
    ("espeak-ng-data/lang/gmw/en-US", 257),
    ("espeak-ng-data/phondata", 550_424),
    ("espeak-ng-data/phonindex", 39_074),
    ("espeak-ng-data/phontab", 55_796),
];

#[derive(Clone, Copy)]
pub struct Runtime {
    source: &'static Source<'static>,
    libraries: &'static [(&'static str, u64, &'static str)],
}

impl Runtime {
    pub fn current() -> Answer<Self> {
        if !cfg!(target_os = "linux") {
            return Err("Offline voices are only available on Linux.".into());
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
            _ => Err(format!("Offline voices have no download for {ARCH} computers.")),
        }
    }

    pub fn installed(self, folder: &Path, pack: Pack) -> bool {
        let libraries = Path::new(self.source.folder).join("lib");
        self.libraries.iter().all(|(name, size, _)| real_file(folder, &libraries.join(name), *size))
            && [pack.weights()]
                .iter()
                .chain(pack.files())
                .chain(ESPEAK_FILES)
                .all(|(name, size)| real_file(folder, &Path::new(pack.model_folder()).join(name), *size))
    }

    pub fn checked_library(self, folder: &Path, pack: Pack) -> Answer<PathBuf> {
        if !self.installed(folder, pack) {
            return Err(format!("The {} installation is incomplete.", pack.label()));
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
                return Err(format!("A runtime library failed its checksum. Remove {} and install it again.", pack.label()));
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

#[cfg(unix)]
fn available_space(folder: &Path) -> io::Result<u64> {
    let filesystem = rustix::fs::statvfs(folder)?;
    Ok(filesystem.f_bavail.saturating_mul(filesystem.f_frsize))
}

#[cfg(windows)]
fn available_space(folder: &Path) -> io::Result<u64> {
    use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
    let folder: Vec<_> = folder.as_os_str().encode_wide().chain([0]).collect();
    let mut available = 0;
    // SAFETY: the path ends with a null character, and the call writes one number to `available`.
    let read =
        unsafe { windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(folder.as_ptr(), &mut available, null_mut(), null_mut()) };
    if read == 0 { Err(io::Error::last_os_error()) } else { Ok(available) }
}

fn prepare_stage(parent: &Path, pack: Pack, total: u64, space: impl FnOnce(&Path) -> io::Result<u64>) -> Answer<TempDir> {
    let staging_error = |error| format!("Could not prepare the {} download: {error}", pack.label());
    fs::create_dir_all(parent).map_err(staging_error)?;
    // The caller holds the installation lock. Reclaim abandoned downloads before counting free space.
    let mut cleanup_error = None;
    for entry in fs::read_dir(parent).map_err(staging_error)? {
        let entry = entry.map_err(staging_error)?;
        if entry.file_name().to_string_lossy().starts_with(STAGE)
            && let Err(error) = fs::remove_dir_all(entry.path())
        {
            cleanup_error.get_or_insert(error);
        }
    }
    let available = space(parent).map_err(staging_error)?;
    // Both archives may be present while extracting. Allow room for both unpacked trees.
    let required = total + pack.extraction_budget() + 60_000_000;
    if available < required {
        let cleanup = cleanup_error.map_or_else(String::new, |error| format!(" Could not remove a previous download: {error}"));
        return Err(format!(
            "Not enough disk space to install {}. Free at least {} MB and try again.{cleanup}",
            pack.label(),
            (required - available).div_ceil(1_000_000),
        ));
    }
    tempfile::Builder::new().prefix(STAGE).tempdir_in(parent).map_err(staging_error)
}

pub async fn install(
    folder: &Path,
    runtime: Runtime,
    pack: Pack,
    mut cancelled: watch::Receiver<bool>,
    mut progress: impl FnMut(Progress),
) -> Answer<TempDir> {
    let parent = folder.parent().ok_or("Offline voices have no data folder.")?;
    let model = pack.source();
    let total = model.bytes + runtime.source.bytes;
    let stage = prepare_stage(parent, pack, total, available_space)?;
    let http = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| error.without_url().to_string())?;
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
        fetch(&http, model, &stage.path().join("model.tar.bz2"), &mut arrived).await
    };
    tokio::select! {
        biased;
        _ = cancelled.wait_for(|cancelled| *cancelled) => return Err(CANCELLED.into()),
        result = work => result?,
    }

    // The task owns the private staging folder even if its caller is dropped during extraction.
    spawn_blocking(move || {
        for (file, source) in [("runtime.tar.bz2", runtime.source), ("model.tar.bz2", model)] {
            let path = stage.path().join(file);
            let extract = || {
                let compressed = BzDecoder::new(fs::File::open(&path)?);
                unpack(CancelledRead { compressed, cancelled: &cancelled }, stage.path(), source.folder)?;
                fs::remove_file(path)
            };
            extract().map_err(|error| {
                if *cancelled.borrow() { CANCELLED.into() } else { format!("Could not unpack {}: {error}", pack.label()) }
            })?;
        }
        if !runtime.installed(stage.path(), pack) {
            return Err(format!("The {} download is missing required files.", pack.label()));
        }
        Ok(stage)
    })
    .await
    .map_err(|error| format!("Could not unpack {}: {error}", pack.label()))?
}

async fn fetch(http: &reqwest::Client, source: &Source<'_>, target: &Path, arrived: &mut impl FnMut(u64)) -> Answer {
    let failed = |error: reqwest::Error| {
        if error.is_connect() || error.is_timeout() {
            "Could not reach the voice download. Check your internet connection and retry.".to_owned()
        } else {
            format!("Could not download the offline voice: {}", error.without_url())
        }
    };
    let damaged = "The offline voice download failed its checksum. Try downloading it again.";
    let mut response = http.get(source.url).send().await.and_then(reqwest::Response::error_for_status).map_err(failed)?;
    if response.content_length().is_some_and(|length| length != source.bytes) {
        return Err(damaged.into());
    }
    let writing = |error| format!("Could not save the offline voice download: {error}");
    let mut file = tokio::fs::File::create_new(target).await.map_err(writing)?;
    let mut hash = Sha256::new();
    let mut received = 0;
    let mut resumed = false;
    loop {
        let bytes = match response.chunk().await {
            Ok(Some(bytes)) => bytes,
            Ok(None) if received == source.bytes => break,
            _ if !resumed && (1..source.bytes).contains(&received) => {
                // Resume within this install. The full stream still has to match the pinned hash.
                resumed = true;
                response = http
                    .get(source.url)
                    .header(RANGE, format!("bytes={received}-"))
                    .send()
                    .await
                    .and_then(reqwest::Response::error_for_status)
                    .map_err(failed)?;
                let expected = format!("bytes {received}-{}/{}", source.bytes - 1, source.bytes);
                if response.status() != StatusCode::PARTIAL_CONTENT
                    || response.headers().get(CONTENT_RANGE).and_then(|value| value.to_str().ok()) != Some(expected.as_str())
                {
                    return Err("Could not resume the offline voice download. Try downloading it again.".into());
                }
                continue;
            }
            Ok(None) => return Err(damaged.into()),
            Err(error) => return Err(failed(error)),
        };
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
            return Err(io::Error::other("Unexpected offline voice archive entry"));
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

    #[tokio::test]
    async fn interrupted_download_resumes_at_the_first_missing_byte() {
        use tokio::{io::AsyncReadExt, net::TcpListener};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let source =
            Source { folder: "test", url: &url, bytes: 6, sha256: "bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721" };
        let server = tokio::spawn(async move {
            for response in [
                "HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nabc",
                "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 3-5/6\r\nConnection: close\r\n\r\ndef",
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(socket.read_u8().await.unwrap());
                }
                if response.starts_with("HTTP/1.1 206") {
                    assert!(String::from_utf8(request).unwrap().contains("range: bytes=3-"));
                }
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("test");
        let mut verified = 0;
        fetch(&reqwest::Client::new(), &source, &target, &mut |received| verified += received).await.unwrap();
        assert_eq!(std::fs::read(target).unwrap(), b"abcdef");
        assert_eq!(verified, 6);
        server.await.unwrap();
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

    #[test]
    fn retry_counts_space_after_reclaiming_abandoned_downloads() {
        let data = tempfile::tempdir().unwrap();
        let old = data.path().join(format!("{STAGE}old"));
        let pack = Pack::Piper;
        let required = 1 + pack.extraction_budget() + 60_000_000;
        for reclaimed in [required, required - 1] {
            fs::create_dir(&old).unwrap();
            fs::write(old.join("partial"), b"unfinished").unwrap();
            let stage = prepare_stage(data.path(), pack, 1, |_| Ok(if old.exists() { 0 } else { reclaimed }));
            assert!(!old.exists());
            if reclaimed == required {
                assert!(stage.unwrap().path().is_dir());
            } else {
                assert!(stage.unwrap_err().contains("Free at least 1 MB"));
            }
        }
        // A file with the staging prefix cannot be removed as a directory.
        fs::write(&old, b"unrelated").unwrap();
        let error = prepare_stage(data.path(), pack, 1, |_| Ok(0)).unwrap_err();
        assert!(error.contains("Not enough disk space") && error.contains("Could not remove a previous download"), "{error}");
        assert_eq!(fs::read(&old).unwrap(), b"unrelated");
    }

    #[tokio::test]
    async fn cancellation_before_the_first_byte_removes_the_staging_directory() {
        let data = tempfile::tempdir().unwrap();
        let runtime =
            Runtime { source: &Source { folder: "fixture", url: "https://example.invalid/runtime", bytes: 1, sha256: "" }, libraries: &[] };
        let (cancel, cancelled) = watch::channel(false);
        let result = install(&data.path().join("kokoro"), runtime, Pack::Kokoro, cancelled, |progress| {
            assert_eq!(progress.done, 0);
            assert_eq!(progress.total, Pack::Kokoro.source().bytes + 1);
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
