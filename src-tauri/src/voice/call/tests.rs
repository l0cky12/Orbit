use std::os::unix::fs::PermissionsExt;
use std::{fs, path::PathBuf, process::Command, sync::Arc, time::Duration};

use serde_json::json;
use tempfile::TempDir;
use tokio::{
    fs::File,
    io::AsyncWriteExt,
    sync::{mpsc, watch},
    time::{sleep, timeout},
};

use super::{
    speech::{CLOSE_FRAMES, EARLY_FRAMES, Frame, PAUSE_FRAMES, TAIL_FRAMES},
    *,
};
use crate::{
    agentd::{Client, Link},
    store::Sessions,
    voice::downloads::Catalog,
};

const LIMIT: Duration = Duration::from_secs(4);
const GAP: Duration = Duration::from_millis(120);
const RECORDER: &str = "head -c 1024 /dev/zero; exec cat \"$0.pcm\"";
const TEXT: &str = "two words";

struct Computer {
    home: TempDir,
    voice: Voice,
}

impl Computer {
    fn new(transcriber: &str) -> Self {
        let home = tempfile::tempdir().unwrap();
        let path = home.path();
        let (_, startup) = watch::channel(Link::Connecting);
        let client = Arc::new(Client::new(startup, Sessions::open(path.join("sessions.json")).unwrap()));
        let catalog: Catalog = serde_json::from_value(json!({"host":"","runtimes":{},"models":{}})).unwrap();
        let mut voice = Voice::new(path.to_owned(), catalog, vec![path.to_owned()], client);
        // These tests count frames, so their voice is a tone. The sounds of real voices are tested with the detector.
        voice.ear = || Box::new(|frame| f32::from(rms(frame) > 0.02 && !is_hiss(frame)));
        let computer = Self { home, voice };
        computer.program("parec", RECORDER);
        computer.program("whisper-cli", transcriber);
        fs::write(computer.path("model.bin"), b"lmgg").unwrap();
        assert!(Command::new("mkfifo").arg(computer.path("parec.pcm")).status().unwrap().success());
        computer
    }

    fn path(&self, name: &str) -> PathBuf {
        self.home.path().join(name)
    }

