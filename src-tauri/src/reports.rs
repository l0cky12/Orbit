//! Sends a problem report to Skydocked's report service without a GitHub account, and asks it how far the report is.
//!
//! The service's origin is fixed when Skydocked is built. The webview never names a URL, and nothing here carries a secret.

use std::{env, ffi::OsString, fs, num::NonZeroU64, path::Path, time::Duration};

use reqwest::{Client, StatusCode, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

const ORIGIN: Option<&str> = match option_env!("SKYDOCKED_REPORT_ORIGIN") {
    None => option_env!("ORBIT_REPORT_ORIGIN"),
    named => named,
};
const REPORTS: &str = "/v1/reports";
const WITHIN: Duration = Duration::from_secs(35);
const LONGEST_ANSWER: usize = 4096;
const LONGEST_WORDS: usize = 4000;
const LONGEST_LOG: usize = 256 * 1024;
const LONGEST_NAME: usize = 80;

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    id: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    steps: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    log: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    diagnostics: Option<Diagnostics>,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Diagnostics {
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    package: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    platform: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    desktop: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    session: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    home: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    daemon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sandbox: Option<String>,
}

impl Diagnostics {
    fn is_valid(&self) -> bool {
        let one_of = |value: &Option<String>, known: &[&str]| value.as_deref().is_none_or(|value| known.contains(&value));
        self.version.as_deref().is_none_or(is_version)
            && self.system.as_deref().is_none_or(is_name)
            && self.desktop.as_deref().is_none_or(is_name)
            && self
                .provider
                .as_deref()
                .is_none_or(|kind| (1..=40).contains(&kind.len()) && kind.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'))
            && one_of(&self.package, &["appimage", "arch", "deb", "windows", "other"])
            && one_of(&self.platform, &["linux", "darwin", "win32"])
            && one_of(&self.session, &["wayland", "x11"])
            && one_of(&self.daemon, &["running", "stopped", "unknown"])
            && one_of(&self.config, &["readable", "missing", "invalid"])
            && one_of(&self.sandbox, &["works", "fails"])
    }
}

impl Report {
    fn is_valid(&self) -> bool {
        is_uuid_v4(&self.id)
            && are_words(&self.description)
            && self.steps.as_deref().is_none_or(are_words)
            && self.email.as_deref().is_none_or(|email| email.len() <= 254 && email.contains('@') && !email.contains(char::is_whitespace))
            && self.log.as_deref().is_none_or(|log| (1..=LONGEST_LOG).contains(&log.len()))
            && self.diagnostics.as_ref().is_none_or(Diagnostics::is_valid)
    }
}

fn are_words(text: &str) -> bool {
    !text.is_empty() && text.trim() == text && text.encode_utf16().count() <= LONGEST_WORDS
}

/// `1.2.3`, or `1.2.3-nightly.20261231.115`.
fn is_version(text: &str) -> bool {
    let (release, nightly) = text.split_once("-nightly.").map_or((text, None), |(release, nightly)| (release, Some(nightly)));
    let are_numbers = |text: &str, count: usize, longest: usize| {
        text.split('.').count() == count
            && text.split('.').all(|n| (1..=longest).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
    };
    are_numbers(release, 3, 5) && nightly.is_none_or(|stamp| are_numbers(stamp, 2, 8))
}

fn in_name(c: char) -> bool {
    c.is_alphanumeric() || " .,:;()/+-".contains(c)
}

fn is_name(text: &str) -> bool {
    (1..=LONGEST_NAME).contains(&text.chars().count()) && text.chars().all(in_name)
}

/// Another program chose this name, so only the characters that a report can have stay.
fn name(text: &str) -> Option<String> {
    let name: String = text.chars().filter(|c| in_name(*c)).take(LONGEST_NAME).collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

/// What the window knows about this copy of Skydocked without agentd. It also works in Skydocked Home.
#[derive(Debug, PartialEq, Serialize)]
pub struct Facts {
    version: String,
    package: &'static str,
    platform: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    desktop: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    session: Option<&'static str>,
    home: bool,
}

impl Facts {
    pub fn collect(version: String, home: bool, is_appimage: bool) -> Self {
        let linux = cfg!(target_os = "linux");
        Self {
            version,
            package: package(is_appimage, Path::new("/")),
            platform: match env::consts::OS {
                "windows" => "win32",
                "macos" => "darwin",
                _ => "linux",
            },
            system: fs::read_to_string("/etc/os-release").ok().as_deref().and_then(system_name),
            desktop: env::var("XDG_CURRENT_DESKTOP").ok().as_deref().and_then(name).filter(|_| linux),
            session: linux.then(|| session(env::var_os("WAYLAND_DISPLAY"), env::var_os("DISPLAY"))).flatten(),
            home,
        }
    }
}

/// The package manager that has Skydocked on its list. Both packages put the program in the same folder.
pub fn package(is_appimage: bool, root: &Path) -> &'static str {
    let lists = |folder: &str, is_ours: fn(&str) -> bool| {
        fs::read_dir(root.join(folder)).is_ok_and(|files| files.flatten().any(|file| file.file_name().to_str().is_some_and(is_ours)))
    };
    if cfg!(windows) {
        "windows"
    } else if is_appimage {
        "appimage"
    } else if lists("var/lib/dpkg/info", |file| file.starts_with("skydocked") && file.ends_with(".list")) {
        "deb"
    } else if lists("var/lib/pacman/local", |folder| folder.starts_with("skydocked-")) {
        "arch"
    } else {
        "other"
    }
}

pub fn system_name(os_release: &str) -> Option<String> {
    name(os_release.lines().find_map(|line| line.strip_prefix("PRETTY_NAME="))?.trim_matches(['"', '\'']))
}

fn session(wayland: Option<OsString>, x11: Option<OsString>) -> Option<&'static str> {
    let is_set = |display: Option<OsString>| display.is_some_and(|display| !display.is_empty());
    if is_set(wayland) { Some("wayland") } else { is_set(x11).then_some("x11") }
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

/// What the webview learns about a send. It never carries what the service or the network said.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Sent {
    Sent {
        number: u64,
    },
    Invalid,
    Sensitive,
    Throttled,
    /// The service cannot tell whether this report already made an issue.
    Uncertain,
    Unavailable,
    Offline,
}

/// How far the maintainers are with a report.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Progress {
    Received,
    Accepted,
    Fixed,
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

pub async fn status(id: &str) -> Progress {
    let Some(url) = endpoint(ORIGIN) else { return Progress::Unknown };
    progress(&client(), &url, id).await
}

/// Posts `report` to `url` as it came, once it has the shape the service accepts.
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

/// Asks for one report by the random id that only this device has. Any failure is unknown.
pub async fn progress(http: &Client, reports: &Url, id: &str) -> Progress {
    if !is_uuid_v4(id) {
        return Progress::Unknown;
    }
    let Ok(url) = Url::parse(&format!("{}/{id}", reports.as_str().trim_end_matches('/'))) else { return Progress::Unknown };
    match http.get(url).send().await {
        Ok(answer) if answer.status() == StatusCode::OK => body::<Status>(answer).await.map_or(Progress::Unknown, |status| status.progress),
        _ => Progress::Unknown,
    }
}

#[derive(Deserialize)]
struct Created {
    number: NonZeroU64,
}

#[derive(Deserialize)]
struct Status {
    progress: Progress,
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
