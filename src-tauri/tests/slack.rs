mod stand_in;

use serde_json::{Value, json};
use stand_in::{Daemon, TOKEN};

fn overview() -> Value {
    json!({
        "workspaces": [{
            "id": "T0ACME", "name": "Acme", "host": "acme.slack.com", "mode": "socket", "state": "connected",
            "problem": null, "lastEventAt": "2026-05-01T09:00:00.000Z", "eventsPath": null, "deliverTo": [{ "id": "C0DAILY", "name": "daily" }],
        }],
        "triggers": [{
            "id": "t-1", "name": "Support", "workspace": "T0ACME", "routine": "r-1", "enabled": true,
            "filter": { "events": ["app_mention"], "where": "anywhere", "channels": ["#support"], "senders": [], "keywords": [], "bots": false },
            "recent": [{ "at": "2026-05-01T09:00:00.000Z", "state": "started", "type": "app_mention", "place": "#support", "sender": "ana" }],
        }],
        "routines": [{ "id": "r-1", "title": "Triage" }],
        "deliveryProblem": null,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let daemon = Daemon::answering(|_| (200, overview())).await;
    let client = &daemon.client;
    assert_eq!(serde_json::to_value(client.slack().await.unwrap()).unwrap(), overview());
    client.connect_slack(json!({ "mode": "socket" })).await.unwrap();
    client.set_slack_delivery("T0ACME", &["#daily".to_owned()]).await.unwrap();
    client.add_slack_trigger(json!({ "name": "Support" })).await.unwrap();
    client.update_slack_trigger("t-1", json!({ "enabled": false })).await.unwrap();
    client.remove_slack_trigger("t-1").await.unwrap();
    client.remove_slack_workspace("T0ACME").await.unwrap();
    let expected = [
        ("GET /v1/slack", Value::Null),
        ("POST /v1/slack/workspaces", json!({ "mode": "socket" })),
        ("PUT /v1/slack/workspaces/T0ACME/delivery", json!({ "channels": ["#daily"] })),
        ("POST /v1/slack/triggers", json!({ "name": "Support" })),
        ("PATCH /v1/slack/triggers/t-1", json!({ "enabled": false })),
        ("DELETE /v1/slack/triggers/t-1", Value::Null),
        ("DELETE /v1/slack/workspaces/T0ACME", Value::Null),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn no_token_reaches_the_window() {
    let daemon = Daemon::answering(|_| {
        let mut leaking = overview();
        leaking["token"] = json!(TOKEN);
        leaking["workspaces"][0]["botToken"] = json!(TOKEN);
        leaking["triggers"][0]["recent"][0]["text"] = json!(TOKEN);
        (200, leaking)
    })
    .await;
    assert_eq!(serde_json::to_value(daemon.client.slack().await.unwrap()).unwrap(), overview());
}
