use std::{
    collections::VecDeque,
    future::{Future, pending},
    pin::Pin,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};

use serde::Serialize;
use tokio::sync::{oneshot, watch};

use super::{
    Answer, Engine, Recognizer, Session, Stage, Voice,
    microphones::{Input, open_input, prepare_input},
    sound::rms,
};

pub(super) mod speech;
use speech::{Detection, Detector, FRAME_BYTES};

#[cfg(all(test, unix))]
mod tests;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum CallEvent {
    Speech,
    /// `goes_on` says that the text begins with the last one, which had only paused.
    #[serde(rename_all = "camelCase")]
    Transcript {
        text: String,
        goes_on: bool,
    },
    Error {
        message: String,
    },
    Silence,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Listening,
    Muted,
    Stopped,
}

#[derive(Clone, Copy)]
struct Capture {
    mode: Mode,
    revision: u64,
}

pub(super) struct CallControl(watch::Sender<Capture>);

impl CallControl {
    fn change(&self, mode: Mode) {
        self.0.send_if_modified(|capture| {
            if capture.mode == mode || capture.mode == Mode::Stopped {
                return false;
            }
            capture.mode = mode;
            capture.revision += 1;
            true
        });
    }

    pub(super) fn stop(&self) {
        self.change(Mode::Stopped);
    }
}

struct Lease {
    session: Weak<Mutex<Option<Session>>>,
    id: u32,
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let Some(session) = self.session.upgrade() {
            let mut slot = session.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            slot.take_if(|current| current.id == self.id && matches!(current.stage, Stage::Call(_)));
        }
    }
}

/// What takes seconds to load before a call can hear anything. It waits here, so that a call starts with the click.
pub(super) struct Line {
    engine: Engine,
    microphones: Vec<String>,
    recognizer: Recognizer,
    /// Open, and not recording.
    input: Option<Input>,
}
pub(super) type Standby = Arc<tokio::sync::Mutex<Option<Line>>>;

/// A microphone that waited gives its first sound in about 20 ms.
const WAKES_WITHIN: Duration = Duration::from_secs(1);

impl Voice {
    /// Loads what the next call needs. A call that starts in the meantime waits for this instead of loading it again.
    pub async fn prepare_call(&self, engine: Engine, microphones: &[String]) -> Answer {
        let mut standby = self.standby.lock().await;
        if self.lock().is_some() {
            return Ok(());
        }
        let (recognizer, input) = match standby.take() {
            Some(line) if line.engine == engine => (Some(line.recognizer).filter(Recognizer::is_loaded), line.input),
            Some(line) => (None, line.input),
            None => (None, None),
        };
        let recognizer = async {
            match recognizer {
                Some(recognizer) => Ok(recognizer),
                None => self.recognizer(&engine)?.load().await,
            }
        };
        let input = async {
            if let Some(mut input) = input
                && input.is_current(microphones).await
            {
                return Some(input);
            }
            prepare_input(&self.search, microphones).await
        };
        let (recognizer, input) = tokio::join!(recognizer, input);
        *standby = Some(Line { recognizer: recognizer?, engine, microphones: microphones.to_vec(), input });
        Ok(())
    }

    /// Gives the memory and the microphone back.
    pub async fn release_call(&self) {
        self.standby.lock().await.take();
    }

    /// Answers once the microphone has given its first sound.
    pub async fn start_call(
        &self,
        id: u32,
        engine: Engine,
        microphones: &[String],
        mut send: impl FnMut(CallEvent) -> bool + Send + 'static,
        mut levels: impl FnMut(f32) + Send + 'static,
    ) -> Answer<bool> {
        let (control, mut capture) = watch::channel(Capture { mode: Mode::Listening, revision: 0 });
        let fresh;
        {
            let mut session = self.lock();
            if session.is_some() {
                return Err("The microphone is already in use in Skydocked".into());
            }
            fresh = self.recognizer(&engine)?;
            self.idle().take();
            *session = Some(Session { id, stage: Stage::Call(CallControl(control)) });
        }
        let lease = Lease { session: std::sync::Arc::downgrade(&self.session), id };
        let (mut ready, opening) = oneshot::channel();
        let search = self.search.clone();
        let microphones = microphones.to_vec();
        let standby = self.standby.clone();
        tokio::spawn(async move {
            let open = async {
                let line = standby.lock().await.take().filter(|line| line.engine == engine && line.microphones == microphones);
                let (kept, waiting) = line.map_or((None, None), |line| (Some(line.recognizer), line.input));
                let recognizer = async {
                    match kept.filter(Recognizer::is_loaded) {
                        Some(recognizer) => Ok(recognizer),
                        None => fresh.load().await,
                    }
                };
                let input = async {
                    // The device can be gone since it was opened. Then another one takes the call.
                    if let Some(mut input) = waiting
                        && input.wake().is_ok()
                        && input.hears_within(WAKES_WITHIN).await
                    {
                        return Ok(input);
                    }
                    open_input(&search, &microphones, true).await
                };
                tokio::try_join!(recognizer, input)
            };
            let line = tokio::select! {
                biased;
                _ = capture.wait_for(|capture| capture.mode == Mode::Stopped) => Err(ended()),
                _ = ready.closed() => Err(ended()),
                line = open => line,
            };
            match line {
                Ok((recognizer, mut input)) => {
                    if ready.send(Ok(input.echo_cancelled())).is_ok() {
                        let result = listen(&mut input, &recognizer, &mut capture, &mut send, &mut levels).await;
                        let input = if result.is_ok() { input.rest() } else { None };
                        *standby.lock().await = Some(Line { engine, microphones, recognizer, input });
                        if let Err(message) = result {
                            let latest = capture.borrow();
                            if latest.mode != Mode::Stopped {
                                send(CallEvent::Error { message });
                            }
                        }
                    }
                    drop(lease);
                }
                Err(reason) => {
                    drop(lease);
                    let _ = ready.send(Err(reason));
                }
            }
        });
        opening.await.map_err(|_| ended())?
    }

