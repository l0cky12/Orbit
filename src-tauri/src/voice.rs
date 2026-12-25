use std::{
    ffi::OsString,
    fs, io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    os::unix::fs::PermissionsExt,
    path::{Component, Path, PathBuf},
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
    net::TcpStream,
    process::{Child, Command},
    sync::oneshot,
    task::JoinHandle,
    time::timeout,
};
use url::{Host, Url};

use crate::agentd::end_with_this_thread;
use programs::{Group, Kind, SHERPA, Tool, WHISPER, check_whisper_model, run_sherpa, run_whisper};
use sound::{BYTES_PER_SECOND, wav_header};

pub mod programs;
mod sound;

const LONGEST_RECORDING: u64 = 6 * 60 * BYTES_PER_SECOND as u64;
const FIRST_SOUND_WITHIN: Duration = Duration::from_secs(5);
const RECORDER_CLOSES_WITHIN: Duration = Duration::from_secs(5);
const SERVER_ACCEPTS_WITHIN: Duration = Duration::from_secs(1);
const SHORTEST_WAIT_FOR_TEXT: Duration = Duration::from_secs(60);
const LONGEST_ANSWER: usize = 1024 * 1024;

const LOCALHOST: &str = "localhost";
const LOOPBACK: [IpAddr; 2] = [IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)];

const RECORDERS: [(&str, &[&str]); 3] = [
    ("parec", &["--raw", "--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=50"]),
    ("pw-record", &["--raw", "--format=s16", "--rate=16000", "--channels=1", "-"]),
    ("arecord", &["-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1"]),
];

type Answer<T = ()> = Result<T, String>;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    /// A file in the models folder.
    Name(String),
    File(String),
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "runtime", rename_all = "lowercase")]
pub enum Engine {
    /// An empty program means the one that `Voice::program` finds.
    Whisper { program: String, model: Model },
    /// The folder is in the models folder. Only Canary needs a language.
    Sherpa { program: String, kind: Kind, folder: String, language: String },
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
    /// The names in the folder, without downloads that have not finished.
    pub installed: Vec<String>,
}

struct Session {
    id: u32,
    stage: Stage,
}

enum Stage {
    Working { _cancel: oneshot::Sender<()> },
    Listening { recording: Box<Recording>, engine: Engine },
}

fn working(id: u32) -> (Session, oneshot::Receiver<()>) {
    let (cancel, cancelled) = oneshot::channel();
    (Session { id, stage: Stage::Working { _cancel: cancel } }, cancelled)
}

