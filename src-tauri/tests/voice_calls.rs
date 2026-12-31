mod stand_in;

use serde_json::{from_value, json};
use skydocked_desktop::{
    agentd::ApiError,
    voice_calls::{NewCall, Turn},
};
use stand_in::Daemon;

#[tokio::test]
async fn a_call_opens_in_the_chat_of_its_bot_and_takes_turns() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/sessions" => (201, json!({ "id": "chat" })),
        "POST /v1/sessions/chat/voice-calls" => (201, json!({ "callId": "call" })),
        "POST /v1/voice-calls/call/turns" => (202, json!({ "result": "started" })),
        "GET /v1/voice-calls/call/report" => (200, json!({ "state": "writing" })),
        "POST /v1/voice-calls/call/end" => (200, json!({ "result": "ended" })),
        _ => (404, json!({ "error": "This call has ended." })),
    })
    .await;
    let call: NewCall =
        from_value(json!({ "botId": "pip", "botName": "Pip", "instructions": "Be brief.", "voiceCall": "offline" })).unwrap();
    assert_eq!(daemon.client.open_voice_call(&call).await.unwrap(), "call");
    let turn: Turn = from_value(json!({ "turnId": "t1", "text": "Stop.", "heard": "Once" })).unwrap();
    daemon.client.take_call_turn("call", &turn).await.unwrap();
    assert_eq!(daemon.client.call_report("call").await.unwrap(), json!({ "state": "writing" }));
    daemon.client.end_voice_call("call").await.unwrap();
    daemon.client.end_voice_call("gone").await.unwrap();
    assert!(matches!(daemon.client.take_call_turn("gone", &turn).await, Err(ApiError::Missing(why)) if why == "This call has ended."));

    let asked = daemon.asked();
    assert_eq!(asked[1].1, json!({ "voiceCall": "offline", "persona": { "id": "pip", "instructions": "Be brief." } }));
    assert_eq!(asked[2].1, json!({ "turnId": "t1", "text": "Stop.", "joins": false, "heard": "Once" }));
}

#[tokio::test]
async fn following_a_call_that_is_over_says_so_once() {
    let daemon = Daemon::answering(|_| (404, json!({ "error": "This call has ended." }))).await;
    let mut updates = vec![];
    daemon
        .client
        .follow_voice_call("call", |update| {
            updates.push(update);
            true
        })
        .await;
    assert_eq!(updates, [json!({ "kind": "over" })]);
}
