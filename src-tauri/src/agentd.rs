use std::{
    env, fs, io,
    os::unix::{fs::OpenOptionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

use rustix::process::{Pid, Signal, kill_process, set_parent_process_death_signal};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::{
    sync::{
        Notify,
        oneshot::{self, error::TryRecvError},
        watch,
    },
    time::{Instant, sleep, timeout},
};

use crate::{
    providers::{ApiProvider, Cli, Login, LoginAnswer, LoginMethod, Overview, Selection},
    store::Sessions,
};

const STARTING: Duration = Duration::from_millis(100);
const STARTED_BY: Duration = Duration::from_secs(20);
const CHECK: Duration = Duration::from_secs(3);
const FIRST_WAIT: Duration = Duration::from_secs(1);
const LONGEST_WAIT: Duration = Duration::from_secs(60);
const STABLE_AFTER: Duration = Duration::from_secs(60);
const STOP_WITHIN: Duration = Duration::from_secs(5);
const ANSWER_WITHIN: Duration = Duration::from_secs(10);
/// agentd asks each command line tool for up to 10 seconds before it answers.
const OVERVIEW_WITHIN: Duration = Duration::from_secs(30);

pub fn home() -> PathBuf {
    env::var_os("AGENTD_HOME")
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(".agentd")))
        .unwrap_or_else(|| PathBuf::from(".agentd"))
}

#[derive(Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub url: String,
    token: String,
}

