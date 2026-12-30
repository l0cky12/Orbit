//! The part of the sherpa-onnx v2.0.4 C API that recognizes a whole recording.

use std::{
    ffi::{CStr, CString, OsString, c_char, c_void},
    path::Path,
    ptr::{self, NonNull},
    thread,
};

use libloading::Library;

use crate::voice::{Answer, plain, sound::SAMPLES_PER_SECOND};

/// The layout of `Config` belongs to this version only.
const VERSION: &CStr = c"2.0.4";
const MOST_THREADS: usize = 4;

type Create = unsafe extern "C" fn(*const Config) -> *const c_void;
type OnHandle = unsafe extern "C" fn(*const c_void);
type CreateStream = unsafe extern "C" fn(*const c_void) -> *const c_void;
type Accept = unsafe extern "C" fn(*const c_void, i32, *const f32, i32);
type Decode = unsafe extern "C" fn(*const c_void, *const c_void);
type Read = unsafe extern "C" fn(*const c_void) -> *const Heard;
type FreeHeard = unsafe extern "C" fn(*const Heard);

pub struct Engine {
    handle: NonNull<c_void>,
    destroy: OnHandle,
    create_stream: CreateStream,
    destroy_stream: OnHandle,
    accept: Accept,
    decode: Decode,
    read: Read,
    free: FreeHeard,
    _library: Library,
}

impl Engine {
    pub fn load(library: &Path, options: &[OsString]) -> Answer<Self> {
        let given = Options::read(options)?;
        let threads = thread::available_parallelism().map_or(1, usize::from).min(MOST_THREADS);
        let config = given.config(threads as i32);
        // SAFETY: the version check comes before any call that takes `Config`, whose layout the assertions below pin to the
        // header of that version. The strings in `given` outlive the call. The handle is destroyed before the library unloads.
        unsafe {
            #[cfg(unix)]
            let library = Library::new(library).map_err(plain)?;
            #[cfg(windows)]
            let library = {
                use libloading::os::windows::{LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32, Library as WinLibrary};
                use sha2::{Digest, Sha256};
                // LoadLibraryEx resolves sibling DLLs using backslashes. A mixed-separator
                // catalog path can otherwise pick up Windows' incompatible onnxruntime.dll.
                let library = std::path::absolute(library).map_err(plain)?;
                for (name, expected) in [
                    ("sherpa-onnx-c-api.dll", "ea2b0a61d57160b737360d27431921c5b306beb42215684ffe4494c9aee07e72"),
                    ("onnxruntime.dll", "422d776ab0e3218260f7f628fcb84606aaa5c21116f720c8619a6da5e0b2e0f9"),
                ] {
                    use std::io::BufRead;
                    let file = std::fs::File::open(library.with_file_name(name)).map_err(plain)?;
                    let mut reader = std::io::BufReader::with_capacity(65536, file);
                    let mut hash = Sha256::new();
                    while let bytes = reader.fill_buf().map_err(plain)?
                        && !bytes.is_empty()
                    {
                        hash.update(bytes);
                        let count = bytes.len();
                        reader.consume(count);
                    }
                    if crate::voice::downloads::hex(hash) != expected {
                        return Err("Unexpected speech library".into());
                    }
                }
                if library.file_name().is_none_or(|name| name != "sherpa-onnx-c-api.dll") {
                    return Err("Unknown speech library".into());
                }
                Library::from(
                    WinLibrary::load_with_flags(library, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32).map_err(plain)?,
                )
            };
            let version = *library.get::<unsafe extern "C" fn() -> *const c_char>(b"SherpaOnnxGetVersionStr").map_err(plain)?;
            if CStr::from_ptr(version()) != VERSION {
                return Err("This speech library has another version".into());
            }
            let create = *library.get::<Create>(b"SherpaOnnxCreateOfflineRecognizer").map_err(plain)?;
            let destroy = *library.get::<OnHandle>(b"SherpaOnnxDestroyOfflineRecognizer").map_err(plain)?;
            let create_stream = *library.get::<CreateStream>(b"SherpaOnnxCreateOfflineStream").map_err(plain)?;
            let destroy_stream = *library.get::<OnHandle>(b"SherpaOnnxDestroyOfflineStream").map_err(plain)?;
            let accept = *library.get::<Accept>(b"SherpaOnnxAcceptWaveformOffline").map_err(plain)?;
            let decode = *library.get::<Decode>(b"SherpaOnnxDecodeOfflineStream").map_err(plain)?;
            let read = *library.get::<Read>(b"SherpaOnnxGetOfflineStreamResult").map_err(plain)?;
            let free = *library.get::<FreeHeard>(b"SherpaOnnxDestroyOfflineRecognizerResult").map_err(plain)?;
            let handle = NonNull::new(create(&config).cast_mut()).ok_or("The speech model could not be loaded")?;
            Ok(Self { handle, destroy, create_stream, destroy_stream, accept, decode, read, free, _library: library })
        }
    }

