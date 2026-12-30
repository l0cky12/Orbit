mod stand_in;

use orbit_desktop::meetings::Action;
use serde_json::json;
use stand_in::Daemon;

#[tokio::test(flavor = "multi_thread")]
async fn meeting_controls_stay_on_the_bots_fixed_routes() {
    let daemon = Daemon::answering(|_| (200, json!({ "history": [] }))).await;
    let join = json!({
        "link": "https://meet.google.com/abc-defg-hij", "consent": true, "signedIn": false, "replies": true, "useModel": false, "avatarFrame": "pixels"
    });
    let choice = json!({"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t"});
    let manual = json!({"mode":"replies","code":"abc-defg-hij","useModel":true,"token":"t","manual":true});
    let assisted = json!({"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","entry":"assisted","avatarFrame":"pixels"});
    let integrated = json!({"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","entry":"integrated"});
    let prepared = json!({"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","entry":"integratedAssisted"});
    let chrome = json!({"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","entry":"automaticChrome","avatarFrame":"pixels"});
    let automatic = json!({"mode":"replies","code":"abc-defg-hij","useModel":true,"token":"t","entry":"automatic","avatarFrame":{"background":"scene","body":"bot","poses":[{"x":210,"y":38,"gazeX":-7,"gazeY":2,"eyeRows":60}],"eyes":{"pixels":"eyes","x":38,"y":75}}});
    let mut hd = automatic.clone();
    hd["avatarFrame"] = json!({"hd":true, "background":"base","body":"bot","poses":[],
        "reaction":[{"x":477,"y":38,"gazeX":27,"gazeY":-16,"eyeRows":120}]});
    let mut still = join.clone();
    still["avatarFrame"] = json!({"hd":true,"still":"pixels"});
    for (action, expected, body) in [
        (json!({"kind":"join","options":still}), "POST /v1/meetings/bots/a%2Fb/join", still),
        (json!({"kind":"decide","id":"c/d","choice":hd}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", hd),
        (json!({"kind":"overview"}), "GET /v1/meetings/bots/a%2Fb", json!(null)),
        (json!({"kind":"signIn"}), "POST /v1/meetings/bots/a%2Fb/sign-in", json!({})),
        (json!({"kind":"disconnect"}), "DELETE /v1/meetings/bots/a%2Fb/profile", json!(null)),
        (json!({"kind":"join","options":join}), "POST /v1/meetings/bots/a%2Fb/join", join),
        (json!({"kind":"decide","id":"c/d","choice":choice}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", choice),
        (json!({"kind":"decide","id":"c/d","choice":manual}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", manual),
        (json!({"kind":"decide","id":"c/d","choice":assisted}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", assisted),
        (json!({"kind":"decide","id":"c/d","choice":chrome}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", chrome),
        (json!({"kind":"decide","id":"c/d","choice":automatic}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", automatic),
        (json!({"kind":"decide","id":"c/d","choice":prepared}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", prepared),
        (json!({"kind":"decide","id":"c/d","choice":integrated}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/decide", integrated),
        (json!({"kind":"privateTab","id":"c/d","action":"popOut"}), "POST /v1/meetings/bots/a%2Fb/c%2Fd/private-tab", json!({"action":"popOut"})),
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
        json!({"kind":"privateTab","id":"abc","action":"navigate"}),
        json!({"kind":"privateTab","id":"abc","action":"preview","url":"https://example.com"}),
        json!({"kind":"join","options":{"link":"x","signedIn":true,"useModel":true,"replies":true}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"cancel","replies":true}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","account":"test@example.org"}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"replies","code":"abc-defg-hij","useModel":true,"token":"t","signedIn":true}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","manual":"true"}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","entry":"account"}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"cancel","avatarFrame":"pixels"}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","avatarFrame":true}}),
        json!({"kind":"decide","id":"abc","choice":{"mode":"notes","code":"abc-defg-hij","useModel":true,"token":"t","avatarFrame":{"background":"a","body":"b","poses":[],"file":"bad"}}}),
        json!({"kind":"signIn","url":"https://example.com"}),
        json!({"kind":"notes","id":"r","bot":"other"}),
    ] {
        assert!(serde_json::from_value::<Action>(refused).is_err());
    }
}