impl Endpoint {
    fn read(home: &Path) -> io::Result<Self> {
        #[derive(Deserialize)]
        struct Published {
            url: String,
        }
        let published: Published = serde_json::from_slice(&fs::read(home.join("endpoint.json"))?)?;
        let is_local = url::Url::parse(&published.url).is_ok_and(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
        if !is_local {
            return Err(io::Error::other("endpoint.json does not name an address on this computer"));
        }
        let token = fs::read_to_string(home.join("token"))?.trim().to_owned();
        Ok(Self { url: published.url, token })
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum Link {
    Connecting,
    Connected(Endpoint),
    Unavailable(String),
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum ApiError {
    Unreachable(String),
    Busy(String),
    Missing(String),
    Refused(String),
    Storage(String),
}

impl From<reqwest::Error> for ApiError {
    fn from(error: reqwest::Error) -> Self {
        Self::Unreachable(format!("agentd did not answer: {}", error.without_url()))
    }
}

impl From<io::Error> for ApiError {
    fn from(error: io::Error) -> Self {
        Self::Storage(error.to_string())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Launch {
    program: PathBuf,
    script: Option<PathBuf>,
}

impl Launch {
    pub fn at(path: PathBuf) -> Self {
        match path.extension() {
            Some(extension) if extension == "js" => Self { program: "node".into(), script: Some(path) },
            _ => Self { program: path, script: None },
        }
    }

    pub fn find() -> Option<Self> {
        let named = env::var_os("ORBIT_AGENTD").map(PathBuf::from);
        let installed = || {
            let path = env::var_os("PATH")?;
            env::split_paths(&path).map(|folder| folder.join("agentd")).find(|file| file.is_file())
        };
        let in_checkout = || {
            let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
            (cfg!(debug_assertions) && built.is_file()).then_some(built)
        };
        named.or_else(installed).or_else(in_checkout).map(Self::at)
    }

    fn start(&self, home: &Path, log: &Path) -> io::Result<Daemon> {
        let stderr = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(log)?;
        let mut command = Command::new(&self.program);
        command.args(&self.script).env("AGENTD_HOME", home).stdin(Stdio::null()).stdout(Stdio::null()).stderr(stderr);
        // SAFETY: the closure makes one system call, and touches no memory or lock of the parent.
        unsafe { command.pre_exec(|| Ok(set_parent_process_death_signal(Some(Signal::TERM))?)) };

        let (report, reported) = mpsc::channel();
        let (end, ended) = oneshot::channel();
        // Linux sends the signal when the thread that started agentd ends, so this thread stays until agentd ends.
        thread::spawn(move || {
            let mut child = match command.spawn() {
                Ok(child) => child,
                Err(error) => return drop(report.send(Err(error))),
            };
            let _ = report.send(Ok(child.id()));
            let _ = child.wait();
            let _ = end.send(());
        });
        let pid = reported
            .recv()
            .map_err(io::Error::other)?
            .map_err(|error| io::Error::new(error.kind(), format!("cannot run {}: {error}", self.program.display())))?;
        let pid = Pid::from_raw(pid.cast_signed()).ok_or_else(|| io::Error::other("agentd has no process id"))?;
        Ok(Daemon { pid, ended, started: Instant::now() })
    }
}

struct Daemon {
    pid: Pid,
    ended: oneshot::Receiver<()>,
    started: Instant,
}

impl Daemon {
    fn is_running(&mut self) -> bool {
        matches!(self.ended.try_recv(), Err(TryRecvError::Empty))
    }

    async fn stop(mut self) {
        if !self.is_running() {
            return;
        }
        let _ = kill_process(self.pid, Signal::TERM);
        if timeout(STOP_WITHIN, &mut self.ended).await.is_err() {
            let _ = kill_process(self.pid, Signal::KILL);
            let _ = self.ended.await;
        }
    }
}

struct Backoff {
    wait: Duration,
    stable_after: Duration,
    healthy_since: Option<Instant>,
}

impl Backoff {
    fn new() -> Self {
        Self { wait: FIRST_WAIT, stable_after: STABLE_AFTER, healthy_since: None }
    }

    fn observe(&mut self, healthy: bool, now: Instant) {
        if !healthy {
            self.healthy_since = None;
        } else if now.duration_since(*self.healthy_since.get_or_insert(now)) >= self.stable_after {
            self.wait = FIRST_WAIT;
        }
    }

    fn next_wait(&mut self) -> Duration {
        let wait = self.wait;
        self.wait = (wait * 2).min(LONGEST_WAIT);
        wait
    }
}

fn last_words(log: &Path) -> Option<String> {
    let text = fs::read(log).ok()?;
    let text = String::from_utf8_lossy(&text);
    let mut lines = text.lines().rev().filter(|line| !line.trim().is_empty());
    let last = lines.next()?;
    if last.trim_start().starts_with('→') {
        return Some(format!("{} {}", lines.next()?, last.trim()));
    }
    let error = last.starts_with("Node.js v").then(|| lines.find(|line| is_error(line))).flatten();
    Some(error.unwrap_or(last).to_owned())
}

fn is_error(line: &str) -> bool {
    line.split_once(':').is_some_and(|(name, _)| !name.starts_with(' ') && name.contains("Error"))
}

pub async fn supervise(home: PathBuf, launch: Option<Launch>, log: PathBuf, link: watch::Sender<Link>, mut quit: watch::Receiver<bool>) {
    let mut daemon = None;
    let mut backoff = Backoff::new();
    tokio::select! {
        biased;
        _ = quit.wait_for(|quit| *quit) => {}
        () = keep_link(&home, launch, &log, &link, &mut daemon, &mut backoff) => {}
    }
    if let Some(daemon) = daemon {
        daemon.stop().await;
    }
}

async fn keep_link(
    home: &Path,
    launch: Option<Launch>,
    log: &Path,
    link: &watch::Sender<Link>,
    daemon: &mut Option<Daemon>,
    backoff: &mut Backoff,
) {
    let http = http_client();
    let publish = |next: Link| {
        link.send_if_modified(|now| {
            let changed = *now != next;
            *now = next;
            changed
        })
    };
    loop {
        let probed = probe(&http, home).await;
        backoff.observe(probed.is_ok(), Instant::now());
        let wait = match probed {
            Ok(endpoint) => {
                publish(Link::Connected(endpoint));
                CHECK
            }
            Err(problem) => match daemon.as_mut().map(|daemon| (daemon.is_running(), daemon.started.elapsed())) {
                Some((true, age)) if age < STARTED_BY => {
                    publish(Link::Connecting);
                    STARTING
                }
                Some((true, _)) => {
                    publish(Link::Unavailable(format!("agentd is running but does not answer: {problem}")));
                    CHECK
                }
                Some((false, _)) => {
                    *daemon = None;
                    publish(Link::Unavailable(last_words(log).unwrap_or_else(|| "agentd stopped".to_owned())));
                    backoff.next_wait()
                }
                None => match launch.as_ref().map(|launch| launch.start(home, log)) {
                    Some(Ok(started)) => {
                        *daemon = Some(started);
                        STARTING
                    }
                    Some(Err(error)) => {
                        publish(Link::Unavailable(error.to_string()));
                        backoff.next_wait()
                    }
                    None => {
                        publish(Link::Unavailable("agentd is not running and was not found on this computer".to_owned()));
                        CHECK
                    }
                },
            },
        };
        sleep(wait).await;
    }
}

async fn probe(http: &reqwest::Client, home: &Path) -> Result<Endpoint, String> {
    let endpoint = Endpoint::read(home).map_err(|error| error.to_string())?;
    let answer = http
        .get(format!("{}/v1/health", endpoint.url))
        .bearer_auth(&endpoint.token)
        .timeout(ANSWER_WITHIN)
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?;
    match answer.status() {
        status if status.is_success() => Ok(endpoint),
        status => Err(format!("agentd answered {status}")),
    }
}

/// The client never uses a proxy, because each request carries the daemon token.
fn http_client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().expect("the HTTP client has a fixed, valid setup")
}

#[derive(Clone, Copy)]
pub enum Decision {
    Approve,
    Deny,
}

pub struct Client {
    http: reqwest::Client,
    link: watch::Receiver<Link>,
    pub sessions: Sessions,
    pub(crate) routines_changed: Notify,
    pub(crate) opening: tokio::sync::Mutex<()>,
}

impl Client {
    pub fn new(link: watch::Receiver<Link>, sessions: Sessions) -> Self {
        Self { http: http_client(), link, sessions, routines_changed: Notify::new(), opening: tokio::sync::Mutex::new(()) }
    }

    pub fn link(&self) -> watch::Receiver<Link> {
        self.link.clone()
    }

    fn endpoint(&self) -> Result<Endpoint, ApiError> {
        match &*self.link.borrow() {
            Link::Connected(endpoint) => Ok(endpoint.clone()),
            Link::Connecting => Err(ApiError::Unreachable("agentd is still starting".to_owned())),
            Link::Unavailable(reason) => Err(ApiError::Unreachable(reason.clone())),
        }
    }

    pub(crate) async fn call(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, ApiError> {
        self.call_within(ANSWER_WITHIN, method, path, body).await
    }

    pub(crate) async fn call_within(
        &self,
        limit: Duration,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, ApiError> {
        let endpoint = self.endpoint()?;
        let mut request = self.http.request(method, format!("{}{path}", endpoint.url)).bearer_auth(&endpoint.token).timeout(limit);
        if let Some(body) = body {
            request = request.json(&body);
        }
        Ok(accepted(request.send().await?).await?.json().await?)
    }

    pub async fn last_seq(&self, session: &str) -> Result<u64, ApiError> {
        let view = self.call(reqwest::Method::GET, &format!("/v1/sessions/{session}"), None).await?;
        Ok(view["lastSeq"].as_u64().unwrap_or(0))
    }

    pub async fn stream(&self, session: &str, after: u64) -> Result<reqwest::Response, ApiError> {
        let endpoint = self.endpoint()?;
        let request = self.http.get(format!("{}/v1/sessions/{session}/stream?after={after}", endpoint.url)).bearer_auth(&endpoint.token);
        accepted(request.send().await?).await
    }

    async fn create_session(&self, bot: &str, title: &str) -> Result<String, ApiError> {
        let title: String = title.chars().take(200).collect();
        let made = self.call(reqwest::Method::POST, "/v1/sessions", Some(json!({ "title": title }))).await?;
        let session = made["id"].as_str().ok_or_else(|| ApiError::Refused("agentd returned a session without an id".to_owned()))?;
        self.sessions.set(bot, session)?;
        Ok(session.to_owned())
    }

    pub async fn send(&self, bot: &str, bot_name: &str, turn_id: &str, text: &str, selection: Option<&Selection>) -> Result<(), ApiError> {
        let _one_at_a_time = self.opening.lock().await;
        let mut body = json!({ "text": text, "turnId": turn_id });
        if let Some(selection) = selection {
            body["selection"] = json!(selection);
        }
        let post = async |session: &str| {
            let path = format!("/v1/sessions/{session}/messages");
            match self.call(reqwest::Method::POST, &path, Some(body.clone())).await {
                Err(ApiError::Unreachable(_)) => self.call(reqwest::Method::POST, &path, Some(body.clone())).await,
                answer => answer,
            }
        };
        if let Some(session) = self.sessions.get(bot) {
            match post(&session).await {
                Err(ApiError::Missing(_)) => {}
                answer => return answer.map(drop),
            }
        }
        let session = self.create_session(bot, bot_name).await?;
        post(&session).await.map(drop)
    }

    pub async fn providers(&self) -> Result<Overview, ApiError> {
        understood(self.call_within(OVERVIEW_WITHIN, reqwest::Method::GET, "/v1/providers", None).await?)
    }

    pub async fn save_key(&self, provider: &str, value: &str) -> Result<ApiProvider, ApiError> {
        understood(self.call(reqwest::Method::PUT, &key_path(provider), Some(json!({ "value": value }))).await?)
    }

    pub async fn delete_key(&self, provider: &str) -> Result<ApiProvider, ApiError> {
        understood(self.call(reqwest::Method::DELETE, &key_path(provider), None).await?)
    }

    pub async fn login(&self, cli: Cli) -> Result<Option<Login>, ApiError> {
        login_in(self.call(reqwest::Method::GET, cli.login_path(), None).await?)
    }

    pub async fn start_login(&self, cli: Cli, method: LoginMethod) -> Result<Option<Login>, ApiError> {
        login_in(self.call(reqwest::Method::POST, cli.login_path(), Some(json!({ "method": method }))).await?)
    }

    pub async fn submit_login_code(&self, cli: Cli, code: &str) -> Result<Option<Login>, ApiError> {
        let path = format!("{}/code", cli.login_path());
        login_in(self.call(reqwest::Method::POST, &path, Some(json!({ "code": code }))).await?)
    }

    pub async fn cancel_login(&self, cli: Cli) -> Result<Option<Login>, ApiError> {
        let path = format!("{}/cancel", cli.login_path());
        login_in(self.call(reqwest::Method::POST, &path, Some(json!({}))).await?)
    }

    pub async fn forget(&self, bot: &str) -> Result<(), ApiError> {
        let _one_at_a_time = self.opening.lock().await;
        self.sessions.forget(bot)?;
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn forget_all(&self) -> Result<(), ApiError> {
        let _one_at_a_time = self.opening.lock().await;
        self.sessions.forget_all()?;
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn clean_up(&self) {
        let mut link = self.link();
        let mut changes = self.sessions.watch();
        loop {
            let (sessions, routines) = (self.sessions.forgotten(), self.sessions.forgotten_routines());
            if sessions.is_empty() && routines.is_empty() {
                if changes.changed().await.is_err() {
                    return;
                }
                continue;
            }
            if link.wait_for(|link| matches!(link, Link::Connected(_))).await.is_err() {
                return;
            }
            for session in sessions {
                if let Err(error) = self.stop_work(&session).await {
                    eprintln!("orbit: cannot stop the work in session {session}: {error:?}");
                    sleep(CHECK).await;
                }
            }
            for routine in routines {
                if let Err(error) = self.delete_routine(&routine).await {
                    eprintln!("orbit: cannot delete routine {routine} of a deleted Bot: {error:?}");
                    sleep(CHECK).await;
                }
            }
        }
    }

    async fn stop_work(&self, session: &str) -> Result<(), ApiError> {
        match self.call(reqwest::Method::POST, &format!("/v1/sessions/{session}/stop"), Some(json!({}))).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(self.sessions.stopped(session)?),
            Err(error) => Err(error),
        }
    }

    fn session_of(&self, bot: &str) -> Result<String, ApiError> {
        self.sessions.get(bot).ok_or_else(|| ApiError::Missing("this Bot has no conversation yet".to_owned()))
    }

    pub async fn stop(&self, bot: &str, turn_id: &str) -> Result<(), ApiError> {
        self.stop_in(&self.session_of(bot)?, turn_id).await
    }

    pub(crate) async fn stop_in(&self, session: &str, turn_id: &str) -> Result<(), ApiError> {
        self.call(reqwest::Method::POST, &path_of(&["sessions", session, "stop"]), Some(json!({ "turnId": turn_id }))).await.map(drop)
    }

    pub async fn decide(&self, bot: &str, call_id: &str, decision: Decision) -> Result<(), ApiError> {
        self.decide_in(&self.session_of(bot)?, call_id, decision).await
    }

    pub(crate) async fn decide_in(&self, session: &str, call_id: &str, decision: Decision) -> Result<(), ApiError> {
        let decision = match decision {
            Decision::Approve => "approve",
            Decision::Deny => "deny",
        };
        let path = path_of(&["sessions", session, "approvals", call_id]);
        self.call(reqwest::Method::POST, &path, Some(json!({ "decision": decision }))).await.map(drop)
    }
}

/// Escapes each part, so that an id cannot name another route.
pub(crate) fn path_of(parts: &[&str]) -> String {
    let mut url = url::Url::parse("http://127.0.0.1/v1").expect("the address is fixed");
    url.path_segments_mut().expect("an http address has a path").extend(parts);
    url.path().to_owned()
}

fn key_path(provider: &str) -> String {
    path_of(&["providers", provider, "key"])
}

pub(crate) fn understood<T: DeserializeOwned>(answer: Value) -> Result<T, ApiError> {
    serde_json::from_value(answer)
        .map_err(|error| ApiError::Refused(format!("agentd gave an answer that Orbit does not understand: {error}")))
}

fn login_in(answer: Value) -> Result<Option<Login>, ApiError> {
    Ok(understood::<LoginAnswer>(answer)?.login)
}

async fn accepted(answer: reqwest::Response) -> Result<reqwest::Response, ApiError> {
    let status = answer.status();
    if status.is_success() {
        return Ok(answer);
    }
    let body: Value = answer.json().await.unwrap_or_default();
    let message = body["error"].as_str().map_or_else(|| format!("agentd answered {status}"), str::to_owned);
    Err(match status.as_u16() {
        404 => ApiError::Missing(message),
        409 => ApiError::Busy(message),
        _ => ApiError::Refused(message),
    })
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    fn waits(backoff: &mut Backoff, count: usize) -> Vec<u64> {
        (0..count).map(|_| backoff.next_wait().as_secs()).collect()
    }

    #[test]
    fn restart_waits_double_up_to_one_minute() {
        assert_eq!(waits(&mut Backoff::new(), 9), [1, 2, 4, 8, 16, 32, 60, 60, 60]);
    }

    #[test]
    fn only_a_stable_minute_without_a_failed_check_resets_the_wait() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut backoff = Backoff::new();
        waits(&mut backoff, 3);
        backoff.observe(true, at(0));
        backoff.observe(true, at(59));
        backoff.observe(false, at(60));
        backoff.observe(true, at(61));
        backoff.observe(true, at(120));
        assert_eq!(waits(&mut backoff, 1), [8]);
        backoff.observe(true, at(121));
        assert_eq!(waits(&mut backoff, 2), [1, 2]);
    }

    #[tokio::test]
    async fn a_healthy_daemon_resets_the_wait_of_the_supervisor() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let home = tempfile::tempdir().unwrap();
        fs::write(home.path().join("endpoint.json"), json!({ "url": format!("http://{}", server.local_addr().unwrap()) }).to_string())
            .unwrap();
        fs::write(home.path().join("token"), "token").unwrap();
        let answer = async {
            let (mut connection, _) = server.accept().await.unwrap();
            assert!(connection.read(&mut [0; 4096]).await.unwrap() > 0);
            connection.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n").await.unwrap();
            connection
        };
        let (link, mut linked) = watch::channel(Link::Connecting);
        let mut daemon = None;
        let mut backoff = Backoff { wait: LONGEST_WAIT, stable_after: Duration::ZERO, healthy_since: None };
        let connected = async { tokio::join!(answer, linked.wait_for(|link| matches!(link, Link::Connected(_)))).1.is_ok() };
        tokio::select! {
            () = keep_link(home.path(), None, home.path(), &link, &mut daemon, &mut backoff) => {}
            connected = timeout(STARTED_BY, connected) => assert!(connected.unwrap()),
        }
        assert_eq!(waits(&mut backoff, 1), [1]);
    }
}
