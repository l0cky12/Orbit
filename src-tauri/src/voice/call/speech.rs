use std::collections::VecDeque;

use super::{super::sound::BYTES_PER_SECOND, silero::Silero};

/// One chunk of Silero.
const FRAME_MS: usize = 32;
pub(in crate::voice) const FRAME_BYTES: usize = BYTES_PER_SECOND as usize * FRAME_MS / 1000;
const ONSET_FRAMES: usize = 2;
/// Silero is sure of a word only after its first sounds, so the recording begins well before that.
const PREROLL_FRAMES: usize = 320 / FRAME_MS;
/// Recognition starts here, so that its text is ready when the sentence turns out to be over.
pub(super) const EARLY_FRAMES: usize = 128 / FRAME_MS;
/// The text goes to the Bot after this pause. Many callers pause as long inside a sentence, so the sentence stays open.
pub(super) const PAUSE_FRAMES: usize = 256 / FRAME_MS;
/// Speech that goes on within this time belongs to the same sentence. All of it is recognized again, because a model
/// mishears a sentence that is cut in two.
pub(super) const CLOSE_FRAMES: usize = 1_024 / FRAME_MS;
pub(super) const TAIL_FRAMES: usize = 128 / FRAME_MS;
const MIN_VOICED_FRAMES: usize = 128 / FRAME_MS;
/// A sound must be this likely to be speech before it counts as a word. Clicks, knocks and typing stay below it.
const STARTS_SPEECH: f32 = 0.8;
/// Speech goes on down to here, because the ends of words are less clear.
const KEEPS_SPEECH: f32 = 0.35;
/// The RMS of a quiet room, and of what is left of the voice of the Bot after its echo is cancelled.
const QUIET: f64 = 120.0;
const MAX_UTTERANCE_BYTES: usize = 24 * BYTES_PER_SECOND as usize;

pub(in crate::voice) type Frame = [u8; FRAME_BYTES];

/// How likely it is that a frame holds speech, from 0 to 1.
pub(in crate::voice) type Ear = Box<dyn FnMut(&Frame) -> f32 + Send>;

pub(in crate::voice) fn silero() -> Ear {
    let mut silero = Silero::default();
    Box::new(move |frame| {
        let samples = frame.as_chunks::<2>().0;
        silero.speech(&std::array::from_fn(|at| f32::from(i16::from_le_bytes(samples[at])) / 32768.0))
    })
}

pub(in crate::voice) enum Detection {
    Started,
    /// A pause that may be the end. Then `Resumed` or `Ended` follows.
    Paused(Vec<u8>),
    Resumed,
    /// `goes_on` says that the sound begins with the sentence that ended before.
    Ended {
        sound: Option<Vec<u8>>,
        goes_on: bool,
    },
}

#[derive(Default)]
struct Waiting {
    preroll: VecDeque<Frame>,
    voiced: usize,
}

struct Speaking {
    pcm: Vec<u8>,
    /// Voiced frames since the last text.
    voiced: usize,
    quiet: usize,
    /// Set while the text is out and the sentence can still go on: the voiced frames in a row since then.
    open: Option<usize>,
    goes_on: bool,
}

impl Speaking {
    fn sound(&self) -> Vec<u8> {
        self.pcm[..self.pcm.len() - FRAME_BYTES * self.quiet.saturating_sub(TAIL_FRAMES)].to_vec()
    }
}

enum Phase {
    Waiting(Waiting),
    Speaking(Speaking),
}

pub(in crate::voice) struct Detector {
    phase: Phase,
    ear: Ear,
}

impl Detector {
    pub(in crate::voice) fn new(ear: Ear) -> Self {
        Self { phase: Phase::Waiting(Waiting::default()), ear }
    }

    /// The words of a sentence that a stop cut off.
    #[cfg(unix)]
    pub(in crate::voice) fn finish(self) -> Option<Detection> {
        match self.phase {
            Phase::Speaking(speaking) if speaking.open.is_none() && speaking.voiced >= MIN_VOICED_FRAMES => {
                Some(Detection::Ended { sound: Some(speaking.sound()), goes_on: speaking.goes_on })
            }
            _ => None,
        }
    }

