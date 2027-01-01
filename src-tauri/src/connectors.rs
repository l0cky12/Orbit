use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use url::{Host, Url};

use crate::agentd::{ApiError, Client, path_of, understood};

/// A sign-in asks several servers in turn, and a check of the command line tools runs each of them.
pub(crate) const SLOW_WITHIN: Duration = Duration::from_secs(60);

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorOverview {
    redirect_url: String,
    presets: Vec<Preset>,
    connectors: Vec<Connector>,
    #[serde(skip_serializing_if = "Option::is_none")]
    via_home: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preset {
    id: String,
    label: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    category: Option<String>,
    setup: String,
    setup_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    github_app: Option<bool>,
    fields: Vec<Field>,
    cli: Option<PresetCli>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Field {
    name: String,
    label: String,
    secret: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    options: Option<Vec<Choice>>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Choice {
    value: String,
    label: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct PresetCli {
    program: String,
    command: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    name: String,
    preset: Option<String>,
    enabled: bool,
    server: Server,
    status: Status,
    error: Option<String>,
    tool_count: Option<u32>,
    tools: Vec<Tool>,
    login: Option<SignIn>,
    health: Health,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Health {
    checked_at: Option<String>,
    latency_ms: Option<u64>,
    tool_errors: Vec<ToolError>,
}

#[derive(Debug, Deserialize, Serialize)]
struct ToolError {
    at: String,
    tool: String,
    message: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
enum Server {
    Stdio { command: String, args: Vec<String>, env: Vec<String>, secret_env: Vec<String> },
    Http { url: String, auth: Auth },
    Service { url: String, auth: Auth },
    Tailnet { accounts: Vec<TailnetAccount> },
}

#[derive(Debug, Deserialize, Serialize)]
struct TailnetAccount {
    id: String,
    login: String,
    tailnet: String,
    status: TailnetStatus,
    error: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum TailnetStatus {
    Off,
    SigningIn,
    Connecting,
    Connected,
    NeedsSignIn,
    NeedsApproval,
    Error,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
enum Auth {
    None,
    Token {
        #[serde(skip_serializing_if = "Option::is_none")]
        header: Option<String>,
        has_token: bool,
    },
    Oauth {
        has_client: bool,
        signed_in: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        account: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        installations: Option<Vec<GitHubInstallation>>,
    },
    Cli {
        program: String,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    Disabled,
    Connecting,
    Connected,
    NeedsSignIn,
    Error,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Tool {
    name: String,
    description: String,
    read_only: bool,
    safe: bool,
}

#[derive(Debug, Deserialize, Serialize)]
struct GitHubInstallation {
    owner: String,
    organization: bool,
    id: u64,
    selection: String,
}

impl ConnectorOverview {
    pub(crate) fn sign_in_url(&self, name: &str) -> Option<&str> {
        self.connectors.iter().find(|connector| connector.name == name)?.sign_in_url()
    }
}

impl Connector {
    pub(crate) fn sign_in_url(&self) -> Option<&str> {
        self.login.as_ref().filter(|login| matches!(login.state, SignInState::Pending))?.url.as_deref()
    }

    pub fn browser_sign_in_url(&self) -> Option<&str> {
        let login = self.login.as_ref()?;
        if !matches!(login.state, SignInState::Pending) {
            return None;
        }
        match self.preset.as_deref()? {
            "github" if matches!(login.phase, Some(GitHubPhase::Authorize)) => login.url.as_deref(),
            "github" => None,
            _ if matches!(self.server, Server::Http { auth: Auth::Oauth { has_client: false, .. }, .. }) => login.url.as_deref(),
            _ => None,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum GitHubPhase {
    Authorize,
    Install,
}

#[derive(Debug, Deserialize, Serialize)]
struct SignIn {
    state: SignInState,
    #[serde(skip_serializing_if = "Option::is_none")]
    phase: Option<GitHubPhase>,
    #[serde(deserialize_with = "sign_in_page")]
    url: Option<String>,
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attempt: Option<String>,
    #[serde(rename = "userCode", skip_serializing_if = "Option::is_none")]
    user_code: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum SignInState {
    Pending,
    Failed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum CliSignIn {
    Missing,
    SignedOut { error: String },
    Failed { error: String },
    Ready { account: String },
}

#[derive(Deserialize)]
struct Changed {
    connector: Connector,
}

#[derive(Deserialize)]
struct Inspected {
    login: CliSignIn,
}

/// The app opens this link in the browser of the user. A server on this computer may sign in without https.
pub(crate) fn sign_in_page<'de, D: Deserializer<'de>>(source: D) -> Result<Option<String>, D::Error> {
    let link = Option::<String>::deserialize(source)?;
    Ok(link.filter(|link| Url::parse(link).is_ok_and(|url| url.scheme() == "https" || (url.scheme() == "http" && is_local(&url)))))
}

fn is_local(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    }
}

/// agentd checks what the page sends and refuses a field it does not know, so `connector` and `change` pass as they are.
impl Client {
    pub async fn connectors(&self) -> Result<ConnectorOverview, ApiError> {
        understood(self.call(Method::GET, "/v1/connectors", None).await?)
    }

    pub async fn connector_cli_login(&self, program: &str) -> Result<CliSignIn, ApiError> {
        let answer = self.call_within(SLOW_WITHIN, Method::GET, &path_of(&["connectors", "cli", program]), None).await?;
        Ok(understood::<Inspected>(answer)?.login)
    }

    pub async fn add_connector(&self, connector: Value) -> Result<Connector, ApiError> {
        changed(self.call(Method::POST, "/v1/connectors", Some(connector)).await?)
    }

    pub async fn update_connector(&self, name: &str, change: Value) -> Result<Connector, ApiError> {
        changed(self.call(Method::PATCH, &path_of(&["connectors", name]), Some(change)).await?)
    }

    pub async fn remove_connector(&self, name: &str) -> Result<(), ApiError> {
        match self.call(Method::DELETE, &path_of(&["connectors", name]), None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub async fn reconnect_connector(&self, name: &str) -> Result<Connector, ApiError> {
        changed(self.call(Method::POST, &path_of(&["connectors", name, "reconnect"]), Some(json!({}))).await?)
    }

    pub async fn check_connector(&self, name: &str) -> Result<Connector, ApiError> {
        changed(self.call_within(SLOW_WITHIN, Method::POST, &path_of(&["connectors", name, "check"]), Some(json!({}))).await?)
    }

    pub async fn start_connector_login(
        &self,
        name: &str,
        attempt: Option<&str>,
        account: Option<&str>,
        callback_port: Option<u16>,
    ) -> Result<Connector, ApiError> {
        let path = match account {
            Some(id) => path_of(&["connectors", name, "accounts", id, "login"]),
            None => path_of(&["connectors", name, "login"]),
        };
        // Only Tailscale has accounts, and it does not come back to this computer.
        let callback_port = callback_port.filter(|_| account.is_none());
        changed(self.start_sign_in(&path, attempt_body(attempt), callback_port).await?)
    }

    pub async fn remove_connector_account(&self, name: &str, account: &str) -> Result<Connector, ApiError> {
        changed(self.call(Method::DELETE, &path_of(&["connectors", name, "accounts", account]), None).await?)
    }

    pub async fn finish_connector_login(&self, name: &str, callback_url: &str) -> Result<Connector, ApiError> {
        let body = json!({ "callbackUrl": callback_url });
        changed(self.call_within(SLOW_WITHIN, Method::POST, &path_of(&["connectors", name, "login", "code"]), Some(body)).await?)
    }

    pub async fn cancel_connector_login(&self, name: &str, attempt: Option<&str>) -> Result<Connector, ApiError> {
        changed(self.call(Method::POST, &path_of(&["connectors", name, "login", "cancel"]), Some(attempt_body(attempt))).await?)
    }

    /// An older Home does not know `callbackPort`. Without it, Home names its own port.
    pub(crate) async fn start_sign_in(&self, path: &str, mut body: Value, callback_port: Option<u16>) -> Result<Value, ApiError> {
        let plain = body.clone();
        if let Some(port) = callback_port {
            body["callbackPort"] = json!(port);
        }
        match self.call_within(SLOW_WITHIN, Method::POST, path, Some(body)).await {
            Err(ApiError::Refused(reason)) if callback_port.is_some() && reason.contains("callbackPort") => {
                self.call_within(SLOW_WITHIN, Method::POST, path, Some(plain)).await
            }
            answer => answer,
        }
    }
}

fn attempt_body(attempt: Option<&str>) -> Value {
    attempt.map_or_else(|| json!({}), |id| json!({ "attempt": id }))
}

fn changed(answer: Value) -> Result<Connector, ApiError> {
    Ok(understood::<Changed>(answer)?.connector)
}
