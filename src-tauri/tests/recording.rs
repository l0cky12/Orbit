#![cfg(unix)]
mod stand_in;

use std::{f64::consts::TAU, fs, os::unix::fs::PermissionsExt, path::PathBuf, process::Command, time::Duration};

use orbit_desktop::voice::{Voice, downloads::Catalog};
use serde_json::{Value, from_value, json};
use stand_in::Daemon;
use tempfile::TempDir;
use tokio::time::{sleep, timeout};

const FRAME: usize = 768;
const CAPTIONS: &str = "POST /v1/meetings/bots/pip/call/captions";

fn speech(frames: usize) -> Vec<u8> {
    let sample = |at: usize| (3500.0 * (TAU * at as f64 * 220.0 / 16000.0).sin()) as i16;
    (0..frames * FRAME / 2).flat_map(|at| sample(at).to_le_bytes()).collect()
}

fn silence(frames: usize) -> Vec<u8> {
    vec![0; frames * FRAME]
}

/// The programs of a computer on which a browser plays a call and a music player plays a song.
struct Computer {
    home: TempDir,
    daemon: Daemon,
    voice: Voice,
}

impl Computer {
    async fn new(answer: impl Fn(&str) -> (u16, Value) + Send + Sync + 'static) -> Self {
        let home = tempfile::tempdir().unwrap();
        let place = home.path().to_owned();
        let daemon = Daemon::answering(answer).await;
        let catalog = from_value(json!({ "host": "", "runtimes": {}, "models": {} })).unwrap();
        let voice = Voice::new(place.clone(), catalog, vec![place], daemon.client.clone());
        let computer = Self { home, daemon, voice };
        computer.program(
            "pactl",
            r#"case "$*" in
                *sink-inputs) cat "$0.streams";;
                *sources) echo '[{"name":"mic","description":"Microphone"}]';;
                get-default-source) echo mic;;
                get-default-sink) echo speakers;;
                subscribe) while true; do sleep .05; [ "$0.streams" -nt "$0.seen" ] && touch "$0.seen" && echo "Event 'new' on sink-input #1"; done;;
            esac"#,
        );
        computer.program(
            "parec",
            r#"echo "$*" >> "$0.log"
            case "$*" in
                *--device=mic*) sound=you;;
                *--monitor-stream=7) sound=others;;
                *--monitor-stream=9) sound=later;;
                *) sound=private;;
            esac
            cat "$0.$sound"
            exec sleep 60"#,
        );
        // Tells the speakers apart by the length of what they said.
        computer.program(
            "whisper-cli",
            r#"bytes=$(wc -c)
            if [ "$bytes" -gt 60000 ]; then echo "Private song."
            elif [ "$bytes" -gt 30000 ]; then echo "We agreed on Friday."
            else echo "I will send it."; fi"#,
        );
        computer.streams(7);
        computer.sound("you", &speech(20));
        computer.sound("others", &[silence(4), speech(50), silence(60)].concat());
        computer.sound("later", &[silence(4), speech(50), silence(60)].concat());
        computer.sound("private", &[silence(4), speech(90), silence(60)].concat());
        fs::write(computer.path("model.bin"), b"lmgg").unwrap();
        computer
    }

    fn path(&self, name: &str) -> PathBuf {
        self.home.path().join(name)
    }

    fn program(&self, name: &str, body: &str) {
        fs::write(self.path(name), format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(self.path(name), fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn sound(&self, name: &str, sound: &[u8]) {
        fs::write(self.path(&format!("parec.{name}")), sound).unwrap();
    }

    fn streams(&self, browser: u64) {
        let stream = |index: u64, name: &str| json!({ "index": index, "properties": { "application.name": name } });
        fs::write(self.path("pactl.streams"), json!([stream(3, "Music"), stream(browser, "Browser")]).to_string()).unwrap();
    }

    async fn start(&self, app: Option<&str>) -> Result<Value, String> {
        let engine = json!({ "runtime": "file", "program": "", "path": "model.bin" });
        self.start_with(engine, app).await
    }

    async fn start_with(&self, engine: Value, app: Option<&str>) -> Result<Value, String> {
        let options = json!({ "engine": engine, "microphones": [], "app": app, "useModel": false });
        self.voice.start_recording("pip", from_value(options).unwrap()).await
    }

    fn lines(&self) -> Vec<(String, String)> {
        let reports = self.daemon.asked().into_iter().filter(|(line, _)| line == CAPTIONS);
        let lines = reports.flat_map(|(_, body)| body["captions"].as_array().unwrap().clone());
        lines.map(|line| (line["speaker"].as_str().unwrap().into(), line["text"].as_str().unwrap().into())).collect()
    }

    async fn until(&self, what: &str, check: impl Fn() -> bool) {
        let waiting = async {
            while !check() {
                sleep(Duration::from_millis(20)).await;
            }
        };
        timeout(Duration::from_secs(8), waiting).await.unwrap_or_else(|_| panic!("{what}: {:?}", self.daemon.asked()));
    }
}

fn recording(line: &str) -> (u16, Value) {
    if line.ends_with("/record") { (202, json!({ "active": { "id": "call" } })) } else { (200, json!({})) }
}

fn others() -> (String, String) {
    ("Others".into(), "We agreed on Friday.".into())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_hears_the_chosen_program_and_the_user_but_nothing_else() {
    let computer = Computer::new(recording).await;
    assert_eq!(computer.voice.playing_programs().await.unwrap(), ["Browser", "Music"]);
    assert_eq!(computer.start(Some("Browser")).await.unwrap()["active"]["id"], "call");
    let asked = computer.daemon.asked();
    assert_eq!(asked[0], ("POST /v1/meetings/bots/pip/record".into(), json!({ "consent": true, "app": "Browser", "useModel": false })));
    computer.until("the others", || computer.lines().contains(&others())).await;

    // The user is still speaking when they stop, and their words count.
    assert_eq!(computer.lines(), [others()]);
    assert!(computer.start(Some("Browser")).await.unwrap_err().contains("already recording"));
    assert!(!computer.voice.stop_recording("another").await);
    assert!(computer.voice.stop_recording("call").await);
    assert_eq!(computer.lines(), [others(), ("You".into(), "I will send it.".into())]);
    let last = computer.daemon.asked().pop().unwrap().1;
    assert_eq!((&last["hearsYou"], &last["gap"]), (&json!(true), &json!(false)));
    assert!(!fs::read_to_string(computer.path("parec.log")).unwrap().contains("--monitor-stream=3"));

    computer.start(None).await.unwrap();
    computer.until("the speakers", || fs::read_to_string(computer.path("parec.log")).unwrap().contains("--device=speakers.monitor")).await;
    computer.voice.stop_recording("call").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_follows_the_program_to_a_new_stream() {
    let computer = Computer::new(recording).await;
    computer.streams(8);
    fs::write(computer.path("pactl.streams"), "[]").unwrap();
    computer.start(Some("Browser")).await.unwrap();
    let hears = |expected: bool| computer.daemon.asked().iter().any(|(line, body)| line == CAPTIONS && body["hearsMeeting"] == expected);
    computer.until("no sound yet", || hears(false)).await;
    for (count, stream) in [(1, 7), (2, 9)] {
        computer.streams(stream);
        computer.until("the call", || computer.lines().len() == count).await;
    }
    assert!(hears(true));
    computer.voice.stop_recording("call").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_muted_microphone_closes_while_the_others_stay_on_the_record() {
    let computer = Computer::new(recording).await;
    computer.streams(8);
    computer.start(Some("Browser")).await.unwrap();
    computer.until("the first words", || !computer.lines().is_empty()).await;
    computer.voice.mute_recording("call", true);
    // What the user said before counts. The song has stream 8 here, and stands for the call.
    computer.until("the words before", || computer.lines().iter().any(|(speaker, _)| speaker == "You")).await;
    let opened = || fs::read_to_string(computer.path("parec.log")).unwrap().matches("--device=mic").count();
    assert_eq!(opened(), 1);
    computer.streams(7);
    computer.until("the others", || computer.lines().contains(&others())).await;
    assert_eq!(opened(), 1);
    computer.voice.mute_recording("call", false);
    computer.until("the microphone", || opened() == 2).await;
    computer.voice.stop_recording("call").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_that_ended_in_agentd_ends_here_too() {
    let over =
        |line: &str| if line.ends_with("/captions") { (409, json!({ "error": "This recording is over." })) } else { recording(line) };
    let computer = Computer::new(over).await;
    computer.start(Some("Browser")).await.unwrap();
    computer.until("a report", || computer.daemon.asked().len() == 2).await;
    timeout(Duration::from_secs(5), async {
        while computer.start(Some("Browser")).await.is_err() {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_never_starts_with_a_cloud_model_or_without_agentd() {
    let computer = Computer::new(|_| (409, json!({ "error": "This Bot is already in a meeting. Leave it first." }))).await;
    let cloud = computer.start_with(json!({ "runtime": "cloud", "provider": "openai" }), Some("Browser")).await;
    assert!(cloud.unwrap_err().contains("on this computer"));
    assert!(computer.daemon.asked().is_empty());
    assert!(!computer.path("parec.log").exists());
    assert_eq!(computer.start(Some("Browser")).await.unwrap_err(), "This Bot is already in a meeting. Leave it first.");
    assert!(!computer.start(Some("Browser")).await.unwrap_err().contains("already recording"));
}

/// Uses the sound system and a downloaded speech model of this computer. The speech comes from espeak-ng, and the
/// speakers and the microphone are virtual, so it plays nothing aloud and never opens a real microphone.
/// Set ORBIT_VOICE_MODELS to the voice-models folder and ORBIT_VOICE_MODEL to the id of a model in it.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Linux desktop with PipeWire or PulseAudio and a speech model"]
async fn a_recording_on_this_desktop() {
    struct Module(String);
    impl Module {
        fn load(arguments: &[&str]) -> Self {
            let output = Command::new("pactl").arg("load-module").args(arguments).output().unwrap();
            assert!(output.status.success());
            Self(String::from_utf8(output.stdout).unwrap().trim().into())
        }
    }
    impl Drop for Module {
        fn drop(&mut self) {
            let _ = Command::new("pactl").args(["unload-module", &self.0]).status();
        }
    }

    let folder = tempfile::tempdir().unwrap();
    let _speakers = Module::load(&["module-null-sink", "sink_name=skydocked_test_speakers"]);
    let _voice = Module::load(&["module-null-sink", "sink_name=skydocked_test_voice"]);
    let _microphone =
        Module::load(&["module-remap-source", "master=skydocked_test_voice.monitor", "source_name=skydocked_test_microphone"]);
    let play = |name: &str, device: &str, words: &str| {
        let file = folder.path().join(format!("{name}.wav"));
        assert!(Command::new("espeak-ng").args(["-s", "145", "-w"]).args([file.as_os_str(), words.as_ref()]).status().unwrap().success());
        let device = format!("--device={device}");
        Command::new("paplay").args([&device, &format!("--client-name={name}")]).arg(file).spawn().unwrap()
    };
    let daemon = Daemon::answering(recording).await;
    let search = std::env::split_paths(&std::env::var_os("PATH").unwrap()).collect();
    let voice = Voice::new(std::env::var_os("ORBIT_VOICE_MODELS").unwrap().into(), Catalog::of_the_page(), search, daemon.client.clone());
    let options = json!({
        "engine": { "runtime": "model", "id": std::env::var("ORBIT_VOICE_MODEL").unwrap(), "language": "" },
        "microphones": ["skydocked_test_microphone"], "app": "skydocked-test-call", "useModel": false,
    });
    voice.start_recording("pip", from_value(options).unwrap()).await.unwrap();
    let mut playing = [
        play("skydocked-test-call", "skydocked_test_speakers", "We agreed to release on Thursday. Correction, make that Friday at noon."),
        play("skydocked-test-music", "skydocked_test_speakers", "This is a private song about elephants."),
    ];
    playing.iter_mut().for_each(|sound| drop(sound.wait()));
    let _ = play("skydocked-test-user", "skydocked_test_voice", "I will send the invoice on Monday.").wait();
    voice.stop_recording("call").await;
    let mut lines = std::collections::BTreeMap::new();
    for (_, body) in daemon.asked().into_iter().filter(|(line, _)| line == CAPTIONS) {
        for line in body["captions"].as_array().unwrap() {
            lines.insert(line["id"].as_u64(), format!("{}: {}", line["speaker"].as_str().unwrap(), line["text"].as_str().unwrap()));
        }
    }
    let text = lines.into_values().collect::<Vec<_>>().join("\n");
    println!("{text}");
    let said = |speaker: &str, words: &str| text.lines().any(|line| line.starts_with(speaker) && line.to_lowercase().contains(words));
    assert!(said("Others", "we agreed to release on thursday") && said("Others", "friday") && said("You", "invoice"), "{text}");
    assert!(!text.to_lowercase().contains("elephant"), "{text}");
}
