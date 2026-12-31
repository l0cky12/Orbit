#![cfg(unix)]

mod stand_in;

use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use base64::{Engine as _, prelude::BASE64_STANDARD};
use skydocked_desktop::{
    agentd::{Client, Link},
    store::Sessions,
    voice::{Check, Engine, Voice, downloads::Catalog},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use stand_in::Daemon;
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpSocket},
    runtime,
    sync::{oneshot, watch},
    time::{sleep, timeout},
};

const MICROPHONE: &str = "yes loud | head -c 32000; exec sleep 30";
const MOONSHINE: &[&str] = &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"];
const MUTED: &str = "head -c 32000 /dev/zero; exec sleep 30";
const HEARS: &str = "echo '
[00:00:00.000 --> 00:00:02.000]   Plan the launch week.
[00:00:02.000 --> 00:00:04.000]   [BLANK_AUDIO]
[00:00:04.000 --> 00:00:06.000]   And invite the team.'";

/// A computer that has only the programs and the models that a test puts there.
struct Computer {
    home: TempDir,
    client: Arc<Client>,
    catalog: Value,
}

impl Computer {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let (_, no_agentd) = watch::channel(Link::Connecting);
        let client = Arc::new(Client::new(no_agentd, Sessions::open(home.path().join("sessions.json")).unwrap()));
        let computer = Self { home, client, catalog: json!({ "host": "", "runtimes": {}, "models": {} }) };
        fs::create_dir(computer.at("models")).unwrap();
        computer
    }

    fn ready(transcriber: &str) -> Self {
        let computer = Self::new();
        computer.program("parec", MICROPHONE);
        computer.program("whisper-cli", transcriber);
        computer.model("ggml-base.bin");
        computer
    }

    fn at(&self, name: &str) -> PathBuf {
        self.home.path().join(name)
    }

    fn program(&self, name: &str, script: &str) -> String {
        fs::write(self.at(name), format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(self.at(name), fs::Permissions::from_mode(0o755)).unwrap();
        text(&self.at(name))
    }

    fn model(&self, name: &str) -> String {
        let file = self.at("models").join(name);
        fs::write(&file, b"lmgg and the weights").unwrap();
        text(&file)
    }

    /// Puts the model "m" in the catalog and on the disk.
    fn sherpa_model(&mut self, kind: &str, files: &[&str]) -> PathBuf {
        let folder = self.at("models/m");
        fs::create_dir_all(&folder).unwrap();
        for file in files {
            fs::write(folder.join(file), file).unwrap();
        }
        self.catalog["models"]["m"] = catalog_entry(kind, files);
        folder
    }

    fn base(&self) -> Engine {
        file("", &text(&self.at("models/ggml-base.bin")))
    }

    fn voice(&self) -> Voice {
        let catalog = serde_json::from_value(self.catalog.clone()).unwrap();
        Voice::new(self.at("models"), catalog, vec![self.home.path().to_owned()], self.client.clone())
    }

    async fn dictate(&self, engine: Engine) -> Result<String, String> {
        let voice = self.voice();
        voice.start(1, engine, &[], |_| {}).await?;
        voice.finish(1).await
    }

    fn is_running(&self, name: &str) -> bool {
        let Ok(id) = fs::read_to_string(self.at(name)) else { return false };
        // The shell truncates the file before writing the PID. An empty ID would read /proc/stat.
        let Ok(pid) = id.trim().parse::<u32>() else { return false };
        fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| !stat.contains(") Z "))
    }

    async fn wait_until_running(&self, name: &str, running: bool) {
        let started = Instant::now();
        while self.is_running(name) != running {
            assert!(started.elapsed() < Duration::from_secs(10), "{name} running: {}", !running);
            sleep(Duration::from_millis(20)).await;
        }
    }
}

fn text(path: &Path) -> String {
    path.to_str().unwrap().to_owned()
}

/// Each file holds its own name.
fn catalog_entry(kind: &str, files: &[&str]) -> Value {
    let content = |file: &str| json!({ "bytes": file.len(), "sha256": sum(file.as_bytes()) });
    let files: serde_json::Map<_, _> = files.iter().map(|file| (file.to_string(), content(file))).collect();
    json!({ "kind": kind, "folder": "m", "repo": "maker/m", "commit": "c0", "files": files })
}

