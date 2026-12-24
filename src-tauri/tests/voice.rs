use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use orbit_desktop::voice::{Check, Engine, Model, Size, Voice};
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::oneshot,
    time::sleep,
};

/// Gives a second of a loud sound, then waits like a recorder with an open microphone.
const MICROPHONE: &str = "yes loud | head -c 32000; exec sleep 30";
const MUTED: &str = "head -c 32000 /dev/zero; exec sleep 30";
const HEARS: &str = "printf '\\n Plan the launch week.\\n [BLANK_AUDIO]\\n And invite the team.'";

/// A computer that has only the programs and the models that a test puts there.
struct Computer {
    home: TempDir,
}

impl Computer {
    fn new() -> Self {
        Self { home: tempfile::tempdir().unwrap() }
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
        fs::write(self.at(name), b"lmgg and the weights").unwrap();
        text(&self.at(name))
    }

    fn voice(&self) -> Voice {
        Voice::new(self.home.path().to_owned(), vec![self.home.path().to_owned()])
    }

    async fn dictate(&self, engine: Engine) -> Result<String, String> {
        let voice = self.voice();
        voice.start(1, engine).await?;
        voice.finish(1).await
    }

    fn is_running(&self, name: &str) -> bool {
        let Ok(id) = fs::read_to_string(self.at(name)) else { return false };
        fs::read_to_string(format!("/proc/{}/stat", id.trim())).is_ok_and(|stat| !stat.contains(") Z "))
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

fn base() -> Engine {
    whisper("", Model::Size(Size::Base))
}

fn whisper(program: &str, model: Model) -> Engine {
    Engine::Whisper { program: program.into(), model }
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
async fn an_empty_computer_says_what_to_install() {
    let status = Computer::new().voice().status(&base()).await;
    assert_has(&missing(status.runtime), "Install whisper.cpp");
    assert_has(&missing(status.model.unwrap()), "ggml-base.bin");
    assert_has(&missing(status.microphone), "Install parec, pw-record or arecord");
    assert_eq!(status.installed, []);
}

#[tokio::test]
async fn a_ready_computer_says_what_it_uses() {
    let computer = Computer::ready(HEARS);
    let status = computer.voice().status(&base()).await;
    assert_eq!(status.runtime, Check::Ready(text(&computer.at("whisper-cli"))));
    assert_eq!(status.model, Some(Check::Ready(text(&computer.at("ggml-base.bin")))));
    assert_eq!(status.microphone, Check::Ready("Records with parec".into()));
    assert_eq!(status.installed, [Size::Base]);
}

#[tokio::test]
async fn custom_paths_must_be_full_and_of_the_right_kind() {
    let computer = Computer::ready(HEARS);
    let checks = async |program: &str, model: &str| {
        let status = computer.voice().status(&whisper(program, Model::File(model.into()))).await;
        (status.runtime, status.model.unwrap())
    };
    let program = computer.program("my-whisper", HEARS);
    let model = computer.model("mine.bin");
    assert_eq!(checks(&program, &model).await, (Check::Ready(program.clone()), Check::Ready(model.clone())));

    let (runtime, picked) = checks("my-whisper", "").await;
    assert_has(&missing(runtime), "not a full path");
    assert_has(&missing(picked), "Enter the full path");

    fs::write(&model, "<html>").unwrap();
    let (runtime, picked) = checks(&model, &model).await;
    assert_has(&missing(runtime), "not a program that can run");
    assert_has(&missing(picked), "not a whisper.cpp model");
}

#[tokio::test]
async fn whisper_gets_a_wav_of_the_recording_and_gives_only_the_words() {
    let computer = Computer::new();
    computer.program("parec", MICROPHONE);
    computer.model("ggml-base.bin");
    let keep = format!("echo \"$@\" > {0}/arguments; cat /dev/stdin > {0}/heard.wav; {HEARS}", text(computer.home.path()));
    computer.program("whisper-cli", &keep);

    assert_eq!(computer.dictate(base()).await.unwrap(), "Plan the launch week. And invite the team.");
    let arguments = fs::read_to_string(computer.at("arguments")).unwrap();
    assert_eq!(arguments.trim(), format!("-m {} -f /dev/stdin -nt -np -l auto", text(&computer.at("ggml-base.bin"))));
    let wav = fs::read(computer.at("heard.wav")).unwrap();
    assert_eq!((&wav[..4], &wav[8..16], &wav[36..40]), (&b"RIFF"[..], &b"WAVEfmt "[..], &b"data"[..]));
    assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize, wav.len() - 44);
    assert_eq!(&wav[44..49], b"loud\n");
}

#[tokio::test]
async fn nothing_starts_without_a_runtime_or_a_model() {
    let computer = Computer::new();
    computer.program("parec", &format!("echo $$ > {}", text(&computer.at("recorder"))));
    assert_has(&computer.dictate(base()).await.unwrap_err(), "whisper-cli was not found");
    computer.program("whisper-cli", HEARS);
    assert_has(&computer.dictate(base()).await.unwrap_err(), "No model at");
    assert!(!computer.at("recorder").exists(), "the microphone opened");
}

#[tokio::test]
async fn a_recorder_that_fails_gives_its_place_to_the_next() {
    let computer = Computer::ready(HEARS);
    computer.program("parec", "echo 'Connection refused' >&2; exit 1");
    let trouble = computer.dictate(base()).await.unwrap_err();
    assert_eq!(trouble, "The microphone could not be opened. parec: Connection refused");

    computer.program("arecord", MICROPHONE);
    assert_eq!(computer.dictate(base()).await.unwrap(), "Plan the launch week. And invite the team.");
}

#[tokio::test]
async fn silence_and_a_recording_without_words_are_named() {
    let computer = Computer::ready("echo '[BLANK_AUDIO]'; echo '(wind blowing)'");
    assert_eq!(computer.dictate(base()).await.unwrap_err(), "No words were heard");
    computer.program("parec", MUTED);
    assert_has(&computer.dictate(base()).await.unwrap_err(), "Check that it is not muted");
}

#[tokio::test]
async fn a_failed_transcription_says_why_and_the_next_one_works() {
    let computer = Computer::ready("echo 'error: out of memory' >&2; exit 3");
    assert_eq!(computer.dictate(base()).await.unwrap_err(), "The transcription failed. error: out of memory");
    computer.program("whisper-cli", "kill -SEGV $$");
    assert_has(&computer.dictate(base()).await.unwrap_err(), "signal: 11");
    computer.program("whisper-cli", HEARS);
    assert!(computer.dictate(base()).await.is_ok());
}

#[tokio::test]
async fn stop_closes_the_microphone_of_any_dictation() {
    let computer = Computer::new();
    computer.model("ggml-base.bin");
    computer.program("parec", &format!("echo $$ > {}; {MICROPHONE}", text(&computer.at("recorder"))));
    computer.program("whisper-cli", HEARS);
    let voice = computer.voice();

    voice.start(7, base()).await.unwrap();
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

    voice.start(1, base()).await.unwrap();
    computer.wait_until_running("recorder", true).await;
    voice.cancel(2);
    assert!(computer.is_running("recorder"), "the id of another dictation ended this one");
    voice.cancel(1);
    computer.wait_until_running("recorder", false).await;
    assert!(voice.finish(1).await.is_err());

    voice.start(2, base()).await.unwrap();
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
async fn a_new_dictation_takes_the_place_of_the_old_one() {
    let computer = Computer::ready(HEARS);
    let voice = computer.voice();
    voice.start(1, base()).await.unwrap();
    voice.start(2, base()).await.unwrap();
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
    assert_eq!((status.runtime, status.model), (Check::Ready(address.clone()), None));

    assert_eq!(computer.dictate(server(&address)).await.unwrap(), "Call the printer.");
    let request = String::from_utf8_lossy(&request.await.unwrap()).into_owned();
    assert!(request.starts_with("POST /v1/audio/transcriptions "), "{request:.80}");
    assert_has(&request, "name=\"file\"; filename=\"dictation.wav\"");
    assert_has(&request, "name=\"model\"\r\n\r\nsmall\r\n");
}

#[tokio::test]
async fn a_server_failure_is_shown() {
    let computer = Computer::new();
    computer.program("parec", MICROPHONE);
    let (address, _request) = speech_server("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\nno such model").await;
    assert_eq!(computer.dictate(server(&address)).await.unwrap_err(), "The speech server answered 404 Not Found. no such model");
    assert_has(&computer.dictate(server(&address)).await.unwrap_err(), "No speech server answers at");
}

#[tokio::test]
async fn recordings_never_leave_the_computer() {
    let voice = Computer::new().voice();
    for address in
        ["https://api.openai.com/v1/audio/transcriptions", "http://192.168.1.4:8080/", "http://localhost.example.com/", "file:///tmp"]
    {
        assert_has(&missing(voice.status(&server(address)).await.runtime), "Orbit never sends recordings elsewhere");
        assert_has(&voice.start(1, server(address)).await.unwrap_err(), "Orbit never sends recordings elsewhere");
    }
}
