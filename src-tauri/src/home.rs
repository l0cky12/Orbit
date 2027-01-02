use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};

#[cfg(windows)]
use base64::{Engine as _, prelude::BASE64_STANDARD};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{sync::watch, time::sleep};
use url::Url;

use crate::{
    agentd::{self, ApiError, Client, Endpoint, Launch, Link, http_client},
    providers::Selection,
    store::{Documents, Sessions, replace_file},
};

mod sync;
pub use sync::{History, Snapshot};

const ANSWER_WITHIN: Duration = Duration::from_secs(10);
const MOVE_WITHIN: Duration = Duration::from_secs(180);
const CHANGED: &str = "Your bots changed on another device. Reload the saved version before trying again.";
const RETRY_MOVE: &str = "Skydocked could not confirm the move. Sign in again and choose to move your data again.";
const BAD_SERVER: &str = "Enter the HTTPS address of Skydocked Cloud without a path.";

#[derive(Deserialize, Serialize)]
pub struct Account {
    id: String,
    email: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewedMessage {
    position: String,
    revision: String,
}

#[derive(Deserialize, Serialize)]
struct Device {
    account: Account,
    token: String,
}

#[derive(Deserialize, Serialize)]
enum Target {
    Local,
    Home { server: String, device: Device },
}

#[derive(Deserialize, Serialize)]
struct Saved {
    generation: u64,
    target: Target,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Status<'a> {
    Local {
        #[serde(rename = "cloudUrl", skip_serializing_if = "Option::is_none")]
        cloud_url: Option<&'a str>,
    },
    Home {
        server: &'a str,
        account: &'a Account,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileBot {
    id: String,
    name: String,
    instructions: String,
    selection: Option<Selection>,
    profile: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    revision: u64,
    bots: Vec<ProfileBot>,
    by_bot: BTreeMap<String, String>,
    bot_by_routine: BTreeMap<String, String>,
}

/// A connection keeps the target that it opened with. `Accounts` opens another one after a sign-in or a sign-out.
pub struct Connection {
    file: PathBuf,
    enrollment: tokio::sync::Mutex<()>,
    saved: Saved,
    cloud_url: Option<String>,
    link: watch::Sender<Link>,
    pub client: Arc<Client>,
    pub documents: Documents,
    pub data: PathBuf,
    pub local_daemon: Option<PathBuf>,
}

fn cloud_url(daemon: &Path) -> Option<String> {
    let config: Value = serde_json::from_slice(&fs::read(daemon.join("config.json")).ok()?).ok()?;
    origin(config["cloudUrl"].as_str()?).ok()
}

async fn login_error(response: reqwest::Response) -> &'static str {
    let status = response.status().as_u16();
    let body = response.json::<Value>().await.unwrap_or_default();
    match body["error"].as_str() {
        Some("no_plan") => "Choose a plan in Skydocked Cloud before you sign in to Home.",
        Some("quota_reached") => "Your plan has no free boxes. Skydocked Home needs one box. Check your plan in Skydocked Cloud.",
        Some("payment_due") => "Update your payment details in Skydocked Cloud before you set up Home.",
        Some("box_suspended") => "Your plan no longer covers this workspace. Skydocked Cloud has kept your files.",
        Some("home_starting") => "Skydocked Cloud is starting your workspace. Try signing in again in a minute.",
        Some("home_failed" | "home_unavailable") => "Skydocked Cloud could not start your workspace. Try again in a minute.",
        _ if status == 401 => "Check your Skydocked Cloud email and password.",
        _ if status == 429 => "Too many sign-in attempts. Wait a few minutes and try again.",
        _ => "Skydocked Cloud could not sign you in. Check the address and try again.",
    }
}

fn origin(address: &str) -> Result<String, &'static str> {
    let address = address.trim();
    let (_, authority) = address.strip_suffix('/').unwrap_or(address).split_once("://").ok_or(BAD_SERVER)?;
    if authority.contains(['/', '\\', '@', '?', '#']) || address.chars().any(char::is_control) {
        return Err(BAD_SERVER);
    }
    let url = Url::parse(address).map_err(|_| BAD_SERVER)?;
    if url.scheme() == "https" && url.has_host() && url.path() == "/" && url.query().is_none() && url.fragment().is_none() {
        return Ok(url.origin().ascii_serialization());
    }
    if cfg!(debug_assertions)
        && url.scheme() == "http"
        && let Some(port) = authority.strip_prefix("127.0.0.1:").and_then(|value| value.parse::<u16>().ok())
        && port != 0
    {
        return Ok(format!("http://127.0.0.1:{port}"));
    }
    Err(BAD_SERVER)
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder.recursive(true).create(path)
}