fn sum(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn file(program: &str, path: &str) -> Engine {
    Engine::File { program: program.into(), path: path.into() }
}

fn sherpa() -> Engine {
    Engine::Model { id: "m".into(), language: "de".into() }
}

fn server(address: &str) -> Engine {
    Engine::Server { address: address.into(), model: "small".into() }
}

fn missing(check: Check) -> String {
    match check {
        Check::Missing(reason) => reason,
        Check::Ready(detail) => panic!("ready: {detail}"),
    }
}

fn assert_has(text: &str, part: &str) {
    assert!(text.contains(part), "{text:?} has no {part:?}");
}

#[tokio::test]
async fn an_empty_computer_says_what_it_needs() {
    let mut computer = Computer::new();
    assert_has(&missing(computer.voice().status(&computer.base()).await.engine), "Install whisper.cpp");
    assert_has(&missing(computer.voice().status(&sherpa()).await.engine), "Choose a speech model");
    computer.catalog["models"]["m"] = catalog_entry("moonshine", &["tokens.txt"]);
    let status = computer.voice().status(&sherpa()).await;
    assert_has(&missing(status.engine), "not downloaded yet");
    assert_eq!(status.installed, [""; 0]);
    assert_has(&computer.voice().microphones().await.unwrap_err(), "Install parec, pw-record or arecord");
}

#[tokio::test]
async fn a_ready_computer_says_what_it_uses() {
    let mut computer = Computer::ready(HEARS);
    assert_eq!(computer.voice().status(&computer.base()).await.engine, Check::Ready(text(&computer.at("models/ggml-base.bin"))));

    computer.sherpa_model("moonshine", MOONSHINE);
    let status = computer.voice().status(&sherpa()).await;
    assert_has(&missing(status.engine), "The program that runs this model is not downloaded yet. Choose Use");
    assert_eq!(status.installed, [""; 0], "Use would choose this model without downloading its program");
    let program = computer.program("sherpa-onnx-offline", "");
    assert_eq!(computer.voice().status(&sherpa()).await.engine, Check::Ready(program));
}

#[tokio::test]
async fn custom_paths_must_be_full_and_of_the_right_kind() {
    let computer = Computer::ready(HEARS);
    let check = async |program: &str, model: &str| computer.voice().status(&file(program, model)).await.engine;
    let program = computer.program("my-whisper", HEARS);
    let model = computer.model("mine.bin");
    assert_eq!(check(&program, &model).await, Check::Ready(model.clone()));
    assert_has(&missing(check("my-whisper", &model).await), "not a full path");
    assert_has(&missing(check(&model, &model).await), "not a program that can run");
    assert_has(&missing(check("", "").await), "Enter the full path");
    assert_eq!(check("", "ggml-base.bin").await, Check::Ready(text(&computer.at("models/ggml-base.bin"))));

    fs::write(&model, "<html>").unwrap();
    assert_has(&missing(check("", &model).await), "not a whisper.cpp model");

    let pipe = text(&computer.at("pipe"));
    assert!(Command::new("mkfifo").arg(&pipe).status().unwrap().success());
    let picked = timeout(Duration::from_secs(10), check("", &pipe)).await.expect("the pipe was opened");
    assert_has(&missing(picked), "not a whisper.cpp model");
}

#[tokio::test]
async fn the_page_and_the_shell_use_the_same_words() {
    let shared: Value = serde_json::from_str(include_str!("../../app/test/voice-shell.json")).unwrap();
    let mut computer = Computer::new();
    let voice = Voice::new(computer.at("models"), Catalog::of_the_page(), vec![], computer.client.clone());
    for (choice, engine) in shared["engines"].as_object().unwrap() {
        let engine = serde_json::from_value(engine.clone()).unwrap_or_else(|error| panic!("{choice}: {error}"));
        if let Engine::Model { id, .. } = &engine {
            assert_has(&missing(voice.status(&engine).await.engine), "not downloaded yet");
            assert_eq!(id, choice);
        }
    }

    computer.sherpa_model("moonshine", MOONSHINE);
    let program = computer.program("sherpa-onnx-offline", "");
    let status = serde_json::to_value(computer.voice().status(&sherpa()).await).unwrap();
    assert_eq!(status, json!({ "engine": { "state": "ready", "detail": program }, "installed": ["m"] }));
}

#[tokio::test]
async fn each_family_gets_its_own_files() {
    let families: [(&str, &[&str], &str); 4] = [
        (
            "moonshine",
            MOONSHINE,
            "--moonshine-encoder=F/encoder_model.ort --moonshine-merged-decoder=F/decoder_model_merged.ort --tokens=F/tokens.txt",
        ),
        (
            "transducer",
            &["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"],
            "--model-type=nemo_transducer --encoder=F/encoder.int8.onnx --decoder=F/decoder.int8.onnx --joiner=F/joiner.int8.onnx --tokens=F/tokens.txt",
        ),
        (
            "canary",
            &["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
            "--canary-src-lang=de --canary-tgt-lang=de --canary-encoder=F/encoder.int8.onnx --canary-decoder=F/decoder.int8.onnx --tokens=F/tokens.txt",
        ),
        (
            "whisper",
            &["small.en-encoder.int8.onnx", "small.en-decoder.int8.onnx", "small.en-tokens.txt"],
            "--whisper-encoder=F/small.en-encoder.int8.onnx --whisper-decoder=F/small.en-decoder.int8.onnx --tokens=F/small.en-tokens.txt",
        ),
    ];
    for (kind, files, arguments) in families {
        let mut computer = Computer::new();
        let folder = text(&computer.sherpa_model(kind, files));
        computer.program("parec", MICROPHONE);
        let answer = r#"echo '{"lang": "", "text": " Guten Tag."}'; echo 'num threads: 4' >&2"#;
        computer.program("sherpa-onnx-offline", &format!("echo \"$@\" > {}; {answer}", text(&computer.at("arguments"))));

        assert_eq!(computer.dictate(sherpa()).await.unwrap(), "Guten Tag.");
        let seen = fs::read_to_string(computer.at("arguments")).unwrap();
        assert_has(&seen, &format!(" {} /proc/", arguments.replace("=F/", &format!("={folder}/"))));
    }
}

#[tokio::test]
async fn sherpa_reads_a_long_recording_in_pieces_and_keeps_their_order() {
    let mut computer = Computer::new();
    computer.sherpa_model("moonshine", MOONSHINE);
    computer.program("parec", "yes loud | head -c 1280000; exec sleep 30");
    let script = r#"for clip; do case $clip in /proc/*) n=$((n + 1)); echo "{\"text\": \"$n $(head -c 49 $clip | tail -c 5) $(wc -c < $clip).\"}";; esac; done"#;
    computer.program("sherpa-onnx-offline", script);
    let voice = computer.voice();
    voice.start(1, sherpa(), &[], |_| {}).await.unwrap();
    sleep(Duration::from_millis(500)).await;
    let words = voice.finish(1).await.unwrap();
    let words: Vec<_> = words.split(' ').collect();
    assert_eq!((words.len(), words[0], words[1], words[3]), (6, "1", "loud", "2"));
    let bytes: usize = [words[2], words[5]].iter().map(|size| size.trim_end_matches('.').parse::<usize>().unwrap() - 44).sum();
    assert_eq!(bytes, 1_280_000);
}

#[tokio::test]
async fn a_damaged_model_is_found_before_the_microphone_opens() {
    let mut computer = Computer::new();
    computer.program("sherpa-onnx-offline", "");
    computer.program("parec", &format!("echo $$ > {}", text(&computer.at("recorder"))));
    let folder = computer.sherpa_model("moonshine", MOONSHINE);
    fs::write(folder.join("tokens.txt"), "short").unwrap();
    assert_has(&computer.dictate(sherpa()).await.unwrap_err(), "not downloaded yet");
    assert!(!computer.at("recorder").exists(), "the microphone opened");
}

#[tokio::test]
async fn a_sherpa_failure_gives_its_reason() {
    let mut computer = Computer::new();
    computer.sherpa_model("moonshine", MOONSHINE);
    computer.program("parec", MICROPHONE);
    computer.program("sherpa-onnx-offline", "echo \"tokens: 'x' is empty\" >&2; echo 'Errors in config!' >&2; exit 255");
    assert_eq!(computer.dictate(sherpa()).await.unwrap_err(), "The transcription failed. tokens: 'x' is empty");
    computer.program("sherpa-onnx-offline", "echo nonsense");
    assert_has(&computer.dictate(sherpa()).await.unwrap_err(), "gave no text for a part of the recording");
}

#[tokio::test]
async fn programs_in_the_models_folder_come_before_the_search_path() {
    let computer = Computer::ready(HEARS);
    let place = computer.at("models/whisper.cpp/build/bin");
    fs::create_dir_all(&place).unwrap();
    computer.program("models/whisper.cpp/build/bin/whisper-cli", "echo 'From the models folder.'");
    assert_eq!(computer.dictate(computer.base()).await.unwrap(), "From the models folder.");
}

#[tokio::test]
async fn whisper_gets_a_wav_of_the_recording_and_gives_only_the_words() {
    let computer = Computer::new();
    computer.program("parec", MICROPHONE);
    computer.model("ggml-base.bin");
    let keep = format!("echo \"$@\" > {0}/arguments; cat /dev/stdin > {0}/heard.wav; {HEARS}", text(computer.home.path()));
    computer.program("whisper-cli", &keep);

    assert_eq!(computer.dictate(computer.base()).await.unwrap(), "Plan the launch week. And invite the team.");
    let arguments = fs::read_to_string(computer.at("arguments")).unwrap();
    assert_eq!(arguments.trim(), format!("-m {} -f /dev/stdin -np -l auto", text(&computer.at("models/ggml-base.bin"))));
    let wav = fs::read(computer.at("heard.wav")).unwrap();
    assert_eq!((&wav[..4], &wav[8..16], &wav[36..40]), (&b"RIFF"[..], &b"WAVEfmt "[..], &b"data"[..]));
    assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize, wav.len() - 44);
    assert_eq!(&wav[44..49], b"loud\n");
}

#[tokio::test]
async fn nothing_starts_without_a_runtime_or_a_model() {
    let computer = Computer::new();
    computer.program("parec", &format!("echo $$ > {}", text(&computer.at("recorder"))));
    assert_has(&computer.dictate(computer.base()).await.unwrap_err(), "whisper-cli was not found");
    computer.program("whisper-cli", HEARS);
    assert_has(&computer.dictate(computer.base()).await.unwrap_err(), "No model at");
    assert!(!computer.at("recorder").exists(), "the microphone opened");
}

#[tokio::test]
async fn a_recorder_that_fails_gives_its_place_to_the_next() {
    let computer = Computer::ready(HEARS);
    computer.program("parec", "echo 'Connection refused' >&2; exit 1");
    let trouble = computer.dictate(computer.base()).await.unwrap_err();
    assert_eq!(trouble, "The microphone could not be opened. parec: Connection refused");

    computer.program("arecord", MICROPHONE);
    assert_eq!(computer.dictate(computer.base()).await.unwrap(), "Plan the launch week. And invite the team.");
}

#[tokio::test]
async fn a_recorder_that_gives_no_sound_does_not_hold_the_dictation() {
    let computer = Computer::ready(HEARS);
    computer.program("parec", "exec >&-; exec sleep 30");
    assert_has(&computer.dictate(computer.base()).await.unwrap_err(), "no sound arrived");
}

#[tokio::test]
async fn dictation_reports_levels_while_recording() {
    let computer = Computer::ready(HEARS);
    computer.program("parec", "head -c 1600 /dev/zero; exec sleep 30");
    let voice = computer.voice();
    let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
    voice.start(1, computer.base(), &[], move |level| send.send(level).unwrap()).await.unwrap();

    assert_eq!(timeout(Duration::from_secs(2), receive.recv()).await.unwrap(), Some(0.0));
    voice.cancel(1);
    assert_eq!(timeout(Duration::from_secs(2), receive.recv()).await.unwrap(), None);
}

#[tokio::test]
async fn a_recorder_that_ends_during_the_dictation_is_named() {
    let computer = Computer::ready(HEARS);
    let note = format!("echo $$ > {}", text(&computer.at("recorder")));
    computer.program("parec", &format!("{note}; yes loud | head -c 32000; sleep 0.2; echo 'Device lost' >&2; exit 1"));
    let voice = computer.voice();
    voice.start(1, computer.base(), &[], |_| {}).await.unwrap();
    computer.wait_until_running("recorder", false).await;
    sleep(Duration::from_millis(100)).await;
    assert_eq!(voice.finish(1).await.unwrap_err(), "The microphone stopped during the dictation. Device lost");
}

#[tokio::test]
async fn a_recorder_that_stops_sending_but_lives_on_is_named() {
    let computer = Computer::ready(HEARS);
    computer.program("parec", "yes loud | head -c 32000; echo 'Device lost' >&2; exec >&-; exec sleep 30");
    let voice = computer.voice();
    voice.start(1, computer.base(), &[], |_| {}).await.unwrap();
    sleep(Duration::from_millis(500)).await;
    assert_eq!(voice.finish(1).await.unwrap_err(), "The microphone stopped during the dictation. Device lost");
}

#[tokio::test]
async fn marks_for_sounds_are_not_words() {
    let computer = Computer::ready("echo 'Hello [BLANK_AUDIO] there [MUSIC PLAYING]'; echo 'Read [1] (again) and [note'");
    assert_eq!(computer.dictate(computer.base()).await.unwrap(), "Hello there Read [1] (again) and [note");
}

#[tokio::test]
async fn silence_and_a_recording_without_words_are_named() {
    let computer = Computer::ready("echo '[BLANK_AUDIO]'; echo '(wind blowing)'");
    assert_eq!(computer.dictate(computer.base()).await.unwrap_err(), "No words were heard");
    computer.program("parec", MUTED);
    assert_has(&computer.dictate(computer.base()).await.unwrap_err(), "Check that it is not muted");
}

#[tokio::test]
async fn a_failed_transcription_says_why_and_the_next_one_works() {
    let computer = Computer::ready("echo 'error: out of memory' >&2; exit 3");
    assert_eq!(computer.dictate(computer.base()).await.unwrap_err(), "The transcription failed. error: out of memory");
    computer.program("whisper-cli", "kill -SEGV $$");
    assert_has(&computer.dictate(computer.base()).await.unwrap_err(), "signal: 11");
    computer.program("whisper-cli", HEARS);
    assert!(computer.dictate(computer.base()).await.is_ok());
}

#[tokio::test]
async fn stop_closes_the_microphone_of_any_dictation() {
    let computer = Computer::new();
    computer.model("ggml-base.bin");
    computer.program("parec", &format!("echo $$ > {}; {MICROPHONE}", text(&computer.at("recorder"))));
    computer.program("whisper-cli", HEARS);
    let voice = computer.voice();

    voice.start(7, computer.base(), &[], |_| {}).await.unwrap();
    computer.wait_until_running("recorder", true).await;
    voice.stop();
    computer.wait_until_running("recorder", false).await;
    assert_eq!(voice.finish(7).await, Err("This dictation has already ended".into()));
}

#[tokio::test]
async fn cancel_ends_the_recorder_and_the_transcription() {
    let computer = Computer::new();
    let noting_id = |name: &str, script: &str| format!("echo $$ > {}; {script}", text(&computer.at(name)));
    computer.model("ggml-base.bin");
    computer.program("parec", &noting_id("recorder", MICROPHONE));
    computer.program("whisper-cli", &noting_id("transcriber", "exec sleep 30"));
    let voice = Arc::new(computer.voice());

    voice.start(1, computer.base(), &[], |_| {}).await.unwrap();
    computer.wait_until_running("recorder", true).await;
    voice.cancel(2);
    assert!(computer.is_running("recorder"), "the id of another dictation ended this one");
    voice.cancel(1);
    computer.wait_until_running("recorder", false).await;
    assert!(voice.finish(1).await.is_err());

    voice.start(2, computer.base(), &[], |_| {}).await.unwrap();
    let writing = tokio::spawn({
        let voice = voice.clone();
        async move { voice.finish(2).await }
    });
    computer.wait_until_running("transcriber", true).await;
    voice.cancel(2);
    assert_has(&writing.await.unwrap().unwrap_err(), "already ended");
    computer.wait_until_running("transcriber", false).await;
}

#[tokio::test]
async fn cancel_ends_what_a_launcher_script_started() {
    let computer = Computer::ready("");
    computer.program("whisper-cli", &format!("sleep 30 & echo $! > {}; wait", text(&computer.at("real"))));
    let voice = Arc::new(computer.voice());
    voice.start(1, computer.base(), &[], |_| {}).await.unwrap();
    let writing = tokio::spawn({
        let voice = voice.clone();
        async move { voice.finish(1).await }
    });
    computer.wait_until_running("real", true).await;
    voice.cancel(1);
    assert!(writing.await.unwrap().is_err());
    computer.wait_until_running("real", false).await;
}

#[test]
fn an_empty_pid_file_does_not_signal_a_running_recorder() {
    let computer = Computer::new();
    fs::write(computer.at("real"), "").unwrap();
    assert!(!computer.is_running("real"));
}

#[tokio::test]
async fn a_recorder_that_a_launcher_script_started_ends_with_the_dictation() {
    let computer = Computer::ready(HEARS);
    for ending in ["wait", "exit"] {
        computer.program("parec", &format!("({MICROPHONE}) & echo $! > {}; {ending}", text(&computer.at("real"))));
        let voice = computer.voice();
        voice.start(1, computer.base(), &[], |_| {}).await.unwrap();
        computer.wait_until_running("real", true).await;
        let text = timeout(Duration::from_secs(4), voice.finish(1)).await.expect("the recorder held the dictation");
        assert_eq!(text.unwrap(), "Plan the launch week. And invite the team.", "{ending}");
        computer.wait_until_running("real", false).await;

        voice.start(2, computer.base(), &[], |_| {}).await.unwrap();
        computer.wait_until_running("real", true).await;
        voice.cancel(2);
        computer.wait_until_running("real", false).await;
    }
}

/// The signal comes when the thread that started the program ends, as each thread of Skydocked does when Skydocked crashes.
#[tokio::test]
async fn a_crash_ends_the_recorder() {
    let computer = Computer::ready(HEARS);
    computer.program("parec", &format!("echo $$ > {}; {MICROPHONE}", text(&computer.at("recorder"))));
    let voice = computer.voice();
    thread::scope(|scope| {
        scope.spawn(|| {
            let runtime = runtime::Builder::new_current_thread().enable_all().build().unwrap();
            runtime.block_on(voice.start(1, computer.base(), &[], |_| {})).unwrap();
            assert!(computer.is_running("recorder"));
        });
    });
    computer.wait_until_running("recorder", false).await;
}

#[tokio::test]
async fn a_new_dictation_takes_the_place_of_the_old_one() {
    let computer = Computer::ready(HEARS);
    let voice = computer.voice();
    voice.start(1, computer.base(), &[], |_| {}).await.unwrap();
    voice.start(2, computer.base(), &[], |_| {}).await.unwrap();
    assert_has(&voice.finish(1).await.unwrap_err(), "already ended");
    assert!(voice.finish(2).await.is_ok());
}

/// Accepts the connection of the readiness check, then answers one request.
async fn speech_server(answer: &'static str) -> (String, oneshot::Receiver<Vec<u8>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/v1/audio/transcriptions", listener.local_addr().unwrap());
    let (seen, request) = oneshot::channel();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut received = Vec::new();
            while stream.read_buf(&mut received).await.unwrap() > 0 {
                if received.ends_with(b"--\r\n") {
                    stream.write_all(answer.as_bytes()).await.unwrap();
                    seen.send(received).unwrap();
                    return;
                }
            }
        }
    });
    (address, request)
}

