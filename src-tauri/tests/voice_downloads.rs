use std::{
    collections::BTreeMap,
    env::consts::ARCH,
    fs,
    io::Write,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

use bzip2::{Compression, write::BzEncoder};
use orbit_desktop::voice::downloads::{Adopted, Downloads, Progress};
use serde_json::json;
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::{sleep, timeout},
};

const WEIGHTS: &[u8] = b"the weights of the model";
const TOKENS: &[u8] = b"the tokens";

fn sum(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn content(bytes: &[u8]) -> serde_json::Value {
    json!({ "bytes": bytes.len(), "sha256": sum(bytes) })
}

type Entry<'a> = (&'a str, &'a [u8], u32);
const RUNTIME: &str = if cfg!(windows) { "windows-x86_64" } else { ARCH };
#[cfg(unix)]
const PROGRAM: Entry = ("release/bin/sherpa-onnx-offline", b"#!/bin/sh\n", 0o755);
#[cfg(windows)]
const PROGRAM: Entry = ("release/lib/sherpa-onnx-c-api.dll", b"program", 0o644);
const LIBRARY: &str = if cfg!(windows) { "release/lib/onnxruntime.dll" } else { "release/lib/libonnxruntime.so" };

/// It has more programs than the one that Skydocked needs.
const RELEASE: &[Entry] = &[
    ("release/bin/another-program", b"no", 0o755),
    #[cfg(windows)]
    ("release/lib/another.dll", b"no", 0o644),
    PROGRAM,
    (LIBRARY, b"library", 0o644),
    ("release/README.md", b"words", 0o644),
];

fn release(entries: &[Entry]) -> Vec<u8> {
    let mut archive = tar::Builder::new(BzEncoder::new(Vec::new(), Compression::fast()));
    for (path, content, mode) in entries {
        let mut header = tar::Header::new_gnu();
        header.set_size(content.len() as u64);
        header.set_mode(*mode);
        header.set_cksum();
        archive.append_data(&mut header, path, *content).unwrap();
    }
    archive.into_inner().unwrap().finish().unwrap()
}

type Files = Arc<Mutex<BTreeMap<String, Vec<u8>>>>;

/// Serves files, and stops in the middle of a file whose content ends with `...`.
struct Store {
    files: Files,
    asked: Arc<Mutex<Vec<String>>>,
    home: TempDir,
    downloads: Arc<Downloads>,
}

impl Store {
    async fn open() -> Self {
        Self::holding(release(RELEASE)).await
    }

    async fn holding(release: Vec<u8>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let catalog = json!({
            "host": host,
            "runtimes": { RUNTIME: { "url": format!("{host}/release.tar.bz2"), "bytes": release.len(), "sha256": sum(&release) } },
            "models": { "small": {
                "kind": "moonshine", "folder": "small-model", "repo": "maker/small", "commit": "c0",
                "files": { "model.ort": content(WEIGHTS), "tokens.txt": content(TOKENS) },
            } },
        });
        let files = [
            ("/release.tar.bz2", release),
            ("/maker/small/resolve/c0/model.ort", WEIGHTS.to_vec()),
            ("/maker/small/resolve/c0/tokens.txt", TOKENS.to_vec()),
        ];
        let files: Files = Arc::new(Mutex::new(files.into_iter().map(|(path, bytes)| (path.to_owned(), bytes)).collect()));
        let asked = Arc::new(Mutex::new(vec![]));
        tokio::spawn(serve(listener, files.clone(), asked.clone()));
        let home = tempfile::tempdir().unwrap();
        let downloads = Arc::new(Downloads::new(home.path().join("models"), serde_json::from_value(catalog).unwrap()));
        Self { files, asked, home, downloads }
    }

    fn put(&self, path: &str, bytes: &[u8]) {
        self.files.lock().unwrap().insert(path.into(), bytes.to_vec());
    }

    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.asked.lock().unwrap())
    }

    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.home.path().join("models").join(name)).unwrap()
    }

    fn names(&self, folder: &str) -> Vec<String> {
        let entries = fs::read_dir(self.home.path().join("models").join(folder)).unwrap();
        let mut names: Vec<_> = entries.map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    async fn install(&self) -> Result<(), String> {
        self.downloads.install("small", false, |_| {}).await
    }
}

async fn request_path(stream: &mut TcpStream) -> Option<String> {
    let mut request = Vec::new();
    while !request.ends_with(b"\r\n\r\n") {
        if stream.read_buf(&mut request).await.unwrap() == 0 {
            return None;
        }
    }
    Some(String::from_utf8(request).unwrap().split(' ').nth(1).unwrap().to_owned())
}

