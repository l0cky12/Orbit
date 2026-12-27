use std::collections::VecDeque;

use super::super::sound::BYTES_PER_SECOND;

const FRAME_MS: usize = 24;
pub(super) const FRAME_BYTES: usize = BYTES_PER_SECOND as usize * FRAME_MS / 1000;
const ONSET_FRAMES: usize = 2;
const PREROLL_FRAMES: usize = 6;
const PAUSE_FRAMES: usize = 576 / FRAME_MS;
const TAIL_FRAMES: usize = 5;
const MIN_VOICED_FRAMES: usize = 5;
const MAX_UTTERANCE_BYTES: usize = 24 * BYTES_PER_SECOND as usize;

type Frame = [u8; FRAME_BYTES];

pub(super) enum Detection {
    Started,
    Ended(Option<Vec<u8>>),
}

#[derive(Default)]
struct Waiting {
    preroll: VecDeque<Frame>,
    voiced: usize,
}

struct Speaking {
    pcm: Vec<u8>,
    voiced: usize,
    quiet: usize,
}

enum Phase {
    Waiting(Waiting),
    Speaking(Speaking),
}

pub(super) struct Detector {
    phase: Phase,
    noise: f64,
}

impl Default for Detector {
    fn default() -> Self {
        Self { phase: Phase::Waiting(Waiting::default()), noise: 0.0 }
    }
}

impl Detector {
    pub(super) fn frame(&mut self, frame: &Frame) -> Option<Detection> {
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
                    self.phase =
                        Phase::Speaking(Speaking { pcm: waiting.preroll.drain(..).flatten().collect(), voiced: waiting.voiced, quiet: 0 });
                    return Some(Detection::Started);
                }
                None
            }
            Phase::Speaking(speaking) => {
                speaking.pcm.extend_from_slice(frame);
                if voiced {
                    speaking.voiced += 1;
                    speaking.quiet = 0;
                } else {
                    speaking.quiet += 1;
                }
                if speaking.quiet == PAUSE_FRAMES || speaking.pcm.len() >= MAX_UTTERANCE_BYTES {
                    let end = speaking.pcm.len() - FRAME_BYTES * speaking.quiet.saturating_sub(TAIL_FRAMES);
                    speaking.pcm.truncate(end);
                    let utterance = (speaking.voiced >= MIN_VOICED_FRAMES).then(|| std::mem::take(&mut speaking.pcm));
                    self.phase = Phase::Waiting(Waiting::default());
                    return Some(Detection::Ended(utterance));
                }
                None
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
