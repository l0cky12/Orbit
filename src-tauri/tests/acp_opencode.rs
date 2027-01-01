#![cfg(target_os = "linux")]

use std::{fs, path::PathBuf, process::Stdio, sync::Arc, time::Duration};

use serde_json::json;
use skydocked_desktop::{
    agentd::{Launch, Link, Message},
    follow::{Update, follow},
    home::Connection,
    providers::Selection,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::{mpsc, watch},
    time::timeout,
};

const WAIT: Duration = Duration::from_secs(60);

async fn ask(connection: &Arc<Connection>, state: &'static str, selection: &Selection) {
    let (sender, mut updates) = mpsc::unbounded_channel();
    let subscribed = connection.clone();
    let watcher = tokio::spawn(async move { follow(&subscribed.client, "marlow", |update| drop(sender.send(update))).await });
    let text = format!("Check ACP for {state}");
    println!("User: {text}");
    let request = Message { turn_id: state, text: &text, selection: Some(selection), instructions: "", skill: None };
    connection.client.send("marlow", "Marlow", &request).await.unwrap();
    let mut transcript = Vec::new();
    timeout(WAIT, async {
        loop {
            if let Update::Events { events, .. } = updates.recv().await.unwrap() {
                transcript.extend(events.into_iter().filter(|event| event["turnId"] == state));
                if let Some(end) = transcript.iter().find(|event| event["kind"] == "turn_ended") {
                    assert_eq!(end["status"], "completed", "{transcript:?}");
                    break;
                }
            }
        }
    })
    .await
    .unwrap();
    watcher.abort();
    let answer = transcript.iter().find(|event| event["kind"] == "assistant_message").unwrap();
    assert_eq!(answer["provider"], selection.provider);
    let reply = &answer["content"][0]["text"];
    assert_eq!(reply, &format!("Loopback model received {state} through OpenCode."));
    println!("Skydocked: {}", reply.as_str().unwrap());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "Run scripts/verify/acp-opencode.sh to mount pinned OpenCode and isolate the network"]
async fn opencode_before_and_after_sync_enrollment() {
    assert!(fs::read_to_string("/proc/net/dev").unwrap().lines().skip(2).all(|line| line.trim().starts_with("lo:")));
    let root = tempfile::tempdir().unwrap();
    let daemon = root.path().join("local");
    fs::create_dir(&daemon).unwrap();
    fs::write(daemon.join("config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
    let mut services = Command::new("node")
        .arg("/repo/scripts/verify/acp-services.mjs")
        .arg(root.path().join("remote"))
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(services.stdout.take().unwrap()).lines();
    let urls = timeout(WAIT, lines.next_line()).await.unwrap().unwrap().unwrap();
    let (home, model) = urls.split_once(' ').unwrap();
    assert!(home.starts_with("http://127.0.0.1:") && model.starts_with("http://127.0.0.1:"));

    let connection = Arc::new(Connection::open(root.path().to_owned(), daemon).unwrap());
    let (quit, quitting) = watch::channel(false);
    let running = tokio::spawn(connection.clone().supervise(Some(Launch::at(PathBuf::from("/repo/dist/main.js"))), quitting));
    let client = &connection.client;
    timeout(WAIT, client.link().wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
    let config = json!({"name":"OpenCode", "command":"/opt/acp/opencode.mjs", "args":[model]});
    let added = json!(client.add_agent(config).await.unwrap());
    let selection: Selection = serde_json::from_value(json!({"provider":added["provider"],"model":"loopback/deterministic"})).unwrap();
    let check = json!(client.manage_agent(&selection.provider, json!({"action":"test"})).await.unwrap());
    assert!(check["models"].as_u64().unwrap() > 0);
    println!("OpenCode 1.19.6 ACP handshake succeeded. The HTTP model is simulated.");
    assert!(connection.sync_status().unwrap().is_null());
    ask(&connection, "standalone", &selection).await;
    connection.login(home, "acp@example.test", "discard this profile").await.unwrap();
    let enrollment = connection.sync_status().unwrap();
    let session = enrollment["session"].as_str().unwrap();
    connection.sync(session, None).await.unwrap();
    println!("Home enrollment and sync succeeded against a separate daemon.");
    ask(&connection, "enrolled", &selection).await;
    connection.disconnect_sync(session).await.unwrap();
    assert!(connection.sync_status().unwrap().is_null());
    ask(&connection, "disconnected", &selection).await;
    quit.send_replace(true);
    timeout(WAIT, running).await.unwrap().unwrap();
}
