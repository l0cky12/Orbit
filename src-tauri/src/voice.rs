use std::{
    fs::{self, File},
    io::{self, Read, Seek, Write},
    net::TcpStream,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Output, Stdio},
    sync::{Mutex, PoisonError},
    time::Duration,
};

use reqwest::{
    multipart::{Form, Part},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
    sync::oneshot,
    task::{JoinHandle, spawn_blocking},
    time::timeout,
};
use url::{Host, Url};

const SAMPLES_PER_SECOND: u32 = 16_000;
const BYTES_PER_SECOND: u32 = SAMPLES_PER_SECOND * 2;
const LONGEST_RECORDING: u64 = 6 * 60 * BYTES_PER_SECOND as u64;
const FIRST_SOUND_WITHIN: Duration = Duration::from_secs(5);
const SERVER_ACCEPTS_WITHIN: Duration = Duration::from_secs(1);
const SHORTEST_WAIT_FOR_TEXT: Duration = Duration::from_secs(60);

const TRANSCRIBER: &str = "whisper-cli";
const MODEL_MARK: &[u8; 4] = b"lmgg";

const RECORDERS: [(&str, &[&str]); 3] = [
    ("parec", &["--raw", "--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=50"]),
    ("pw-record", &["--raw", "--format=s16", "--rate=16000", "--channels=1", "-"]),
    ("arecord", &["-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"]),
];

type Answer<T = ()> = Result<T, String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Size {
    Tiny,
    Base,
    Small,
    Medium,
}

impl Size {
    const ALL: [Self; 4] = [Self::Tiny, Self::Base, Self::Small, Self::Medium];

