use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    thread,
    time::Duration,
};

#[cfg(target_os = "linux")]
use rustix::process::{Pid, Signal, geteuid, kill_process, set_parent_process_death_signal};
#[cfg(target_os = "linux")]
use std::{
    net::Ipv4Addr,
    os::unix::{fs::OpenOptionsExt, process::CommandExt},
    sync::mpsc,
};
#[cfg(windows)]
#[path = "agentd_windows.rs"]
mod windows;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};
use tokio::{
    sync::{
        Notify,
        oneshot::{self, error::TryRecvError},
        watch,
    },
    time::{Instant, sleep, timeout},
};
#[cfg(windows)]
use windows::serves_port;

use crate::{
    journal::{self, Level},
    providers::{AccountAnswer, ApiProvider, Install, LocalAi, LocalAiRun, Login, LoginAnswer, LoginMethod, NewAgent, Overview, Selection},
    store::Sessions,
};

const STARTING: Duration = Duration::from_millis(20);
// A cold Windows launch can take 45 seconds to load the bundled service.
const STARTED_BY: Duration = Duration::from_secs(if cfg!(windows) { 60 } else { 20 });
const CHECK: Duration = Duration::from_secs(3);
const FIRST_WAIT: Duration = Duration::from_secs(1);
const LONGEST_WAIT: Duration = Duration::from_secs(60);
const STABLE_AFTER: Duration = Duration::from_secs(60);
const STOP_WITHIN: Duration = Duration::from_secs(5);
const ANSWER_WITHIN: Duration = Duration::from_secs(10);
/// agentd asks each command line tool twice, for up to 20 seconds each time, before it answers.
const OVERVIEW_WITHIN: Duration = Duration::from_secs(45);
/// The answer to a key change lists the models of the provider, which agentd waits up to 15 seconds for.
const KEY_CHANGE_WITHIN: Duration = Duration::from_secs(20);
const DIAGNOSTICS_WITHIN: Duration = Duration::from_secs(15);
/// The first sandbox on Windows waits for the virus scanner, for up to 30 seconds.
const SANDBOX_WITHIN: Duration = Duration::from_secs(45);

const FOLDER: &str = if crate::NIGHTLY { ".agentd-nightly" } else { ".agentd" };

pub fn home() -> PathBuf {
    env::var_os("AGENTD_HOME")
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(FOLDER)))
        .unwrap_or_else(|| PathBuf::from(FOLDER))
}

#[cfg(any(windows, target_os = "linux"))]
#[derive(Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct LocalFiles {
    pub root: PathBuf,
    pub identity: String,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub url: String,
    local_port: Option<u16>,
    #[cfg(any(windows, target_os = "linux"))]
    local_files: Option<LocalFiles>,
    token: String,
}

impl Endpoint {
    fn read(home: &Path) -> io::Result<Self> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Published {
            url: String,
            #[cfg(any(windows, target_os = "linux"))]
            local_files: Option<LocalFiles>,
        }
        let published: Published = serde_json::from_slice(&fs::read(home.join("endpoint.json"))?)?;
        let port = url::Url::parse(&published.url)
            .ok()
            .filter(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
            .and_then(|url| url.port_or_known_default())
            .ok_or_else(|| io::Error::other("endpoint.json does not name an address on this computer"))?;
        let token = fs::read_to_string(home.join("token"))?.trim().to_owned();
        #[cfg(windows)]
        let local_files = published.local_files;
        #[cfg(target_os = "linux")]
        let local_files = published.local_files.filter(|_| {
            use std::os::unix::fs::MetadataExt;
            fs::metadata(home).is_ok_and(|dir| dir.uid() == geteuid().as_raw() && dir.mode() & 0o077 == 0)
        });
        Ok(Self {
            url: published.url,
            local_port: Some(port),
            #[cfg(any(windows, target_os = "linux"))]
            local_files,
            token,
        })
    }

    pub(crate) fn for_home(url: String, token: String) -> Self {
        Self {
            url,
            local_port: None,
            #[cfg(any(windows, target_os = "linux"))]
            local_files: None,
            token,
        }
    }

    /// A stopped local agentd leaves its port to any user, so check the owner before sending its token.
    pub(crate) fn request(&self, http: &reqwest::Client, method: reqwest::Method, path: &str) -> Result<reqwest::RequestBuilder, String> {
        if let Some(port) = self.local_port
            && !serves_port(port).map_err(|error| format!("cannot check who runs agentd: {error}"))?
        {
            return Err(format!("no agentd of this user listens on port {port}"));
        }
        Ok(http.request(method, format!("{}{path}", self.url)).bearer_auth(&self.token))
    }
}

#[cfg(target_os = "linux")]
fn serves_port(port: u16) -> io::Result<bool> {
    Ok(is_served_by(geteuid().as_raw(), port, &fs::read_to_string("/proc/net/tcp")?))
}

#[cfg(target_os = "linux")]
/// Reads the format of `/proc/net/tcp`. Accepted connections count too, because the HTTP client may use one again
/// after its listener is gone. The kernel gives inode 0 to a socket that no program holds.
fn is_served_by(user: u32, port: u16, sockets: &str) -> bool {
    const LISTENING: &str = "0A";
    let address = format!("{:08X}:{port:04X}", u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets()));
    let mut listens = false;
    for socket in sockets.lines() {
        let fields: Vec<_> = socket.split_whitespace().collect();
        let [_, local, _, state, _, _, _, owner, _, inode, ..] = fields[..] else { continue };
        if local != address || inode == "0" {
            continue;
        }
        if owner.parse() != Ok(user) {
            return false;
        }
        listens |= state == LISTENING;
    }
    listens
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
    /// The desktop uses the Bot ID to take the owner to the affected chat.
    Queued(String),
    Missing(String),
    Refused(String),
    Storage(String),
}

