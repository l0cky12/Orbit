//! Installation and synthesis for downloadable offline voices.

mod assets;
mod worker;

#[cfg(windows)]
use std::os::windows::fs::FileTypeExt;
use std::{fs, io, ops::RangeInclusive, path::PathBuf, sync::Arc};

use tokio::sync::{Mutex, MutexGuard, broadcast, watch};

use crate::voice::downloads::Progress;

use self::{assets::Runtime, worker::Worker};

type Answer<T = ()> = Result<T, String>;

/// The Kokoro speakers that need British pronunciation.
const BRITISH: RangeInclusive<i32> = 20..=27;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Pack {
    #[default]
    Kokoro,
    Piper,
    Kitten,
    Legacy,
    Paradee,
    Pico,
    Northern,
    Supertonic,
}

impl Pack {
    fn id(self) -> &'static str {
        match self {
            Self::Kokoro => "kokoro",
            Self::Piper => "piper",
            Self::Kitten => "kitten",
            Self::Legacy => "legacy",
            Self::Paradee => "paradee",
            Self::Pico => "pico",
            Self::Northern => "northern",
            Self::Supertonic => "supertonic",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Kokoro => "Kokoro",
            Self::Piper => "Piper",
            Self::Kitten => "KittenTTS",
            Self::Legacy => "Kokoro Legacy",
            Self::Paradee => "Paradee 1.3",
            Self::Pico => "KittenTTS 2 Pico",
            Self::Northern => "Piper Northern English",
            Self::Supertonic => "Supertonic 3 FP32",
        }
    }

    fn speaker(self, voice: Option<&str>) -> Answer<i32> {
        // Each list starts with the default. IDs follow the verified voices.bin rows,
        // which differ from the order of names on the upstream model cards.
        // KittenTTS rows 1 and 6, Bella and Leo, speak too slowly for a conversation.
        // Kokoro rows 19 and 25, Santa and Fable, run sentences together.
        let voices: &[(&str, i32)] = match self {
            Self::Legacy => &[("af_maple", 0)],
            Self::Paradee => &[("am_puck", 2), ("bm_fable", 3)],
            Self::Pico => &[("Otis", 0)],
            Self::Northern => &[("northern_english_male", 0)],
            Self::Supertonic => &[("F1", 0), ("M4", 8), ("F5", 4)],
            Self::Piper => &[("kristin", 0)],
            Self::Kitten => &[("Jasper", 0), ("Bruno", 2), ("Luna", 3), ("Hugo", 4), ("Rosie", 5), ("Kiki", 7)],
            Self::Kokoro => &[
                ("af_heart", 3),
                ("af_alloy", 0),
                ("af_aoede", 1),
                ("af_bella", 2),
                ("af_jessica", 4),
                ("af_kore", 5),
                ("af_nicole", 6),
                ("af_nova", 7),
                ("af_river", 8),
                ("af_sarah", 9),
                ("af_sky", 10),
                ("am_adam", 11),
                ("am_echo", 12),
                ("am_eric", 13),
                ("am_fenrir", 14),
                ("am_liam", 15),
                ("am_michael", 16),
                ("am_onyx", 17),
                ("am_puck", 18),
                ("bf_alice", 20),
                ("bf_emma", 21),
                ("bf_isabella", 22),
                ("bf_lily", 23),
                ("bm_daniel", 24),
                ("bm_george", 26),
                ("bm_lewis", 27),
            ],
        };
        let name = voice.unwrap_or(voices[0].0);
        voices
            .iter()
            .find_map(|&(id, index)| (name == id).then_some(index))
            .ok_or_else(|| "Unknown voice or voice from a different pack.".into())
    }

    /// The part of each pause that the runtime keeps. Its default of 0.2 runs sentences together.
    /// These values leave about half a second between them. Piper has short pauses of its own.
    fn pauses(self) -> f32 {
        match self {
            Self::Kokoro | Self::Legacy => 0.6,
            Self::Kitten => 0.4,
            Self::Piper | Self::Northern | Self::Paradee | Self::Pico | Self::Supertonic => 1.0,
        }
    }

    pub fn sample_rate(self) -> u32 {
        match self {
            Self::Piper | Self::Northern => 22_050,
            Self::Supertonic => 44_100,
            _ => 24_000,
        }
    }
}

