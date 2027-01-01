mod stand_in;

use std::{
    fs,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use serde_json::{Value, json};
use skydocked_desktop::{
    agentd::{ApiError, Link, Message},
    home::{Connection, ProfileBot},
    multi_agent::Action,
};
use stand_in::{Daemon, TOKEN};
use tokio::{sync::watch, time::timeout};

const EMAIL: &str = "me@example.test";
const PASSWORD: &str = "only for login";
const DEVICE: &str = "test-device-token";

fn auth(line: &str, id: &str) -> (u16, Value) {
    let account = json!({"id": id, "email": EMAIL});
    match line {
        "POST /v1/home/login" => (200, json!({"account":account, "token":DEVICE})),
        "GET /v1/home/account" => (200, json!({"account":account})),
        "DELETE /v1/home/session" => (200, json!({"ok":true})),
        _ => (404, json!({"error":"Unknown route"})),
    }
}

fn address(daemon: &Daemon) -> String {
    let Link::Connected(endpoint) = daemon.client.link().borrow().clone() else { panic!("the stand-in is offline") };
    endpoint.url
}

fn open(root: &Path) -> Arc<Connection> {
    Arc::new(Connection::open(root.to_owned(), root.join("agentd")).unwrap())
}

fn run(connection: &Arc<Connection>) -> watch::Sender<bool> {
    let (quit, quitting) = watch::channel(false);
    tokio::spawn(connection.clone().supervise(None, quitting));
    quit
}

async fn connected(connection: &Connection) {
    timeout(Duration::from_secs(5), connection.client.link().wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
}

fn local_endpoint(root: &Path, local: &Daemon) {
    let folder = root.join("agentd");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("endpoint.json"), json!({"url":address(local)}).to_string()).unwrap();
    fs::write(folder.join("token"), TOKEN).unwrap();
}

fn bot(id: &str) -> Value {
    json!({"id":id,"name":id,"instructions":"Be brief.", "selection":null,"profile":null})
}

fn bots(names: &[&str]) -> Vec<ProfileBot> {
    names.iter().map(|id| serde_json::from_value(bot(id)).unwrap()).collect()
}

fn profile(revision: u64, pairs: &[(&str, &str)]) -> Value {
    let bots: Vec<_> = pairs.iter().map(|(id, _)| bot(id)).collect();
    let mut by_bot = json!({});
    for (id, session) in pairs {
        by_bot[id] = json!(session);
    }
    json!({"revision":revision, "bots":bots,"byBot":by_bot,"botByRoutine":{}})
}

#[tokio::test]
async fn a_restart_selects_private_documents_by_server_and_account_and_keeps_local_data() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let account = Arc::new(AtomicUsize::new(1));
    let active = account.clone();
    let gateway = Daemon::answering(move |line| auth(line, &format!("../../{}", active.load(Ordering::SeqCst)))).await;
    let server = address(&gateway);
    let local = open(root);
    local.documents.save("skydocked", "offline").unwrap();
    local.client.sessions.set("pip", "local-pip").unwrap();
    local.login_remote(&format!("{server}/"), EMAIL, PASSWORD, false, vec![]).await.unwrap();
    assert_eq!(json!(local.status()), json!({"kind":"local"}));
    assert!(local.login_remote(&server, EMAIL, PASSWORD, false, vec![]).await.is_err());
    let file = root.join("home.json");
    #[cfg(windows)]
    assert!(!fs::read_to_string(&file).unwrap().contains(DEVICE));
    #[cfg(unix)]
    assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    assert!(!fs::read_to_string(&file).unwrap().contains(PASSWORD));
    let home = open(root);
    assert_eq!(json!(home.status()), json!({"kind":"home","server":server,"account":{"id":"../../1","email":EMAIL}}));
    assert!(home.local_daemon.is_none());
    assert_eq!(home.data.parent(), Some(root.join("homes").as_path()));
    assert!(home.documents.load().unwrap().is_empty());
    assert_eq!(home.client.sessions.get("pip"), None);
    home.documents.save("skydocked", "first").unwrap();
    assert!(home.login_remote(&server, EMAIL, PASSWORD, false, vec![]).await.is_err());
    home.logout().await.unwrap();
    assert!(!fs::read_to_string(&file).unwrap().contains(DEVICE));
    let local = open(root);
    assert_eq!(local.documents.load().unwrap()["skydocked"], "offline");
    assert_eq!(local.client.sessions.get("pip").as_deref(), Some("local-pip"));

    account.store(2, Ordering::SeqCst);
    local.login_remote(&server, EMAIL, PASSWORD, false, vec![]).await.unwrap();
    let second = open(root);
    assert!(second.documents.load().unwrap().is_empty());
    second.logout().await.unwrap();
    account.store(1, Ordering::SeqCst);
    open(root).login_remote(&server, EMAIL, PASSWORD, false, vec![]).await.unwrap();
    assert_eq!(open(root).documents.load().unwrap()["skydocked"], "first");
    open(root).logout().await.unwrap();

    let other = Daemon::answering(|line| auth(line, "../../1")).await;
    open(root).login_remote(&address(&other), EMAIL, PASSWORD, false, vec![]).await.unwrap();
    assert!(open(root).documents.load().unwrap().is_empty());
    for request in gateway.requests.lock().unwrap().iter() {
        match request.line.as_str() {
            "POST /v1/home/login" => {
                assert_eq!(request.authorization, "");
                assert_eq!(request.body, json!({"email":EMAIL,"password":PASSWORD}));
            }
            "DELETE /v1/home/session" => assert_eq!(request.authorization, format!("Bearer {DEVICE}")),
            line => panic!("unexpected request {line}"),
        }
    }
}