    pub(in crate::voice) fn frame(&mut self, frame: &Frame) -> Option<Detection> {
        let speech = (self.ear)(frame);
        let needed = match self.phase {
            Phase::Speaking(Speaking { open: None, .. }) => KEEPS_SPEECH,
            _ => STARTS_SPEECH,
        };
        // The end of a word is quiet at once, and Silero takes a few frames to notice.
        let voiced = speech >= needed && loudness(frame) > QUIET;
        match &mut self.phase {
            Phase::Waiting(waiting) => {
                if waiting.preroll.len() == PREROLL_FRAMES {
                    waiting.preroll.pop_front();
                }
                waiting.preroll.push_back(*frame);
                if !voiced {
                    waiting.voiced = 0;
                    return None;
                }
                waiting.voiced += 1;
                if waiting.voiced == ONSET_FRAMES {
                    self.phase = Phase::Speaking(Speaking {
                        pcm: waiting.preroll.drain(..).flatten().collect(),
                        voiced: waiting.voiced,
                        quiet: 0,
                        open: None,
                        goes_on: false,
                    });
                    return Some(Detection::Started);
                }
                None
            }
            Phase::Speaking(speaking) => {
                speaking.pcm.extend_from_slice(frame);
                if let Some(onset) = &mut speaking.open {
                    *onset = if voiced { *onset + 1 } else { 0 };
                    speaking.quiet += 1;
                    if *onset == ONSET_FRAMES {
                        (speaking.voiced, speaking.quiet, speaking.open, speaking.goes_on) = (ONSET_FRAMES, 0, None, true);
                        return Some(Detection::Started);
                    }
                    if speaking.quiet >= CLOSE_FRAMES {
                        self.phase = Phase::Waiting(Waiting::default());
                    }
                    return None;
                }
                let is_full = speaking.pcm.len() >= MAX_UTTERANCE_BYTES;
                if voiced {
                    let resumed = speaking.quiet >= EARLY_FRAMES && speaking.voiced >= MIN_VOICED_FRAMES;
                    speaking.voiced += 1;
                    speaking.quiet = 0;
                    if resumed && !is_full {
                        return Some(Detection::Resumed);
                    }
                } else {
                    speaking.quiet += 1;
                }
                let is_speech = speaking.voiced >= MIN_VOICED_FRAMES;
                if speaking.quiet == PAUSE_FRAMES || is_full {
                    let ended = Detection::Ended { sound: is_speech.then(|| speaking.sound()), goes_on: speaking.goes_on };
                    // A noise after a sentence leaves the sentence open. A noise alone is over.
                    if is_full || !(is_speech || speaking.goes_on) {
                        self.phase = Phase::Waiting(Waiting::default());
                    } else {
                        speaking.open = Some(0);
                    }
                    return Some(ended);
                }
                (speaking.quiet == EARLY_FRAMES && is_speech).then(|| Detection::Paused(speaking.sound()))
            }
        }
    }
}

/// The RMS without a DC offset.
fn loudness(frame: &Frame) -> f64 {
    let samples = frame.as_chunks::<2>().0.iter().map(|sample| f64::from(i16::from_le_bytes(*sample)));
    let count = (FRAME_BYTES / 2) as f64;
    let mean = samples.clone().sum::<f64>() / count;
    (samples.map(|sample| (sample - mean).powi(2)).sum::<f64>() / count).sqrt()
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    const RATE: usize = BYTES_PER_SECOND as usize / 2;

    /// A recorded question without the header of the file.
    fn recording(file: &[u8]) -> Vec<i16> {
        file[44..].as_chunks::<2>().0.iter().map(|sample| i16::from_le_bytes(*sample)).collect()
    }

    pub fn bot() -> Vec<i16> {
        recording(include_bytes!("fixtures/bot.wav"))
    }

    pub fn caller() -> Vec<i16> {
        recording(include_bytes!("fixtures/caller.wav"))
    }

    /// A mouse that is put down on a desk: a click, and then the table top rings.
    fn knock() -> Vec<i16> {
        (0..RATE / 3)
            .map(|at| {
                let time = at as f64 / RATE as f64;
                let ring: [(f64, f64, f64); 3] = [(170.0, 9_000.0, 14.0), (410.0, 5_000.0, 20.0), (930.0, 2_500.0, 35.0)];
                ring.iter()
                    .map(|(pitch, loudness, decay)| loudness * (-decay * time).exp() * (std::f64::consts::TAU * pitch * time).sin())
                    .sum::<f64>() as i16
            })
            .collect()
    }

    /// The pauses that a call hears around the sounds are not perfectly silent.
    fn quiet(milliseconds: usize) -> Vec<i16> {
        (0..RATE * milliseconds / 1000).map(|at| (at * 7919 % 41) as i16 - 20).collect()
    }

    /// How often the call hears someone start to talk, and how many recordings go to recognition.
    pub fn heard(sound: &[i16]) -> (usize, usize) {
        let bytes: Vec<u8> = sound.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        let mut detector = Detector::new(silero());
        let (mut starts, mut turns) = (0, 0);
        for frame in bytes.as_chunks::<FRAME_BYTES>().0 {
            match detector.frame(frame) {
                Some(Detection::Started) => starts += 1,
                Some(Detection::Ended { sound: Some(_), .. }) => turns += 1,
                _ => {}
            }
        }
        (starts, turns)
    }

    #[test]
    fn a_knock_on_the_desk_is_no_speech_and_a_question_is() {
        let knocks = [quiet(500), knock(), quiet(700), knock(), knock(), quiet(1500)].concat();
        assert_eq!(heard(&knocks), (0, 0));
        assert_eq!(heard(&[quiet(500), caller(), quiet(1500)].concat()), (1, 1));
        assert_eq!(heard(&[quiet(500), knock(), quiet(300), bot(), quiet(300), knock(), quiet(1500)].concat()), (1, 1));
    }

    #[test]
    fn a_quiet_voice_is_still_heard() {
        let soft: Vec<_> = caller().iter().map(|sample| sample / 10).collect();
        assert_eq!(heard(&[quiet(500), soft, quiet(1500)].concat()), (1, 1));
    }
}
