use std::collections::VecDeque;

use super::super::sound::BYTES_PER_SECOND;

const FRAME_MS: usize = 24;
pub(in crate::voice) const FRAME_BYTES: usize = BYTES_PER_SECOND as usize * FRAME_MS / 1000;
const ONSET_FRAMES: usize = 2;
const PREROLL_FRAMES: usize = 6;
/// Recognition starts here, so that its text is ready when the sentence turns out to be over.
pub(super) const EARLY_FRAMES: usize = 120 / FRAME_MS;
/// The text goes to the Bot after this pause. Many callers pause as long inside a sentence, so the sentence stays open.
pub(super) const PAUSE_FRAMES: usize = 240 / FRAME_MS;
/// Speech that goes on within this time belongs to the same sentence. All of it is recognized again, because a model
/// mishears a sentence that is cut in two.
pub(super) const CLOSE_FRAMES: usize = 1_008 / FRAME_MS;
const TAIL_FRAMES: usize = 5;
const MIN_VOICED_FRAMES: usize = 5;
const MAX_UTTERANCE_BYTES: usize = 24 * BYTES_PER_SECOND as usize;

type Frame = [u8; FRAME_BYTES];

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
    noise: f64,
}

impl Default for Detector {
    fn default() -> Self {
        Self { phase: Phase::Waiting(Waiting::default()), noise: 0.0 }
    }
}

impl Detector {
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
        let (rms, speech_band) = signal(frame);
        let voiced = speech_band && rms > (2.5 * self.noise).max(120.0);
        match &mut self.phase {
            Phase::Waiting(waiting) => {
                if waiting.preroll.len() == PREROLL_FRAMES {
                    waiting.preroll.pop_front();
                }
                waiting.preroll.push_back(*frame);
                if !voiced {
                    self.noise += (rms - self.noise) * 0.06;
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

/// Ignore DC offsets, sub-bass and broadband hiss before applying the adaptive noise floor.
fn signal(frame: &Frame) -> (f64, bool) {
    let samples = frame.as_chunks::<2>().0.iter().map(|sample| f64::from(i16::from_le_bytes(*sample)));
    let count = (FRAME_BYTES / 2) as f64;
    let mean = samples.clone().sum::<f64>() / count;
    let mut power = 0.0;
    let mut roughness = 0.0;
    let mut crossings = 0;
    let mut previous = 0.0;
    for sample in samples.map(|sample| sample - mean) {
        power += sample * sample;
        roughness += (sample - previous).powi(2);
        crossings += usize::from((sample > 0.0) != (previous > 0.0));
        previous = sample;
    }
    ((power / count).sqrt(), crossings >= 3 && roughness < 1.2 * power)
}