#[tokio::test]
async fn the_local_daemon_moves_the_saved_maps_and_only_a_confirmed_move_retires_the_original() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let local = Daemon::answering(|line| match line {
        "POST /v1/desktop/retire-queues" => (200, json!({"status":"retired"})),
        "POST /v1/home/move" => (200, json!({"ok":false})),
        _ => (404, json!({})),
    })
    .await;
    let gateway = Daemon::answering(|line| auth(line, "a1")).await;
    let server = address(&gateway);
    local_endpoint(root, &local);
    let old = open(root);
    let quit = run(&old);
    connected(&old).await;
    old.documents.save("skydocked", "original").unwrap();
    old.client.sessions.set("pip", "s0").unwrap();
    old.client.sessions.set_routine("r0", "pip").unwrap();
    old.client.sessions.set("former", "retired").unwrap();
    old.client.sessions.set_routine("r1", "former").unwrap();
    old.client.forget("former").await.unwrap();
    let error = old.login_remote(&server, EMAIL, PASSWORD, true, bots(&["pip"])).await.unwrap_err();
    assert!(error.contains("Sign in again"));
    assert_eq!(json!(open(root).status()), json!({"kind":"local"}));
    assert!(gateway.asked().iter().any(|(line, _)| line == "DELETE /v1/home/session"));
    drop(quit);
    drop(old);
    let frozen = Daemon::answering(|line| match line {
        "POST /v1/home/move" => (200, json!({"ok":true})),
        _ => (409, json!({"error":"Already moved"})),
    })
    .await;
    local_endpoint(root, &frozen);
    let retry = open(root);
    let _quit = run(&retry);
    retry.client.sessions.stopped("retired").unwrap();
    retry.client.sessions.routine_deleted("r1").unwrap();
    retry.login_remote(&server, EMAIL, PASSWORD, true, bots(&["pip"])).await.unwrap();
    assert_eq!(local.asked().len(), 2);
    let (route, retirement) = &local.asked()[0];
    assert_eq!(route, "POST /v1/desktop/retire-queues");
    assert_eq!(retirement["sessionIds"], json!(["retired"]));
    assert!(retirement["operationId"].is_string());
    assert_eq!(frozen.asked().len(), 1);
    let mut pip = bot("pip");
    pip["sessionId"] = json!("s0");
    for (daemon, forgotten, routines) in [(&local, json!(["retired"]), json!(["r1"])), (&frozen, json!([]), json!([]))] {
        let requests = daemon.requests.lock().unwrap();
        let request = requests.last().unwrap();
        assert_eq!(request.line, "POST /v1/home/move");
        assert_eq!(request.authorization, format!("Bearer {TOKEN}"));
        assert_eq!(
            request.body,
            json!({
                "server":server,"accountId":"a1","token":DEVICE,"bots":[pip],
                "byBot":{"pip":"s0"},"botByRoutine":{"r0":"pip"},
                "forgotten":forgotten, "forgottenRoutines":routines
            })
        );
    }
    open(root).logout().await.unwrap();
    let fresh = open(root);
    assert!(fresh.documents.load().unwrap().is_empty());
    assert_eq!(fresh.client.sessions.get("pip"), None);
    let daemon = fresh.local_daemon.as_ref().unwrap();
    assert_ne!(daemon, &root.join("agentd"));
    assert_eq!(fs::read_to_string(daemon.join("config.json")).unwrap(), r#"{"port":0}"#);
    fs::rename(root.join("home.json"), root.join("home.bak")).unwrap();
    let restored = open(root);
    assert_eq!(restored.documents.load().unwrap()["skydocked"], "original");
    assert_eq!(restored.client.sessions.get("pip").as_deref(), Some("s0"));
}

#[cfg(unix)]
#[tokio::test]
async fn home_routes_start_after_account_verification() {
    let root = tempfile::tempdir().unwrap();
    let routed = Arc::new(tokio::sync::Notify::new());
    let seen = routed.clone();
    let gateway = Daemon::answering(move |line| {
        if line.starts_with("GET /v1/home/egress/") && line.ends_with("/next") {
            seen.notify_one();
        }
        auth(line, "mine")
    })
    .await;
    open(root.path()).login_remote(&address(&gateway), EMAIL, PASSWORD, false, vec![]).await.unwrap();
    let home = open(root.path());
    let _quit = run(&home);
    timeout(Duration::from_secs(5), routed.notified()).await.unwrap();
    let requests = gateway.asked();
    assert_eq!(requests[1].0, "GET /v1/home/account");
    assert!(requests[2].0.starts_with("GET /v1/home/egress/"));
}

