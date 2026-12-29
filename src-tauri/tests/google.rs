mod stand_in;

use serde_json::{Value, json};
use stand_in::{Daemon, TOKEN};

fn overview(page: &str) -> Value {
    json!({
        "configured": true,
        "services": [{
            "id": "gmail", "label": "Gmail", "description": "Mail", "configured": true,
            "accounts": [{ "id": "1001", "email": "ana@example.com", "nickname": "default", "problem": null }, { "id": "1002", "email": "bo@example.com", "problem": "Google ended this sign-in." }],
        }],
        "login": { "attempt": "second", "service": "gmail", "account": "1002", "state": "pending", "url": page, "error": null },
    })
}

const PAGE: &str = "https://accounts.google.com/o/oauth2/v2/auth?state=x";

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let daemon = Daemon::answering(|line| match line {
        "DELETE /v1/google/gmail" => (200, overview(PAGE)),
        line if line.starts_with("DELETE") => (200, json!({ "removed": true })),
        _ => (200, overview(PAGE)),
    })
    .await;
    let client = &daemon.client;
    assert_eq!(serde_json::to_value(client.google().await.unwrap()).unwrap(), overview(PAGE));
    client.start_google_login("gmail", None, "first", Some("claude")).await.unwrap();
    let waiting = client.start_google_login("gmail", Some("1002"), "second", None).await.unwrap();
    assert_eq!(waiting.sign_in_url(), Some(PAGE));
    client.cancel_google_login(Some("second")).await.unwrap();
    client.start_google_login("drive", None, "third", None).await.unwrap();
    client.rename_google_account("1002", "work").await.unwrap();
    client.set_google_default("gmail", "1002").await.unwrap();
    client.set_google_default("drive", "1001").await.unwrap();
    client.remove_google_account("gmail", "1002").await.unwrap();
    client.uninstall_google_app("gmail").await.unwrap();
    let expected = [
        ("GET /v1/google", Value::Null),
        ("POST /v1/google/login", json!({ "service": "gmail", "attempt": "first", "shareWith": "claude" })),
        ("POST /v1/google/login", json!({ "service": "gmail", "account": "1002", "attempt": "second" })),
        ("POST /v1/google/login/cancel", json!({ "attempt": "second" })),
        ("POST /v1/google/login", json!({ "service": "drive", "attempt": "third" })),
        ("PUT /v1/google/accounts/1002/nickname", json!({ "nickname": "work" })),
        ("PUT /v1/google/gmail/default", json!({ "account": "1002" })),
        ("PUT /v1/google/drive/default", json!({ "account": "1001" })),
        ("DELETE /v1/google/gmail/accounts/1002", Value::Null),
        ("DELETE /v1/google/gmail", Value::Null),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn no_token_and_no_unsafe_page_reaches_the_window() {
    let daemon = Daemon::answering(|_| {
        let mut leaking = overview("javascript:alert(1)");
        leaking["token"] = json!(TOKEN);
        leaking["services"][0]["accounts"][0]["refreshToken"] = json!(TOKEN);
        (200, leaking)
    })
    .await;
    let shown = daemon.client.google().await.unwrap();
    assert_eq!(shown.sign_in_url(), None);
    let mut expected = overview("");
    expected["login"]["url"] = Value::Null;
    assert_eq!(serde_json::to_value(shown).unwrap(), expected);
}

fn sharing(allowed: bool) -> Value {
    let mut result = json!({
        "recipients": [{ "id": "claude", "label": "Claude (Anthropic)", "allowed": allowed }, { "id": "codex", "label": "Codex (OpenAI)", "allowed": false }],
        "defaultId": "claude",
    });
    if !allowed {
        result["shareOnConnect"] = json!("claude");
    }
    result
}

#[tokio::test(flavor = "multi_thread")]
async fn sharing_is_read_and_changed_on_its_own_route() {
    let daemon = Daemon::answering(|line| match line {
        line if line.starts_with("PUT") => (200, sharing(true)),
        _ => (200, sharing(false)),
    })
    .await;
    let client = &daemon.client;
    assert_eq!(serde_json::to_value(client.google_sharing().await.unwrap()).unwrap(), sharing(false));
    assert_eq!(serde_json::to_value(client.set_google_sharing("claude", true).await.unwrap()).unwrap(), sharing(true));
    client.set_google_sharing("claude", false).await.unwrap();
    let expected = [
        ("GET /v1/google/sharing", Value::Null),
        ("PUT /v1/google/sharing", json!({ "recipient": "claude", "allowed": true })),
        ("PUT /v1/google/sharing", json!({ "recipient": "claude", "allowed": false })),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_named_sharing_fields_reach_the_window() {
    let daemon = Daemon::answering(|_| {
        let mut leaking = sharing(true);
        leaking["token"] = json!(TOKEN);
        leaking["recipients"][0]["secret"] = json!(TOKEN);
        (200, leaking)
    })
    .await;
    assert_eq!(serde_json::to_value(daemon.client.google_sharing().await.unwrap()).unwrap(), sharing(true));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sharing_answer_that_is_not_understood_is_refused_not_guessed() {
    let daemon = Daemon::answering(|_| (200, json!({ "recipients": [{ "id": "claude", "label": "Claude" }], "defaultId": null }))).await;
    assert!(daemon.client.google_sharing().await.is_err());
}
