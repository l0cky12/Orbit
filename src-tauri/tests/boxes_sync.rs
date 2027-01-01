#![cfg(target_os = "linux")]

mod stand_in;

use std::{fs, path::Path, process::Stdio, sync::Arc, time::Duration};

use serde_json::json;
use skydocked_desktop::{
    agentd::{Launch, Link},
    home::Connection,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::watch,
    time::{sleep, timeout},
};

const WAIT: Duration = Duration::from_secs(30);

#[tokio::test(flavor = "multi_thread")]
async fn a_local_box_survives_sync_sign_in_restart_and_expired_home_auth() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let root = tempfile::tempdir().unwrap();
    let daemon = root.path().join("agentd");
    fs::create_dir(&daemon).unwrap();
    fs::write(daemon.join("config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
    let mut engine = Command::new("node")
        .args(["--import", "tsx", "test/serve-docker-engine.ts"])
        .current_dir(repo)
        .env("TMPDIR", root.path())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(engine.stdout.take().unwrap()).lines();
    let address = timeout(WAIT, lines.next_line()).await.unwrap().unwrap().unwrap();
    assert!(address.starts_with("unix:///"));
    let gateway = stand_in::Daemon::answering(|line| match line {
        "POST /v1/home/sync/login" => (200, json!({"account":{"id":"a","email":"me@example.test"},"token":"os_device"})),
        "GET /v1/home/account" => (401, json!({})),
        "DELETE /v1/home/session" => (200, json!({})),
        _ => (404, json!({})),
    })
    .await;
    let Link::Connected(endpoint) = gateway.client.link().borrow().clone() else { panic!("gateway offline") };
    let launch = async || {
        let connection = Arc::new(Connection::open(root.path().to_owned(), daemon.clone()).unwrap());
        let (quit, quitting) = watch::channel(false);
        let running = tokio::spawn(connection.clone().supervise(Some(Launch::at(repo.join("dist/main.js"))), quitting));
        timeout(WAIT, connection.client.link().wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
        (connection, quit, running)
    };
    let (local, quit, running) = launch().await;
    let host = json!({"name":"home-lab","address":address,"platform":"docker"});
    local.client.check_box_host(host.clone()).await.unwrap();
    assert!(local.client.box_hosts().await.unwrap().is_empty());
    local.client.attach_box_host(host).await.unwrap();
    local.login(&endpoint.url, "me@example.test", "sample").await.unwrap();
    local.client.provision_box("home-lab", "demo", None, false).await.unwrap();
    timeout(WAIT, async {
        while json!(local.client.box_hosts().await.unwrap())[0]["boxes"][0]["state"] != "running" {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    local.client.stop_box("home-lab", "demo").await.unwrap();
    quit.send_replace(true);
    timeout(WAIT, running).await.unwrap().unwrap();
    drop(local);

    let (reopened, quit, running) = launch().await;
    let enrollment = reopened.sync_status().unwrap();
    let session = enrollment["session"].as_str().unwrap();
    assert_eq!(reopened.sync(session, None).await.unwrap_err(), "expired");
    let client = &reopened.client;
    assert_eq!(client.byo_clouds().await.unwrap().len(), 2);
    assert_eq!(json!(client.box_hosts().await.unwrap())[0]["boxes"][0]["state"], "stopped");
    client.start_box("home-lab", "demo").await.unwrap();
    client.connect_box("home-lab", "demo").await.unwrap();
    reopened.disconnect_sync(session).await.unwrap();
    let hosts = json!(client.box_hosts().await.unwrap());
    let id = hosts[0]["boxes"][0]["instanceId"].as_str().unwrap();
    assert!(client.destroy_box("home-lab", "demo", "missing").await.is_err());
    assert_eq!(json!(client.box_hosts().await.unwrap())[0]["boxes"][0]["instanceId"], id);
    client.destroy_box("home-lab", "demo", id).await.unwrap();
    client.detach_box_host("home-lab").await.unwrap();
    assert!(client.box_hosts().await.unwrap().is_empty());
    assert!(gateway.asked().iter().all(|(line, _)| line.contains("/v1/home/")));
    quit.send_replace(true);
    timeout(WAIT, running).await.unwrap().unwrap();
    engine.kill().await.unwrap();
}
