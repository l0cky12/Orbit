use std::{env, fs, path::PathBuf, process::Command};

use skydocked_desktop::kokoro::{Kokoro, Pack};

fn executable() -> PathBuf {
    env!("CARGO_BIN_EXE_skydocked").into()
}

#[tokio::test]
async fn cancelled_install_leaves_no_files_and_missing_model_refuses_synthesis() {
    let data = tempfile::tempdir().unwrap();
    let kokoro = Kokoro::new(data.path().join("kokoro-heart"), executable());
    let kokoro = kokoro.pack(Pack::Kokoro);
    assert!(!kokoro.installed());
    assert!(kokoro.speak("Stay local.", Some("kristin"), None).await.unwrap_err().contains("different pack"));
    for speed in [0.69, 1.51, f32::NAN] {
        assert!(kokoro.speak("Stay local.", None, Some(speed)).await.unwrap_err().contains("speed"));
    }
    let unavailable = "Offline voices require Linux x64, Linux ARM64 or Windows x64.";
    let reason = kokoro.speak("Stay local.", None, None).await.unwrap_err();
    let supported =
        cfg!(any(all(windows, target_arch = "x86_64"), all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64"))));
    if supported {
        assert!(reason.contains("Install Kokoro"));
    } else {
        assert_eq!(reason, unavailable);
    }
    assert!(kokoro.speak("   ", None, None).await.unwrap_err().contains("valid text"));
    assert!(kokoro.speak("zero\0byte", None, None).await.unwrap_err().contains("valid text"));

    let interrupted = data.path().join(".kokoro-download-old");
    fs::create_dir(&interrupted).unwrap();
    fs::write(interrupted.join("model.tar.bz2"), "half a download").unwrap();
    let mut started = false;
    let result = kokoro
        .install(|progress| {
            started = true;
            assert_eq!(progress.done, 0);
            assert!(progress.total > 0);
            assert!(!interrupted.exists());
            kokoro.cancel();
        })
        .await;
    assert_eq!(started, supported);
    if started {
        assert!(result.unwrap_err().contains("cancelled"));
    } else {
        assert_eq!(result.unwrap_err(), unavailable);
        fs::remove_dir_all(&interrupted).unwrap();
    }
    assert!(!kokoro.installed());
    assert!(data.path().read_dir().unwrap().next().is_none());
}

#[tokio::test]
async fn removing_kokoro_never_follows_a_link_outside_the_installation() {
    let data = tempfile::tempdir().unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let other_files = elsewhere.path().join("keep");
    fs::write(&other_files, "another voice").unwrap();
    let folder = data.path().join("kokoro");
    #[cfg(unix)]
    std::os::unix::fs::symlink(elsewhere.path(), &folder).unwrap();
    #[cfg(windows)]
    {
        let linked = Command::new("node")
            .args(["-e", "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')"])
            .arg(elsewhere.path())
            .arg(&folder)
            .status()
            .unwrap();
        assert!(linked.success());
    }
    assert!(fs::symlink_metadata(&folder).unwrap().is_symlink());
    assert_eq!(fs::read_to_string(folder.join("keep")).unwrap(), "another voice");
    let kokoro = Kokoro::new(data.path().join("kokoro-heart"), executable());
    let kokoro = kokoro.pack(Pack::Kokoro);
    assert!(!kokoro.installed());
    kokoro.remove().await.unwrap();
    kokoro.remove().await.unwrap();
    assert!(fs::symlink_metadata(folder).is_err());
    assert_eq!(fs::read_to_string(other_files).unwrap(), "another voice");
}

#[tokio::test]
#[ignore = "downloads approximately 360 MB of pinned release assets"]
async fn downloads_and_speaks_with_the_real_kokoro_heart() {
    let data = tempfile::tempdir().unwrap();
    let folder = data.path().join("kokoro");
    let kokoro = Kokoro::new(data.path().join("kokoro-heart"), executable());
    let kokoro = kokoro.pack(Pack::Kokoro);

    let mut received = 0;
    let result = kokoro
        .install(|step| {
            received = step.done;
            if received > 0 {
                kokoro.cancel();
            }
        })
        .await;
    assert!(received > 0, "{result:?}");
    assert!(result.unwrap_err().contains("cancelled"));
    assert!(data.path().read_dir().unwrap().next().is_none());

    let mut progress = Vec::new();
    kokoro.install(|step| progress.push(step)).await.unwrap();
    assert!(kokoro.installed());
    assert_eq!(progress.first().unwrap().done, 0);
    let last = progress.last().unwrap();
    assert!(last.total > 0);
    assert_eq!(last.done, last.total);
    assert!(progress.windows(2).all(|steps| steps[0].done < steps[1].done && steps[0].total == steps[1].total));
    assert!(!folder.join("model.tar.bz2").exists());
    assert!(!folder.join("runtime.tar.bz2").exists());
    kokoro.install(|_| panic!("the complete installation downloaded again")).await.unwrap();

    let cold = kokoro.speak("Skydocked can pronounce flinderwock and read things aloud.", None, None).await.unwrap();
    let warm = kokoro.speak("Heart is speaking this second sentence locally.", None, None).await.unwrap();
    assert_pcm(&cold);
    assert_pcm(&warm);
    exercise_voices(
        kokoro,
        &[
            "af_heart",
            "af_alloy",
            "af_aoede",
            "af_bella",
            "af_jessica",
            "af_kore",
            "af_nicole",
            "af_nova",
            "af_river",
            "af_sarah",
            "af_sky",
            "am_adam",
            "am_echo",
            "am_eric",
            "am_fenrir",
            "am_liam",
            "am_michael",
            "am_onyx",
            "am_puck",
            "bf_alice",
            "bf_emma",
            "bf_isabella",
            "bf_lily",
            "bm_daniel",
            "bm_george",
            "bm_lewis",
        ],
    )
    .await;
    assert_ne!(cold, warm);
    println!("Downloaded {} bytes. Synthesized {} and {} PCM samples.", last.total, cold.len() / 2, warm.len() / 2);
    kokoro.remove().await.unwrap();
    assert!(!kokoro.installed());
    assert!(kokoro.speak("This model was removed.", None, None).await.unwrap_err().contains("Install Kokoro"));
    assert!(data.path().read_dir().unwrap().next().is_none());
}

fn assert_pcm(bytes: &[u8]) {
    assert_eq!(bytes.len() % 2, 0);
    assert!((24_000..480_000).contains(&bytes.len()), "PCM length {}", bytes.len());
    let samples = bytes.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]]));
    assert!(samples.clone().any(|sample| sample > 512));
    assert!(samples.clone().any(|sample| sample < -512));
}

