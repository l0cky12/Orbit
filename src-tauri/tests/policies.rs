use std::{
    fs,
    sync::{Arc, Mutex},
    time::Duration,
};

use skydocked_desktop::{
    agentd::{ApiError, Client, Link, supervise},
    policies::{HistoryFormat, Rule},
    store::Sessions,
};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    time::timeout,
};

type Asked = Arc<Mutex<Vec<(String, Value)>>>;

/// Stands in for agentd: it records each request line and body, and gives the answer of the route.
async fn agentd(answer: impl Fn(&str) -> (u16, String) + Send + Sync + 'static) -> (Client, Asked, tempfile::TempDir, watch::Sender<bool>) {
    let home = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = json!({ "url": format!("http://{}", listener.local_addr().unwrap()) });
    fs::write(home.path().join("endpoint.json"), endpoint.to_string()).unwrap();
    fs::write(home.path().join("token"), "the-token-of-agentd").unwrap();
    let asked: Asked = Arc::default();
    let seen = asked.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let (line, body, mut stream) = read(stream).await;
            let (status, text) = if line == "GET /v1/health" { (200, "{}".to_owned()) } else { answer(&line) };
            if line != "GET /v1/health" {
                seen.lock().unwrap().push((line, body));
            }
            let head = format!("HTTP/1.1 {status} Answer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", text.len());
            stream.write_all(format!("{head}{text}").as_bytes()).await.unwrap();
        }
    });
    let (link, mut linked) = watch::channel(Link::Connecting);
    let (quit, quitting) = watch::channel(false);
    tokio::spawn(supervise(home.path().to_owned(), None, home.path().join("log"), link, quitting));
    timeout(Duration::from_secs(20), linked.wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
    let client = Client::new(linked, Sessions::open(home.path().join("sessions.json")).unwrap());
    (client, asked, home, quit)
}

async fn read(mut stream: TcpStream) -> (String, Value, TcpStream) {
    let mut bytes = Vec::new();
    loop {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .filter_map(|line| line.split_once(": "))
                .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                .map_or(0, |(_, value)| value.parse().unwrap());
            if body.len() >= length {
                let line = head.lines().next().unwrap().trim_end_matches(" HTTP/1.1").to_owned();
                return (line, serde_json::from_str(body).unwrap_or_default(), stream);
            }
        }
        let mut chunk = [0; 4096];
        let count = stream.read(&mut chunk).await.unwrap();
        assert_ne!(count, 0, "the request ended early");
        bytes.extend_from_slice(&chunk[..count]);
    }
}

#[tokio::test]
async fn lists_sets_and_clears_tool_rules() {
    let tool = json!({
        "name": "write_file", "description": "", "available": true, "default": "ask", "reason": "writes a file", "rule": "deny", "allowRefused": null,
    });
    let listed = json!({ "tools": [tool] }).to_string();
    let (client, asked, _home, _quit) = agentd(move |line| match line {
        "GET /v1/tools" => (200, listed.clone()),
        "PUT /v1/tools/mcp__a__b%2Fc/rule" | "DELETE /v1/tools/write_file/rule" => (200, "{}".to_owned()),
        _ => (404, json!({ "error": "there is no such endpoint" }).to_string()),
    })
    .await;

    let rules = client.tool_rules().await.unwrap();
    assert_eq!((rules[0].name.as_str(), rules[0].default, rules[0].rule), ("write_file", Rule::Ask, Some(Rule::Deny)));
    client.set_tool_rule("mcp__a__b/c", Some(Rule::Deny)).await.unwrap();
    client.set_tool_rule("write_file", None).await.unwrap();
    let asked = asked.lock().unwrap().clone();
    assert_eq!(asked[1], ("PUT /v1/tools/mcp__a__b%2Fc/rule".to_owned(), json!({ "rule": "deny" })));
    assert_eq!(asked[2].0, "DELETE /v1/tools/write_file/rule");
}

#[tokio::test]
async fn exports_the_history_as_agentd_wrote_it_and_says_why_a_rule_was_refused() {
    let (client, _asked, _home, _quit) = agentd(|line| match line {
        "GET /v1/approvals/history?format=csv" => (200, "at,note\r\nx,\"a, \"\"b\"\"\"\r\n".to_owned()),
        "GET /v1/approvals/history?format=json" => (200, json!({ "entries": [] }).to_string()),
        _ => (400, json!({ "error": "run_command_with_network cannot be set to allow." }).to_string()),
    })
    .await;

    assert_eq!(client.export_approvals(HistoryFormat::Csv).await.unwrap(), "at,note\r\nx,\"a, \"\"b\"\"\"\r\n");
    assert_eq!(client.export_approvals(HistoryFormat::Json).await.unwrap(), r#"{"entries":[]}"#);
    let refused = client.set_tool_rule("run_command_with_network", Some(Rule::Allow)).await;
    assert!(matches!(refused, Err(ApiError::Refused(why)) if why.contains("cannot be set to allow")));
}
