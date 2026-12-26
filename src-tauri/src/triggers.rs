use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    agentd::{ApiError, Client, path_of, understood},
    routines::Schedule,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Signing {
    #[default]
    Standard,
    Github,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Topic {
    PullRequest,
    CiFailure,
    Issue,
    Mention,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    Webhook {
        #[serde(default)]
        signing: Signing,
    },
    Github {
        repository: String,
        topics: Vec<Topic>,
    },
    Gmail {
        account: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    Is,
    IsNot,
    Contains,
    Matches,
}

/// One test of an event. Every condition of a filter must hold.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Condition {
    pub path: String,
    pub op: Op,
    pub value: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Matched,
    Filtered,
    Cooldown,
    RateLimited,
    Paused,
}

/// `payload` is null when the event was too large for agentd to keep.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoggedEvent {
    pub id: u64,
    pub source: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub payload: Option<Value>,
    pub received_at: String,
    pub outcome: Verdict,
    pub reason: String,
    pub session_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hook {
    pub url: String,
    pub is_public: bool,
    /// None while the keychain does not open.
    pub has_secret: Option<bool>,
}

/// When agentd last asked GitHub or Gmail, and what went wrong.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Poll {
    pub checked_at: Option<String>,
    pub problem: Option<String>,
}

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct EventLog {
    pub events: Vec<LoggedEvent>,
    pub hook: Option<Hook>,
    pub poll: Option<Poll>,
}

/// `received_at` is null for a sample that agentd made up.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    #[serde(rename = "type")]
    pub kind: String,
    pub received_at: Option<String>,
    pub matched: bool,
    pub reason: String,
    pub payload: Value,
}

#[derive(Deserialize)]
struct HookSecret {
    secret: String,
}

impl Client {
    pub async fn trigger_events(&self, routine: &str) -> Result<EventLog, ApiError> {
        understood(self.call(Method::GET, &path_of(&["routines", routine, "events"]), None).await?)
    }

    /// Creates the secret of a webhook, or replaces it. The old one stops working at once, and this answer is the only time anybody sees the new one.
    pub async fn rotate_hook_secret(&self, routine: &str) -> Result<String, ApiError> {
        let made: HookSecret = understood(self.call(Method::POST, &path_of(&["routines", routine, "hook-secret"]), None).await?)?;
        Ok(made.secret)
    }

    /// Starts no run and records no event.
    pub async fn test_trigger(&self, schedule: &Schedule, routine: Option<&str>) -> Result<Vec<TestResult>, ApiError> {
        let mut body = json!({ "schedule": schedule });
        if let Some(routine) = routine {
            body["routineId"] = json!(routine);
        }
        understood(self.call(Method::POST, "/v1/triggers/test", Some(body)).await?["results"].take())
    }
}