    fn program(&self, name: &str, body: &str) {
        let path = self.path(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn engine(&self) -> Engine {
        Engine::File { program: String::new(), path: "model.bin".into() }
    }

    async fn call(&self) -> (File, mpsc::UnboundedReceiver<CallEvent>) {
        let (send, receive) = mpsc::unbounded_channel();
        let filtered = self.voice.start_call(17, self.engine(), &[], move |event| send.send(event).is_ok(), |_| {}).await.unwrap();
        assert!(!filtered);
        let pcm = timeout(LIMIT, File::options().write(true).open(self.path("parec.pcm"))).await.unwrap().unwrap();
        (pcm, receive)
    }

    async fn wait_for_file(&self, name: &str) {
        timeout(LIMIT, async {
            while !self.path(name).exists() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
}

fn is_hiss(frame: &Frame) -> bool {
    let samples = frame.as_chunks::<2>().0;
    samples.windows(2).all(|pair| i16::from_le_bytes(pair[0]) == -i16::from_le_bytes(pair[1]))
}

fn voice_frames(frames: usize) -> Vec<u8> {
    (0..frames * FRAME_BYTES / 2)
        .flat_map(|sample| {
            let sample = (3500.0 * (std::f64::consts::TAU * sample as f64 * 220.0 / 16000.0).sin()) as i16;
            sample.to_le_bytes()
        })
        .collect()
}

async fn write(pcm: &mut File, sound: &[u8]) {
    pcm.write_all(sound).await.unwrap();
    pcm.flush().await.unwrap();
}

async fn next(events: &mut mpsc::UnboundedReceiver<CallEvent>) -> CallEvent {
    timeout(LIMIT, events.recv()).await.unwrap().unwrap()
}

async fn quiet(events: &mut mpsc::UnboundedReceiver<CallEvent>) {
    assert!(timeout(GAP, events.recv()).await.is_err());
}

fn transcript() -> CallEvent {
    CallEvent::Transcript { text: TEXT.into(), goes_on: false }
}

#[tokio::test]
async fn speech_interrupts_while_recognition_is_busy_and_results_stay_ordered() {
    let computer = Computer::new(
        r#"if [ ! -f "$0.started" ]; then
            [ "$(head -c 4)" = RIFF ] || exit 1
            touch "$0.started"
            while [ ! -f "$0.release" ]; do sleep .01; done
            echo "first words"
        else
            echo "two words"
        fi"#,
    );
    let (mut pcm, mut events) = computer.call().await;
    let hiss: Vec<_> = [500_i16.to_le_bytes(), (-500_i16).to_le_bytes()].concat().repeat(FRAME_BYTES * 8 / 4);
    write(&mut pcm, &hiss).await;
    write(&mut pcm, &voice_frames(1)).await;
    quiet(&mut events).await;
    // Split a frame across reads, including a partial sample.
    let utterance = voice_frames(9);
    write(&mut pcm, &utterance[..5]).await;
    write(&mut pcm, &utterance[5..]).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    write(&mut pcm, &vec![0; FRAME_BYTES * (EARLY_FRAMES - 1)]).await;
    quiet(&mut events).await;
    assert!(!computer.path("whisper-cli.started").exists());
    write(&mut pcm, &[0; FRAME_BYTES]).await;
    computer.wait_for_file("whisper-cli.started").await;
    write(&mut pcm, &vec![0; FRAME_BYTES * (PAUSE_FRAMES - EARLY_FRAMES)]).await;

    write(&mut pcm, &utterance).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    write(&mut pcm, &vec![0; FRAME_BYTES * 24]).await;
    fs::write(computer.path("whisper-cli.release"), []).unwrap();
    assert_eq!(next(&mut events).await, CallEvent::Transcript { text: "first words".into(), goes_on: false });
    assert_eq!(next(&mut events).await, CallEvent::Transcript { text: TEXT.into(), goes_on: true });
    computer.voice.stop_call(17).await;
    assert_eq!(events.recv().await, None);
}

#[tokio::test]
async fn an_early_text_waits_for_the_end_of_the_sentence_and_is_dropped_when_speech_goes_on() {
    let computer = Computer::new(r#"echo run >> "$0.runs"; printf '%s bytes\n' "$(wc -c)""#);
    let (mut pcm, mut events) = computer.call().await;
    write(&mut pcm, &voice_frames(10)).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    write(&mut pcm, &vec![0; FRAME_BYTES * (PAUSE_FRAMES - 1)]).await;
    computer.wait_for_file("whisper-cli.runs").await;
    quiet(&mut events).await;
    write(&mut pcm, &voice_frames(10)).await;
    write(&mut pcm, &vec![0; FRAME_BYTES * PAUSE_FRAMES]).await;
    // The frame that the recorder opens with, both parts, the pause between them, the quiet frames of the tail and the header.
    let bytes = FRAME_BYTES * (1 + 10 + (PAUSE_FRAMES - 1) + 10 + TAIL_FRAMES) + 44;
    assert_eq!(next(&mut events).await, CallEvent::Transcript { text: format!("{bytes} bytes"), goes_on: false });
    quiet(&mut events).await;
    assert_eq!(fs::read_to_string(computer.path("whisper-cli.runs")).unwrap().lines().count(), 2);
    computer.voice.stop_call(17).await;
}

#[tokio::test]
async fn a_sentence_that_goes_on_after_its_text_is_recognized_again_as_a_whole() {
    let computer = Computer::new(r#"printf '%s bytes\n' "$(wc -c)""#);
    let (mut pcm, mut events) = computer.call().await;
    let heard =
        |frames: usize, goes_on| CallEvent::Transcript { text: format!("{} bytes", FRAME_BYTES * (frames + TAIL_FRAMES) + 44), goes_on };
    let gap = PAUSE_FRAMES + 5;
    write(&mut pcm, &voice_frames(10)).await;
    write(&mut pcm, &vec![0; FRAME_BYTES * gap]).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    // The recorder opens with one quiet frame.
    assert_eq!(next(&mut events).await, heard(1 + 10, false));
    write(&mut pcm, &voice_frames(10)).await;
    write(&mut pcm, &vec![0; FRAME_BYTES * (PAUSE_FRAMES + CLOSE_FRAMES)]).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    assert_eq!(next(&mut events).await, heard(1 + 10 + gap + 10, true));
    write(&mut pcm, &voice_frames(10)).await;
    write(&mut pcm, &vec![0; FRAME_BYTES * PAUSE_FRAMES]).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    // The recording before a new sentence holds up to ten earlier frames, two of them voiced.
    assert_eq!(next(&mut events).await, heard(8 + 10, false));
    computer.voice.stop_call(17).await;
}

#[tokio::test]
async fn mute_discards_audio_and_the_in_flight_transcription() {
    let computer = Computer::new(
        r#"if [ ! -f "$0.started" ]; then
            printf '%s' "$$" > "$0.pid"; mv "$0.pid" "$0.started"
            exec sleep 60
        fi
        echo "two words""#,
    );
    let (mut pcm, mut events) = computer.call().await;
    let utterance = voice_frames(8);
    let pause = vec![0; FRAME_BYTES * 24];
    write(&mut pcm, &utterance).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    write(&mut pcm, &pause).await;
    computer.wait_for_file("whisper-cli.started").await;
    let process = fs::read_to_string(computer.path("whisper-cli.started")).unwrap();

    computer.voice.mute_call(17, true);
    write(&mut pcm, &utterance).await;
    write(&mut pcm, &pause).await;
    quiet(&mut events).await;
    timeout(LIMIT, async {
        while fs::read_to_string(format!("/proc/{process}/stat")).is_ok_and(|stat| !stat.contains(") Z ")) {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    computer.voice.mute_call(17, false);
    write(&mut pcm, &utterance).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    write(&mut pcm, &pause).await;
    assert_eq!(next(&mut events).await, transcript());
    computer.voice.stop_call(17).await;
}

#[tokio::test]
async fn the_window_gets_the_loudness_of_the_microphone_until_it_is_muted() {
    let computer = Computer::new("echo 'two words'");
    let (send, mut levels) = mpsc::unbounded_channel();
    let show = move |level| send.send(level).unwrap();
    computer.voice.start_call(17, computer.engine(), &[], |_| true, show).await.unwrap();
    let mut pcm = timeout(LIMIT, File::options().write(true).open(computer.path("parec.pcm"))).await.unwrap().unwrap();
    // The recorder opens with one quiet frame, so the first pair is half silence and the second one is all voice.
    write(&mut pcm, &voice_frames(3)).await;
    for _ in 0..2 {
        let level = timeout(LIMIT, levels.recv()).await.unwrap().unwrap();
        assert!((level - 3500.0 / 32768.0 / 2_f32.sqrt()).abs() < 0.002, "{level}");
    }
    write(&mut pcm, &[0; FRAME_BYTES * 2]).await;
    assert_eq!(timeout(LIMIT, levels.recv()).await.unwrap(), Some(0.0));
    computer.voice.mute_call(17, true);
    write(&mut pcm, &voice_frames(4)).await;
    assert!(timeout(GAP, levels.recv()).await.is_err());
    computer.voice.stop_call(17).await;
    assert_eq!(levels.recv().await, None);
}

#[tokio::test]
async fn false_onset_and_empty_recognition_keep_the_call_open() {
    let computer = Computer::new("echo '[BLANK_AUDIO]'");
    let (mut pcm, mut events) = computer.call().await;
    let pause = vec![0; FRAME_BYTES * 24];
    for frames in [2, 8] {
        write(&mut pcm, &voice_frames(frames)).await;
        assert_eq!(next(&mut events).await, CallEvent::Speech);
        write(&mut pcm, &pause).await;
        assert_eq!(next(&mut events).await, CallEvent::Silence);
    }
    drop(pcm);
    assert!(matches!(next(&mut events).await, CallEvent::Error { message } if message.contains("microphone stopped")));
    assert_eq!(events.recv().await, None);
}

#[tokio::test]
async fn the_call_lease_covers_dictation_tests_and_restart() {
    let computer = Computer::new("echo 'two words'");
    computer.voice.start_test(17, &[]).await.unwrap();
    let refused = computer.voice.start_call(17, computer.engine(), &[], |_| true, |_| {}).await.unwrap_err();
    assert!(refused.contains("already in use"));
    computer.voice.cancel(17);

    let (pcm, mut events) = computer.call().await;
    assert!(computer.voice.start(17, computer.engine(), &[], |_| {}).await.is_err());
    assert!(computer.voice.start_test(17, &[]).await.is_err());
    computer.voice.cancel(17);
    computer.voice.stop_call(18).await;
    quiet(&mut events).await;
    computer.voice.stop_call(17).await;
    assert_eq!(events.recv().await, None);
    drop(pcm);
    computer.voice.start(17, computer.engine(), &[], |_| {}).await.unwrap();
    computer.voice.cancel(17);
}

#[tokio::test]
async fn recorder_permission_failure_rejects_start_and_releases_the_lease() {
    let computer = Computer::new("echo 'two words'");
    computer.program("parec", "echo 'Permission denied' >&2; exit 1");
    let refused = computer.voice.start_call(17, computer.engine(), &[], |_| true, |_| {}).await.unwrap_err();
    assert!(refused.contains("Permission denied"));
    computer.program("parec", RECORDER);
    let (_pcm, _) = computer.call().await;
    computer.voice.stop_call(17).await;
}

#[tokio::test]
async fn stop_while_the_recorder_is_opening_cancels_start() {
    let computer = Computer::new("echo 'two words'");
    computer.program("parec", "touch \"$0.starting\"; exec sleep 60");
    let start = computer.voice.start_call(17, computer.engine(), &[], |_| panic!("a cancelled call sent an event"), |_| {});
    let stop = async {
        computer.wait_for_file("parec.starting").await;
        computer.voice.stop_call(17).await;
    };
    let (result, ()) = timeout(LIMIT, async { tokio::join!(start, stop) }).await.unwrap();
    assert!(result.unwrap_err().contains("already ended"));
    computer.program("parec", RECORDER);
    let (_pcm, _) = computer.call().await;
    computer.voice.stop_call(17).await;
}

#[tokio::test]
async fn continuous_speech_ends_at_the_duration_limit_and_listening_continues() {
    let computer = Computer::new(r#"printf '%s bytes\n' "$(wc -c)""#);
    let (mut pcm, mut events) = computer.call().await;
    let utterance = voice_frames(752);
    write(&mut pcm, &utterance).await;
    assert_eq!(next(&mut events).await, CallEvent::Speech);
    let mut heard = [next(&mut events).await, next(&mut events).await];
    if heard[0] == CallEvent::Speech {
        heard.swap(0, 1);
    }
    assert_eq!(heard, [CallEvent::Transcript { text: "768044 bytes".into(), goes_on: false }, CallEvent::Speech]);
    computer.voice.stop_call(17).await;
}
