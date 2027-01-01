mod stand_in;

use serde_json::{Value, json};
use skydocked_desktop::{agentd::ApiError, routines::Schedule};
use stand_in::{Daemon, TOKEN};

fn schedule() -> Value {
    json!({
        "kind": "event",
        "source": { "kind": "github", "repository": "owner/name", "topics": ["pull_request"] },
        "filter": [{ "path": "branch", "op": "is", "value": "fix-login" }],
        "cooldownSeconds": 0,
        "maxRunsPerHour": 10,
    })
}

fn log() -> Value {
    json!({
        "events": [
            { "id": 2, "source": "webhook", "type": "deploy.failed", "payload": { "status": "failure" }, "receivedAt": "2030-01-01T10:05:00.000Z", "outcome": "matched", "reason": "", "sessionId": "s1" },
            { "id": 1, "source": "webhook", "type": "push", "payload": null, "receivedAt": "2030-01-01T10:00:00.000Z", "outcome": "rate_limited", "reason": "already started 10 runs within an hour", "sessionId": null },
        ],
        "hook": { "url": "http://127.0.0.1:4000/hooks/r1", "isPublic": false, "hasSecret": true },
        "poll": null,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/routines/r%2F1/events" => (200, log()),
        "POST /v1/routines/r%2F1/hook-secret" => (201, json!({ "secret": "whsec_abc" })),
        _ => (200, json!({ "results": [{ "type": "pull_request.opened", "receivedAt": null, "matched": true, "reason": "", "payload": { "branch": "fix-login" } }] })),
    })
    .await;
    let client = &daemon.client;
    assert_eq!(serde_json::to_value(client.trigger_events("r/1").await.unwrap()).unwrap(), log());
    assert_eq!(client.rotate_hook_secret("r/1").await.unwrap(), "whsec_abc");
    client.review_skipped("r/1", 203).await.unwrap();
    let wanted: Schedule = serde_json::from_value(schedule()).unwrap();
    let results = client.test_trigger(&wanted, Some("r/1")).await.unwrap();
    client.test_trigger(&wanted, None).await.unwrap();
    assert_eq!((results.len(), results[0].matched, results[0].received_at.as_deref()), (1, true, None));
    let expected = [
        ("GET /v1/routines/r%2F1/events", Value::Null),
        ("POST /v1/routines/r%2F1/hook-secret", Value::Null),
        ("POST /v1/routines/r%2F1/review-skipped", json!({ "through": 203 })),
        ("POST /v1/triggers/test", json!({ "schedule": schedule(), "routineId": "r/1" })),
        ("POST /v1/triggers/test", json!({ "schedule": schedule() })),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_named_fields_reach_the_window() {
    let daemon = Daemon::answering(|_| {
        let mut leaking = log();
        leaking["token"] = json!(TOKEN);
        leaking["hook"]["secret"] = json!("whsec_leak");
        leaking["events"][0]["routineId"] = json!("r1");
        (200, leaking)
    })
    .await;
    let shown = serde_json::to_value(daemon.client.trigger_events("r1").await.unwrap()).unwrap();
    assert_eq!(shown, log());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_words_of_agentd_reach_the_window_when_a_routine_has_no_webhook() {
    let daemon = Daemon::answering(|_| (409, json!({ "error": "this routine has no webhook" }))).await;
    let error = daemon.client.rotate_hook_secret("r1").await.unwrap_err();
    assert!(matches!(&error, ApiError::Busy(message) if message == "this routine has no webhook"), "{error:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_routine_that_events_start_keeps_its_schedule_through_the_listing() {
    let routine =
        json!({ "id": "r1", "title": "Review", "prompt": "Review it", "schedule": schedule(), "paused": false, "nextRunAt": null });
    let run = json!({ "id": "turn-1", "routineId": "r1", "trigger": "event", "scheduledFor": null, "startedAt": "2030-01-01T10:05:00.000Z", "sessionId": "s1", "outcome": "running", "reason": "" });
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/routines?capabilities=1" => (200, json!({ "routines": [routine] })),
        _ => (200, json!({ "runs": [run] })),
    })
    .await;
    let listing = daemon.client.routines().await.unwrap();
    assert_eq!(serde_json::to_value(&listing.routines[0].schedule).unwrap(), schedule());
    assert_eq!(serde_json::to_value(&listing.runs[0]).unwrap()["trigger"], "event");
}

#[tokio::test]
async fn desktop_records_new_routine_owners_and_restores_only_known_missing_owners() {
    let routine = |id| json!({ "id": id, "title": "Review", "prompt": "Review it", "schedule": schedule(), "paused": false });
    let mut current = routine("new");
    current["botId"] = json!("ada");
    let daemon = Daemon::answering(move |line| match line {
        "POST /v1/routines" => (201, current.clone()),
        "GET /v1/routines?capabilities=1" => {
            (200, json!({ "routines": [current, routine("old"), routine("unknown")], "restoreOwners": true }))
        }
        "POST /v1/routine-owners" => (200, json!({ "restored": 1 })),
        _ => (200, json!({ "runs": [] })),
    })
    .await;
    let client = &daemon.client;
    let draft = json!({ "title": "Review", "prompt": "Review it", "schedule": schedule() });
    client.create_routine("ada", &serde_json::from_value(draft).unwrap()).await.unwrap();
    client.sessions.set_routine("old", "bo").unwrap();
    client.sessions.set_routine("new", "outdated").unwrap();
    let listing = client.routines().await.unwrap();
    assert_eq!(listing.routines[0].bot_id.as_deref(), Some("ada"));
    assert_eq!(listing.routines[1].bot_id.as_deref(), Some("bo"));
    assert_eq!(listing.routines[2].bot_id, None);
    let asked = daemon.asked();
    assert_eq!(asked[0].1["botId"], "ada");
    assert_eq!(asked[2], ("POST /v1/routine-owners".into(), json!([{ "routineId": "old", "botId": "bo" }])));
}

#[tokio::test]
async fn a_paused_owner_restore_does_not_hide_the_routines_or_their_history() {
    let routine = json!({ "id": "r1", "title": "Review", "prompt": "Review it", "schedule": schedule(), "paused": false });
    let run = json!({ "id": "run1", "routineId": "r1", "trigger": "event", "startedAt": "2030-01-01T10:05:00Z", "sessionId": "s1", "outcome": "completed", "reason": "" });
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/routines?capabilities=1" => (200, json!({ "routines": [routine], "restoreOwners": true })),
        "POST /v1/routine-owners" => (409, json!({ "error": "This copy is paused for Skydocked Home." })),
        "GET /v1/routines/r1/runs" => (200, json!({ "runs": [run] })),
        _ => (404, json!({ "error": "Unexpected request" })),
    })
    .await;
    daemon.client.sessions.set_routine("r1", "ada").unwrap();
    let listing = daemon.client.routines().await.unwrap();
    assert_eq!(listing.routines[0].bot_id.as_deref(), Some("ada"));
    assert_eq!(listing.runs[0].id, "run1");
    assert_eq!(daemon.asked()[1].0, "POST /v1/routine-owners");
}
