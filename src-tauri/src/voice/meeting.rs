//! Records a call that the user is in: the program that plays the others, and the microphone.
//! The sound stays in memory until it is text. Only the text goes to agentd.

use std::{
    collections::{BTreeMap, BTreeSet},
    future::pending,
    path::PathBuf,
    process::Stdio,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::Duration,
};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, BufReader, Lines},
    process::{Child, ChildStdout},
    sync::{mpsc, oneshot, watch},
    task::JoinHandle,
    time::{interval, sleep, timeout},
};

use super::{
    Answer, Engine, Recognizer, Voice,
    call::speech::{Detection, Detector, FRAME_BYTES},
    child,
    microphones::{Input, items, open_input, output_of, text},
    on_path,
};
use crate::agentd::{ApiError, Client, path_of};

/// Without news from the sound system. It also catches news that was missed.
const LOOKS_EVERY: Duration = Duration::from_secs(2);
const REPORTS_EVERY: Duration = Duration::from_secs(5);
const REOPENS_AFTER: Duration = Duration::from_secs(2);
/// The last sentences of a slow model. After this, the notes end without them.
const FINISHES_WITHIN: Duration = Duration::from_secs(45);
/// Up to 24 seconds each. A model that falls further behind loses sentences, and the notes say so.
const WAITING_SENTENCES: usize = 32;
/// agentd accepts this many at once.
const REPORTED_LINES: usize = 200;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewRecording {
    engine: Engine,
    microphones: Vec<String>,
    /// The name of the program that plays the call, or everything that the computer plays.
    app: Option<String>,
    use_model: bool,
}

pub(super) struct Active {
    id: String,
    controls: watch::Sender<Controls>,
    done: Option<JoinHandle<()>>,
}
pub(super) type Slot = Mutex<Option<Active>>;

#[derive(Clone, Copy, Default)]
struct Controls {
    stopped: bool,
    muted: bool,
}

#[derive(Clone, Copy, Serialize)]
enum Speaker {
    You,
    Others,
}

struct Sentence {
    line: u64,
    speaker: Speaker,
    sound: Vec<u8>,
}

#[derive(Clone, Serialize)]
struct Line {
    id: u64,
    speaker: Speaker,
    text: String,
}

/// What every listener of one recording shares.
#[derive(Clone)]
struct Heard {
    sentences: mpsc::Sender<Sentence>,
    lines: Arc<AtomicU64>,
    has_gap: Arc<AtomicBool>,
}

impl Heard {
    fn next_line(&self) -> u64 {
        self.lines.fetch_add(1, Ordering::Relaxed) + 1
    }
}

/// Turns the sound of one source into sentences.
struct Ear {
    heard: Heard,
    speaker: Speaker,
    detector: Detector,
    line: u64,
    frame: [u8; FRAME_BYTES],
    filled: usize,
}

impl Ear {
    fn new(heard: Heard, speaker: Speaker) -> Self {
        Self { heard, speaker, detector: Detector::default(), line: 0, frame: [0; FRAME_BYTES], filled: 0 }
    }

    fn space(&mut self) -> &mut [u8] {
        &mut self.frame[self.filled..]
    }

    fn take(&mut self, count: usize) {
        self.filled += count;
        if self.filled == FRAME_BYTES {
            self.filled = 0;
            let detection = self.detector.frame(&self.frame);
            self.send(detection);
        }
    }

    /// Also when the source goes away, because the words before that still count.
    fn finish(&mut self) {
        self.filled = 0;
        let detection = std::mem::take(&mut self.detector).finish();
        self.send(detection);
    }

    fn send(&mut self, detection: Option<Detection>) {
        let Some(Detection::Ended { sound: Some(sound), goes_on }) = detection else { return };
        // The sound of a sentence that goes on begins with the last one, so its text replaces that line.
        if !goes_on || self.line == 0 {
            self.line = self.heard.next_line();
        }
        if self.heard.sentences.try_send(Sentence { line: self.line, speaker: self.speaker, sound }).is_err() {
            self.heard.has_gap.store(true, Ordering::Relaxed);
        }
    }
}

