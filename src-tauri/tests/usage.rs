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