#[tokio::test]
async fn a_local_server_gets_the_recording() {
    let computer = Computer::new();
    computer.program("parec", MICROPHONE);
    let (address, request) = speech_server("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{\"text\":\" Call the printer.\\n\"}").await;
    let status = computer.voice().status(&server(&address)).await;
    assert_eq!(status.engine, Check::Ready(address.clone()));

    assert_eq!(computer.dictate(server(&address)).await.unwrap(), "Call the printer.");
    let request = String::from_utf8_lossy(&request.await.unwrap()).into_owned();
    assert!(request.starts_with("POST /v1/audio/transcriptions "), "{request:.80}");
    assert_has(&request, "name=\"file\"; filename=\"dictation.wav\"");
    assert_has(&request, "name=\"model\"\r\n\r\nsmall\r\n");

    let (address, _request) = speech_server("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{\"text\":\"Call again.\"}").await;
    let by_name = address.replace("127.0.0.1", "localhost");
    assert_eq!(computer.dictate(server(&by_name)).await.unwrap(), "Call again.");
}

#[tokio::test]
async fn an_endless_answer_is_cut_off() {
    let computer = Computer::new();
    computer.program("parec", MICROPHONE);
    let answer = format!("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{}", "a".repeat(4 << 20));
    let (address, _request) = speech_server(answer.leak()).await;
    assert_eq!(computer.dictate(server(&address)).await.unwrap_err(), "The speech server sent more than a text");
}