#[tokio::test]
async fn stale_or_revoked_credentials_never_contact_local_agentd_or_publish_cached_bots() {
    let local = Daemon::answering(|_| (200, json!({}))).await;
    for status in [200, 401] {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let gateway = Daemon::answering(move |line| match line {
            "GET /v1/home/account" => (status, auth(line, "another").1),
            "DELETE /v1/home/session" => (401, json!({})),
            _ => auth(line, "mine"),
        })
        .await;
        local_endpoint(root, &local);
        open(root).login_remote(&address(&gateway), EMAIL, PASSWORD, false, vec![]).await.unwrap();
        let home = open(root);
        let _quit = run(&home);
        assert!(home.client.home_profile().await.is_err());
        assert!(home.client.save_home_profile(0, bots(&["pip"])).await.is_err());
        assert!(home.client.open_session("pip", "Pip").await.is_err());
        assert_eq!(gateway.asked().len(), 2);
        home.logout().await.unwrap();
        assert_eq!(json!(open(root).status()), json!({"kind":"local"}));
    }
    assert!(local.asked().is_empty());
}

#[tokio::test]
async fn only_an_explicit_read_or_a_successful_save_switches_conversations() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let reads = AtomicUsize::new(0);
    let writes = AtomicUsize::new(0);
    let gateway = Daemon::answering(move |line| match line {
        "GET /v1/home/revision" => (200, json!({"revision": 2})),
        "GET /v1/home/profile" => match reads.fetch_add(1, Ordering::SeqCst) {
            0 => (200, profile(1, &[("pip", "s1")])),
            1 => (200, profile(2, &[("pip", "s2"), ("other", "s2")])),
            _ => (200, profile(2, &[("pip", "s2")])),
        },
        "PUT /v1/home/profile" => match writes.fetch_add(1, Ordering::SeqCst) {
            0 => (409, json!({"error":"conflict"})),
            1 => (200, profile(3, &[("pip", "s2")])),
            _ => (200, profile(4, &[("pip", "s2"), ("new", "s3")])),
        },
        "POST /v1/sessions/s1/messages" => (404, json!({"error":"gone"})),
        "POST /v1/sessions/s3/messages" => (200, json!({})),
        _ => auth(line, "a1"),
    })
    .await;
    open(root).login_remote(&address(&gateway), EMAIL, PASSWORD, false, vec![]).await.unwrap();
    let home = open(root);
    let _quit = run(&home);
    let client = &home.client;
    assert!(client.save_home_profile(0, vec![]).await.is_err());
    assert_eq!(json!(client.home_profile().await.unwrap()), profile(1, &[("pip", "s1")]));
    assert_eq!(client.home_revision().await.unwrap(), 2);
    assert_eq!(client.sessions.get("pip").as_deref(), Some("s1"));
    let message = Message { turn_id: "turn", text: "hello", selection: None, instructions: "", skill: None };
    assert!(client.open_session("new", "New").await.is_err());
    assert!(client.send("new", "New", &message).await.is_err());
    assert!(matches!(client.send("pip", "Pip", &message).await, Err(ApiError::Missing(_))));
    assert!(client.forget_all(vec![]).await.is_err());
    assert!(client.forget("pip").await.is_err());
    assert!(client.multi_agent(Action::SyncAgents { bots: vec![] }).await.is_err());
    let error = client.save_home_profile(1, bots(&["pip"])).await.err().unwrap();
    assert!(error.contains("changed on another device"));
    assert!(client.home_profile().await.is_err());
    assert_eq!(client.sessions.get("pip").as_deref(), Some("s1"));
    client.home_profile().await.unwrap();
    assert_eq!(client.sessions.get("pip").as_deref(), Some("s2"));
    client.save_home_profile(2, bots(&["pip"])).await.unwrap();
    let mut forged = bot("new");
    forged["sessionId"] = json!("s2");
    let draft = serde_json::from_value(json!([bot("pip"), forged])).unwrap();
    client.save_home_profile(3, draft).await.unwrap();
    client.send("new", "New", &message).await.unwrap();
    let requests = gateway.requests.lock().unwrap();
    assert!(requests.iter().skip(1).all(|r| r.authorization == format!("Bearer {DEVICE}")));
    assert!(!requests.iter().any(|r| r.line == "POST /v1/sessions" || r.line == "PUT /v1/agents"));
    let saves: Vec<_> = requests.iter().filter(|r| r.line == "PUT /v1/home/profile").collect();
    assert_eq!(saves.len(), 3);
    assert_eq!(saves[2].body["bots"][0]["sessionId"], "s2");
    assert!(saves[2].body["bots"][1].get("sessionId").is_none());
    assert_eq!(requests.last().unwrap().line, "POST /v1/sessions/s3/messages");
}

