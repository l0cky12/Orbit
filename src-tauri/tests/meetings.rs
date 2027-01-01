mod stand_in;

use skydocked_desktop::meetings::Action;
use serde_json::json;
use stand_in::Daemon;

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