pub struct Kokoro {
    packs: [Installation; 8],
    interruptions: broadcast::Sender<String>,
}

pub(crate) fn available() -> bool {
    Runtime::current().is_ok()
}

impl Kokoro {
    pub fn new(legacy: PathBuf, executable: PathBuf) -> Self {
        // Keep one model in memory, even when a caller auditions every pack.
        let worker = Arc::new(Mutex::new(None));
        let writing = Arc::new(Mutex::new(()));
        let folder = legacy.with_file_name("kokoro");
        let install = |pack: Pack, name: &str| {
            Installation::new(pack, folder.with_file_name(name), executable.clone(), writing.clone(), worker.clone())
        };
        Self {
            interruptions: broadcast::channel(16).0,
            packs: [
                install(Pack::Kokoro, "kokoro"),
                install(Pack::Piper, "piper"),
                install(Pack::Kitten, "kitten-nano"),
                install(Pack::Paradee, "paradee-1.3"),
                install(Pack::Pico, "kitten-2-pico"),
                install(Pack::Northern, "piper-northern"),
                install(Pack::Supertonic, "supertonic-3-fp32"),
                Installation::new(Pack::Legacy, legacy, executable, writing, worker),
            ],
        }
    }

    pub fn interrupt(&self, request: String) {
        let _ = self.interruptions.send(request);
    }

    // Dropping a pending synthesis kills the child and releases its lock. A late stop
    // from another window must never interrupt the next utterance.
    pub async fn until_stopped<T>(&self, request: &str, work: impl Future<Output = Answer<T>>) -> Answer<T> {
        let mut stops = self.interruptions.subscribe();
        tokio::select! {
            result = work => result,
            () = async {
                while let Ok(id) = stops.recv().await {
                    if id == request { break; }
                }
            } => Err("Speech stopped.".into()),
        }
    }

    pub fn pack(&self, pack: Pack) -> &Installation {
        self.packs.iter().find(|item| item.pack == pack).expect("one installation per pack")
    }
}

pub struct Installation {
    pack: Pack,
    folder: PathBuf,
    executable: PathBuf,
    /// Shared by every pack, so one download runs at a time.
    writing: Arc<Mutex<()>>,
    cancelled: watch::Sender<bool>,
    worker: Arc<Mutex<Option<Worker>>>,
}

impl Installation {
    fn new(pack: Pack, folder: PathBuf, executable: PathBuf, writing: Arc<Mutex<()>>, worker: Arc<Mutex<Option<Worker>>>) -> Self {
        Self { pack, folder, executable, writing, cancelled: watch::Sender::default(), worker }
    }

    pub fn installed(&self) -> bool {
        Runtime::current().is_ok_and(|runtime| runtime.installed(&self.folder, self.pack))
    }

    pub async fn install(&self, progress: impl FnMut(Progress)) -> Answer {
        if self.pack == Pack::Legacy {
            return Err("The legacy Kokoro pack is only available on existing installations.".into());
        }
        let _writing = self.only_writer()?;
        self.cancelled.send_replace(false);
        let runtime = Runtime::current()?;
        if runtime.installed(&self.folder, self.pack) {
            return Ok(());
        }

        let stage = assets::install(&self.folder, runtime, self.pack, self.cancelled.subscribe(), progress).await?;
        let mut worker = self.worker.lock().await;
        if let Some(active) = worker.take_if(|w| w.pack == self.pack) {
            active.stop().await?;
        }
        // Holding the read guard makes the final rename and cancellation mutually exclusive.
        let cancelled = self.cancelled.borrow();
        if *cancelled {
            return Err(assets::CANCELLED.into());
        }
        self.delete()?;
        fs::rename(stage.path(), &self.folder).map_err(|error| format!("Could not finish installing {}: {error}", self.pack.label()))
    }

