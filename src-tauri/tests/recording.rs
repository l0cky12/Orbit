#![cfg(unix)]
mod stand_in;

use std::{
    f64::consts::TAU,
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, from_value, json};
use skydocked_desktop::voice::{NewRecording, Surroundings, Voice, downloads::Catalog};
use stand_in::Daemon;
use tempfile::TempDir;
use tokio::time::{sleep, timeout};

const FRAME: usize = 1024;
const FRAME_MS: i64 = 32;
const LINK: &str = "https://meet.google.com/abc-defg-hij";
const CAPTIONS: &str = "POST /v1/meetings/call/captions";

fn speech(frames: usize) -> Vec<u8> {
    let sample = |at: usize| (3500.0 * (TAU * at as f64 * 220.0 / 16000.0).sin()) as i16;
    (0..frames * FRAME / 2).flat_map(|at| sample(at).to_le_bytes()).collect()
}

fn silence(frames: usize) -> Vec<u8> {
    vec![0; frames * FRAME]
}

/// The programs of a computer on which Helium is the default browser and a music player plays a song.
struct Computer {
    home: TempDir,
    daemon: Daemon,
    voice: Voice,
    orders: Arc<Mutex<(u16, Value)>>,
}

impl Computer {
    async fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let place = home.path().to_owned();
        let orders = Arc::new(Mutex::new((200, json!({ "muted": false, "stopping": false }))));
        let given = orders.clone();
        let daemon = Daemon::answering(move |line| if line == CAPTIONS { given.lock().unwrap().clone() } else { (200, json!({})) }).await;
        let catalog = from_value(json!({ "host": "", "runtimes": {}, "models": {} })).unwrap();
        let mut voice = Voice::new(place.clone(), catalog, vec![place.clone()], daemon.client.clone());
        // The tones here are no speech to Silero. The ignored test below uses it.
        voice.ear = || Box::new(|frame| f32::from(frame.iter().any(|byte| *byte != 0)));
        voice.surroundings = Surroundings { processes: place.join("proc"), grace: Duration::from_millis(900) };
        let computer = Self { home, daemon, voice, orders };
        computer.program(
            "pactl",
            r#"case "$*" in
                *sink-inputs) cat "$0.playing";;
                *source-outputs) cat "$0.listening";;
                *sources) cat "$0.microphones";;
                get-default-source) echo mic;;
                subscribe) while true; do sleep .05; for list in playing listening; do
                    [ "$0.$list" -nt "$0.seen" ] && touch "$0.seen" && echo "Event 'new' on sink-input #1"; done; done;;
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
            if [ "$bytes" -gt 80000 ]; then echo "Private song."
            elif [ "$bytes" -gt 40000 ]; then echo "We agreed on Friday."
            else echo "I will send it."; fi"#,
        );
        computer.program("xdg-settings", "echo helium.desktop");
        computer.program("xdg-open", r#"echo "$*" >> "$0.log""#);
        computer.playing(&[(7, "helium")]);
        computer.listening(&["helium"]);
        computer.microphones(json!([{ "name": "mic", "description": "Microphone" }]));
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

    fn write(&self, list: &str, content: &Value) {
        fs::write(self.path("pactl.new"), content.to_string()).unwrap();
        fs::rename(self.path("pactl.new"), self.path(&format!("pactl.{list}"))).unwrap();
    }

    fn playing(&self, streams: &[(u64, &str)]) {
        let stream = |index: u64, properties: Value| json!({ "index": index, "corked": false, "properties": properties });
        let music = stream(3, json!({ "application.name": "Music" }));
        // An app that contains Chromium also has this name.
        let browsers = streams
            .iter()
            .map(|(index, program)| stream(*index, json!({ "application.name": "Chromium", "application.process.binary": program })));
        self.write("playing", &[music].into_iter().chain(browsers).collect());
    }

    /// The programs that use the microphone.
    fn listening(&self, programs: &[&str]) {
        let stream = |program| json!({ "index": 1, "corked": false, "properties": { "application.process.binary": program } });
        self.write("listening", &programs.iter().map(stream).collect());
    }

    fn microphones(&self, list: Value) {
        self.write("microphones", &list);
    }

    /// The connection of a call in the browser, or none.
    fn connect(&self, is_connected: bool) {
        let place = self.path("proc");
        fs::create_dir_all(place.join("net")).unwrap();
        fs::create_dir_all(place.join("41/fd")).unwrap();
        if fs::symlink_metadata(place.join("41/exe")).is_err() {
            symlink("/opt/helium-browser-bin/helium", place.join("41/exe")).unwrap();
            symlink("socket:[777]", place.join("41/fd/5")).unwrap();
            fs::write(place.join("41/cmdline"), "/opt/helium-browser-bin/helium\0--type=utility\0").unwrap();
        }
        let row = |inode: u32, state: &str| {
            format!("  1: 00000000:B5E0 00000000:0000 {state} 00000000:00000000 00:00000000 00000000  1000        0 {inode} 2 0 0\n")
        };
        let rows = format!("  sl  local_address rem_address   st\n{}{}", row(778, "07"), row(777, if is_connected { "07" } else { "01" }));
        fs::write(place.join("net/udp"), rows).unwrap();
    }

    async fn begin(&self, link: Option<&str>) -> Result<(), String> {
        self.begin_with(link, json!({ "runtime": "file", "program": "", "path": "model.bin" })).await
    }

    async fn begin_with(&self, link: Option<&str>, engine: Value) -> Result<(), String> {
        let engine = from_value(engine).unwrap();
        self.voice.begin_recording(NewRecording { id: "call".into(), link: link.map(str::to_owned), engine, microphones: vec![] }).await
    }

    fn order(&self, muted: bool, stopping: bool) {
        *self.orders.lock().unwrap() = (200, json!({ "muted": muted, "stopping": stopping }));
    }

    async fn stop(&self) {
        self.order(false, true);
        self.until("the end", || self.has_finished()).await;
    }

    fn has_finished(&self) -> bool {
        self.daemon.asked().iter().any(|(line, _)| line == "POST /v1/meetings/call/finish")
    }

    fn reports(&self) -> Vec<Value> {
        self.daemon.asked().into_iter().filter(|(line, _)| line == CAPTIONS).map(|(_, body)| body).collect()
    }

    fn captions(&self) -> Vec<Value> {
        self.reports().iter().flat_map(|body| body["captions"].as_array().unwrap().clone()).collect()
    }

    fn lines(&self) -> Vec<(String, String)> {
        let lines = self.captions().into_iter();
        lines.map(|line| (line["speaker"].as_str().unwrap().into(), line["text"].as_str().unwrap().into())).collect()
    }

    fn opened(&self, target: &str) -> usize {
        fs::read_to_string(self.path("parec.log")).unwrap_or_default().matches(target).count()
    }

    async fn until(&self, what: &str, check: impl Fn() -> bool) {
        let waiting = async {
            while !check() {
                sleep(Duration::from_millis(20)).await;
            }
        };
        timeout(Duration::from_secs(40), waiting).await.unwrap_or_else(|_| panic!("{what}: {:?}", self.daemon.asked()));
    }
}

