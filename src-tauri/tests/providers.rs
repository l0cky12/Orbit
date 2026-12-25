use std::{
    fs,
    sync::{Arc, Mutex},
    time::Duration,
};

use orbit_desktop::{
    agentd::{ApiError, Client, Link, supervise},
    memories::{Category, NewMemory},
    providers::{Cli, LoginMethod, Selection},
    store::Sessions,
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    time::timeout,
};

const TOKEN: &str = "the-token-of-agentd";

#[derive(Clone, Debug, PartialEq)]
struct Request {
    line: String,
    authorization: String,
    body: Value,
}

/// Stands in for agentd: it records each request, and gives the answer of the route.
struct Daemon {
    client: Client,
    requests: Arc<Mutex<Vec<Request>>>,
    _home: tempfile::TempDir,
    _quit: watch::Sender<bool>,
}

impl Daemon {
    async fn answering(answer: impl Fn(&str) -> (u16, Value) + Send + Sync + 'static) -> Self {
        let home = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = json!({ "url": format!("http://{}", listener.local_addr().unwrap()) });
        fs::write(home.path().join("endpoint.json"), endpoint.to_string()).unwrap();
        fs::write(home.path().join("token"), TOKEN).unwrap();

        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let (request, stream) = read(stream).await;
                let (status, body) = match request.line.as_str() {
                    "GET /v1/health" => (200, json!({})),
                    line => answer(line),
                };
                if request.line != "GET /v1/health" {
                    seen.lock().unwrap().push(request);
                }
                write(stream, status, &body.to_string()).await;
            }
        });

        let (link, mut linked) = watch::channel(Link::Connecting);
        let (quit, quitting) = watch::channel(false);
        tokio::spawn(supervise(home.path().to_owned(), None, home.path().join("log"), link, quitting));
        timeout(Duration::from_secs(20), linked.wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
        let sessions = Sessions::open(home.path().join("sessions.json")).unwrap();
        let client = Client::new(linked, sessions);
        Self { client, requests, _home: home, _quit: quit }
    }

    fn asked(&self) -> Vec<(String, Value)> {
        self.requests.lock().unwrap().iter().map(|request| (request.line.clone(), request.body.clone())).collect()
    }
}

async fn read(mut stream: TcpStream) -> (Request, TcpStream) {
    let mut bytes = Vec::new();
    loop {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let header = |name: &str| {
                head.lines()
                    .filter_map(|line| line.split_once(": "))
                    .find(|(found, _)| found.eq_ignore_ascii_case(name))
                    .map(|(_, value)| value.to_owned())
            };
            let length = header("content-length").map_or(0, |length| length.parse().unwrap());
            if body.len() >= length {
                let line = head.lines().next().unwrap().trim_end_matches(" HTTP/1.1").to_owned();
                let request = Request {
                    line,
                    authorization: header("authorization").unwrap_or_default(),
                    body: serde_json::from_str(body).unwrap_or_default(),
                };
                return (request, stream);
            }
        }
        let mut chunk = [0; 4096];
        let count = stream.read(&mut chunk).await.unwrap();
        assert_ne!(count, 0, "the request ended early");
        bytes.extend_from_slice(&chunk[..count]);
    }
}

