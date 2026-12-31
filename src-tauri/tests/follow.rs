use skydocked_desktop::{
    agentd::{Client, Link, supervise},
    follow::{Update, follow, follow_run},
    routines::{Listing, Outcome},
    store::Sessions,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::{broadcast, mpsc, watch},
    task::JoinHandle,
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

/// An agentd that lists one routine. Its runs end only when a test says so, and its refresh period is the real 3 seconds.
struct Agentd {
    listings: AtomicUsize,
    listed_at: Mutex<Vec<Instant>>,
    listing_ms: AtomicU64,
    streams: AtomicUsize,
    stall_once: Mutex<Option<&'static [u8]>>,
    requested_after: Mutex<Vec<u64>>,
    failing: AtomicUsize,
    scheduled: AtomicBool,
    runs: Mutex<Vec<(String, bool)>>,
    history: Mutex<HashMap<String, Vec<Value>>>,
    live: broadcast::Sender<(String, String)>,
}

fn event(seq: u64, kind: &str, more: Value) -> Value {
    let mut event = json!({ "seq": seq, "kind": kind });
    event.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    event
}

fn data(events: &[Value]) -> String {
    events.iter().map(|event| format!("data: {event}\n\n")).collect()
}

impl Agentd {
    /// Each run is a session, whether it has ended, and the events that agentd already holds for it.
    async fn start(home: &std::path::Path, runs: Vec<(&str, bool, Vec<Value>)>) -> (Arc<Self>, Arc<Client>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        fs::write(home.join("endpoint.json"), format!("{{\"url\":\"http://{}\"}}", listener.local_addr().unwrap())).unwrap();
        fs::write(home.join("token"), "t").unwrap();
        let agentd = Arc::new(Self {
            listings: AtomicUsize::new(0),
            listed_at: Mutex::new(Vec::new()),
            listing_ms: AtomicU64::new(0),
            streams: AtomicUsize::new(0),
            stall_once: Mutex::default(),
            requested_after: Mutex::default(),
            failing: AtomicUsize::new(0),
            scheduled: AtomicBool::new(false),
            runs: Mutex::new(runs.iter().map(|(session, ended, _)| ((*session).to_owned(), *ended)).collect()),
            history: Mutex::new(runs.into_iter().map(|(session, _, events)| (session.to_owned(), events)).collect()),
            live: broadcast::channel(64).0,
        });
        let serving = agentd.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(serving.clone().serve(socket));
            }
        });
        let (link, mut linked) = watch::channel(Link::Connecting);
        let (_quit, quitting) = watch::channel(false);
        tokio::spawn(supervise(home.to_owned(), None, home.join("log"), link, quitting));
        timeout(Duration::from_secs(10), linked.wait_for(|l| matches!(l, Link::Connected(_)))).await.unwrap().unwrap();
        let sessions = Sessions::open(home.join("sessions.json")).unwrap();
        (agentd, Arc::new(Client::new(linked, sessions)))
    }

    async fn serve(self: Arc<Self>, mut socket: tokio::net::TcpStream) {
        let mut buffer = [0u8; 8192];
        let read = socket.read(&mut buffer).await.unwrap_or(0);
        let line = String::from_utf8_lossy(&buffer[..read]).lines().next().unwrap_or("").to_owned();
        let path = line.split(' ').nth(1).unwrap_or("");
        let json = |status: &str, body: Value| {
            let body = body.to_string();
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
        };
        let session = path.strip_prefix("/v1/sessions/").map(|rest| rest.split(['/', '?']).next().unwrap_or("").to_owned());
        let answer = if path.contains("/stream") {
            let session = session.unwrap();
            let after: u64 = path.rsplit("after=").next().and_then(|n| n.parse().ok()).unwrap_or(0);
            self.requested_after.lock().unwrap().push(after);
            let stall = self.stall_once.lock().unwrap().take();
            if let Some(partial) = stall {
                socket.write_all(partial).await.unwrap();
                let _ = socket.read(&mut buffer).await;
                return;
            }
            let mut live = self.live.subscribe();
            let held: Vec<Value> =
                self.history.lock().unwrap()[&session].iter().filter(|e| e["seq"].as_u64().unwrap() > after).cloned().collect();
            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{}", data(&held));
            if socket.write_all(head.as_bytes()).await.is_ok() {
                self.streams.fetch_add(1, Ordering::SeqCst);
                while let Ok((to, text)) = live.recv().await {
                    if to == session && (text.is_empty() || socket.write_all(text.as_bytes()).await.is_err()) {
                        break;
                    }
                }
            }
            return;
        } else if let Some(session) = session {
            let last = self.history.lock().unwrap()[&session].last().map_or(0, |e| e["seq"].as_u64().unwrap());
            json("200 OK", json!({ "lastSeq": last }))
        } else if path.starts_with("/v1/routines?") {
            self.listings.fetch_add(1, Ordering::SeqCst);
            self.listed_at.lock().unwrap().push(Instant::now());
            sleep(Duration::from_millis(self.listing_ms.load(Ordering::SeqCst))).await;
            let schedule = json!({ "kind": "interval", "everySeconds": 3600 });
            let routine = json!({ "id": "r1", "title": "Report", "prompt": "Report", "schedule": schedule, "paused": false });
            if self.failing.load(Ordering::SeqCst) > 0 && self.failing.fetch_sub(1, Ordering::SeqCst) > 0 {
                json("500 Internal Server Error", json!({ "error": "busy" }))
            } else {
                json("200 OK", json!({ "routines": [routine], "batchHistories": false }))
            }
        } else if path == "/v1/routines/r1/runs" {
            let runs: Vec<Value> = self.runs.lock().unwrap().iter().map(|(session, ended)| json!({
                "id": format!("run-{session}"), "routineId": "r1", "sessionId": session, "startedAt": "2026-01-01T00:00:00.000Z",
                "outcome": if *ended { "completed" } else { "running" }, "trigger": if self.scheduled.load(Ordering::SeqCst) { "schedule" } else { "manual" }, "reason": "", "reply": if *ended { "ok" } else { "" },
            })).collect();
            json("200 OK", json!({ "runs": runs }))
        } else {
            json("200 OK", json!({}))
        };
        let _ = socket.write_all(answer.as_bytes()).await;
    }

    fn send(&self, session: &str, events: &[Value]) {
        self.live.send((session.to_owned(), data(events))).unwrap();
    }

    /// agentd records the end before it streams it, so a listing that follows the streamed end shows it.
    fn end(&self, session: &str, events: &[Value]) {
        self.runs.lock().unwrap().iter_mut().find(|(s, _)| s == session).unwrap().1 = true;
        self.history.lock().unwrap().get_mut(session).unwrap().extend(events.iter().cloned());
        self.send(session, events);
    }

    fn listings(&self) -> usize {
        self.listings.load(Ordering::SeqCst)
    }

    async fn streaming(&self, count: usize) {
        timeout(Duration::from_secs(10), async {
            while self.streams.load(Ordering::SeqCst) < count {
                sleep(Duration::from_millis(10)).await
            }
        })
        .await
        .unwrap();
    }
}

