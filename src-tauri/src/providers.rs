use serde::{Deserialize, Deserializer, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Cli {
    ClaudeCli,
    CodexCli,
    GrokCli,
    OpencodeCli,
}

impl Cli {
    pub(crate) fn login_path(self) -> &'static str {
        match self {
            Self::ClaudeCli => "/v1/providers/claude-cli/login",
            Self::CodexCli => "/v1/providers/codex-cli/login",
            Self::GrokCli => "/v1/providers/grok-cli/login",
            Self::OpencodeCli => "/v1/providers/opencode-cli/login",
        }
    }

    pub(crate) fn install_path(self) -> &'static str {
        match self {
            Self::ClaudeCli => "/v1/providers/claude-cli/install",
            Self::CodexCli => "/v1/providers/codex-cli/install",
            Self::GrokCli => "/v1/providers/grok-cli/install",
            Self::OpencodeCli => "/v1/providers/opencode-cli/install",
        }
    }
}

/// Every provider that agentd can run a turn on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Provider {
    ClaudeCli,
    CodexCli,
    GrokCli,
    OpencodeCli,
    Anthropic,
    Openai,
    Xai,
    Openrouter,
    Ollama,
    OpenaiCompatible,
    Gemini,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Effort {
    Low,
    Medium,
    High,
    ExtraHigh,
    Max,
}

/// agentd can drop a level that comes without its model, so the model is required.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub provider: Provider,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<Effort>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LoginMethod {
    Browser,
    Device,
}

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
pub struct Overview {
    configured: Configured,
    #[serde(default)]
    api: Vec<ApiProvider>,
    cli: Vec<CliStatus>,
    #[serde(rename = "privateHomeCli", skip_serializing_if = "Option::is_none")]
    private_home_cli: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    accounts: Option<Vec<Account>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    connected: Option<Vec<String>>,
    #[serde(rename = "setAside", default)]
    set_aside: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    provider: String,
    id: String,
    label: String,
    is_default: bool,
    #[serde(default)]
    is_new: bool,
    key: Option<KeyStatus>,
    login: Option<Login>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct AccountAnswer {
    id: String,
    login: Option<Login>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProvider {
    provider: String,
    key: Option<KeyStatus>,
    problem: Option<String>,
    #[serde(default)]
    models: Vec<Model>,
    models_problem: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    name: String,
    pub configured: bool,
    source: Option<String>,
    shadowed_by: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Configured {
    provider: String,
    model: Option<String>,
    effort: Option<Effort>,
    #[serde(rename = "isStock", default)]
    is_stock: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CliStatus {
    provider: Cli,
    name: String,
    path: Option<String>,
    version: Option<String>,
    signed_in: Option<bool>,
    #[serde(default)]
    works_signed_out: bool,
    models: Vec<Model>,
    problem: Option<String>,
    plan: Option<String>,
    #[serde(default)]
    uses_api_key: bool,
    #[serde(default)]
    methods: Vec<LoginMethod>,
    login: Option<Login>,
    install: Option<Installer>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Installer {
    command: String,
    run: Option<Install>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    id: String,
    name: String,
    efforts: Vec<Effort>,
    default_effort: Option<Effort>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum RunState {
    Pending,
    Completed,
    Failed,
    Cancelled,
    TimedOut,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    state: RunState,
    method: LoginMethod,
    #[serde(deserialize_with = "https_only")]
    url: Option<String>,
    code: Option<String>,
    accepts_code: bool,
    error: Option<String>,
    started_at: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Install {
    state: RunState,
    output: String,
    error: Option<String>,
    started_at: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct LocalGpu {
    name: String,
    memory: u64,
}

/// What Ollama can do on this computer, and how far its setup is.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAi {
    memory: u64,
    gpu: Option<LocalGpu>,
    server: String,
    plan: Option<String>,
    model: Option<String>,
    ready: Option<String>,
    is_slow: bool,
    download: Option<u64>,
    has_room: bool,
    run: Option<LocalAiRun>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiRun {
    state: String,
    step: String,
    model: Option<String>,
    received: u64,
    total: Option<u64>,
    #[serde(deserialize_with = "https_only")]
    sign_in_url: Option<String>,
    error: Option<String>,
    result: Option<String>,
    wait_seconds: Option<u64>,
}

#[derive(Deserialize)]
pub(crate) struct LoginAnswer {
    pub login: Option<Login>,
}

/// The app opens this link in the browser of the user, so a link that is not https never leaves the shell.
fn https_only<'de, D: Deserializer<'de>>(source: D) -> Result<Option<String>, D::Error> {
    let link = Option::<String>::deserialize(source)?;
    Ok(link.filter(|link| url::Url::parse(link).is_ok_and(|url| url.scheme() == "https")))
}

#[cfg(test)]
mod tests {
    use super::Overview;
    use serde_json::json;

    #[test]
    fn the_overview_keeps_which_accounts_exist() {
        let answer = json!({
            "configured": { "provider": "claude-cli", "model": null, "effort": null, "isStock": true },
            "api": [],
            "cli": [],
            "accounts": [{ "provider": "claude-cli", "id": "primary", "label": "Work", "isDefault": true, "isNew": true, "key": null, "login": null }],
            "connected": ["ollama"],
            "setAside": ["openai"],
        });
        let overview: Overview = serde_json::from_value(answer.clone()).unwrap();
        assert_eq!(serde_json::to_value(overview).unwrap(), answer);
    }

    #[test]
    fn an_older_agentd_does_not_say_who_is_connected() {
        let answer = json!({ "configured": { "provider": "fake", "model": null, "effort": null }, "cli": [] });
        let overview: Overview = serde_json::from_value(answer).unwrap();
        assert!(serde_json::to_value(overview).unwrap().get("connected").is_none());
    }
}
