mod stand_in;

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use orbit_desktop::meetings::{Action, RecordingAction};
use serde_json::json;
use stand_in::Daemon;
use tokio::time::{sleep, timeout};

#[tokio::test(flavor = "multi_thread")]
async fn meeting_controls_stay_on_the_bots_fixed_routes() {
    let daemon = Daemon::answering(|_| (200, json!({ "history": [] }))).await;
    let join = json!({
        "link": "https://meet.google.com/abc-defg-hij", "consent": true, "signedIn": false, "replies": true, "useModel": false
    });
    for (action, expected, body) in [
        (json!({"kind":"overview"}), "GET /v1/meetings/bots/a%2Fb", json!(null)),
        (json!({"kind":"signIn"}), "POST /v1/meetings/bots/a%2Fb/sign-in", json!({})),
        (json!({"kind":"disconnect"}), "DELETE /v1/meetings/bots/a%2Fb/profile", json!(null)),
        (json!({"kind":"join","options":join}), "POST /v1/meetings/bots/a%2Fb/join", join),
        (json!({"kind":"leave","id":"call"}), "POST /v1/meetings/bots/a%2Fb/call/leave", json!({})),
        (json!({"kind":"mute","id":"call","muted":true}), "POST /v1/meetings/bots/a%2Fb/call/mute", json!({"muted": true})),
        (json!({"kind":"skipSummary","id":"call"}), "POST /v1/meetings/bots/a%2Fb/call/skip-summary", json!({})),
        (json!({"kind":"notes","id":"r?s"}), "GET /v1/meetings/bots/a%2Fb/notes/r%3Fs", json!(null)),
        (json!({"kind":"remove","id":"r"}), "DELETE /v1/meetings/bots/a%2Fb/notes/r", json!(null)),
    ] {
        daemon.client.meeting("a/b", serde_json::from_value(action).unwrap()).await.unwrap();
        assert_eq!(daemon.asked().last(), Some(&(expected.to_string(), body)));
    }
}

#[test]
fn meeting_requests_need_an_explicit_choice_and_cannot_name_a_route() {
    for refused in [
        json!({"kind":"overview","method":"POST"}),
        json!({"kind":"join","options":{"link":"x","signedIn":true,"useModel":true,"replies":true}}),
        json!({"kind":"signIn","url":"https://example.com"}),
        json!({"kind":"notes","id":"r","bot":"other"}),
    ] {
        assert!(serde_json::from_value::<Action>(refused).is_err());
    }
}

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
