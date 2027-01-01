mod stand_in;

use serde_json::{Value, json};
use skydocked_desktop::agentd::ApiError;
use stand_in::{Daemon, TOKEN};

fn connector(server: &Value) -> Value {
    json!({
        "name": "tickets", "preset": null, "enabled": true, "server": server, "status": "connected", "error": null, "toolCount": 1,
        "tools": [{ "name": "read", "description": "Read a ticket", "readOnly": true, "safe": false }], "login": null,
        "health": {
            "checkedAt": "2026-12-24T10:00:00.000Z", "latencyMs": 37,
            "toolErrors": [{ "at": "2026-12-24T09:59:00.000Z", "tool": "read", "message": "not now" }],
        },
    })
}

fn by_token() -> Value {
    connector(
        &json!({ "type": "http", "url": "https://tickets.example/mcp", "auth": { "type": "token", "header": "Authorization", "hasToken": true } }),
    )
}

fn signing_in_at(page: &str) -> Value {
    let mut connector = connector(
        &json!({ "type": "http", "url": "https://tickets.example/mcp", "auth": { "type": "oauth", "hasClient": false, "signedIn": false } }),
    );
    connector["status"] = json!("needs_sign_in");
    connector["login"] = json!({ "state": "pending", "url": page, "error": null });
    connector
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_shows_every_kind_of_server() {
    let accounts = ["off", "signing_in", "connecting", "connected", "needs_sign_in", "needs_approval", "error"].map(
        |status| json!({ "id": "0123456789abcdef", "login": "ann@example.com", "tailnet": "ann.ts.net", "status": status, "error": null }),
    );
    let servers = [
        json!({ "type": "stdio", "command": "npx", "args": ["server"], "env": ["LEVEL"], "secretEnv": ["KEY"] }),
        json!({ "type": "http", "url": "https://tickets.example/mcp", "auth": { "type": "none" } }),
        json!({ "type": "http", "url": "https://tickets.example/mcp", "auth": { "type": "oauth", "hasClient": true, "signedIn": false } }),
        json!({ "type": "http", "url": "https://api.githubcopilot.com/mcp/", "auth": { "type": "oauth", "hasClient": false, "signedIn": true, "account": "octocat" } }),
        json!({ "type": "http", "url": "https://tickets.example/mcp", "auth": { "type": "cli", "program": "gh" } }),
        json!({ "type": "service", "url": "https://api.vercel.com", "auth": { "type": "token", "hasToken": true } }),
        json!({ "type": "tailnet", "accounts": accounts }),
    ];
    let mut sent = json!({
        "redirectUrl": "http://127.0.0.1:7777/oauth/callback",
        "presets": [
            {
                "id": "github", "label": "GitHub", "description": "Repositories", "category": "Developer tools", "setup": "Create a token", "setupUrl": "https://github.com/settings",
                "fields": [{ "name": "token", "label": "Token", "secret": true }], "cli": { "program": "gh", "command": "gh auth login" },
            },
            {
                "id": "google-workspace", "label": "Google Workspace", "description": "Mail", "setup": "Create a client", "setupUrl": "https://console.cloud.google.com",
                "fields": [{ "name": "service", "label": "App", "secret": false, "options": [{ "value": "gmail", "label": "Gmail" }] }], "cli": null,
            },
        ],
        "connectors": servers.iter().map(connector).collect::<Vec<_>>(),
        "viaHome": true,
    });
    sent["connectors"][5]["login"] = json!({ "state": "pending", "url": null, "error": null, "attempt": "attempt-1" });
    let answer = sent.clone();
    let daemon = Daemon::answering(move |_| (200, answer.clone())).await;
    assert_eq!(serde_json::to_value(daemon.client.connectors().await.unwrap()).unwrap(), sent);
    assert_eq!(daemon.asked(), [("GET /v1/connectors".to_owned(), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/connectors/cli/gh" => (200, json!({ "login": { "state": "ready", "account": "octocat" } })),
        "GET /v1/connectors/cli/vercel" => (200, json!({ "login": { "state": "signed_out", "error": "run vercel login" } })),
        "DELETE /v1/connectors/tickets" => (200, json!({ "removed": "tickets" })),
        _ => (200, json!({ "connector": by_token() })),
    })
    .await;
    let client = &daemon.client;
    let logins = [
        ("gh", json!({ "state": "ready", "account": "octocat" })),
        ("vercel", json!({ "state": "signed_out", "error": "run vercel login" })),
    ];
    for (program, login) in logins {
        assert_eq!(serde_json::to_value(client.connector_cli_login(program).await.unwrap()).unwrap(), login);
    }
    client.add_connector(json!({ "preset": "github", "cli": true })).await.unwrap();
    client.update_connector("tickets", json!({ "token": "a-new-token" })).await.unwrap();
    client.reconnect_connector("tickets").await.unwrap();
    client.check_connector("tickets").await.unwrap();
    client.start_connector_login("tickets", None, None, Some(4567)).await.unwrap();
    client.start_connector_login("tickets", Some("attempt-1"), Some("0123456789abcdef"), Some(4567)).await.unwrap();
    client.remove_connector_account("tickets", "0123456789abcdef").await.unwrap();
    client.finish_connector_login("tickets", "http://127.0.0.1:7777/oauth/callback?code=1").await.unwrap();
    client.cancel_connector_login("tickets", None).await.unwrap();
    client.cancel_connector_login("tickets", Some("attempt-1")).await.unwrap();
    client.remove_connector("tickets").await.unwrap();
    let expected = [
        ("GET /v1/connectors/cli/gh", Value::Null),
        ("GET /v1/connectors/cli/vercel", Value::Null),
        ("POST /v1/connectors", json!({ "preset": "github", "cli": true })),
        ("PATCH /v1/connectors/tickets", json!({ "token": "a-new-token" })),
        ("POST /v1/connectors/tickets/reconnect", json!({})),
        ("POST /v1/connectors/tickets/check", json!({})),
        ("POST /v1/connectors/tickets/login", json!({ "callbackPort": 4567 })),
        ("POST /v1/connectors/tickets/accounts/0123456789abcdef/login", json!({ "attempt": "attempt-1" })),
        ("DELETE /v1/connectors/tickets/accounts/0123456789abcdef", Value::Null),
        ("POST /v1/connectors/tickets/login/code", json!({ "callbackUrl": "http://127.0.0.1:7777/oauth/callback?code=1" })),
        ("POST /v1/connectors/tickets/login/cancel", json!({})),
        ("POST /v1/connectors/tickets/login/cancel", json!({ "attempt": "attempt-1" })),
        ("DELETE /v1/connectors/tickets", Value::Null),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn no_secret_reaches_the_page() {
    let daemon = Daemon::answering(|_| {
        let mut leaking = by_token();
        leaking["token"] = json!(TOKEN);
        leaking["server"]["auth"]["token"] = json!(TOKEN);
        (200, json!({ "connector": leaking, "token": TOKEN }))
    })
    .await;
    let shown = serde_json::to_value(daemon.client.reconnect_connector("tickets").await.unwrap()).unwrap();
    assert_eq!(shown, by_token());
    assert!(daemon.requests.lock().unwrap().iter().all(|request| request.authorization == format!("Bearer {TOKEN}")));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_safe_sign_in_page_is_offered() {
    let pages = [
        ("https://accounts.google.com/o/oauth2", true),
        ("http://127.0.0.1:9000/authorize", true),
        ("http://localhost:9000/authorize", true),
        ("http://accounts.example/authorize", false),
        ("http://localhost.example/authorize", false),
        ("javascript:alert(1)", false),
        ("file:///etc/passwd", false),
    ];
    for (page, offered) in pages {
        let daemon = Daemon::answering(move |_| (202, json!({ "connector": signing_in_at(page) }))).await;
        let shown = serde_json::to_value(daemon.client.start_connector_login("tickets", None, None, None).await.unwrap()).unwrap();
        assert_eq!(shown["login"]["url"], if offered { json!(page) } else { Value::Null }, "{page}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_keeps_the_reason_and_a_second_disconnect_is_no_failure() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/connectors" => (400, json!({ "error": "give a value for Token" })),
        _ => (404, json!({ "error": "there is no such connector" })),
    })
    .await;
    let refused = daemon.client.add_connector(json!({ "preset": "github", "values": {} })).await;
    assert!(matches!(refused, Err(ApiError::Refused(why)) if why == "give a value for Token"));
    assert!(matches!(daemon.client.reconnect_connector("tickets").await, Err(ApiError::Missing(_))));
    daemon.client.remove_connector("tickets").await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn github_shows_only_the_public_code() {
    let daemon = Daemon::answering(|_| {
        let mut pending = signing_in_at("https://github.com/login/device");
        pending["login"]["userCode"] = json!("ABCD-EFGH");
        pending["login"]["deviceCode"] = json!(TOKEN);
        (202, json!({ "connector": pending }))
    })
    .await;
    let shown = serde_json::to_value(daemon.client.start_connector_login("github", None, None, None).await.unwrap()).unwrap();
    assert_eq!(shown["login"]["userCode"], "ABCD-EFGH");
    assert!(!shown.to_string().contains(TOKEN));
}

#[tokio::test(flavor = "multi_thread")]
async fn github_app_opens_the_broker_and_keeps_only_public_installation_details() {
    let page = "https://broker.example/oauth/github/start";
    let daemon = Daemon::answering(move |_| {
        let mut pending = signing_in_at(page);
        pending["preset"] = json!("github");
        pending["login"]["phase"] = json!("authorize");
        pending["server"]["auth"]["installations"] = json!([{
            "owner": "skydocked", "organization": true, "id": 43, "selection": "selected", "token": TOKEN
        }]);
        (202, json!({ "connector": pending }))
    })
    .await;
    let started = daemon.client.start_connector_login("github", None, None, None).await.unwrap();
    assert_eq!(started.browser_sign_in_url(), Some(page));
    let shown = serde_json::to_value(started).unwrap();
    assert_eq!(shown["server"]["auth"]["installations"][0]["selection"], "selected");
    assert!(!shown.to_string().contains(TOKEN));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_browser_preset_offers_the_native_browser_its_sign_in_page() {
    let page = "https://mcp.linear.app/authorize";
    let daemon = Daemon::answering(move |_| {
        let mut pending = signing_in_at(page);
        pending["preset"] = json!("linear");
        (202, json!({ "connector": pending }))
    })
    .await;
    let started = daemon.client.start_connector_login("linear", None, None, None).await.unwrap();
    assert_eq!(started.browser_sign_in_url(), Some(page));
}
