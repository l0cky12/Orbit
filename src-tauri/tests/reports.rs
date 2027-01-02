use reqwest::Url;
use serde_json::{Value, json};
use skydocked_desktop::reports::{Progress, Sent, client, endpoint, package, progress, send, system_name};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::mpsc,
};

const ID: &str = "3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b";

/// A server that gives every request the same raw answer, and reports each request it read.
async fn serve(answer: String) -> (Url, mpsc::UnboundedReceiver<String>) {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", server.local_addr().unwrap()).parse().unwrap();
    let (requests, heard) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = server.accept().await {
            let mut request = Vec::new();
            let mut chunk = [0; 4096];
            while !complete(&request) {
                match stream.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(size) => request.extend_from_slice(&chunk[..size]),
                }
            }
            drop(requests.send(String::from_utf8_lossy(&request).into_owned()));
            stream.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    (url, heard)
}

fn complete(request: &[u8]) -> bool {
    let text = String::from_utf8_lossy(request);
    let Some((head, body)) = text.split_once("\r\n\r\n") else { return false };
    let length = head.lines().find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:")?.trim().parse().ok());
    body.len() >= length.unwrap_or(0)
}

fn json_answer(status: &str, body: &str) -> String {
    format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
}

fn report() -> Value {
    json!({ "id": ID, "description": "The sidebar flickers." })
}

