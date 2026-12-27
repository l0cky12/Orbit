use orbit_desktop::{
    agentd::{Client, Link, supervise},
    follow::{Update, follow},
    store::Sessions,
};
use std::{
    fs,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::{mpsc, watch},
    time::{sleep, timeout},
};

#[tokio::test(flavor = "multi_thread")]
async fn a_reconnected_chat_shows_new_events_before_the_session_view_answers() {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    fs::write(home.path().join("endpoint.json"), format!("{{\"url\":\"http://{}\"}}", listener.local_addr().unwrap())).unwrap();
    fs::write(home.path().join("token"), "t").unwrap();
    let (views, streams) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (sent, mut was_sent) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = listener.accept().await {
            let (views, streams, sent) = (views.clone(), streams.clone(), sent.clone());
            tokio::spawn(async move {
                let mut b = [0u8; 8192];
                let n = s.read(&mut b).await.unwrap_or(0);
                let line = String::from_utf8_lossy(&b[..n]).lines().next().unwrap_or("").to_owned();
                let json = |t: &str| {
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{t}",
                        t.len()
                    )
                };
                if line.contains("/stream") {
                    let nth = streams.fetch_add(1, Ordering::SeqCst) + 1;
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").await;
                    let _ = s.write_all(format!("data: {{\"seq\":{nth},\"kind\":\"assistant_message\"}}\n\n").as_bytes()).await;
                    if nth == 2 {
                        let _ = sent.send(Instant::now());
                    }
                    if nth >= 2 {
                        sleep(Duration::from_secs(30)).await;
                    }
                } else if line.contains("/v1/sessions/") {
                    if views.fetch_add(1, Ordering::SeqCst) > 0 {
                        sleep(Duration::from_secs(6)).await;
                    }
                    let _ = s.write_all(json("{\"lastSeq\":1}").as_bytes()).await;
                } else {
                    let _ = s.write_all(json("{}").as_bytes()).await;
                }
            });
        }
    });
    let (link, mut linked) = watch::channel(Link::Connecting);
    let (_quit, quitting) = watch::channel(false);
    tokio::spawn(supervise(home.path().to_owned(), None, home.path().join("log"), link, quitting));
    timeout(Duration::from_secs(10), linked.wait_for(|l| matches!(l, Link::Connected(_)))).await.unwrap().unwrap();
    let sessions = Sessions::open(home.path().join("sessions.json")).unwrap();
    sessions.set("pip", "s1").unwrap();
    let client = Client::new(linked, sessions);
    let (tx, mut rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        follow(&client, "pip", |u| {
            let _ = tx.send((Instant::now(), u));
        })
        .await
    });
    let at = timeout(Duration::from_secs(20), async {
        loop {
            let (at, update) = rx.recv().await.unwrap();
            if let Update::Events { events, .. } = &update
                && events.iter().any(|e| e["seq"] == 2)
            {
                return at;
            }
        }
    })
    .await
    .unwrap();
    let sent = was_sent.recv().await.unwrap();
    let delay = at.duration_since(sent);
    assert!(delay < Duration::from_secs(1), "chat event delayed {delay:?} after reconnect");
}
