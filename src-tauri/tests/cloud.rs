mod stand_in;

use serde_json::{Value, json};
use skydocked_desktop::agentd::ApiError;
use stand_in::Daemon;

fn signed_in() -> Value {
    json!({
        "state": "signed_in",
        "account": {
            "email": "ada@example.com", "plan": "pro", "standing": "good", "quota": 3, "endsAt": null,
            "plans": [{ "id": "pro", "name": "Pro", "boxes": 3 }],
            "boxes": [
                { "id": "b1", "name": "Box 1", "status": "running", "createdAt": "2026-12-25T10:00:00.000Z" },
                { "id": "b2", "name": "Skydocked Home", "status": "running", "createdAt": "2026-12-25T10:00:00.000Z", "isHome": true }
            ],
        },
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_view_passes_every_state() {
    for sent in [json!({ "state": "not_configured" }), json!({ "state": "signed_out" }), signed_in()] {
        let answer = sent.clone();
        let daemon = Daemon::answering(move |_| (200, answer.clone())).await;
        assert_eq!(serde_json::to_value(daemon.client.cloud().await.unwrap()).unwrap(), sent);
        assert_eq!(daemon.asked(), [("GET /v1/cloud".to_owned(), Value::Null)]);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_action_gives_the_new_view_and_the_page_to_open() {
    let page = "https://orbit-box-b1.fly.dev/connect#token=a.b.c";
    let daemon = Daemon::answering(move |_| (200, json!({ "view": signed_in(), "open": page }))).await;
    let action = json!({ "kind": "open_box", "id": "b1" });
    let answer = daemon.client.act_on_cloud(action.clone()).await.unwrap();
    assert_eq!(answer.open.unwrap().as_str(), page);
    assert_eq!(serde_json::to_value(answer.view).unwrap(), signed_in());
    assert_eq!(daemon.asked(), [("POST /v1/cloud".to_owned(), action)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_keeps_its_reason() {
    let daemon = Daemon::answering(|_| (400, json!({ "error": "Your plan includes 3 boxes." }))).await;
    let refused = daemon.client.act_on_cloud(json!({ "kind": "create_box", "name": "Box 4" })).await;
    assert!(matches!(refused, Err(ApiError::Refused(reason)) if reason == "Your plan includes 3 boxes."));
}
