mod stand_in;

use serde_json::{Value, json};
use stand_in::{Daemon, TOKEN};

fn cloud(status: &Value) -> Value {
    json!({
        "id": "fly", "label": "Fly.io", "tokenUrl": "https://fly.io/tokens", "tokenHelp": "Create a token", "needsTailscaleKey": false,
        "wakesOnConnect": true, "stoppedCost": "No compute cost", "priceNote": "It sleeps", "connectHelp": "Wait a minute", "regions": [{ "id": "iad", "label": "Ashburn, US" }],
        "sizes": [{ "id": "1x-1gb", "label": "1 GB", "price": "$6.70 a month" }, { "id": "2x-2gb", "label": "2 GB", "price": "$13.39 a month", "recommended": true }], "status": status,
    })
}

fn a_box(state: &str) -> Value {
    json!({ "name": "dev", "state": state, "region": "iad", "size": "1x-1gb" })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_shows_every_state_of_a_cloud_and_a_box() {
    let unfinished = json!({ "name": "dev", "state": "unhealthy", "region": null, "size": null });
    let boxes = json!([a_box("starting"), a_box("running"), a_box("stopping"), a_box("stopped"), unfinished]);
    let clouds = json!([
        cloud(&json!({ "state": "no_token" })),
        cloud(&json!({ "state": "ready", "boxes": boxes })),
        cloud(&json!({ "state": "error", "message": "Fly.io did not answer" })),
        cloud(&json!({ "state": "keychain_error", "message": "the keyring is locked" })),
    ]);
    let answer = json!({ "clouds": clouds });
    let daemon = Daemon::answering(move |_| (200, answer.clone())).await;
    assert_eq!(serde_json::to_value(daemon.client.byo_clouds().await.unwrap()).unwrap(), clouds);
    assert_eq!(daemon.asked(), [("GET /v1/byo-boxes".to_owned(), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let connection = json!({ "desktopUrl": "https://dev.fly.dev/desktop/vnc.html#ticket", "phone": { "address": "https://dev.fly.dev", "token": "key" } });
    let answer = connection.clone();
    let daemon = Daemon::answering(move |line| match line {
        line if line.ends_with("/token") => (200, json!({ "cloud": cloud(&json!({ "state": "no_token" })) })),
        line if line.ends_with("/connect") => (200, json!({ "connection": answer })),
        line if line.starts_with("DELETE") => (200, json!({ "removed": true })),
        line if line.ends_with("/boxes") => (201, json!({ "box": a_box("starting") })),
        _ => (200, json!({ "box": a_box("running") })),
    })
    .await;
    let client = &daemon.client;
    let spec = json!({ "name": "dev", "region": "iad", "size": "1x-1gb" });
    client.save_cloud_token("fly", "sample-token").await.unwrap();
    client.create_cloud_box("fly", spec.clone()).await.unwrap();
    client.start_cloud_box("fly", "dev").await.unwrap();
    client.stop_cloud_box("fly", "dev").await.unwrap();
    assert_eq!(serde_json::to_value(client.connect_cloud_box("fly", "dev").await.unwrap()).unwrap(), connection);
    client.destroy_cloud_box("fly", "dev").await.unwrap();
    client.delete_cloud_token("fly").await.unwrap();
    let asked = [
        ("PUT /v1/byo-boxes/fly/token", json!({ "value": "sample-token" })),
        ("POST /v1/byo-boxes/fly/boxes", spec),
        ("POST /v1/byo-boxes/fly/boxes/dev/start", json!({})),
        ("POST /v1/byo-boxes/fly/boxes/dev/stop", json!({})),
        ("POST /v1/byo-boxes/fly/boxes/dev/connect", json!({})),
        ("DELETE /v1/byo-boxes/fly/boxes/dev", Value::Null),
        ("DELETE /v1/byo-boxes/fly/token", Value::Null),
    ];
    assert_eq!(daemon.asked(), asked.map(|(line, body)| (line.to_owned(), body)));
    assert!(daemon.requests.lock().unwrap().iter().all(|request| request.authorization == format!("Bearer {TOKEN}")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_change_gives_the_reason_that_agentd_gave() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/byo-boxes/fly/boxes" => (409, json!({ "error": "there is already a box named dev" })),
        _ => (502, json!({ "error": "Fly.io did not answer" })),
    })
    .await;
    for (failed, reason) in [
        (daemon.client.create_cloud_box("fly", json!({ "name": "dev" })).await.unwrap_err(), "there is already a box named dev"),
        (daemon.client.stop_cloud_box("fly", "dev").await.unwrap_err(), "Fly.io did not answer"),
    ] {
        assert_eq!(serde_json::to_value(failed).unwrap()["message"], reason);
    }
}