struct Window {
    listings: mpsc::UnboundedReceiver<Listing>,
    updates: HashMap<String, mpsc::UnboundedReceiver<Update>>,
    runs: Vec<JoinHandle<()>>,
}

impl Window {
    fn open(client: &Arc<Client>) -> Self {
        let (sender, listings) = mpsc::unbounded_channel();
        let client = client.clone();
        tokio::spawn(async move { client.follow_routines(|listing| drop(sender.send(listing))).await });
        Self { listings, updates: HashMap::new(), runs: Vec::new() }
    }

    async fn listed(&mut self, wanted: impl Fn(&Listing) -> bool) -> Listing {
        timeout(Duration::from_secs(10), async {
            loop {
                let listing = self.listings.recv().await.unwrap();
                if wanted(&listing) {
                    return listing;
                }
            }
        })
        .await
        .unwrap()
    }

    fn follow_run(&mut self, client: &Arc<Client>, session: &str) {
        let (sender, updates) = mpsc::unbounded_channel();
        let (client, id) = (client.clone(), session.to_owned());
        self.runs.push(tokio::spawn(async move { follow_run(&client, &id, |update| drop(sender.send(update))).await }));
        self.updates.insert(session.to_owned(), updates);
    }

    async fn finished(&mut self) {
        for run in self.runs.drain(..) {
            timeout(Duration::from_secs(10), run).await.unwrap().unwrap();
        }
    }
}

const BEFORE_THE_REFRESH: Duration = Duration::from_millis(1500);
const LONG_ENOUGH_FOR_AN_EXTRA_LISTING: Duration = Duration::from_millis(800);

fn running() -> Vec<Value> {
    vec![event(1, "session_created", json!({})), event(2, "turn_started", json!({ "turnId": "t" }))]
}

