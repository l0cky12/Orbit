#[allow(dead_code, unused_imports, reason = "windows.rs needs it")]
#[path = "../src/journal.rs"]
mod journal;
#[allow(dead_code, reason = "the tests need only the rules, not the windows")]
#[path = "../src/windows.rs"]
mod windows;

use tauri::Url;
use windows::{Request, Route, route};

fn routed(request: Request, address: &str) -> Route {
    route(request, &Url::parse(address).unwrap())
}

#[test]
fn the_pages_of_skydocked_stay_in_the_window() {
    for address in ["tauri://localhost/index.html?quick=center", "blob:tauri://localhost/0b1f7c1e"] {
        assert_eq!(routed(Request::Navigation, address), Route::Page, "{address}");
    }
}

#[test]
fn embedded_pages_can_load_srcdoc_only_in_the_window() {
    for suffix in ["", "?", "#", "/", "?other", "#other", "/other"] {
        let address = format!("about:srcdoc{suffix}");
        let expected = if suffix.is_empty() { Route::Page } else { Route::Nowhere };
        assert_eq!(routed(Request::Navigation, &address), expected, "{address}");
        assert_eq!(routed(Request::NewWindow, &address), Route::Nowhere, "{address}");
    }
}

#[test]
fn a_navigation_never_opens_the_browser() {
    for address in ["https://example.com/?stolen=secret", "http://example.com/", "file:///etc/passwd", "data:text/html,hi", "about:blank"] {
        assert_eq!(routed(Request::Navigation, address), Route::Nowhere, "{address}");
    }
}

#[test]
fn a_plain_web_link_opens_the_browser() {
    for address in [
        "https://example.com/",
        "https://www.skydocked.com/bots#from=714113fb-3b95-41c1-b0df-b4c16588078a",
        "http://localhost:3000/a%20b?q=caf%C3%A9#part",
        "https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455&state=stub",
        "https://github.com/o/r/issues/new?body=one%0D%0A%09two%0athree",
        "https://example.com/?user=me@example.com",
        "https://example.com/100%25",
    ] {
        assert_eq!(routed(Request::NewWindow, address), Route::Browser, "{address}");
    }
}

#[test]
fn a_link_with_another_scheme_opens_nothing() {
    for address in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "data:text/html,hi",
        "mailto:me@example.com",
        "vscode://open?file=a",
        "blob:https://example.com/0b1f7c1e",
        "tauri://localhost/index.html",
    ] {
        assert_eq!(routed(Request::NewWindow, address), Route::Nowhere, "{address}");
    }
}

#[test]
fn a_link_with_credentials_opens_nothing() {
    for address in
        ["https://me:secret@example.com/", "https://me@example.com/", "https://:secret@example.com/", "https://bank.example@evil.example/"]
    {
        assert_eq!(routed(Request::NewWindow, address), Route::Nowhere, "{address}");
    }
}

#[test]
fn a_link_with_control_characters_opens_nothing() {
    for address in
        ["https://example.com/%00", "https://example.com/?q=%1b[2J", "https://example.com/#%7F", "https://example.com/?q=a\u{1}b"]
    {
        assert_eq!(routed(Request::NewWindow, address), Route::Nowhere, "{address}");
    }
}

#[test]
fn a_link_opens_only_up_to_the_longest_length() {
    let link = |length: usize| format!("{:a<length$}", "https://example.com/");
    assert_eq!(routed(Request::NewWindow, &link(4096)), Route::Browser);
    assert_eq!(routed(Request::NewWindow, &link(4097)), Route::Nowhere);
}

#[cfg(unix)]
#[test]
fn only_a_google_meet_call_opens_without_a_click() {
    let opens = |address: &str| windows::is_meeting(&Url::parse(address).unwrap());
    for address in ["https://meet.google.com/abc-defg-hij", "https://meet.google.com/ABC-defg-hij/?authuser=1#x"] {
        assert!(opens(address), "{address}");
    }
    for address in [
        "http://meet.google.com/abc-defg-hij",
        "https://meet.google.com/",
        "https://meet.google.com/new",
        "https://meet.google.com/abc-defg-hi1",
        "https://meet.google.com/abcd-efg-hij",
        "https://meet.google.com/abc-defg-hij/settings",
        "https://meet.google.com:8443/abc-defg-hij",
        "https://me@meet.google.com/abc-defg-hij",
        "https://meet.google.com.example.com/abc-defg-hij",
        "https://example.com/abc-defg-hij",
        "https://meet.google.com/abc-defg-hij?q=%1b",
    ] {
        assert!(!opens(address), "{address}");
    }
}

#[cfg(windows)]
#[test]
fn only_the_local_webview_origin_can_navigate_to_the_app() {
    assert_eq!(routed(Request::Navigation, "http://tauri.localhost/index.html"), Route::Page);
    assert_eq!(routed(Request::Navigation, "http://tauri.localhost/index.html?point=screen"), Route::Page);
    for address in ["http://tauri.localhost:8080/", "http://tauri.localhost.example.com/", "http://user@tauri.localhost/"] {
        assert_eq!(routed(Request::Navigation, address), Route::Nowhere, "{address}");
    }
}
