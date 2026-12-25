mod stand_in;

use orbit_desktop::{
    agentd::{ApiError, Message},
    memories::{Category, NewMemory},
    providers::{Cli, LoginMethod, Selection},
};
use serde_json::{Value, json};
use stand_in::{Daemon, TOKEN};

fn login(url: &str) -> Value {
    json!({ "state": "pending", "method": "browser", "url": url, "code": null, "acceptsCode": true, "error": null, "startedAt": "2026-12-23T10:00:00.000Z" })
}

fn claude(login: &Value) -> Value {
    json!({
        "provider": "claude-cli", "name": "Claude Code", "path": "/usr/bin/claude", "version": "2.1.0", "signedIn": null,
        "models": [{ "id": "opus", "name": "Opus", "efforts": ["low", "extra_high"], "defaultEffort": null }], "login": login,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_keeps_what_is_unknown() {
    let sent = json!({ "configured": { "provider": "fake" }, "cli": [claude(&Value::Null)] });
    let daemon = Daemon::answering(move |_| (200, sent.clone())).await;
    let overview = serde_json::to_value(daemon.client.providers().await.unwrap()).unwrap();
    assert_eq!(
        overview,
        json!({ "configured": { "provider": "fake", "model": null, "effort": null }, "api": [], "cli": [claude(&Value::Null)] })
    );
    assert_eq!(daemon.asked(), [("GET /v1/providers".to_owned(), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_that_the_environment_wins_over_is_reported_without_its_value() {
    let status = json!({ "name": "XAI_API_KEY", "configured": true, "source": "environment", "shadowedBy": "XAI_API_KEY" });
    let shown = json!({ "provider": "xai", "key": status, "problem": null });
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
async fn a_message_carries_its_bot_and_the_model_and_the_effort_of_its_turn() {
    let daemon = Daemon::answering(|_| (200, json!({ "id": "session-1" }))).await;
    let selection: Selection =
        serde_json::from_value(json!({ "provider": "codex-cli", "model": "gpt-6", "effort": "extra_high" })).unwrap();
    let hello = Message { turn_id: "turn-1", text: "hello", selection: Some(&selection), instructions: "Answer in rhyme." };
    daemon.client.send("pip", "Pip", &hello).await.unwrap();
    daemon.client.send("pip", "Pip", &Message { turn_id: "turn-2", text: "again", selection: None, instructions: "" }).await.unwrap();
    let messages: Vec<Value> = daemon.asked().into_iter().filter(|(line, _)| line.ends_with("/messages")).map(|(_, body)| body).collect();
    assert_eq!(
        messages,
        [
            json!({
                "text": "hello", "turnId": "turn-1", "persona": { "id": "pip", "instructions": "Answer in rhyme." },
                "selection": { "provider": "codex-cli", "model": "gpt-6", "effort": "extra_high" },
            }),
            json!({ "text": "again", "turnId": "turn-2", "persona": { "id": "pip", "instructions": "" } }),
        ]
    );
}

#[test]
fn a_choice_that_agentd_would_misread_is_refused_at_the_bridge() {
    let refused = [
        json!({ "provider": "anthropic", "model": "claude-opus-5-6" }),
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
        let mut claude = claude(&login);
        claude["token"] = json!(TOKEN);
        match line {
            "GET /v1/providers" => (200, json!({ "configured": { "provider": "fake", "apiKey": TOKEN }, "cli": [claude], "token": TOKEN })),
            _ => (200, json!({ "login": login, "token": TOKEN })),
        }
    })
    .await;
    let overview = serde_json::to_string(&daemon.client.providers().await.unwrap()).unwrap();
    let login = serde_json::to_string(&daemon.client.login(Cli::ClaudeCli).await.unwrap()).unwrap();
    assert!(!overview.contains(TOKEN), "{overview}");
    assert!(!login.contains(TOKEN), "{login}");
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
    let saved = json!({ "id": 7, "text": "ships in May", "category": "workstream", "subject": null, "scope": null, "createdAt": "2025-12-31", "updatedAt": "2026-01-01" });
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
    assert_eq!(serde_json::to_value(&found[0]).unwrap(), saved);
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