async fn serve(listener: TcpListener, files: Files, asked: Arc<Mutex<Vec<String>>>) {
    while let Ok((mut stream, _)) = listener.accept().await {
        let (files, asked) = (files.clone(), asked.clone());
        tokio::spawn(async move {
            let Some(path) = request_path(&mut stream).await else { return };
            asked.lock().unwrap().push(path.clone());
            let file = files.lock().unwrap().get(&path).cloned();
            let Some(bytes) = file else {
                return stream.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n").await.unwrap();
            };
            let stalls = bytes.ends_with(b"...");
            let length = bytes.len() + usize::from(stalls);
            stream.write_all(format!("HTTP/1.1 200 OK\r\ncontent-length: {length}\r\n\r\n").as_bytes()).await.unwrap();
            stream.write_all(&bytes).await.unwrap();
            if stalls {
                sleep(Duration::from_secs(30)).await;
            }
        });
    }
}

#[tokio::test]
async fn use_downloads_the_program_and_the_model_with_progress() {
    let store = Store::open().await;
    assert_eq!(store.downloads.installed(), [""; 0]);
    let mut steps: Vec<Progress> = vec![];
    store.downloads.install("small", true, |step| steps.push(step)).await.unwrap();

    let total = (release(RELEASE).len() + WEIGHTS.len() + TOKENS.len()) as u64;
    assert_eq!(steps.last(), Some(&Progress { done: total, total }));
    assert!(steps.is_sorted_by_key(|step| step.done));
    assert_eq!(store.downloads.installed(), ["small"]);
    assert_eq!(store.names(""), ["sherpa-onnx", "small-model"]);
    assert_eq!(store.names("small-model"), ["model.ort", "tokens.txt"]);
    #[cfg(unix)]
    {
        assert_eq!(store.names("sherpa-onnx/bin"), ["sherpa-onnx-offline"]);
        assert_eq!(store.read("sherpa-onnx/lib/libonnxruntime.so"), "library");
    }
    #[cfg(windows)]
    {
        assert_eq!(store.names("sherpa-onnx/lib"), ["onnxruntime.dll", "sherpa-onnx-c-api.dll"]);
        assert_eq!(store.read("sherpa-onnx/lib/onnxruntime.dll"), "library");
        assert_eq!(store.read("sherpa-onnx/lib/sherpa-onnx-c-api.dll"), "program");
    }

    store.asked();
    store.install().await.unwrap();
    assert_eq!(store.asked(), [""; 0], "a complete model was downloaded again");
}

#[tokio::test]
async fn a_damaged_file_is_refused_and_the_next_try_fetches_only_that_file() {
    let store = Store::open().await;
    let tokens = "/maker/small/resolve/c0/tokens.txt";
    for damaged in [&b"the t0kens"[..], b"the tokens and more", b"the"] {
        store.put(tokens, damaged);
        assert_eq!(store.install().await.unwrap_err(), "tokens.txt arrived damaged. Try again.");
        assert_eq!(store.names("small-model"), ["model.ort"]);
        assert_eq!(store.downloads.installed(), [""; 0]);
    }
    store.asked();
    store.put(tokens, TOKENS);
    store.install().await.unwrap();
    assert_eq!(store.asked(), [tokens]);
}

#[tokio::test]
async fn a_missing_file_is_named() {
    let store = Store::open().await;
    store.files.lock().unwrap().clear();
    let trouble = store.install().await.unwrap_err();
    assert!(trouble.starts_with("model.ort could not be downloaded: ") && trouble.contains("404"), "{trouble}");
    assert!(!trouble.contains("127.0.0.1"), "{trouble}");
}

async fn wait_for_second_request(store: &Store, running: &mut JoinHandle<Result<(), String>>) -> Result<(), String> {
    tokio::select! {
        biased;
        result = running => Err(format!("download ended before cancellation: {result:?}")),
        _ = sleep(Duration::from_secs(5)) => Err("no second download request within five seconds".into()),
        () = async {
            while store.asked.lock().unwrap().len() < 2 {
                sleep(Duration::from_millis(10)).await;
            }
        } => Ok(()),
    }
}

#[tokio::test]
async fn closing_during_headers_ends_the_request() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut client = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
    let (mut server, _) = listener.accept().await.unwrap();
    client.write_all(b"GET /partial HTTP/1.1\r\n").await.unwrap();
    client.shutdown().await.unwrap();
    assert_eq!(timeout(Duration::from_secs(1), request_path(&mut server)).await.unwrap(), None);
}

#[tokio::test]
async fn cancellation_wait_reports_a_failed_first_request() {
    let store = Store::open().await;
    store.files.lock().unwrap().clear();
    let mut running = tokio::spawn({
        let downloads = store.downloads.clone();
        async move { downloads.install("small", false, |_| {}).await }
    });
    let reason = timeout(Duration::from_secs(2), wait_for_second_request(&store, &mut running)).await.unwrap().unwrap_err();
    assert!(reason.contains("model.ort") && reason.contains("404"), "{reason}");
    assert_eq!(store.asked().len(), 1);
}