    pub fn hear(&self, sound: &[u8]) -> Answer<String> {
        let samples: Vec<f32> = sound.as_chunks::<2>().0.iter().map(|sample| f32::from(i16::from_le_bytes(*sample)) / 32768.0).collect();
        // SAFETY: the engine owns a live handle. The stream and its result are freed here, after the text was copied.
        unsafe {
            let stream = (self.create_stream)(self.handle.as_ptr());
            if stream.is_null() {
                return Err("The speech recognizer could not open a stream".into());
            }
            (self.accept)(stream, SAMPLES_PER_SECOND as i32, samples.as_ptr(), samples.len() as i32);
            (self.decode)(self.handle.as_ptr(), stream);
            let heard = (self.read)(stream);
            let text =
                heard.as_ref().filter(|heard| !heard.text.is_null()).map(|heard| CStr::from_ptr(heard.text).to_string_lossy().into_owned());
            if !heard.is_null() {
                (self.free)(heard);
            }
            (self.destroy_stream)(stream);
            text.ok_or_else(|| "The speech recognizer returned no result".into())
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: this is the only owner of the handle, and the library is still loaded.
        unsafe { (self.destroy)(self.handle.as_ptr()) };
    }
}

/// The options of the sherpa-onnx program, as `Kind::arguments` writes them.
struct Options(Vec<(String, CString)>);

impl Options {
    fn read(options: &[OsString]) -> Answer<Self> {
        let known = [
            "encoder",
            "decoder",
            "joiner",
            "tokens",
            "model-type",
            "moonshine-encoder",
            "moonshine-merged-decoder",
            "canary-encoder",
            "canary-decoder",
            "canary-src-lang",
            "canary-tgt-lang",
            "whisper-encoder",
            "whisper-decoder",
        ];
        let read = |option: &OsString| {
            let bytes = option.as_encoded_bytes();
            let at = bytes.iter().position(|byte| *byte == b'=')?;
            let name = std::str::from_utf8(bytes[..at].strip_prefix(b"--")?).ok()?;
            Some((known.contains(&name).then(|| name.to_owned())?, CString::new(&bytes[at + 1..]).ok()?))
        };
        options
            .iter()
            .map(|option| read(option).ok_or_else(|| "Unknown option of the speech model".to_owned()))
            .collect::<Answer<_>>()
            .map(Self)
    }

    fn get(&self, name: &str) -> *const c_char {
        self.0.iter().find(|(known, _)| known == name).map_or(ptr::null(), |(_, value)| value.as_ptr())
    }

    fn config(&self, threads: i32) -> Config {
        Config {
            sample_rate: SAMPLES_PER_SECOND as i32,
            feature_dim: 80,
            transducer: [self.get("encoder"), self.get("decoder"), self.get("joiner")],
            whisper: Whisper {
                encoder: self.get("whisper-encoder"),
                decoder: self.get("whisper-decoder"),
                language: c"".as_ptr(),
                task: c"transcribe".as_ptr(),
                tail_paddings: -1,
                ..Whisper::default()
            },
            tokens: self.get("tokens"),
            num_threads: threads,
            provider: c"cpu".as_ptr(),
            model_type: self.get("model-type"),
            moonshine: Moonshine {
                encoder: self.get("moonshine-encoder"),
                merged_decoder: self.get("moonshine-merged-decoder"),
                ..Moonshine::default()
            },
            canary: Canary {
                encoder: self.get("canary-encoder"),
                decoder: self.get("canary-decoder"),
                src_lang: self.get("canary-src-lang"),
                tgt_lang: self.get("canary-tgt-lang"),
                use_pnc: 1,
            },
            decoding_method: c"greedy_search".as_ptr(),
            max_active_paths: 4,
            ..Config::default()
        }
    }
}

#[repr(C)]
struct Heard {
    text: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct Whisper {
    encoder: *const c_char,
    decoder: *const c_char,
    language: *const c_char,
    task: *const c_char,
    tail_paddings: i32,
    enable_token_timestamps: i32,
    enable_segment_timestamps: i32,
}

#[repr(C)]
#[derive(Default)]
struct Moonshine {
    preprocessor: *const c_char,
    encoder: *const c_char,
    uncached_decoder: *const c_char,
    cached_decoder: *const c_char,
    merged_decoder: *const c_char,
}

#[repr(C)]
#[derive(Default)]
struct Canary {
    encoder: *const c_char,
    decoder: *const c_char,
    src_lang: *const c_char,
    tgt_lang: *const c_char,
    use_pnc: i32,
}

/// `SherpaOnnxOfflineRecognizerConfig`. The families that Skydocked does not download stay zeroed.
#[repr(C)]
#[derive(Default)]
struct Config {
    sample_rate: i32,
    feature_dim: i32,
    transducer: [*const c_char; 3],
    paraformer_and_nemo_ctc: [*const c_char; 2],
    whisper: Whisper,
    tdnn: *const c_char,
    tokens: *const c_char,
    num_threads: i32,
    debug: i32,
    provider: *const c_char,
    model_type: *const c_char,
    modeling_unit_to_sense_voice: [*const c_char; 6],
    moonshine: Moonshine,
    fire_red_asr_to_zipformer_ctc: [*const c_char; 4],
    canary: Canary,
    other_families: [usize; 29],
    language_model: [usize; 2],
    decoding_method: *const c_char,
    max_active_paths: i32,
    hotwords_to_ctc_fst: [usize; 10],
}

// Measured with a C compiler and sherpa-onnx/c-api/c-api.h at v2.0.4.
#[cfg(target_pointer_width = "64")]
const _: () = {
    use std::mem::offset_of;
    assert!(size_of::<Config>() == 640);
    assert!(offset_of!(Config, whisper) == 48);
    assert!(offset_of!(Config, tokens) == 104);
    assert!(offset_of!(Config, provider) == 120);
    assert!(offset_of!(Config, moonshine) == 184);
    assert!(offset_of!(Config, canary) == 256);
    assert!(offset_of!(Config, decoding_method) == 544);
};

// The tests run shell scripts.
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::voice::{
        Recognizer, child,
        resident::{Resident, serve},
    };
    use std::{fs, os::unix::fs::PermissionsExt, process::Stdio, sync::Arc};

