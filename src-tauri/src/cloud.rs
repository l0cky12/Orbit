use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Url;

use crate::agentd::{ApiError, Client, understood};

const PATH: &str = "/v1/cloud";
const CLOUD_WITHIN: Duration = Duration::from_secs(70);

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum CloudView {
    NotConfigured,
    SignedOut,
    SignedIn { account: Account },
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    email: String,
    plan: Option<String>,
    standing: String,
    quota: u32,
    ends_at: Option<String>,
    plans: Vec<Plan>,
    boxes: Vec<CloudBox>,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
struct Plan {
    id: String,
    name: String,
    boxes: u32,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudBox {
    id: String,
    name: String,
    status: String,
    created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_home: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct CloudAnswer {
    pub view: CloudView,
    pub open: Option<Url>,
}

impl Client {
    pub async fn cloud(&self) -> Result<CloudView, ApiError> {
        understood(self.call_within(CLOUD_WITHIN, Method::GET, PATH, None).await?)
    }

    pub async fn act_on_cloud(&self, action: Value) -> Result<CloudAnswer, ApiError> {
        understood(self.call_within(CLOUD_WITHIN, Method::POST, PATH, Some(action)).await?)
    }
}