#[tokio::test]
async fn home_asks_the_server_to_own_routines_and_reads_the_current_owner() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let routine = json!({"id":"r1","title":"News","prompt":"Headlines","schedule":{"kind":"interval","everySeconds":300},"paused":false,"botId":"other"});
    let gateway = Daemon::answering(move |line| match line {
        "GET /v1/home/profile" => (200, profile(1, &[("pip", "s1"), ("other", "s2")])),
        "POST /v1/routines" => (201, routine.clone()),
        "GET /v1/routines?capabilities=1" => (200, json!({"routines":[routine]})),
        "GET /v1/routines/r1/runs" => (200, json!({"runs":[]})),
        _ => auth(line, "a1"),
    })
    .await;
    open(root).login_remote(&address(&gateway), EMAIL, PASSWORD, false, vec![]).await.unwrap();
    let home = open(root);
    let _quit = run(&home);
    home.client.home_profile().await.unwrap();
    let change =
        serde_json::from_value(json!({"title":"News","prompt":"Headlines","schedule":{"kind":"interval","everySeconds":300}})).unwrap();
    assert!(home.client.create_routine("missing", &change).await.is_err());
    home.client.create_routine("pip", &change).await.unwrap();
    assert_eq!(home.client.routines().await.unwrap().routines[0].bot_id.as_deref(), Some("other"));
    let asked = gateway.asked();
    assert_eq!(asked.iter().find(|(line, _)| line == "POST /v1/routines").unwrap().1["botId"], "pip");
}

#[tokio::test]
async fn a_read_access_review_keeps_the_fixed_source_and_only_posts_the_reviewed_version() {
    let read = json!({
        "service": "calendar", "account": EMAIL, "source": "primary", "limit": 10, "timezone": "Europe/Paris",
        "tool": "mcp__orbit-calendar__list_events", "provider": "openai-compatible", "model": "scheduled", "approval": "ask"
    });
    let changed = json!({"updatedAt":"v1", "state":"changed", "read":read, "review":"reviewed"});
    let current = json!({"updatedAt":"v2", "state":"current", "read":read});
    let unavailable = json!({"updatedAt":"v3", "state":"unavailable", "reason":"Reconnect the same account."});
    let replies = [changed.clone(), current.clone(), unavailable.clone()];
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/routines/r1/read-access" => (200, replies[0].clone()),
        "POST /v1/routines/r1/read-access" => (200, replies[1].clone()),
        "GET /v1/routines/r2/read-access" => (200, replies[2].clone()),
        _ => (404, json!({"error":"Unknown route"})),
    })
    .await;

    let client = &daemon.client;
    assert_eq!(json!(client.routine_read_access("r1", None).await.unwrap()), changed);
    assert_eq!(json!(client.routine_read_access("r1", Some("reviewed")).await.unwrap()), current);
    assert_eq!(json!(client.routine_read_access("r2", None).await.unwrap()), unavailable);
    assert_eq!(daemon.asked().len(), 3);
    assert_eq!(daemon.asked()[1].1, json!({"review":"reviewed"}));
    assert!(client.routine_suggestion_settings().await.unwrap().is_none());
}

async fn one_reply(reply: String) -> String {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        drop(listener);
        let mut bytes = [0; 1024];
        assert_ne!(socket.read(&mut bytes).await.unwrap(), 0);
        socket.write_all(reply.as_bytes()).await.unwrap();
    });
    server
}

#[tokio::test]
async fn an_offline_home_can_sign_out_without_starting_a_local_daemon_in_its_place() {
    let root = tempfile::tempdir().unwrap();
    let local = Daemon::answering(|_| (200, json!({}))).await;
    local_endpoint(root.path(), &local);
    let body = auth("POST /v1/home/login", "a1").1.to_string();
    let server = one_reply(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())).await;
    open(root.path()).login_remote(&server, EMAIL, PASSWORD, false, vec![]).await.unwrap();
    let home = open(root.path());
    let _quit = run(&home);
    assert!(home.client.home_profile().await.is_err());
    assert_eq!(json!(home.status())["kind"], "home");
    home.logout().await.unwrap();
    assert!(local.asked().is_empty());
    assert_eq!(json!(open(root.path()).status()), json!({"kind":"local"}));
}

#[tokio::test]
async fn login_rejects_unsafe_origins_and_redirects_without_switching_modes() {
    let root = tempfile::tempdir().unwrap();
    let local = open(root.path());
    let gateway = Daemon::answering(|line| auth(line, "a1")).await;
    let server = address(&gateway);
    for address in [
        "http://example.test:8000",
        "http://localhost:8000",
        "http://127.0.0.1",
        "file:///home/me",
        &server.replace("://", "://alice:secret@"),
        &format!("{server}/app"),
        &format!("{server}/../"),
        &format!("{server}?account=one"),
        &format!("{server}#account"),
    ] {
        let error = local.login_remote(address, EMAIL, PASSWORD, false, vec![]).await.unwrap_err();
        assert!(error.contains("HTTPS"), "{address}: {error}");
    }

    let redirect =
        one_reply(format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: {server}/v1/home/login\r\nContent-Length: 0\r\n\r\n")).await;
    assert!(local.login_remote(&redirect, EMAIL, PASSWORD, false, vec![]).await.is_err());
    assert!(gateway.asked().is_empty());
    assert_eq!(json!(open(root.path()).status()), json!({"kind":"local"}));
}

#[tokio::test]
async fn damaged_or_public_device_settings_never_select_the_local_daemon() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let gateway = Daemon::answering(|line| auth(line, "a1")).await;
    open(root).login_remote(&address(&gateway), EMAIL, PASSWORD, false, vec![]).await.unwrap();
    let file = root.join("home.json");
    let try_open = || Connection::open(root.to_owned(), root.join("agentd"));
    #[cfg(windows)]
    {
        use base64::{Engine as _, prelude::BASE64_STANDARD};
        let mut bytes = BASE64_STANDARD.decode(fs::read(&file).unwrap()).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        fs::write(&file, BASE64_STANDARD.encode(bytes)).unwrap();
    }
    #[cfg(unix)]
    {
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(try_open().is_err());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        let contents = fs::read_to_string(&file).unwrap().replace(&address(&gateway), "http://example.test");
        fs::write(&file, contents).unwrap();
    }
    assert!(try_open().is_err());
    fs::write(&file, "{").unwrap();
    assert!(try_open().is_err());
}

