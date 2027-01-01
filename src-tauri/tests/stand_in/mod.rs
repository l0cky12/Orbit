use std::{
    fs,
    sync::{Arc, Mutex},
    time::Duration,
};

use serde_json::{Value, json};
use skydocked_desktop::{
    agentd::{Client, Link, supervise},
    store::Sessions,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    time::timeout,
};

pub const TOKEN: &str = "the-token-of-agentd";

#[derive(Clone, Debug, PartialEq)]
pub struct Request {
    pub line: String,
    pub authorization: String,
    pub body: Value,
}

/// Stands in for agentd: it records each request, and gives the answer of the route. A string is sent as it is.
pub struct Daemon {
    pub client: Arc<Client>,
    pub requests: Arc<Mutex<Vec<Request>>>,
    _home: tempfile::TempDir,
    _quit: watch::Sender<bool>,
}

impl Daemon {
    pub async fn answering(answer: impl Fn(&str) -> (u16, Value) + Send + Sync + 'static) -> Self {
        let home = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = json!({ "url": format!("http://{}", listener.local_addr().unwrap()) });
        fs::write(home.path().join("endpoint.json"), endpoint.to_string()).unwrap();
        fs::write(home.path().join("token"), TOKEN).unwrap();

        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let (request, stream) = read(stream).await;
                let (status, body) = match request.line.as_str() {
                    "GET /v1/health" => (200, json!({})),
                    line => answer(line),
                };
                if request.line != "GET /v1/health" {
                    seen.lock().unwrap().push(request);
                }
                let text = body.as_str().map_or_else(|| body.to_string(), str::to_owned);
                write(stream, status, &text).await;
            }
        });

        let (link, mut linked) = watch::channel(Link::Connecting);
        let (quit, quitting) = watch::channel(false);
        tokio::spawn(supervise(home.path().to_owned(), None, home.path().join("log"), link, quitting));
        timeout(Duration::from_secs(20), linked.wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
        let sessions = Sessions::open(home.path().join("sessions.json")).unwrap();
        let client = Arc::new(Client::new(linked, sessions));
        Self { client, requests, _home: home, _quit: quit }
    }

    pub fn asked(&self) -> Vec<(String, Value)> {
        self.requests.lock().unwrap().iter().map(|request| (request.line.clone(), request.body.clone())).collect()
    }
}

async fn read(mut stream: TcpStream) -> (Request, TcpStream) {
    let mut bytes = Vec::new();
    loop {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let header = |name: &str| {
                head.lines()
                    .filter_map(|line| line.split_once(": "))
                    .find(|(found, _)| found.eq_ignore_ascii_case(name))
                    .map(|(_, value)| value.to_owned())
            };
            let length = header("content-length").map_or(0, |length| length.parse().unwrap());
            if body.len() >= length {
                let line = head.lines().next().unwrap().trim_end_matches(" HTTP/1.1").to_owned();
                let request = Request {
                    line,
                    authorization: header("authorization").unwrap_or_default(),
                    body: serde_json::from_str(body).unwrap_or_default(),
                };
                return (request, stream);
            }
        }
        let mut chunk = [0; 4096];
        let count = stream.read(&mut chunk).await.unwrap();
        assert_ne!(count, 0, "the request ended early");
        bytes.extend_from_slice(&chunk[..count]);
    }
}

async fn write(mut stream: TcpStream, status: u16, body: &str) {
    let head = format!(
        "HTTP/1.1 {status} Answer\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(body.as_bytes()).await.unwrap();
}
