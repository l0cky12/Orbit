use serde::{Deserialize, Deserializer, Serialize};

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
    #[serde(deserialize_with = "provider_id")]
    pub provider: String,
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
    /// The coding agents that speak ACP. Missing from an older agentd.
    #[serde(skip_serializing_if = "Option::is_none")]
    agents: Option<Vec<CliStatus>>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    endpoint: Option<String>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    models: Option<Vec<Model>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProvider {
    provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    brand: Option<String>,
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
    provider: String,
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
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    agent: Option<AgentAbout>,
}

/// What agentd adds about a program that speaks ACP.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentAbout {
    brand: String,
    description: String,
    #[serde(deserialize_with = "https_only")]
    website: Option<String>,
    is_custom: bool,
    key_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    configuration: Option<AgentConfiguration>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentConfiguration {
    name: String,
    command: String,
    args: Vec<String>,
    disabled: bool,
    environment: std::collections::BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    directory: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    accent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key_variable: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct AgentResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    models: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    images: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct NewAgent {
    provider: String,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    rates: Option<TokenRates>,
}

#[derive(Debug, Deserialize, Serialize)]
struct TokenRates {
    input: f64,
    output: f64,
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

/// agentd knows which providers exist. The shell only keeps out what cannot be one, and the provider that exists for tests.
fn provider_id<'de, D: Deserializer<'de>>(source: D) -> Result<String, D::Error> {
    let id = String::deserialize(source)?;
    let is_valid =
        (1..=64).contains(&id.len()) && id != "fake" && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if is_valid { Ok(id) } else { Err(serde::de::Error::custom("this is not the ID of a provider")) }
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
