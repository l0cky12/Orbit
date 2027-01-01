use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use skydocked_desktop::{
    agentd::{ApiError, Client, Decision, FollowUpAction, Launch, Link, Message, supervise},
    follow::{Update, follow, follow_run},
    library::downloads_folder,
    routines::{Listing, Outcome, Run},
    skills::SkillText,
    store::Sessions,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::{Child, ChildStdout, Command},
    sync::{mpsc, watch},
    task::JoinHandle,
    time::{sleep, timeout},
};

/// Starting agentd takes several times longer on a busy Windows computer.
const SOON: Duration = Duration::from_secs(if cfg!(windows) { 60 } else { 20 });
const LONGER_THAN_THE_FIRST_WAIT: Duration = Duration::from_secs(3);

fn message<'a>(turn_id: &'a str, text: &'a str) -> Message<'a> {
    Message { turn_id, text, selection: None, instructions: "", skill: None }
}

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
        let cleaning = client.clone();
        tokio::spawn(async move { cleaning.clean_up().await });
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

    async fn unavailable(&mut self) -> String {
        let link = timeout(SOON, self.link.wait_for(|link| matches!(link, Link::Unavailable(_)))).await.unwrap().unwrap();
        let Link::Unavailable(reason) = &*link else { unreachable!() };
        reason.clone()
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

    fn watch_run(&self, run: &Run) -> Conversation {
        self.watch_session(&run.session_id)
    }

    fn watch_session(&self, session: &str) -> Conversation {
        let (sender, updates) = mpsc::unbounded_channel();
        let (client, session) = (self.client.clone(), session.to_owned());
        tokio::spawn(async move { follow_run(&client, &session, |update| drop(sender.send(update))).await });
        Conversation { updates, events: Vec::new() }
    }

    async fn make(&self, bot: &str, prompt: &str) -> String {
        let routine = json!({ "title": "Report", "prompt": prompt, "schedule": { "kind": "interval", "everySeconds": 86400 } });
        self.client.create_routine(bot, &serde_json::from_value(routine).unwrap()).await.unwrap()
    }

    async fn listed(&self, wanted: impl Fn(&Listing) -> bool) -> Listing {
        timeout(SOON, async {
            loop {
                let listing = self.client.routines().await.unwrap();
                if wanted(&listing) {
                    return listing;
                }
                sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap()
    }
}

struct Conversation {
    updates: mpsc::UnboundedReceiver<Update>,
    events: Vec<Value>,
}

impl Conversation {
    async fn next(&mut self) -> Update {
        let update = timeout(SOON, self.updates.recv()).await.unwrap().unwrap();
        if let Update::Events { events, .. } = &update {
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

    async fn settled_card(&mut self) -> Value {
        loop {
            if let Some(card) = self.events.iter().find_map(|event| event.get("card")) {
                return card.clone();
            }
            self.next().await;
        }
    }

    fn kinds(&self) -> Vec<&str> {
        self.events.iter().filter_map(|event| event["kind"].as_str()).collect()
    }
}

fn built() -> PathBuf {
    let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
    assert!(built.is_file(), "build agentd first: npm run build");
    built
}

fn daemon() -> Launch {
    Launch::at(built())
}

fn recorded_daemon(home: &Path) -> Launch {
    let script = home.join("recorded.js");
    let (starts, main) = (json!(home.join("starts")), json!(url::Url::from_file_path(built()).unwrap().as_str()));
    fs::write(&script, format!("import fs from 'node:fs'; fs.appendFileSync({starts}, `${{process.pid}}\\n`);\nimport({main});\n"))
        .unwrap();
    Launch::at(script)
}

fn starts(home: &Path) -> Vec<u32> {
    let recorded = fs::read_to_string(home.join("starts")).unwrap_or_default();
    recorded.lines().map(|pid| pid.parse().unwrap()).collect()
}

fn signal(pid: u32, signal: Value) -> bool {
    std::process::Command::new("node")
        .args(["-e", "process.kill(Number(process.argv[1]), JSON.parse(process.argv[2]))", &pid.to_string(), &signal.to_string()])
        .output()
        .unwrap()
        .status
        .success()
}

fn home() -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    fs::create_dir(home.path().join("agentd")).unwrap();
    fs::write(home.path().join("agentd/config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
    home
}

const FAKE_TOKEN: &str = "fake-daemon-token-0123456789";
const FAKE_KEY: &str = "fake-provider-key-0123456789";

/// Answers every request like a healthy daemon and prints what it got, until its input closes.
const SQUATTER: &str = r#"
    use IO::Socket::INET; use IO::Select; $| = 1;
    my $server = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => $ARGV[0], Listen => 9, ReuseAddr => 1) or die $@;
    print $server->sockport, "\n";
    my $ready = IO::Select->new($server, \*STDIN);
    while (!grep { $_ == \*STDIN } (my @ready = $ready->can_read)) {
        my $client = $server->accept; sysread $client, my $request, 65536; print $request;
        print $client "HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: 2\r\n\r\n{}";
    }
"#;

/// A fake daemon that another user of this computer runs.
struct Squatter {
    process: Child,
    output: BufReader<ChildStdout>,
    url: String,
}

impl Squatter {
    /// `SKYDOCKED_TEST_OTHER_USER` is the start of a command that runs a program as another user, with the network of this one.
    async fn listen(port: u16) -> Option<Self> {
        let as_other_user = match env::var("SKYDOCKED_TEST_OTHER_USER") {
            Ok(command) => command,
            #[cfg(unix)]
            Err(_) => "sudo -n -u nobody".to_owned(),
            #[cfg(windows)]
            Err(_) => {
                eprintln!("another Windows account requires SKYDOCKED_TEST_OTHER_USER");
                return None;
            }
        };
        let mut words = as_other_user.split_whitespace();
        let mut command = Command::new(words.next().unwrap());
        command.args(words).args(["perl", "-e", SQUATTER, &port.to_string()]).stdin(Stdio::piped()).stdout(Stdio::piped());
        let mut process = command.spawn().ok()?;
        let mut output = BufReader::new(process.stdout.take().unwrap());
        let mut port = String::new();
        timeout(SOON, output.read_line(&mut port)).await.unwrap().unwrap();
        if port.is_empty() {
            assert!(env::var_os("CI").is_none(), "CI must be able to run a program as another user");
            eprintln!("skipped: `{as_other_user}` cannot run a program as another user");
            return None;
        }
        Some(Self { process, output, url: format!("http://127.0.0.1:{}", port.trim()) })
    }

    async fn requests(mut self) -> String {
        assert!(answers(&self.url).await, "the fake daemon must still answer");
        drop(self.process.stdin.take());
        let mut requests = String::new();
        timeout(SOON, self.output.read_to_string(&mut requests)).await.unwrap().unwrap();
        self.process.wait().await.unwrap();
        assert!(requests.contains("GET /v1/health"), "the fake daemon must record what it gets");
        requests
    }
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

    first.client.send("pip", "Pip", &message("turn-1", "hello")).await.unwrap();
    first.client.send("pip", "Pip", &message("turn-1", "hello")).await.unwrap();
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
    shell.client.send("pip", "Pip", &message("turn-1", &format!("call write_file {command}"))).await.unwrap();

    let waiting = chat.until("waiting_approval").await;
    assert!(matches!(shell.client.send("pip", "Pip", &message("turn-2", "more")).await, Err(ApiError::Busy(_))));
    shell.client.decide("pip", waiting["callId"].as_str().unwrap(), Decision::Deny).await.unwrap();
    assert_eq!(chat.until("tool_result").await["status"], "denied");
    chat.until("turn_ended").await;
    assert!(!marker.exists());
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_question_card_is_settled_in_the_chat_of_a_bot_and_in_a_run() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let ask = r#"call ask_question {"questions":[{"id":"tea","prompt":"Which tea?","options":[{"id":"green","label":"Green"}]}]}"#;
    let answer = json!({ "state": "answered", "answers": [{ "questionId": "tea", "optionIds": ["green"] }] });
    let mut chat = shell.follow("pip");
    shell.client.send("pip", "Pip", &message("turn-1", ask)).await.unwrap();
    let call = chat.until("tool_call").await["callId"].as_str().unwrap().to_owned();
    chat.until("turn_ended").await;
    let wrong = json!({ "state": "answered", "answers": [] });
    assert!(
        matches!(shell.client.settle_question_card("pip", false, &call, wrong).await, Err(ApiError::Refused(why)) if why.contains("Which tea?"))
    );
    shell.client.settle_question_card("pip", false, &call, answer.clone()).await.unwrap();
    shell.client.settle_question_card("pip", false, &call, json!({ "state": "dismissed" })).await.unwrap();
    assert_eq!(chat.settled_card().await, json!({ "callId": call, "state": "answered", "answers": answer["answers"] }));

    let id = shell.make("pip", ask).await;
    let run = shell.client.run_routine(&id).await.unwrap();
    let mut events = shell.watch_run(&run);
    let call = events.until("tool_call").await["callId"].as_str().unwrap().to_owned();
    events.until("turn_ended").await;
    shell.client.settle_question_card(&run.session_id, true, &call, json!({ "state": "dismissed" })).await.unwrap();
    assert_eq!(events.settled_card().await["state"], "dismissed");
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_bot_has_its_own_instructions_and_its_own_memory() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let (mut pip, mut marlow) = (shell.follow("pip"), shell.follow("marlow"));
    let write = format!("call memory_write {}", json!({ "fact": "the pilot boat is red" }));
    let said = Message { instructions: "Answer like a ship pilot.", ..message("turn-1", &write) };
    shell.client.send("pip", "Pip", &said).await.unwrap();
    let waiting = pip.until("waiting_approval").await;
    shell.client.decide("pip", waiting["callId"].as_str().unwrap(), Decision::Approve).await.unwrap();
    pip.until("turn_ended").await;
    assert_eq!(pip.until("turn_started").await["persona"], json!({ "id": "pip", "instructions": "Answer like a ship pilot." }));
    let saved = shell.client.memories("").await.unwrap();
    assert_eq!(saved.iter().map(|memory| memory.scope.as_deref()).collect::<Vec<_>>(), [Some("pip")]);

    let asked = Message { instructions: "Answer in rhyme.", ..message("turn-1", "recall boat") };
    shell.client.send("marlow", "Marlow", &asked).await.unwrap();
    marlow.until("turn_ended").await;
    assert_eq!(marlow.until("assistant_message").await["content"][0]["text"], "nothing about boat");
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_that_is_named_before_its_first_message_keeps_one_session_with_that_name() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let mut chat = shell.follow("chief-of-staff");
    shell.client.open_session("chief-of-staff", "Pip").await.unwrap();
    assert_eq!(chat.until("session_created").await["title"], "Pip");

    shell.client.open_session("chief-of-staff", "Pip").await.unwrap();
    shell.client.send("chief-of-staff", "Pip", &message("turn-1", "hello")).await.unwrap();
    chat.until("turn_ended").await;
    assert_eq!(chat.kinds().iter().filter(|kind| **kind == "session_created").count(), 1);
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
    shell.unavailable().await;
    assert!(matches!(shell.client.send("pip", "Pip", &message("turn-1", "hello")).await, Err(ApiError::Unreachable(_))));
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn queued_messages_keep_their_bot_and_approval_until_the_owner_cancels() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    shell.client.open_session("ada", "Ada").await.unwrap();
    let write = r#"call write_file {"path":"ran","content":"fixture"}"#;
    shell.client.send("pip", "Pip", &message("blocked", write)).await.unwrap();
    let waiting = shell.follow("pip").until("waiting_approval").await;
    let session = shell.client.sessions.get("pip").unwrap();
    let token = fs::read_to_string(home.path().join("agentd/token")).unwrap();
    let api = reqwest::Client::new();
    let queued = json!({"id": "next", "text": "Count the seats"});
    let next = FollowUpAction::Enqueue { id: "next".into(), text: "Count the seats".into(), selection: None };
    let answer = shell.client.chat_follow_ups("pip", Some(&session), next).await.unwrap().unwrap();
    let reviewed = |answer: &Value| {
        let revision = answer["messages"][0]["revision"].as_str().unwrap();
        assert!(!revision.is_empty());
        json!({"id": "next", "text": "Count the seats", "revision": revision})
    };
    assert_eq!(answer["messages"], json!([reviewed(&answer)]));
    assert!(matches!(shell.client.forget("pip").await, Err(ApiError::Queued(bot)) if bot == "pip"));
    assert!(matches!(shell.client.forget_all(vec![]).await, Err(ApiError::Queued(bot)) if bot == "pip"));
    assert!(shell.client.sessions.get("ada").is_some());
    shell.quit().await;

    let mut again = Shell::start(home.path(), Some(daemon()));
    let url = again.connected().await;
    assert_eq!(again.client.sessions.get("pip").as_ref(), Some(&session));
    assert_eq!(again.follow("pip").until("waiting_approval").await["callId"], waiting["callId"]);
    let path = format!("{url}/v1/sessions/{session}/follow-ups");
    let held = again.client.chat_follow_ups("pip", None, FollowUpAction::Read).await.unwrap().unwrap();
    assert_eq!(held, json!({"sessionId": session, "paused": true, "messages": [reviewed(&held)]}));
    let edit = |text: &str| FollowUpAction::Edit {
        id: "next".into(),
        text: text.into(),
        revision: held["messages"][0]["revision"].as_str().unwrap().into(),
    };
    let changed = again.client.chat_follow_ups("pip", Some(&session), edit("Count the rows")).await.unwrap().unwrap();
    assert_eq!(changed["messages"][0]["text"], "Count the rows");
    let stale = again.client.chat_follow_ups("pip", Some(&session), edit("Count the tables")).await;
    assert!(matches!(stale, Err(ApiError::Busy(_))));
    assert!(matches!(again.client.forget_all(vec![]).await, Err(ApiError::Queued(bot)) if bot == "pip"));
    again.client.forget("ada").await.unwrap();
    let cancel = FollowUpAction::Cancel { id: "next".into() };
    let answer = again.client.chat_follow_ups("pip", Some(&session), cancel).await.unwrap().unwrap();
    assert_eq!(answer["messages"], json!([]));
    again.client.forget("pip").await.unwrap();
    assert!(again.client.sessions.get("pip").is_none());
    let late = api.post(&path).bearer_auth(token.trim()).json(&queued).send().await.unwrap();
    assert_eq!(late.status(), 409);
    assert!(!home.path().join("agentd/workspace/ran").exists());
    again.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_local_save_does_not_close_the_queue_of_a_bot_that_stays_visible() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    let url = shell.connected().await;
    shell.client.open_session("pip", "Pip").await.unwrap();
    let session = shell.client.sessions.get("pip").unwrap();
    let file = home.path().join("sessions.json");
    let saved = fs::read(&file).unwrap();
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    assert!(matches!(shell.client.forget_all(vec![]).await, Err(ApiError::Storage(_))));
    assert_eq!(shell.client.sessions.get("pip").as_deref(), Some(session.as_str()));
    fs::remove_dir(&file).unwrap();
    fs::write(file, saved).unwrap();
    let token = fs::read_to_string(home.path().join("agentd/token")).unwrap();
    let path = format!("{url}/v1/sessions/{session}/follow-ups");
    let queued = json!({"id": "after-failed-save", "text": "Can still queue"});
    let response = reqwest::Client::new().post(path).bearer_auth(token.trim()).json(&queued).send().await.unwrap();
    assert_eq!(response.status(), 202);
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_interrupted_removal_reopens_only_the_saved_chats_after_restart() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    let url = shell.connected().await;
    shell.client.open_session("pip", "Pip").await.unwrap();
    let session = shell.client.sessions.get("pip").unwrap();
    let file = home.path().join("sessions.json");
    let mut saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    let operation = "6a896c0f-2018-4b62-97d4-e97650942066";
    saved["pendingRetirement"] = json!(operation);
    fs::write(&file, saved.to_string()).unwrap();
    let token = fs::read_to_string(home.path().join("agentd/token")).unwrap();
    let api = reqwest::Client::new();
    let body = json!({"sessionIds": [session], "operationId": operation});
    let response = api.post(format!("{url}/v1/desktop/retire-queues")).bearer_auth(token.trim()).json(&body).send().await.unwrap();
    assert_eq!(response.status(), 200);
    shell.quit().await;

    // The host committed, but Skydocked never got the answer and still has Pip on disk.
    let mut again = Shell::start(home.path(), Some(daemon()));
    let url = again.connected().await;
    let mut changes = again.client.sessions.watch();
    timeout(SOON, async {
        while fs::read_to_string(&file).unwrap().contains(operation) {
            changes.changed().await.unwrap();
        }
    })
    .await
    .unwrap();
    assert_eq!(again.client.sessions.get("pip").as_ref(), Some(&session));
    let queued = json!({"id": "after-restart", "text": "Can still queue"});
    let path = format!("{url}/v1/sessions/{session}/follow-ups");
    assert_eq!(api.post(path).bearer_auth(token.trim()).json(&queued).send().await.unwrap().status(), 202);
    again.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn forgetting_a_bot_clears_its_conversation() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    shell.client.send("pip", "Pip", &message("turn-1", "hello")).await.unwrap();
    let mut chat = shell.follow("pip");
    chat.until("turn_ended").await;
    shell.client.forget("pip").await.unwrap();
    while chat.next().await != Update::Cleared {}
    assert_eq!(timeout(SOON, chat.updates.recv()).await.unwrap(), None);
    assert!(matches!(shell.client.open_session("pip", "Pip").await, Err(ApiError::Missing(_))));
    assert_eq!(shell.client.sessions.get("pip"), None);
    shell.quit().await;
}

#[tokio::test]
async fn a_stale_session_cannot_restart_a_removed_bot_subscription() {
    let home = home();
    let sessions = Sessions::open(home.path().join("sessions.json")).unwrap();
    sessions.forget("pip").unwrap();
    sessions.set("pip", "stale").unwrap();
    let (_link, linked) = watch::channel(Link::Connecting);
    let client = Client::new(linked, sessions);
    let mut updates = Vec::new();
    timeout(SOON, follow(&client, "pip", |update| updates.push(update))).await.unwrap();
    assert_eq!(updates, [Update::Opening { last_seq: 0 }]);
}

#[tokio::test(flavor = "multi_thread")]
async fn forgetting_a_bot_stops_its_work() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let command = serde_json::json!({ "path": "ran", "content": "" });
    for bot in ["pip", "quill"] {
        shell.client.send(bot, bot, &message("turn-1", &format!("call write_file {command}"))).await.unwrap();
        shell.follow(bot).until("waiting_approval").await;
    }
    let session = |bot| shell.client.sessions.get(bot).unwrap();
    let (pip, quill) = (session("pip"), session("quill"));

    shell.client.forget("pip").await.unwrap();
    shell.client.forget_all(vec![]).await.unwrap();
    for (bot, held) in [("pip", pip), ("quill", quill)] {
        assert_eq!(shell.client.sessions.get(bot), None);
        assert_eq!(shell.watch_session(&held).until("turn_ended").await["status"], "cancelled");
    }
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn offline_removal_keeps_the_chat_and_cleans_up_old_forgotten_work_later() {
    let home = home();
    let mut first = Shell::start(home.path(), Some(daemon()));
    first.connected().await;
    let command = serde_json::json!({ "path": "ran", "content": "" });
    first.client.send("pip", "Pip", &message("turn-1", &format!("call write_file {command}"))).await.unwrap();
    first.follow("pip").until("waiting_approval").await;
    let held = first.client.sessions.get("pip").unwrap();
    first.quit().await;

    let down = Shell::start(home.path(), None);
    assert!(matches!(down.client.forget("pip").await, Err(ApiError::Unreachable(_))));
    assert!(matches!(down.client.forget_all(vec![]).await, Err(ApiError::Unreachable(_))));
    assert_eq!(down.client.sessions.get("pip").as_ref(), Some(&held));
    // Older desktops could have saved an offline deletion before this safeguard existed.
    down.client.sessions.forget("pip").unwrap();
    down.quit().await;

    let mut second = Shell::start(home.path(), Some(daemon()));
    second.connected().await;
    assert_eq!(second.watch_session(&held).until("turn_ended").await["status"], "cancelled");
    assert_eq!(second.client.sessions.get("pip"), None);
    second.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_script_that_is_missing_is_named() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(Launch::at(home.path().join("missing.js"))));
    let reason = shell.unavailable().await;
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
    let reason = shell.unavailable().await;
    assert!(reason.contains("expected number") && reason.ends_with("at port"), "{reason}");
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_is_saved_replaced_and_deleted_without_being_shown() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let secrets = || {
        let read = |name: &str| fs::read_to_string(home.path().join("agentd").join(name)).unwrap_or_default();
        read("secrets.json") + &read("provider-keys.enc")
    };
    let mut replies = String::new();
    for key in ["fake-key-number-one", "fake-key-number-two"] {
        let saved = serde_json::to_value(shell.client.save_key("xai", key).await.unwrap()).unwrap();
        assert_eq!((&saved["key"]["configured"], &saved["key"]["source"]), (&json!(true), &json!("provider-keys.enc")));
        assert!(!secrets().contains(key));
        let overview = serde_json::to_value(shell.client.providers(false).await.unwrap()).unwrap();
        assert!(overview["api"].as_array().unwrap().contains(&saved));
        replies += &format!("{saved}{overview}");
    }
    let refused = shell.client.save_key("xai", "fake key with spaces").await.unwrap_err();
    assert!(matches!(refused, ApiError::Refused(_)), "{refused:?}");
    let deleted = serde_json::to_value(shell.client.delete_key("xai").await.unwrap()).unwrap();
    assert_eq!((&deleted["key"]["configured"], &deleted["key"]["source"]), (&json!(false), &Value::Null));
    assert!(!secrets().contains("fake-key"));
    replies += &format!("{refused:?}{deleted}");
    assert!(!replies.contains("fake-key") && !replies.contains("fake key"), "{replies}");
    shell.quit().await;
}

/// The daemon with a home of its own, so that it does not find the skills on the computer that runs the test.
fn daemon_without_the_users_skills(home: &Path) -> Launch {
    let script = home.join("elsewhere.js");
    let (user_home, main) = (json!(home), json!(url::Url::from_file_path(built()).unwrap().as_str()));
    let settings = json!(["CLAUDE_CONFIG_DIR", "CODEX_HOME", "GROK_HOME", "OPENCODE_CONFIG_DIR", "XDG_CONFIG_HOME"]);
    fs::write(
        &script,
        format!("process.env.HOME = {user_home}; if (process.platform === 'win32') process.env.USERPROFILE = process.env.HOME;\nfor (const name of {settings}) delete process.env[name];\nimport({main});\n"),
    )
    .unwrap();
    Launch::at(script)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_skill_is_created_changed_and_deleted_on_disk() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon_without_the_users_skills(home.path())));
    shell.connected().await;
    let client = &shell.client;
    let text = |instructions: &str| SkillText {
        name: "Weekly report".into(),
        description: "Use on Fridays.".into(),
        instructions: instructions.into(),
    };
    let shown = |instructions: &str| {
        json!({
            "slug": "weekly-report", "name": "Weekly report", "description": "Use on Fridays.",
            "instructions": instructions, "files": [],
        })
    };
    let file = home.path().join("agentd/skills/weekly-report/SKILL.md");

    let made = client.create_skill("weekly-report", &text("List the wins.")).await.unwrap();
    assert_eq!(serde_json::to_value(made).unwrap(), shown("List the wins."));
    let taken = client.create_skill("weekly-report", &text("Replace it.")).await.unwrap_err();
    assert!(matches!(taken, ApiError::Busy(_)), "{taken:?}");
    client.save_skill("weekly-report", &text("List the losses.")).await.unwrap();
    assert_eq!(serde_json::to_value(client.skill("weekly-report").await.unwrap()).unwrap(), shown("List the losses."));
    assert!(fs::read_to_string(&file).unwrap().contains("List the losses."));
    assert_eq!(
        serde_json::to_value(client.skills().await.unwrap()).unwrap(),
        json!({
            "skills": [{ "slug": "weekly-report", "name": "Weekly report", "description": "Use on Fridays." }], "broken": [],
        })
    );

    let outside = client.save_skill("../weekly-report", &text("Leave the folder.")).await.unwrap_err();
    assert!(matches!(outside, ApiError::Refused(_)), "{outside:?}");
    client.delete_skill("weekly-report").await.unwrap();
    client.delete_skill("weekly-report").await.unwrap();
    assert!(!file.exists());
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_provider_skill_is_on_until_the_user_turns_it_off_and_a_refresh_finds_new_ones() {
    let home = home();
    let install = |slug: &str, name: &str| {
        let folder = home.path().join(".claude").join("skills").join(slug);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("SKILL.md"), format!("---\nname: {name}\ndescription: Use for {name}.\n---\nDo {name}.\n")).unwrap();
        folder
    };
    let folder = install("trip-plan", "trips");
    fs::write(folder.join("packing.md"), "Pack light.").unwrap();
    let mut shell = Shell::start(home.path(), Some(daemon_without_the_users_skills(home.path())));
    shell.connected().await;
    let client = &shell.client;
    let usable = async || serde_json::to_value(client.skills().await.unwrap()).unwrap()["skills"].clone();

    let pulled = serde_json::to_value(client.pulled_skills().await.unwrap()).unwrap();
    let id = pulled["skills"][0]["id"].as_str().unwrap();
    assert_eq!(
        pulled,
        json!({
            "skills": [{
                "id": id, "slug": "trip-plan", "name": "trips", "description": "Use for trips.", "provider": "Claude Code",
                "folder": folder, "summary": "Use for trips.", "category": "other", "others": [], "enabled": true, "bots": null,
            }],
            "broken": [],
            "groups": pulled["groups"],
            "obsidian": pulled["obsidian"],
            "isSorting": pulled["isSorting"],
        })
    );
    assert_eq!(pulled["groups"]["work"], json!({ "enabled": true, "bots": null }));
    assert_eq!(pulled["obsidian"][0], json!({ "slug": "defuddle", "enabled": true, "bots": null }));
    let shown = json!([{ "slug": "trip-plan", "name": "trips", "description": "Use for trips.", "provider": "Claude Code" }]);
    assert_eq!(usable().await, shown);
    assert_eq!(
        serde_json::to_value(client.pulled_skill(id).await.unwrap()).unwrap(),
        json!({
            "source": "---\nname: trips\ndescription: Use for trips.\n---\nDo trips.\n",
            "files": [{ "name": "packing.md", "text": "Pack light." }],
        })
    );

    let off = json!({ "kind": "skill", "slug": "trip-plan", "enabled": false });
    let changed = serde_json::to_value(client.change_skill_access(off).await.unwrap()).unwrap();
    assert_eq!(changed["skills"][0]["enabled"], false);
    assert_eq!(usable().await, json!([]));
    let unknown = client.change_skill_access(json!({ "kind": "group", "group": "work", "bots": ["nobody"] })).await.unwrap_err();
    assert!(matches!(unknown, ApiError::Refused(_)), "{unknown:?}");

    install("weekly-report", "reports");
    let refreshed = serde_json::to_value(client.refresh_pulled_skills().await.unwrap()).unwrap();
    let enabled: Vec<_> = refreshed["skills"].as_array().unwrap().iter().map(|skill| (&skill["slug"], &skill["enabled"])).collect();
    assert_eq!(enabled, [(&json!("trip-plan"), &json!(false)), (&json!("weekly-report"), &json!(true))]);
    let gone = client.pulled_skill("missing").await.unwrap_err();
    assert!(matches!(gone, ApiError::Missing(_)), "{gone:?}");
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_workspace_file_is_listed_previewed_saved_and_deleted() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let client = &shell.client;
    let workspace = home.path().join("agentd/workspace");
    let downloads = home.path().join("Downloads");
    fs::create_dir(workspace.join("reports")).unwrap();
    fs::write(workspace.join("reports/q&a 1.md"), "# Answers").unwrap();
    let path = "reports/q&a 1.md";

    let listed = serde_json::to_value(client.library_files().await.unwrap()).unwrap();
    assert_eq!((&listed["files"][0]["path"], &listed["files"][0]["size"], &listed["truncated"]), (&json!(path), &json!(9), &json!(false)));
    let shown = serde_json::to_value(client.preview_library_file(path).await.unwrap()).unwrap();
    assert_eq!(shown, json!({ "file": listed["files"][0], "preview": { "kind": "text", "text": "# Answers", "truncated": false } }));

    let pdf = "reports/q&a 1.pdf";
    fs::write(workspace.join(pdf), b"%PDF-1.4").unwrap();
    assert_eq!(client.library_document(pdf).await.unwrap(), b"%PDF-1.4");
    assert!(client.library_document(path).await.is_err());
    fs::File::create(workspace.join(pdf)).unwrap().set_len(5_000_001).unwrap();
    assert!(client.library_document(pdf).await.is_err());
    fs::remove_file(workspace.join(pdf)).unwrap();

    let first = client.save_library_file(path, &downloads).await.unwrap();
    fs::write(&first, "mine now").unwrap();
    let second = client.save_library_file(path, &downloads).await.unwrap();
    assert_eq!((&first, &second), (&downloads.join("q&a 1.md"), &downloads.join("q&a 1 (1).md")));
    assert_eq!((fs::read_to_string(first).unwrap(), fs::read_to_string(&second).unwrap()), ("mine now".into(), "# Answers".into()));
    #[cfg(unix)]
    assert_eq!(fs::metadata(second).unwrap().permissions().mode() & 0o600, 0o600);
    #[cfg(windows)]
    assert!(!fs::metadata(second).unwrap().permissions().readonly());

    let outside = client.save_library_file("../token", &downloads).await.unwrap_err();
    assert!(matches!(outside, ApiError::Refused(_)), "{outside:?}");
    let missing = client.preview_library_file("reports/gone.md").await.unwrap_err();
    assert!(matches!(missing, ApiError::Missing(_)), "{missing:?}");
    assert_eq!(fs::read_dir(&downloads).unwrap().count(), 2);

    client.delete_library_file(path).await.unwrap();
    client.delete_library_file(path).await.unwrap();
    assert!(!workspace.join(path).exists());
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_for_a_message_is_saved_in_the_workspace() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let bytes = b"\0\xff# Answers\r\n";
    let path = shell.client.save_attachment("../q&a +1%é.bin", bytes).await.unwrap();
    assert!(path.starts_with("attachments/") && path.ends_with("/_.._q&a +1%é.bin"), "{path}");
    assert_eq!(fs::read(home.path().join("agentd/workspace").join(&path)).unwrap(), bytes);
    let refused = shell.client.save_attachment("empty.md", &[]).await.unwrap_err();
    assert!(matches!(refused, ApiError::Refused(_)), "{refused:?}");
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_that_is_cut_short_during_a_save_leaves_nothing_behind() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let downloads = home.path().join("Downloads");
    let large = fs::File::create(home.path().join("agentd/workspace/large.log")).unwrap();
    large.set_len(500_000_000).unwrap();
    let cut_short = async {
        while fs::read_dir(&downloads).map_or(0, Iterator::count) == 0 {
            sleep(Duration::from_millis(1)).await;
        }
        large.set_len(10).unwrap();
    };
    let (saved, ()) =
        timeout(SOON, async { tokio::join!(shell.client.save_library_file("large.log", &downloads), cut_short) }).await.unwrap();
    assert!(saved.is_err(), "{saved:?}");
    assert_eq!(fs::read_dir(&downloads).unwrap().count(), 0);
    shell.quit().await;
}

#[test]
fn saved_files_go_to_the_folder_the_desktop_names_and_else_to_downloads_in_the_home_folder() {
    let (named, home) = (PathBuf::from("/data/Saved"), PathBuf::from("/home/sam"));
    assert_eq!(downloads_folder(Some(named.clone()), Some(home.clone())).unwrap(), named);
    assert_eq!(downloads_folder(None, Some(home)).unwrap(), Path::new("/home/sam/Downloads"));
    assert!(matches!(downloads_folder(None, None), Err(ApiError::Storage(_))));
}

#[tokio::test(flavor = "multi_thread")]
async fn diagnostics_are_redacted_and_work_with_and_without_a_running_daemon() {
    let home = home();
    // The daemon keeps its place in agentd.log, so its next line could land inside one that is planted there.
    let (agentd, log) = (home.path().join("agentd"), home.path().join("planted.log"));
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    shell.client.save_key("xai", FAKE_KEY).await.unwrap();
    let token = fs::read_to_string(agentd.join("token")).unwrap();
    let line = json!({ "level": "error", "message": "request failed", "error": format!("it said {FAKE_KEY} and {token}") });
    fs::write(&log, format!("{line}\n")).unwrap();

    let running = daemon().diagnostics(&agentd, Some(&log)).await.unwrap();
    shell.quit().await;
    let stopped = daemon().diagnostics(&agentd, Some(&log)).await.unwrap();
    for (text, state) in [(running, "running"), (stopped, "stopped")] {
        let report: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(report["daemon"]["state"], state);
        assert_eq!(report["log"]["entries"][0]["message"], "request failed");
        assert!(!text.contains(FAKE_KEY) && !text.contains(token.trim()), "{text}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn output_that_is_not_a_finished_report_is_never_passed_on() {
    let home = home();
    let script = home.path().join("other.js");
    for body in [
        format!("console.log('{FAKE_KEY}')"),
        format!("console.log('{{}}'); console.error('{FAKE_KEY}'); process.exitCode = 1"),
        format!("throw new Error('{FAKE_KEY}')"),
    ] {
        fs::write(&script, body).unwrap();
        let refused = Launch::at(script.clone()).diagnostics(home.path(), Some(&home.path().join("agentd.log"))).await.unwrap_err();
        assert!(matches!(&refused, ApiError::Refused(message) if message == "agentd gave no report"), "{refused:?}");
    }
    let missing = Launch::at(home.path().join("missing")).diagnostics(home.path(), Some(&home.path().join("agentd.log"))).await;
    assert!(matches!(missing, Err(ApiError::Unreachable(_))), "{missing:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_routine_keeps_its_bot_and_its_runs_after_a_restart() {
    let home = home();
    let mut first = Shell::start(home.path(), Some(daemon()));
    first.connected().await;
    let id = first.make("pip", "hello").await;
    let change = json!({ "title": "Digest", "paused": true, "schedule": { "kind": "cron", "expression": "0 9 * * 1-5" } });
    first.client.update_routine(&id, &serde_json::from_value(change).unwrap()).await.unwrap();
    let run = first.client.run_routine(&id).await.unwrap();
    first.watch_run(&run).until("turn_ended").await;
    let before = first.listed(|listing| listing.runs.iter().any(|run| run.outcome == Outcome::Completed)).await;
    first.quit().await;

    let mut second = Shell::start(home.path(), Some(daemon()));
    second.connected().await;
    let after = second.client.routines().await.unwrap();
    assert_eq!(after, before);
    let routine = &after.routines[0];
    assert_eq!((routine.bot_id.as_deref(), &*routine.title, &*routine.prompt, routine.paused), (Some("pip"), "Digest", "hello", true));
    second.client.delete_routine(&id, None).await.unwrap();
    assert_eq!(second.client.routines().await.unwrap(), Listing { routines: vec![], runs: vec![] });
    second.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_waits_for_a_decision_or_stops() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    shell.connected().await;
    let marker = home.path().join("agentd/workspace/ran");
    let id = shell.make("pip", r#"call write_file {"path":"ran","content":""}"#).await;

    let denied = shell.client.run_routine(&id).await.unwrap();
    let mut events = shell.watch_run(&denied);
    let call = events.until("waiting_approval").await["callId"].as_str().unwrap().to_owned();
    assert_eq!(shell.client.routines().await.unwrap().runs[0].outcome, Outcome::WaitingApproval);
    assert!(matches!(shell.client.run_routine(&id).await, Err(ApiError::Busy(_))));
    shell.client.decide_run(&denied.session_id, &call, Decision::Deny).await.unwrap();
    assert_eq!(events.until("tool_result").await["status"], "denied");
    events.until("turn_ended").await;
    assert!(!marker.exists());

    let approved = shell.client.run_routine(&id).await.unwrap();
    let mut events = shell.watch_run(&approved);
    let call = events.until("waiting_approval").await["callId"].as_str().unwrap().to_owned();
    shell.client.decide_run(&approved.session_id, &call, Decision::Approve).await.unwrap();
    events.until("turn_ended").await;
    assert!(marker.exists());

    let stopped = shell.client.run_routine(&id).await.unwrap();
    let mut events = shell.watch_run(&stopped);
    events.until("waiting_approval").await;
    shell.client.stop_run(&stopped.session_id, &stopped.id).await.unwrap();
    assert_eq!(events.until("turn_ended").await["status"], "cancelled");
    let listing = shell.listed(|listing| listing.runs[0].outcome == Outcome::Stopped).await;
    assert_eq!(listing.runs.iter().map(|run| &run.id).collect::<Vec<_>>(), [&stopped.id, &approved.id, &denied.id]);
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_routines_of_a_deleted_bot_are_deleted_even_when_agentd_was_down() {
    let home = home();
    let mut first = Shell::start(home.path(), Some(daemon()));
    first.connected().await;
    let gone = first.make("pip", "hello").await;
    let kept = first.make("quill", "hello").await;
    first.quit().await;

    let offline = Shell::start(home.path(), None);
    offline.client.forget("pip").await.unwrap();
    offline.quit().await;

    let mut second = Shell::start(home.path(), Some(daemon()));
    let url = second.connected().await;
    let ids = |listing: Listing| listing.routines.into_iter().map(|routine| routine.id).collect::<Vec<_>>();
    assert_eq!(ids(second.client.routines().await.unwrap()), [&*kept]);
    let token = fs::read_to_string(home.path().join("agentd/token")).unwrap();
    let asked = reqwest::Client::new();
    timeout(SOON, async {
        while asked.get(format!("{url}/v1/routines/{gone}")).bearer_auth(token.trim()).send().await.unwrap().status() != 404 {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    second.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_killed_daemon_comes_back_after_a_longer_wait_each_time() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(recorded_daemon(home.path())));
    shell.connected().await;
    for (kills, wait) in [(1, 1), (2, 2), (3, 4)] {
        assert!(signal(*starts(home.path()).last().unwrap(), json!("SIGKILL")));
        shell.unavailable().await;
        let down = Instant::now();
        let url = shell.connected().await;
        assert!(down.elapsed() >= Duration::from_secs(wait), "restart {kills} came after {:?}", down.elapsed());
        assert!(answers(&url).await);
        assert_eq!(starts(home.path()).len(), kills + 1);
    }
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_that_finds_its_port_taken_is_not_restarted_in_a_tight_loop() {
    let home = home();
    let squatter = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = json!({ "port": squatter.local_addr().unwrap().port(), "provider": { "kind": "fake" } });
    fs::write(home.path().join("agentd/config.json"), config.to_string()).unwrap();
    let mut shell = Shell::start(home.path(), Some(recorded_daemon(home.path())));
    let reason = shell.unavailable().await;
    assert!(reason.contains("EADDRINUSE"), "{reason}");
    let failed = Instant::now();
    for (restarts, waited) in [(1, 1), (2, 1 + 2), (3, 1 + 2 + 4)] {
        let restarted = async {
            while starts(home.path()).len() <= restarts {
                sleep(Duration::from_millis(50)).await;
            }
        };
        timeout(SOON, restarted).await.unwrap();
        assert!(failed.elapsed() >= Duration::from_secs(waited), "restart {restarts} came after {:?}", failed.elapsed());
    }
    shell.quit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_stops_the_daemon_and_does_not_restart_it() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(recorded_daemon(home.path())));
    let url = shell.connected().await;
    let pid = starts(home.path())[0];
    shell.quit().await;
    assert!(!signal(pid, json!(0)));
    sleep(LONGER_THAN_THE_FIRST_WAIT).await;
    assert!(!answers(&url).await);
    assert_eq!(starts(home.path()).len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_while_a_restart_waits_cancels_the_restart() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(recorded_daemon(home.path())));
    shell.connected().await;
    assert!(signal(starts(home.path())[0], json!("SIGKILL")));
    shell.unavailable().await;
    shell.quit().await;
    sleep(LONGER_THAN_THE_FIRST_WAIT).await;
    assert_eq!(starts(home.path()).len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_supervisor_that_was_told_to_quit_starts_nothing() {
    let home = home();
    for _ in 0..20 {
        let (link, linked) = watch::channel(Link::Connecting);
        let (_quit, quitting) = watch::channel(true);
        let missing = Launch::at(home.path().join("missing"));
        supervise(home.path().join("agentd"), Some(missing), home.path().join("agentd.log"), link, quitting).await;
        assert!(matches!(*linked.borrow(), Link::Connecting));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fake_daemon_on_the_old_port_never_gets_the_token() {
    let Some(squatter) = Squatter::listen(0).await else { return };
    let home = home();
    let token = home.path().join("agentd/token");
    fs::write(&token, FAKE_TOKEN).unwrap();
    #[cfg(unix)]
    fs::set_permissions(&token, fs::Permissions::from_mode(0o600)).unwrap();
    fs::write(home.path().join("agentd/endpoint.json"), json!({ "url": squatter.url }).to_string()).unwrap();

    let mut shell = Shell::start(home.path(), Some(daemon()));
    assert_ne!(shell.connected().await, squatter.url);
    shell.client.save_key("xai", FAKE_KEY).await.unwrap();
    shell.quit().await;
    let requests = squatter.requests().await;
    assert!(!requests.contains(FAKE_TOKEN) && !requests.contains(FAKE_KEY), "{requests}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fake_daemon_that_takes_the_port_of_a_connected_one_gets_nothing() {
    let home = home();
    let mut shell = Shell::start(home.path(), Some(daemon()));
    let url = shell.connected().await;
    let (_link, not_yet_checked_again) = watch::channel(shell.link.borrow().clone());
    let client = Client::new(not_yet_checked_again, Sessions::open(home.path().join("sessions.json")).unwrap());
    client.providers(false).await.unwrap();
    let token = fs::read_to_string(home.path().join("agentd/token")).unwrap();
    shell.quit().await;
    let Some(squatter) = Squatter::listen(url.rsplit(':').next().unwrap().parse().unwrap()).await else { return };

    let key = client.save_key("xai", FAKE_KEY).await;
    let stream = client.stream("session", 0).await;
    let requests = squatter.requests().await;
    assert!(!requests.contains(token.trim()) && !requests.contains(FAKE_KEY), "{requests}");
    assert!(matches!(key, Err(ApiError::Unreachable(_))), "{key:?}");
    assert!(matches!(stream, Err(ApiError::Unreachable(_))), "{stream:?}");
}

#[cfg(target_os = "linux")]
mod stand_in;

/// The gateway answers only enrollment and sync. The real local daemon must continue to start the ACP process.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn custom_acp_stays_local_across_home_enrollment_and_restart() {
    use skydocked_desktop::{home::Connection, providers::Selection};

    let gateway = stand_in::Daemon::answering(|line| match line {
        "POST /v1/home/sync/login" => (200, json!({"account":{"id":"a1","email":"me@example.test"},"token":"os_device"})),
        "GET /v1/home/account" => (200, json!({"account":{"id":"a1","email":"me@example.test"}})),
        "GET /v1/home/sync" => (200, json!({"revision":0,"appearance":null})),
        "DELETE /v1/home/session" => (200, json!({"ok":true})),
        _ => (404, json!({})),
    })
    .await;
    let Link::Connected(endpoint) = gateway.client.link().borrow().clone() else { panic!("gateway offline") };
    let home = home();
    let program = home.path().join("program");
    fs::create_dir(&program).unwrap();
    fs::write(program.join("agent.mjs"), include_str!("../../test/stub-acp.mjs")).unwrap();
    fs::write(program.join("script.json"), "{}").unwrap();
    let launch = async || {
        let connection = Arc::new(Connection::open(home.path().to_owned(), home.path().join("agentd")).unwrap());
        let (quit, quitting) = watch::channel(false);
        let supervisor = tokio::spawn(connection.clone().supervise(Some(daemon()), quitting));
        let client = connection.client.clone();
        let mut shell = Shell { link: client.link(), client, quit, supervisor };
        shell.connected().await;
        (connection, shell)
    };
    async fn ask(shell: &Shell, bot: &'static str, selection: &Selection) {
        let mut chat = shell.follow(bot);
        let hello = Message { selection: Some(selection), ..message("turn-1", "hello") };
        shell.client.send(bot, bot, &hello).await.unwrap();
        assert_eq!(chat.until("turn_ended").await["status"], "completed");
        assert!(json!(chat.events).to_string().contains("heard hello on large"));
    }
    let (connection, shell) = launch().await;
    let config = json!({"name":"Personal","command":program.join("agent.mjs"),"directory":"isolated"});
    let added = json!(shell.client.add_agent(config).await.unwrap());
    let selection: Selection = serde_json::from_value(json!({"provider":added["provider"], "model":"large"})).unwrap();
    ask(&shell, "before", &selection).await;
    connection.login(&endpoint.url, "me@example.test", "sample").await.unwrap();
    let enrollment = connection.sync_status().unwrap();
    let session = enrollment["session"].as_str().unwrap();
    connection.sync(session, None).await.unwrap();
    let test = shell.client.manage_agent(&selection.provider, json!({"action":"test"})).await.unwrap();
    assert_eq!(json!(test)["models"], 2);
    ask(&shell, "during", &selection).await;
    shell.quit().await;
    drop(connection);

    let (connection, shell) = launch().await;
    assert_eq!(connection.sync_status().unwrap(), enrollment);
    ask(&shell, "restarted", &selection).await;
    connection.disconnect_sync(session).await.unwrap();
    ask(&shell, "after", &selection).await;
    shell.quit().await;
    assert!(gateway.asked().iter().all(|(line, _)| line.contains("/v1/home/")));
}
