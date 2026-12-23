use std::{fs, path::Path, sync::Arc, time::Duration};

use orbit_desktop::{
    agentd::{ApiError, Client, Decision, Launch, Link, supervise},
    follow::{Update, follow},
    store::Sessions,
};
use serde_json::Value;
use tokio::{
    sync::{mpsc, watch},
    task::JoinHandle,
    time::timeout,
};

const SOON: Duration = Duration::from_secs(20);

struct Shell {
    client: Arc<Client>,
    link: watch::Receiver<Link>,
    quit: watch::Sender<bool>,
    supervisor: JoinHandle<()>,
}

impl Shell {
    fn start(home: &Path, launch: Option<Launch>) -> Self {
        let (link, linked) = watch::channel(Link::Connecting);
        let (quit, quitting) = watch::channel(false);
        let sessions = Sessions::open(home.join("sessions.json")).unwrap();
        let client = Arc::new(Client::new(linked.clone(), sessions));
        let stopping = client.clone();
        tokio::spawn(async move { stopping.stop_forgotten().await });
        Self {
            client,
            link: linked,
            quit,
            supervisor: tokio::spawn(supervise(home.join("agentd"), launch, home.join("agentd.log"), link, quitting)),
        }
    }

    async fn connected(&mut self) -> String {
        let link = timeout(SOON, self.link.wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
        let Link::Connected(endpoint) = &*link else { unreachable!() };
        endpoint.url.clone()
    }

    async fn quit(self) {
        self.quit.send_replace(true);
        timeout(SOON, self.supervisor).await.unwrap().unwrap();
    }

    fn follow(&self, bot: &'static str) -> Conversation {
        let (sender, updates) = mpsc::unbounded_channel();
        let client = self.client.clone();
        tokio::spawn(async move { follow(&client, bot, |update| drop(sender.send(update))).await });
        Conversation { updates, events: Vec::new() }
    }
}

struct Conversation {
    updates: mpsc::UnboundedReceiver<Update>,
    events: Vec<Value>,
}

impl Conversation {
    async fn next(&mut self) -> Update {
        let update = timeout(SOON, self.updates.recv()).await.unwrap().unwrap();
        if let Update::Events { events } = &update {
            self.events.extend(events.iter().cloned());
        }
        update
    }

    async fn until(&mut self, kind: &str) -> Value {
        loop {
            if let Some(event) = self.events.iter().find(|event| event["kind"] == kind) {
                return event.clone();
            }
            self.next().await;
        }
    }

