//! Takes the last page of an app sign-in when Skydocked Home runs on another computer.
//!
//! The service sends the browser to 127.0.0.1, which is this computer and not the one with Home. So the app listens there
//! while the sign-in waits, and gives the address to Home as if the user had pasted it. The codes and tokens stay with Home.

use std::{
    collections::HashMap,
    io,
    net::Ipv4Addr,
    sync::{Arc, Mutex},
    time::Duration,
};

use tauri::async_runtime::{self, JoinHandle};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::{Instant, interval_at, sleep_until, timeout},
};
use url::Url;

use crate::agentd::{ApiError, Client};

/// Home ends a sign-in after 15 minutes.
const LISTEN_WITHIN: Duration = Duration::from_secs(15 * 60);
const CHECK_EVERY: Duration = if cfg!(test) { Duration::from_millis(50) } else { Duration::from_secs(3) };
const READ_WITHIN: Duration = Duration::from_secs(10);
/// The sealed GitHub token makes the longest address.
const MAX_HEAD: usize = 16 * 1024;
/// A browser opens spare connections that it may never use.
const MAX_CONNECTIONS: usize = 16;

const SIGNED_IN: &str = "You are signed in. You can close this page and go back to Skydocked.";
const FAILED: &str = "The sign-in did not work. Check whether Skydocked still waits for it. If so, reload this page. If not, start again.";
const UNREACHABLE: &str =
    "Skydocked lost the connection to your Home. Check whether Skydocked shows the app as connected. If not, reload this page.";
const NOT_WAITING: &str = "This page does not belong to a sign-in that is waiting.";

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum App {
    Connector(String),
    Google,
}

impl App {
    /// The sign-in page that Home still waits for.
    async fn page(&self, client: &Client) -> Result<Option<String>, ApiError> {
        Ok(match self {
            Self::Connector(name) => client.connectors().await?.sign_in_url(name).map(str::to_owned),
            Self::Google => client.google().await?.sign_in_url().map(str::to_owned),
        })
    }

    /// Answers the page to go on at, when the service asks for one more step.
    async fn finish(&self, client: &Client, callback_url: &str) -> Result<Option<String>, ApiError> {
        Ok(match self {
            Self::Connector(name) => client.finish_connector_login(name, callback_url).await?.sign_in_url().map(str::to_owned),
            Self::Google => client.finish_google_login(callback_url).await?.sign_in_url().map(str::to_owned),
        })
    }
}

/// Where a service sends the browser after a sign-in, as its sign-in page names it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Callback {
    port: u16,
    path: String,
    state: String,
}

impl Callback {
    /// The GitHub broker has its own names for the address and the state.
    fn of_page(page: &str) -> Option<Self> {
        let page = Url::parse(page).ok()?;
        let named =
            |names: [&str; 2]| page.query_pairs().find(|(name, _)| names.contains(&name.as_ref())).map(|(_, value)| value.into_owned());
        let address = Url::parse(&named(["redirect_uri", "return_to"])?).ok()?;
        let state = named(["state", "app_state"]).filter(|state| !state.is_empty())?;
        (address.scheme() == "http" && address.host_str() == Some("127.0.0.1")).then_some(Self {
            port: address.port()?,
            path: address.path().to_owned(),
            state,
        })
    }

    /// The address that the browser asked for, when it belongs to this sign-in.
    fn accept(&self, head: &str) -> Option<String> {
        let (request, headers) = head.split_once("\r\n")?;
        let target = request.strip_prefix("GET ")?.strip_suffix(" HTTP/1.1").filter(|target| target.starts_with('/'))?;
        let host = format!("127.0.0.1:{}", self.port);
        let mut hosts = headers.split("\r\n").filter_map(|line| line.split_once(':')).filter(|(name, _)| name.eq_ignore_ascii_case("host"));
        if hosts.next()?.1.trim() != host || hosts.next().is_some() {
            return None;
        }
        let address = Url::parse(&format!("http://{host}{target}")).ok()?;
        let mut states = address.query_pairs().filter(|(name, _)| name == "state");
        (address.path() == self.path && states.next()?.1 == self.state && states.next().is_none()).then(|| address.into())
    }
}

/// A port of this computer that only this computer can reach.
pub(crate) struct Listener {
    socket: TcpListener,
    pub port: u16,
}

