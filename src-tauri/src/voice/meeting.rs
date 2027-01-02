//! Records a call that the user is in: the browser that plays the others, and the microphone.
//! The sound stays in memory until it is text. Only the text goes to agentd, and the answers to these reports are the
//! only way to mute or to stop a recording.

use std::{
    collections::{BTreeMap, BTreeSet},
    future::pending,
    path::PathBuf,
    process::Stdio,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, AtomicU64, Ordering},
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
    time::{Instant, interval, sleep, timeout},
};

use super::{
    Answer, Engine, Recognizer, Voice,
    call::{
        self,
        speech::{Detection, Detector, FRAME_BYTES},
    },
    child,
    microphones::{Input, open_input},
    on_path,
};
use crate::{
    agentd::{ApiError, Client, path_of},
    journal::{self, Level},
    windows,
};
use browser::{Browser, Followed, Sight};

mod browser;

/// Without news from the sound system. It also catches news that was missed, and calls without a microphone.
const LOOKS_EVERY: Duration = Duration::from_secs(2);
/// The user waits for as long when they mute or stop.
const REPORTS_EVERY: Duration = Duration::from_secs(1);
const REOPENS_AFTER: Duration = Duration::from_secs(2);
/// The last sentences of a slow model. After this, the notes end without them.
const FINISHES_WITHIN: Duration = Duration::from_secs(45);
/// Up to 24 seconds each. A model that falls further behind loses sentences, and the notes say so.
const WAITING_SENTENCES: usize = 32;
/// agentd accepts this many at once.
const REPORTED_LINES: usize = 200;
/// agentd gives up a recorder that is silent for 45 seconds, so nobody needs the sound any more.
const UNHEARD_FOR: Duration = Duration::from_secs(60);
/// The recording begins without a microphone that takes longer, and it joins later.
const MICROPHONE_WITHIN: Duration = Duration::from_secs(5);
/// The detector tells about the end of a sentence up to 256 ms late.
const TAIL_MS: i64 = 128;
/// The two voiced frames that start a sentence.
const ONSET_MS: i64 = 64;
const FRAME_MS: i64 = 32;

pub struct NewRecording {
    pub id: String,
    /// The user is in the call already when there is none.
    pub link: Option<String>,
    pub engine: Option<Engine>,
    pub microphones: Vec<String>,
}

/// What the recorder reads besides the sound system.
#[derive(Clone)]
pub struct Surroundings {
    pub processes: PathBuf,
    /// A call that reconnects, or a page that loads again, is away for shorter than this.
    pub grace: Duration,
}

impl Default for Surroundings {
    fn default() -> Self {
        Self { processes: "/proc".into(), grace: Duration::from_secs(30) }
    }
}

pub(super) struct Active {
    id: String,
    /// Ends the recording when it is dropped.
    running: oneshot::Sender<()>,
}
pub(super) type Slot = Mutex<Option<Active>>;

/// Why nothing is recorded, in the words of agentd.
struct Failure {
    reason: &'static str,
    detail: String,
}