impl ApiError {
    pub(crate) fn into_message(self) -> String {
        match self {
            Self::Queued(_) => "Resume or cancel the queued messages in this chat first.".to_owned(),
            Self::Unreachable(message) | Self::Busy(message) | Self::Missing(message) | Self::Refused(message) | Self::Storage(message) => {
                message
            }
        }
    }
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
        if let Some(named) = env::var_os("SKYDOCKED_AGENTD").or_else(|| env::var_os("ORBIT_AGENTD")) {
            return Some(Self::at(named.into()));
        }
        #[cfg(windows)]
        if let Some(exe) = env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_owned)) {
            let program = exe.join("node.exe");
            let script = exe.join("agentd/dist/main.js");
            if program.is_file() && script.is_file() {
                return Some(Self { program, script: Some(script) });
            }
        }
        let installed = || {
            let path = env::var_os("PATH")?;
            let name = if cfg!(windows) { "agentd.exe" } else { "agentd" };
            env::split_paths(&path).map(|folder| folder.join(name)).find(|file| file.is_file())
        };
        // Compiled out of releases, because it would put the path of the build folder in the program.
        #[cfg(debug_assertions)]
        let in_checkout = || {
            let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
            built.is_file().then_some(built)
        };
        #[cfg(not(debug_assertions))]
        let in_checkout = || None;
        installed().or_else(in_checkout).map(Self::at)
    }

    /// Runs agentd once more, only to print its redacted report, so this also works while the daemon cannot start.
    /// An error never quotes what that agentd wrote, because only a finished report is redacted.
    pub async fn diagnostics(&self, home: &Path, log: Option<&Path>) -> Result<String, ApiError> {
        let report = self.ask("diagnostics", home, log, DIAGNOSTICS_WITHIN).await?;
        serde_json::from_str::<Map<String, Value>>(&report)
            .map(|_| report)
            .map_err(|_| ApiError::Refused("agentd gave no report".to_owned()))
    }

    /// The text of a problem report: facts about this computer and the log.
    pub async fn problem_report(&self, home: &Path, logs: &Path) -> Result<String, ApiError> {
        self.ask("report", home, Some(logs), DIAGNOSTICS_WITHIN).await
    }

    /// Starts a command in the sandbox, as agentd does when it starts. The program can be there and still fail.
    pub async fn sandbox_works(&self, home: &Path) -> Result<bool, ApiError> {
        match self.ask("sandbox", home, None, SANDBOX_WITHIN).await?.trim() {
            "works" => Ok(true),
            "fails" => Ok(false),
            _ => Err(ApiError::Refused("agentd gave no answer about its sandbox".to_owned())),
        }
    }

    async fn ask(&self, what: &str, home: &Path, path: Option<&Path>, within: Duration) -> Result<String, ApiError> {
        let mut command = tokio::process::Command::new(&self.program);
        #[cfg(windows)]
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        command.args(&self.script).arg(what).args(path).env("AGENTD_HOME", home).stdin(Stdio::null()).kill_on_drop(true);
        let output = timeout(within, command.output())
            .await
            .map_err(|_| ApiError::Unreachable("agentd took too long".to_owned()))?
            .map_err(|error| ApiError::Unreachable(format!("cannot run {}: {error}", self.program.display())))?;
        String::from_utf8(output.stdout)
            .ok()
            .filter(|report| output.status.success() && !report.is_empty())
            .ok_or_else(|| ApiError::Refused("agentd gave no report".to_owned()))
    }

    fn start(&self, home: &Path, log: &Path) -> io::Result<Daemon> {
        let mut options = fs::OpenOptions::new();
        #[cfg(target_os = "linux")]
        options.mode(0o600);
        let stderr = options.write(true).create(true).truncate(true).open(log)?;
        let mut command = Command::new(&self.program);
        command.args(&self.script).env("AGENTD_HOME", home).stdin(Stdio::null()).stdout(Stdio::null()).stderr(stderr);
        self.spawn(command).map_err(|error| io::Error::new(error.kind(), format!("cannot run {}: {error}", self.program.display())))
    }

    #[cfg(windows)]
    fn spawn(&self, mut command: Command) -> io::Result<Daemon> {
        let (mut child, job) = windows::spawn(&mut command)?;
        let stdin = child.stdin.take();
        let (end, ended) = oneshot::channel();
        thread::spawn(move || {
            log_end(child.wait());
            let _ = end.send(());
        });
        Ok(Daemon { job, stdin, ended, started: Instant::now() })
    }

    #[cfg(target_os = "linux")]
    fn spawn(&self, mut command: Command) -> io::Result<Daemon> {
        end_with_this_thread(&mut command);

        let (report, reported) = mpsc::channel();
        let (end, ended) = oneshot::channel();
        // Linux sends the signal when the thread that started agentd ends, so this thread stays until agentd ends.
        thread::spawn(move || {
            let mut child = match command.spawn() {
                Ok(child) => child,
                Err(error) => return drop(report.send(Err(error))),
            };
            let _ = report.send(Ok(child.id()));
            log_end(child.wait());
            let _ = end.send(());
        });
        let pid = reported.recv().map_err(io::Error::other)??;
        let pid = Pid::from_raw(pid.cast_signed()).ok_or_else(|| io::Error::other("agentd has no process id"))?;
        Ok(Daemon { pid, ended, started: Instant::now() })
    }
}