    pub async fn stop_call(&self, id: u32) {
        let updates = self.call_control(id, |control| {
            control.stop();
            control.0.clone()
        });
        if let Some(updates) = updates {
            updates.closed().await;
        }
    }

    pub fn mute_call(&self, id: u32, muted: bool) {
        self.call_control(id, |control| control.change(if muted { Mode::Muted } else { Mode::Listening }));
    }

    fn call_control<T>(&self, id: u32, use_control: impl FnOnce(&CallControl) -> T) -> Option<T> {
        let session = self.lock();
        let Session { id: current, stage: Stage::Call(control) } = session.as_ref()? else { return None };
        (*current == id).then(|| use_control(control))
    }
}

const WAITING_UTTERANCES: usize = 2;

/// A sentence on its way to text. It is final once the pause after it was long enough.
struct Sentence {
    sound: Option<Vec<u8>>,
    text: Option<String>,
    is_final: bool,
    goes_on: bool,
}

type Transcribing<'a> = Pin<Box<dyn Future<Output = Answer<String>> + Send + 'a>>;

async fn listen(
    input: &mut Input,
    recognizer: &Recognizer,
    capture: &mut watch::Receiver<Capture>,
    send: &mut (impl FnMut(CallEvent) -> bool + Send),
    levels: &mut (impl FnMut(f32) + Send),
) -> Answer {
    let mut detector = Detector::default();
    let mut queue = VecDeque::<Sentence>::new();
    let mut transcribing: Option<Transcribing<'_>> = None;
    let mut frame = [0; FRAME_BYTES];
    let mut filled = 0;
    let mut discard_frame = false;
    let mut earlier = None;
    let mut current = *capture.borrow_and_update();
    loop {
        if current.mode == Mode::Stopped {
            return Ok(());
        }
        if queue.front().is_some_and(|sentence| sentence.is_final && sentence.text.is_some())
            && let Some(Sentence { text: Some(text), goes_on, .. }) = queue.pop_front()
        {
            let event = if text.is_empty() { CallEvent::Silence } else { CallEvent::Transcript { text, goes_on } };
            if capture.borrow().revision == current.revision && !send(event) {
                return Ok(());
            }
            continue;
        }
        if transcribing.is_none()
            && let Some(sentence) = queue.front_mut().filter(|sentence| sentence.text.is_none())
        {
            let sound = sentence.sound.take();
            transcribing = Some(Box::pin(async move {
                match sound {
                    Some(sound) => recognizer.transcribe(&sound).await,
                    None => Ok(String::new()),
                }
            }));
        }
        let transcript = async {
            match &mut transcribing {
                Some(work) => work.await,
                None => pending().await,
            }
        };
        let event = tokio::select! {
            biased;
            changed = capture.changed() => {
                changed.map_err(|_| ended())?;
                current = *capture.borrow_and_update();
                detector = Detector::default();
                queue.clear();
                transcribing = None;
                discard_frame = filled > 0;
                continue;
            }
            text = transcript => {
                transcribing = None;
                if capture.borrow().revision != current.revision {
                    continue;
                }
                if let Some(sentence) = queue.front_mut() {
                    sentence.text = Some(text?);
                }
                None
            }
            read = input.read(&mut frame[filled..]) => {
                filled += read?;
                if filled < FRAME_BYTES {
                    continue;
                }
                filled = 0;
                if std::mem::take(&mut discard_frame) || current.mode == Mode::Muted {
                    continue;
                }
                // The louder of two frames is enough to draw, and halves the messages to the window.
                let level = rms(&frame);
                match earlier.take() {
                    Some(before) => levels(level.max(before)),
                    None => earlier = Some(level),
                }
                match detector.frame(&frame) {
                    Some(Detection::Started) => Some(CallEvent::Speech),
                    Some(Detection::Paused(sound)) => {
                        if recognizer.starts_early() {
                            queue.push_back(Sentence { sound: Some(sound), text: None, is_final: false, goes_on: false });
                        }
                        None
                    }
                    Some(Detection::Resumed) => {
                        if queue.back().is_some_and(|sentence| !sentence.is_final) {
                            queue.pop_back();
                            if queue.is_empty() {
                                transcribing = None;
                            }
                        }
                        None
                    }
                    Some(Detection::Ended { sound, goes_on }) => {
                        // An early start has the same sound, because the silence after it is cut off.
                        match queue.back_mut().filter(|sentence| !sentence.is_final) {
                            Some(early) => (early.is_final, early.goes_on) = (true, goes_on),
                            None => queue.push_back(Sentence { sound, text: None, is_final: true, goes_on }),
                        }
                        if queue.len() > WAITING_UTTERANCES + 1 {
                            return Err("Speech recognition could not keep up with the call".into());
                        }
                        None
                    }
                    None => None,
                }
            }
        };
        if let Some(event) = event {
            let latest = capture.borrow();
            if latest.revision == current.revision && !send(event) {
                return Ok(());
            }
        }
    }
}