fn others() -> (String, String) {
    ("Others".into(), "We agreed on Friday.".into())
}

fn you() -> (String, String) {
    ("You".into(), "I will send it.".into())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_opens_the_call_and_hears_the_browser_and_the_user_but_nothing_else() {
    let computer = Computer::new().await;
    computer.playing(&[(7, "helium"), (8, "ChatGPT")]);
    computer.begin(Some(LINK)).await.unwrap();
    assert_eq!(fs::read_to_string(computer.path("xdg-open.log")).unwrap().trim(), LINK);
    assert_eq!(computer.daemon.asked()[0], ("POST /v1/meetings/call/begin".into(), json!({ "app": "Helium", "hearsYou": true })));
    computer.until("the others", || computer.lines().contains(&others())).await;

    // A page that was loaded again asks once more, and Skydocked stops every dictation. The recording goes on.
    computer.begin(Some(LINK)).await.unwrap();
    computer.voice.stop();
    assert_eq!(fs::read_to_string(computer.path("xdg-open.log")).unwrap().lines().count(), 1);

    // The user is still speaking when they stop, and their words count.
    assert_eq!(computer.lines(), [others()]);
    computer.stop().await;
    assert_eq!(computer.lines(), [others(), you()]);
    assert_eq!(computer.daemon.asked().pop().unwrap(), ("POST /v1/meetings/call/finish".into(), json!({})));
    let last = computer.reports().pop().unwrap();
    assert_eq!(
        (&last["hearsMeeting"], &last["hearsYou"], &last["gap"], &last["ended"]),
        (&json!(true), &json!(true), &json!(false), &json!(false))
    );
    assert_eq!((computer.opened("--monitor-stream=3"), computer.opened("--monitor-stream=8"), computer.opened("monitor")), (0, 0, 1));
}

#[tokio::test(flavor = "multi_thread")]
async fn agentd_hears_why_nothing_is_recorded() {
    let whisper = |path: &str| json!({ "runtime": "file", "program": "", "path": path });
    for (engine, missing, link, reason, opens) in [
        (json!(null), None, Some(LINK), "no_model", true),
        (json!({ "runtime": "cloud", "provider": "openai" }), None, Some(LINK), "no_model", true),
        (whisper("none.bin"), None, None, "no_model", false),
        (whisper("model.bin"), Some("parec"), Some(LINK), "no_sound_tools", true),
        (whisper("model.bin"), Some("pactl"), Some(LINK), "no_sound_tools", true),
        (whisper("model.bin"), Some("xdg-open"), Some(LINK), "other", false),
        (whisper("model.bin"), None, Some("https://example.com/abc-defg-hij"), "other", false),
    ] {
        let computer = Computer::new().await;
        if let Some(program) = missing {
            fs::remove_file(computer.path(program)).unwrap();
        }
        computer.begin_with(link, engine.clone()).await.unwrap();
        let asked = computer.daemon.asked();
        assert_eq!((asked.len(), asked[0].0.as_str()), (1, "POST /v1/meetings/call/fail"), "{engine} {missing:?}");
        assert_eq!(asked[0].1["reason"], reason, "{engine} {missing:?}");
        assert!(asked[0].1["detail"].is_string());
        assert_eq!(computer.path("xdg-open.log").exists(), opens, "{engine} {missing:?}");
        assert_eq!(computer.opened("monitor"), 0);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_begins_without_a_microphone_and_opens_it_later() {
    let computer = Computer::new().await;
    computer.microphones(json!([]));
    computer.begin(None).await.unwrap();
    assert_eq!(computer.daemon.asked()[0].1, json!({ "app": "Helium", "hearsYou": false }));
    assert!(!computer.path("xdg-open.log").exists());
    computer.until("the others", || computer.lines() == [others()]).await;
    assert_eq!(computer.reports().last().unwrap()["hearsYou"], false);
    computer.sound("you", &[speech(20), silence(60)].concat());
    computer.microphones(json!([{ "name": "mic", "description": "Microphone" }]));
    computer.until("the user", || computer.lines().contains(&you())).await;
    computer.until("the news", || computer.reports().last().unwrap()["hearsYou"] == true).await;
    computer.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_follows_the_browser_to_a_new_stream() {
    let computer = Computer::new().await;
    computer.playing(&[]);
    computer.begin(None).await.unwrap();
    let hears = |expected: bool| computer.reports().iter().any(|body| body["hearsMeeting"] == expected);
    computer.until("no sound yet", || hears(false)).await;
    for (count, stream) in [(1, 7), (2, 9)] {
        computer.playing(&[(stream, "helium")]);
        computer.until("the call", || computer.lines().len() == count).await;
    }
    assert!(hears(true));
    computer.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_in_another_browser_is_recorded_until_the_default_one_joins_a_call() {
    let computer = Computer::new().await;
    computer.sound("private", &[silence(4), speech(20), silence(60)].concat());
    computer.playing(&[(7, "helium"), (8, "firefox")]);
    computer.listening(&["firefox"]);
    computer.begin(None).await.unwrap();
    computer.until("the call in Firefox", || computer.lines().contains(&("Others".into(), "I will send it.".into()))).await;
    assert_eq!(computer.opened("--monitor-stream=7"), 0);
    computer.listening(&["firefox", "helium"]);
    computer.until("the call in Helium", || computer.lines().contains(&others())).await;
    assert_eq!(computer.opened("--monitor-stream=8"), 1);
    computer.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_muted_microphone_closes_while_the_others_stay_on_the_record() {
    let computer = Computer::new().await;
    computer.playing(&[]);
    computer.begin(None).await.unwrap();
    computer.until("a report", || !computer.reports().is_empty()).await;
    computer.order(true, false);
    // What the user said before counts.
    computer.until("the words before", || computer.lines() == [you()]).await;
    assert_eq!(computer.opened("--device=mic"), 1);
    computer.playing(&[(7, "helium")]);
    computer.until("the others", || computer.lines().contains(&others())).await;
    assert_eq!(computer.opened("--device=mic"), 1);
    computer.order(false, false);
    computer.until("the microphone", || computer.opened("--device=mic") == 2).await;
    computer.stop().await;
}

/// The sound arrives as fast as it was spoken, and the model needs longer than the speech.
#[tokio::test(flavor = "multi_thread")]
async fn a_line_tells_when_it_was_said_however_late_its_text_is() {
    let computer = Computer::new().await;
    computer.program("whisper-cli", "wc -c; sleep 1.5");
    computer.microphones(json!([]));
    // A sentence with a short pause inside, and a second one after two seconds.
    let parts = [silence(20), speech(40), silence(20), speech(20), silence(80), speech(40), silence(60)];
    computer.sound("others", &parts.concat());
    // One piece of four frames each 128 ms, by the clock.
    computer.program(
        "parec",
        &format!(
            r#"now() {{ echo $(($(date +%s%N) / 1000000)); }}
            began=$(now); at=0; echo $began > "$0.began"
            while [ $at -lt 70 ]; do
                at=$((at + 1)); wait=$((began + at * 128 - $(now)))
                [ $wait -gt 0 ] && sleep "$(printf 0.%03d $wait)"
                dd if="$0.others" bs={} skip=$((at - 1)) count=1 2>/dev/null
            done
            exec sleep 60"#,
            4 * FRAME
        ),
    );
    computer.begin(None).await.unwrap();
    let began = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64;
    computer.until("three texts", || computer.captions().len() == 3).await;
    let sound = fs::read_to_string(computer.path("parec.began")).unwrap().trim().parse::<i64>().unwrap() - began;
    let captions = computer.captions();
    for (line, id, first, last) in [(0, 1, 20, 60), (1, 1, 20, 100), (2, 2, 180, 220)] {
        let caption = &captions[line];
        assert_eq!(caption["id"], id);
        for (key, frame) in [("start", first), ("end", last)] {
            let off = caption[key].as_i64().unwrap() - (sound + FRAME_MS * frame);
            assert!(off.abs() <= 250, "the {key} of line {line} is {off} ms off: {captions:?}");
        }
    }
    computer.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_tells_when_the_call_has_ended_but_not_while_it_reconnects() {
    let computer = Computer::new().await;
    computer.connect(true);
    computer.microphones(json!([]));
    computer.begin(None).await.unwrap();
    computer.until("the others", || computer.lines() == [others()]).await;
    let ended = || computer.reports().iter().any(|body| body["ended"] == true);

    // Muted: the browser lets go of the microphone, but its call is still connected.
    computer.listening(&[]);
    sleep(Duration::from_millis(1500)).await;
    assert!(!ended());
    // The call drops, and comes back within the time that it has.
    computer.connect(false);
    computer.listening(&["chrome"]);
    sleep(Duration::from_millis(500)).await;
    computer.listening(&["helium"]);
    sleep(Duration::from_millis(1500)).await;
    assert!(!ended());

    // It is over. The browser goes on to play something, and that is no part of the call.
    computer.listening(&[]);
    sleep(Duration::from_millis(300)).await;
    computer.playing(&[(9, "helium")]);
    computer.until("the end of the call", ended).await;
    assert_eq!(computer.reports().last().unwrap()["ended"], true);
    computer.stop().await;
    assert_eq!(computer.opened("--monitor-stream=9"), 1);
    assert_eq!(computer.lines(), [others()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn words_after_the_call_are_dropped_also_when_the_user_stops_it_first() {
    let computer = Computer::new().await;
    computer.connect(true);
    computer.microphones(json!([]));
    computer.begin(None).await.unwrap();
    computer.until("the others", || computer.lines() == [others()]).await;
    computer.connect(false);
    computer.listening(&[]);
    sleep(Duration::from_millis(300)).await;
    computer.playing(&[(9, "helium")]);
    computer.until("the sound after the call", || computer.opened("--monitor-stream=9") == 1).await;
    sleep(Duration::from_millis(500)).await;
    computer.stop().await;
    assert_eq!(computer.lines(), [others()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_that_was_never_joined_does_not_end() {
    let computer = Computer::new().await;
    computer.listening(&["mumble"]);
    computer.begin(Some(LINK)).await.unwrap();
    computer.until("some reports", || computer.reports().len() == 4).await;
    assert!(computer.reports().iter().all(|body| body["ended"] == false));
    computer.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_that_ended_in_agentd_ends_here_too() {
    let computer = Computer::new().await;
    for (count, status) in [(1, 409), (2, 404)] {
        *computer.orders.lock().unwrap() = (status, json!({ "error": "This recording is over." }));
        computer.begin(None).await.unwrap();
        computer.until("a report", || computer.reports().len() == count).await;
        sleep(Duration::from_millis(1500)).await;
        assert_eq!(computer.reports().len(), count);
        assert!(!computer.has_finished());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_ends_with_its_account() {
    let computer = Computer::new().await;
    computer.begin(None).await.unwrap();
    computer.until("a report", || !computer.reports().is_empty()).await;
    computer.voice.end_recording();
    sleep(Duration::from_millis(200)).await;
    let count = computer.reports().len();
    sleep(Duration::from_millis(1500)).await;
    assert_eq!(computer.reports().len(), count);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_report_loses_only_its_own_lines() {
    let computer = Computer::new().await;
    computer.microphones(json!([]));
    *computer.orders.lock().unwrap() = (400, json!({ "error": "A line is too long." }));
    computer.begin(None).await.unwrap();
    computer.until("the refused line", || computer.lines() == [others()]).await;
    let refused = computer.reports().len();
    computer.until("more reports", || computer.reports().len() >= refused + 2).await;
    assert_eq!(computer.lines(), [others()]);
    assert_eq!(computer.reports().last().unwrap()["gap"], true);
    computer.order(false, false);
    computer.playing(&[(9, "helium")]);
    computer.until("the next line", || computer.lines().len() == 2).await;
    computer.stop().await;
    assert_eq!(computer.lines(), [others(), others()]);
}

/// Uses the sound system and a downloaded speech model of this computer. The speech comes from espeak-ng, and the
/// speakers and the microphone are virtual, so it plays nothing aloud and never opens a real microphone.
/// Set SKYDOCKED_VOICE_MODELS to the voice-models folder and SKYDOCKED_VOICE_MODEL to an id from downloads.json, such as parakeet-v3.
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
    let program = folder.path().join("xdg-settings");
    fs::write(&program, "#!/bin/sh\necho helium.desktop\n").unwrap();
    fs::set_permissions(program, fs::Permissions::from_mode(0o755)).unwrap();
    let play = |name: &str, device: &str, words: &str| {
        let file = folder.path().join(format!("{name}.wav"));
        assert!(Command::new("espeak-ng").args(["-s", "145", "-w"]).args([file.as_os_str(), words.as_ref()]).status().unwrap().success());
        let device = format!("--device={device}");
        Command::new("paplay").env("PULSE_PROP", format!("application.process.binary={name}")).arg(&device).arg(file).spawn().unwrap()
    };
    let orders = Arc::new(Mutex::new(false));
    let is_stopping = orders.clone();
    let daemon = Daemon::answering(move |_| (200, json!({ "muted": false, "stopping": *is_stopping.lock().unwrap() }))).await;
    let programs = std::env::var_os("PATH").unwrap();
    let search = [folder.path().to_owned()].into_iter().chain(std::env::split_paths(&programs)).collect();
    let voice =
        Voice::new(std::env::var_os("SKYDOCKED_VOICE_MODELS").unwrap().into(), Catalog::of_the_page(), search, daemon.client.clone());
    let engine = json!({ "runtime": "model", "id": std::env::var("SKYDOCKED_VOICE_MODEL").unwrap(), "language": "" });
    let microphones = vec!["skydocked_test_microphone".into()];
    voice.begin_recording(NewRecording { id: "call".into(), link: None, engine: from_value(engine).unwrap(), microphones }).await.unwrap();
    let mut playing = [
        play("helium", "skydocked_test_speakers", "We agreed to release on Thursday. Correction, make that Friday at noon."),
        play("music", "skydocked_test_speakers", "This is a private song about elephants."),
    ];
    playing.iter_mut().for_each(|sound| drop(sound.wait()));
    let _ = play("user", "skydocked_test_voice", "I will send the invoice on Monday.").wait();
    sleep(Duration::from_secs(2)).await;
    *orders.lock().unwrap() = true;
    timeout(Duration::from_secs(60), async {
        while !daemon.asked().iter().any(|(line, _)| line.ends_with("/finish")) {
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let mut lines = std::collections::BTreeMap::new();
    for (_, body) in daemon.asked().into_iter().filter(|(line, _)| line == CAPTIONS) {
        for line in body["captions"].as_array().unwrap() {
            lines.insert(
                line["id"].as_u64(),
                format!("{} {}-{}: {}", line["speaker"].as_str().unwrap(), line["start"], line["end"], line["text"].as_str().unwrap()),
            );
        }
    }
    let text = lines.into_values().collect::<Vec<_>>().join("\n");
    println!("{text}");
    let said = |speaker: &str, words: &str| text.lines().any(|line| line.starts_with(speaker) && line.to_lowercase().contains(words));
    assert!(said("Others", "we agreed to release on thursday") && said("Others", "friday") && said("You", "invoice"), "{text}");
    assert!(!text.to_lowercase().contains("elephant"), "{text}");
}