impl Listener {
    pub async fn open(port: u16) -> io::Result<Self> {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let port = socket.local_addr()?.port();
        Ok(Self { socket, port })
    }
}

/// The sign-ins that wait for a browser on this computer. A local agentd takes its own, so a local account has `None`, and
/// so has an account that closed.
pub(crate) struct SignIns(Mutex<Option<HashMap<App, Waiting>>>);

struct Waiting {
    callback: Callback,
    task: JoinHandle<()>,
}

impl SignIns {
    pub fn new(through_home: bool) -> Self {
        Self(Mutex::new(through_home.then(HashMap::new)))
    }

    fn is_open(&self) -> bool {
        self.0.lock().unwrap().is_some()
    }

    /// Opened before the sign-in starts, because its port goes into the address that the service gets.
    pub async fn listener(&self) -> Option<Listener> {
        if self.is_open() { Listener::open(0).await.ok() } else { None }
    }

    /// Listens for the sign-in that waits at `page`, and for no earlier one of this app. The port of an earlier one is free
    /// again when this returns. Without a free port the user can still paste the address.
    pub async fn follow(&self, client: &Arc<Client>, app: App, listener: Option<Listener>, page: Option<&str>) {
        let callback = page.and_then(Callback::of_page);
        let earlier = match self.0.lock().unwrap().as_mut() {
            Some(waiting) if waiting.get(&app).is_some_and(|waiting| Some(&waiting.callback) == callback.as_ref()) => return,
            Some(waiting) => waiting.remove(&app),
            None => return,
        };
        end(earlier).await;
        let Some(callback) = callback else { return };
        let listener = match listener {
            Some(listener) if listener.port == callback.port => listener,
            // A service can compare the whole address with one that the user registered by hand, so Home kept its own port.
            _ => match Listener::open(callback.port).await {
                Ok(listener) => listener,
                Err(_) => return,
            },
        };
        if let Some(waiting) = self.0.lock().unwrap().as_mut() {
            let task = async_runtime::spawn(serve(client.clone(), app.clone(), listener, callback.clone()));
            if let Some(earlier) = waiting.insert(app, Waiting { callback, task }) {
                earlier.task.abort();
            }
        }
    }

    pub async fn stop_all(&self) {
        let tasks = self.0.lock().unwrap().take();
        end(tasks.into_iter().flatten().map(|(_, waiting)| waiting)).await;
    }
}

async fn end(sign_ins: impl IntoIterator<Item = Waiting>) {
    for Waiting { task, .. } in sign_ins {
        task.abort();
        let _ = task.await;
    }
}

async fn serve(client: Arc<Client>, app: App, listener: Listener, mut callback: Callback) {
    let end = Instant::now() + LISTEN_WITHIN;
    let mut check = interval_at(Instant::now() + CHECK_EVERY, CHECK_EVERY);
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            () = sleep_until(end) => return,
            accepted = listener.socket.accept(), if connections.len() < MAX_CONNECTIONS => {
                if let Ok((stream, _)) = accepted {
                    connections.spawn(timeout(READ_WITHIN, read_head(stream)));
                }
            }
            Some(read) = connections.join_next() => {
                let Ok(Ok(Ok((mut stream, head)))) = read else { continue };
                let Some(address) = callback.accept(&head) else {
                    reply(&mut stream, "400 Bad Request", NOT_WAITING, None).await;
                    continue;
                };
                match app.finish(&client, &address).await {
                    Ok(None) => return reply(&mut stream, "200 OK", SIGNED_IN, None).await,
                    Ok(Some(next)) => {
                        reply(&mut stream, "302 Found", "Continue in your browser.", Url::parse(&next).ok()).await;
                        match Callback::of_page(&next).filter(|next| next.port == listener.port) {
                            Some(next) => callback = next,
                            None => return,
                        }
                    }
                    Err(ApiError::Unreachable(_)) => reply(&mut stream, "502 Bad Gateway", UNREACHABLE, None).await,
                    // A proxy in front of Home can also refuse, and then the sign-in still waits. The check below ends the rest.
                    Err(_) => reply(&mut stream, "400 Bad Request", FAILED, None).await,
                }
            }
            // A sign-in can also end on another computer, or with a pasted address.
            _ = check.tick() => {
                if let Ok(page) = app.page(&client).await
                    && page.as_deref().and_then(Callback::of_page).as_ref() != Some(&callback)
                {
                    return;
                }
            }
        }
    }
}