#[cfg(windows)]
fn protect_settings(bytes: &[u8], encrypt: bool) -> io::Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData},
    };

    let size = bytes.len().try_into().map_err(|_| io::Error::other("Skydocked Home settings are too large."))?;
    let input = CRYPT_INTEGER_BLOB { cbData: size, pbData: bytes.as_ptr().cast_mut() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let ok = if encrypt {
            CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        };
        if ok == 0 {
            return Err(io::Error::other(format!(
                "Windows could not access Skydocked Home settings for this user: {}",
                io::Error::last_os_error()
            )));
        }
        if output.pbData.is_null() {
            return Err(io::Error::other("Empty Skydocked Home settings."));
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}

fn write_selection(path: &Path, saved: &Saved) -> io::Result<()> {
    write_settings(path, &serde_json::to_string(saved)?)
}

pub(crate) fn write_settings(path: &Path, text: &str) -> io::Result<()> {
    #[cfg(windows)]
    let text = &BASE64_STANDARD.encode(protect_settings(text.as_bytes(), true)?);
    replace_file(path, text)
}

fn read_private<T: serde::de::DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    let metadata = match path.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    if !metadata.is_file() {
        return Err(io::Error::other("Skydocked Home settings must be a regular file."));
    }
    #[cfg(unix)]
    if metadata.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::other("Skydocked Home settings must be a private file."));
    }
    let bytes = fs::read(path)?;
    #[cfg(windows)]
    let bytes = protect_settings(&BASE64_STANDARD.decode(bytes).map_err(|_| io::Error::other("Invalid Skydocked Home settings."))?, false)?;
    serde_json::from_slice(&bytes).map(Some).map_err(|_| io::Error::other("Skydocked could not read the Home settings."))
}

fn read_selection(path: &Path) -> io::Result<Saved> {
    let saved: Saved = read_private(path)?.unwrap_or(Saved { generation: 0, target: Target::Local });
    if let Target::Home { server, device } = &saved.target
        && (origin(server).as_ref().ok() != Some(server) || !device.valid())
    {
        return Err(io::Error::other("Skydocked Home settings are invalid."));
    }
    Ok(saved)
}

impl Device {
    fn valid(&self) -> bool {
        !self.account.id.trim().is_empty()
            && !self.account.email.trim().is_empty()
            && !self.token.is_empty()
            && self.token.bytes().all(|byte| byte.is_ascii_graphic())
    }

    fn endpoint(&self, server: &str) -> Endpoint {
        Endpoint::for_home(server.to_owned(), self.token.clone())
    }

    async fn revoke(&self, server: &str) {
        if let Ok(request) = self.endpoint(server).request(&http_client(), Method::DELETE, "/v1/home/session") {
            let _ = request.timeout(Duration::from_secs(3)).send().await;
        }
    }
}

/// Settings for a daemon that can run beside another one. A daemon that has settings keeps them.
fn choose_free_port(daemon: &Path, cloud_url: Option<&str>) -> io::Result<()> {
    create_private_dir(daemon)?;
    let config = daemon.join("config.json");
    if config.try_exists()? {
        return Ok(());
    }
    let mut settings = json!({"port":0});
    if let Some(url) = cloud_url {
        settings["cloudUrl"] = json!(url);
    }
    replace_file(&config, &settings.to_string())
}