/// The longest quiet stretch between two sounds, in milliseconds.
fn longest_pause(pcm: &[u8], rate: usize) -> usize {
    let samples: Vec<_> = pcm.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]]).unsigned_abs()).collect();
    let loud: Vec<_> = samples.chunks(rate / 100).enumerate().filter(|(_, block)| block.iter().any(|&sample| sample > 327)).collect();
    loud.windows(2).map(|pair| (pair[1].0 - pair[0].0 - 1) * 10).max().unwrap()
}

async fn exercise_voices(installation: &skydocked_desktop::kokoro::Installation, voices: &[&str]) {
    let text = "The library opens at nine. I can bring your book on the way.";
    let mut previous = Vec::new();
    for &voice in voices {
        let slow = installation.speak(text, Some(voice), Some(0.7)).await.unwrap();
        let fast = installation.speak(text, Some(voice), Some(1.5)).await.unwrap();
        assert_pcm(&slow);
        assert_pcm(&fast);
        assert!(slow.len() > fast.len(), "{voice}: {} vs {} bytes", slow.len(), fast.len());
        assert!(!previous.contains(&fast), "{voice} produced identical speech to another speaker");
        previous.push(fast);
        if voice != "kristin" {
            let pause = longest_pause(&installation.speak(text, Some(voice), None).await.unwrap(), 24_000);
            assert!((300..900).contains(&pause), "{voice} pauses {pause} ms between sentences");
        }
        println!("{voice}: {} slow and {} fast PCM samples", slow.len() / 2, previous.last().unwrap().len() / 2);
    }
}

#[tokio::test]
#[ignore = "downloads approximately 77 MB of pinned release assets"]
async fn downloads_and_speaks_with_the_real_piper() {
    let data = tempfile::tempdir().unwrap();
    let manager = Kokoro::new(data.path().join("kokoro-heart"), executable());
    let piper = manager.pack(Pack::Piper);
    let mut downloaded = 0;
    piper.install(|step| downloaded = step.done).await.unwrap();
    assert!(piper.installed());
    assert!(!manager.pack(Pack::Kokoro).installed());
    exercise_voices(piper, &["kristin"]).await;
    assert_pcm(&piper.speak("Kristin is the default voice for this pack.", None, None).await.unwrap());
    piper.remove().await.unwrap();
    assert!(!piper.installed());
    println!("Piper downloaded {downloaded} bytes.");
}

#[tokio::test]
#[ignore = "downloads approximately 41 MB of pinned release assets"]
async fn downloads_and_speaks_with_the_real_kitten() {
    let data = tempfile::tempdir().unwrap();
    let manager = Kokoro::new(data.path().join("kokoro-heart"), executable());
    let kitten = manager.pack(Pack::Kitten);
    let mut downloaded = 0;
    kitten.install(|step| downloaded = step.done).await.unwrap();
    assert!(kitten.installed());
    assert!(!manager.pack(Pack::Kokoro).installed());
    assert!(kitten.speak("Wrong pack.", Some("af_bella"), None).await.unwrap_err().contains("different pack"));
    exercise_voices(kitten, &["Jasper", "Bruno", "Luna", "Hugo", "Rosie", "Kiki"]).await;
    kitten.remove().await.unwrap();
    assert!(!kitten.installed());
    println!("KittenTTS downloaded {downloaded} bytes.");
}