#[tokio::test]
async fn the_report_goes_to_the_worker_unchanged() {
    let (url, mut requests) = serve(json_answer("201 Created", r#"{"number":42}"#)).await;
    let body = json!({
        "id": ID,
        "description": "Skydocked closed when I opened a chat. The ending is not trimmed away.",
        "steps": "1. Open a chat",
        "email": "sam@example.com",
        "log": "Log, 1 lines\nmeeting failed step=opening\n",
        "diagnostics": {
            "version": "0.2.2-nightly.20261231.115", "package": "appimage", "platform": "linux", "system": "Debian GNU/Linux 13 (trixie)",
            "desktop": "ubuntu:GNOME", "session": "wayland", "home": false, "provider": "claude-cli",
            "daemon": "running", "config": "readable", "sandbox": "works",
        },
    });

    let sent = send(&client(), &url.join("/v1/reports").unwrap(), body.clone()).await;

    assert_eq!(sent, Sent::Sent { number: 42 });
    let request = requests.recv().await.unwrap();
    assert!(request.starts_with("POST /v1/reports HTTP/1.1"), "{request}");
    assert!(!request.to_ascii_lowercase().contains("authorization"), "{request}");
    let posted: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
    assert_eq!(posted, body);
}

#[tokio::test]
async fn a_report_without_diagnostics_posts_none() {
    let (url, mut requests) = serve(json_answer("200 OK", r#"{"number":7}"#)).await;
    assert_eq!(send(&client(), &url, report()).await, Sent::Sent { number: 7 });
    let request = requests.recv().await.unwrap();
    assert_eq!(serde_json::from_str::<Value>(request.split_once("\r\n\r\n").unwrap().1).unwrap(), report());
}

#[tokio::test]
async fn each_worker_answer_has_one_status_and_the_ui_sees_nothing_else() {
    let answers = [
        ("400 Bad Request", Sent::Invalid),
        ("422 Unprocessable Entity", Sent::Sensitive),
        ("429 Too Many Requests", Sent::Throttled),
        ("409 Conflict", Sent::Uncertain),
        ("503 Service Unavailable", Sent::Unavailable),
        ("500 Internal Server Error", Sent::Unavailable),
        ("404 Not Found", Sent::Unavailable),
    ];
    for (status, expected) in answers {
        let (url, _) = serve(json_answer(status, r#"{"error":"token ghp_secret leaked here"}"#)).await;
        let sent = send(&client(), &url, report()).await;
        assert_eq!(sent, expected, "{status}");
        assert!(!serde_json::to_string(&sent).unwrap().contains("ghp_secret"));
    }
}

#[tokio::test]
async fn a_success_without_an_issue_number_is_uncertain() {
    for body in [r#"{}"#, r#"{"number":0}"#, r#"{"number":-1}"#, r#"{"number":1.5}"#, r#"{"number":"4"}"#, "not json"] {
        let (url, _) = serve(json_answer("201 Created", body)).await;
        assert_eq!(send(&client(), &url, report()).await, Sent::Uncertain, "{body}");
    }
}

#[tokio::test]
async fn a_redirect_is_not_followed() {
    let (elsewhere, mut asked) = serve(json_answer("201 Created", r#"{"number":1}"#)).await;
    let redirect = format!("HTTP/1.1 307 Temporary Redirect\r\nlocation: {elsewhere}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    let (url, _) = serve(redirect).await;

    assert_eq!(send(&client(), &url, report()).await, Sent::Unavailable);
    assert!(asked.try_recv().is_err(), "the redirect target was asked");
}

#[tokio::test]
async fn losing_the_reply_after_posting_is_uncertain() {
    let (url, mut requests) = serve(String::new()).await;
    assert_eq!(send(&client(), &url, report()).await, Sent::Uncertain);
    assert!(requests.try_recv().unwrap().starts_with("POST "));
}

#[tokio::test]
async fn a_worker_that_cannot_be_reached_is_offline() {
    let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", closed.local_addr().unwrap()).parse().unwrap();
    drop(closed);
    assert_eq!(send(&client(), &url, report()).await, Sent::Offline);
}

#[tokio::test]
async fn a_report_of_the_wrong_shape_never_leaves_skydocked() {
    let (url, mut requests) = serve(json_answer("201 Created", r#"{"number":1}"#)).await;
    let long = "a".repeat(4001);
    let reports = [
        json!({ "description": "no id" }),
        json!({ "id": ID }),
        json!({ "id": "not-a-uuid", "description": "x" }),
        json!({ "id": "3f2b8c1e-5d4a-1e6f-9a7b-1c2d3e4f5a6b", "description": "a v1 id" }),
        json!({ "id": "3f2b8c1e-5d4a-4e6f-7a7b-1c2d3e4f5a6b", "description": "a wrong variant" }),
        json!({ "id": ID, "description": "" }),
        json!({ "id": ID, "description": "  \n " }),
        json!({ "id": ID, "description": " padded " }),
        json!({ "id": ID, "description": long }),
        json!({ "id": ID, "description": "x", "extra": true }),
        json!({ "id": ID, "description": "x", "diagnostics": { "version": "1", "cwd": "/home/me" } }),
        json!({ "id": ID, "description": "x", "diagnostics": { "sandbox": true } }),
        json!({ "id": ID, "description": "x", "diagnostics": { "package": "/home/private" } }),
        json!({ "id": ID, "description": "x", "diagnostics": { "version": "0.2.0-private" } }),
        json!({ "id": ID, "description": "x", "diagnostics": { "version": "0.2.0-nightly.private.1" } }),
        json!({ "id": ID, "description": "x", "diagnostics": { "system": "[a](b)" } }),
        json!({ "id": ID, "description": "x", "diagnostics": { "provider": "https://private" } }),
        json!({ "id": ID, "description": "x", "steps": " " }),
        json!({ "id": ID, "description": "x", "email": "sam" }),
        json!({ "id": ID, "description": "x", "log": "a".repeat(256 * 1024 + 1) }),
        json!("a string"),
    ];
    for report in reports {
        assert_eq!(send(&client(), &url, report.clone()).await, Sent::Invalid, "{report}");
    }
    assert!(requests.try_recv().is_err());

    let longest = json!({ "id": ID.to_uppercase(), "description": "é".repeat(4000) });
    assert_eq!(send(&client(), &url, longest).await, Sent::Sent { number: 1 });
}

#[test]
fn the_ui_gets_a_tagged_object() {
    let seen = |sent: Sent| serde_json::to_value(sent).unwrap();
    assert_eq!(seen(Sent::Sent { number: 9 }), json!({ "status": "sent", "number": 9 }));
    assert_eq!(seen(Sent::Offline), json!({ "status": "offline" }));
    assert_eq!(seen(Sent::Sensitive), json!({ "status": "sensitive" }));
}

#[test]
fn reporting_needs_a_bare_https_origin() {
    let good = ["https://reports.example", "https://reports.example/", "https://reports.example:8443"];
    for origin in good {
        let url = endpoint(Some(origin)).unwrap_or_else(|| panic!("{origin}"));
        assert_eq!(url.path(), "/v1/reports");
        assert_eq!(url.scheme(), "https");
    }
    assert_eq!(endpoint(Some("https://reports.example:8443")).unwrap().as_str(), "https://reports.example:8443/v1/reports");

    let bad = [
        "",
        "reports.example",
        "http://reports.example",
        "ftp://reports.example",
        "https://",
        "https://user@reports.example",
        "https://user:secret@reports.example",
        "https://reports.example/base",
        "https://reports.example/?key=1",
        "https://reports.example/#top",
        "https://reports.example?key=1",
    ];
    for origin in bad {
        assert_eq!(endpoint(Some(origin)), None, "{origin}");
    }
    assert_eq!(endpoint(None), None);
}

async fn progress_of(answer: String, id: &str) -> (Progress, Option<String>) {
    let (url, mut requests) = serve(answer).await;
    let progress = progress(&client(), &url.join("/v1/reports").unwrap(), id).await;
    (progress, requests.try_recv().ok())
}

#[tokio::test]
async fn the_worker_says_how_far_a_report_is() {
    let states =
        [("received", Progress::Received), ("accepted", Progress::Accepted), ("fixed", Progress::Fixed), ("closed", Progress::Closed)];
    for (word, expected) in states {
        let (progress, request) = progress_of(json_answer("200 OK", &format!(r#"{{"number":42,"progress":"{word}"}}"#)), ID).await;
        assert_eq!(progress, expected);
        assert_eq!(serde_json::to_value(progress).unwrap(), json!(word));
        let request = request.unwrap();
        assert!(request.starts_with(&format!("GET /v1/reports/{ID} HTTP/1.1")), "{request}");
        assert!(!request.to_ascii_lowercase().contains("authorization"), "{request}");
    }
}

#[tokio::test]
async fn any_other_answer_about_a_report_is_unknown() {
    let answers = [
        json_answer("200 OK", r#"{"progress":"merged"}"#),
        json_answer("200 OK", r#"{"number":42}"#),
        json_answer("200 OK", "not json"),
        json_answer("404 Not Found", r#"{"progress":"fixed"}"#),
        json_answer("301 Moved Permanently", r#"{"progress":"fixed"}"#),
    ];
    for answer in answers {
        assert_eq!(progress_of(answer.clone(), ID).await.0, Progress::Unknown, "{answer}");
    }
    let (progress, request) = progress_of(json_answer("200 OK", r#"{"progress":"fixed"}"#), "../private/x").await;
    assert_eq!((progress, request), (Progress::Unknown, None), "only a report id is asked for");
}

#[test]
fn the_system_name_has_only_characters_that_a_report_can_have() {
    assert_eq!(system_name("ID=debian\nPRETTY_NAME=\"Debian GNU/Linux 13 (trixie)\"\n").as_deref(), Some("Debian GNU/Linux 13 (trixie)"));
    assert_eq!(system_name("PRETTY_NAME='My [OS](https://x.y) `1`'").as_deref(), Some("My OS(https://x.y) 1"));
    assert_eq!(system_name("PRETTY_NAME=\"\""), None);
    assert_eq!(system_name("ID=arch"), None);
}

#[cfg(target_os = "linux")]
#[test]
fn the_package_is_the_one_that_the_package_manager_lists() {
    let root = tempfile::tempdir().unwrap();
    assert_eq!(package(false, root.path()), "other");
    std::fs::create_dir_all(root.path().join("var/lib/pacman/local/skydocked-0.2.2-1")).unwrap();
    assert_eq!(package(false, root.path()), "arch");
    std::fs::create_dir_all(root.path().join("var/lib/dpkg/info")).unwrap();
    std::fs::write(root.path().join("var/lib/dpkg/info/skydocked.list"), "").unwrap();
    assert_eq!(package(false, root.path()), "deb");
    assert_eq!(package(true, root.path()), "appimage");
}