impl Connection {
    pub fn open(root: PathBuf, local: PathBuf) -> io::Result<Self> {
        let file = root.join("home.json");
        let saved = read_selection(&file)?;
        let configured = cloud_url(&local);
        let (data, local_daemon) = match &saved.target {
            Target::Local if saved.generation == 0 => {
                if crate::NIGHTLY {
                    choose_free_port(&local, configured.as_deref())?;
                }
                (root, Some(local))
            }
            Target::Local => {
                // A successful move froze the old daemon and its matching desktop history.
                let data = root.join(format!("local-{}", saved.generation));
                let daemon = data.join("agentd");
                choose_free_port(&daemon, configured.as_deref())?;
                (data, Some(daemon))
            }
            Target::Home { server, device } => {
                let digest = Sha256::digest(format!("{server}\0{}", device.account.id));
                let key: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
                let data = root.join("homes").join(key);
                create_private_dir(&data)?;
                (data, None)
            }
        };
        let documents = Documents::open(data.join("documents"))?;
        let sessions = if local_daemon.is_some() { Sessions::open(data.join("sessions.json"))? } else { Sessions::home() };
        let (link, linked) = watch::channel(Link::Connecting);
        let client = Arc::new(Client::new(linked, sessions));
        let cloud_url = local_daemon.as_deref().and_then(cloud_url).or(configured);
        Ok(Self { file, enrollment: tokio::sync::Mutex::new(()), saved, cloud_url, link, client, documents, data, local_daemon })
    }

