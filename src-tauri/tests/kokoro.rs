use std::{fs, path::PathBuf};

use orbit_desktop::kokoro::Kokoro;

fn executable() -> PathBuf {
    env!("CARGO_BIN_EXE_orbit").into()
}

#[tokio::test]
async fn cancelled_install_leaves_no_files_and_missing_model_refuses_synthesis() {
    let data = tempfile::tempdir().unwrap();
    let kokoro = Kokoro::new(data.path().join("kokoro"), executable());
    assert!(!kokoro.installed());
    let unavailable = "The Kokoro runtime is only available on Linux.";
    let reason = kokoro.speak("Stay local.").await.unwrap_err();
    if cfg!(target_os = "linux") {
        assert!(reason.contains("Install Kokoro Heart"));
    } else {
        assert_eq!(reason, unavailable);
    }
    assert!(kokoro.speak("   ").await.unwrap_err().contains("valid text"));
    assert!(kokoro.speak("zero\0byte").await.unwrap_err().contains("valid text"));

    let mut started = false;
    let result = kokoro
        .install(|progress| {
            started = true;
            assert_eq!(progress.done, 0);
            assert!(progress.total > 0);
            kokoro.cancel();
        })
        .await;
    assert_eq!(started, cfg!(target_os = "linux"));
    if started {
        assert!(result.unwrap_err().contains("cancelled"));
    } else {
        assert_eq!(result.unwrap_err(), unavailable);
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
        let linked = std::process::Command::new("node")
            .args(["-e", "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')"])
            .arg(elsewhere.path())
            .arg(&folder)
            .status()
            .unwrap();
        assert!(linked.success());
    }
    assert!(fs::symlink_metadata(&folder).unwrap().is_symlink());
    assert_eq!(fs::read_to_string(folder.join("keep")).unwrap(), "another voice");
    let kokoro = Kokoro::new(folder.clone(), executable());
    assert!(!kokoro.installed());
    kokoro.remove().await.unwrap();
    kokoro.remove().await.unwrap();
    assert!(fs::symlink_metadata(folder).is_err());
    assert_eq!(fs::read_to_string(other_files).unwrap(), "another voice");
}

#[tokio::test]
#[ignore = "downloads approximately 157 MB of pinned release assets"]
async fn downloads_and_speaks_with_the_real_kokoro_heart() {
    let data = tempfile::tempdir().unwrap();
    let folder = data.path().join("Kokoro Heart");
    let kokoro = Kokoro::new(folder.clone(), executable());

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

    let cold = kokoro.speak("Orbit can pronounce flinderwock and read things aloud.").await.unwrap();
    let warm = kokoro.speak("Heart is speaking this second sentence locally.").await.unwrap();
    for bytes in [&cold, &warm] {
        assert_eq!(bytes.len() % 2, 0);
        assert!((24_000..480_000).contains(&bytes.len()));
        let mut samples = bytes.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]]));
        assert!(samples.any(|sample| sample > 512));
        assert!(samples.any(|sample| sample < -512));
    }
    assert_ne!(cold, warm);
    println!("Downloaded {} bytes. Synthesized {} and {} PCM samples.", last.total, cold.len() / 2, warm.len() / 2);
    kokoro.remove().await.unwrap();
    assert!(!kokoro.installed());
    assert!(kokoro.speak("This model was removed.").await.unwrap_err().contains("Install Kokoro Heart"));
    assert!(data.path().read_dir().unwrap().next().is_none());
}
