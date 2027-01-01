//! Sends a bug report to Skydocked's report worker without a GitHub account, and reads the public status of the issue it made.
//!
//! The worker's origin is fixed when Skydocked is built. The webview never names a URL, and nothing here carries a secret.

use std::{num::NonZeroU64, time::Duration};

use reqwest::{Client, StatusCode, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

const ORIGIN: Option<&str> = match option_env!("SKYDOCKED_REPORT_ORIGIN") {
    None => option_env!("ORBIT_REPORT_ORIGIN"),
    named => named,
};
const REPORTS: &str = "/v1/reports";
const GITHUB: &str = "https://api.github.com";
const ISSUES: &str = "repos/l0cky12/Skydocked/issues";
const WITHIN: Duration = Duration::from_secs(35);
const LONGEST_ANSWER: usize = 256 * 1024;
const LONGEST_DESCRIPTION: usize = 4000;

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    id: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    diagnostics: Option<Diagnostics>,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Diagnostics {
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    node: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    platform: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    arch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    daemon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sandbox: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    errors: Option<u32>,
}

impl Diagnostics {
    fn is_valid(&self) -> bool {
        let version = |text: &str| {
            let mut parts = text.split('.');
            (0..3).all(|_| parts.next().is_some_and(|n| (1..=5).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit())))
                && parts.next().is_none()
        };
        self.version.as_deref().is_none_or(version)
            && self.node.as_deref().is_none_or(version)
            && matches!(self.platform.as_deref(), None | Some("linux" | "darwin" | "win32"))
            && matches!(self.arch.as_deref(), None | Some("x64" | "arm64" | "arm" | "ia32"))
            && matches!(self.daemon.as_deref(), None | Some("running" | "stopped" | "unknown"))
            && matches!(self.config.as_deref(), None | Some("readable" | "missing" | "invalid"))
            && self.errors.is_none_or(|errors| errors <= 100)
    }
}

impl Report {
    fn is_valid(&self) -> bool {
        let description = &self.description;
        is_uuid_v4(&self.id)
            && self.diagnostics.as_ref().is_none_or(Diagnostics::is_valid)
            && !description.is_empty()
            && description.trim() == description
            && description.encode_utf16().count() <= LONGEST_DESCRIPTION
    }
}

fn is_uuid_v4(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => *byte == b'-',
            14 => *byte == b'4',
            19 => matches!(byte.to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b'),
            _ => byte.is_ascii_hexdigit(),
        })
}

/// What the webview learns about a send. It never carries what the worker or the network said.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Sent {
    Sent {
        number: u64,
    },
    Invalid,
    Sensitive,
    Throttled,
    /// The worker cannot tell whether this report already made an issue.
    Uncertain,
    Unavailable,
    Offline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum IssueStatus {
    Open,
    Closed,
    Unknown,
}

/// A client that follows no redirect, so an answer can only come from the address Skydocked asked.
pub fn client() -> Client {
    Client::builder()
        .redirect(Policy::none())
        .timeout(WITHIN)
        .user_agent(concat!("Skydocked/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("the HTTP client has a fixed, valid setup")
}

/// Only the build can choose the HTTPS host. The reporting path is fixed.
pub fn endpoint(origin: Option<&str>) -> Option<Url> {
    let origin = Url::parse(origin?).ok()?;
    let is_origin = origin.scheme() == "https"
        && origin.host().is_some()
        && origin.username().is_empty()
        && origin.password().is_none()
        && origin.path() == "/"
        && origin.query().is_none()
        && origin.fragment().is_none();
    if !is_origin {
        return None;
    }
    origin.join(REPORTS).ok()
}

pub fn is_enabled() -> bool {
    endpoint(ORIGIN).is_some()
}

pub async fn submit(report: Value) -> Sent {
    let Some(url) = endpoint(ORIGIN) else { return Sent::Unavailable };
    send(&client(), &url, report).await
}

pub async fn status(number: u64) -> IssueStatus {
    let base = GITHUB.parse().expect("the GitHub address is a URL");
    issue_status(&client(), &base, number).await
}

/// Posts `report` to `url` as it came, once it has the shape the worker accepts.
pub async fn send(http: &Client, url: &Url, report: Value) -> Sent {
    let report = match serde_json::from_value::<Report>(report) {
        Ok(report) if report.is_valid() => report,
        _ => return Sent::Invalid,
    };
    let answer = match http.post(url.clone()).json(&report).send().await {
        Ok(answer) => answer,
        Err(error) if error.is_connect() => return Sent::Offline,
        Err(_) => return Sent::Uncertain,
    };
    match answer.status() {
        StatusCode::OK | StatusCode::CREATED => match body::<Created>(answer).await {
            Some(created) => Sent::Sent { number: created.number.get() },
            None => Sent::Uncertain,
        },
        StatusCode::BAD_REQUEST => Sent::Invalid,
        StatusCode::UNPROCESSABLE_ENTITY => Sent::Sensitive,
        StatusCode::TOO_MANY_REQUESTS => Sent::Throttled,
        StatusCode::CONFLICT => Sent::Uncertain,
        _ => Sent::Unavailable,
    }
}

/// Reads one public issue without a login. A pull request, a missing issue and any failure are all unknown.
pub async fn issue_status(http: &Client, base: &Url, number: u64) -> IssueStatus {
    if number == 0 {
        return IssueStatus::Unknown;
    }
    let Ok(url) = Url::parse(&format!("{}/{ISSUES}/{number}", base.as_str().trim_end_matches('/'))) else { return IssueStatus::Unknown };
    let Ok(answer) = http.get(url).header("Accept", "application/vnd.github+json").send().await else { return IssueStatus::Unknown };
    if answer.status() != StatusCode::OK {
        return IssueStatus::Unknown;
    }
    match body::<Issue>(answer).await {
        Some(Issue { pull_request: None, state: Some(state) }) if state == "open" => IssueStatus::Open,
        Some(Issue { pull_request: None, state: Some(state) }) if state == "closed" => IssueStatus::Closed,
        _ => IssueStatus::Unknown,
    }
}

#[derive(Deserialize)]
struct Created {
    number: NonZeroU64,
}

#[derive(Deserialize)]
struct Issue {
    state: Option<String>,
    pull_request: Option<Value>,
}

async fn body<T: for<'de> Deserialize<'de>>(mut answer: reqwest::Response) -> Option<T> {
    let mut bytes = Vec::new();
    while let Some(part) = answer.chunk().await.ok()? {
        if part.len() > LONGEST_ANSWER - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&part);
    }
    serde_json::from_slice(&bytes).ok()
}
