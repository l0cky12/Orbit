mod stand_in;

use serde_json::{Value, json};
use skydocked_desktop::{
    agentd::{ApiError, Message, VoiceCall},
    memories::{Category, NewMemory},
    providers::{LoginMethod, Selection},
};
use stand_in::{Daemon, TOKEN};

fn login(url: &str) -> Value {
    json!({ "state": "pending", "method": "browser", "url": url, "code": null, "acceptsCode": true, "error": null, "startedAt": "2026-12-23T10:00:00.000Z" })
}

fn install(output: &str) -> Value {
    json!({ "state": "failed", "output": output, "error": "the installation stopped with exit code 1", "startedAt": "2026-12-23T10:00:00.000Z" })
}

fn claude(login: &Value, run: &Value) -> Value {
    json!({
        "provider": "claude-cli", "name": "Claude Code", "path": "/usr/bin/claude", "version": "2.1.0", "signedIn": null, "worksSignedOut": false,
        "plan": "max", "usesApiKey": false,
        "models": [{ "id": "opus", "name": "Opus", "efforts": ["low", "extra_high"], "defaultEffort": null }], "login": login,
        "problem": null, "methods": ["browser"], "install": { "command": "npm install --global --prefix ~/.local @anthropic-ai/claude-code", "run": run },
    })
}

