use std::{
    ffi::OsString,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use reqwest::{
    multipart::{Form, Part},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{net::TcpStream, process::Command, sync::oneshot, time::timeout};
use url::{Host, Url};

#[cfg(unix)]
use crate::agentd::end_with_this_thread;
use crate::agentd::{ApiError, Client};
use call::CallControl;
use dictation::{Dictation, Idle};
use downloads::{Catalog, Downloads, Progress};
use microphones::{Microphone, Recording, open_microphone};
use programs::{SHERPA, Tool, WHISPER, check_whisper_model, run_sherpa, run_whisper};
use resident::Resident;
use sound::{BYTES_PER_SECOND, wav_header};
#[cfg(unix)]
use std::{fs, os::unix::fs::PermissionsExt, process::Output};

mod call;
mod dictation;
pub use call::CallEvent;
#[cfg(unix)]
mod meeting;
#[cfg(unix)]
pub use meeting::{NewRecording, Surroundings};
pub mod downloads;
#[cfg_attr(windows, path = "voice/windows.rs")]
pub mod microphones;
pub mod programs;
mod resident;
pub(crate) use resident::requested as recognizer_requested;
mod sound;

const SERVER_ACCEPTS_WITHIN: Duration = Duration::from_secs(1);
const SHORTEST_WAIT_FOR_TEXT: Duration = Duration::from_secs(60);
const LONGEST_ANSWER: usize = 1024 * 1024;

const LOCALHOST: &str = "localhost";
const LOOPBACK: [IpAddr; 2] = [IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)];

type Answer<T = ()> = Result<T, String>;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "runtime", rename_all = "lowercase")]
pub enum Engine {
    /// One of the models that Skydocked downloads. Only Canary needs a language.
    Model { id: String, language: String },
    /// A whisper.cpp model. A bare name is a file in the models folder, and an empty program means the one that Skydocked finds.
    File { program: String, path: String },
    /// An empty model leaves the choice to the server.
    Server { address: String, model: String },
    /// agentd holds the key and sends the recording.
    Cloud { provider: String },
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
    pub engine: Check,
    /// The models in the list that can run, whichever one the engine uses.
    pub installed: Vec<String>,
}

struct Session {
    id: u32,
    stage: Stage,
}

enum Stage {
    Call(CallControl),
    Working {
        _cancel: oneshot::Sender<()>,
    },
    /// A microphone test has no engine.
    Listening {
        recording: Box<Recording>,
        dictation: Option<Box<Dictation>>,
    },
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

/// Dictation, microphone tests and calls share one microphone.
pub struct Voice {
    pub downloads: Downloads,
    place: PathBuf,
    search: Vec<PathBuf>,
    http: reqwest::Client,
    client: Arc<Client>,
    session: Arc<Mutex<Option<Session>>>,
    standby: call::Standby,
    /// Tells speech from other sounds during a call.
    pub ear: fn() -> call::Ear,
    idle: Mutex<Option<Idle>>,
    #[cfg(unix)]
    pub surroundings: Surroundings,
    #[cfg(unix)]
    meeting: meeting::Slot,
}

impl Voice {
    pub fn new(place: PathBuf, catalog: Catalog, search: Vec<PathBuf>, client: Arc<Client>) -> Self {
        let here = LOOPBACK.map(|ip| SocketAddr::new(ip, 0));
        let http = reqwest::Client::builder().no_proxy().redirect(Policy::none()).resolve_to_addrs(LOCALHOST, &here).build();
        let http = http.expect("the HTTP client has a fixed, valid setup");
        Self {
            downloads: Downloads::new(place.clone(), catalog),
            place,
            search,
            http,
            client,
            session: Arc::default(),
            standby: Arc::default(),
            ear: call::hear_speech,
            idle: Mutex::default(),
            #[cfg(unix)]
            surroundings: Surroundings::default(),
            #[cfg(unix)]
            meeting: Mutex::default(),
        }
    }

    pub async fn status(&self, engine: &Engine) -> Status {
        let installed = if self.found(&SHERPA).is_some() { self.downloads.installed() } else { vec![] };
        Status { engine: self.ready(engine).await.into(), installed }
    }

