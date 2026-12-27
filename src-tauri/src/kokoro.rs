//! Installation and local synthesis for the Kokoro Heart voice.

mod assets;
mod worker;

#[cfg(windows)]
use std::os::windows::fs::FileTypeExt;
use std::{fs, io, path::PathBuf};

use tokio::sync::{Mutex, MutexGuard, watch};

use crate::voice::downloads::Progress;

use self::{assets::Runtime, worker::Worker};

type Answer<T = ()> = Result<T, String>;

pub struct Kokoro {
    folder: PathBuf,
    executable: PathBuf,
    writing: Mutex<()>,
    cancelled: watch::Sender<bool>,
    worker: Mutex<Option<Worker>>,
}

impl Kokoro {
    pub fn new(folder: PathBuf, executable: PathBuf) -> Self {
        Self { folder, executable, writing: Mutex::default(), cancelled: watch::Sender::default(), worker: Mutex::default() }
    }

    pub fn installed(&self) -> bool {
        Runtime::current().is_ok_and(|runtime| runtime.installed(&self.folder))
    }

    pub async fn install(&self, progress: impl FnMut(Progress)) -> Answer {
        let _writing = self.only_writer()?;
        self.cancelled.send_replace(false);
        let runtime = Runtime::current()?;
        if runtime.installed(&self.folder) {
            return Ok(());
        }

        let stage = assets::install(&self.folder, runtime, self.cancelled.subscribe(), progress).await?;
        let mut worker = self.worker.lock().await;
        // Holding the read guard makes the final rename and cancellation mutually exclusive.
        let cancelled = self.cancelled.borrow();
        if *cancelled {
            return Err(assets::CANCELLED.into());
        }
        worker.take();
        self.delete()?;
        fs::rename(stage.path(), &self.folder).map_err(|error| format!("Could not finish installing Kokoro Heart: {error}"))
    }

    pub fn cancel(&self) {
        self.cancelled.send_replace(true);
    }

    pub async fn remove(&self) -> Answer {
        let _writing = self.only_writer()?;
        let mut worker = self.worker.lock().await;
        worker.take();
        self.delete()
    }

    async fn ready(&self) -> Answer<MutexGuard<'_, Option<Worker>>> {
        let runtime = Runtime::current()?;
        let mut active = self.worker.lock().await;
        if !runtime.installed(&self.folder) {
            active.take();
            return Err("Install Kokoro Heart in Voice settings to use it.".into());
        }

        *active = match active.take().and_then(Worker::reuse) {
            Some(worker) => Some(worker),
            None => Some(Worker::start(&self.executable, &self.folder).await?),
        };
        Ok(active)
    }

    pub async fn prepare(&self) -> Answer {
        self.ready().await.map(drop)
    }

    pub async fn speak(&self, text: &str) -> Answer<Vec<u8>> {
        let text = worker::speech_text(text)?;
        let mut active = self.ready().await?;
        // A failed or dropped request takes the worker with it. Its pipe cannot be reused mid-response.
        let mut worker = active.take().expect("ready worker");
        let samples = worker.speak(text).await?;
        *active = Some(worker);
        samples.ok_or_else(|| "Kokoro Heart could not turn this text into speech.".into())
    }

    fn only_writer(&self) -> Answer<MutexGuard<'_, ()>> {
        self.writing.try_lock().map_err(|_| "Kokoro Heart is already being installed or removed.".into())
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
            Err(error) => Err(format!("Could not remove Kokoro Heart: {error}")),
        }
    }
}

pub(crate) fn worker_requested() -> bool {
    worker::requested()
}