    pub fn cancel(&self) {
        self.cancelled.send_replace(true);
    }

    pub async fn remove(&self) -> Answer {
        let _writing = self.only_writer()?;
        let mut worker = self.worker.lock().await;
        if let Some(active) = worker.take_if(|w| w.pack == self.pack) {
            active.stop().await?;
        }
        self.delete()
    }

    async fn ready(&self) -> Answer<MutexGuard<'_, Option<Worker>>> {
        let runtime = Runtime::current()?;
        let mut active = self.worker.lock().await;
        if !runtime.installed(&self.folder, self.pack) {
            active.take_if(|w| w.pack == self.pack);
            return Err(format!("Install {} in Voice settings to use it.", self.pack.label()));
        }

        *active = match active.take().filter(|w| w.pack == self.pack).and_then(Worker::reuse) {
            Some(worker) => Some(worker),
            None => Some(Worker::start(&self.executable, &self.folder, self.pack).await?),
        };
        Ok(active)
    }

    pub async fn prepare(&self) -> Answer {
        self.ready().await.map(drop)
    }

    pub async fn speak(&self, text: &str, voice: Option<&str>, speed: Option<f32>) -> Answer<Vec<u8>> {
        let text = worker::speech_text(text)?;
        let speaker = self.pack.speaker(voice)?;
        let speed = speed.unwrap_or(1.0);
        if !worker::valid_speed(speed) {
            return Err("Offline voice speed must be between 0.7 and 1.5.".into());
        }
        let mut active = self.ready().await?;
        // A failed or dropped request takes the worker with it. Its pipe cannot be reused mid-response.
        let mut worker = active.take().expect("ready worker");
        let samples = worker.speak(text, speaker, speed).await?;
        *active = Some(worker);
        samples.ok_or_else(|| format!("{} could not turn this text into speech.", self.pack.label()))
    }

    fn only_writer(&self) -> Answer<MutexGuard<'_, ()>> {
        self.writing.try_lock().map_err(|_| "Another offline voice is being installed or removed. Try again when it is done.".to_owned())
    }

    fn delete(&self) -> Answer {
        let result = match fs::symlink_metadata(&self.folder) {
            Ok(info) if info.is_dir() => fs::remove_dir_all(&self.folder),
            #[cfg(windows)]
            Ok(info) if info.file_type().is_symlink_dir() => fs::remove_dir(&self.folder),
            Ok(_) => fs::remove_file(&self.folder),
            Err(error) => Err(error),
        };
        match result {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("Could not remove {}: {error}", self.pack.label())),
        }
    }
}

pub(crate) fn worker_requested() -> bool {
    worker::requested()
}

#[cfg(test)]
mod tests {
    use super::Pack;

    #[test]
    fn conversation_voice_ids_use_the_auditioned_weights() {
        for (pack, id, index, rate) in [
            (Pack::Paradee, "am_puck", 2, 24000),
            (Pack::Paradee, "bm_fable", 3, 24000),
            (Pack::Pico, "Otis", 0, 24000),
            (Pack::Northern, "northern_english_male", 0, 22050),
            (Pack::Supertonic, "F1", 0, 44100),
            (Pack::Supertonic, "M4", 8, 44100),
            (Pack::Supertonic, "F5", 4, 44100),
            (Pack::Kokoro, "bm_george", 26, 24000),
            (Pack::Kokoro, "bf_emma", 21, 24000),
        ] {
            assert_eq!(serde_json::from_value::<Pack>(serde_json::json!(pack.id())).unwrap(), pack);
            assert_eq!(pack.speaker(Some(id)), Ok(index));
            assert_eq!(pack.sample_rate(), rate);
        }
        assert!(Pack::Supertonic.speaker(Some("M5")).is_err());
        assert!(Pack::Kitten.speaker(Some("Otis")).is_err());
        assert!(Pack::Kokoro.speaker(Some("bm_fable")).is_err());
    }
}
