//! English ONNX packs that sherpa-onnx's Kokoro and Kitten v0.8 adapters cannot run.
//! Each worker loads one graph, using the pack's verified copy of ONNX Runtime.
use std::{collections::HashMap, fs, io::Read, path::Path};

use misaki_rs::{Fallback, G2P, Language, fallback::FallbackError};
use ort::{session::Session, value::Tensor};

use super::{MAX_PCM_BYTES, Pack};
use crate::kokoro::assets::{ONNX_RUNTIME, Runtime};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub struct Engine {
    session: Session,
    vocab: HashMap<char, i64>,
    us: G2P,
    uk: Option<G2P>,
    otis: Option<Vec<f32>>,
}

// Preserve unfamiliar names. Use Pico's pronunciation dictionary where available,
// then spell unknown English words instead of dropping them from the reply.
struct ExtraWords(HashMap<String, String>);

impl Fallback for ExtraWords {
    fn phonemize(&self, word: &str) -> std::result::Result<String, FallbackError> {
        if let Some(phones) = self.0.get(&word.to_lowercase()) {
            return Ok(phones.clone());
        }
        let letters = [
            "ˈA",
            "bˈi",
            "sˈi",
            "dˈi",
            "ˈi",
            "ˈɛf",
            "ʤˈi",
            "ˈAʧ",
            "ˈI",
            "ʤˈA",
            "kˈA",
            "ˈɛl",
            "ˈɛm",
            "ˈɛn",
            "ˈO",
            "pˈi",
            "kjˈu",
            "ˈɑɹ",
            "ˈɛs",
            "tˈi",
            "jˈu",
            "vˈi",
            "dˈʌbəlju",
            "ˈɛks",
            "wˈI",
            "zˈi",
        ];
        let sounds: Vec<_> =
            word.bytes().filter(u8::is_ascii_alphabetic).map(|b| letters[(b.to_ascii_lowercase() - b'a') as usize]).collect();
        if sounds.is_empty() { Err(FallbackError::NoPhonemes { word: word.into() }) } else { Ok(sounds.join(" ")) }
    }
}

fn otis_styles(path: &Path) -> Result<Vec<f32>> {
    let mut zip = zip::ZipArchive::new(fs::File::open(path)?)?;
    let mut file = zip.by_name("otis.npy")?;
    // This pinned NumPy v1 array is 510 rows of 256 little-endian floats in C order.
    let mut header = [0; 128];
    file.read_exact(&mut header)?;
    if !header.starts_with(b"\x93NUMPY\x01\x00v\x00{'descr': '<f4', 'fortran_order': False, 'shape': (510, 256), }") {
        return Err("Unexpected Pico style array".into());
    }
    let mut data = vec![0; 510 * 256 * 4];
    file.read_exact(&mut data)?;
    Ok(data.chunks_exact(4).map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap())).collect())
}

impl Engine {
    pub fn load(folder: &Path, pack: Pack) -> Result<Self> {
        let runtime = Runtime::current()?.checked_library(folder, pack)?;
        let env = ort::init_from(runtime.with_file_name(ONNX_RUNTIME))?.build()?;
        let model = folder.join(pack.model_folder());
        let pico = pack == Pack::Pico;
        let (vocab, extra, otis) = if pico {
            let vocab = serde_json::from_slice(&fs::read(model.join("vocab.json"))?)?;
            let words = serde_json::from_slice(&fs::read(model.join("g2p/cmu_misaki_us.json"))?)?;
            (vocab, words, Some(otis_styles(&model.join("voices_en.npz"))?))
        } else {
            #[derive(serde::Deserialize)]
            struct Config {
                vocab: HashMap<char, i64>,
            }
            let config: Config = serde_json::from_slice(&fs::read(model.join("config.json"))?)?;
            (config.vocab, HashMap::new(), None)
        };
        // The dictionaries and ONNX graph are independent. Have both ready before the first reply.
        std::thread::scope(|scope| {
            let us = scope.spawn(move || G2P::with_fallback(Language::EnglishUS, Some(Box::new(ExtraWords(extra)))));
            let uk = (!pico).then(|| scope.spawn(|| G2P::with_fallback(Language::EnglishGB, Some(Box::new(ExtraWords(HashMap::new()))))));
            let session = Session::builder(&env)?
                .with_intra_threads(super::synthesis_threads(pack))
                .map_err(|e| e.to_string())?
                .commit_from_file(model.join(pack.weights().0))?;
            let us = us.join().map_err(|_| "Failed to load US pronunciations")?;
            let uk = uk.map(|task| task.join()).transpose().map_err(|_| "Failed to load UK pronunciations")?;
            Ok(Self { session, vocab, us, uk, otis })
        })
    }