#[tokio::test]
#[ignore = "requires SKYDOCKED_TEST_LEGACY_DIR with the extracted v1.1 model and pinned sherpa runtime"]
async fn keeps_an_existing_legacy_voice_usable_and_removable() {
    let data = tempfile::tempdir().unwrap();
    let old_folder = data.path().join("kokoro-heart");
    let source = env::var_os("SKYDOCKED_TEST_LEGACY_DIR").expect("legacy fixture folder");
    assert!(Command::new("cp").arg("-a").arg(source).arg(&old_folder).status().unwrap().success());
    let manager = Kokoro::new(old_folder.clone(), executable());
    let legacy = manager.pack(Pack::Legacy);
    assert!(legacy.installed());
    assert!(!manager.pack(Pack::Kokoro).installed());
    assert!(legacy.install(|_| panic!("legacy must not download")).await.is_err());
    legacy.prepare().await.unwrap();
    exercise_voices(legacy, &["af_maple"]).await;
    manager.pack(Pack::Kokoro).remove().await.unwrap();
    assert!(legacy.installed());
    legacy.remove().await.unwrap();
    assert!(!old_folder.exists());
}

#[tokio::test]
async fn stopping_only_the_requested_utterance_releases_the_worker() {
    use std::time::Duration;
    use tokio::{sync::Mutex, time::timeout};

    let data = tempfile::tempdir().unwrap();
    let voices = Kokoro::new(data.path().join("kokoro-heart"), executable());
    let worker = Mutex::new(());
    let mut speaking = std::pin::pin!(voices.until_stopped("old", async {
        let _guard = worker.lock().await;
        std::future::pending::<Result<(), String>>().await
    }));
    assert!(std::future::poll_fn(|cx| std::task::Poll::Ready(speaking.as_mut().poll(cx))).await.is_pending());
    voices.interrupt("other-window".into());
    assert!(std::future::poll_fn(|cx| std::task::Poll::Ready(speaking.as_mut().poll(cx))).await.is_pending());
    assert!(worker.try_lock().is_err());
    voices.interrupt("old".into());
    timeout(Duration::from_millis(200), async {
        assert!(speaking.await.is_err());
        let _guard = worker.lock().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "downloads approximately 980 MB of pinned model and runtime files"]
async fn conversation_voices_install_speak_and_remove() {
    let data = tempfile::tempdir().unwrap();
    let manager = Kokoro::new(data.path().join("kokoro-heart"), executable());
    let cases: &[(Pack, &[&str], u32)] = &[
        (Pack::Paradee, &["am_puck", "bm_fable"], 24_000),
        (Pack::Pico, &["Otis"], 24_000),
        (Pack::Northern, &["northern_english_male"], 22_050),
        (Pack::Supertonic, &["F1", "M4", "F5"], 44_100),
        (Pack::Kokoro, &["bm_george", "bf_emma"], 24_000),
    ];
    for &(pack, speakers, rate) in cases {
        assert_eq!(pack.sample_rate(), rate);
        let model = manager.pack(pack);
        let mut last = (0, 0);
        model.install(|step| last = (step.done, step.total)).await.unwrap();
        assert!(model.installed());
        assert!(last.0 > 0 && last.0 == last.1);
        model.install(|_| panic!("unexpected reinstall")).await.unwrap();
        let mut previous = Vec::new();
        for &speaker in speakers {
            let audio =
                model.speak("Oh, that's a relief! I was starting to worry we'd missed the train.", Some(speaker), None).await.unwrap();
            assert_pcm(&audio);
            assert!(!previous.contains(&audio));
            println!("{pack:?} {speaker}: {} samples at {rate} Hz", audio.len() / 2);
            if let Some(dir) = env::var_os("SKYDOCKED_TEST_VOICE_SAMPLES") {
                let file = PathBuf::from(dir).join(format!("{pack:?}-{speaker}-{rate}.pcm"));
                fs::write(file, &audio).unwrap();
            }
            previous.push(audio);
        }
        let faster = model.speak("Oh, that's a relief! I was starting to worry we'd missed the train.", None, Some(1.4)).await.unwrap();
        assert_pcm(&faster);
        assert!(faster.len() < previous[0].len(), "{pack:?} did not speed up");
        model.remove().await.unwrap();
        assert!(!model.installed());
    }
    assert!(data.path().read_dir().unwrap().next().is_none());
}