#[tokio::test]
async fn a_server_failure_is_shown() {
    let computer = Computer::new();
    computer.program("parec", MICROPHONE);
    let (address, _request) = speech_server("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\nno such model").await;
    assert_eq!(computer.dictate(server(&address)).await.unwrap_err(), "The speech server answered 404 Not Found. no such model");

    let taken = TcpSocket::new_v4().unwrap();
    taken.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let silent = server(&format!("http://{}/", taken.local_addr().unwrap()));
    assert_has(&computer.dictate(silent).await.unwrap_err(), "No speech server answers at");
}

#[tokio::test]
async fn a_speech_server_must_be_on_this_computer() {
    let voice = Computer::new().voice();
    for address in
        ["https://api.openai.com/v1/audio/transcriptions", "http://192.168.1.4:8080/", "http://localhost.example.com/", "file:///tmp"]
    {
        assert_has(&missing(voice.status(&server(address)).await.engine), "Use an http address on this computer");
        assert_has(&voice.start(1, server(address), &[], |_| {}).await.unwrap_err(), "Use an http address on this computer");
    }
}

fn cloud() -> Engine {
    Engine::Cloud { provider: "deepgram".into() }
}

fn speech_providers(configured: bool) -> Value {
    let key = json!({ "name": "DEEPGRAM_API_KEY", "configured": configured, "source": null, "shadowedBy": null });
    json!({ "providers": [{ "id": "deepgram", "name": "Deepgram", "model": "nova-3", "key": key }] })
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cloud_provider_gets_the_recording_through_agentd() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/speech-providers" => (200, speech_providers(true)),
        _ => (200, json!({ "text": " Call the printer. [DRAFT] (urgent) " })),
    })
    .await;
    let mut computer = Computer::new();
    computer.client = daemon.client.clone();
    computer.program("parec", MICROPHONE);
    assert_eq!(computer.voice().status(&cloud()).await.engine, Check::Ready("nova-3".into()));

    assert_eq!(computer.dictate(cloud()).await.unwrap(), "Call the printer. [DRAFT] (urgent)");
    let (line, body) = daemon.asked().pop().unwrap();
    assert_eq!((line.as_str(), &body["provider"]), ("POST /v1/transcriptions", &json!("deepgram")));
    let wav = BASE64_STANDARD.decode(body["sound"].as_str().unwrap()).unwrap();
    assert_eq!((&wav[..4], &wav[44..49]), (&b"RIFF"[..], &b"loud\n"[..]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cloud_provider_without_a_key_does_not_open_the_microphone() {
    let daemon = Daemon::answering(|_| (200, speech_providers(false))).await;
    let mut computer = Computer::new();
    computer.client = daemon.client.clone();
    computer.program("parec", &format!("echo $$ > {}", text(&computer.at("recorder"))));
    assert_eq!(computer.dictate(cloud()).await.unwrap_err(), "Deepgram needs an API key. Add it in Voice settings.");
    assert!(!computer.at("recorder").exists(), "the microphone opened");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failure_of_a_cloud_provider_is_shown() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/speech-providers" => (200, speech_providers(true)),
        _ => (502, json!({ "error": "Deepgram refused the key" })),
    })
    .await;
    let mut computer = Computer::new();
    computer.client = daemon.client.clone();
    computer.program("parec", MICROPHONE);
    assert_has(&computer.dictate(cloud()).await.unwrap_err(), "Deepgram refused the key");
}