    pub fn status(&self) -> Status<'_> {
        match &self.saved.target {
            Target::Local => Status::Local { cloud_url: self.cloud_url.as_deref() },
            Target::Home { server, device } => Status::Home { server, account: &device.account },
        }
    }

    /// agentd and the desktop app share a folder, so that one report has both. In Skydocked Home there is no agentd here.
    pub fn logs(&self) -> PathBuf {
        self.local_daemon.as_ref().unwrap_or(&self.data).join("logs")
    }

    pub async fn supervise(self: Arc<Self>, launch: Option<Launch>, mut quit: watch::Receiver<bool>) {
        match &self.saved.target {
            Target::Local => {
                let home = self.local_daemon.clone().expect("local mode has an agentd directory");
                agentd::supervise(home, launch, self.data.join("agentd.log"), self.link.clone(), quit).await;
            }
            Target::Home { server, device } => {
                let endpoint = device.endpoint(server);
                tokio::select! {
                    _ = quit.wait_for(|quit| *quit) => {}
                    () = self.watch_account(endpoint.clone(), &device.account.id) => {}
                    () = async {
                        #[cfg(unix)]
                        {
                            // Start routing only after account verification. Drop active routes if the link changes.
                            let mut link = self.client.link();
                            loop {
                                if link.wait_for(|state| matches!(state, Link::Connected(_))).await.is_err() {
                                    break;
                                }
                                tokio::select! {
                                    () = crate::home_route::serve(endpoint.clone()) => break,
                                    _ = link.changed() => {}
                                }
                            }
                        }
                        #[cfg(windows)]
                        std::future::pending::<()>().await;
                    } => {}
                }
            }
        }
    }

    async fn watch_account(&self, endpoint: Endpoint, id: &str) {
        #[derive(Deserialize)]
        struct Identity {
            account: Account,
        }
        let http = http_client();
        loop {
            let check = async {
                let request = endpoint.request(&http, Method::GET, "/v1/home/account").map_err(ApiError::Unreachable)?;
                let response = request.timeout(ANSWER_WITHIN).send().await?;
                if response.status() == reqwest::StatusCode::UNAUTHORIZED {
                    return Err(ApiError::Refused("Sign out of Skydocked Home and sign in again.".into()));
                }
                if !response.status().is_success() || response.json::<Identity>().await?.account.id != id {
                    return Err(ApiError::Refused("Skydocked Home could not verify this account.".into()));
                }
                Ok(())
            };
            let next = match check.await {
                Ok(()) => Link::Connected(endpoint.clone()),
                Err(error) => Link::Unavailable(error.into_message()),
            };
            let seconds = if matches!(next, Link::Connected(_)) { 15 } else { 3 };
            self.link.send_if_modified(|current| {
                if *current == next {
                    return false;
                }
                *current = next;
                true
            });
            sleep(Duration::from_secs(seconds)).await;
        }
    }

    pub async fn move_follow_ups(&self, cancel: Option<ReviewedMessage>) -> Result<Value, String> {
        let _guard = self.client.opening.lock().await;
        if self.local_daemon.is_none()
            || !matches!(self.saved.target, Target::Local)
            || !matches!(read_selection(&self.file).map_err(|error| error.to_string())?.target, Target::Local)
        {
            return Err("Queued messages for a move are available only on the local installation.".into());
        }
        self.client.wait_for_start().await?;
        let (method, path, body) = match cancel {
            Some(target) => (Method::POST, "/v1/home/move/follow-ups/cancel", Some(json!(target))),
            None => (Method::GET, "/v1/home/move/follow-ups", None),
        };
        self.client.call(method, path, body).await.map_err(ApiError::into_message)
    }

    async fn authenticate(
        &self,
        server: &str,
        email: &str,
        password: &str,
        moving: bool,
        sync_only: bool,
    ) -> Result<(String, Device), String> {
        if self.sync_device()?.is_some()
            || self.local_daemon.is_none()
            || !matches!(read_selection(&self.file).map_err(|e| e.to_string())?.target, Target::Local)
        {
            return Err("Sign out of Skydocked Home before signing in again.".into());
        }
        let server = origin(server)?;
        if self.cloud_url.as_ref().is_some_and(|configured| *configured != server) {
            return Err("Sign in at the Skydocked Cloud address configured on this device.".into());
        }
        if moving {
            self.client.wait_for_start().await?;
        }
        let credentials = json!({ "email": email.trim(), "password": password });
        // Older servers ignore new login fields and would issue a workspace token.
        let path = if sync_only { "/v1/home/sync/login" } else { "/v1/home/login" };
        let response = http_client()
            .post(format!("{server}{path}"))
            .timeout(ANSWER_WITHIN)
            .json(&credentials)
            .send()
            .await
            .map_err(|_| "Skydocked could not reach Skydocked Cloud. Check your connection and try again.")?;
        if !response.status().is_success() {
            if sync_only && matches!(response.status().as_u16(), 401 | 404) {
                return Err("Check your email and password and that this Home supports settings sync.".into());
            }
            return Err(login_error(response).await.into());
        }
        let device =
            response.json::<Device>().await.ok().filter(Device::valid).ok_or("Skydocked Home returned an invalid sign-in response.")?;
        if sync_only && !device.token.starts_with("os_") {
            return Err("Update Skydocked Home to enable settings sync.".into());
        }
        Ok((server, device))
    }

    pub async fn login(&self, server: &str, email: &str, password: &str) -> Result<(), String> {
        let _guard = self.enrollment.lock().await;
        let (server, device) = self.authenticate(server, email, password, false, true).await?;
        self.save_sync_device(server, device).await
    }

    pub async fn login_remote(
        &self,
        server: &str,
        email: &str,
        password: &str,
        move_data: bool,
        mut bots: Vec<ProfileBot>,
    ) -> Result<(), String> {
        let _enrollment = self.enrollment.lock().await;
        let _guard = self.client.opening.lock().await;
        let (server, device) = self.authenticate(server, email, password, move_data, false).await?;
        if move_data {
            for bot in &mut bots {
                bot.session_id = self.client.sessions.get(&bot.id);
            }
            let mut body = self.client.sessions.move_snapshot();
            body["server"] = json!(server);
            body["token"] = json!(device.token);
            body["accountId"] = json!(device.account.id);
            body["bots"] = json!(bots);
            let result = self.client.call_within(MOVE_WITHIN, Method::POST, "/v1/home/move", Some(body)).await;
            if !matches!(result, Ok(ref answer) if answer["ok"] == true) {
                device.revoke(&server).await;
                return Err(match result {
                    Err(ApiError::Busy(message) | ApiError::Refused(message)) => message,
                    _ => RETRY_MOVE.into(),
                });
            }
        } else {
            self.pause_follow_ups().await;
        }
        let generation = self.saved.generation + u64::from(move_data);
        let next = Saved { generation, target: Target::Home { server, device } };
        if let Err(error) = write_selection(&self.file, &next) {
            if let Target::Home { server, device } = &next.target {
                device.revoke(server).await;
            }
            return Err(if move_data { RETRY_MOVE.into() } else { format!("Skydocked could not save the account. {error}") });
        }
        Ok(())
    }

    pub async fn logout(&self) -> Result<(), String> {
        let Target::Home { server, device } = &self.saved.target else { return Err("This device is already signed out.".into()) };
        let local = Saved { generation: self.saved.generation, target: Target::Local };
        write_selection(&self.file, &local).map_err(|error| error.to_string())?;
        device.revoke(server).await;
        Ok(())
    }

    async fn pause_follow_ups(&self) {
        let _ = self.client.call(Method::POST, "/v1/sessions/follow-ups/pause", None).await;
    }
}

