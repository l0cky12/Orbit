mod stand_in;

use serde_json::json;
use stand_in::{Daemon, TOKEN};

#[tokio::test]
async fn reads_the_requested_usage_window_with_the_daemon_token() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/usage?start=2026-12-21T06%3A00%3A00.000Z&end=2026-12-24T18%3A00%3A00.001Z" => (200, json!({"calls":[{"tokens":600}]})),
        _ => (404, json!({"error":"wrong window"})),
    })
    .await;
    let response = daemon.client.weekly_usage("2026-12-21T06:00:00.000Z", "2026-12-24T18:00:00.001Z").await.unwrap();
    assert_eq!(response["calls"][0]["tokens"], 600);
    let requests = daemon.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].authorization, format!("Bearer {TOKEN}"));
}

#[tokio::test]
async fn passes_a_changed_limit_on_and_returns_the_new_limits() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/usage-limits" => (200, json!({"limits":[]})),
        "PUT /v1/usage-limits" => (200, json!({"limits":[{"kind":"bot","id":"pip","tokens":5}]})),
        _ => (404, json!({"error":"wrong path"})),
    })
    .await;
    assert_eq!(daemon.client.usage_limits().await.unwrap()["limits"], json!([]));
    let change = json!({"kind":"bot","id":"pip","tokens":5});
    let changed = daemon.client.change_usage_limits(change.clone()).await.unwrap();
    assert_eq!(changed["limits"][0], change);
}

#[tokio::test]
async fn an_update_waits_for_a_working_agentd_and_not_for_one_that_cannot_say() {
    for (status, answer, working) in [
        (200, json!({ "working": true }), true),
        (200, json!({ "working": false }), false),
        (404, json!({ "error": "no such route" }), false),
        (500, json!({ "error": "stuck" }), true),
    ] {
        let daemon =
            Daemon::answering(move |line| if line == "GET /v1/working" { (status, answer.clone()) } else { (500, json!({})) }).await;
        assert_eq!(daemon.client.is_working().await, working, "{status}");
    }
}