/// Says how agentd ended. When something else ends it, agentd cannot say so itself.
fn log_end(ended: io::Result<ExitStatus>) {
    let Ok(status) = ended else { return };
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(&status);
    #[cfg(not(unix))]
    let signal = None::<i32>;
    let level = if status.success() { Level::Info } else { Level::Error };
    let code = |number: Option<i32>| number.map(|number| number.to_string());
    journal::write(level, "agentd ended", json!({ "code": code(status.code()), "signal": code(signal) }));
}

struct Daemon {
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
    #[cfg(windows)]
    stdin: Option<std::process::ChildStdin>,
    #[cfg(target_os = "linux")]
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
        #[cfg(windows)]
        drop(self.stdin);
        #[cfg(target_os = "linux")]
        let _ = kill_process(self.pid, Signal::TERM);
        if timeout(STOP_WITHIN, &mut self.ended).await.is_err() {
            #[cfg(windows)]
            drop(self.job);
            #[cfg(target_os = "linux")]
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
    let mut starting = true;
    loop {
        let probed = probe(&http, home).await;
        backoff.observe(probed.is_ok(), Instant::now());
        let wait = match probed {
            Ok(endpoint) => {
                starting = false;
                publish(Link::Connected(endpoint));
                CHECK
            }
            Err(problem) => match daemon.as_mut().map(|daemon| (daemon.is_running(), daemon.started.elapsed())) {
                Some((true, age)) if starting && age < STARTED_BY => {
                    publish(Link::Connecting);
                    STARTING
                }
                Some((true, _)) => {
                    journal::write(Level::Error, "agentd does not answer", json!({ "error": problem }));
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
                        journal::write(Level::Info, "agentd was started", json!({}));
                        starting = true;
                        *daemon = Some(started);
                        publish(Link::Connecting);
                        STARTING
                    }
                    Some(Err(error)) => {
                        journal::error("agentd could not be started", &error);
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
    let answer = endpoint
        .request(http, reqwest::Method::GET, "/v1/health")?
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
pub(crate) fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("the HTTP client has a fixed, valid setup")
}

#[derive(Clone, Copy)]
pub enum Decision {
    Approve,
    Deny,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VoiceCall {
    Standard,
    Offline,
}

#[derive(Clone, Copy)]
pub struct Message<'a> {
    pub turn_id: &'a str,
    pub text: &'a str,
    pub selection: Option<&'a Selection>,
    pub instructions: &'a str,
    /// The skill picked in a menu, which agentd reads before it asks the model.
    pub skill: Option<&'a str>,
}

impl Message<'_> {
    fn body(&self, bot: &str) -> Value {
        let mut body = json!({ "text": self.text, "turnId": self.turn_id, "persona": { "id": bot, "instructions": self.instructions } });
        if let Some(selection) = self.selection {
            body["selection"] = json!(selection);
        }
        body
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FollowUpAction {
    Read,
    Enqueue { id: String, text: String, selection: Option<Selection> },
    Edit { id: String, text: String, revision: String },
    Cancel { id: String },
    SetPaused { paused: bool },
}

pub struct Client {
    pub(crate) vault_client: uuid::Uuid,
    http: reqwest::Client,
    link: watch::Receiver<Link>,
    pub sessions: Sessions,
    pub(crate) routines_changed: Notify,
    pub(crate) run_ended: Notify,
    pub(crate) lone_run: std::sync::Mutex<Option<String>>,
    pub(crate) opening: tokio::sync::Mutex<()>,
    pub(crate) claiming: std::sync::Mutex<Option<oneshot::Sender<()>>>,
}

impl Client {
    pub fn new(link: watch::Receiver<Link>, sessions: Sessions) -> Self {
        Self {
            vault_client: uuid::Uuid::new_v4(),
            http: http_client(),
            link,
            sessions,
            routines_changed: Notify::new(),
            run_ended: Notify::new(),
            lone_run: Default::default(),
            opening: tokio::sync::Mutex::new(()),
            claiming: Default::default(),
        }
    }

    pub fn link(&self) -> watch::Receiver<Link> {
        self.link.clone()
    }

    pub(crate) async fn wait_for_start(&self) -> Result<(), String> {
        let mut link = self.link();
        timeout(STARTED_BY, link.wait_for(|state| !matches!(state, Link::Connecting)))
            .await
            .map_err(|_| "Skydocked took too long to connect.")?
            .map_err(|_| "Skydocked disconnected.")?;
        Ok(())
    }

    fn endpoint(&self) -> Result<Endpoint, ApiError> {
        match &*self.link.borrow() {
            Link::Connected(endpoint) => Ok(endpoint.clone()),
            Link::Connecting => Err(ApiError::Unreachable("agentd is still starting".to_owned())),
            Link::Unavailable(reason) => Err(ApiError::Unreachable(reason.clone())),
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    pub(crate) fn local_workspace(&self) -> Option<LocalFiles> {
        self.endpoint().ok()?.local_files
    }

    pub(crate) fn request(&self, method: reqwest::Method, path: &str) -> Result<reqwest::RequestBuilder, ApiError> {
        self.endpoint()?.request(&self.http, method, path).map_err(ApiError::Unreachable)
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
        Ok(self.answer_within(limit, method, path, body).await?.json().await?)
    }

    pub(crate) async fn answer_within(
        &self,
        limit: Duration,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<reqwest::Response, ApiError> {
        let mut request = self.request(method, path)?.timeout(limit);
        if let Some(body) = body {
            request = request.json(&body);
        }
        accepted(request.send().await?).await
    }

    pub(crate) fn require_local_controller(&self) -> Result<(), ApiError> {
        if self.sessions.is_home() || self.endpoint()?.local_port.is_none() {
            return Err(ApiError::Refused("Computer Use needs a local Bot.".into()));
        }
        Ok(())
    }

    pub(crate) async fn plan_on_device(&self, observation: Value) -> Result<Value, ApiError> {
        let endpoint = self.endpoint()?;
        if endpoint.local_port.is_none() {
            return Err(ApiError::Refused("Computer Use needs a local Bot.".into()));
        }
        let request = endpoint.request(&self.http, reqwest::Method::POST, "/v1/computer-use/plan").map_err(ApiError::Unreachable)?;
        let answer = request.timeout(Duration::from_secs(180)).json(&observation).send().await?;
        Ok(accepted(answer).await?.json().await?)
    }

    pub async fn last_seq(&self, session: &str) -> Result<u64, ApiError> {
        let view = self.call(reqwest::Method::GET, &path_of(&["sessions", session]), None).await?;
        Ok(view["lastSeq"].as_u64().unwrap_or(0))
    }

    pub async fn stream(&self, session: &str, after: u64) -> Result<reqwest::Response, ApiError> {
        self.open(&format!("{}?text=1&after={after}", path_of(&["sessions", session, "stream"]))).await
    }

    pub(crate) async fn open(&self, path: &str) -> Result<reqwest::Response, ApiError> {
        // Bound headers and rejection details only. A successful body has its own idle timeout.
        let request = self.request(reqwest::Method::GET, path)?;
        timeout(ANSWER_WITHIN, async { accepted(request.send().await?).await })
            .await
            .map_err(|_| ApiError::Unreachable("agentd did not open the event stream in time".into()))?
    }

    pub(crate) async fn create_session(&self, bot: &str, title: &str) -> Result<String, ApiError> {
        if self.sessions.was_removed(bot) {
            return Err(ApiError::Missing("This Bot was removed. Choose another Bot in Skydocked.".into()));
        }
        if self.sessions.is_home() {
            return Err(ApiError::Missing("Save this bot to Skydocked Home before opening a conversation.".into()));
        }
        let made = self.call(reqwest::Method::POST, "/v1/sessions", Some(json!({ "title": short_title(title) }))).await?;
        let session = made["id"].as_str().ok_or_else(|| ApiError::Refused("agentd returned a session without an id".to_owned()))?;
        self.sessions.set(bot, session)?;
        Ok(session.to_owned())
    }

    pub async fn open_session(&self, bot: &str, bot_name: &str) -> Result<(), ApiError> {
        let _one_at_a_time = self.opening.lock().await;
        if self.sessions.get(bot).is_none() {
            self.create_session(bot, bot_name).await?;
        }
        Ok(())
    }

    pub async fn send(&self, bot: &str, bot_name: &str, message: &Message<'_>) -> Result<(), ApiError> {
        self.send_with_voice(bot, bot_name, message, None).await
    }

    pub async fn send_with_voice(
        &self,
        bot: &str,
        bot_name: &str,
        message: &Message<'_>,
        voice: Option<VoiceCall>,
    ) -> Result<(), ApiError> {
        self.post_message(bot, bot_name, message, voice, None).await
    }

    pub async fn post_message(
        &self,
        bot: &str,
        bot_name: &str,
        message: &Message<'_>,
        voice: Option<VoiceCall>,
        chat: Option<&str>,
    ) -> Result<(), ApiError> {
        let mut body = message.body(bot);
        if let Some(mode) = voice {
            body["voiceCall"] = json!(mode);
        }
        let post = async |session: &str| {
            let mut path = path_of(&["sessions", session, "messages"]);
            if let Some(skill) = message.skill {
                path.push('?');
                path.push_str(&url::form_urlencoded::Serializer::new(String::new()).append_pair("skill", skill).finish());
            }
            if let Some(reply) = chat {
                path.push(if message.skill.is_some() { '&' } else { '?' });
                path.push_str("concurrent=1");
                if !reply.is_empty() {
                    path.push('&');
                    path.push_str(&url::form_urlencoded::Serializer::new(String::new()).append_pair("replyTo", reply).finish());
                }
            }
            match self.call(reqwest::Method::POST, &path, Some(body.clone())).await {
                Err(ApiError::Unreachable(_)) if voice.is_none() => self.call(reqwest::Method::POST, &path, Some(body.clone())).await,
                answer => answer,
            }
        };
        // A slow acknowledgment for an existing chat must not block the next request.
        if chat.is_some() {
            if let Some(session) = self.sessions.get(bot) {
                match post(&session).await {
                    Err(ApiError::Missing(_)) if !self.sessions.is_home() && chat == Some("") => {}
                    answer => return answer.map(drop),
                }
            }
        }
        let _one_at_a_time = self.opening.lock().await;
        if let Some(session) = self.sessions.get(bot) {
            match post(&session).await {
                Err(ApiError::Missing(_)) if !self.sessions.is_home() => {}
                answer => return answer.map(drop),
            }
        }
        let session = self.create_session(bot, bot_name).await?;
        post(&session).await.map(drop)
    }

    pub async fn chat_follow_ups(&self, bot_id: &str, session_id: Option<&str>, action: FollowUpAction) -> Result<Option<Value>, ApiError> {
        use reqwest::Method;
        let _guard = match action {
            FollowUpAction::Read => None,
            _ => Some(self.opening.lock().await),
        };
        if matches!(action, FollowUpAction::Enqueue { .. }) {
            self.restore_queues().await?;
        }
        let Some(session) = self.sessions.get(bot_id) else {
            return if matches!(action, FollowUpAction::Read) {
                Ok(None)
            } else {
                Err(ApiError::Missing("This Bot has no conversation yet.".into()))
            };
        };
        if !matches!(action, FollowUpAction::Read) && session_id != Some(session.as_str()) {
            return Err(ApiError::Refused("This conversation changed. Open it again to see its queue.".into()));
        }
        let path = |tail: Option<&str>| {
            let mut parts = vec!["sessions", session.as_str(), "follow-ups"];
            parts.extend(tail);
            path_of(&parts)
        };
        let (method, target, body) = match action {
            FollowUpAction::Read => (Method::GET, path(None), None),
            FollowUpAction::Enqueue { id, text, selection } => {
                let mut body = json!({ "id": id, "text": text });
                if let Some(selection) = selection {
                    body["selection"] = json!(selection);
                }
                (Method::POST, path(None), Some(body))
            }
            FollowUpAction::Edit { id, text, revision } => {
                (Method::PATCH, path(Some(&id)), Some(json!({ "text": text, "revision": revision })))
            }
            FollowUpAction::Cancel { id } => (Method::DELETE, path(Some(&id)), None),
            FollowUpAction::SetPaused { paused } => (Method::POST, path(Some("state")), Some(json!({ "paused": paused }))),
        };
        self.call(method, &target, body).await.map(Some)
    }

    /// Whether a restart would cut off a reply, a call or a meeting. An agentd that is off or too old to say does not hold an update back.
    pub async fn is_working(&self) -> bool {
        self.endpoint().is_ok()
            && match self.call(reqwest::Method::GET, "/v1/working", None).await {
                Ok(answer) => answer["working"] == true,
                Err(ApiError::Missing(_)) => false,
                Err(_) => true,
            }
    }

    pub async fn weekly_usage(&self, start: &str, end: &str) -> Result<Value, ApiError> {
        let query = url::form_urlencoded::Serializer::new(String::new()).append_pair("start", start).append_pair("end", end).finish();
        self.call(reqwest::Method::GET, &format!("/v1/usage?{query}"), None).await
    }

    pub async fn usage_limits(&self) -> Result<Value, ApiError> {
        self.call(reqwest::Method::GET, "/v1/usage-limits", None).await
    }

    pub async fn change_usage_limits(&self, change: Value) -> Result<Value, ApiError> {
        self.call(reqwest::Method::PUT, "/v1/usage-limits", Some(change)).await
    }

    pub async fn providers(&self, configured_only: bool) -> Result<Overview, ApiError> {
        self.wait_for_start().await.map_err(ApiError::Unreachable)?;
        let path = if configured_only { "/v1/providers?configured=1" } else { "/v1/providers" };
        understood(self.call_within(OVERVIEW_WITHIN, reqwest::Method::GET, path, None).await?)
    }

    pub async fn provider_account(&self, provider: &str, action: Value) -> Result<AccountAnswer, ApiError> {
        let path = path_of(&["providers", provider, "accounts"]);
        understood(self.call_within(KEY_CHANGE_WITHIN, reqwest::Method::POST, &path, Some(action)).await?)
    }

    pub async fn add_agent(&self, agent: Value) -> Result<NewAgent, ApiError> {
        understood(self.call(reqwest::Method::POST, "/v1/providers/agents", Some(agent)).await?)
    }

    pub async fn manage_agent(&self, provider: &str, action: Value) -> Result<crate::providers::AgentResult, ApiError> {
        let path = path_of(&["providers", "agents", provider]);
        understood(self.call_within(OVERVIEW_WITHIN, reqwest::Method::POST, &path, Some(action)).await?)
    }

    pub async fn remove_agent(&self, provider: &str) -> Result<(), ApiError> {
        self.call(reqwest::Method::DELETE, &path_of(&["providers", "agents", provider]), None).await.map(drop)
    }

    pub async fn save_key(&self, provider: &str, value: &str) -> Result<ApiProvider, ApiError> {
        understood(self.call_within(KEY_CHANGE_WITHIN, reqwest::Method::PUT, &key_path(provider), Some(json!({ "value": value }))).await?)
    }

    pub async fn delete_key(&self, provider: &str) -> Result<ApiProvider, ApiError> {
        understood(self.call_within(KEY_CHANGE_WITHIN, reqwest::Method::DELETE, &key_path(provider), None).await?)
    }

    pub async fn login(&self, provider: &str) -> Result<Option<Login>, ApiError> {
        login_in(self.call(reqwest::Method::GET, &cli_path(provider, &["login"]), None).await?)
    }

    pub async fn start_login(&self, provider: &str, method: LoginMethod) -> Result<Option<Login>, ApiError> {
        login_in(self.call(reqwest::Method::POST, &cli_path(provider, &["login"]), Some(json!({ "method": method }))).await?)
    }

    pub async fn submit_login_code(&self, provider: &str, code: &str) -> Result<Option<Login>, ApiError> {
        let path = cli_path(provider, &["login", "code"]);
        login_in(self.call(reqwest::Method::POST, &path, Some(json!({ "code": code }))).await?)
    }

    pub async fn cancel_login(&self, provider: &str) -> Result<Option<Login>, ApiError> {
        let path = cli_path(provider, &["login", "cancel"]);
        login_in(self.call(reqwest::Method::POST, &path, Some(json!({}))).await?)
    }

    pub async fn local_ai(&self) -> Result<LocalAi, ApiError> {
        understood(self.call(reqwest::Method::GET, "/v1/local-ai", None).await?)
    }

    pub async fn set_up_local_ai(&self, cloud: bool) -> Result<LocalAiRun, ApiError> {
        understood(self.call(reqwest::Method::POST, "/v1/local-ai/setup", Some(json!({ "cloud": cloud }))).await?)
    }

    pub async fn cancel_local_ai(&self) -> Result<LocalAiRun, ApiError> {
        understood(self.call(reqwest::Method::POST, "/v1/local-ai/cancel", Some(json!({}))).await?)
    }

    pub async fn install(&self, provider: &str) -> Result<Option<Install>, ApiError> {
        understood(self.call(reqwest::Method::GET, &cli_path(provider, &["install"]), None).await?)
    }

    pub async fn start_install(&self, provider: &str) -> Result<Option<Install>, ApiError> {
        understood(self.call(reqwest::Method::POST, &cli_path(provider, &["install"]), Some(json!({}))).await?)
    }

    pub async fn cancel_install(&self, provider: &str) -> Result<Option<Install>, ApiError> {
        let path = cli_path(provider, &["install", "cancel"]);
        understood(self.call(reqwest::Method::POST, &path, Some(json!({}))).await?)
    }

    /// With `opening` held, a saved operation ID means the matching removal never
    /// committed locally. Retrying this after a lost reply or a crash is safe.
    async fn restore_queues(&self) -> Result<(), ApiError> {
        let Some(id) = self.sessions.pending_retirement() else { return Ok(()) };
        let body = json!({ "operationId": id });
        let answer = self.call(reqwest::Method::POST, "/v1/desktop/restore-queues", Some(body)).await?;
        if answer["restored"] != true {
            return Err(ApiError::Refused("Skydocked could not reopen the queue. Restart Skydocked and try again.".into()));
        }
        self.sessions.set_pending_retirement(None)?;
        Ok(())
    }

    /// Called with `opening` held. The host closes the queues in one transaction so another
    /// client cannot enqueue after this check and before the local mappings disappear.
    async fn retire_queues(&self, only: Option<&str>) -> Result<(), ApiError> {
        #[derive(Deserialize)]
        #[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
        enum Retirement {
            Retired,
            Blocked {
                #[serde(rename = "sessionId")]
                session_id: String,
            },
        }

        self.restore_queues().await?;
        let mut bots = self.sessions.by_bot();
        if let Some(target) = only {
            bots.retain(|bot, _| bot == target);
        }
        if bots.is_empty() {
            return Ok(());
        }
        // Save the rollback ID first. Only a successful forget removes it together
        // with the mappings. On a crash, clean_up will reopen the same chats.
        let operation = uuid::Uuid::new_v4().to_string();
        let body = json!({ "sessionIds": bots.values().collect::<Vec<_>>(), "operationId": operation });
        self.sessions.set_pending_retirement(Some(operation))?;
        let response = self.call(reqwest::Method::POST, "/v1/desktop/retire-queues", Some(body)).await;
        let answer = match response {
            Err(ApiError::Missing(_)) => {
                self.sessions.set_pending_retirement(None)?;
                return Err(ApiError::Refused("Update and restart Skydocked to check queued messages first.".into()));
            }
            other => other?,
        };
        match understood(answer)? {
            Retirement::Retired => Ok(()),
            Retirement::Blocked { session_id } => {
                self.sessions.set_pending_retirement(None)?;
                match bots.into_iter().find(|(_, id)| *id == session_id) {
                    Some((bot, _)) => Err(ApiError::Queued(bot)),
                    None => Err(ApiError::Refused("Skydocked could not verify which chat has queued messages.".into())),
                }
            }
        }
    }

    pub async fn forget(&self, bot: &str) -> Result<(), ApiError> {
        if self.sessions.is_home() {
            return Err(ApiError::Refused("Remove the bot in your Skydocked Home profile instead.".into()));
        }
        let _one_at_a_time = self.opening.lock().await;
        self.retire_queues(Some(bot)).await?;
        self.sessions.forget(bot)?;
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn forget_all(&self, bot_ids: Vec<String>) -> Result<(), ApiError> {
        if self.sessions.is_home() {
            return Err(ApiError::Refused("Start over is unavailable while connected to Skydocked Home.".into()));
        }
        let _one_at_a_time = self.opening.lock().await;
        self.retire_queues(None).await?;
        self.sessions.forget_all(bot_ids)?;
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn clean_up(&self) {
        let mut link = self.link();
        let mut changes = self.sessions.watch();
        loop {
            let (sessions, routines) = (self.sessions.forgotten(), self.sessions.forgotten_routines());
            let interrupted = self.sessions.pending_retirement().is_some();
            if sessions.is_empty() && routines.is_empty() && !interrupted {
                if changes.changed().await.is_err() {
                    return;
                }
                continue;
            }
            if link.wait_for(|link| matches!(link, Link::Connected(_))).await.is_err() {
                return;
            }
            if interrupted {
                let result = {
                    let _guard = self.opening.lock().await;
                    self.restore_queues().await
                };
                if let Err(error) = result {
                    journal::error("queues could not reopen after an interrupted removal", &format!("{error:?}"));
                    sleep(CHECK).await;
                }
            }
            for session in sessions {
                if let Err(error) = self.stop_work(&session).await {
                    journal::error("the work in a session could not stop", &format!("{error:?}"));
                    sleep(CHECK).await;
                }
            }
            for routine in routines {
                if let Err(error) = self.delete_routine(&routine, None).await {
                    journal::error("a routine of a deleted Bot could not be deleted", &format!("{error:?}"));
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

    pub(crate) fn session_of(&self, bot: &str) -> Result<String, ApiError> {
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

fn short_title(title: &str) -> String {
    title.chars().take(200).collect()
}

pub(crate) fn valid_session(session: &str) -> bool {
    !matches!(session, "" | "." | "..") && session.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.~".contains(&b))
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

fn cli_path(provider: &str, action: &[&str]) -> String {
    path_of(&[&["providers", provider], action].concat())
}

pub(crate) fn understood<T: DeserializeOwned>(answer: Value) -> Result<T, ApiError> {
    serde_json::from_value(answer)
        .map_err(|error| ApiError::Refused(format!("agentd gave an answer that Skydocked does not understand: {error}")))
}

fn login_in(answer: Value) -> Result<Option<Login>, ApiError> {
    Ok(understood::<LoginAnswer>(answer)?.login)
}

pub(crate) async fn accepted(answer: reqwest::Response) -> Result<reqwest::Response, ApiError> {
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

/// Linux sends the signal when the thread that starts the command ends, so a crash of the shell also ends the command.
#[cfg(target_os = "linux")]
pub(crate) fn end_with_this_thread(command: &mut Command) {
    // SAFETY: the closure makes one system call, and touches no memory or lock of the parent.
    unsafe { command.pre_exec(|| Ok(set_parent_process_death_signal(Some(Signal::TERM))?)) };
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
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

    #[test]
    #[cfg(target_os = "linux")]
    fn a_port_counts_only_when_this_user_alone_serves_it() {
        const HEADER: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode                              \n";
        let socket = |address: [u8; 4], port: u16, state: &str, user: u32, inode: u32| {
            let address = u32::from_ne_bytes(address);
            format!(
                "   0: {address:08X}:{port:04X} 00000000:0000 {state} 00000000:00000000 00:00000000 00000000 {user:5}        0 {inode} 1\n"
            )
        };
        let local = [127, 0, 0, 1];
        let mine = socket(local, 7717, "0A", 1000, 11);
        let served = |sockets: &[&str]| is_served_by(1000, 7717, &(HEADER.to_owned() + &sockets.concat()));

        for user in [0, 1000, 1001] {
            for state in ["0A", "01"] {
                let other = socket(local, 7717, state, user, 12);
                for pair in [[mine.as_str(), other.as_str()], [other.as_str(), mine.as_str()]] {
                    assert_eq!(served(&pair), user == 1000, "{pair:?}");
                }
                assert!(served(&[&socket(local, 7718, state, user, 12), &mine, &socket(local, 7717, "06", user, 0)]));
            }
        }

        assert!(!served(&[]));
        assert!(!served(&[&socket(local, 7717, "0A", 1001, 11)]));
        assert!(!served(&[&socket(local, 7717, "0A", 0, 11)]));
        assert!(!served(&[&socket([0; 4], 7717, "0A", 1000, 11)]), "agentd listens on 127.0.0.1 only");
        assert!(!served(&[&socket(local, 7717, "01", 1000, 11)]), "an old connection is not a listener");
        assert!(served(&[&mine]));
    }

    #[tokio::test]
    async fn a_picked_skill_goes_in_the_query_and_not_in_the_body() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let endpoint = Endpoint { local_port: Some(addr.port()), ..Endpoint::for_home(format!("http://{addr}"), "test".into()) };
        let (_link, linked) = watch::channel(Link::Connected(endpoint));
        let home = tempfile::tempdir().unwrap();
        let sessions = Sessions::open(home.path().join("sessions.json")).unwrap();
        sessions.set("pip", "s1").unwrap();
        let client = Client::new(linked, sessions);
        for (skill, reply, path) in [
            (Some("weekly-report"), None, "/v1/sessions/s1/messages?skill=weekly-report"),
            (None, None, "/v1/sessions/s1/messages"),
            (None, Some(""), "/v1/sessions/s1/messages?concurrent=1"),
            (Some("weekly-report"), Some("t17"), "/v1/sessions/s1/messages?skill=weekly-report&concurrent=1&replyTo=t17"),
        ] {
            let serve = async {
                let (mut socket, _) = server.accept().await.unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                assert_eq!(line, format!("POST {path} HTTP/1.1\r\n"));
                let mut length = 0;
                loop {
                    line.clear();
                    reader.read_line(&mut line).await.unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; length];
                tokio::io::AsyncReadExt::read_exact(&mut reader, &mut body).await.unwrap();
                assert!(serde_json::from_slice::<Value>(&body).unwrap().get("skill").is_none());
                socket.write_all(b"HTTP/1.1 202 Test\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}").await.unwrap();
            };
            let message = Message { turn_id: "t", text: "hi", selection: None, instructions: "", skill };
            let ((), sent) = tokio::join!(serve, client.post_message("pip", "Pip", &message, None, reply));
            sent.unwrap();
        }
    }

    #[tokio::test]
    async fn routine_batches_follow_current_capabilities_and_recover_after_a_disconnect() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let endpoint = Endpoint { local_port: Some(addr.port()), ..Endpoint::for_home(format!("http://{addr}"), "test".into()) };
        let (_link, linked) = watch::channel(Link::Connected(endpoint));
        let home = tempfile::tempdir().unwrap();
        let sessions = Sessions::open(home.path().join("sessions.json")).unwrap();
        sessions.set_routine("forgotten", "gone").unwrap();
        sessions.forget("gone").unwrap();
        sessions.set_routine("z", "pip").unwrap();
        let client = Client::new(linked, sessions);
        let routine = |id| json!({"id":id,"title":"t","prompt":"p","paused":true,"schedule":{"kind":"interval","everySeconds":60}});
        let all = json!({"routines":[routine("z"),routine("forgotten"),routine("deleted"),routine("a")]});
        let run = |id| {
            json!({
                "id": id, "routineId": id, "sessionId": id, "startedAt": "2030-01-01T10:05:00.000Z",
                "trigger": "manual", "outcome": "running", "reason": ""
            })
        };
        let batch = "/v1/routine-runs?routine=z&routine=deleted&routine=a";
        let list = "/v1/routines?capabilities=1";
        let mut capable = all.clone();
        capable["batchHistories"] = json!(true);
        let histories = json!({"histories":{"a":[run("a")],"z":[run("z")]}});
        let serve = async {
            for (path, status, body) in [
                (list, 200, capable.clone()),
                (batch, 200, histories.clone()),
                // A daemon without the capability must never receive a probe.
                (list, 200, all),
                ("/v1/routines/z/runs", 200, json!({"runs":[run("z")]})),
                ("/v1/routines/deleted/runs", 404, json!({})),
                ("/v1/routines/a/runs", 200, json!({"runs":[run("a")]})),
                (list, 200, capable.clone()),
                (batch, 404, json!({})),
                ("/v1/routines/z/runs", 200, json!({"runs":[run("z")]})),
                ("/v1/routines/deleted/runs", 404, json!({})),
                ("/v1/routines/a/runs", 200, json!({"runs":[run("a")]})),
                (list, 200, capable.clone()),
                (batch, 500, json!({})),
                (list, 200, capable.clone()),
                (batch, 0, json!(null)),
                (list, 200, capable),
                (batch, 200, histories),
            ] {
                let (mut socket, _) = server.accept().await.unwrap();
                let mut lines = BufReader::new(&mut socket).lines();
                assert_eq!(lines.next_line().await.unwrap().unwrap(), format!("GET {path} HTTP/1.1"));
                while !lines.next_line().await.unwrap().unwrap().is_empty() {}
                if status == 0 {
                    continue; // Close without a response.
                }
                let body = body.to_string();
                let reply = format!("HTTP/1.1 {status} Test\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len());
                socket.write_all(reply.as_bytes()).await.unwrap();
            }
        };
        let poll = async {
            let listing = client.routines().await.unwrap();
            assert_eq!(listing.routines.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["z", "a"]);
            assert_eq!(listing.runs.iter().map(|r| r.routine_id.as_str()).collect::<Vec<_>>(), ["z", "a"]);
            assert_eq!(listing.routines[0].bot_id.as_deref(), Some("pip"));
            assert_eq!(client.routines().await.unwrap(), listing);
            assert_eq!(client.routines().await.unwrap(), listing);
            assert!(matches!(client.routines().await, Err(ApiError::Refused(_))));
            assert!(matches!(client.routines().await, Err(ApiError::Unreachable(_))));
            assert_eq!(client.routines().await.unwrap(), listing);
        };
        timeout(ANSWER_WITHIN, async { tokio::join!(serve, poll) }).await.unwrap();
    }

    #[tokio::test]
    async fn startup_provider_check_waits_for_the_link_and_reports_a_real_failure() {
        let home = tempfile::tempdir().unwrap();
        let (link, linked) = watch::channel(Link::Connecting);
        let client = Client::new(linked, Sessions::open(home.path().join("sessions.json")).unwrap());
        let check = client.providers(false);
        tokio::pin!(check);
        assert!(timeout(Duration::from_millis(10), &mut check).await.is_err());
        link.send(Link::Unavailable("service exited".into())).unwrap();
        assert!(matches!(check.await, Err(ApiError::Unreachable(reason)) if reason == "service exited"));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn startup_allows_a_slow_first_launch_but_still_detects_a_stall() {
        let home = tempfile::tempdir().unwrap();
        let log = home.path().join("agentd.log");
        // Node waits on the supervisor's stdin pipe without ever publishing an endpoint.
        let mut daemon = Some(Launch::at("node.exe".into()).start(home.path(), &log).unwrap());
        for (age, expected_connecting) in [(45, true), (120, false)] {
            daemon.as_mut().unwrap().started = Instant::now() - Duration::from_secs(age);
            let (link, mut linked) = watch::channel(Link::Unavailable("initial".into()));
            let mut backoff = Backoff::new();
            tokio::select! {
                () = keep_link(home.path(), None, &log, &link, &mut daemon, &mut backoff) => unreachable!(),
                change = timeout(CHECK, linked.changed()) => change.unwrap().unwrap(),
            }
            assert_eq!(matches!(*linked.borrow(), Link::Connecting), expected_connecting);
        }
        daemon.unwrap().stop().await;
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