impl Failure {
    fn new(reason: &'static str) -> impl FnOnce(String) -> Self {
        move |detail| Self { reason, detail }
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Controls {
    stopped: bool,
    muted: bool,
}

/// What the browser does now.
#[derive(Clone, Copy, Default)]
struct Others {
    is_heard: bool,
    /// In milliseconds of the recording. What is said from here on belongs to the call only when the call comes back.
    away_since: Option<u64>,
    has_ended: bool,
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
    start: u64,
    end: u64,
}

#[derive(Clone, Serialize)]
struct Line {
    id: u64,
    speaker: Speaker,
    text: String,
    /// Milliseconds since the recording began.
    start: u64,
    end: u64,
}

/// What every listener of one recording shares.
#[derive(Clone)]
struct Heard {
    sentences: mpsc::Sender<Sentence>,
    lines: Arc<AtomicU64>,
    has_gap: Arc<AtomicBool>,
    began: Instant,
    ear: fn() -> call::Ear,
}

/// Only for the log. Standard error gets nothing, because no rule cleans what goes there.
fn log(message: &'static str, error: &str) {
    journal::write(Level::Error, message, json!({ "error": error }));
}

impl Heard {
    fn at(&self, moment: Instant) -> u64 {
        u64::try_from(moment.duration_since(self.began).as_millis()).unwrap_or(u64::MAX)
    }

    fn next_line(&self) -> u64 {
        self.lines.fetch_add(1, Ordering::Relaxed) + 1
    }
}

/// Tells when a frame was heard, in milliseconds of the recording. A busy computer reads the sound late and then all at once,
/// so the frames count the time, from the earliest beginning that the last seconds agree with. That also corrects sound that
/// got lost and clocks that do not run alike. A source that paused begins anew.
#[derive(Default)]
struct Clock {
    frames: i64,
    /// The earliest beginning in the seconds before, and in the seconds since then.
    begins: Option<(i64, i64)>,
    latest: i64,
}

impl Clock {
    const WINDOW: i64 = 2_000 / FRAME_MS;
    const PAUSE_MS: i64 = 1_000;

    fn frame(&mut self, now: i64) {
        self.frames += 1;
        let heard = self.frames * FRAME_MS;
        let begin = now - heard;
        let (before, since) = self.begins.filter(|(before, since)| begin - before.min(since) < Self::PAUSE_MS).unwrap_or((begin, begin));
        let since = since.min(begin);
        self.begins = Some(if self.frames % Self::WINDOW == 0 { (since, begin) } else { (before, since) });
        self.latest = before.min(since) + heard;
    }

    fn before(&self, milliseconds: i64) -> u64 {
        u64::try_from(self.latest - milliseconds).unwrap_or(0)
    }
}

/// Turns the sound of one source into sentences.
struct Ear {
    heard: Heard,
    speaker: Speaker,
    detector: Detector,
    line: u64,
    start: u64,
    /// When the last speech began.
    onset: u64,
    clock: Clock,
    frame: [u8; FRAME_BYTES],
    filled: usize,
}

impl Ear {
    fn new(heard: Heard, speaker: Speaker) -> Self {
        Self {
            detector: Detector::new((heard.ear)()),
            heard,
            speaker,
            line: 0,
            start: 0,
            onset: 0,
            clock: Clock::default(),
            frame: [0; FRAME_BYTES],
            filled: 0,
        }
    }

    fn space(&mut self) -> &mut [u8] {
        &mut self.frame[self.filled..]
    }

    fn take(&mut self, count: usize) {
        self.filled += count;
        if self.filled == FRAME_BYTES {
            self.filled = 0;
            self.clock.frame(self.heard.at(Instant::now()).cast_signed());
            let detection = self.detector.frame(&self.frame);
            self.send(detection);
        }
    }

    /// Also when the source goes away, because the words before that still count.
    fn finish(&mut self) {
        self.filled = 0;
        let fresh = Detector::new((self.heard.ear)());
        let detection = std::mem::replace(&mut self.detector, fresh).finish();
        self.send(detection);
    }

    fn send(&mut self, detection: Option<Detection>) {
        let (sound, goes_on) = match detection {
            Some(Detection::Started) => {
                self.onset = self.clock.before(ONSET_MS);
                return;
            }
            Some(Detection::Ended { sound: Some(sound), goes_on }) => (sound, goes_on),
            _ => return,
        };
        // The sound of a sentence that goes on begins with the last one, so its text replaces that line.
        if !goes_on || self.line == 0 {
            self.line = self.heard.next_line();
            self.start = self.onset;
        }
        let end = self.clock.before(TAIL_MS).max(self.start);
        let sentence = Sentence { line: self.line, speaker: self.speaker, sound, start: self.start, end };
        if self.heard.sentences.try_send(sentence).is_err() {
            self.heard.has_gap.store(true, Ordering::Relaxed);
        }
    }
}

/// Tells at once when a program starts or stops to play or to listen, so that the first words of a call are not lost.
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
                Ok(Some(line)) => {
                    // The volume of a stream changes often, and says nothing new.
                    if !line.contains("'change'") && (line.contains("on sink-input") || line.contains("on source-output")) {
                        return;
                    }
                }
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

/// Follows the browser with the call until the recording stops. A browser opens a new stream when a call reconnects.
async fn hear_others(
    search: Vec<PathBuf>,
    Surroundings { processes, grace }: Surroundings,
    mut followed: Followed,
    heard: Heard,
    others: watch::Sender<Others>,
    mut controls: watch::Receiver<Controls>,
) {
    let Some(parec) = on_path(&search, "parec") else { return };
    let mut news = News::follow(&search);
    let mut sources = BTreeMap::<u64, Source>::new();
    loop {
        // A failed look says nothing about the streams, so they stay.
        if let Ok(sight) = Sight::look(&search, &processes).await {
            let now = Instant::now();
            followed.see(&sight, now);
            let wanted = followed.browser().map(|browser| sight.streams_of(browser)).unwrap_or_default();
            sources.retain(|stream, source| wanted.contains(stream) && !source.task.is_finished());
            for stream in wanted {
                sources.entry(stream).or_insert_with(|| {
                    let (stop, stopped) = oneshot::channel();
                    let target = format!("--monitor-stream={stream}");
                    Source { _stop: stop, task: tokio::spawn(hear_source(parec.clone(), target, heard.clone(), stopped)) }
                });
            }
            others.send_replace(Others {
                is_heard: !sources.is_empty(),
                away_since: followed.away_since().map(|since| heard.at(since)),
                has_ended: followed.has_left(now, grace),
            });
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
    let mut input = match opened {
        Ok(input) => input,
        Err(error) => return log("a recording could not hear the browser", &error),
    };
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
    mut input: Option<Input>,
    heard: Heard,
    open: Arc<AtomicBool>,
    mut controls: watch::Receiver<Controls>,
) {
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
                changed = controls.changed() => if changed.is_err() { break } else { continue },
                opened = open_input(&search, &microphones, true) => match opened {
                    Ok(opened) => Some(opened),
                    Err(error) => {
                        log("a recording could not open the microphone", &error);
                        None
                    }
                },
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
        match read {
            Ok(count) => ear.take(count),
            Err(error) => {
                log("a recording lost the microphone", &error);
                ear.finish();
                open.store(false, Ordering::Relaxed);
                input = None;
            }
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
    while let Some(Sentence { line, speaker, sound, start, end }) = sentences.recv().await {
        match recognizer.transcribe(&sound).await {
            Ok(text) if text.chars().any(char::is_alphanumeric) => {
                if lines.send(Line { id: line, speaker, text, start, end }).is_err() {
                    return;
                }
            }
            Ok(_) => {}
            Err(error) => {
                log("a sentence of a recording could not be recognized", &error);
                has_gap.store(true, Ordering::Relaxed);
            }
        }
    }
}

struct Report {
    client: Arc<Client>,
    id: String,
    others: watch::Receiver<Others>,
    hears_you: Arc<AtomicBool>,
    has_gap: Arc<AtomicBool>,
    controls: watch::Sender<Controls>,
}

#[derive(Deserialize)]
struct Orders {
    muted: bool,
    stopping: bool,
}

impl Report {
    async fn post(&self, step: &str, body: Value) -> Result<Value, ApiError> {
        self.client.call(Method::POST, &path_of(&["meetings", &self.id, step]), Some(body)).await
    }

    async fn send(&self, others: Others, lines: &[&Line]) -> Result<Orders, ApiError> {
        let body = json!({
            "captions": lines, "hearsMeeting": others.is_heard, "hearsYou": self.hears_you.load(Ordering::Relaxed),
            "gap": self.has_gap.load(Ordering::Relaxed), "ended": others.has_ended,
        });
        let answer = self.post("captions", body).await?;
        serde_json::from_value(answer).map_err(|error| ApiError::Unreachable(error.to_string()))
    }

    /// Ends when every line has arrived, or when agentd says that the recording is over.
    async fn run(self, mut lines: mpsc::UnboundedReceiver<Line>) {
        let mut waiting = Vec::<Line>::new();
        let mut beat = interval(REPORTS_EVERY);
        let mut answered = Instant::now();
        let mut stopped = None;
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
            if is_open && stopped.is_some_and(|since: Instant| since.elapsed() >= FINISHES_WITHIN) {
                self.has_gap.store(true, Ordering::Relaxed);
                is_open = false;
            }
            let others = *self.others.borrow();
            let is_of_the_call = |line: &Line| others.away_since.is_none_or(|since| line.start < since);
            // The user can stop the recording after they left the call, and what they said in between belongs to neither.
            if others.has_ended || stopped.is_some() {
                waiting.retain(is_of_the_call);
            }
            let ready = waiting.iter().filter(|line| is_of_the_call(line));
            let ready: Vec<_> = ready.take(REPORTED_LINES).collect();
            let sent: BTreeSet<_> = ready.iter().map(|line| (line.id, line.end)).collect();
            match self.send(others, &ready).await {
                Ok(Orders { muted, stopping }) => {
                    answered = Instant::now();
                    if stopping {
                        stopped.get_or_insert(answered);
                    }
                    self.controls.send_if_modified(|now| {
                        let next = Controls { stopped: now.stopped || stopping, muted };
                        std::mem::replace(now, next) != next
                    });
                }
                // agentd knows no such recording any more, or it ended there.
                Err(ApiError::Missing(_) | ApiError::Busy(_)) => return,
                Err(error) if answered.elapsed() >= UNHEARD_FOR => {
                    return log("a recording ended, because agentd did not answer", &error.into_message());
                }
                // These lines would be refused again. The rest of the call goes on without them.
                Err(ApiError::Refused(error)) => {
                    log("agentd refused lines of a recording", &error);
                    self.has_gap.store(true, Ordering::Relaxed);
                }
                Err(error) => {
                    log("a report of a recording did not arrive", &error.into_message());
                    sleep(REOPENS_AFTER).await;
                    continue;
                }
            }
            waiting.retain(|line| !sent.contains(&(line.id, line.end)));
        }
        while let Err(ApiError::Unreachable(_)) = self.post("finish", json!({})).await
            && answered.elapsed() < UNHEARD_FOR
        {
            sleep(REOPENS_AFTER).await;
        }
    }
}

impl Voice {
    /// Ends a recording without its last words, because its agentd closes.
    pub fn end_recording(&self) {
        self.meeting.lock().unwrap_or_else(PoisonError::into_inner).take();
    }

    /// Opens the call and records it until agentd ends the recording. Answers once it records, or once agentd knows why not.
    pub async fn begin_recording(&self, NewRecording { id, link, engine, microphones }: NewRecording) -> Answer {
        if self.client.sessions.is_home() {
            return Err("Recording a meeting needs a Bot on this computer.".into());
        }
        let (running, mut over) = oneshot::channel();
        {
            let mut slot = self.meeting.lock().unwrap_or_else(PoisonError::into_inner);
            if slot.as_ref().is_some_and(|active| active.id == id && !active.running.is_closed()) {
                return Ok(());
            }
            // agentd knows one recording at a time, so an older one is over.
            *slot = Some(Active { id: id.clone(), running });
        }
        let tell =
            async |step: &str, body: Value| match self.client.call(Method::POST, &path_of(&["meetings", &id, step]), Some(body)).await {
                Ok(_) => Ok(true),
                Err(ApiError::Missing(_) | ApiError::Busy(_)) => Ok(false),
                Err(error) => Err(error.into_message()),
            };
        let opened = tokio::select! {
            _ = &mut over => return Ok(()),
            opened = self.open_recording(link, engine, &microphones) => opened,
        };
        let (recognizer, browser, microphone) = match opened {
            Ok(opened) => opened,
            Err(Failure { reason, detail }) => {
                journal::write(Level::Error, "a recording could not start", json!({ "outcome": reason, "error": detail }));
                let detail: String = detail.chars().take(500).collect();
                return tell("fail", json!({ "reason": reason, "detail": detail })).await.map(drop);
            }
        };
        let name = browser.as_ref().map(|browser| browser.name.chars().take(200).collect::<String>());
        if !tell("begin", json!({ "app": name, "hearsYou": microphone.is_some() })).await? {
            return Ok(());
        }

        let (sentences, spoken) = mpsc::channel(WAITING_SENTENCES);
        let (lines, written) = mpsc::unbounded_channel();
        let (controls, watching) = watch::channel(Controls::default());
        let (others, seen) = watch::channel(Others::default());
        let has_gap = Arc::new(AtomicBool::new(false));
        let heard = Heard { sentences, lines: Arc::default(), has_gap: has_gap.clone(), began: Instant::now(), ear: self.ear };
        let hears_you = Arc::new(AtomicBool::new(microphone.is_some()));
        let report = Report {
            client: self.client.clone(),
            id: id.clone(),
            others: seen,
            hears_you: hears_you.clone(),
            has_gap: has_gap.clone(),
            controls,
        };
        let followed = Followed::new(browser);
        let others = hear_others(self.search.clone(), self.surroundings.clone(), followed, heard.clone(), others, watching.clone());
        let you = hear_you(self.search.clone(), microphones, microphone, heard, hears_you, watching);
        tokio::spawn(async move {
            let working = async {
                tokio::join!(others, you, write_down(recognizer, spoken, lines, has_gap));
                pending::<()>().await;
            };
            // The report outlives the listeners, and takes them along when agentd ends the recording.
            tokio::select! {
                () = report.run(written) => {}
                () = working => {}
                _ = over => {}
            }
        });
        Ok(())
    }

    /// The call opens first, because the user should not wait for a model.
    async fn open_recording(
        &self,
        link: Option<String>,
        engine: Option<Engine>,
        microphones: &[String],
    ) -> Result<(Recognizer, Option<Browser>, Option<Input>), Failure> {
        if let Some(link) = link {
            let opener = on_path(&self.search, "xdg-open").ok_or_else(|| "xdg-open was not found.".to_owned());
            let opener = opener.map_err(Failure::new("other"))?;
            let opened = windows::open_meeting(&opener, &link).await;
            opened.map_err(|error| Failure::new("other")(format!("Your browser could not open the link: {error}.")))?;
        }
        let engine = engine.filter(|engine| !matches!(engine, Engine::Cloud { .. }));
        let engine = engine.ok_or_else(|| Failure::new("no_model")(String::new()))?;
        for tool in ["pactl", "parec"] {
            on_path(&self.search, tool).ok_or_else(|| Failure::new("no_sound_tools")(format!("{tool} was not found.")))?;
        }
        let model = async { self.recognizer(&engine)?.load().await };
        let microphone = async { timeout(MICROPHONE_WITHIN, open_input(&self.search, microphones, true)).await.ok()?.ok() };
        let (model, browser, microphone) = tokio::join!(model, Browser::of_the_user(&self.search), microphone);
        Ok((model.map_err(Failure::new("no_model"))?, browser, microphone))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How far off the clock is after each frame, for frames that were spoken and read at these times.
    fn off(frames: impl Iterator<Item = (i64, i64)>) -> Vec<i64> {
        let mut clock = Clock::default();
        frames
            .map(|(spoken, read)| {
                clock.frame(read);
                clock.latest - spoken
            })
            .collect()
    }

    #[test]
    fn a_clock_of_frames_stays_right() {
        let within = |off: &[i64], limit: i64| assert!(off.iter().all(|off| off.abs() <= limit), "{off:?}");
        let frame = |at: i64| 5_000 + at * FRAME_MS;
        // The computer is busy again and again, and reads up to 0.9 seconds of sound late.
        within(&off((0..5_000).map(|at| (frame(at), frame(at).max(5_000 + at / 100 * 100 * FRAME_MS + 900)))).split_off(100), 30);
        // Some sound was lost.
        let lost = off((0..1_000).map(|at| frame(if at < 300 { at } else { at + 20 })).map(|time| (time, time)));
        within(&lost[..300], 0);
        within(&lost[300 + 2 * 62..], 0);
        // The source paused for ten minutes.
        within(&off((0..1_000).map(|at| frame(if at < 300 { at } else { at + 25_000 })).map(|time| (time, time))), 0);
        // Eight hours with a sound card whose clock is too slow or too fast.
        for percent in [99_990, 100_010] {
            within(&off((0..900_000).map(|at| frame(at) * percent / 100_000).map(|time| (time, time))), 5);
        }
    }
}