/// Two microphones, of which the system prefers the second. The recorder notes the one that it was given.
fn with_two_microphones(computer: &Computer) {
    let sources = r#"[{"name":"desk","description":"Desk"},{"name":"usb","description":"Yeti"}]"#;
    computer.program("pactl", &format!("case $1 in get-default-source) echo usb;; *) echo '{sources}';; esac"));
    computer.program("parec", &format!("echo \"$@\" > {}; {MICROPHONE}", text(&computer.at("used"))));
}

#[tokio::test]
async fn the_first_connected_microphone_in_the_list_records() {
    let computer = Computer::ready(HEARS);
    with_two_microphones(&computer);
    let voice = computer.voice();
    let found: Vec<_> = voice.microphones().await.unwrap().into_iter().map(|microphone| microphone.name).collect();
    assert_eq!(found, ["Yeti", "Desk"]);

    let used = async |wanted: &[&str]| {
        let wanted: Vec<_> = wanted.iter().map(ToString::to_string).collect();
        voice.start(1, computer.base(), &wanted, |_| {}).await.unwrap();
        fs::read_to_string(computer.at("used")).unwrap()
    };
    assert_has(&used(&["unplugged", "desk", "usb"]).await, "--device=desk ");
    assert_has(&used(&["unplugged"]).await, "--device=usb ");
    assert_has(&used(&[]).await, "--device=usb ");
}