/// The programs that play sound now, each once.
async fn playing(search: &[PathBuf]) -> Answer<Vec<(String, u64)>> {
    let pactl = on_path(search, "pactl").ok_or("pactl was not found. Install the PulseAudio tools (libpulse).")?;
    let streams = items(&output_of(&pactl, &["--format=json", "list", "sink-inputs"]).await?)?;
    let stream = |stream: &Value| {
        let name = ["application.name", "application.process.binary", "node.name"]
            .iter()
            .find_map(|property| text(stream.get("properties")?, &format!("/{property}")))?;
        Some((name.trim().to_owned(), stream.get("index")?.as_u64()?))
    };
    Ok(streams.iter().filter_map(stream).filter(|(name, _)| !name.is_empty()).collect())
}

/// What parec has to record now. A browser opens a new stream when a call reconnects, and headphones change the speakers.
async fn targets(search: &[PathBuf], app: Option<&str>) -> Answer<BTreeSet<String>> {
    if let Some(app) = app {
        let streams = playing(search).await?;
        return Ok(streams.into_iter().filter(|(name, _)| name == app).map(|(_, index)| format!("--monitor-stream={index}")).collect());
    }
    let pactl = on_path(search, "pactl").ok_or("pactl was not found")?;
    let speakers = output_of(&pactl, &["get-default-sink"]).await?;
    Ok(Some(speakers.trim()).filter(|name| !name.is_empty()).map(|name| format!("--device={name}.monitor")).into_iter().collect())
}

/// Tells at once when a program starts or stops to play, so that the first words of a call are not lost.
struct News {
    lines: Option<Lines<BufReader<ChildStdout>>>,
    _program: Option<Child>,
}

impl News {
    fn follow(search: &[PathBuf]) -> Self {
        let mut program = on_path(search, "pactl").and_then(|pactl| {
            child(&pactl).arg("subscribe").env("LC_ALL", "C").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()
        });
        let lines = program.as_mut().and_then(|program| program.stdout.take()).map(|stdout| BufReader::new(stdout).lines());
        Self { lines, _program: program }
    }

    async fn next(&mut self) {
        while let Some(lines) = &mut self.lines {
            match lines.next_line().await {
                // The volume of a stream changes often, and says nothing new.
                Ok(Some(line)) if line.contains("'change' on sink-input") || line.contains("on client") || line.contains("on source") => {}
                Ok(Some(_)) => return,
                _ => self.lines = None,
            }
        }
        pending().await
    }
}