#[tokio::test]
async fn a_second_install_reads_the_first_conversation_and_follows_its_events() {
    use skydocked_desktop::follow::{Update, follow};
    let revision = AtomicUsize::new(0);
    let gateway = Daemon::answering(move |line| match line {
        "GET /v1/home/profile" if revision.load(Ordering::SeqCst) == 0 => (200, profile(0, &[])),
        "PUT /v1/home/profile" => {
            revision.store(1, Ordering::SeqCst);
            (200, profile(1, &[("pip", "shared")]))
        }
        "GET /v1/home/profile" => (200, profile(1, &[("pip", "shared")])),
        "GET /v1/sessions/shared" => (200, json!({"lastSeq":1})),
        "GET /v1/sessions/shared/stream?text=1&after=0" => (200, json!("data: {\"seq\":1,\"text\":\"first message\"}\n\n")),
        _ => auth(line, "a1"),
    })
    .await;
    let desktop = tempfile::tempdir().unwrap();
    let laptop = tempfile::tempdir().unwrap();
    for root in [desktop.path(), laptop.path()] {
        open(root).login_remote(&address(&gateway), EMAIL, PASSWORD, false, vec![]).await.unwrap();
    }
    let first = open(desktop.path());
    let stop = run(&first);
    assert_eq!(json!(first.client.home_profile().await.unwrap()), profile(0, &[]));
    first.client.save_home_profile(0, bots(&["pip"])).await.unwrap();
    drop(stop);
    drop(first);
    let second = open(laptop.path());
    let _quit = run(&second);
    second.client.home_profile().await.unwrap();
    second.client.open_session("pip", "Pip").await.unwrap();
    let (events, mut read) = tokio::sync::mpsc::unbounded_channel();
    let client = second.client.clone();
    let stream = tokio::spawn(async move {
        follow(&client, "pip", |update| {
            let _ = events.send(update);
        })
        .await
    });
    let updates = timeout(Duration::from_secs(5), async { [read.recv().await, read.recv().await] }).await.unwrap();
    assert_eq!(updates[0], Some(Update::Opening { last_seq: 1 }));
    assert_eq!(
        json!(updates[1]),
        json!({
            "kind": "events",
            "events": [{"seq": 1, "text": "first message"}],
            "live": {"sessionId": "shared", "after": 1},
        })
    );
    stream.abort();
    let requests = gateway.requests.lock().unwrap();
    assert!(!requests.iter().any(|r| r.line == "POST /v1/sessions"));
    assert!(requests.iter().filter(|r| !r.line.ends_with("/login")).all(|r| r.authorization == format!("Bearer {DEVICE}")));
}

