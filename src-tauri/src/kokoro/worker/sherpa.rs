//! The offline TTS subset of the sherpa-onnx v1.13.8 C API.

use std::{
    ffi::{CString, c_char, c_void},
    path::Path,
    ptr::{self, NonNull},
    slice,
};

use libloading::Library;

use crate::kokoro::{Answer, BRITISH, Pack, assets::Runtime};

use super::MAX_PCM_BYTES;

type Create = unsafe extern "C" fn(*const Config) -> *mut c_void;
type Destroy = unsafe extern "C" fn(*const c_void);
type SampleRate = unsafe extern "C" fn(*const c_void) -> i32;
type ProgressCallback = unsafe extern "C" fn(*const f32, i32, f32, *mut c_void) -> i32;
type Generate =
    unsafe extern "C" fn(*const c_void, *const c_char, *const GenerationConfig, Option<ProgressCallback>, *mut c_void) -> *const Audio;
type FreeAudio = unsafe extern "C" fn(*const Audio);

pub struct Engine {
    handle: NonNull<c_void>,
    sample_rate: i32,
    pauses: f32,
    pack: Pack,
    destroy: Destroy,
    generate: Generate,
    free_audio: FreeAudio,
    _library: Library,
}

impl Engine {
    pub fn load(folder: &Path, pack: Pack) -> Answer<Self> {
        let library = Runtime::current()?.checked_library(folder, pack)?;
        let model = folder.join(pack.model_folder());
        let path = |name| CString::new(model.join(name).as_os_str().as_encoded_bytes()).map_err(|error| error.to_string());
        let weights = path(pack.weights().0)?;
        let tokens = path("tokens.txt")?;
        let phonemizer = path("espeak-ng-data")?;
        let voices = path("voices.bin")?;
        let mut config = Config::default();
        let duration = path("duration_predictor.int8.onnx")?;
        let estimator = path("onnx/vector_estimator.onnx")?;
        let vocoder = path("onnx/vocoder.onnx")?;
        let tts = path("tts.json")?;
        let index = path("unicode_indexer.bin")?;
        let styles = path("voice.bin")?;
        config.model.num_threads = super::synthesis_threads(pack) as i32;
        config.model.provider = c"cpu".as_ptr();
        let expected_rate = pack.sample_rate() as i32;
        if pack == Pack::Supertonic {
            config.model.supertonic = SupertonicConfig {
                duration_predictor: duration.as_ptr(),
                text_encoder: weights.as_ptr(),
                vector_estimator: estimator.as_ptr(),
                vocoder: vocoder.as_ptr(),
                tts_json: tts.as_ptr(),
                unicode_indexer: index.as_ptr(),
                voice_style: styles.as_ptr(),
            };
        } else if matches!(pack, Pack::Piper | Pack::Northern) {
            config.model.vits =
                VitsConfig { model: weights.as_ptr(), tokens: tokens.as_ptr(), data_dir: phonemizer.as_ptr(), ..VitsConfig::default() };
        } else if pack == Pack::Kitten {
            config.model.kitten = KittenConfig {
                model: weights.as_ptr(),
                voices: voices.as_ptr(),
                tokens: tokens.as_ptr(),
                data_dir: phonemizer.as_ptr(),
                ..KittenConfig::default()
            };
        } else {
            config.model.kokoro = KokoroConfig {
                model: weights.as_ptr(),
                voices: voices.as_ptr(),
                tokens: tokens.as_ptr(),
                data_dir: phonemizer.as_ptr(),
                lang: c"en-us".as_ptr(),
                ..KokoroConfig::default()
            };
        }

        let load_error = |error| format!("Could not load the offline voice runtime: {error}");
        // SAFETY: checked_library verifies the pinned C API and its ONNX dependency. These
        // signatures match that release's header. The handle is destroyed before unloading.
        unsafe {
            #[cfg(not(windows))]
            let library = Library::new(library).map_err(load_error)?;
            #[cfg(windows)]
            let library = {
                // Resolve ONNX only from the verified sibling directory and system DLLs.
                use libloading::os::windows::{LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32, Library as WinLibrary};
                let flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32;
                Library::from(WinLibrary::load_with_flags(library, flags).map_err(load_error)?)
            };
            let create = *library.get::<Create>(b"SherpaOnnxCreateOfflineTts").map_err(load_error)?;
            let destroy = *library.get::<Destroy>(b"SherpaOnnxDestroyOfflineTts").map_err(load_error)?;
            let sample_rate = *library.get::<SampleRate>(b"SherpaOnnxOfflineTtsSampleRate").map_err(load_error)?;
            let generate = *library.get::<Generate>(b"SherpaOnnxOfflineTtsGenerateWithConfig").map_err(load_error)?;
            let free_audio = *library.get::<FreeAudio>(b"SherpaOnnxDestroyOfflineTtsGeneratedAudio").map_err(load_error)?;
            let handle = NonNull::new(create(&config)).ok_or_else(|| format!("Could not load the {} model.", pack.label()))?;
            let engine = Self {
                handle,
                sample_rate: sample_rate(handle.as_ptr()),
                pauses: pack.pauses(),
                pack,
                destroy,
                generate,
                free_audio,
                _library: library,
            };
            if engine.sample_rate != expected_rate {
                return Err(format!("{} did not load a {expected_rate} Hz model.", pack.label()));
            }
            Ok(engine)
        }
    }

    pub fn speak(&self, text: &str, speaker: i32, speed: f32) -> Option<Vec<u8>> {
        let text = CString::new(text).ok()?;
        let english = self.pack == Pack::Supertonic || (self.pack == Pack::Kokoro && BRITISH.contains(&speaker));
        let extra = if english { c"{\"lang\":\"en\"}".as_ptr() } else { ptr::null() };
        let num_steps = if self.pack == Pack::Supertonic { 5 } else { 0 };
        let config = GenerationConfig { num_steps, silence_scale: self.pauses, sid: speaker, speed, extra, ..GenerationConfig::default() };
        // SAFETY: the engine owns a live handle and the library. The API owns and describes
        // the returned buffer, which stays live until free_audio below.
        unsafe {
            let audio = (self.generate)(self.handle.as_ptr(), text.as_ptr(), &config, None, ptr::null_mut());
            let description = audio.as_ref()?;
            let pcm = if description.sample_rate == self.sample_rate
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
#[derive(Default)]
struct GenerationConfig {
    silence_scale: f32,
    speed: f32,
    sid: i32,
    reference_audio: *const f32,
    reference_audio_len: i32,
    reference_sample_rate: i32,
    reference_text: *const c_char,
    num_steps: i32,
    extra: *const c_char,
}

#[repr(C)]
struct Audio {
    samples: *const f32,
    n: i32,
    sample_rate: i32,
}

// Layouts from sherpa-onnx/c-api/c-api.h at v1.13.8. Inactive model configs stay zeroed.
#[cfg(target_pointer_width = "64")]
const _: () = {
    assert!(size_of::<Config>() == 448);
    assert!(size_of::<GenerationConfig>() == 56);
};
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