fn ended(seq: u64) -> Value {
    event(seq, "turn_ended", json!({ "turnId": "t", "status": "completed", "reason": "" }))
}

fn is_ended(listing: &Listing) -> bool {
    listing.runs.iter().all(|run| run.outcome == Outcome::Completed)
}

async fn stalled_open(partial: &'static [u8]) {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let (tx, mut rx) = mpsc::unbounded_channel();
    let run = tokio::spawn(async move { follow_run(&client, "s1", |update| drop(tx.send(update))).await });
    agentd.streaming(1).await;
    timeout(Duration::from_secs(5), async { while !matches!(rx.recv().await.unwrap(), Update::Events { .. }) {} }).await.unwrap();
    *agentd.stall_once.lock().unwrap() = Some(partial);
    agentd.live.send(("s1".to_owned(), String::new())).unwrap();
    timeout(Duration::from_secs(15), async {
        while agentd.streams.load(Ordering::SeqCst) < 2 {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the stream should reconnect after a stalled handshake");
    // A successful stream must outlive the 10-second handshake deadline.
    sleep(Duration::from_secs(11)).await;
    agentd.end("s1", &[ended(3)]);
    timeout(Duration::from_secs(3), run).await.unwrap().unwrap();
    assert_eq!(*agentd.requested_after.lock().unwrap(), [0, 2, 2]);
}

#[tokio::test]
async fn stalled_stream_headers_do_not_block_reconnection() {
    stalled_open(b"").await;
}

#[tokio::test]
async fn stalled_stream_error_details_do_not_block_reconnection() {
    stalled_open(b"HTTP/1.1 503 Busy\r\nContent-Length: 100\r\n\r\n{").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_ends_while_followed_is_listed_as_ended_before_the_next_refresh() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    assert_eq!(window.listed(|_| true).await.runs[0].outcome, Outcome::Running);
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    let ends = Instant::now();
    agentd.end("s1", &[ended(3)]);
    window.listed(is_ended).await;
    assert!(ends.elapsed() < BEFORE_THE_REFRESH, "the list showed the end after {:?}", ends.elapsed());
    window.finished().await;
    sleep(LONG_ENOUGH_FOR_AN_EXTRA_LISTING).await;
    assert_eq!(agentd.listings(), 2, "one listing at the start and one for the end");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_ended_before_its_events_were_opened_is_listed_when_the_list_still_shows_it_running() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    assert_eq!(window.listed(|_| true).await.runs[0].outcome, Outcome::Running);
    // The model answers between the list and the request for the last sequence number of the run.
    agentd.history.lock().unwrap().get_mut("s1").unwrap().push(ended(3));
    agentd.runs.lock().unwrap()[0].1 = true;
    let opens = Instant::now();
    window.follow_run(&client, "s1");
    window.listed(is_ended).await;
    assert!(opens.elapsed() < BEFORE_THE_REFRESH, "the list showed the end after {:?}", opens.elapsed());
    window.finished().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn opening_a_run_that_the_list_shows_as_ended_lists_nothing_more() {
    let home = tempfile::tempdir().unwrap();
    let history = [running(), vec![ended(3)]].concat();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", true, history)]).await;
    let mut window = Window::open(&client);
    assert!(is_ended(&window.listed(|_| true).await));
    window.follow_run(&client, "s1");
    window.finished().await;
    sleep(LONG_ENOUGH_FOR_AN_EXTRA_LISTING).await;
    assert_eq!(agentd.listings(), 1);
    let mut updates = window.updates.remove("s1").unwrap();
    assert!(matches!(updates.recv().await, Some(Update::Opening { last_seq: 3 })));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_repeated_end_lists_once() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    agentd.end("s1", &[ended(3), ended(3)]);
    window.listed(is_ended).await;
    window.finished().await;
    // Following the run again replays the end that the list now shows.
    window.follow_run(&client, "s1");
    window.finished().await;
    sleep(LONG_ENOUGH_FOR_AN_EXTRA_LISTING).await;
    assert_eq!(agentd.listings(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_end_that_waits_for_an_answer_to_a_card_lists_nothing_until_the_run_ends() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    let ask = event(3, "tool_call", json!({ "tool": "ask_question", "callId": "c1" }));
    agentd.send("s1", &[ask, event(4, "turn_ended", json!({ "turnId": "t", "status": "completed", "reason": "" }))]);
    sleep(LONG_ENOUGH_FOR_AN_EXTRA_LISTING).await;
    assert_eq!(agentd.listings(), 1, "a run that waits for an answer has not ended");
    assert!(!window.runs[0].is_finished(), "the stream of a run that waits for an answer stays open");
    agentd.end("s1", &[event(5, "turn_started", json!({ "turnId": "u", "card": { "callId": "c1" } })), ended(6)]);
    window.listed(is_ended).await;
    window.finished().await;
    assert_eq!(agentd.listings(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_that_go_together_wait_for_the_refresh_as_before() {
    let home = tempfile::tempdir().unwrap();
    let sessions: Vec<String> = (0..12).map(|i| format!("s{i}")).collect();
    let (agentd, client) = Agentd::start(home.path(), sessions.iter().map(|s| (s.as_str(), false, running())).collect()).await;
    let mut window = Window::open(&client);
    assert_eq!(window.listed(|_| true).await.runs.len(), 12);
    for session in &sessions {
        window.follow_run(&client, session);
    }
    agentd.streaming(12).await;
    for session in &sessions {
        agentd.end(session, &[ended(3)]);
        sleep(Duration::from_millis(40)).await;
    }
    window.finished().await;
    assert_eq!(agentd.listings(), 1, "no run was the only one going");
    window.listed(is_ended).await;
    assert_eq!(agentd.listings(), 2, "the refresh lists them all once");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_run_of_several_waits_for_the_refresh_as_before() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running()), ("s2", false, running())]).await;
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    window.follow_run(&client, "s2");
    agentd.streaming(2).await;
    agentd.end("s1", &[ended(3)]);
    agentd.end("s2", &[ended(3)]);
    window.finished().await;
    sleep(LONG_ENOUGH_FOR_AN_EXTRA_LISTING).await;
    assert_eq!(agentd.listings(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_was_not_asked_for_waits_for_the_refresh_as_before() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    agentd.scheduled.store(true, Ordering::SeqCst);
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    agentd.end("s1", &[ended(3)]);
    window.finished().await;
    sleep(LONG_ENOUGH_FOR_AN_EXTRA_LISTING).await;
    assert_eq!(agentd.listings(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_listing_that_fails_after_an_end_is_retried_by_the_refresh_and_not_in_a_loop() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    agentd.failing.store(1, Ordering::SeqCst);
    let ends = Instant::now();
    agentd.end("s1", &[ended(3)]);
    window.listed(is_ended).await;
    assert!(ends.elapsed() > Duration::from_secs(2), "the failed listing was repeated after {:?}", ends.elapsed());
    window.finished().await;
    assert_eq!(agentd.listings(), 3, "the start, the failed one for the end, and the next refresh");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_early_listing_leaves_the_refresh_at_its_time() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    sleep(Duration::from_millis(500)).await;
    agentd.end("s1", &[ended(3)]);
    window.listed(is_ended).await;
    sleep(Duration::from_millis(3300)).await;
    let at = agentd.listed_at.lock().unwrap().clone();
    assert_eq!(at.len(), 3, "the start, the end and the refresh");
    let refresh = at[2].duration_since(at[0]);
    assert!(
        refresh > Duration::from_millis(2800) && refresh < Duration::from_millis(3500),
        "the refresh came {refresh:?} after the first listing"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_early_listing_that_runs_past_the_refresh_is_not_followed_by_another() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    sleep(Duration::from_millis(2500)).await;
    agentd.listing_ms.store(800, Ordering::SeqCst);
    agentd.end("s1", &[ended(3)]);
    window.listed(is_ended).await;
    agentd.listing_ms.store(0, Ordering::SeqCst);
    sleep(Duration::from_millis(1500)).await;
    assert_eq!(agentd.listings(), 2, "the early listing was the refresh");
}

#[tokio::test(flavor = "multi_thread")]
async fn another_change_to_the_routines_lists_at_once_and_restarts_the_refresh() {
    let home = tempfile::tempdir().unwrap();
    let (agentd, client) = Agentd::start(home.path(), vec![("s1", false, running())]).await;
    let mut window = Window::open(&client);
    window.listed(|_| true).await;
    window.follow_run(&client, "s1");
    agentd.streaming(1).await;
    sleep(Duration::from_millis(1500)).await;
    client.forget_all(Vec::new()).await.unwrap();
    sleep(Duration::from_millis(500)).await;
    assert_eq!(agentd.listings(), 2);
    sleep(Duration::from_millis(1500)).await;
    assert_eq!(agentd.listings(), 2, "the refresh waits three seconds from the listing for the change");
}