    pub fn speak(&mut self, text: &str, speaker: i32, speed: f32) -> Option<Vec<u8>> {
        let frontend = match (&self.uk, speaker) {
            (Some(uk), 3) => uk,
            (Some(_), 2) | (None, 0) => &self.us,
            _ => return None,
        };
        let mut pcm = Vec::new();
        // Paradee synthesizes individual sentences. Pico conditions short replies as a whole.
        let pico = self.otis.is_some();
        let limit = if pico { 350 } else { 510 };
        for sentence in sentences(text, pico) {
            let (phones, _) = frontend.g2p(sentence).ok()?;
            let ids: Vec<i64> = phones.chars().filter_map(|ch| self.vocab.get(&ch).copied()).collect();
            let mut rest = ids.as_slice();
            while !rest.is_empty() {
                let end = if rest.len() > limit {
                    rest[..limit].iter().rposition(|&id| id == 16).filter(|&i| i > 0).unwrap_or(limit)
                } else {
                    rest.len()
                };
                let mut tokens = vec![0];
                tokens.extend_from_slice(&rest[..end]);
                if pico {
                    tokens.push(10);
                    if !pcm.is_empty() {
                        pcm.resize(pcm.len() + 7200, 0);
                    }
                }
                tokens.push(0);
                let audio = generate(&mut self.session, self.otis.as_deref(), tokens, speaker, speed, pcm.is_empty()).ok()?;
                if audio.is_empty() || pcm.len() + audio.len() * 2 > MAX_PCM_BYTES {
                    return None;
                }
                pcm.extend(audio.into_iter().flat_map(|sample| ((sample * 32768.0).round() as i16).to_le_bytes()));
                rest = rest[end..].strip_prefix(&[16]).unwrap_or(&rest[end..]);
            }
        }
        (!pcm.is_empty()).then_some(pcm)
    }
}

fn sentences(text: &str, pico: bool) -> impl Iterator<Item = &str> {
    let mut prev = ' ';
    text.split(move |c: char| {
        if pico {
            return false;
        }
        let end = c == '\n' || (c.is_whitespace() && matches!(prev, '.' | '?' | '!' | '…'));
        prev = c;
        end
    })
    .map(str::trim)
    .filter(|s| !s.is_empty())
}

fn generate(session: &mut Session, styles: Option<&[f32]>, tokens: Vec<i64>, speaker: i32, speed: f32, first: bool) -> Result<Vec<f32>> {
    let length = tokens.len();
    let ids = Tensor::from_array(([1, length], tokens))?;
    let speed = Tensor::from_array(([1], vec![speed]))?;
    if let Some(styles) = styles {
        let offset = (length - 1).min(509) * 256;
        let style = Tensor::from_array(([1, 256], styles[offset..offset + 256].to_vec()))?;
        let out = session.run(ort::inputs!["input_ids" => ids, "style" => style, "speed" => speed])?;
        let (_, wave) = out[0].try_extract_tensor::<f32>()?;
        let (_, durations) = out[1].try_extract_tensor::<i64>()?;
        let mut samples = wave.to_vec();
        trim_pico(&mut samples, durations, first);
        Ok(samples)
    } else {
        let voice = Tensor::from_array(([1], vec![i64::from(speaker)]))?;
        let out = session.run(ort::inputs!["input_ids" => ids, "voice" => voice, "speed" => speed])?;
        Ok(out[0].try_extract_tensor::<f32>()?.1.to_vec())
    }
}

// Keep one frame of boundary padding and fade the edges over five milliseconds.
fn trim_pico(wave: &mut Vec<f32>, durations: &[i64], first: bool) {
    let frames = durations.iter().sum::<i64>();
    if frames <= 0 {
        return;
    }
    let frame = (wave.len() as f64 / frames as f64).round().max(1.0) as usize;
    let trim = |d: i64| (d - 1).max(0) as usize * frame;
    let lead = if first { 0 } else { trim(durations[0]) };
    let tail = trim(durations[durations.len() - 1]);
    if lead + tail + frame < wave.len() {
        wave.truncate(wave.len() - tail);
        wave.drain(..lead);
    }
    let len = wave.len();
    let fade = 120.min(len / 8);
    for i in 0..fade {
        let gain = i as f32 / (fade - 1).max(1) as f32;
        wave[i] *= gain;
        wave[len - 1 - i] *= gain;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentence_boundaries_follow_the_pack_and_preserve_numbers() {
        let text = "Really? The price is 3.50 today!";
        assert_eq!(sentences(text, false).collect::<Vec<_>>(), ["Really?", "The price is 3.50 today!"]);
        assert_eq!(sentences(text, true).collect::<Vec<_>>(), [text]);
    }

    #[test]
    fn pico_keeps_the_initial_pause_only_for_the_first_chunk() {
        let mut first = vec![1.0; 1000];
        let mut later = first.clone();
        trim_pico(&mut first, &[3, 4, 3], true);
        trim_pico(&mut later, &[3, 4, 3], false);
        assert_eq!((first.len(), later.len()), (800, 600));
        assert_eq!((later[0], later[300], later[599]), (0.0, 1.0, 0.0));
    }
}
