use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use tauri::async_runtime;

#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) enum Followed {
    Call,
    Bot(String),
    Run(String),
    Routines,
    Browser,
}

#[derive(Default)]
struct Tasks {
    running: HashMap<(String, Followed), async_runtime::JoinHandle<()>>,
    stopped: bool,
}

#[derive(Default)]
pub(crate) struct Follows(Arc<Mutex<Tasks>>);

impl Follows {
    pub fn begin(&self, window: &str, followed: Followed, work: impl Future<Output = ()> + Send + 'static) -> String {
        let key = (window.to_owned(), followed);
        let finished = key.clone();
        let registry = Arc::downgrade(&self.0);
        // A short run may finish before spawn returns. Lock through insertion so cleanup
        // always sees the handle and never removes a newer subscription for the same Bot.
        let mut tasks = self.0.lock().unwrap();
        let task = async_runtime::spawn(async move {
            work.await;
            if let Some(registry) = registry.upgrade() {
                let mut tasks = registry.lock().unwrap();
                if tasks.running.get(&finished).is_some_and(|task| task.inner().id() == tokio::task::id()) {
                    tasks.running.remove(&finished);
                }
            }
        });
        let subscription = task.inner().id().to_string();
        if tasks.stopped {
            task.abort();
        } else if let Some(earlier) = tasks.running.insert(key, task) {
            earlier.abort();
        }
        subscription
    }

    /// Ends every subscription, and any that a command of the closed account still begins.
    pub fn stop_all(&self) {
        let mut tasks = self.0.lock().unwrap();
        tasks.stopped = true;
        tasks.running.drain().for_each(|(_, task)| task.abort());
    }

    pub fn stop(&self, window: &str, subscription: Option<&str>) {
        self.0.lock().unwrap().running.retain(|(owner, followed), task| {
            let matches = subscription
                .is_none_or(|id| matches!(followed, Followed::Bot(_) | Followed::Run(_)) && task.inner().id().to_string() == id);
            if owner == window && matches {
                task.abort();
                return false;
            }
            true
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agentd::{Client, Endpoint, Link},
        follow::{Update, follow, follow_run},
        store::Sessions,
    };
    use std::time::Duration;
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
        sync::{mpsc, watch},
        time::{sleep, timeout},
    };

    async fn drained(follows: &Follows, client: &Arc<Client>) {
        timeout(Duration::from_secs(10), async {
            while !follows.0.lock().unwrap().running.is_empty() || Arc::strong_count(client) != 1 {
                sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_closed_account_begins_no_subscription() {
        let follows = Follows::default();
        let (held, mut released) = mpsc::unbounded_channel::<()>();
        let late = held.clone();
        follows.begin("main", Followed::Call, async move { held.closed().await });
        follows.stop_all();
        follows.begin("main", Followed::Routines, async move { late.closed().await });
        assert_eq!(timeout(Duration::from_secs(5), released.recv()).await.unwrap(), None);
    }

    #[tokio::test]
    async fn forgotten_bots_and_completed_runs_release_tasks_and_handles_without_closing_the_window() {
        let home = tempfile::tempdir().unwrap();
        let sessions = Sessions::open(home.path().join("sessions.json")).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = Endpoint::for_home(format!("http://{}", listener.local_addr().unwrap()), "test".into());
        let (_link, receiver) = watch::channel(Link::Connected(endpoint));
        let client = Arc::new(Client::new(receiver, sessions));
        let follows = Follows::default();
        let (tx, mut rx) = mpsc::unbounded_channel();
        for i in 0..100 {
            let bot = format!("bot-{i}");
            let (subscriber, id, sent) = (client.clone(), bot.clone(), tx.clone());
            follows.begin("main", Followed::Bot(bot.clone()), async move {
                follow(&subscriber, &id, |update| sent.send(update).unwrap()).await;
            });
            assert_eq!(timeout(Duration::from_secs(2), rx.recv()).await.unwrap(), Some(Update::Opening { last_seq: 0 }));
            client.sessions.forget(&bot).unwrap();
        }
        drained(&follows, &client).await;

        let server = tokio::spawn(async move {
            for _ in 0..200 {
                let (socket, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(socket);
                let mut request = String::new();
                while !request.ends_with("\r\n\r\n") {
                    assert_ne!(stream.read_line(&mut request).await.unwrap(), 0);
                }
                let body = if request.contains("/stream?") { "data: {\"seq\":1,\"kind\":\"turn_ended\"}\n\n" } else { "{\"lastSeq\":1}" };
                let reply = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                stream.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        for i in 0..100 {
            let id = format!("run-{i}");
            let (subscriber, sent) = (client.clone(), tx.clone());
            follows.begin("main", Followed::Run(id.clone()), async move {
                follow_run(&subscriber, &id, |update| sent.send(update).unwrap()).await;
            });
        }
        drained(&follows, &client).await;
        server.await.unwrap();
        drop(tx);
        let mut finished = 0;
        while let Some(update) = rx.recv().await {
            if let Update::Events { events, .. } = update {
                assert_eq!(events[0]["kind"], "turn_ended");
                finished += 1;
            }
        }
        assert_eq!(finished, 100);
    }

    #[tokio::test]
    async fn a_late_unfollow_cannot_cancel_a_replacement_or_another_window() {
        let follows = Follows::default();
        let primary = Followed::Bot("chief-of-staff".to_owned());
        let first = follows.begin("main", primary.clone(), std::future::pending());
        let second = follows.begin("main", primary.clone(), std::future::pending());
        let quick = follows.begin("quick-chat", primary, std::future::pending());
        follows.stop("main", Some(&first));
        follows.stop("main", Some(&quick));
        assert_eq!(follows.0.lock().unwrap().running.len(), 2);
        follows.stop("main", Some(&second));
        assert_eq!(follows.0.lock().unwrap().running.len(), 1);
        follows.stop("quick-chat", None);
        assert!(follows.0.lock().unwrap().running.is_empty());
    }
}
