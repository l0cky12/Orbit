//! The Kokoro subset of the sherpa-onnx v1.13.8 C API.

use std::{
    ffi::{CString, c_char, c_void},
    os::unix::ffi::OsStrExt,
    path::Path,
    ptr::NonNull,
    slice,
};

use libloading::Library;

use crate::kokoro::{
    Answer,
    assets::{MODEL_FOLDER, Runtime},
};

use super::MAX_PCM_BYTES;

const SAMPLE_RATE: i32 = 24_000;
// Speaker order for the pinned Kokoro v1.1 pack.
const AF_HEART: i32 = 3;

type Create = unsafe extern "C" fn(*const Config) -> *mut c_void;
type Destroy = unsafe extern "C" fn(*const c_void);
type SampleRate = unsafe extern "C" fn(*const c_void) -> i32;
type Generate = unsafe extern "C" fn(*const c_void, *const c_char, i32, f32) -> *const Audio;
type FreeAudio = unsafe extern "C" fn(*const Audio);

pub struct Engine {
    handle: NonNull<c_void>,
    destroy: Destroy,
    generate: Generate,
    free_audio: FreeAudio,
    _library: Library,
}

impl Engine {
    pub fn load(folder: &Path) -> Answer<Self> {
        let library = Runtime::current()?.checked_library(folder)?;
        let model = folder.join(MODEL_FOLDER);
        let path = |name| CString::new(model.join(name).as_os_str().as_bytes()).map_err(|error| error.to_string());
        let (weights, voices, tokens, phonemizer) =
            (path("model.int8.onnx")?, path("voices.bin")?, path("tokens.txt")?, path("espeak-ng-data")?);
        let mut config = Config::default();
        config.model.num_threads = 2;
        config.model.provider = c"cpu".as_ptr();
        config.model.kokoro = KokoroConfig {
            model: weights.as_ptr(),
            voices: voices.as_ptr(),
            tokens: tokens.as_ptr(),
            data_dir: phonemizer.as_ptr(),
            lang: c"en-us".as_ptr(),
            ..KokoroConfig::default()
        };

        let load_error = |error| format!("Could not load the Kokoro Heart runtime: {error}");
        // SAFETY: checked_library verifies the pinned C API and its ONNX dependency. These
        // signatures match that release's header. The handle is destroyed before unloading.
        unsafe {
            let library = Library::new(library).map_err(load_error)?;
            let create = *library.get::<Create>(b"SherpaOnnxCreateOfflineTts").map_err(load_error)?;
            let destroy = *library.get::<Destroy>(b"SherpaOnnxDestroyOfflineTts").map_err(load_error)?;
            let sample_rate = *library.get::<SampleRate>(b"SherpaOnnxOfflineTtsSampleRate").map_err(load_error)?;
            let generate = *library.get::<Generate>(b"SherpaOnnxOfflineTtsGenerate").map_err(load_error)?;
            let free_audio = *library.get::<FreeAudio>(b"SherpaOnnxDestroyOfflineTtsGeneratedAudio").map_err(load_error)?;
            let handle = NonNull::new(create(&config)).ok_or("Kokoro Heart could not load its voice model.")?;
            let engine = Self { handle, destroy, generate, free_audio, _library: library };
            if sample_rate(engine.handle.as_ptr()) != SAMPLE_RATE {
                return Err("Kokoro Heart did not load a 24 kHz voice model.".into());
            }
            Ok(engine)
        }
    }

    pub fn speak(&self, text: &str) -> Option<Vec<u8>> {
        let text = CString::new(text).ok()?;
        // SAFETY: the engine owns a live handle and the library. The API owns and describes
        // the returned buffer, which stays live until free_audio below.
        unsafe {
            let audio = (self.generate)(self.handle.as_ptr(), text.as_ptr(), AF_HEART, 1.0);
            let description = audio.as_ref()?;
            let pcm = if description.sample_rate == SAMPLE_RATE
                && !description.samples.is_null()
                && (1..=MAX_PCM_BYTES / 2).contains(&(description.n as usize))
            {
                let samples = slice::from_raw_parts(description.samples, description.n as usize);
                Some(samples.iter().flat_map(|sample| ((sample * 32768.0).round() as i16).to_le_bytes()).collect())
            } else {
                None
            };
            (self.free_audio)(audio);
            pcm
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: this is the only owner of the handle, and the library is still loaded.
        unsafe { (self.destroy)(self.handle.as_ptr()) };
    }
}

#[repr(C)]
struct Audio {
    samples: *const f32,
    n: i32,
    sample_rate: i32,
}

// Layouts from sherpa-onnx/c-api/c-api.h at v1.13.8. Inactive model configs stay zeroed.
#[repr(C)]
#[derive(Default)]
struct Config {
    model: ModelConfig,
    rule_fsts: *const c_char,
    max_num_sentences: i32,
    rule_fars: *const c_char,
    silence_scale: f32,
}

#[repr(C)]
#[derive(Default)]
struct ModelConfig {
    vits: VitsConfig,
    num_threads: i32,
    debug: i32,
    provider: *const c_char,
    matcha: MatchaConfig,
    kokoro: KokoroConfig,
    kitten: KittenConfig,
    zipvoice: ZipvoiceConfig,
    pocket: PocketConfig,
    supertonic: SupertonicConfig,
}

#[repr(C)]
#[derive(Default)]
struct VitsConfig {
    model: *const c_char,
    lexicon: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    noise_scale: f32,
    noise_scale_w: f32,
    length_scale: f32,
    dict_dir: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct MatchaConfig {
    acoustic_model: *const c_char,
    vocoder: *const c_char,
    lexicon: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    noise_scale: f32,
    length_scale: f32,
    dict_dir: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct KokoroConfig {
    model: *const c_char,
    voices: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    length_scale: f32,
    dict_dir: *const c_char,
    lexicon: *const c_char,
    lang: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct KittenConfig {
    model: *const c_char,
    voices: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    length_scale: f32,
    lexicon: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct ZipvoiceConfig {
    tokens: *const c_char,
    encoder: *const c_char,
    decoder: *const c_char,
    vocoder: *const c_char,
    data_dir: *const c_char,
    lexicon: *const c_char,
    feat_scale: f32,
    t_shift: f32,
    target_rms: f32,
    guidance_scale: f32,
}

#[repr(C)]
#[derive(Default)]
struct PocketConfig {
    lm_flow: *const c_char,
    lm_main: *const c_char,
    encoder: *const c_char,
    decoder: *const c_char,
    text_conditioner: *const c_char,
    vocab_json: *const c_char,
    token_scores_json: *const c_char,
    voice_embedding_cache_capacity: i32,
}

#[repr(C)]
#[derive(Default)]
struct SupertonicConfig {
    duration_predictor: *const c_char,
    text_encoder: *const c_char,
    vector_estimator: *const c_char,
    vocoder: *const c_char,
    tts_json: *const c_char,
    unicode_indexer: *const c_char,
    voice_style: *const c_char,
}