async fn unless_cancelled<T>(cancelled: oneshot::Receiver<()>, work: impl Future<Output = Answer<T>>) -> Answer<T> {
    tokio::select! {
        done = work => done,
        _ = cancelled => Err(ended()),
    }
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
        let here = LOOPBACK.map(|ip| SocketAddr::new(ip, 0));
        let http = reqwest::Client::builder().no_proxy().redirect(Policy::none()).resolve_to_addrs(LOCALHOST, &here).build();
        Self { models, search, http: http.expect("the HTTP client has a fixed, valid setup"), session: Mutex::default() }
    }

    pub async fn status(&self, engine: &Engine) -> Status {
        let (runtime, model) = match engine {
            Engine::Whisper { program, model } => {
                (self.program(&WHISPER, program).map(shown), Some(self.whisper_model(model).map(shown).into()))
            }
            Engine::Sherpa { program, kind, folder, language } => {
                let model = self.sherpa_model(*kind, folder, language).map(|_| shown(self.models.join(folder)));
                (self.program(&SHERPA, program).map(shown), Some(model.into()))
            }
            Engine::Server { address, .. } => (reach(address).await.map(|url| url.to_string()), None),
        };
        let microphone = self
            .recorders()
            .next()
            .map(|(name, ..)| format!("Found {name}. The test below checks the microphone itself."))
            .ok_or_else(no_recorder);
        Status { runtime: runtime.into(), model, microphone: microphone.into(), folder: self.models.clone(), installed: self.installed() }
    }

    pub async fn start(&self, id: u32, engine: Engine) -> Answer {
        let opening = async {
            match &engine {
                Engine::Whisper { program, model } => {
                    self.program(&WHISPER, program)?;
                    self.whisper_model(model)?;
                }
                Engine::Sherpa { program, kind, folder, language } => {
                    self.program(&SHERPA, program)?;
                    self.sherpa_model(*kind, folder, language)?;
                }
                Engine::Server { address, .. } => {
                    reach(address).await?;
                }
            }
            self.open_microphone().await
        };
        let (working, cancelled) = working(id);
        *self.lock() = Some(working);
        match unless_cancelled(cancelled, opening).await {
            Ok(recording) => self.settle(id, Some(Stage::Listening { recording: Box::new(recording), engine })),
            Err(reason) => self.settle(id, None).and(Err(reason)),
        }
    }

    pub async fn finish(&self, id: u32) -> Answer<String> {
        let (recording, engine, cancelled) = self.take_recording(id)?;
        let text = unless_cancelled(cancelled, async { self.transcribe(&engine, &recording.stop().await?).await }).await;
        self.settle(id, None)?;
        text
    }

    pub fn cancel(&self, id: u32) {
        let _ = self.settle(id, None);
    }

    pub fn stop(&self) {
        *self.lock() = None;
    }

    fn settle(&self, id: u32, next: Option<Stage>) -> Answer {
        let mut session = self.lock();
        if session.as_ref().is_none_or(|current| current.id != id) {
            return Err(ended());
        }
        *session = next.map(|stage| Session { id, stage });
        Ok(())
    }

    /// Leaves a working session behind under the same lock, so a cancel always finds the dictation.
    fn take_recording(&self, id: u32) -> Answer<(Recording, Engine, oneshot::Receiver<()>)> {
        let mut session = self.lock();
        match session.take_if(|session| session.id == id && matches!(session.stage, Stage::Listening { .. })) {
            Some(Session { stage: Stage::Listening { recording, engine }, .. }) => {
                let (working, cancelled) = working(id);
                *session = Some(working);
                Ok((*recording, engine, cancelled))
            }
            _ => Err(ended()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn program(&self, tool: &Tool, chosen: &str) -> Answer<PathBuf> {
        let Tool { name, project, place } = tool;
        if chosen.is_empty() {
            let set_up = Some(self.models.join(place)).filter(|file| is_program(file));
            return set_up
                .or_else(|| on_path(&self.search, name))
                .ok_or_else(|| format!("{name} was not found. Install {project}, or enter the full path of its {name} program."));
        }
        let path = full_path(chosen)?;
        if is_program(&path) { Ok(path) } else { Err(format!("{chosen} is not a program that can run")) }
    }

    fn whisper_model(&self, model: &Model) -> Answer<PathBuf> {
        let path = match model {
            Model::Name(name) => self.in_models(name)?,
            Model::File(path) if path.is_empty() => return Err("Enter the full path of a model file".into()),
            Model::File(path) => full_path(path)?,
        };
        check_whisper_model(&path)?;
        Ok(path)
    }

    fn sherpa_model(&self, kind: Kind, folder: &str, language: &str) -> Answer<Vec<OsString>> {
        kind.arguments(&self.in_models(folder)?, language)
    }

    fn in_models(&self, name: &str) -> Answer<PathBuf> {
        match Path::new(name).components().collect::<Vec<_>>()[..] {
            [Component::Normal(only)] if only == name => Ok(self.models.join(name)),
            _ => Err(format!("{name:?} is not a name in the models folder")),
        }
    }

    fn installed(&self) -> Vec<String> {
        let files = fs::read_dir(&self.models).into_iter().flatten().flatten();
        let mut names: Vec<_> =
            files.filter_map(|file| file.file_name().into_string().ok()).filter(|name| !name.ends_with(".part")).collect();
        names.sort();
        names
    }

    fn recorders(&self) -> impl Iterator<Item = (&'static str, PathBuf, &'static [&'static str])> {
        RECORDERS.into_iter().filter_map(|(name, arguments)| Some((name, on_path(&self.search, name)?, arguments)))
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
                Engine::Whisper { program, model } => {
                    run_whisper(&self.program(&WHISPER, program)?, &self.whisper_model(model)?, sound).await
                }
                Engine::Sherpa { program, kind, folder, language } => {
                    run_sherpa(&self.program(&SHERPA, program)?, self.sherpa_model(*kind, folder, language)?, sound).await
                }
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
        let (url, _) = local(address)?;
        let mut answer = self.http.post(url).multipart(form).send().await.map_err(unanswered)?;
        let status = answer.status();
        let mut body = Vec::new();
        while let Some(part) = answer.chunk().await.map_err(unanswered)? {
            body.extend_from_slice(&part);
            if body.len() > LONGEST_ANSWER {
                return Err("The speech server sent more than a text".into());
            }
        }
        let body = String::from_utf8_lossy(&body);
        if !status.is_success() {
            return Err(format!("The speech server answered {status}. {}", body.lines().next().unwrap_or_default()));
        }
        let text = serde_json::from_str::<Value>(&body).ok().and_then(|json| Some(json.get("text")?.as_str()?.to_owned()));
        text.ok_or_else(|| "The speech server answered without a text".into())
    }
}

/// Ends with the dictation, and with Orbit when Orbit quits or crashes.
pub(crate) fn child(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.kill_on_drop(true);
    end_with_this_thread(command.as_std_mut());
    command
}

struct Recording {
    recorder: Child,
    group: Group,
    sound: JoinHandle<io::Result<Vec<u8>>>,
}

impl Recording {
    async fn open(program: &Path, arguments: &[&str]) -> Answer<Self> {
        let mut command = child(program);
        command.args(arguments).process_group(0).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut recorder = command.spawn().map_err(plain)?;
        let group = Group::of(&recorder);
        let mut stdout = recorder.stdout.take().expect("stdout is piped");
        let mut sound = Vec::new();
        let opening = async {
            if stdout.read_buf(&mut sound).await.map_err(plain)? > 0 {
                return Ok(recorder);
            }
            Err(complaint(&recorder.wait_with_output().await.map_err(plain)?))
        };
        let recorder = timeout(FIRST_SOUND_WITHIN, opening).await.map_err(|_| "no sound arrived")??;
        let sound = tokio::spawn(async move {
            stdout.take(LONGEST_RECORDING).read_to_end(&mut sound).await?;
            Ok(sound)
        });
        Ok(Self { recorder, group, sound })
    }

    async fn stop(self) -> Answer<Vec<u8>> {
        let Self { mut recorder, group, sound } = self;
        let ended_early = recorder.try_wait().map_err(plain)?.is_some() || sound.is_finished();
        drop(group);
        let closing = async { Ok((recorder.wait_with_output().await.map_err(plain)?, sound.await.map_err(plain)?.map_err(plain)?)) };
        let closed: Answer<_> = timeout(RECORDER_CLOSES_WITHIN, closing).await.map_err(|_| "The microphone did not close")?;
        let (output, mut sound) = closed?;
        if ended_early && (sound.len() as u64) < LONGEST_RECORDING {
            return Err(format!("The microphone stopped during the dictation. {}", complaint(&output)));
        }
        sound.truncate(sound.len() / 2 * 2);
        Ok(sound)
    }
}

/// sherpa-onnx gives the reason first, and then this line.
const SHERPA_REFUSAL: &str = "Errors in config!";

fn complaint(output: &Output) -> String {
    let errors = String::from_utf8_lossy(&output.stderr);
    let last = errors.lines().rev().map(str::trim).find(|line| !line.is_empty() && *line != SHERPA_REFUSAL);
    last.map_or_else(|| format!("It ended with {}", output.status), str::to_owned)
}

/// whisper-cli writes a line for each segment, like `[00:00:00.000 --> 00:00:11.000]   And so`.
/// A sound without words is a mark like `[BLANK_AUDIO]`, or a line like `(wind blowing)`.
fn words_of(text: &str) -> String {
    let lines = text.lines().map(|line| without_marks(without_time(line)));
    lines.filter(|line| !line.is_empty() && !is_sound(line)).collect::<Vec<_>>().join(" ")
}

fn without_time(line: &str) -> &str {
    match line.split_once(']') {
        Some((time, words)) if time.contains(" --> ") => words,
        _ => line,
    }
}

fn without_marks(line: &str) -> String {
    let is_mark = |inside: &str| !inside.is_empty() && inside.chars().all(|letter| letter.is_ascii_uppercase() || "_ ".contains(letter));
    let mut words = String::new();
    let mut rest = line;
    while let Some((before, after)) = rest.split_once('[') {
        words.push_str(before);
        rest = match after.split_once(']') {
            Some((inside, after)) if is_mark(inside) => after,
            _ => {
                words.push('[');
                after
            }
        };
    }
    words.push_str(rest);
    words.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_sound(line: &str) -> bool {
    [('[', ']'), ('(', ')')].into_iter().any(|(open, close)| {
        line.strip_prefix(open).and_then(|rest| rest.strip_suffix(close)).is_some_and(|inside| !inside.contains(close))
    })
}

async fn reach(address: &str) -> Answer<Url> {
    let (url, sockets) = local(address)?;
    let trouble = match timeout(SERVER_ACCEPTS_WITHIN, TcpStream::connect(&sockets[..])).await {
        Ok(Ok(_)) => return Ok(url),
        Ok(Err(error)) => plain(error),
        Err(late) => plain(late),
    };
    Err(format!("No speech server answers at {url}: {trouble}"))
}

/// Never asks a name server, because the answer for `localhost` could be another computer.
fn local(address: &str) -> Answer<(Url, Vec<SocketAddr>)> {
    if address.is_empty() {
        return Err("Enter the address of your speech server".into());
    }
    let url = Url::parse(address).map_err(|error| format!("{address} is not an address: {error}"))?;
    let hosts = match url.host() {
        Some(Host::Domain(LOCALHOST)) => LOOPBACK.to_vec(),
        Some(Host::Ipv4(ip)) if ip.is_loopback() => vec![ip.into()],
        Some(Host::Ipv6(ip)) if ip.is_loopback() => vec![ip.into()],
        _ => vec![],
    };
    match url.port_or_known_default() {
        Some(port) if url.scheme() == "http" && !hosts.is_empty() => {
            Ok((url, hosts.into_iter().map(|ip| SocketAddr::new(ip, port)).collect()))
        }
        _ => {
            Err("Use an http address on this computer, such as http://127.0.0.1:8080/inference. Orbit never sends recordings elsewhere."
                .into())
        }
    }
}

fn full_path(path: &str) -> Answer<PathBuf> {
    let path = PathBuf::from(path);
    if path.is_absolute() { Ok(path) } else { Err(format!("{} is not a full path. Start it with /.", path.display())) }
}

pub(crate) fn on_path(search: &[PathBuf], name: &str) -> Option<PathBuf> {
    search.iter().map(|folder| folder.join(name)).find(|file| is_program(file))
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