async fn write(mut stream: TcpStream, status: u16, body: &str) {
    let head = format!(
        "HTTP/1.1 {status} Answer\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(body.as_bytes()).await.unwrap();
}

fn login(url: &str) -> Value {
    json!({ "state": "pending", "method": "browser", "url": url, "code": null, "acceptsCode": true, "error": null, "startedAt": "2026-12-23T10:00:00.000Z" })
}

fn install(output: &str) -> Value {
    json!({ "state": "failed", "output": output, "error": "the installation stopped with exit code 1", "startedAt": "2026-12-23T10:00:00.000Z" })
}

fn claude(login: &Value, run: &Value) -> Value {
    json!({
        "provider": "claude-cli", "name": "Claude Code", "path": "/usr/bin/claude", "version": "2.1.0", "signedIn": null, "worksSignedOut": false,
        "models": [{ "id": "opus", "name": "Opus", "efforts": ["low", "extra_high"], "defaultEffort": null }], "login": login,
        "problem": null, "methods": ["browser"], "install": { "command": "npm install --global --prefix ~/.local @anthropic-ai/claude-code", "run": run },
    })
}

/// The app can update while the agentd it started before is still running.
#[tokio::test(flavor = "multi_thread")]
async fn the_overview_of_an_older_agentd_can_still_be_read() {
    let mut old = claude(&Value::Null, &Value::Null);
    for field in ["worksSignedOut", "problem", "methods", "install"] {
        old.as_object_mut().unwrap().remove(field);
    }
    let sent = json!({ "configured": { "provider": "fake" }, "cli": [old] });
    let daemon = Daemon::answering(move |_| (200, sent.clone())).await;
    let overview = serde_json::to_value(daemon.client.providers().await.unwrap()).unwrap();
    let cli = &overview["cli"][0];
    assert_eq!(cli["models"][0]["name"], "Opus");
    assert_eq!([&cli["worksSignedOut"], &cli["methods"], &cli["install"]], [&json!(false), &json!([]), &Value::Null]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_keeps_what_is_unknown() {
    let mut grok = claude(&Value::Null, &install("npm error"));
    grok["provider"] = json!("grok-cli");
    let mut opencode = claude(&Value::Null, &Value::Null);
    opencode["provider"] = json!("opencode-cli");
    opencode["worksSignedOut"] = json!(true);
    opencode["problem"] = json!("OpenCode cannot be used: this is version 1.18.4");
    let cli = json!([claude(&Value::Null, &Value::Null), grok, opencode]);
    let sent = json!({ "configured": { "provider": "fake" }, "cli": cli });
    let daemon = Daemon::answering(move |_| (200, sent.clone())).await;
    let overview = serde_json::to_value(daemon.client.providers().await.unwrap()).unwrap();
    assert_eq!(overview, json!({ "configured": { "provider": "fake", "model": null, "effort": null }, "api": [], "cli": cli }));
    assert_eq!(daemon.asked(), [("GET /v1/providers".to_owned(), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_that_the_environment_wins_over_is_reported_without_its_value() {
    let status = json!({ "name": "XAI_API_KEY", "configured": true, "source": "environment", "shadowedBy": "XAI_API_KEY" });
    let models = json!([{ "id": "grok-4.7", "name": "grok-4.7", "efforts": ["low", "high"], "defaultEffort": "high" }]);
    let shown = json!({ "provider": "xai", "key": status, "problem": null, "models": models, "modelsProblem": null });
    let mut sent = shown.clone();
    sent["key"]["value"] = json!("fake-key-in-a-reply");
    let daemon = Daemon::answering(move |_| (200, sent.clone())).await;
    let saved = daemon.client.save_key("xai", "fake-key-to-save").await.unwrap();
    assert_eq!(serde_json::to_value(saved).unwrap(), shown);
    assert_eq!(daemon.asked(), [("PUT /v1/providers/xai/key".to_owned(), json!({ "value": "fake-key-to-save" }))]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_provider_name_cannot_leave_the_path_of_its_key() {
    let daemon = Daemon::answering(|_| (200, json!({ "provider": "xai", "key": null, "problem": null }))).await;
    daemon.client.delete_key("../routines").await.unwrap();
    assert_eq!(daemon.asked(), [("DELETE /v1/providers/..%2Froutines/key".to_owned(), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn each_step_of_a_sign_in_reaches_its_endpoint() {
    let daemon = Daemon::answering(|_| (200, json!({ "login": login("https://claude.com/oauth") }))).await;
    let client = &daemon.client;
    let started = client.start_login(Cli::CodexCli, LoginMethod::Device).await.unwrap();
    client.login(Cli::ClaudeCli).await.unwrap();
    client.submit_login_code(Cli::ClaudeCli, "a#b").await.unwrap();
    client.cancel_login(Cli::ClaudeCli).await.unwrap();
    assert_eq!(serde_json::to_value(started).unwrap(), login("https://claude.com/oauth"));
    assert_eq!(
        daemon.asked(),
        [
            ("POST /v1/providers/codex-cli/login".to_owned(), json!({ "method": "device" })),
            ("GET /v1/providers/claude-cli/login".to_owned(), Value::Null),
            ("POST /v1/providers/claude-cli/login/code".to_owned(), json!({ "code": "a#b" })),
            ("POST /v1/providers/claude-cli/login/cancel".to_owned(), json!({})),
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn each_step_of_an_installation_reaches_its_endpoint() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/providers/opencode-cli/install" => (200, Value::Null),
        "POST /v1/providers/grok-cli/install" => (202, install("fetching")),
        _ => (409, json!({ "error": "no installation of this provider is running" })),
    })
    .await;
    let client = &daemon.client;
    assert!(client.install(Cli::OpencodeCli).await.unwrap().is_none());
    let started = client.start_install(Cli::GrokCli).await.unwrap();
    assert_eq!(serde_json::to_value(started).unwrap(), install("fetching"));
    let refusal = client.cancel_install(Cli::GrokCli).await;
    assert!(matches!(refusal, Err(ApiError::Busy(reason)) if reason == "no installation of this provider is running"));
    assert_eq!(
        daemon.asked(),
        [
            ("GET /v1/providers/opencode-cli/install".to_owned(), Value::Null),
            ("POST /v1/providers/grok-cli/install".to_owned(), json!({})),
            ("POST /v1/providers/grok-cli/install/cancel".to_owned(), json!({})),
        ]
    );
}

#[test]
fn a_choice_can_name_every_provider_that_agentd_runs() {
    let clis = ["claude-cli", "codex-cli", "grok-cli", "opencode-cli"];
    let apis = ["anthropic", "openai", "xai", "openrouter", "ollama", "openai-compatible", "gemini"];
    for provider in clis.iter().chain(&apis) {
        let choice = json!({ "provider": provider, "model": "z-ai/glm-5:free" });
        assert_eq!(json!(serde_json::from_value::<Selection>(choice.clone()).unwrap()), choice);
    }
    for cli in clis {
        assert_eq!(json!(serde_json::from_value::<Cli>(json!(cli)).unwrap()), cli);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_carries_the_model_and_the_effort_of_its_turn() {
    let daemon = Daemon::answering(|_| (200, json!({ "id": "session-1" }))).await;
    let selection: Selection =
        serde_json::from_value(json!({ "provider": "codex-cli", "model": "gpt-6", "effort": "extra_high" })).unwrap();
    daemon.client.send("pip", "Pip", "turn-1", "hello", Some(&selection)).await.unwrap();
    daemon.client.send("pip", "Pip", "turn-2", "again", None).await.unwrap();
    let messages: Vec<Value> = daemon.asked().into_iter().filter(|(line, _)| line.ends_with("/messages")).map(|(_, body)| body).collect();
    assert_eq!(
        messages,
        [
            json!({ "text": "hello", "turnId": "turn-1", "selection": { "provider": "codex-cli", "model": "gpt-6", "effort": "extra_high" } }),
            json!({ "text": "again", "turnId": "turn-2" }),
        ]
    );
}

#[test]
fn a_choice_that_agentd_would_misread_is_refused_at_the_bridge() {
    let refused = [
        json!({ "provider": "fake", "model": "any" }),
        json!({ "provider": "../sessions", "model": "opus" }),
        json!({ "provider": "claude-cli", "model": "opus", "effort": "xhigh" }),
        json!({ "provider": "claude-cli", "effort": "high" }),
        json!({ "provider": "claude-cli", "model": "opus", "token": "x" }),
    ];
    for selection in refused {
        assert!(serde_json::from_value::<Selection>(selection.clone()).is_err(), "{selection}");
    }
    assert!(serde_json::from_value::<Cli>(json!("openai")).is_err());
    assert!(serde_json::from_value::<LoginMethod>(json!("password")).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_token_goes_to_agentd_and_never_to_the_web_view() {
    let daemon = Daemon::answering(|line| {
        let mut login = login("https://claude.com/oauth");
        login["token"] = json!(TOKEN);
        let mut install = install("npm error");
        install["token"] = json!(TOKEN);
        let mut claude = claude(&login, &install);
        claude["token"] = json!(TOKEN);
        claude["install"]["token"] = json!(TOKEN);
        let api = json!({ "provider": "xai", "key": null, "problem": null, "models": [], "modelsProblem": null, "token": TOKEN });
        match line {
            "GET /v1/providers" => {
                (200, json!({ "configured": { "provider": "fake", "apiKey": TOKEN }, "api": [api], "cli": [claude], "token": TOKEN }))
            }
            "GET /v1/providers/claude-cli/install" => (200, install),
            _ => (200, json!({ "login": login, "token": TOKEN })),
        }
    })
    .await;
    let overview = serde_json::to_string(&daemon.client.providers().await.unwrap()).unwrap();
    let login = serde_json::to_string(&daemon.client.login(Cli::ClaudeCli).await.unwrap()).unwrap();
    let install = serde_json::to_string(&daemon.client.install(Cli::ClaudeCli).await.unwrap()).unwrap();
    for shown in [overview, login, install] {
        assert!(!shown.contains(TOKEN), "{shown}");
    }
    assert!(daemon.requests.lock().unwrap().iter().all(|request| request.authorization == format!("Bearer {TOKEN}")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sign_in_link_that_is_not_https_never_reaches_the_app() {
    for link in ["http://claude.com/oauth", "file:///etc/passwd", "javascript:alert(1)", "not a link"] {
        let daemon = Daemon::answering(move |_| (200, json!({ "login": login(link) }))).await;
        let shown = serde_json::to_value(daemon.client.login(Cli::ClaudeCli).await.unwrap()).unwrap();
        assert_eq!(shown["url"], Value::Null, "{link}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_sign_in_step_says_why() {
    let daemon = Daemon::answering(|_| (409, json!({ "error": "no sign-in waits for a code" }))).await;
    let refusal = daemon.client.submit_login_code(Cli::ClaudeCli, "a#b").await;
    assert!(matches!(refusal, Err(ApiError::Busy(reason)) if reason == "no sign-in waits for a code"));
}

#[tokio::test]
async fn searches_adds_and_deletes_memories() {
    let saved =
        json!({ "id": 7, "text": "ships in May", "category": "workstream", "subject": null, "createdAt": "", "updatedAt": "2026-01-01" });
    let answer = saved.clone();
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/memories?query=May+%26+x%3Dy" => (200, json!({ "memories": [answer.clone()] })),
        "POST /v1/memories" => (201, answer.clone()),
        "DELETE /v1/memories/7" => (200, json!({ "removed": true })),
        _ => (404, json!({ "error": "there is no such memory" })),
    })
    .await;

    let found = daemon.client.memories("May & x=y").await.unwrap();
    assert_eq!((found.len(), found[0].id, found[0].category), (1, 7, Category::Workstream));
    let new = NewMemory { text: "ships in May".into(), category: Category::Workstream, subject: None };
    assert_eq!(daemon.client.add_memory(&new).await.unwrap(), found[0]);
    daemon.client.delete_memory(7).await.unwrap();
    daemon.client.delete_memory(8).await.unwrap();
    assert_eq!(daemon.asked()[1], ("POST /v1/memories".into(), json!({ "text": "ships in May", "category": "workstream" })));
}

#[tokio::test]
async fn tells_why_a_memory_was_refused() {
    let daemon = Daemon::answering(|_| (400, json!({ "error": "this looks like it contains a password" }))).await;
    let new = NewMemory { text: "x".into(), category: Category::World, subject: None };
    let error = daemon.client.add_memory(&new).await.unwrap_err();
    assert!(matches!(error, ApiError::Refused(why) if why.contains("a password")));
}