#[tokio::test]
async fn what_the_computer_plays_is_never_recorded_as_a_microphone() {
    let computer = Computer::ready(HEARS);
    computer.program("pactl", r#"echo '[{"name":"speakers.monitor","description":"Monitor of Speakers"}]'"#);
    assert_eq!(computer.dictate(computer.base()).await.unwrap_err(), "No microphone is connected");
}

#[tokio::test]
async fn microphones_that_cannot_be_listed_are_named_and_the_system_chooses_one() {
    let computer = Computer::ready(HEARS);
    let trouble = async || computer.voice().microphones().await.unwrap_err();
    assert_eq!(trouble().await, "The microphones could not be listed. pactl: it was not found");
    computer.program("pactl", "echo 'Connection refused' >&2; exit 1");
    assert_eq!(trouble().await, "The microphones could not be listed. pactl: Connection refused");
    assert!(computer.dictate(computer.base()).await.is_ok());
}

#[tokio::test]
async fn a_microphone_that_does_not_open_gives_its_place_to_the_next() {
    let computer = Computer::ready(HEARS);
    with_two_microphones(&computer);
    computer.program("parec", &format!("case $1 in --device=desk) echo 'Device busy' >&2; exit 1;; esac; {MICROPHONE}"));
    let voice = computer.voice();
    voice.start(1, computer.base(), &["desk".into()], |_| {}).await.unwrap();
    assert!(voice.finish(1).await.is_ok());
}

#[tokio::test]
async fn a_microphone_test_gives_the_recording_back_and_needs_no_engine() {
    let computer = Computer::new();
    computer.program("parec", MICROPHONE);
    let voice = computer.voice();
    voice.start_test(1, &[]).await.unwrap();
    let wav = voice.finish_test(1).await.unwrap();
    assert_eq!((&wav[..4], &wav[44..49]), (&b"RIFF"[..], &b"loud\n"[..]));

    computer.program("parec", MUTED);
    voice.start_test(2, &[]).await.unwrap();
    assert_has(&voice.finish_test(2).await.unwrap_err(), "Check that it is not muted");
}