struct Source {
    _stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

/// Follows the sound of the others until the recording stops.
async fn hear_others(
    search: Vec<PathBuf>,
    app: Option<String>,
    heard: Heard,
    open: Arc<AtomicUsize>,
    mut controls: watch::Receiver<Controls>,
) {
    let Some(parec) = on_path(&search, "parec") else { return };
    let mut news = News::follow(&search);
    let mut sources = BTreeMap::<String, Source>::new();
    loop {
        // A failed listing says nothing about the streams, so they stay.
        if let Ok(wanted) = targets(&search, app.as_deref()).await {
            let (kept, gone): (BTreeMap<_, _>, _) = std::mem::take(&mut sources)
                .into_iter()
                .partition(|(target, source)| wanted.contains(target) && !source.task.is_finished());
            sources = kept;
            drop(gone);
            for target in wanted {
                if sources.contains_key(&target) {
                    continue;
                }
                let (stop, stopped) = oneshot::channel();
                let task = tokio::spawn(hear_source(parec.clone(), target.clone(), heard.clone(), stopped));
                sources.insert(target, Source { _stop: stop, task });
            }
            open.store(sources.len(), Ordering::Relaxed);
        }
        tokio::select! {
            _ = controls.wait_for(|controls| controls.stopped) => break,
            () = news.next() => {}
            () = sleep(LOOKS_EVERY) => {}
        }
    }
    for Source { _stop: stop, task } in sources.into_values() {
        drop(stop);
        let _ = task.await;
    }
}

async fn hear_source(parec: PathBuf, target: String, heard: Heard, mut stopped: oneshot::Receiver<()>) {
    let opened = tokio::select! {
        _ = &mut stopped => return,
        input = Input::follow(&parec, &target) => input,
    };
    let Ok(mut input) = opened else { return };
    let mut ear = Ear::new(heard, Speaker::Others);
    loop {
        let read = tokio::select! {
            biased;
            _ = &mut stopped => None,
            read = input.read_when_playing(ear.space()) => read,
        };
        let Some(count) = read else { break };
        ear.take(count);
    }
    ear.finish();
}

/// Follows the microphone, and opens it again when it comes back.
async fn hear_you(
    search: Vec<PathBuf>,
    microphones: Vec<String>,
    first: Input,
    heard: Heard,
    open: Arc<AtomicBool>,
    mut controls: watch::Receiver<Controls>,
) {
    let mut input = Some(first);
    let mut ear = Ear::new(heard, Speaker::You);
    loop {
        let Controls { stopped, muted } = *controls.borrow_and_update();
        if stopped {
            break;
        }
        if muted {
            // The microphone closes, so that its light goes out too.
            input = None;
            if controls.changed().await.is_err() {
                break;
            }
            continue;
        }
        let Some(current) = &mut input else {
            input = tokio::select! {
                _ = controls.changed() => None,
                opened = open_input(&search, &microphones, true) => opened.ok(),
            };
            open.store(input.is_some(), Ordering::Relaxed);
            if input.is_none() {
                tokio::select! {
                    changed = controls.changed() => if changed.is_err() { break },
                    () = sleep(REOPENS_AFTER) => {}
                }
            }
            continue;
        };
        let read = tokio::select! {
            biased;
            changed = controls.changed() => {
                if changed.is_err() {
                    break;
                }
                ear.finish();
                continue;
            }
            read = current.read(ear.space()) => read,
        };
        if let Ok(count) = read {
            ear.take(count);
        } else {
            ear.finish();
            open.store(false, Ordering::Relaxed);
            input = None;
        }
    }
    ear.finish();
}

/// One sentence at a time, in the order in which they ended.
async fn write_down(
    recognizer: Recognizer,
    mut sentences: mpsc::Receiver<Sentence>,
    lines: mpsc::UnboundedSender<Line>,
    has_gap: Arc<AtomicBool>,
) {
    while let Some(Sentence { line, speaker, sound }) = sentences.recv().await {
        match recognizer.transcribe(&sound).await {
            Ok(text) if text.chars().any(char::is_alphanumeric) => {
                if lines.send(Line { id: line, speaker, text }).is_err() {
                    return;
                }
            }
            Ok(_) => {}
            Err(_) => has_gap.store(true, Ordering::Relaxed),
        }
    }
}

struct Report {
    client: Arc<Client>,
    path: String,
    hears_meeting: Arc<AtomicUsize>,
    hears_you: Arc<AtomicBool>,
    has_gap: Arc<AtomicBool>,
}

impl Report {
    async fn send(&self, lines: &[Line]) -> Result<Value, ApiError> {
        let body = json!({
            "captions": lines, "hearsMeeting": self.hears_meeting.load(Ordering::Relaxed) > 0,
            "hearsYou": self.hears_you.load(Ordering::Relaxed), "gap": self.has_gap.load(Ordering::Relaxed),
        });
        self.client.call(Method::POST, &self.path, Some(body)).await
    }

    /// Ends when every line has arrived, or when agentd says that the recording is over.
    async fn run(self, mut lines: mpsc::UnboundedReceiver<Line>) {
        let mut waiting = Vec::<Line>::new();
        let mut beat = interval(REPORTS_EVERY);
        let mut is_open = true;
        while is_open || !waiting.is_empty() {
            tokio::select! {
                line = lines.recv(), if is_open => match line {
                    Some(line) => waiting.push(line),
                    None => is_open = false,
                },
                _ = beat.tick() => {}
            }
            while let Ok(line) = lines.try_recv() {
                waiting.push(line);
            }
            let count = waiting.len().min(REPORTED_LINES);
            match self.send(&waiting[..count]).await {
                Ok(_) => drop(waiting.drain(..count)),
                // agentd knows no such recording any more, or it ended there.
                Err(ApiError::Missing(_) | ApiError::Busy(_) | ApiError::Refused(_)) => return,
                Err(_) => sleep(REOPENS_AFTER).await,
            }
        }
    }
}

impl Voice {
    /// The names of the programs that play sound, for the user to choose the one with the call.
    pub async fn playing_programs(&self) -> Answer<Vec<String>> {
        Ok(playing(&self.search).await?.into_iter().map(|(name, _)| name).collect::<BTreeSet<_>>().into_iter().collect())
    }

