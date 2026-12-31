use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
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
    pub scope: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// What a fact says about itself. An older agentd sends none of it.
    #[serde(flatten)]
    pub details: Details,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Details {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applies: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub official: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub said_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ends_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recheck_on: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disagrees_with: Option<u64>,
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

    /// An import can hold a thousand facts, so agentd compares none of them with the others.
    pub async fn add_memory(&self, memory: &NewMemory, is_import: bool) -> Result<Memory, ApiError> {
        let path = if is_import { "/v1/memories?import=1" } else { "/v1/memories" };
        understood(self.call(Method::POST, path, Some(json!(memory))).await?)
    }

    /// Where the facts come from and what they replaced. Null from an agentd that does not keep it.
    pub async fn trace_memories(&self) -> Result<Value, ApiError> {
        match self.call(Method::GET, "/v1/memories/sources", None).await {
            Err(ApiError::Missing(_)) => Ok(Value::Null),
            answer => answer,
        }
    }

    pub async fn make_memory_private(&self, id: u64) -> Result<(), ApiError> {
        self.call(Method::POST, &path_of(&["memories", &id.to_string(), "private"]), None).await.map(drop)
    }

    /// Takes back what one call in the chat of a Bot shared. The fact stays shared when another Bot or the user shared it too.
    pub async fn undo_share(&self, bot: &str, call_id: &str) -> Result<Memory, ApiError> {
        let session = self.sessions.get(bot).ok_or_else(|| ApiError::Missing("This Bot has no conversation yet.".to_owned()))?;
        let shared = json!({ "sessionId": session, "callId": call_id });
        understood(self.call(Method::POST, "/v1/memories/undo-share", Some(shared)).await?)
    }

    pub async fn delete_memory(&self, id: u64) -> Result<(), ApiError> {
        match self.call(Method::DELETE, &path_of(&["memories", &id.to_string()]), None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }
}