#[tokio::test(flavor = "multi_thread")]
async fn local_move_review_reaches_the_real_daemon_and_cancels_only_the_selected_message() {
    use skydocked_desktop::agentd::Launch;
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("agentd");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
    let local = open(root.path());
    let main = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
    let (quit, quitting) = watch::channel(false);
    let host = tokio::spawn(local.clone().supervise(Some(Launch::at(main)), quitting));
    let mut link = local.client.link();
    timeout(Duration::from_secs(20), link.wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
    let url = match &*link.borrow() {
        Link::Connected(endpoint) => endpoint.url.clone(),
        _ => panic!("the daemon is offline"),
    };
    let token = fs::read_to_string(folder.join("token")).unwrap();
    let api = reqwest::Client::new();
    let post = |path: &str| api.post(format!("{url}{path}")).bearer_auth(token.trim());
    // This chat has no desktop mapping, as on an older installation after a reset.
    let chat: Value = post("/v1/sessions").json(&json!({})).send().await.unwrap().json().await.unwrap();
    let id = chat["id"].as_str().unwrap();
    let message = json!({"text":r#"call write_file {"path":"never","content":"test"}"#,"turnId":"blocked"});
    post(&format!("/v1/sessions/{id}/messages")).json(&message).send().await.unwrap().error_for_status().unwrap();
    for text in ["first", "second"] {
        let follow_up = json!({"id": text, "text": text});
        post(&format!("/v1/sessions/{id}/follow-ups")).json(&follow_up).send().await.unwrap().error_for_status().unwrap();
    }
    let list = local.move_follow_ups(None).await.unwrap();
    let first = &list["messages"][0];
    assert_eq!(first["sessionId"], id);
    assert_eq!(first["text"], "first");
    let target = json!({"position": first["position"], "revision": first["revision"]});
    let remaining = local.move_follow_ups(Some(serde_json::from_value(target.clone()).unwrap())).await.unwrap();
    assert_eq!(remaining["messages"], json!([list["messages"][1]]));
    assert_eq!(remaining["messages"][0]["text"], "second");
    assert!(local.move_follow_ups(Some(serde_json::from_value(target).unwrap())).await.unwrap_err().contains("changed"));
    assert_eq!(local.move_follow_ups(None).await.unwrap(), remaining);
    assert!(!folder.join("workspace/never").exists());
    quit.send_replace(true);
    timeout(Duration::from_secs(10), host).await.unwrap().unwrap();
}

fn prepare(root: &Path) {
    let dir = root.join("agentd");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
}

async fn start(connection: &Arc<Connection>) -> watch::Sender<bool> {
    use skydocked_desktop::agentd::Launch;
    let main = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
    assert!(main.is_file(), "build agentd first with npm run build");
    let (quit, quitting) = watch::channel(false);
    tokio::spawn(connection.clone().supervise(Some(Launch::at(main)), quitting));
    timeout(Duration::from_secs(20), connection.client.link().wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
    quit
}

async fn shut_down(quit: watch::Sender<bool>) {
    quit.send_replace(true);
    timeout(Duration::from_secs(10), quit.closed()).await.unwrap();
}

async fn test_server(host: &tempfile::TempDir) -> (watch::Sender<bool>, String) {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };

    let mut init = Command::new("node")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/cli.js"))
        .args(["home", "init", EMAIL, "0"])
        .env("AGENTD_HOME", host.path().join("agentd"))
        .env("HOME", host.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    writeln!(init.stdin.take().unwrap(), "{PASSWORD}").unwrap();
    assert!(init.wait().unwrap().success());
    let host_quit = start(&open(host.path())).await;
    let server = fs::read_to_string(host.path().join("agentd.log"))
        .unwrap()
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find_map(|entry| entry["homeUrl"].as_str().map(String::from))
        .unwrap();

    (host_quit, server)
}

#[tokio::test(flavor = "multi_thread")]
async fn two_desktop_installs_move_and_resume_a_real_daemon_without_overlapping() {
    use skydocked_desktop::{
        follow::follow_run,
        memories::{Category, NewMemory},
        routines::{RoutineChange, Schedule},
    };
    let host = tempfile::tempdir().unwrap();
    let desktop = tempfile::tempdir().unwrap();
    let laptop = tempfile::tempdir().unwrap();
    prepare(host.path());
    prepare(desktop.path());
    let (host_quit, server) = test_server(&host).await;
    let original = open(desktop.path());
    let quit = start(&original).await;
    original.documents.save("local", "private settings").unwrap();
    let message = |turn_id, text| Message { turn_id, text, selection: None, instructions: "Be brief.", skill: None };
    original.client.send("pip", "Pip", &message("first", "Desknotes")).await.unwrap();
    let session = original.client.sessions.get("pip").unwrap();
    timeout(Duration::from_secs(10), follow_run(&original.client, &session, |_| {})).await.unwrap();
    let memory = NewMemory { text: "Meeting on Tuesday".to_owned(), category: Category::World, subject: None };
    original.client.add_memory(&memory, false).await.unwrap();
    let plan = RoutineChange {
        base_updated_at: None,
        title: Some("Summary".into()),
        prompt: Some("Summarize".into()),
        schedule: Some(Schedule::Interval { every_seconds: 86400 }),
        paused: None,
        change_alerts: Some(true),
    };
    let routine = original.client.create_routine("pip", &plan).await.unwrap();
    original.login_remote(&server, EMAIL, PASSWORD, true, bots(&["pip"])).await.unwrap();
    shut_down(quit).await;
    drop(original);

    open(laptop.path()).login_remote(&server, EMAIL, PASSWORD, false, vec![]).await.unwrap();
    let second = open(laptop.path());
    let quit = start(&second).await;
    let received = json!(second.client.home_profile().await.unwrap());
    assert_eq!(received["byBot"]["pip"], session);
    assert_eq!(received["botByRoutine"][&routine], "pip");
    let listing = second.client.routines().await.unwrap();
    let opened = &listing.routines[0];
    assert_eq!(opened.bot_id.as_deref(), Some("pip"));
    assert!(opened.change_alerts);
    let base = opened.updated_at.as_ref().unwrap();
    let change: RoutineChange = serde_json::from_value(json!({"baseUpdatedAt": base, "paused":true})).unwrap();
    second.client.update_routine(&routine, &change).await.unwrap();
    assert!(matches!(second.client.update_routine(&routine, &change).await, Err(ApiError::Busy(_))));
    assert!(matches!(second.client.delete_routine(&routine, Some(base)).await, Err(ApiError::Busy(_))));
    assert!(second.client.routines().await.unwrap().routines[0].paused);
    assert_eq!(second.client.memories("").await.unwrap()[0].text, memory.text);
    assert_eq!(second.client.search_messages("Desknotes", &["pip".into()]).await.unwrap().total, 1);
    assert!(second.documents.load().unwrap().is_empty());
    second.client.send("pip", "Pip", &message("second", "Laptopnotes")).await.unwrap();
    second.client.save_home_profile(1, bots(&["pip", "fern"])).await.unwrap();
    shut_down(quit).await;
    drop(second);

    let back = open(desktop.path());
    let quit = start(&back).await;
    let latest = json!(back.client.home_profile().await.unwrap());
    assert_eq!(latest["revision"], 2);
    assert_eq!(latest["byBot"]["pip"], session);
    assert!(latest["byBot"]["fern"].is_string());
    assert_eq!(back.client.search_messages("Laptopnotes", &["pip".into()]).await.unwrap().total, 1);
    assert!(!back.documents.load().unwrap().contains_key("local"));
    back.logout().await.unwrap();
    shut_down(quit).await;
    let fresh = open(desktop.path());
    assert_ne!(fresh.local_daemon, Some(desktop.path().join("agentd")));
    assert!(fresh.documents.load().unwrap().is_empty());
    shut_down(host_quit).await;
}

#[tokio::test]
async fn configured_cloud_offers_only_its_origin_and_explains_provisioning_and_quota() {
    let root = tempfile::tempdir().unwrap();
    let agentd = root.path().join("agentd");
    fs::create_dir(&agentd).unwrap();
    let gateway = Daemon::answering(|_| (503, json!({"error":"home_starting", "message":"untrusted"}))).await;
    let server = address(&gateway);
    fs::write(agentd.join("config.json"), json!({"cloudUrl":format!("{server}/"), "other":"private"}).to_string()).unwrap();
    let local = open(root.path());
    assert_eq!(json!(local.status()), json!({"kind":"local","cloudUrl":server}));
    let other = Daemon::answering(|_| (409, json!({"error":"quota_reached"}))).await;
    assert!(local.login_remote(&address(&other), EMAIL, PASSWORD, false, vec![]).await.is_err());
    assert!(other.asked().is_empty());
    let error = local.login_remote(&server, EMAIL, PASSWORD, false, vec![]).await.unwrap_err();
    assert!(error.contains("starting") && !error.contains("untrusted"), "{error}");
    fs::write(agentd.join("config.json"), r#"{"cloudUrl":"https://name:password@example.org/cloud"}"#).unwrap();
    let unconfigured = open(root.path());
    assert_eq!(json!(unconfigured.status()), json!({"kind":"local"}));
    let error = unconfigured.login_remote(&address(&other), EMAIL, PASSWORD, false, vec![]).await.unwrap_err();
    assert!(error.contains("box"), "{error}");
}

#[tokio::test]
async fn a_refused_move_explains_which_local_work_to_finish() {
    let root = tempfile::tempdir().unwrap();
    let local = Daemon::answering(|_| (409, json!({"error":"Finish pending approvals before moving."}))).await;
    local_endpoint(root.path(), &local);
    let gateway = Daemon::answering(|line| auth(line, "a1")).await;
    let connection = open(root.path());
    let _quit = run(&connection);
    connected(&connection).await;
    let error = connection.login_remote(&address(&gateway), EMAIL, PASSWORD, true, vec![]).await.unwrap_err();
    assert!(error.contains("approvals"), "{error}");
    assert!(gateway.asked().iter().any(|(line, _)| line == "DELETE /v1/home/session"));
    assert_eq!(json!(open(root.path()).status()), json!({"kind":"local"}));
}

#[tokio::test]
async fn sync_sign_in_retains_local_services_documents_and_sessions_even_when_auth_expires() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let local = Daemon::answering(|line| match line {
        "GET /v1/boxes" => (200, json!({"hosts":[]})),
        "GET /v1/byo-boxes" => (200, json!({"clouds":[]})),
        "GET /v1/vault" => (200, json!({"entries":[], "presets":[]})),
        _ => (404, json!({})),
    })
    .await;
    local_endpoint(root, &local);
    let gateway = Daemon::answering(|line| match line {
        "GET /v1/home/account" => (401, json!({})),
        "POST /v1/home/sync/login" => (200, json!({"account":{"id":"sync-owner","email":EMAIL},"token":format!("os_{DEVICE}")})),
        _ => auth(line, "sync-owner"),
    })
    .await;
    let original = open(root);
    original.documents.save("skydocked", "my local settings").unwrap();
    original.client.sessions.set("pip", "original-chat").unwrap();
    original.login(&address(&gateway), EMAIL, PASSWORD).await.unwrap();
    let reopened = open(root);
    assert!(reopened.repair_sync().await.is_err());
    assert_eq!(reopened.data, root, "Sign-in changed the desktop storage directory");
    let _quit = run(&reopened);
    connected(&reopened).await;
    assert_eq!(reopened.documents.load().unwrap()["skydocked"], "my local settings");
    assert_eq!(reopened.client.sessions.get("pip").as_deref(), Some("original-chat"));
    assert!(reopened.client.box_hosts().await.unwrap().is_empty());
    assert!(reopened.client.byo_clouds().await.unwrap().is_empty());
    reopened.client.vault().await.unwrap();
    assert_eq!(gateway.asked().len(), 1);
    let status = reopened.sync_status().unwrap();
    let session = status["session"].as_str().unwrap();
    assert!(!status.to_string().contains(DEVICE));
    assert_eq!(reopened.sync(session, None).await.unwrap_err(), "expired");
    assert!(reopened.disconnect_sync("stale").await.is_err());
    reopened.disconnect_sync(session).await.unwrap();
    assert!(reopened.sync_status().unwrap().is_null());
    assert_eq!(open(root).documents.load().unwrap()["skydocked"], "my local settings");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_local_daemons_survive_a_home_outage_and_reconcile_after_restart() {
    use skydocked_desktop::follow::follow_run;
    async fn exercise(connection: &Connection, turn: &str) {
        connection.client.box_hosts().await.unwrap();
        connection.client.byo_clouds().await.unwrap();
        connection.client.vault().await.unwrap();
        connection.client.memories("").await.unwrap();
        let message = Message { turn_id: turn, text: "Local only", selection: None, instructions: "", skill: None };
        connection.client.send("pip", "Pip", &message).await.unwrap();
        let session = connection.client.sessions.get("pip").unwrap();
        timeout(Duration::from_secs(10), follow_run(&connection.client, &session, |_| {})).await.unwrap();
    }
    let home = tempfile::tempdir().unwrap();
    let desktop = tempfile::tempdir().unwrap();
    let laptop = tempfile::tempdir().unwrap();
    for root in [&home, &desktop, &laptop] {
        prepare(root.path());
    }
    let (host_quit, server) = test_server(&home).await;
    let desk = open(desktop.path());
    let lap = open(laptop.path());
    let desk_quit = start(&desk).await;
    let lap_quit = start(&lap).await;
    exercise(&desk, "fresh").await;
    let chat = desk.client.sessions.get("pip").unwrap();
    desk.login(&server, EMAIL, PASSWORD).await.unwrap();
    lap.login(&server, EMAIL, PASSWORD).await.unwrap();
    let session = |device: &Connection| device.sync_status().unwrap()["session"].as_str().unwrap().to_owned();
    let a = session(&desk);
    let b = session(&lap);
    assert_ne!(a, b);
    let write = |revision, theme| {
        Some(
            serde_json::from_value(json!({"revision":revision, "appearance":{
                "theme":theme, "accent":"Blue", "density":"compact", "spelling":true, "wordWrap":true
            }}))
            .unwrap(),
        )
    };
    let saved = desk.sync(&a, write(0, "light")).await.unwrap();
    assert_eq!(json!(saved), json!(lap.sync(&b, None).await.unwrap()));
    assert_eq!(lap.sync(&b, write(0, "dark")).await.unwrap_err(), "conflict");
    exercise(&desk, "connected").await;
    assert_eq!(desk.client.sessions.get("pip").unwrap(), chat);
    assert!(lap.client.sessions.get("pip").is_none());
    shut_down(host_quit).await;
    assert_eq!(desk.sync(&a, None).await.unwrap_err(), "offline");
    exercise(&desk, "offline").await;
    shut_down(desk_quit).await;
    let desk = open(desktop.path());
    let desk_quit = start(&desk).await;
    assert_eq!(session(&desk), a);
    exercise(&desk, "restarted").await;
    assert_eq!(desk.client.sessions.get("pip").unwrap(), chat);
    // Rebind the disposable server to the same origin, as on a normal service restart.
    let file = home.path().join("agentd/home-account.json");
    let mut config: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    config["port"] = json!(server.rsplit_once(':').unwrap().1.parse::<u16>().unwrap());
    fs::write(file, config.to_string()).unwrap();
    let host_quit = start(&open(home.path())).await;
    assert_eq!(json!(saved), json!(desk.sync(&a, None).await.unwrap()));
    desk.sync(&a, write(1, "dark")).await.unwrap();
    assert_eq!(json!(lap.sync(&b, None).await.unwrap())["appearance"]["theme"], "dark");
    desk.disconnect_sync(&a).await.unwrap();
    assert!(desk.sync(&a, None).await.is_err());
    exercise(&desk, "disconnected").await;
    desk.login(&server, EMAIL, PASSWORD).await.unwrap();
    assert_ne!(a, session(&desk));
    assert!(desk.sync(&a, write(2, "light")).await.is_err());
    assert_eq!(json!(desk.sync(&session(&desk), None).await.unwrap())["revision"], 2);
    shut_down(desk_quit).await;
    shut_down(lap_quit).await;
    shut_down(host_quit).await;
}

#[tokio::test]
async fn a_workspace_token_is_never_accepted_as_sync_enrollment() {
    let root = tempfile::tempdir().unwrap();
    let local = open(root.path());
    let legacy = Daemon::answering(|_| auth("POST /v1/home/login", "old")).await;
    assert!(local.login(&address(&legacy), EMAIL, PASSWORD).await.is_err());
    assert_eq!(legacy.asked()[0].0, "POST /v1/home/sync/login");
    assert!(local.sync_status().unwrap().is_null());
}

#[tokio::test]
async fn damaged_sync_enrollment_can_be_set_aside_without_touching_local_data() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("home-sync.json"), "truncated").unwrap();
    let local = open(root.path());
    local.documents.save("skydocked", "local").unwrap();
    assert!(local.sync_status().is_err());
    local.repair_sync().await.unwrap();
    assert!(local.sync_status().unwrap().is_null());
    assert_eq!(local.documents.load().unwrap()["skydocked"], "local");
    let backup = fs::read_dir(root.path())
        .unwrap()
        .flatten()
        .find(|e| e.file_name().to_string_lossy().starts_with("home-sync.unreadable-"))
        .unwrap();
    assert_eq!(fs::read_to_string(backup.path()).unwrap(), "truncated");
}
