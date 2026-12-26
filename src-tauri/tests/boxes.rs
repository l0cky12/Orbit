mod stand_in;

use orbit_desktop::agentd::ApiError;
use serde_json::{Value, json};
use stand_in::{Daemon, TOKEN};

fn research() -> Value {
    json!({ "name": "research", "state": "running" })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_shows_hosts_that_answer_and_hosts_that_do_not() {
    let hosts = json!([
        {
            "name": "homelab", "address": "ssh://orbit@100.101.102.103", "boxes": [research()],
            "status": { "state": "ready", "engine": "29.0.0", "hasImage": true, "phoneReady": true },
        },
        {
            "name": "attic", "address": "ssh://orbit@attic", "boxes": [],
            "status": { "state": "error", "kind": "host_unreachable", "message": "No route to host" },
        },
    ]);
    let answer = json!({ "hosts": hosts });
    let daemon = Daemon::answering(move |_| (200, answer.clone())).await;
    assert_eq!(serde_json::to_value(daemon.client.box_hosts().await.unwrap()).unwrap(), hosts);
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let connection = json!({ "desktopUrl": "http://127.0.0.1:7720/desktop/vnc.html#path=socket", "phone": { "address": "http://100.101.102.103:7720", "token": "box-token" } });
    let sent = connection.clone();
    let daemon = Daemon::answering(move |line| match line {
        "POST /v1/boxes/hosts/homelab/boxes/research/connect" => (200, json!({ "connection": sent })),
        _ => (200, json!({ "box": research(), "host": {}, "removed": true })),
    })
    .await;
    let client = &daemon.client;
    client.attach_box_host(json!({ "name": "homelab", "address": "ssh://orbit@box" })).await.unwrap();
    client.create_box("homelab", "research").await.unwrap();
    client.start_box("homelab", "research").await.unwrap();
    client.stop_box("homelab", "research").await.unwrap();
    assert_eq!(serde_json::to_value(client.connect_box("homelab", "research").await.unwrap()).unwrap(), connection);
    client.destroy_box("homelab", "research").await.unwrap();
    client.detach_box_host("homelab").await.unwrap();
    let expected = [
        ("POST /v1/boxes/hosts", json!({ "name": "homelab", "address": "ssh://orbit@box" })),
        ("POST /v1/boxes/hosts/homelab/boxes", json!({ "name": "research" })),
        ("POST /v1/boxes/hosts/homelab/boxes/research/start", json!({})),
        ("POST /v1/boxes/hosts/homelab/boxes/research/stop", json!({})),
        ("POST /v1/boxes/hosts/homelab/boxes/research/connect", json!({})),
        ("DELETE /v1/boxes/hosts/homelab/boxes/research", Value::Null),
        ("DELETE /v1/boxes/hosts/homelab", Value::Null),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_desktop_that_is_not_on_this_computer_is_refused() {
    for address in ["http://evil.example/desktop/", "https://127.0.0.1:7720/", "http://127.0.0.1.evil.example/", "javascript:alert(1)"] {
        let daemon = Daemon::answering(move |_| (200, json!({ "connection": { "desktopUrl": address, "phone": null } }))).await;
        assert!(matches!(daemon.client.connect_box("homelab", "research").await, Err(ApiError::Refused(_))), "{address}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_keeps_the_reason_and_a_second_delete_is_no_failure() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/boxes/hosts/homelab/boxes" => (409, json!({ "error": "there is already a box named research" })),
        _ => (404, json!({ "error": "there is no such host" })),
    })
    .await;
    assert!(daemon.client.create_box("homelab", "research").await.is_err());
    daemon.client.destroy_box("homelab", "research").await.unwrap();
    daemon.client.detach_box_host("homelab").await.unwrap();
    assert!(daemon.requests.lock().unwrap().iter().all(|request| request.authorization == format!("Bearer {TOKEN}")));
}