    fn file_name(self) -> &'static str {
        match self {
            Self::Tiny => "ggml-tiny.bin",
            Self::Base => "ggml-base.bin",
            Self::Small => "ggml-small.bin",
            Self::Medium => "ggml-medium.bin",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    Size(Size),
    File(String),
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "runtime", rename_all = "lowercase")]
pub enum Engine {
    /// An empty program means the first `whisper-cli` on the search path.
    Whisper { program: String, model: Model },
    /// An empty model leaves the choice to the server.
    Server { address: String, model: String },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", content = "detail", rename_all = "lowercase")]
pub enum Check {
    Ready(String),
    Missing(String),
}

impl From<Answer<String>> for Check {
    fn from(answer: Answer<String>) -> Self {
        match answer {
            Ok(detail) => Self::Ready(detail),
            Err(reason) => Self::Missing(reason),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Status {
    pub runtime: Check,
    /// A server keeps its own models, so there is nothing to check.
    pub model: Option<Check>,
    pub microphone: Check,
    pub folder: PathBuf,
    pub installed: Vec<Size>,
}

struct Session {
    id: u32,
    stage: Stage,
}

enum Stage {
    Working { _cancel: oneshot::Sender<()> },
    Listening { recording: Box<Recording>, engine: Engine },
}

/// Holds at most one dictation. Dropping its session ends the program that it runs.
pub struct Voice {
    models: PathBuf,
    search: Vec<PathBuf>,
    http: reqwest::Client,
    session: Mutex<Option<Session>>,
}

impl Voice {
    pub fn new(models: PathBuf, search: Vec<PathBuf>) -> Self {
        let http = reqwest::Client::builder().no_proxy().redirect(Policy::none()).build();
        Self { models, search, http: http.expect("the HTTP client has a fixed, valid setup"), session: Mutex::default() }
    }

    pub async fn status(&self, engine: &Engine) -> Status {
        let (runtime, model) = match engine {
            Engine::Whisper { program, model } => (self.transcriber(program).map(shown), Some(self.model(model).map(shown).into())),
            Engine::Server { address, .. } => (reach(address).await.map(|url| url.to_string()), None),
        };
        let microphone = self.recorders().next().map(|(name, ..)| format!("Records with {name}")).ok_or_else(no_recorder);
        let installed = Size::ALL.into_iter().filter(|size| self.model(&Model::Size(*size)).is_ok()).collect();
        Status { runtime: runtime.into(), model, microphone: microphone.into(), folder: self.models.clone(), installed }
    }

    pub async fn start(&self, id: u32, engine: Engine) -> Answer {
        let opening = async {
            match &engine {
                Engine::Whisper { program, model } => {
                    self.transcriber(program)?;
                    self.model(model)?;
                }
                Engine::Server { address, .. } => {
                    reach(address).await?;
                }
            }
            self.open_microphone().await
        };
        match self.unless_cancelled(id, opening).await {
            Ok(recording) => self.settle(id, Some(Stage::Listening { recording: Box::new(recording), engine })),
            Err(reason) => self.settle(id, None).and(Err(reason)),
        }
    }

    pub async fn finish(&self, id: u32) -> Answer<String> {
        let (recording, engine) = self.take_recording(id)?;
        let text = self.unless_cancelled(id, async { self.transcribe(&engine, &recording.stop().await?).await }).await;
        self.settle(id, None)?;
        text
    }

    pub fn cancel(&self, id: u32) {
        let _ = self.settle(id, None);
    }

    /// Closes the microphone when the page that listens is gone from view.
    pub fn stop(&self) {
        *self.lock() = None;
    }

    async fn unless_cancelled<T>(&self, id: u32, work: impl Future<Output = Answer<T>>) -> Answer<T> {
        let (cancel, cancelled) = oneshot::channel();
        *self.lock() = Some(Session { id, stage: Stage::Working { _cancel: cancel } });
        tokio::select! {
            done = work => done,
            _ = cancelled => Err(ended()),
        }
    }

    /// Fails when a newer dictation has taken the place of this one.
    fn settle(&self, id: u32, next: Option<Stage>) -> Answer {
        let mut session = self.lock();
        if session.as_ref().is_none_or(|current| current.id != id) {
            return Err(ended());
        }
        *session = next.map(|stage| Session { id, stage });
        Ok(())
    }

    fn take_recording(&self, id: u32) -> Answer<(Recording, Engine)> {
        match self.lock().take_if(|session| session.id == id && matches!(session.stage, Stage::Listening { .. })) {
            Some(Session { stage: Stage::Listening { recording, engine }, .. }) => Ok((*recording, engine)),
            _ => Err(ended()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn on_path(&self, name: &str) -> Option<PathBuf> {
        self.search.iter().map(|folder| folder.join(name)).find(|file| is_program(file))
    }

    fn transcriber(&self, program: &str) -> Answer<PathBuf> {
        if program.is_empty() {
            return self.on_path(TRANSCRIBER).ok_or_else(|| {
                format!("{TRANSCRIBER} was not found. Install whisper.cpp, or enter the full path of its {TRANSCRIBER} program.")
            });
        }
        let path = full_path(program)?;
        if is_program(&path) { Ok(path) } else { Err(format!("{program} is not a program that can run")) }
    }

    fn model(&self, model: &Model) -> Answer<PathBuf> {
        let path = match model {
            Model::Size(size) => self.models.join(size.file_name()),
            Model::File(path) if path.is_empty() => return Err("Enter the full path of a model file".into()),
            Model::File(path) => full_path(path)?,
        };
        let mut mark = [0; MODEL_MARK.len()];
        match File::open(&path).and_then(|mut file| file.read_exact(&mut mark)) {
            Ok(()) if mark == *MODEL_MARK => Ok(path),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Err(format!("No model at {}", path.display())),
            Err(error) if error.kind() != io::ErrorKind::UnexpectedEof => Err(format!("{} cannot be read: {error}", path.display())),
            _ => Err(format!("{} is not a whisper.cpp model", path.display())),
        }
    }

    fn recorders(&self) -> impl Iterator<Item = (&'static str, PathBuf, &'static [&'static str])> {
        RECORDERS.into_iter().filter_map(|(name, arguments)| Some((name, self.on_path(name)?, arguments)))
    }

    async fn open_microphone(&self) -> Answer<Recording> {
        let mut trouble = None;
        for (name, program, arguments) in self.recorders() {
            match Recording::open(&program, arguments).await {
                Ok(recording) => return Ok(recording),
                Err(reason) => trouble.get_or_insert(format!("The microphone could not be opened. {name}: {reason}")),
            };
        }
        Err(trouble.unwrap_or_else(no_recorder))
    }

    async fn transcribe(&self, engine: &Engine, sound: &[u8]) -> Answer<String> {
        if sound.iter().all(|byte| *byte == 0) {
            return Err("The microphone gave only silence. Check that it is not muted.".into());
        }
        let limit = SHORTEST_WAIT_FOR_TEXT + Duration::from_secs(4 * sound.len() as u64 / u64::from(BYTES_PER_SECOND));
        let writing = async {
            match engine {
                Engine::Whisper { program, model } => run_whisper(&self.transcriber(program)?, &self.model(model)?, sound).await,
                Engine::Server { address, model } => self.ask_server(address, model, sound).await,
            }
        };
        let text = timeout(limit, writing).await.map_err(|_| format!("No text came within {} seconds", limit.as_secs()))??;
        let words = words_of(&text);
        if words.is_empty() { Err("No words were heard".into()) } else { Ok(words) }
    }

    async fn ask_server(&self, address: &str, model: &str, sound: &[u8]) -> Answer<String> {
        let recording = Part::bytes([&wav_header(sound.len()), sound].concat()).file_name("dictation.wav").mime_str("audio/wav");
        let mut form = Form::new().part("file", recording.map_err(plain)?).text("response_format", "json");
        if !model.is_empty() {
            form = form.text("model", model.to_owned());
        }
        let unanswered = |error: reqwest::Error| format!("The speech server did not answer: {}", error.without_url());
        let answer = self.http.post(local_url(address)?).multipart(form).send().await.map_err(unanswered)?;
        let status = answer.status();
        let body = answer.text().await.map_err(unanswered)?;
        if !status.is_success() {
            return Err(format!("The speech server answered {status}. {}", body.lines().next().unwrap_or_default()));
        }
        let text = serde_json::from_str::<Value>(&body).ok().and_then(|json| Some(json.get("text")?.as_str()?.to_owned()));
        text.ok_or_else(|| "The speech server answered without a text".into())
    }
}

struct Recording {
    recorder: Child,
    sound: JoinHandle<io::Result<Vec<u8>>>,
}

impl Recording {
    async fn open(program: &Path, arguments: &[&str]) -> Answer<Self> {
        let mut recorder = Command::new(program)
            .args(arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(plain)?;
        let mut stdout = recorder.stdout.take().expect("stdout is piped");
        let mut sound = Vec::new();
        let first = timeout(FIRST_SOUND_WITHIN, stdout.read_buf(&mut sound)).await;
        if first.map_err(|_| "no sound arrived")?.map_err(plain)? == 0 {
            return Err(complaint(&recorder.wait_with_output().await.map_err(plain)?));
        }
        let sound = tokio::spawn(async move {
            stdout.take(LONGEST_RECORDING).read_to_end(&mut sound).await?;
            Ok(sound)
        });
        Ok(Self { recorder, sound })
    }

    async fn stop(mut self) -> Answer<Vec<u8>> {
        self.recorder.kill().await.map_err(plain)?;
        let mut sound = self.sound.await.map_err(plain)?.map_err(plain)?;
        sound.truncate(sound.len() / 2 * 2);
        Ok(sound)
    }
}

/// The recording is an unnamed file on stdin, so nothing stays on the disk after a crash.
/// whisper-cli prints no text for `-f -`, and it cannot read a pipe through `/dev/stdin`.
async fn run_whisper(program: &Path, model: &Path, sound: &[u8]) -> Answer<String> {
    let mut recording = tempfile::tempfile().map_err(plain)?;
    recording.write_all(&wav_header(sound.len())).map_err(plain)?;
    recording.write_all(sound).map_err(plain)?;
    recording.rewind().map_err(plain)?;
    let output = Command::new(program)
        .arg("-m")
        .arg(model)
        .args(["-f", "/dev/stdin", "-nt", "-np", "-l", "auto"])
        .stdin(recording)
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|error| format!("{} could not start: {error}", program.display()))?;
    if !output.status.success() {
        return Err(format!("The transcription failed. {}", complaint(&output)));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn complaint(output: &Output) -> String {
    let errors = String::from_utf8_lossy(&output.stderr);
    let last = errors.lines().rev().map(str::trim).find(|line| !line.is_empty());
    last.map_or_else(|| format!("It ended with {}", output.status), str::to_owned)
}

/// Whisper writes a sound without words as a line like `[BLANK_AUDIO]` or `(wind blowing)`.
fn words_of(text: &str) -> String {
    let is_sound = |line: &str| (line.starts_with('[') && line.ends_with(']')) || (line.starts_with('(') && line.ends_with(')'));
    text.lines().map(str::trim).filter(|line| !line.is_empty() && !is_sound(line)).collect::<Vec<_>>().join(" ")
}

fn wav_header(sound_bytes: usize) -> [u8; 44] {
    let sound_bytes = u32::try_from(sound_bytes).expect("a recording has a length limit");
    let mut header = [0; 44];
    let fields: [&[u8]; 13] = [
        b"RIFF",
        &(sound_bytes + 36).to_le_bytes(),
        b"WAVE",
        b"fmt ",
        &16_u32.to_le_bytes(),
        &1_u16.to_le_bytes(),
        &1_u16.to_le_bytes(),
        &SAMPLES_PER_SECOND.to_le_bytes(),
        &BYTES_PER_SECOND.to_le_bytes(),
        &2_u16.to_le_bytes(),
        &16_u16.to_le_bytes(),
        b"data",
        &sound_bytes.to_le_bytes(),
    ];
    header.copy_from_slice(&fields.concat());
    header
}

async fn reach(address: &str) -> Answer<Url> {
    let url = local_url(address)?;
    let target = url.clone();
    let connecting = spawn_blocking(move || {
        let mut trouble = None;
        for socket in target.socket_addrs(|| None)? {
            match TcpStream::connect_timeout(&socket, SERVER_ACCEPTS_WITHIN) {
                Ok(_) => return Ok(()),
                Err(error) => trouble = Some(error),
            }
        }
        Err(trouble.unwrap_or_else(|| io::ErrorKind::NotFound.into()))
    });
    match connecting.await.map_err(plain)? {
        Ok(()) => Ok(url),
        Err(error) => Err(format!("No speech server answers at {url}: {error}")),
    }
}

fn local_url(address: &str) -> Answer<Url> {
    if address.is_empty() {
        return Err("Enter the address of your speech server".into());
    }
    let url = Url::parse(address).map_err(|error| format!("{address} is not an address: {error}"))?;
    let is_here = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    if url.scheme() == "http" && is_here {
        Ok(url)
    } else {
        Err("Use an http address on this computer, such as http://127.0.0.1:8080/inference. Orbit never sends recordings elsewhere.".into())
    }
}

fn full_path(path: &str) -> Answer<PathBuf> {
    let path = PathBuf::from(path);
    if path.is_absolute() { Ok(path) } else { Err(format!("{} is not a full path. Start it with /.", path.display())) }
}

fn is_program(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0)
}

fn shown(path: PathBuf) -> String {
    path.display().to_string()
}

fn plain(error: impl ToString) -> String {
    error.to_string()
}

fn no_recorder() -> String {
    "No recorder was found. Install parec, pw-record or arecord.".into()
}

fn ended() -> String {
    "This dictation has already ended".into()
}
