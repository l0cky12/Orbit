use std::{fs, time::Duration};

use skydocked_desktop::{
    agentd::{Client, Link, supervise},
    store::Sessions,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::{mpsc, watch},
    time::timeout,
};

const SOON: Duration = Duration::from_secs(20);
const FAKE_TOKEN: &str = "fake-daemon-token-0123456789";
const FAKE_KEY: &str = "fake-provider-key-0123456789";

async fn answer_everything(squatter: TcpListener, requests: mpsc::UnboundedSender<String>) {
    while let Ok((mut connection, _)) = squatter.accept().await {
        let mut request = [0; 4096];
        let length = connection.read(&mut request).await.unwrap();
        requests.send(String::from_utf8_lossy(&request[..length]).into_owned()).unwrap();
        connection.write_all(b"HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: 2\r\n\r\n{}").await.unwrap();
    }
}

async fn request_with(requests: &mut mpsc::UnboundedReceiver<String>, text: &str) {
    let found = async { while !requests.recv().await.unwrap().contains(text) {} };
    timeout(SOON, found).await.unwrap();
}

#[ignore = "passes while finding H2 in docs/security-audit.md is open"]
#[tokio::test(flavor = "multi_thread")]
async fn skydocked_gives_the_daemon_token_and_a_new_api_key_to_whatever_listens_on_a_stale_port() {
    let squatter = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let home = tempfile::tempdir().unwrap();
    let endpoint = format!(r#"{{"url":"http://{}"}}"#, squatter.local_addr().unwrap());
    fs::write(home.path().join("endpoint.json"), endpoint).unwrap();
    fs::write(home.path().join("token"), FAKE_TOKEN).unwrap();
    let (seen, mut requests) = mpsc::unbounded_channel();
    tokio::spawn(answer_everything(squatter, seen));

    let (link, linked) = watch::channel(Link::Connecting);
    let (quit, quitting) = watch::channel(false);
    let supervisor = tokio::spawn(supervise(home.path().to_owned(), None, home.path().join("agentd.log"), link, quitting));
    request_with(&mut requests, FAKE_TOKEN).await;
    timeout(SOON, linked.clone().wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();

    let client = Client::new(linked, Sessions::open(home.path().join("sessions.json")).unwrap());
    let _ = client.save_key("openai", FAKE_KEY).await;
    request_with(&mut requests, FAKE_KEY).await;

    quit.send_replace(true);
    supervisor.await.unwrap();
}