    /// Downloads what the model still needs. That can be only the program, when the model came from another app.
    pub async fn install(&self, id: &str, progress: impl FnMut(Progress)) -> Answer {
        // Windows cannot replace the files of a loaded model.
        self.standby.lock().await.take();
        self.downloads.install(id, self.found(&SHERPA).is_none(), progress).await
    }

    pub async fn microphones(&self) -> Answer<Vec<Microphone>> {
        microphones::list(&self.search).await
    }

    /// Records with the first of the microphones that is connected, or with another one.
    pub async fn start(&self, id: u32, engine: Engine, microphones: &[String], levels: impl FnMut(f32) + Send + 'static) -> Answer {
        self.listen(id, microphones, Some(engine), Some(Box::new(levels))).await
    }

    pub async fn start_test(&self, id: u32, microphones: &[String]) -> Answer {
        self.listen(id, microphones, None, None).await
    }

    async fn listen(&self, id: u32, microphones: &[String], engine: Option<Engine>, levels: Option<microphones::Levels>) -> Answer {
        let (working, cancelled) = working(id);
        let idle = {
            let mut session = self.lock();
            if session.as_ref().is_some_and(|current| matches!(current.stage, Stage::Call(_))) {
                return Err("End the voice call before using the microphone here".into());
            }
            *session = Some(working);
            self.idle().take()
        };
        let opening = async {
            let dictation = if let Some(engine) = engine {
                let recognizer = self.recognizer(&engine)?;
                recognizer.ready().await?;
                Some(Box::new(Dictation::start(recognizer, idle)))
            } else {
                None
            };
            let recording = Box::new(open_microphone(&self.search, microphones, levels).await?);
            Ok(Stage::Listening { recording, dictation })
        };
        match unless_cancelled(cancelled, opening).await {
            Ok(stage) => self.settle(id, Some(stage), None),
            Err(reason) => self.settle(id, None, None).and(Err(reason)),
        }
    }

    pub async fn finish(&self, id: u32) -> Answer<String> {
        self.end(id, async |recognizer, sound| match recognizer {
            Some(recognizer) => {
                let words = recognizer.transcribe(&sound).await?;
                if words.is_empty() { Err("No words were heard".into()) } else { Ok(words) }
            }
            None => Err(ended()),
        })
        .await
    }

    /// Gives the recording as a WAV file. It stays on this computer.
    pub async fn finish_test(&self, id: u32) -> Answer<Vec<u8>> {
        self.end(id, async |_, sound| Ok(wav(&sound))).await
    }

    async fn end<T>(&self, id: u32, using: impl AsyncFnOnce(Option<&Recognizer>, Vec<u8>) -> Answer<T>) -> Answer<T> {
        let (recording, dictation, cancelled) = self.take_recording(id)?;
        let mut recognizer = None;
        let work = async {
            let sound = recording.stop().await?;
            if sound.iter().all(|byte| *byte == 0) {
                return Err("The microphone gave only silence. Check that it is not muted.".into());
            }
            if let Some(dictation) = dictation {
                recognizer = Some(dictation.finish().await);
            }
            using(recognizer.as_ref(), sound).await
        };
        let done = unless_cancelled(cancelled, work).await;
        let idle = if done.is_ok() { recognizer.and_then(|recognizer| Idle::keep(recognizer, dictation::KEEP_WARM)) } else { None };
        self.settle(id, None, idle)?;
        done
    }

    pub fn cancel(&self, id: u32) {
        let _ = self.settle(id, None, None);
    }

    pub fn stop(&self) {
        if let Ok(mut standby) = self.standby.try_lock() {
            standby.take();
        }
        let mut session = self.lock();
        self.idle().take();
        match session.as_ref().map(|current| &current.stage) {
            Some(Stage::Call(control)) => control.stop(),
            _ => *session = None,
        }
    }

    fn settle(&self, id: u32, next: Option<Stage>, idle: Option<Idle>) -> Answer {
        let mut session = self.lock();
        if session.as_ref().is_none_or(|current| current.id != id || matches!(current.stage, Stage::Call(_))) {
            return Err(ended());
        }
        *self.idle() = idle;
        *session = next.map(|stage| Session { id, stage });
        Ok(())
    }

