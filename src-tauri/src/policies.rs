use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::time::timeout;

use crate::agentd::{ApiError, Client, path_of, understood};

const EXPORT_WITHIN: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Rule {
    Allow,
    Ask,
    Deny,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryFormat {
    Csv,
    Json,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRule {
    pub name: String,
    pub description: String,
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_only: Option<bool>,
    pub default: Rule,
    pub reason: String,
    pub rule: Option<Rule>,
    pub allow_refused: Option<String>,
}

impl Client {
    pub async fn get_permissions(&self) -> Result<serde_json::Value, ApiError> {
        self.call(Method::GET, "/v1/permissions", None).await
    }

    pub async fn set_permissions(&self, permissions: serde_json::Value) -> Result<serde_json::Value, ApiError> {
        self.call(Method::PUT, "/v1/permissions", Some(permissions)).await
    }

    pub async fn tool_rules(&self) -> Result<Vec<ToolRule>, ApiError> {
        understood(self.call(Method::GET, "/v1/tools", None).await?["tools"].take())
    }

    pub async fn set_tool_rule(&self, name: &str, rule: Option<Rule>) -> Result<(), ApiError> {
        let path = path_of(&["tools", name, "rule"]);
        match rule {
            Some(rule) => self.call(Method::PUT, &path, Some(json!({ "rule": rule }))).await.map(drop),
            None => self.call(Method::DELETE, &path, None).await.map(drop),
        }
    }

    pub async fn export_approvals(&self, format: HistoryFormat) -> Result<String, ApiError> {
        let path = match format {
            HistoryFormat::Csv => "/v1/approvals/history?format=csv",
            HistoryFormat::Json => "/v1/approvals/history?format=json",
        };
        let stalled = || ApiError::Unreachable("agentd took too long to export the approval history".to_owned());
        timeout(EXPORT_WITHIN, async { Ok(self.open(path).await?.text().await?) }).await.map_err(|_| stalled())?
    }
}