fn ended() -> String {
    "This voice call has already ended".into()
}

#[cfg(all(test, windows))]
mod echo_tests {
    use super::{
        super::microphones::{Canceller, Packet},
        speech::{Detection, Detector, FRAME_BYTES},
    };

    const SECOND: usize = 16_000;

    /// Syllables of a voice with a moving pitch, as loud as speech from laptop speakers.
    fn voice(seconds: usize, pitch: f64) -> Vec<f64> {
        let mut phase = 0.0;
        (0..seconds * SECOND)
            .map(|at| {
                let time = at as f64 / SECOND as f64;
                phase += std::f64::consts::TAU * pitch * (1.0 + 0.15 * (time * 5.0).sin()) / SECOND as f64;
                let syllable = (time * 4.0).fract();
                let loudness = if syllable < 0.75 { (syllable / 0.75 * std::f64::consts::PI).sin() } else { 0.0 };
                (1..12).map(|harmonic| (phase * f64::from(harmonic)).sin() / f64::from(harmonic)).sum::<f64>() * 4_000.0 * loudness
            })
            .collect()
    }

    /// The speakers, 60 ms later and with the reflections of a room.
    fn echo(played: &[f64]) -> Vec<f64> {
        let paths = [(960, 0.5), (1_130, -0.2), (1_490, 0.12), (2_010, 0.07)];
        (0..played.len())
            .map(|at| paths.iter().map(|(delay, gain)| at.checked_sub(*delay).map_or(0.0, |from| played[from] * gain)).sum())
            .collect()
    }

    fn turns(sound: &[i16]) -> usize {
        let bytes: Vec<u8> = sound.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        let mut detector = Detector::default();
        let frames = bytes.as_chunks::<FRAME_BYTES>().0.iter();
        frames.filter(|frame| matches!(detector.frame(frame), Some(Detection::Ended { sound: Some(_), .. }))).count()
    }

    fn cleaned(heard: &[f64], played: &[f64]) -> Vec<i16> {
        let mut canceller = Canceller::new();
        let samples = |sound: &[f64]| sound.iter().map(|sample| *sample as i16).collect();
        // Windows does not give packets of the size that the canceller works in.
        let packets = heard.chunks(441).zip(played.chunks(441));
        packets.flat_map(|(heard, played)| canceller.clean(Packet { heard: samples(heard), played: samples(played) }).unwrap()).collect()
    }

    #[test]
    fn the_voice_of_the_bot_makes_no_turn_and_the_caller_still_does() {
        let quiet = vec![0.0; SECOND];
        let played = [quiet.clone(), voice(6, 140.0), quiet].concat();
        let heard = echo(&played);
        assert!(turns(&heard.iter().map(|sample| *sample as i16).collect::<Vec<_>>()) > 0, "the echo is as loud as a caller");
        assert_eq!(turns(&cleaned(&heard, &played)), 0);

        let mut both = heard;
        for (sample, caller) in both[4 * SECOND..].iter_mut().zip(voice(1, 230.0)) {
            *sample += caller;
        }
        assert!(turns(&cleaned(&both, &played)) > 0, "the caller talks over the bot");
    }
}

#[cfg(test)]
mod event_tests {
    use serde_json::json;

    use super::CallEvent;

    #[test]
    fn ipc_event_names_and_fields_match_the_call_contract() {
        let events = [
            CallEvent::Speech,
            CallEvent::Transcript { text: "two words".into(), goes_on: true },
            CallEvent::Error { message: "device lost".into() },
            CallEvent::Silence,
        ];
        assert_eq!(
            serde_json::to_value(events).unwrap(),
            json!([{"kind":"speech"},{"kind":"transcript","text":"two words","goesOn":true},{"kind":"error","message":"device lost"},{"kind":"silence"}])
        );
    }
}
