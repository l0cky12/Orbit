mod stand_in;

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use serde_json::json;
use skydocked_desktop::meetings::RecordingAction;
use stand_in::Daemon;
use tokio::time::{sleep, timeout};

#[tokio::test(flavor = "multi_thread")]
async fn recordings_stay_on_their_fixed_routes() {
    let daemon = Daemon::answering(|_| (200, json!({ "active": null }))).await;
    for (action, expected, body) in [
        (json!({"kind":"overview"}), "GET /v1/meetings", json!(null)),
        (json!({"kind":"keepLocal","on":true}), "PUT /v1/meetings/settings", json!({"keepLocal": true})),
        (json!({"kind":"open","id":"a/b"}), "GET /v1/meetings/a%2Fb", json!(null)),
        (json!({"kind":"remove","id":"r"}), "DELETE /v1/meetings/r", json!(null)),
        (json!({"kind":"stop","id":"r"}), "POST /v1/meetings/r/stop", json!({})),
        (json!({"kind":"mute","id":"r","on":true}), "POST /v1/meetings/r/mute", json!({"muted": true})),
        (json!({"kind":"local","id":"r","on":false}), "POST /v1/meetings/r/local", json!({"local": false})),
        (json!({"kind":"writeReport","id":"r"}), "POST /v1/meetings/r/report", json!({})),
        (json!({"kind":"removeProfile","id":"p?"}), "DELETE /v1/meetings/profiles/p%3F", json!(null)),
    ] {
        let answer = daemon.client.recordings(serde_json::from_value(action).unwrap()).await.unwrap();
        assert_eq!(answer, json!({ "active": null }));
        assert_eq!(daemon.asked().last(), Some(&(expected.to_string(), body)));
    }
    for refused in [json!({"kind":"overview","method":"POST"}), json!({"kind":"stop"}), json!({"kind":"mute","id":"r","muted":true})] {
        assert!(serde_json::from_value::<RecordingAction>(refused).is_err());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_latest_claim_waits_for_a_recording() {
    let held = Arc::new(AtomicBool::new(true));
    let is_held = held.clone();
    let daemon = Daemon::answering(move |_| {
        tokio::task::block_in_place(|| {
            while is_held.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        (200, json!({ "start": { "id": "call", "link": null } }))
    })
    .await;
    let claim = || {
        let client = daemon.client.clone();
        tokio::spawn(async move { client.claim_recording().await.unwrap() })
    };
    let of_an_old_page = claim();
    sleep(Duration::from_millis(100)).await;
    let latest = claim();
    assert_eq!(timeout(Duration::from_secs(5), of_an_old_page).await.unwrap().unwrap(), json!({ "start": null }));
    assert!(!latest.is_finished());
    held.store(false, Ordering::Relaxed);
}