    extern "C" fn ignore(_: *const c_void) {}
    extern "C" fn accept(_: *const c_void, _: i32, _: *const f32, _: i32) {}
    extern "C" fn decode(_: *const c_void, _: *const c_void) {}
    extern "C" fn free(_: *const Heard) {}
    extern "C" fn no_stream(_: *const c_void) -> *const c_void {
        ptr::null()
    }
    extern "C" fn stream(handle: *const c_void) -> *const c_void {
        handle
    }
    extern "C" fn no_result(_: *const c_void) -> *const Heard {
        ptr::null()
    }
    extern "C" fn result(handle: *const c_void) -> *const Heard {
        handle.cast()
    }

    #[tokio::test]
    async fn missing_handles_retry_once_but_silence_does_not() {
        let silence = Heard { text: c"".as_ptr() };
        for (create_stream, read, retry) in
            [(no_stream as CreateStream, result as Read, true), (stream, no_result, true), (stream, result, false)]
        {
            // The fake stream borrows the result for the lifetime of this engine.
            let engine = Engine {
                handle: NonNull::from(&silence).cast(),
                create_stream,
                read,
                accept,
                decode,
                free,
                destroy: ignore,
                destroy_stream: ignore,
                _library: libloading::os::unix::Library::this().into(),
            };
            let mut reply = vec![];
            let request = [4, 0, 0, 0, 1, 2, 3, 4];
            let served = serve(&|sound| engine.hear(sound), &mut &request[..], &mut reply);
            assert_eq!(served.is_err(), retry);

            // Replay the worker's actual reply over a pipe, closing it after one recording.
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("reply"), reply).unwrap();
            let mut command = child(Path::new("/bin/sh"));
            command
                .current_dir(dir.path())
                .args(["-c", "head -c 1 reply; head -c 8 > request; tail -c +2 reply"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped());
            let loaded = Arc::new(Resident::start(command.spawn().unwrap()).await.unwrap());
            let count = dir.path().join("attempts");
            let program = dir.path().join("sherpa");
            let fallback = r#"#!/bin/sh
printf x >> "$3"
tail -c 4 "$4" > "$3.pcm"
echo '{"text":"recovered"}'
"#;
            fs::write(&program, fallback).unwrap();
            fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
            let recognizer = Recognizer::Model { program, arguments: vec![count.clone().into_os_string()], loaded: Some(loaded) };
            assert_eq!(recognizer.transcribe(&request[4..]).await.unwrap(), if retry { "recovered" } else { "" });
            assert_eq!(fs::read(dir.path().join("request")).unwrap(), request);
            if retry {
                assert_eq!(fs::read(&count).unwrap(), b"x");
                assert_eq!(fs::read(count.with_extension("pcm")).unwrap(), request[4..]);
            } else {
                assert!(!count.exists());
            }
        }
    }
}
