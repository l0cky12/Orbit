use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use url::form_urlencoded;

use crate::agentd::{ApiError, Client, path_of, understood};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    UserProfile,
    World,
    Behavior,
    Workstream,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub id: u64,
    pub text: String,
    pub category: Category,
    pub subject: Option<String>,
    /// The Bot that saved the fact and alone reads it. None means every Bot reads it.
    #[serde(default)]
    pub scope: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct NewMemory {
    pub text: String,
    pub category: Category,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
}

impl Client {
    pub async fn memories(&self, query: &str) -> Result<Vec<Memory>, ApiError> {
        let filter = form_urlencoded::Serializer::new(String::new()).append_pair("query", query).finish();
        understood(self.call(Method::GET, &format!("/v1/memories?{filter}"), None).await?["memories"].take())
    }

    pub async fn add_memory(&self, memory: &NewMemory) -> Result<Memory, ApiError> {
        understood(self.call(Method::POST, "/v1/memories", Some(json!(memory))).await?)
    }

    pub async fn delete_memory(&self, id: u64) -> Result<(), ApiError> {
        match self.call(Method::DELETE, &path_of(&["memories", &id.to_string()]), None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }
}