#[tokio::test]
async fn cancel_ends_the_download_and_another_can_start() {
    let store = Store::open().await;
    store.put("/maker/small/resolve/c0/tokens.txt", b"the...");
    let mut running = tokio::spawn({
        let downloads = store.downloads.clone();
        async move { downloads.install("small", false, |_| {}).await }
    });
    wait_for_second_request(&store, &mut running).await.unwrap();
    assert_eq!(store.install().await.unwrap_err(), "Another model is still downloading");
    store.downloads.cancel();
    let ended = timeout(Duration::from_secs(5), running).await.expect("the download went on").unwrap();
    assert_eq!(ended.unwrap_err(), "The download was cancelled");
    assert_eq!(store.names("small-model"), ["model.ort"], "a file that is not complete stayed");

    store.put("/maker/small/resolve/c0/tokens.txt", TOKENS);
    store.install().await.unwrap();
    assert_eq!(store.names("small-model"), ["model.ort", "tokens.txt"]);
}

/// The archive is large enough that the cancel arrives while it is unpacked.
#[tokio::test]
async fn a_cancelled_download_holds_its_place_until_it_stops_writing() {
    let mut noise = 1_u32;
    let bytes = std::iter::repeat_with(|| {
        noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        noise.to_be_bytes()[0]
    });
    let library: Vec<_> = bytes.take(4_000_000).collect();
    let store = Store::holding(release(&[PROGRAM, (LIBRARY, &library, 0o644)])).await;
    let has_archive = || store.home.path().join("models/sherpa-onnx.tar.bz2").exists();
    let first = tokio::spawn({
        let downloads = store.downloads.clone();
        async move { downloads.install("small", true, |_| {}).await }
    });
    while !has_archive() {
        if first.is_finished() {
            panic!("download ended before cancellation: {:?}", first.await.unwrap());
        }
        tokio::task::yield_now().await;
    }
    store.downloads.cancel();
    assert_eq!(store.install().await.unwrap_err(), "Another model is still downloading");
    assert_eq!(first.await.unwrap().unwrap_err(), "The download was cancelled");
    assert_eq!(store.names(""), ["sherpa-onnx", "small-model"]);
    assert_eq!(store.names("small-model"), [""; 0]);
    store.install().await.unwrap();
}

#[tokio::test]
async fn a_release_without_the_program_leaves_nothing_behind() {
    let store = Store::holding(release(&[("release/README.md", b"words", 0o644)])).await;
    let trouble = store.downloads.install("small", true, |_| {}).await.unwrap_err();
    assert_eq!(trouble, "The sherpa-onnx download holds no program");
    assert_eq!(store.names(if cfg!(windows) { "sherpa-onnx/lib" } else { "sherpa-onnx/bin" }), [""; 0]);
    assert_eq!(store.names(""), ["sherpa-onnx", "small-model"]);
}

fn write(folder: &Path, name: &str, bytes: &[u8]) -> String {
    fs::create_dir_all(folder).unwrap();
    fs::File::create(folder.join(name)).unwrap().write_all(bytes).unwrap();
    folder.join(name).to_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_model_from_elsewhere_is_linked_when_its_content_is_right() {
    let store = Store::open().await;
    let elsewhere = store.home.path().join("elsewhere");
    let model = write(&elsewhere, "model.ort", WEIGHTS);
    write(&elsewhere, "tokens.txt", b"the t0kens");
    let folder = format!(" {} ", elsewhere.display());
    assert!(store.downloads.adopt(&folder).await.unwrap_err().contains("holds no model that Skydocked can use"));

    write(&elsewhere, "tokens.txt", TOKENS);
    assert_eq!(store.downloads.adopt(&folder).await.unwrap(), Adopted::Model("small".into()));
    assert_eq!(store.downloads.adopt(&model).await.unwrap(), Adopted::Model("small".into()));
    assert_eq!(store.downloads.installed(), ["small"]);
    #[cfg(unix)]
    assert_eq!(fs::read_link(store.home.path().join("models/small-model/model.ort")).unwrap(), elsewhere.join("model.ort"));
    #[cfg(windows)]
    {
        fs::write(&model, b"same file").unwrap();
        assert_eq!(store.read("small-model/model.ort"), "same file");
        fs::write(&model, WEIGHTS).unwrap();
    }

    let own = store.home.path().join("models/small-model");
    assert_eq!(store.downloads.adopt(own.to_str().unwrap()).await.unwrap(), Adopted::Model("small".into()));
    assert_eq!(store.read("small-model/tokens.txt"), "the tokens");

    let whisper = write(&elsewhere, "mine.bin", b"lmgg and the weights");
    assert_eq!(store.downloads.adopt(&whisper).await.unwrap(), Adopted::File(whisper.into()));
    assert!(store.downloads.adopt("elsewhere").await.unwrap_err().contains("not a full path"));
    assert!(store.downloads.adopt(store.home.path().join("no-such-place").to_str().unwrap()).await.unwrap_err().contains("cannot be read"));
}
