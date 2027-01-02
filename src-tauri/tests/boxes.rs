mod stand_in;

use serde_json::{Value, json};
use skydocked_desktop::agentd::ApiError;
use stand_in::{Daemon, TOKEN};

fn research() -> Value {
    json!({ "name": "research", "instanceId": "a19c", "state": "running" })
}

#[tokio::test(flavor = "multi_thread")]
async fn checking_a_host_preserves_the_optional_fingerprint() {
    let full = "AB:".repeat(31) + "01";
    for answer in [json!({}), json!({ "certificate": null }), json!({ "certificate": "00:AF" }), json!({ "certificate": full })] {
        let expected = answer["certificate"].as_str().map(str::to_owned);
        let daemon = Daemon::answering(move |_| (200, answer.clone())).await;
        assert_eq!(daemon.client.check_box_host(json!({"name": "lab"})).await.unwrap(), expected);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_shows_hosts_that_answer_and_hosts_that_do_not() {
    let hosts = json!([
        {
            "name": "homelab", "address": "ssh://orbit@100.101.102.103", "boxes": [research(), { "name": "ledger", "state": "unhealthy", "conflict": true, "instanceId": "b293" }],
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
async fn a_hypervisor_keeps_its_settings_and_loses_every_secret() {
    let host = |settings: Value| {
        json!({
            "name": "lab", "address": "https://pve.home.arpa:8006", "platform": "pve", "settings": settings,
            "status": { "state": "ready", "engine": "Proxmox VE 9", "hasImage": true, "phoneReady": false },
            "boxes": [{ "name": "research", "state": "starting", "privateBot": "ada", "detail": "Starting the desktop." }],
        })
    };
    let shown = json!({ "node": "pve-01", "image": "local:import/debian.qcow2", "storage": "local-lvm" });
    let mut sent = host(json!({ "node": "pve-01", "image": "local:import/debian.qcow2", "storage": "local-lvm", "token": "secret" }));
    sent["token"] = json!("secret");
    sent["boxes"][0]["token"] = json!("secret");
    let daemon = Daemon::answering(move |_| (200, json!({ "hosts": [sent] }))).await;
    assert_eq!(serde_json::to_value(daemon.client.box_hosts().await.unwrap()).unwrap(), json!([host(shown)]));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_network_of_a_managed_home_arrives_and_another_daemon_has_none() {
    for network in [json!({ "connected": true, "sshKey": "ssh-ed25519 AAAA skydocked-home" }), json!(null)] {
        let sent = network.clone();
        let daemon = Daemon::answering(move |line| match line {
            "GET /v1/boxes/network" => (200, json!({ "network": sent })),
            _ => (404, json!({ "error": "not found" })),
        })
        .await;
        assert_eq!(serde_json::to_value(daemon.client.box_network().await.unwrap()).unwrap(), network);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn discovery_and_placement_arrive_as_agentd_sent_them() {
    let detected = json!([{ "platform": "hv", "address": "local", "available": false, "detail": "Check administrator access." }]);
    let research = json!({ "host": "homelab", "box": "research" });
    let placement = json!({ "defaultBox": research, "assignments": [{ "bot": "ada", "target": research }], "privateBoxes": [] });
    let (found, placed) = (detected.clone(), placement.clone());
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/boxes/discovery" => (200, json!({ "detected": found })),
        "GET /v1/boxes/placement" => (200, json!({ "placement": placed })),
        _ => (404, json!({ "error": "not found" })),
    })
    .await;
    assert_eq!(serde_json::to_value(daemon.client.discover_box_hosts().await.unwrap()).unwrap(), detected);
    assert_eq!(serde_json::to_value(daemon.client.box_placement().await.unwrap()).unwrap(), placement);
}

#[tokio::test(flavor = "multi_thread")]
async fn placement_changes_name_the_bot_and_send_null_for_no_computer() {
    let daemon = Daemon::answering(|_| (200, json!({}))).await;
    let client = &daemon.client;
    let target = || serde_json::from_value(json!({ "host": "homelab", "box": "research", "instanceId": "a19c" })).unwrap();
    client.set_default_box(Some(target())).await.unwrap();
    client.set_default_box(None).await.unwrap();
    client.assign_box("ada", Some(target())).await.unwrap();
    client.assign_box("ada", None).await.unwrap();
    let research = json!({ "target": { "host": "homelab", "box": "research", "instanceId": "a19c" } });
    let expected = [
        ("PUT /v1/boxes/placement/default", research.clone()),
        ("PUT /v1/boxes/placement/default", json!({ "target": null })),
        ("PUT /v1/boxes/placement/bots/ada", research),
        ("PUT /v1/boxes/placement/bots/ada", json!({ "target": null })),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_screen_of_a_bot_never_brings_the_token_of_its_box() {
    let link = "http://127.0.0.1:7720/desktop/vnc.html#path=socket";
    let daemon = Daemon::answering(move |_| {
        (200, json!({ "connection": { "desktopUrl": link, "phone": { "address": "http://100.101.102.103:7720", "token": "box-token" } } }))
    })
    .await;
    assert_eq!(
        serde_json::to_value(daemon.client.connect_bot_screen("ada").await.unwrap()).unwrap(),
        json!({ "desktopUrl": link, "phone": null })
    );
    assert_eq!(daemon.asked(), [("POST /v1/boxes/placement/bots/ada/screen".to_owned(), json!({}))]);
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let connection = json!({ "desktopUrl": "http://127.0.0.1:7720/desktop/vnc.html#path=socket", "phone": { "address": "http://100.101.102.103:7720", "token": "box-token" } });
    let sent = connection.clone();
    let daemon = Daemon::answering(move |line| match line {
        "POST /v1/boxes/hosts/homelab/boxes/research/connect" => (200, json!({ "connection": sent })),
        "POST /v1/boxes/hosts/check" => (200, json!({ "certificate": "AA:BB" })),
        _ => (200, json!({ "box": research(), "host": {}, "removed": true })),
    })
    .await;
    let client = &daemon.client;
    client.attach_box_host(json!({ "name": "homelab", "address": "ssh://orbit@box" })).await.unwrap();
    assert_eq!(client.check_box_host(json!({ "name": "homelab", "address": "ssh://orbit@box" })).await.unwrap().as_deref(), Some("AA:BB"));
    client.provision_box("homelab", "research", None, false).await.unwrap();
    client.provision_box("homelab", "ledger", Some("ada"), true).await.unwrap();
    client.start_box("homelab", "research").await.unwrap();
    client.stop_box("homelab", "research").await.unwrap();
    assert_eq!(serde_json::to_value(client.connect_box("homelab", "research").await.unwrap()).unwrap(), connection);
    client.destroy_box("homelab", "research", "a19c").await.unwrap();
    client.detach_box_host("homelab").await.unwrap();
    let expected = [
        ("POST /v1/boxes/hosts", json!({ "name": "homelab", "address": "ssh://orbit@box" })),
        ("POST /v1/boxes/hosts/check", json!({ "name": "homelab", "address": "ssh://orbit@box" })),
        ("POST /v1/boxes/hosts/homelab/provision", json!({ "name": "research", "bot": null, "isPrivate": false })),
        ("POST /v1/boxes/hosts/homelab/provision", json!({ "name": "ledger", "bot": "ada", "isPrivate": true })),
        ("POST /v1/boxes/hosts/homelab/boxes/research/start", json!({})),
        ("POST /v1/boxes/hosts/homelab/boxes/research/stop", json!({})),
        ("POST /v1/boxes/hosts/homelab/boxes/research/connect", json!({})),
        ("DELETE /v1/boxes/hosts/homelab/boxes/research/instances/a19c", Value::Null),
        ("DELETE /v1/boxes/hosts/homelab", Value::Null),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_desktop_that_is_not_on_this_computer_is_refused() {
    for address in ["http://evil.example/desktop/", "https://127.0.0.1:7720/", "http://127.0.0.1.evil.example/", "javascript:alert(1)"] {
        let daemon = Daemon::answering(move |_| (200, json!({ "connection": { "desktopUrl": address, "phone": null } }))).await;
        assert!(matches!(daemon.client.connect_box("homelab", "research").await, Err(ApiError::Refused(_))), "{address}");
        assert!(matches!(daemon.client.connect_bot_screen("ada").await, Err(ApiError::Refused(_))), "{address}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_instance_route_cannot_look_like_success_on_an_old_server() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/boxes/hosts/homelab/provision" => (409, json!({ "error": "there is already a box named research" })),
        _ => (404, json!({ "error": "there is no such host" })),
    })
    .await;
    assert!(daemon.client.provision_box("homelab", "research", None, false).await.is_err());
    assert!(daemon.client.destroy_box("homelab", "research", "a19c").await.is_err());
    daemon.client.detach_box_host("homelab").await.unwrap();
    assert!(daemon.requests.lock().unwrap().iter().all(|request| request.authorization == format!("Bearer {TOKEN}")));
}