    /// Answers with the meetings of the Bot once the microphone is open and the model is loaded.
    pub async fn start_recording(&self, bot: &str, NewRecording { engine, microphones, app, use_model }: NewRecording) -> Answer<Value> {
        if matches!(engine, Engine::Cloud { .. }) {
            return Err("Recording a meeting needs a speech model on this computer. Choose one in Voice settings.".into());
        }
        if self.client.sessions.is_home() {
            return Err("Recording a meeting needs a Bot on this computer.".into());
        }
        if on_path(&self.search, "parec").is_none() {
            return Err("parec was not found. Install the PulseAudio tools (libpulse).".into());
        }
        let (controls, watching) = watch::channel(Controls::default());
        {
            let mut slot = self.recording();
            if slot.as_ref().is_some_and(|active| active.done.as_ref().is_none_or(|done| !done.is_finished())) {
                return Err("Skydocked is already recording a meeting. Stop it first.".into());
            }
            *slot = Some(Active { id: String::new(), controls, done: None });
        }
        let opening = async {
            targets(&self.search, app.as_deref()).await?;
            let recognizer = async { self.recognizer(&engine)?.load().await };
            let (recognizer, microphone) = tokio::try_join!(recognizer, open_input(&self.search, &microphones, true))?;
            let body = json!({ "consent": true, "app": app, "useModel": use_model });
            let path = path_of(&["meetings", "bots", bot, "record"]);
            let view = self.client.call(Method::POST, &path, Some(body)).await.map_err(ApiError::into_message)?;
            let id = view.pointer("/active/id").and_then(Value::as_str).ok_or("agentd did not start the recording")?.to_owned();
            Ok::<_, String>((recognizer, microphone, view, id))
        };
        let (recognizer, microphone, view, id) = match opening.await {
            Ok(opened) => opened,
            Err(reason) => {
                self.recording().take();
                return Err(reason);
            }
        };

        let (sentences, spoken) = mpsc::channel(WAITING_SENTENCES);
        let (lines, written) = mpsc::unbounded_channel();
        let has_gap = Arc::new(AtomicBool::new(false));
        let heard = Heard { sentences, lines: Arc::default(), has_gap: has_gap.clone() };
        let report = Report {
            client: self.client.clone(),
            path: path_of(&["meetings", "bots", bot, &id, "captions"]),
            hears_meeting: Arc::default(),
            hears_you: Arc::new(AtomicBool::new(true)),
            has_gap: has_gap.clone(),
        };
        let others = hear_others(self.search.clone(), app, heard.clone(), report.hears_meeting.clone(), watching.clone());
        let you = hear_you(self.search.clone(), microphones, microphone, heard, report.hears_you.clone(), watching);
        let done = tokio::spawn(async move {
            let working = async {
                tokio::join!(others, you, write_down(recognizer, spoken, lines, has_gap));
                pending::<()>().await;
            };
            // The report outlives the listeners, and takes them along when agentd ends the recording.
            tokio::select! {
                () = report.run(written) => {}
                () = working => {}
            }
        });
        if let Some(active) = self.recording().as_mut() {
            active.id = id;
            active.done = Some(done);
        }
        Ok(view)
    }

    /// Stops listening at once, and waits for the text of what was already said. False when it is not recorded here.
    pub async fn stop_recording(&self, id: &str) -> bool {
        let done = {
            let mut slot = self.recording();
            let Some(active) = slot.as_mut().filter(|active| active.id == id) else { return false };
            active.controls.send_modify(|controls| controls.stopped = true);
            active.done.take()
        };
        let Some(mut done) = done else { return true };
        if timeout(FINISHES_WITHIN, &mut done).await.is_err() {
            done.abort();
        }
        self.recording().take_if(|active| active.id == id);
        true
    }

    /// The microphone alone. The others stay on the record.
    pub fn mute_recording(&self, id: &str, muted: bool) {
        if let Some(active) = self.recording().as_ref().filter(|active| active.id == id) {
            active.controls.send_modify(|controls| controls.muted = muted);
        }
    }

    fn recording(&self) -> MutexGuard<'_, Option<Active>> {
        self.meeting.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