    fn kinds(&self) -> Vec<&str> {
        self.events.iter().filter_map(|event| event["kind"].as_str()).collect()
    }
}

fn daemon() -> Launch {
    let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
    assert!(built.is_file(), "build agentd first: npm run build");
    Launch::at(built)
}

fn home() -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    fs::create_dir(home.path().join("agentd")).unwrap();
    fs::write(home.path().join("agentd/config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
    home
}

async fn answers(url: &str) -> bool {
    reqwest::get(format!("{url}/v1/health")).await.is_ok()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_conversation_survives_a_restart_of_the_app() {
    let home = home();
    let mut first = Shell::start(home.path(), Some(daemon()));
    let url = first.connected().await;
    let mut chat = first.follow("pip");
    assert_eq!(chat.next().await, Update::Opening { last_seq: 0 });

    first.client.send("pip", "Pip", "turn-1", "hello", None).await.unwrap();
    first.client.send("pip", "Pip", "turn-1", "hello", None).await.unwrap();
    assert_eq!(chat.until("turn_ended").await["status"], "completed");
    assert_eq!(chat.kinds().iter().filter(|kind| **kind == "turn_started").count(), 1);
    first.quit().await;
    assert!(!answers(&url).await, "the app must stop the daemon that it started");

    let mut second = Shell::start(home.path(), Some(daemon()));
    second.connected().await;
    let mut again = second.follow("pip");
    let Update::Opening { last_seq } = again.next().await else { panic!("history must start with its length") };
    assert_eq!(last_seq, chat.events.last().unwrap()["seq"].as_u64().unwrap());
    again.until("turn_ended").await;
    assert_eq!(again.events, chat.events);
    second.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_approval_waits_for_a_decision() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let mut chat = shell.follow("pip");
    let marker = home.path().join("agentd/workspace/ran");
    let command = serde_json::json!({ "path": "ran", "content": "" });
    shell.client.send("pip", "Pip", "turn-1", &format!("call write_file {command}"), None).await.unwrap();

    let waiting = chat.until("waiting_approval").await;
    assert!(matches!(shell.client.send("pip", "Pip", "turn-2", "more", None).await, Err(ApiError::Busy(_))));
    shell.client.decide("pip", waiting["callId"].as_str().unwrap(), Decision::Deny).await.unwrap();
    assert_eq!(chat.until("tool_result").await["status"], "denied");
    chat.until("turn_ended").await;
    assert!(!marker.exists());
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_that_was_already_running_stays_up() {
    let home = home();
    let mut owner = Shell::start(home.path(), Some(daemon()));
    let url = owner.connected().await;
    let mut guest = Shell::start(home.path(), None);
    assert_eq!(guest.connected().await, url);
    guest.quit().await;
    assert!(answers(&url).await);
    owner.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_daemon_is_reported() {
    let home = home();
    let mut shell = Shell::start(home.path(), None);
    timeout(SOON, shell.link.wait_for(|link| matches!(link, Link::Unavailable(_)))).await.unwrap().unwrap();
    assert!(matches!(shell.client.send("pip", "Pip", "turn-1", "hello", None).await, Err(ApiError::Unreachable(_))));
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn forgetting_a_bot_clears_its_conversation() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    shell.client.send("pip", "Pip", "turn-1", "hello", None).await.unwrap();
    let mut chat = shell.follow("pip");
    chat.until("turn_ended").await;
    shell.client.forget("pip").await.unwrap();
    while chat.next().await != Update::Cleared {}
    assert_eq!(chat.next().await, Update::Opening { last_seq: 0 });
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn forgetting_a_bot_stops_its_work() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let command = serde_json::json!({ "path": "ran", "content": "" });
    for bot in ["pip", "quill"] {
        shell.client.send(bot, bot, "turn-1", &format!("call write_file {command}"), None).await.unwrap();
        shell.follow(bot).until("waiting_approval").await;
    }
    let session = |bot| shell.client.sessions.get(bot).unwrap();
    let (pip, quill) = (session("pip"), session("quill"));

    shell.client.forget("pip").await.unwrap();
    shell.client.forget_all().await.unwrap();
    for (bot, held) in [("pip", pip), ("quill", quill)] {
        assert_eq!(shell.client.sessions.get(bot), None);
        shell.client.sessions.set(bot, &held).unwrap();
        assert_eq!(shell.follow(bot).until("turn_ended").await["status"], "cancelled");
    }
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn work_that_was_forgotten_while_agentd_was_down_stops_later() {
    let home = home();
    let mut first = Shell::start(home.path(), Some(daemon()));
    first.connected().await;
    let command = serde_json::json!({ "path": "ran", "content": "" });
    first.client.send("pip", "Pip", "turn-1", &format!("call write_file {command}"), None).await.unwrap();
    first.follow("pip").until("waiting_approval").await;
    let held = first.client.sessions.get("pip").unwrap();
    first.quit().await;

    let down = Shell::start(home.path(), None);
    down.client.forget("pip").await.unwrap();
    down.quit().await;

    let mut second = Shell::start(home.path(), Some(daemon()));
    second.connected().await;
    second.client.sessions.set("pip", &held).unwrap();
    assert_eq!(second.follow("pip").until("turn_ended").await["status"], "cancelled");
    second.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_script_that_is_missing_is_named() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(Launch::at(home.path().join("missing.js"))));
    let link = timeout(SOON, shell.link.wait_for(|link| matches!(link, Link::Unavailable(_)))).await.unwrap().unwrap().clone();
    let Link::Unavailable(reason) = link else { unreachable!() };
    assert!(reason.contains("Cannot find module") && reason.contains("missing.js"), "{reason}");
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_does_not_wait_for_a_daemon_that_hangs() {
    let home = home();
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = serde_json::json!({ "url": format!("http://{}", silent.local_addr().unwrap()) });
    fs::write(home.path().join("agentd/endpoint.json"), endpoint.to_string()).unwrap();
    fs::write(home.path().join("agentd/token"), "token").unwrap();
    let shell = Shell::start(home.path(), None);
    let _asked = timeout(SOON, silent.accept()).await.unwrap().unwrap();
    timeout(Duration::from_secs(2), shell.quit()).await.expect("the app must not wait for an answer");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_that_cannot_start_says_why() {
    let home = home();
    fs::write(home.path().join("agentd/config.json"), r#"{ "port": "high" }"#).unwrap();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    let link = timeout(SOON, shell.link.wait_for(|link| matches!(link, Link::Unavailable(_)))).await.unwrap().unwrap().clone();
    let Link::Unavailable(reason) = link else { unreachable!() };
    assert!(reason.contains("expected number") && reason.ends_with("at port"), "{reason}");
    shell.quit().await;
}