    /// Leaves a working session behind under the same lock, so a cancel always finds the dictation.
    fn take_recording(&self, id: u32) -> Answer<(Recording, Option<Box<Dictation>>, oneshot::Receiver<()>)> {
        let mut session = self.lock();
        match session.take_if(|session| session.id == id && matches!(session.stage, Stage::Listening { .. })) {
            Some(Session { stage: Stage::Listening { recording, dictation }, .. }) => {
                let (working, cancelled) = working(id);
                *session = Some(working);
                Ok((*recording, dictation, cancelled))
            }
            _ => Err(ended()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn idle(&self) -> std::sync::MutexGuard<'_, Option<Idle>> {
        self.idle.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn found(&self, tool: &Tool) -> Option<PathBuf> {
        #[cfg(windows)]
        if tool.place == SHERPA.place {
            let dll = self.place.join(tool.place);
            return (dll.is_file() && dll.with_file_name("onnxruntime.dll").is_file()).then_some(dll);
        }
        let set_up = Some(self.place.join(tool.place)).filter(|file| is_program(file));
        set_up.or_else(|| on_path(&self.search, tool.name))
    }

    fn sherpa(&self) -> Answer<PathBuf> {
        let missing = "The program that runs this model is not downloaded yet. Choose Use next to the model in Voice settings.";
        self.found(&SHERPA).ok_or_else(|| missing.into())
    }

    fn whisper(&self, chosen: &str) -> Answer<PathBuf> {
        if chosen.is_empty() {
            let missing = "whisper-cli was not found. Install whisper.cpp, or enter the full path of its whisper-cli program.";
            return self.found(&WHISPER).ok_or_else(|| missing.into());
        }
        let path = full_path(chosen)?;
        if is_program(&path) { Ok(path) } else { Err(format!("{chosen} is not a program that can run")) }
    }

    async fn ready(&self, engine: &Engine) -> Answer<String> {
        self.recognizer(engine)?.ready().await
    }

    fn whisper_model(&self, path: &str) -> Answer<PathBuf> {
        if path.is_empty() {
            return Err("Enter the full path of a model file".into());
        }
        let path = if path.contains('/') { full_path(path)? } else { self.place.join(path) };
        check_whisper_model(&path)?;
        Ok(path)
    }

    fn recognizer(&self, engine: &Engine) -> Answer<Recognizer> {
        Ok(match engine {
            Engine::Model { id, language } => {
                let arguments = self.downloads.arguments(id, language)?;
                Recognizer::Model { program: self.sherpa()?, arguments, loaded: None }
            }
            Engine::File { program, path } => Recognizer::File { program: self.whisper(program)?, model: self.whisper_model(path)? },
            Engine::Server { address, model } => {
                let (url, sockets) = local(address)?;
                Recognizer::Server { http: self.http.clone(), url, sockets, model: model.clone() }
            }
            Engine::Cloud { provider } => Recognizer::Cloud { client: self.client.clone(), provider: provider.clone() },
        })
    }
}

impl Drop for Voice {
    fn drop(&mut self) {
        self.stop();
    }
}

enum Recognizer {
    Model { program: PathBuf, arguments: Vec<OsString>, loaded: Option<Arc<Resident>> },
    File { program: PathBuf, model: PathBuf },
    Server { http: reqwest::Client, url: Url, sockets: Vec<SocketAddr>, model: String },
    Cloud { client: Arc<Client>, provider: String },
}

impl Recognizer {
    /// Keeps the model in memory for as long as this recognizer lives. Without that, each recording loads it again.
    async fn stay_loaded(&mut self) -> Answer {
        if let Self::Model { program, arguments, loaded } = self {
            let resident = Resident::load(program, arguments).await;
            #[cfg(windows)]
            {
                *loaded = Some(Arc::new(resident?));
            }
            #[cfg(unix)]
            {
                *loaded = resident.ok().map(Arc::new);
            }
        }
        Ok(())
    }

    async fn load(mut self) -> Answer<Self> {
        self.ready().await?;
        self.stay_loaded().await?;
        Ok(self)
    }

    fn is_loaded(&self) -> bool {
        match self {
            Self::Model { loaded, .. } => loaded.as_ref().is_some_and(|loaded| !loaded.is_closed()),
            _ => true,
        }
    }

    /// Whether it can start on a sentence that may go on. A paid service would charge for what is thrown away.
    fn starts_early(&self) -> bool {
        !matches!(self, Self::Cloud { .. })
    }

    async fn ready(&self) -> Answer<String> {
        match self {
            Self::Model { program, .. } => Ok(shown(program.clone())),
            Self::File { model, .. } => Ok(shown(model.clone())),
            Self::Server { url, sockets, .. } => reach(url, sockets).await.map(|()| url.to_string()),
            Self::Cloud { client, provider } => {
                let providers = client.speech_providers().await.map_err(ApiError::into_message)?;
                let chosen = providers.into_iter().find(|known| known.id == *provider);
                let chosen = chosen.ok_or_else(|| format!("agentd has no speech provider named {provider:?}"))?;
                if chosen.key.is_some_and(|key| key.configured) {
                    Ok(chosen.model)
                } else {
                    Err(format!("{} needs an API key. Add it in Voice settings.", chosen.name))
                }
            }
        }
    }

    async fn transcribe(&self, sound: &[u8]) -> Answer<String> {
        let limit = SHORTEST_WAIT_FOR_TEXT + Duration::from_secs(4 * sound.len() as u64 / u64::from(BYTES_PER_SECOND));
        let writing = async {
            match self {
                Self::Model { program, arguments, loaded } => {
                    if let Some(loaded) = loaded
                        && let Ok(text) = loaded.hear(sound).await
                    {
                        return Ok(text);
                    }
                    run_sherpa(program, arguments.clone(), sound).await
                }
                Self::File { program, model } => run_whisper(program, model, sound).await,
                Self::Server { http, url, model, .. } => ask_server(http, url, model, sound).await,
                Self::Cloud { client, provider } => client.transcribe(provider, &wav(sound)).await.map_err(ApiError::into_message),
            }
        };
        if matches!(self, Self::Cloud { .. }) {
            // agentd has a time limit of its own, and says which provider was late.
            Ok(writing.await?.trim().to_owned())
        } else {
            let text = timeout(limit, writing).await.map_err(|_| format!("No text came within {} seconds", limit.as_secs()))??;
            Ok(words_of(&text))
        }
    }
}

async fn ask_server(http: &reqwest::Client, url: &Url, model: &str, sound: &[u8]) -> Answer<String> {
    let recording = Part::bytes(wav(sound)).file_name("dictation.wav").mime_str("audio/wav");
    let mut form = Form::new().part("file", recording.map_err(plain)?).text("response_format", "json");
    if !model.is_empty() {
        form = form.text("model", model.to_owned());
    }
    let unanswered = |error: reqwest::Error| format!("The speech server did not answer: {}", error.without_url());
    let mut answer = http.post(url.clone()).multipart(form).send().await.map_err(unanswered)?;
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

/// Ends with the dictation, and with Skydocked when Skydocked quits or crashes.
pub(crate) fn child(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    #[cfg(unix)]
    end_with_this_thread(command.as_std_mut());
    command
}

/// sherpa-onnx gives the reason first, and then this line.
#[cfg(unix)]
const SHERPA_REFUSAL: &str = "Errors in config!";

#[cfg(unix)]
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

fn wav(sound: &[u8]) -> Vec<u8> {
    [&wav_header(sound.len()), sound].concat()
}

async fn reach(url: &Url, sockets: &[SocketAddr]) -> Answer {
    let trouble = match timeout(SERVER_ACCEPTS_WITHIN, TcpStream::connect(sockets)).await {
        Ok(Ok(_)) => return Ok(()),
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
        _ => Err("Use an http address on this computer, such as http://127.0.0.1:8080/inference.".into()),
    }
}

fn full_path(path: &str) -> Answer<PathBuf> {
    let path = PathBuf::from(path);
    if path.is_absolute() { Ok(path) } else { Err(format!("{} is not a full path. Start it with /.", path.display())) }
}

pub(crate) fn on_path(search: &[PathBuf], name: &str) -> Option<PathBuf> {
    search.iter().map(|folder| folder.join(name)).find(|file| is_program(file))
}

#[cfg(windows)]
fn is_program(_: &Path) -> bool {
    false
}

#[cfg(unix)]
fn is_program(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0)
}

fn shown(path: PathBuf) -> String {
    path.display().to_string()
}

fn plain(error: impl ToString) -> String {
    error.to_string()
}

#[cfg(unix)]
fn no_recorder() -> String {
    "No recorder was found. Install parec, pw-record or arecord.".into()
}

fn ended() -> String {
    "This dictation has already ended".into()
}
