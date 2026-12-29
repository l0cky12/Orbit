use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agentd::{ApiError, Client, path_of, understood};

/// A new box takes several calls to the cloud, one after another.
const CREATE_WITHIN: Duration = Duration::from_secs(300);
/// The keyring can ask the user to unlock it, and the cloud answers after that.
const CLOUD_WITHIN: Duration = Duration::from_secs(120);

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cloud {
    id: String,
    label: String,
    token_url: String,
    token_help: String,
    needs_tailscale_key: bool,
    wakes_on_connect: bool,
    stopped_cost: String,
    price_note: String,
    connect_help: String,
    regions: Vec<Region>,
    sizes: Vec<Size>,
    status: Status,
}

#[derive(Debug, Deserialize, Serialize)]
struct Region {
    id: String,
    label: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct Size {
    id: String,
    label: String,
    price: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recommended: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Status {
    NoToken,
    Ready { boxes: Vec<CloudBox> },
    Error { message: String },
    KeychainError { message: String },
}

#[derive(Debug, Deserialize, Serialize)]
struct CloudBox {
    name: String,
    state: BoxState,
    region: Option<String>,
    size: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum BoxState {
    Starting,
    Running,
    Stopping,
    Stopped,
    Unhealthy,
}

/// The phone needs the token of the box, so this is the one answer that holds a secret. It has no `Debug`, so nothing can log it.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBoxConnection {
    desktop_url: String,
    phone: Phone,
}

#[derive(Deserialize, Serialize)]
struct Phone {
    address: String,
    token: String,
}

#[derive(Deserialize)]
struct Overview {
    clouds: Vec<Cloud>,
}

#[derive(Deserialize)]
struct Connected {
    connection: CloudBoxConnection,
}

/// agentd checks what the page sends and refuses a field it does not know, so `spec` passes as it is.
impl Client {
    pub async fn byo_clouds(&self) -> Result<Vec<Cloud>, ApiError> {
        Ok(understood::<Overview>(self.call_within(CLOUD_WITHIN, Method::GET, "/v1/byo-boxes", None).await?)?.clouds)
    }

    pub async fn save_cloud_token(&self, cloud: &str, value: &str) -> Result<(), ApiError> {
        self.change_cloud(CLOUD_WITHIN, Method::PUT, &[cloud, "token"], Some(json!({ "value": value }))).await
    }

    pub async fn delete_cloud_token(&self, cloud: &str) -> Result<(), ApiError> {
        self.change_cloud(CLOUD_WITHIN, Method::DELETE, &[cloud, "token"], None).await
    }

    pub async fn create_cloud_box(&self, cloud: &str, spec: Value) -> Result<(), ApiError> {
        self.change_cloud(CREATE_WITHIN, Method::POST, &[cloud, "boxes"], Some(spec)).await
    }

    pub async fn start_cloud_box(&self, cloud: &str, name: &str) -> Result<(), ApiError> {
        self.change_cloud(CLOUD_WITHIN, Method::POST, &[cloud, "boxes", name, "start"], Some(json!({}))).await
    }

    pub async fn stop_cloud_box(&self, cloud: &str, name: &str) -> Result<(), ApiError> {
        self.change_cloud(CLOUD_WITHIN, Method::POST, &[cloud, "boxes", name, "stop"], Some(json!({}))).await
    }

    pub async fn destroy_cloud_box(&self, cloud: &str, name: &str) -> Result<(), ApiError> {
        self.change_cloud(CLOUD_WITHIN, Method::DELETE, &[cloud, "boxes", name], None).await
    }

    pub async fn connect_cloud_box(&self, cloud: &str, name: &str) -> Result<CloudBoxConnection, ApiError> {
        let path = path_of(&["byo-boxes", cloud, "boxes", name, "connect"]);
        Ok(understood::<Connected>(self.call_within(CLOUD_WITHIN, Method::POST, &path, Some(json!({}))).await?)?.connection)
    }

    /// The page asks for the overview after each change, so the answer to the change itself is not used.
    async fn change_cloud(&self, within: Duration, method: Method, path: &[&str], body: Option<Value>) -> Result<(), ApiError> {
        self.call_within(within, method, &path_of(&[&["byo-boxes"], path].concat()), body).await?;
        Ok(())
    }
}