fn local_run(sign_in_url: &str) -> Value {
    json!({
        "state": "pending", "step": "sign_in", "model": null, "received": 0, "total": null, "signInUrl": sign_in_url,
        "error": null, "result": null, "waitSeconds": null,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn each_step_of_local_ai_reaches_its_endpoint() {
    let view = json!({
        "memory": 32_000_000_000_u64, "gpu": { "name": "GeForce", "memory": 12_000_000_000_u64 }, "server": "running", "plan": null,
        "model": "gemma4:12b", "ready": null, "isSlow": false, "download": 9_800_000_000_u64, "hasRoom": true, "run": local_run("https://ollama.com/connect"),
    });
    let shown = view.clone();
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/local-ai" => (200, view.clone()),
        "POST /v1/local-ai/setup" => (202, local_run("http://ollama.example.net/connect")),
        _ => (409, json!({ "error": "Local AI is not being set up." })),
    })
    .await;
    let client = &daemon.client;
    assert_eq!(serde_json::to_value(client.local_ai().await.unwrap()).unwrap(), shown);
    let run = serde_json::to_value(client.set_up_local_ai(true).await.unwrap()).unwrap();
    assert_eq!(run["signInUrl"], Value::Null, "a link that is not https never reaches the page");
    assert!(matches!(client.cancel_local_ai().await, Err(ApiError::Busy(_))));
    assert_eq!(
        daemon.asked(),
        [
            ("GET /v1/local-ai".to_owned(), Value::Null),
            ("POST /v1/local-ai/setup".to_owned(), json!({ "cloud": true })),
            ("POST /v1/local-ai/cancel".to_owned(), json!({})),
        ]
    );
}

/// The app can update while the agentd it started before is still running.
#[tokio::test(flavor = "multi_thread")]
async fn the_overview_of_an_older_agentd_can_still_be_read() {
    let mut old = claude(&Value::Null, &Value::Null);
    for field in ["worksSignedOut", "problem", "methods", "install", "plan", "usesApiKey"] {
        old.as_object_mut().unwrap().remove(field);
    }
    let sent = json!({ "configured": { "provider": "fake" }, "cli": [old] });
    let daemon = Daemon::answering(move |_| (200, sent.clone())).await;
    let overview = serde_json::to_value(daemon.client.providers(false).await.unwrap()).unwrap();
    let cli = &overview["cli"][0];
    assert_eq!(cli["models"][0]["name"], "Opus");
    assert_eq!([&cli["worksSignedOut"], &cli["methods"], &cli["install"]], [&json!(false), &json!([]), &Value::Null]);
    assert_eq!([&cli["plan"], &cli["usesApiKey"], &overview["configured"]["isStock"]], [&Value::Null, &json!(false), &json!(false)]);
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
    let sent = json!({ "configured": { "provider": "fake", "isStock": true }, "cli": cli });
    let daemon = Daemon::answering(move |_| (200, sent.clone())).await;
    let overview = serde_json::to_value(daemon.client.providers(false).await.unwrap()).unwrap();
    assert_eq!(
        overview,
        json!({ "configured": { "provider": "fake", "model": null, "effort": null, "isStock": true }, "api": [], "cli": cli, "setAside": [] })
    );
    assert_eq!(daemon.asked(), [("GET /v1/providers".to_owned(), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_keeps_agents_and_the_names_of_new_providers() {
    let mut agent = claude(&Value::Null, &Value::Null);
    for (field, value) in [
        ("provider", json!("acp-kiro")),
        ("name", json!("Kiro")),
        ("brand", json!("kiro")),
        ("description", json!("The Kiro coding agent")),
        ("website", json!("https://kiro.dev")),
        ("isCustom", json!(false)),
        ("keyName", json!("Kiro API key")),
    ] {
        agent[field] = value;
    }
    let api =
        json!([{ "provider": "groq", "name": "Groq", "brand": "groq", "key": null, "problem": null, "models": [], "modelsProblem": null }]);
    let shown = json!({ "configured": { "provider": "fake", "model": null, "effort": null, "isStock": true }, "api": api, "cli": [], "agents": [agent], "setAside": [] });
    let mut sent = shown.clone();
    sent["agents"][0]["secret"] = json!("not for the page");
    let daemon = Daemon::answering(move |_| (200, sent.clone())).await;
    assert_eq!(serde_json::to_value(daemon.client.providers(false).await.unwrap()).unwrap(), shown);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_of_the_user_can_be_added_and_removed() {
    let daemon = Daemon::answering(|line| {
        if line.starts_with("POST") { (201, json!({ "provider": "acp-my-agent" })) } else { (200, json!({ "removed": true })) }
    })
    .await;
    let agent = json!({ "name": "My agent", "command": "my-agent@1.2.3", "args": [] });
    assert_eq!(serde_json::to_value(daemon.client.add_agent(agent.clone()).await.unwrap()).unwrap(), json!({ "provider": "acp-my-agent" }));
    daemon.client.remove_agent("acp-my-agent").await.unwrap();
    daemon.client.start_install("acp-kiro").await.unwrap_err();
    let asked = daemon.asked();
    assert_eq!(asked[0], ("POST /v1/providers/agents".to_owned(), agent));
    assert_eq!(asked[1].0, "DELETE /v1/providers/agents/acp-my-agent");
    assert_eq!(asked[2].0, "POST /v1/providers/acp-kiro/install");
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
async fn a_key_change_waits_for_a_provider_that_is_slow_to_list_its_models() {
    let slow = |_: &str| {
        std::thread::sleep(std::time::Duration::from_secs(11));
        (200, json!({ "provider": "openrouter", "key": null, "problem": null }))
    };
    let (saving, deleting) = tokio::join!(Daemon::answering(slow), Daemon::answering(slow));
    let (saved, deleted) = tokio::join!(saving.client.save_key("openrouter", "fake-key-to-save"), deleting.client.delete_key("openrouter"));
    saved.unwrap();
    deleted.unwrap();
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
    let started = client.start_login("codex-cli", LoginMethod::Device).await.unwrap();
    client.login("claude-cli").await.unwrap();
    client.submit_login_code("claude-cli", "a#b").await.unwrap();
    client.cancel_login("claude-cli").await.unwrap();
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
    assert!(client.install("opencode-cli").await.unwrap().is_none());
    let started = client.start_install("grok-cli").await.unwrap();
    assert_eq!(serde_json::to_value(started).unwrap(), install("fetching"));
    let refusal = client.cancel_install("grok-cli").await;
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
    for provider in ["claude-cli", "opencode-cli", "acp-kiro", "anthropic", "openai-compatible", "ollama-cloud", "groq"] {
        let choice = json!({ "provider": provider, "model": "z-ai/glm-5:free" });
        assert_eq!(json!(serde_json::from_value::<Selection>(choice.clone()).unwrap()), choice);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_carries_its_bot_and_the_model_and_the_effort_of_its_turn() {
    let daemon = Daemon::answering(|_| (200, json!({ "id": "session-1" }))).await;
    let selection: Selection =
        serde_json::from_value(json!({ "provider": "codex-cli", "model": "gpt-6", "effort": "extra_high" })).unwrap();
    let hello = Message { turn_id: "turn-1", text: "hello", selection: Some(&selection), instructions: "Answer in rhyme.", skill: None };
    daemon.client.send("pip", "Pip", &hello).await.unwrap();
    daemon
        .client
        .send("pip", "Pip", &Message { turn_id: "turn-2", text: "again", selection: None, instructions: "", skill: None })
        .await
        .unwrap();
    daemon.client.send_with_voice("pip", "Pip", &Message { turn_id: "call", ..hello }, Some(VoiceCall::Offline)).await.unwrap();
    let messages: Vec<Value> = daemon.asked().into_iter().filter(|(line, _)| line.ends_with("/messages")).map(|(_, body)| body).collect();
    assert_eq!(
        messages,
        [
            json!({
                "text": "hello", "turnId": "turn-1", "persona": { "id": "pip", "instructions": "Answer in rhyme." },
                "selection": { "provider": "codex-cli", "model": "gpt-6", "effort": "extra_high" },
            }),
            json!({ "text": "again", "turnId": "turn-2", "persona": { "id": "pip", "instructions": "" } }),
            json!({
                "text": "hello", "turnId": "call", "voiceCall": "offline", "persona": { "id": "pip", "instructions": "Answer in rhyme." },
                "selection": { "provider": "codex-cli", "model": "gpt-6", "effort": "extra_high" },
            }),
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
    let overview = serde_json::to_string(&daemon.client.providers(false).await.unwrap()).unwrap();
    let login = serde_json::to_string(&daemon.client.login("claude-cli").await.unwrap()).unwrap();
    let install = serde_json::to_string(&daemon.client.install("claude-cli").await.unwrap()).unwrap();
    for shown in [overview, login, install] {
        assert!(!shown.contains(TOKEN), "{shown}");
    }
    assert!(daemon.requests.lock().unwrap().iter().all(|request| request.authorization == format!("Bearer {TOKEN}")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sign_in_link_that_is_not_https_never_reaches_the_app() {
    for link in ["http://claude.com/oauth", "file:///etc/passwd", "javascript:alert(1)", "not a link"] {
        let daemon = Daemon::answering(move |_| (200, json!({ "login": login(link) }))).await;
        let shown = serde_json::to_value(daemon.client.login("claude-cli").await.unwrap()).unwrap();
        assert_eq!(shown["url"], Value::Null, "{link}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_sign_in_step_says_why() {
    let daemon = Daemon::answering(|_| (409, json!({ "error": "no sign-in waits for a code" }))).await;
    let refusal = daemon.client.submit_login_code("claude-cli", "a#b").await;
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
    assert_eq!(daemon.client.add_memory(&new, false).await.unwrap(), found[0]);
    daemon.client.delete_memory(7).await.unwrap();
    daemon.client.delete_memory(8).await.unwrap();
    assert_eq!(daemon.asked()[1], ("POST /v1/memories".into(), json!({ "text": "ships in May", "category": "workstream" })));
}

#[tokio::test]
async fn passes_on_where_a_memory_comes_from() {
    let saved = json!({ "id": 7, "text": "works until 3", "category": "user_profile", "subject": null, "scope": null, "createdAt": "2025-12-31", "updatedAt": "2026-01-01",
        "kind": "said", "saidAt": "2026-01-01", "endsOn": "2026-01-05", "disagreesWith": 3 });
    let trace = json!({ "sources": [{ "memoryId": 7, "savedBy": "pip" }], "history": [] });
    let (listed, traced) = (saved.clone(), trace.clone());
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/memories?query=" => (200, json!({ "memories": [listed.clone()] })),
        "GET /v1/memories/sources" => (200, traced.clone()),
        "POST /v1/memories?import=1" => (201, listed.clone()),
        "POST /v1/memories/7/private" => (200, listed.clone()),
        _ => (404, json!({ "error": "there is no such memory" })),
    })
    .await;

    assert_eq!(serde_json::to_value(&daemon.client.memories("").await.unwrap()[0]).unwrap(), saved);
    assert_eq!(daemon.client.trace_memories().await.unwrap(), trace);
    daemon.client.add_memory(&NewMemory { text: "x".into(), category: Category::World, subject: None }, true).await.unwrap();
    daemon.client.make_memory_private(7).await.unwrap();
    assert!(matches!(daemon.client.make_memory_private(8).await, Err(ApiError::Missing(_))));
    assert!(matches!(daemon.client.undo_share("nobody", "call").await, Err(ApiError::Missing(_))));

    let older = Daemon::answering(|_| (404, json!({ "error": "there is no such endpoint" }))).await;
    assert!(older.client.trace_memories().await.unwrap().is_null());
}

#[tokio::test]
async fn tells_why_a_memory_was_refused() {
    let daemon = Daemon::answering(|_| (400, json!({ "error": "this looks like it contains a password" }))).await;
    let new = NewMemory { text: "x".into(), category: Category::World, subject: None };
    let error = daemon.client.add_memory(&new, false).await.unwrap_err();
    assert!(matches!(error, ApiError::Refused(why) if why.contains("a password")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_speech_key_goes_to_agentd_and_does_not_come_back() {
    let key = |configured| json!({ "name": "DEEPGRAM_API_KEY", "configured": configured, "source": null, "shadowedBy": null });
    let provider = move |configured| json!({ "id": "deepgram", "name": "Deepgram", "model": "nova-3", "key": key(configured) });
    let daemon = Daemon::answering(move |line| (200, provider(line.starts_with("PUT")))).await;
    let saved = daemon.client.save_speech_key("deepgram", "the-key").await.unwrap();
    assert_eq!(serde_json::to_value(saved).unwrap(), provider(true));
    let deleted = daemon.client.delete_speech_key("deepgram").await.unwrap();
    assert!(!deleted.key.unwrap().configured);
    let path = "/v1/speech-providers/deepgram/key";
    assert_eq!(daemon.asked(), [(format!("PUT {path}"), json!({ "value": "the-key" })), (format!("DELETE {path}"), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn named_accounts_only_return_public_fields_and_carry_through_selection() {
    let id = "a86b5ba4-8709-4fec-98a5-e65eea2b5351";
    let daemon = Daemon::answering(move |line| {
        if line == "GET /v1/providers" {
            return (
                200,
                json!({
                    "configured": { "provider": "openai" }, "cli": [],
                    "accounts": [{ "provider": "openai", "id": id, "label": "Work", "isDefault": true, "value": TOKEN }]
                }),
            );
        }
        (200, json!({ "id": id, "value": TOKEN, "login": login("http://invalid.test") }))
    })
    .await;
    let action = json!({ "action": "default", "id": id });
    let answer = json!(daemon.client.provider_account("openai", action.clone()).await.unwrap());
    assert_eq!(daemon.asked(), [("POST /v1/providers/openai/accounts".to_owned(), action)]);
    assert_eq!(answer["login"]["url"], Value::Null);
    assert!(!answer.to_string().contains(TOKEN));
    let overview = json!(daemon.client.providers(false).await.unwrap());
    assert_eq!(overview["accounts"][0]["label"], "Work");
    assert!(!overview.to_string().contains(TOKEN));
    let selection = json!({ "provider": "openai", "model": "model", "account": id });
    assert_eq!(json!(serde_json::from_value::<Selection>(selection.clone()).unwrap()), selection);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_named_server_check_returns_its_own_public_model_list() {
    let daemon = Daemon::answering(|_| {
        (
            200,
            json!({
                "id": "work", "login": null,
                "models": [{ "id": "local", "name": "Local", "efforts": [], "value": TOKEN }]
            }),
        )
    })
    .await;
    let action = json!({ "action": "check", "id": "work" });
    let answer = json!(daemon.client.provider_account("openai-compatible", action.clone()).await.unwrap());
    assert_eq!(daemon.asked(), [("POST /v1/providers/openai-compatible/accounts".to_owned(), action)]);
    assert_eq!(answer["models"][0]["id"], "local");
    assert!(!answer.to_string().contains(TOKEN));
}
