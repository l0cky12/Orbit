#![cfg(windows)]

use std::sync::Arc;

use skydocked_desktop::{
    agentd::{Client, Link},
    store::Sessions,
    voice::{Check, Engine, Voice, downloads::Catalog},
};
use tokio::sync::watch;

#[tokio::test]
async fn invalid_recognition_settings_are_rejected_before_recording() {
    let home = tempfile::tempdir().unwrap();
    let (_, link) = watch::channel(Link::Connecting);
    let client = Arc::new(Client::new(link, Sessions::open(home.path().join("sessions.json")).unwrap()));
    let voice = Voice::new(home.path().join("models"), Catalog::of_the_page(), vec![], client);
    let missing = Engine::Model { id: "moonshine-tiny".into(), language: String::new() };
    for id in [2, 3] {
        let reason = voice.start_call(id, missing.clone(), &[], |_| panic!("a refused call emitted an event"), |_| {}).await.unwrap_err();
        assert!(reason.contains("not downloaded"), "{reason}");
    }
    for address in
        ["https://api.openai.com/v1/audio/transcriptions", "http://192.168.1.4:8080/", "http://localhost.example.com/", "file:///tmp"]
    {
        let engine = Engine::Server { address: address.into(), model: "small".into() };
        let Check::Missing(reason) = voice.status(&engine).await.engine else { panic!("accepted {address}") };
        assert!(reason.contains("Use an http address on this computer"));
        assert!(voice.start(1, engine, &[], |_| {}).await.unwrap_err().contains("Use an http address on this computer"));
    }
}

#[tokio::test]
#[ignore = "requires a real Windows microphone and records a brief in-memory test"]
async fn windows_captures_and_releases_the_microphone() {
    use std::time::Duration;
    let home = tempfile::tempdir().unwrap();
    let (_, link) = watch::channel(Link::Connecting);
    let client = Arc::new(Client::new(link, Sessions::open(home.path().join("sessions.json")).unwrap()));
    let voice = Voice::new(home.path().join("models"), Catalog::of_the_page(), vec![], client);
    let mics = voice.microphones().await.unwrap();
    assert!(!mics.is_empty());
    println!("Detected {} input devices", mics.len());
    let wanted = [mics[0].id.clone()];
    voice.start_test(1, &wanted).await.unwrap();
    tokio::time::sleep(Duration::from_millis(750)).await;
    let wav = voice.finish_test(1).await.unwrap();
    assert_eq!(&wav[..4], b"RIFF");
    assert_eq!(&wav[22..24], &1u16.to_le_bytes());
    assert_eq!(&wav[24..28], &16000u32.to_le_bytes());
    assert!(wav.len() > 8044);
    let peak = wav[44..].chunks_exact(2).map(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs()).max().unwrap();
    println!("Captured {} mono samples, peak {peak}", (wav.len() - 44) / 2);
    assert_ne!(peak, 0, "Only digital silence was captured. Check the microphone mute switch.");
    drop(wav);
    // No transcription service or outbound connection. Stop the call before speaking.
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/inference", server.local_addr().unwrap());
    let engine = Engine::Server { address, model: "small".into() };
    voice.start_call(2, engine, &wanted, |_| true, |_| {}).await.unwrap();
    voice.mute_call(2, true);
    assert!(voice.start_test(3, &wanted).await.is_err());
    voice.mute_call(2, false);
    voice.stop_call(2).await;
    voice.start_test(4, &wanted).await.unwrap();
    voice.cancel(4);
}

#[test]
#[ignore = "requires SKYDOCKED_TEST_ASR with the pinned runtime and Moonshine Tiny, and SKYDOCKED_TEST_PCM with a 16 kHz mono greeting"]
fn windows_worker_recognizes_two_turns() {
    use std::{
        io::{Read, Write},
        path::PathBuf,
        process::{Command, Stdio},
    };
    let root = PathBuf::from(std::env::var_os("SKYDOCKED_TEST_ASR").unwrap());
    let audio = std::fs::read(std::env::var_os("SKYDOCKED_TEST_PCM").unwrap()).unwrap();
    let models = skydocked_desktop::voice::downloads::Downloads::new(root.clone(), Catalog::of_the_page());
    let args = models.arguments("moonshine-tiny", "").unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_skydocked"))
        .arg("--recognizer-worker")
        // Exercise the same mixed separators as the catalog on Windows.
        .arg(root.join("sherpa-onnx/lib/sherpa-onnx-c-api.dll"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let mut ready = [0];
    stdout.read_exact(&mut ready).unwrap();
    assert_eq!(ready, [1]);
    for _ in 0..2 {
        stdin.write_all(&(audio.len() as u32).to_le_bytes()).unwrap();
        stdin.write_all(&audio).unwrap();
        let mut size = [0; 4];
        stdout.read_exact(&mut size).unwrap();
        let mut text = vec![0; u32::from_le_bytes(size) as usize];
        stdout.read_exact(&mut text).unwrap();
        let words = String::from_utf8(text).unwrap().to_lowercase();
        assert!(words.contains("hello") && words.contains("help"), "{words}");
    }
    drop(stdin);
    assert!(child.wait().unwrap().success());
}
