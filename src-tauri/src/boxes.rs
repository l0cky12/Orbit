use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use crate::agentd::{ApiError, Client, path_of, understood};

const OVERVIEW_WITHIN: Duration = Duration::from_secs(20);
const CHECK_WITHIN: Duration = Duration::from_secs(60);
const CHANGE_WITHIN: Duration = Duration::from_secs(180);

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
pub struct BoxHost {
    name: String,
    address: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    platform: Option<Platform>,
    #[serde(skip_serializing_if = "Option::is_none")]
    settings: Option<HostSettings>,
    status: HostStatus,
    boxes: Vec<SkydockedBox>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Platform {
    Docker,
    Hv,
    Vb,
    Pve,
    Nas,
    Vs,
}

/// Every setting has its own field, so a secret that agentd put among them by mistake stays out of the WebView.
#[derive(Debug, Deserialize, Serialize)]
struct HostSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    storage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    template: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    network: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    node: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bridge: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    certificate: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "lowercase", rename_all_fields = "camelCase")]
enum HostStatus {
    Ready { engine: String, has_image: bool, phone_ready: bool },
    Error { kind: String, message: String },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkydockedBox {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    instance_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    conflict: Option<bool>,
    state: BoxState,
    #[serde(skip_serializing_if = "Option::is_none")]
    private_bot: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum BoxState {
    Starting,
    Running,
    Unhealthy,
    Stopped,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxConnection {
    desktop_url: String,
    phone: Option<Phone>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Phone {
    address: String,
    token: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Detection {
    platform: Platform,
    address: String,
    available: bool,
    detail: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Target {
    host: String,
    #[serde(rename = "box")]
    name: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ReviewedTarget {
    #[serde(flatten)]
    target: Target,
    #[serde(rename = "instanceId")]
    instance_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct Assignment {
    bot: String,
    target: Target,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    default_box: Option<Target>,
    assignments: Vec<Assignment>,
    private_boxes: Vec<Assignment>,
}

impl Placement {
    pub(crate) fn runs_locally(&self, bot: &str) -> bool {
        self.default_box.is_none() && !self.assignments.iter().any(|entry| entry.bot == bot)
    }
}

/// The connector in the network of the owner, when Home runs in the cloud.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxNetwork {
    connected: bool,
    ssh_key: String,
}

#[derive(Deserialize)]
struct Networked {
    network: Option<BoxNetwork>,
}

#[derive(Deserialize)]
struct Discovered {
    detected: Vec<Detection>,
}

#[derive(Deserialize)]
struct Placed {
    placement: Placement,
}

#[derive(Deserialize)]
struct Overview {
    hosts: Vec<BoxHost>,
}

#[derive(Deserialize)]
struct Checked {
    certificate: Option<String>,
}

#[derive(Deserialize)]
struct Connected {
    connection: BoxConnection,
}

/// agentd checks what the page sends and refuses a field it does not know, so `host` passes as it is.
impl Client {
    pub async fn box_hosts(&self) -> Result<Vec<BoxHost>, ApiError> {
        Ok(understood::<Overview>(self.call_within(OVERVIEW_WITHIN, Method::GET, "/v1/boxes", None).await?)?.hosts)
    }

    pub async fn box_network(&self) -> Result<Option<BoxNetwork>, ApiError> {
        Ok(understood::<Networked>(self.call_within(OVERVIEW_WITHIN, Method::GET, "/v1/boxes/network", None).await?)?.network)
    }

    pub async fn discover_box_hosts(&self) -> Result<Vec<Detection>, ApiError> {
        Ok(understood::<Discovered>(self.call_within(OVERVIEW_WITHIN, Method::GET, "/v1/boxes/discovery", None).await?)?.detected)
    }

    pub async fn box_placement(&self) -> Result<Placement, ApiError> {
        Ok(understood::<Placed>(self.call_within(OVERVIEW_WITHIN, Method::GET, "/v1/boxes/placement", None).await?)?.placement)
    }

    pub async fn set_default_box(&self, target: Option<ReviewedTarget>) -> Result<(), ApiError> {
        self.call_within(CHANGE_WITHIN, Method::PUT, "/v1/boxes/placement/default", Some(json!({ "target": target }))).await.map(drop)
    }

    pub async fn assign_box(&self, bot: &str, target: Option<ReviewedTarget>) -> Result<(), ApiError> {
        let path = path_of(&["boxes", "placement", "bots", bot]);
        self.call_within(CHANGE_WITHIN, Method::PUT, &path, Some(json!({ "target": target }))).await.map(drop)
    }

    /// Only `connect_box` hands out the token of a box, so none passes here whatever agentd answers.
    pub async fn connect_bot_screen(&self, bot: &str) -> Result<BoxConnection, ApiError> {
        let path = path_of(&["boxes", "placement", "bots", bot, "screen"]);
        let connection = local_desktop(self.call_within(CHANGE_WITHIN, Method::POST, &path, Some(json!({}))).await?)?;
        Ok(BoxConnection { phone: None, ..connection })
    }

    /// The fingerprint of a certificate that the user has to trust first, if there is one.
    pub async fn check_box_host(&self, host: Value) -> Result<Option<String>, ApiError> {
        Ok(understood::<Checked>(self.call_within(CHECK_WITHIN, Method::POST, "/v1/boxes/hosts/check", Some(host)).await?)?.certificate)
    }

    pub async fn attach_box_host(&self, host: Value) -> Result<(), ApiError> {
        self.call_within(CHECK_WITHIN, Method::POST, "/v1/boxes/hosts", Some(host)).await.map(drop)
    }

    pub async fn detach_box_host(&self, name: &str) -> Result<(), ApiError> {
        gone(self.call(Method::DELETE, &path_of(&["boxes", "hosts", name]), None).await)
    }

    pub async fn provision_box(&self, host: &str, name: &str, bot: Option<&str>, is_private: bool) -> Result<(), ApiError> {
        let path = path_of(&["boxes", "hosts", host, "provision"]);
        let body = json!({ "name": name, "bot": bot, "isPrivate": is_private });
        self.call_within(CHANGE_WITHIN, Method::POST, &path, Some(body)).await.map(drop)
    }

    pub async fn start_box(&self, host: &str, name: &str) -> Result<(), ApiError> {
        self.ask_box(host, name, "start").await.map(drop)
    }

    pub async fn stop_box(&self, host: &str, name: &str) -> Result<(), ApiError> {
        self.ask_box(host, name, "stop").await.map(drop)
    }

    pub async fn destroy_box(&self, host: &str, name: &str, instance_id: &str) -> Result<(), ApiError> {
        let path = path_of(&["boxes", "hosts", host, "boxes", name, "instances", instance_id]);
        self.call_within(CHANGE_WITHIN, Method::DELETE, &path, None).await.map(drop)
    }

    pub async fn connect_box(&self, host: &str, name: &str) -> Result<BoxConnection, ApiError> {
        local_desktop(self.ask_box(host, name, "connect").await?)
    }

    async fn ask_box(&self, host: &str, name: &str, action: &str) -> Result<Value, ApiError> {
        self.call_within(CHANGE_WITHIN, Method::POST, &path_of(&["boxes", "hosts", host, "boxes", name, action]), Some(json!({}))).await
    }
}

/// The desktop always opens through a port on this computer, so any other address in the answer is refused.
fn local_desktop(answer: Value) -> Result<BoxConnection, ApiError> {
    let Connected { connection } = understood(answer)?;
    let is_local = Url::parse(&connection.desktop_url).is_ok_and(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
    if is_local { Ok(connection) } else { Err(ApiError::Refused("the desktop of this box is not on this computer".to_owned())) }
}

fn gone(answer: Result<Value, ApiError>) -> Result<(), ApiError> {
    match answer {
        Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
        Err(error) => Err(error),
    }
}
