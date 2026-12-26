use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use crate::agentd::{ApiError, Client, path_of, understood};

const OVERVIEW_WITHIN: Duration = Duration::from_secs(20);
const CHANGE_WITHIN: Duration = Duration::from_secs(180);

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
pub struct BoxHost {
    name: String,
    address: String,
    status: HostStatus,
    boxes: Vec<OrbitBox>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "lowercase", rename_all_fields = "camelCase")]
enum HostStatus {
    Ready { engine: String, has_image: bool, phone_ready: bool },
    Error { kind: String, message: String },
}

#[derive(Debug, Deserialize, Serialize)]
struct OrbitBox {
    name: String,
    state: BoxState,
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

#[derive(Deserialize)]
struct Overview {
    hosts: Vec<BoxHost>,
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

    pub async fn attach_box_host(&self, host: Value) -> Result<(), ApiError> {
        self.call_within(OVERVIEW_WITHIN, Method::POST, "/v1/boxes/hosts", Some(host)).await.map(drop)
    }

    pub async fn detach_box_host(&self, name: &str) -> Result<(), ApiError> {
        gone(self.call(Method::DELETE, &path_of(&["boxes", "hosts", name]), None).await)
    }

    pub async fn create_box(&self, host: &str, name: &str) -> Result<(), ApiError> {
        let path = path_of(&["boxes", "hosts", host, "boxes"]);
        self.call_within(CHANGE_WITHIN, Method::POST, &path, Some(json!({ "name": name }))).await.map(drop)
    }

    pub async fn start_box(&self, host: &str, name: &str) -> Result<(), ApiError> {
        self.ask_box(host, name, "start").await.map(drop)
    }

    pub async fn stop_box(&self, host: &str, name: &str) -> Result<(), ApiError> {
        self.ask_box(host, name, "stop").await.map(drop)
    }

    pub async fn destroy_box(&self, host: &str, name: &str) -> Result<(), ApiError> {
        gone(self.call_within(CHANGE_WITHIN, Method::DELETE, &path_of(&["boxes", "hosts", host, "boxes", name]), None).await)
    }

    /// The desktop always opens through a port on this computer, so any other address in the answer is refused.
    pub async fn connect_box(&self, host: &str, name: &str) -> Result<BoxConnection, ApiError> {
        let Connected { connection } = understood(self.ask_box(host, name, "connect").await?)?;
        let is_local = Url::parse(&connection.desktop_url).is_ok_and(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
        if is_local { Ok(connection) } else { Err(ApiError::Refused("the desktop of this box is not on this computer".to_owned())) }
    }

    async fn ask_box(&self, host: &str, name: &str, action: &str) -> Result<Value, ApiError> {
        self.call_within(CHANGE_WITHIN, Method::POST, &path_of(&["boxes", "hosts", host, "boxes", name, action]), Some(json!({}))).await
    }
}

fn gone(answer: Result<Value, ApiError>) -> Result<(), ApiError> {
    match answer {
        Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
        Err(error) => Err(error),
    }
}