async fn read_head(mut stream: TcpStream) -> io::Result<(TcpStream, String)> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_HEAD || stream.read_buf(&mut head).await? == 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    let head = String::from_utf8(head).map_err(|_| io::ErrorKind::InvalidData)?;
    Ok((stream, head))
}

async fn reply(stream: &mut TcpStream, status: &str, text: &str, next: Option<Url>) {
    let location = next.map(|next| format!("location: {next}\r\n")).unwrap_or_default();
    let page = format!("<!doctype html><title>Skydocked</title><p>{text}</p>");
    let answer = format!(
        "HTTP/1.1 {status}\r\n{location}content-type: text/html; charset=utf-8\r\ncontent-length: {}\r\ncache-control: no-store\r\n\
         content-security-policy: default-src 'none'\r\nreferrer-policy: no-referrer\r\nx-content-type-options: nosniff\r\nconnection: close\r\n\r\n{page}",
        page.len()
    );
    let _ = timeout(READ_WITHIN, async {
        stream.write_all(answer.as_bytes()).await?;
        stream.shutdown().await
    })
    .await;
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use tokio::sync::watch;

    use super::*;
    use crate::{
        agentd::{Endpoint, Link},
        store::Sessions,
    };

    /// A Home with one Google sign-in. It answers as the real one does, and keeps what it was asked.
    #[derive(Default)]
    struct Home {
        page: Option<String>,
        next: Option<String>,
        knows_ports: bool,
        proxy_fails: bool,
        finished: Vec<String>,
        started: Vec<Value>,
    }

    impl Home {
        fn answer(&mut self, request: &str, body: Value) -> (u16, Value) {
            if request.starts_with("POST /v1/google/login/code ") {
                if std::mem::take(&mut self.proxy_fails) {
                    return (502, json!({ "error": "Skydocked Home is unavailable" }));
                }
                self.finished.push(body["callbackUrl"].as_str().unwrap().to_owned());
                self.page = self.next.take();
            } else if request.starts_with("POST /v1/google/login ") {
                self.started.push(body.clone());
                if !self.knows_ports && body.get("callbackPort").is_some() {
                    return (400, json!({ "error": "✖ Unrecognized key: \"callbackPort\"" }));
                }
                self.page = Some(page(body["callbackPort"].as_u64().unwrap_or(7717) as u16, "one"));
            }
            let login = self
                .page
                .as_ref()
                .map(|url| json!({ "attempt": "a", "service": "gmail", "account": null, "state": "pending", "url": url, "error": null }));
            (200, json!({ "configured": true, "services": [], "login": login }))
        }
    }

    async fn start_home(home: Home) -> (Arc<Mutex<Home>>, Arc<Client>, tempfile::TempDir) {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = Endpoint::for_home(format!("http://{}", server.local_addr().unwrap()), "test".into());
        let home = Arc::new(Mutex::new(home));
        let serving = home.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = server.accept().await {
                let home = serving.clone();
                tokio::spawn(async move {
                    let mut stream = tokio::io::BufReader::new(stream);
                    let (mut head, mut length) = (String::new(), 0);
                    while !head.ends_with("\r\n\r\n") {
                        let from = head.len();
                        tokio::io::AsyncBufReadExt::read_line(&mut stream, &mut head).await.unwrap();
                        if let Some(value) = head[from..].to_ascii_lowercase().strip_prefix("content-length:") {
                            length = value.trim().parse().unwrap();
                        }
                    }
                    let mut body = vec![0; length];
                    stream.read_exact(&mut body).await.unwrap();
                    let (status, answer) = home.lock().unwrap().answer(&head, serde_json::from_slice(&body).unwrap_or_default());
                    let answer = answer.to_string();
                    let head = format!(
                        "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        answer.len()
                    );
                    stream.write_all((head + &answer).as_bytes()).await.unwrap();
                });
            }
        });
        let folder = tempfile::tempdir().unwrap();
        let (_, linked) = watch::channel(Link::Connected(endpoint));
        let client = Arc::new(Client::new(linked, Sessions::open(folder.path().join("sessions.json")).unwrap()));
        (home, client, folder)
    }

    fn page(port: u16, state: &str) -> String {
        format!("https://accounts.example.com/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}%2Fcallback&state={state}")
    }

    fn browser() -> reqwest::Client {
        reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().build().unwrap()
    }

    async fn is_open(port: u16) -> bool {
        TcpStream::connect(("127.0.0.1", port)).await.is_ok()
    }

    /// Another test can start a program, which holds a copy of every open socket until it runs.
    async fn until_closed(port: u16) {
        timeout(Duration::from_secs(5), async {
            while is_open(port).await {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the port must close");
    }

    async fn start(home: Home) -> (Arc<Mutex<Home>>, Arc<Client>, SignIns, u16, tempfile::TempDir) {
        let (home, client, folder) = start_home(home).await;
        let sign_ins = SignIns::new(true);
        let listener = sign_ins.listener().await.unwrap();
        let port = listener.port;
        let started = client.start_google_login("gmail", None, "a", Some(port)).await.unwrap();
        sign_ins.follow(&client, App::Google, Some(listener), started.sign_in_url()).await;
        (home, client, sign_ins, port, folder)
    }

    #[test]
    fn only_the_browser_of_this_sign_in_is_accepted() {
        let waiting = Callback { port: 4567, path: "/callback".into(), state: "one".into() };
        let head = |line: &str, host: &str| format!("{line} HTTP/1.1\r\nHost: {host}\r\n\r\n");
        let good = "GET /callback?state=one&code=a%2Fb";
        assert_eq!(waiting.accept(&head(good, "127.0.0.1:4567")).as_deref(), Some("http://127.0.0.1:4567/callback?state=one&code=a%2Fb"));
        for (line, host) in [
            (good, "attacker.example:4567"),
            (good, "127.0.0.1:4568"),
            (good, "127.0.0.1:4567\r\nHost: 127.0.0.1:4567"),
            ("POST /callback?state=one&code=x", "127.0.0.1:4567"),
            ("GET /callback?state=two&code=x", "127.0.0.1:4567"),
            ("GET /callback?code=x", "127.0.0.1:4567"),
            ("GET /callback?state=one&state=two&code=x", "127.0.0.1:4567"),
            ("GET /oauth/callback?state=one&code=x", "127.0.0.1:4567"),
            ("GET http://attacker.example/callback?state=one&code=x", "127.0.0.1:4567"),
        ] {
            assert_eq!(waiting.accept(&head(line, host)), None, "{line} {host}");
        }
    }

    #[test]
    fn a_page_that_comes_back_to_another_computer_has_no_callback() {
        assert_eq!(Callback::of_page(&page(4567, "one")), Some(Callback { port: 4567, path: "/callback".into(), state: "one".into() }));
        let broker = "https://broker.example.com/start?app_key=k&app_state=two&return_to=http%3A%2F%2F127.0.0.1%3A4567%2Foauth%2Fcallback";
        assert_eq!(Callback::of_page(broker), Some(Callback { port: 4567, path: "/oauth/callback".into(), state: "two".into() }));
        for address in [
            "http://192.168.1.4:4567/callback",
            "https://127.0.0.1:4567/callback",
            "http://localhost.example:4567/callback",
            "http://127.0.0.1/callback",
        ] {
            assert_eq!(Callback::of_page(&format!("https://a.example/auth?state=one&redirect_uri={address}")), None, "{address}");
        }
        assert_eq!(Callback::of_page("https://github.com/apps/skydocked/installations/new"), None);
        assert_eq!(Callback::of_page(&page(4567, "")), None);
    }

    #[tokio::test]
    async fn a_sign_in_finishes_by_itself_and_closes_its_port() {
        let (home, _client, _sign_ins, port, _folder) = start(Home { knows_ports: true, ..Home::default() }).await;
        // A browser opens a spare connection and sends nothing on it.
        let _spare = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let at = |query: &str| format!("http://127.0.0.1:{port}/callback?{query}");
        assert_eq!(browser().get(at("state=wrong&code=bad")).send().await.unwrap().status(), 400);
        assert!(home.lock().unwrap().finished.is_empty());

        home.lock().unwrap().next = Some(page(port, "two"));
        let again = browser().get(at("state=one&code=first")).send().await.unwrap();
        assert_eq!((again.status().as_u16(), again.headers()["location"].to_str().unwrap()), (302, page(port, "two").as_str()));
        assert_eq!(browser().get(at("state=one&code=first")).send().await.unwrap().status(), 400);

        let done = browser().get(at("state=two&code=second")).send().await.unwrap();
        assert_eq!(done.status(), 200);
        assert_eq!(done.headers()["cache-control"], "no-store");
        assert!(done.text().await.unwrap().contains(SIGNED_IN));
        assert_eq!(home.lock().unwrap().finished, [at("state=one&code=first"), at("state=two&code=second")]);
        until_closed(port).await;
    }

    #[tokio::test]
    async fn a_reload_finishes_a_sign_in_that_a_proxy_refused_once() {
        let (home, _client, _sign_ins, port, _folder) = start(Home { knows_ports: true, proxy_fails: true, ..Home::default() }).await;
        let address = format!("http://127.0.0.1:{port}/callback?state=one&code=first");
        assert_eq!(browser().get(&address).send().await.unwrap().status(), 400);
        assert_eq!(browser().get(&address).send().await.unwrap().status(), 200);
        assert_eq!(home.lock().unwrap().finished, [address]);
        until_closed(port).await;
    }

    #[tokio::test]
    async fn a_cancelled_sign_in_frees_its_port() {
        let (home, client, sign_ins, port, _folder) = start(Home { knows_ports: true, ..Home::default() }).await;
        // A cancel of an earlier attempt leaves this sign-in in Home.
        sign_ins.follow(&client, App::Google, None, Some(&page(port, "one"))).await;
        assert!(is_open(port).await);
        sign_ins.follow(&client, App::Google, None, None).await;
        until_closed(port).await;
        assert!(home.lock().unwrap().finished.is_empty());
    }

    #[tokio::test]
    async fn a_second_consent_after_a_pasted_address_still_finishes_by_itself() {
        let (home, client, sign_ins, port, _folder) = start(Home { knows_ports: true, ..Home::default() }).await;
        home.lock().unwrap().next = Some(page(port, "two"));
        let asks_again = client.finish_google_login(&format!("http://127.0.0.1:{port}/callback?state=one&code=first")).await.unwrap();
        sign_ins.follow(&client, App::Google, None, asks_again.sign_in_url()).await;
        let done = browser().get(format!("http://127.0.0.1:{port}/callback?state=two&code=second")).send().await.unwrap();
        assert_eq!(done.status(), 200);
    }

    #[tokio::test]
    async fn a_sign_in_that_ended_elsewhere_or_an_account_that_closed_frees_the_port() {
        let (home, _client, _sign_ins, port, _folder) = start(Home { knows_ports: true, ..Home::default() }).await;
        home.lock().unwrap().page = None;
        until_closed(port).await;

        let (_home, client, sign_ins, port, _folder) = start(Home { knows_ports: true, ..Home::default() }).await;
        sign_ins.stop_all().await;
        until_closed(port).await;
        let late = Listener::open(0).await.unwrap();
        let port = late.port;
        sign_ins.follow(&client, App::Google, Some(late), Some(&page(port, "one"))).await;
        until_closed(port).await;
    }

    #[tokio::test]
    async fn the_app_listens_on_the_port_that_home_kept_when_it_is_free() {
        let (_home, client, _folder) = start_home(Home::default()).await;
        let sign_ins = SignIns::new(true);
        let taken = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = taken.local_addr().unwrap().port();
        sign_ins.follow(&client, App::Google, sign_ins.listener().await, Some(&page(port, "one"))).await;
        drop(taken);
        until_closed(port).await;
        sign_ins.follow(&client, App::Google, sign_ins.listener().await, Some(&page(port, "one"))).await;
        assert!(is_open(port).await);
    }

    #[tokio::test]
    async fn an_older_home_starts_the_sign_in_without_a_port() {
        let (home, client, _folder) = start_home(Home::default()).await;
        let started = client.start_google_login("gmail", None, "a", Some(4567)).await.unwrap();
        assert!(started.sign_in_url().unwrap().contains("7717"));
        let started = home.lock().unwrap().started.clone();
        assert_eq!(started.iter().map(|body| body.get("callbackPort").is_some()).collect::<Vec<_>>(), [true, false]);
    }

    #[tokio::test]
    async fn a_local_account_never_listens() {
        let (_home, client, _folder) = start_home(Home::default()).await;
        let sign_ins = SignIns::new(false);
        assert!(sign_ins.listener().await.is_none());
        let free = Listener::open(0).await.unwrap().port;
        sign_ins.follow(&client, App::Google, None, Some(&page(free, "one"))).await;
        until_closed(free).await;
    }
}
