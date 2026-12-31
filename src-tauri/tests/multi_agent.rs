mod stand_in;

use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};
use skydocked_desktop::{
    agentd::{ApiError, FollowUpAction, Message},
    multi_agent::Action,
};
use stand_in::Daemon;

fn action(value: Value) -> Action {
    serde_json::from_value(value).unwrap()
}

fn bots(names: &[&str]) -> Value {
    let bots: Vec<Value> = names
        .iter()
        .map(|name| json!({ "id": name, "name": name.to_uppercase(), "instructions": "Be brief.", "selection": null }))
        .collect();
    json!({ "kind": "syncAgents", "bots": bots })
}

fn sessions_made(counter: &AtomicUsize) -> (u16, Value) {
    (201, json!({ "id": format!("s{}", counter.fetch_add(1, Ordering::SeqCst) + 1) }))
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_is_one_fixed_route() {
    let daemon = Daemon::answering(|_| (200, json!({ "rooms": [] }))).await;
    let wanted = [
        (json!({ "kind": "listRooms" }), "GET /v1/rooms", json!(null)),
        (json!({ "kind": "readRoom", "room": "a/b?c" }), "GET /v1/rooms/a%2Fb%3Fc", json!(null)),
        (
            json!({ "kind": "createRoom", "title": "Plan", "members": ["pip", "marlow"] }),
            "POST /v1/rooms",
            json!({ "title": "Plan", "members": ["pip", "marlow"] }),
        ),
        (json!({ "kind": "updateRoom", "room": "r1", "title": "New" }), "PATCH /v1/rooms/r1", json!({ "title": "New" })),
        (json!({ "kind": "updateRoom", "room": "r1", "members": ["pip"] }), "PATCH /v1/rooms/r1", json!({ "members": ["pip"] })),
        (json!({ "kind": "updateRoom", "room": "r1", "replyMode": "auto" }), "PATCH /v1/rooms/r1", json!({ "replyMode": "auto" })),
        (json!({ "kind": "setSpeaker", "room": "r1", "speaker": "pip" }), "PATCH /v1/rooms/r1", json!({ "speaker": "pip" })),
        (json!({ "kind": "setSpeaker", "room": "r1", "speaker": null }), "PATCH /v1/rooms/r1", json!({ "speaker": null })),
        (json!({ "kind": "deleteRoom", "room": "r1" }), "DELETE /v1/rooms/r1", json!(null)),
        (json!({ "kind": "postToRoom", "room": "r1", "text": "Hi" }), "POST /v1/rooms/r1/messages", json!({ "text": "Hi" })),
        (
            json!({ "kind": "postToRoom", "room": "r1", "text": "Hi", "id": "m1" }),
            "POST /v1/rooms/r1/messages",
            json!({ "text": "Hi", "id": "m1" }),
        ),
        (json!({ "kind": "stopRoom", "room": "r1" }), "POST /v1/rooms/r1/stop", json!({})),
        (json!({ "kind": "listSubagents", "agent": "pip & co" }), "GET /v1/subagents?agent=pip+%26+co", json!(null)),
        (json!({ "kind": "stopSubagent", "id": "w1" }), "POST /v1/subagents/w1/stop", json!({})),
    ];
    for (sent, line, body) in &wanted {
        daemon.client.multi_agent(action(sent.clone())).await.unwrap();
        let (asked, with) = daemon.asked().pop().unwrap();
        assert_eq!((asked.as_str(), &with), (*line, body), "{sent}");
    }
}

#[test]
fn the_page_cannot_name_a_route_or_an_unknown_action() {
    for refused in [
        json!({ "kind": "listRooms", "path": "/v1/sessions" }),
        json!({ "kind": "request", "method": "DELETE", "path": "/v1/rooms" }),
        json!({ "kind": "readRoom" }),
        json!({ "kind": "syncAgents", "bots": [{ "id": "pip", "name": "Pip", "instructions": "", "selection": null, "sessionId": "s1" }] }),
    ] {
        assert!(serde_json::from_value::<Action>(refused.clone()).is_err(), "{refused} was accepted");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sync_gives_each_bot_a_session_once_and_sends_them() {
    let made = AtomicUsize::new(0);
    let daemon = Daemon::answering(move |line| match line {
        "POST /v1/sessions" => sessions_made(&made),
        _ => (200, json!({ "agents": [] })),
    })
    .await;
    daemon.client.multi_agent(action(bots(&["pip", "marlow"]))).await.unwrap();
    let mut changed = bots(&["pip", "marlow"]);
    changed["bots"][1]["about"] = json!("Checks forecasts.");
    daemon.client.multi_agent(action(changed)).await.unwrap();

    let asked = daemon.asked();
    let lines: Vec<&str> = asked.iter().map(|(line, _)| line.as_str()).collect();
    assert_eq!(lines, ["POST /v1/sessions", "POST /v1/sessions", "PUT /v1/agents", "PUT /v1/agents"]);
    let agents = &asked[3].1["agents"];
    assert_eq!(agents[0], json!({ "id": "pip", "name": "PIP", "instructions": "Be brief.", "selection": null, "sessionId": "s1" }));
    assert_eq!(agents[1]["sessionId"], "s2");
    assert_eq!(agents[1]["about"], "Checks forecasts.");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_created_in_chat_keeps_its_session_when_the_desktop_accepts_it() {
    let daemon = Daemon::answering(|line| match line {
        "PUT /v1/agents" => (200, json!({ "created": [{ "id": "mail", "sessionId": "mail-chat" }] })),
        _ => (404, json!({})),
    })
    .await;
    daemon.client.sessions.set("pip", "pip-chat").unwrap();
    daemon.client.multi_agent(action(bots(&["pip"]))).await.unwrap();
    daemon.client.multi_agent(action(bots(&["pip", "mail"]))).await.unwrap();
    let asked = daemon.asked();
    assert_eq!(asked[1].1["agents"][1]["sessionId"], "mail-chat");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_that_agentd_forgot_is_replaced_instead_of_failing_every_sync() {
    let (made, puts) = (AtomicUsize::new(1), AtomicUsize::new(0));
    let daemon = Daemon::answering(move |line| match line {
        "POST /v1/sessions" => sessions_made(&made),
        "GET /v1/sessions/old" => (404, json!({ "error": "there is no such session" })),
        "GET /v1/sessions/kept" => (200, json!({ "lastSeq": 4 })),
        "PUT /v1/agents" if puts.fetch_add(1, Ordering::SeqCst) == 0 => (404, json!({ "error": "there is no session for PIP" })),
        _ => (200, json!({ "agents": [] })),
    })
    .await;
    daemon.client.sessions.set("pip", "old").unwrap();
    daemon.client.sessions.set("marlow", "kept").unwrap();
    daemon.client.multi_agent(action(bots(&["pip", "marlow"]))).await.unwrap();

    let asked = daemon.asked();
    let lines: Vec<&str> = asked.iter().map(|(line, _)| line.as_str()).collect();
    assert_eq!(lines, ["PUT /v1/agents", "GET /v1/sessions/old", "POST /v1/sessions", "GET /v1/sessions/kept", "PUT /v1/agents"]);
    let sent: Vec<&str> = asked[4].1["agents"].as_array().unwrap().iter().map(|agent| agent["sessionId"].as_str().unwrap()).collect();
    assert_eq!(sent, ["s2", "kept"]);
    assert_eq!(daemon.client.sessions.get("pip").as_deref(), Some("s2"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_route_that_is_missing_fails_once_instead_of_looping() {
    let daemon =
        Daemon::answering(|line| if line == "GET /v1/sessions/s1" { (200, json!({})) } else { (404, json!({ "error": "no such route" })) })
            .await;
    daemon.client.sessions.set("pip", "s1").unwrap();
    let error = daemon.client.multi_agent(action(bots(&["pip"]))).await.unwrap_err();
    assert!(matches!(error, ApiError::Missing(_)));
    assert_eq!(daemon.asked().iter().filter(|(line, _)| line == "PUT /v1/agents").count(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unknown_queue_answer_keeps_the_chat_and_routines() {
    for (status, response) in
        [(404, json!({"error": "no such route"})), (200, json!({})), (200, json!({"status": "blocked", "sessionId": "wrong"}))]
    {
        let daemon = Daemon::answering(move |_| (status, response.clone())).await;
        let client = &daemon.client;
        client.sessions.set("pip", "s1").unwrap();
        client.sessions.set_routine("r1", "pip").unwrap();
        assert!(matches!(client.forget("pip").await, Err(ApiError::Refused(_))));
        assert!(matches!(client.forget_all(vec![]).await, Err(ApiError::Refused(_))));
        assert_eq!(client.sessions.get("pip").as_deref(), Some("s1"));
        assert_eq!(client.sessions.bot_of("r1").as_deref(), Some("pip"));
        assert!(client.sessions.forgotten().is_empty());
        assert!(client.sessions.forgotten_routines().is_empty());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bot_that_is_forgotten_gets_no_session_from_a_later_sync() {
    let made = AtomicUsize::new(0);
    let daemon = Daemon::answering(move |line| match line {
        "POST /v1/sessions" => sessions_made(&made),
        "POST /v1/desktop/retire-queues" => (200, json!({"status": "retired"})),
        _ => (200, json!({ "agents": [] })),
    })
    .await;
    daemon.client.multi_agent(action(bots(&["pip", "marlow"]))).await.unwrap();
    daemon.client.forget("pip").await.unwrap();
    daemon.client.multi_agent(action(bots(&["marlow"]))).await.unwrap();

    let asked = daemon.asked();
    assert_eq!(asked.iter().filter(|(line, _)| line == "POST /v1/sessions").count(), 2);
    let agents = asked.last().unwrap().1["agents"].as_array().unwrap().clone();
    assert_eq!(agents.iter().map(|agent| agent["id"].as_str().unwrap()).collect::<Vec<_>>(), ["marlow"]);
    assert_eq!(daemon.client.sessions.get("pip"), None);
}

#[tokio::test]
async fn a_waiting_send_and_a_stale_roster_cannot_recreate_a_removed_chat() {
    for reset in [false, true] {
        let made = AtomicUsize::new(0);
        let daemon = Daemon::answering(move |line| match line {
            "POST /v1/sessions" => sessions_made(&made),
            "POST /v1/desktop/retire-queues" => (200, json!({"status": "retired"})),
            _ => (200, json!({})),
        })
        .await;
        let client = &daemon.client;
        let roster = || action(bots(&["pip", "chief-of-staff"]));
        client.multi_agent(roster()).await.unwrap();
        let message = Message { turn_id: "late", text: "Not in a hidden chat", selection: None, instructions: "", skill: None };
        let next = FollowUpAction::Enqueue { id: "next".into(), text: "Wait".into(), selection: None };
        let (removal, sent, synced, queued) = tokio::join!(
            biased;
            async { if reset { client.forget_all(vec!["new-bot".into()]).await } else { client.forget("pip").await } },
            client.send("pip", "Pip", &message),
            client.multi_agent(roster()),
            client.chat_follow_ups("pip", Some("s1"), next),
        );
        removal.unwrap();
        assert!(matches!(sent, Err(ApiError::Missing(_))));
        assert!(matches!(synced, Err(ApiError::Missing(_))));
        assert!(matches!(queued, Err(ApiError::Missing(_))));
        assert_eq!(client.sessions.get("pip"), None);
        if reset {
            let first_send = client.send("new-bot", "New Bot", &message).await;
            assert!(matches!(first_send, Err(ApiError::Missing(_))));
        }
        assert_eq!(daemon.asked().len(), 4);
        client.multi_agent(action(bots(&["chief-of-staff"]))).await.unwrap();
        assert_eq!(client.sessions.get("chief-of-staff").as_deref(), Some(if reset { "s3" } else { "s2" }));
    }
}

#[tokio::test]
async fn the_next_enqueue_reopens_a_chat_when_the_removal_reply_was_unreadable() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/desktop/retire-queues" => (200, json!("incomplete reply")),
        "POST /v1/desktop/restore-queues" => (200, json!({"restored": true})),
        "POST /v1/sessions/s1/follow-ups" => (202, json!({"sessionId": "s1"})),
        _ => (404, json!({})),
    })
    .await;
    let client = &daemon.client;
    client.sessions.set("pip", "s1").unwrap();
    assert!(client.forget("pip").await.is_err());
    let next = FollowUpAction::Enqueue { id: "next".into(), text: "Wait".into(), selection: None };
    let answer = client.chat_follow_ups("pip", Some("s1"), next).await.unwrap().unwrap();
    assert_eq!(answer["sessionId"], "s1");
    let asked = daemon.asked();
    let lines: Vec<&str> = asked.iter().map(|(line, _)| line.as_str()).collect();
    assert_eq!(lines, ["POST /v1/desktop/retire-queues", "POST /v1/desktop/restore-queues", "POST /v1/sessions/s1/follow-ups"]);
    assert!(asked[0].1["operationId"].is_string());
    assert_eq!(asked[1].1["operationId"], asked[0].1["operationId"]);
}