impl Client {
    async fn read_home(&self, path: &str) -> Result<Value, String> {
        if !self.sessions.is_home() {
            return Err("Sign in to Skydocked Home first.".into());
        }
        self.wait_for_start().await?;
        self.call(Method::GET, path, None).await.map_err(ApiError::into_message)
    }

    pub(crate) async fn read_profile(&self) -> Result<Profile, String> {
        Profile::parse(self.read_home("/v1/home/profile").await?)
    }

    pub async fn home_revision(&self) -> Result<u64, String> {
        self.read_home("/v1/home/revision").await?["revision"].as_u64().ok_or_else(|| "Skydocked Home returned an invalid revision.".into())
    }

    pub async fn home_profile(&self) -> Result<Profile, String> {
        let _guard = self.opening.lock().await;
        let profile = self.read_profile().await?;
        profile.install(self);
        Ok(profile)
    }

    pub async fn save_home_profile(&self, revision: u64, mut bots: Vec<ProfileBot>) -> Result<Profile, String> {
        let _guard = self.opening.lock().await;
        if !self.sessions.is_home() || self.sessions.revision() != Some(revision) {
            return Err(CHANGED.into());
        }
        for bot in &mut bots {
            bot.session_id = self.sessions.get(&bot.id);
        }
        let body = json!({ "revision": revision, "bots": bots });
        let answer = self.call(Method::PUT, "/v1/home/profile", Some(body)).await.map_err(|error| match error {
            ApiError::Busy(_) => CHANGED.to_owned(),
            other => other.into_message(),
        })?;
        let profile = Profile::parse(answer)?;
        profile.install(self);
        Ok(profile)
    }
}

impl Profile {
    fn parse(answer: Value) -> Result<Self, String> {
        let invalid = "Skydocked Home returned an invalid profile.";
        let profile: Self = serde_json::from_value(answer).map_err(|_| invalid)?;
        let mut sessions = BTreeSet::new();
        for bot in &profile.bots {
            let session = profile.by_bot.get(&bot.id).ok_or(invalid)?;
            if bot.id.is_empty()
                || !agentd::valid_session(session)
                || !sessions.insert(session)
                || bot.session_id.as_ref().is_some_and(|id| id != session)
            {
                return Err(invalid.into());
            }
        }
        if sessions.len() != profile.by_bot.len() {
            return Err(invalid.into());
        }
        Ok(profile)
    }

    fn install(&self, client: &Client) {
        client.sessions.install(self.revision, self.by_bot.clone(), self.bot_by_routine.clone());
    }
}
