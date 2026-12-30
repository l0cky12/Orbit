//! Start loading while the microphone opens. A short utterance can end before the model is ready.

use std::{ffi::OsString, path::PathBuf, sync::Arc, time::Duration};

use tokio::{
    sync::{oneshot, watch},
    time::{sleep, timeout},
};

use super::{Recognizer, Resident};

// Keep a head start on short phrases, but fall back if the worker stalls.
const FINISH_LOADING_WITHIN: Duration = Duration::from_secs(4);
pub(super) const KEEP_WARM: Duration = Duration::from_secs(20);

pub(super) struct Dictation {
    recognizer: Recognizer,
    loading: Option<oneshot::Receiver<Resident>>,
}

impl Dictation {
    pub(super) fn start(mut recognizer: Recognizer, idle: Option<Idle>) -> Self {
        let mut loading = None;
        if let Recognizer::Model { program, arguments, loaded } = &mut recognizer {
            *loaded =
                idle.filter(|last| last.program == *program && last.arguments == *arguments).and_then(|last| last.worker.borrow().clone());
            if loaded.is_none() {
                let (program, arguments) = (program.clone(), arguments.clone());
                let (mut send, receive) = oneshot::channel();
                tokio::spawn(async move {
                    tokio::select! {
                        biased;
                        _ = send.closed() => (),
                        result = Resident::load(&program, &arguments) => {
                            if let Ok(worker) = result {
                                let _ = send.send(worker);
                            }
                        }
                    }
                });
                loading = Some(receive);
            }
        }
        Self { recognizer, loading }
    }

    pub(super) async fn finish(self) -> Recognizer {
        self.finish_within(FINISH_LOADING_WITHIN).await
    }

    async fn finish_within(mut self, limit: Duration) -> Recognizer {
        if let Some(loading) = self.loading
            && let Recognizer::Model { loaded, .. } = &mut self.recognizer
        {
            *loaded = timeout(limit, loading).await.ok().and_then(Result::ok).map(Arc::new);
        }
        self.recognizer
    }
}

/// Only the last successful dictation can lend its model to the next one.
pub(super) struct Idle {
    program: PathBuf,
    arguments: Vec<OsString>,
    worker: watch::Receiver<Option<Arc<Resident>>>,
}

impl Idle {
    pub(super) fn keep(recognizer: Recognizer, duration: Duration) -> Option<Self> {
        let Recognizer::Model { program, arguments, loaded: Some(loaded) } = recognizer else { return None };
        if loaded.is_closed() {
            return None;
        }
        let (expiry, worker) = watch::channel(Some(loaded));
        tokio::spawn(async move {
            tokio::select! {
                _ = expiry.closed() => (),
                _ = sleep(duration) => { expiry.send_replace(None); }
            }
        });
        Some(Self { program, arguments, worker })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(language: &str, loaded: Option<Arc<Resident>>) -> Recognizer {
        Recognizer::Model { program: "sherpa".into(), arguments: vec![format!("--canary-src-lang={language}").into()], loaded }
    }

    #[tokio::test]
    async fn timeout_and_cancel_abandon_a_slow_load() {
        for stop in [true, false] {
            let (send, receive) = oneshot::channel();
            let dictation = Dictation { recognizer: model("en", None), loading: Some(receive) };
            if stop {
                assert!(matches!(dictation.finish_within(Duration::ZERO).await, Recognizer::Model { loaded: None, .. }));
            } else {
                drop(dictation);
            }
            assert!(send.is_closed());
        }
    }

    #[tokio::test]
    async fn stop_keeps_a_load_already_in_progress() {
        let (send, receive) = oneshot::channel();
        let first = Dictation { recognizer: model("en", None), loading: Some(receive) };
        let (ready, ()) = tokio::join!(biased; first.finish(), async {
            assert!(send.send(Resident::counting_bytes()).is_ok());
        });
        assert!(matches!(ready, Recognizer::Model { loaded: Some(_), .. }));
    }

    #[tokio::test]
    async fn a_completed_load_is_used_without_waiting_and_can_be_reused() {
        let (send, receive) = oneshot::channel();
        let first = Dictation { recognizer: model("en", None), loading: Some(receive) };
        assert!(send.send(Resident::counting_bytes()).is_ok());
        let ready = first.finish().await;
        assert_eq!(ready.transcribe(&[1, 2]).await.unwrap(), "2");
        let idle = Idle::keep(ready, KEEP_WARM).unwrap();
        let second = Dictation::start(model("en", None), Some(idle));
        assert!(second.loading.is_none());
        assert_eq!(second.finish().await.transcribe(&[1, 2, 3, 4]).await.unwrap(), "4");
    }

    #[tokio::test]
    async fn changing_the_language_program_or_engine_releases_the_previous_worker() {
        let mut other = model("en", None);
        if let Recognizer::Model { program, .. } = &mut other {
            *program = "other".into();
        }
        for next in [model("de", None), other, Recognizer::File { program: "whisper".into(), model: "m".into() }] {
            let worker = Arc::new(Resident::counting_bytes());
            let previous = Arc::downgrade(&worker);
            let idle = Idle::keep(model("en", Some(worker)), KEEP_WARM);
            let next = Dictation::start(next, idle);
            assert!(!matches!(next.finish().await, Recognizer::Model { loaded: Some(_), .. }));
            tokio::task::yield_now().await;
            assert!(previous.upgrade().is_none());
        }
    }

    #[tokio::test]
    async fn an_idle_model_expires_without_another_recording() {
        let mut idle = Idle::keep(model("en", Some(Arc::new(Resident::counting_bytes()))), Duration::ZERO).unwrap();
        timeout(Duration::from_secs(1), idle.worker.changed()).await.unwrap().unwrap();
        assert!(idle.worker.borrow().is_none());
        assert!(Dictation::start(model("en", None), Some(idle)).loading.is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_worker_uses_the_same_pauses_as_the_program_and_keeps_the_parts_in_order() {
        use super::super::sound::{BYTES_PER_SECOND, pieces};
        let sound = vec![1; 40 * BYTES_PER_SECOND as usize];
        let lengths: Vec<_> = pieces(&sound).iter().map(|piece| piece.len().to_string()).collect();
        assert_eq!(lengths.len(), 2);
        let worker = model("en", Some(Arc::new(Resident::counting_bytes())));
        assert_eq!(worker.transcribe(&sound).await.unwrap(), lengths.join(" "));
    }
}
