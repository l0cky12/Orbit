use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agentd::{ApiError, Client, path_of, understood};

/// agentd asks Slack and the keychain before it answers, and a locked keychain waits for the user.
const SLOW_WITHIN: Duration = Duration::from_secs(60);

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlackOverview {
    workspaces: Vec<Workspace>,
    triggers: Vec<Trigger>,
    routines: Vec<RoutineName>,
    delivery_problem: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    id: String,
    name: String,
    host: String,
    mode: String,
    state: String,
    problem: Option<String>,
    last_event_at: Option<String>,
    events_path: Option<String>,
    deliver_to: Vec<Channel>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Channel {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct RoutineName {
    id: String,
    title: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct Trigger {
    id: String,
    name: String,
    workspace: String,
    routine: String,
    enabled: bool,
    filter: Filter,
    recent: Vec<Match>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Filter {
    events: Vec<String>,
    r#where: String,
    channels: Vec<String>,
    senders: Vec<String>,
    keywords: Vec<String>,
    bots: bool,
}

#[derive(Debug, Deserialize, Serialize)]
struct Match {
    at: String,
    state: String,
    r#type: String,
    place: String,
    sender: String,
}

impl Client {
    pub async fn slack(&self) -> Result<SlackOverview, ApiError> {
        understood(self.call(Method::GET, "/v1/slack", None).await?)
    }

    pub async fn connect_slack(&self, workspace: Value) -> Result<(), ApiError> {
        self.call_within(SLOW_WITHIN, Method::POST, "/v1/slack/workspaces", Some(workspace)).await.map(drop)
    }

    pub async fn remove_slack_workspace(&self, workspace: &str) -> Result<(), ApiError> {
        gone(self.call_within(SLOW_WITHIN, Method::DELETE, &path_of(&["slack", "workspaces", workspace]), None).await)
    }

    pub async fn set_slack_delivery(&self, workspace: &str, channels: &[String]) -> Result<(), ApiError> {
        let path = path_of(&["slack", "workspaces", workspace, "delivery"]);
        self.call_within(SLOW_WITHIN, Method::PUT, &path, Some(json!({ "channels": channels }))).await.map(drop)
    }

    pub async fn add_slack_trigger(&self, trigger: Value) -> Result<(), ApiError> {
        self.call(Method::POST, "/v1/slack/triggers", Some(trigger)).await.map(drop)
    }

    pub async fn update_slack_trigger(&self, id: &str, change: Value) -> Result<(), ApiError> {
        self.call(Method::PATCH, &path_of(&["slack", "triggers", id]), Some(change)).await.map(drop)
    }

    pub async fn remove_slack_trigger(&self, id: &str) -> Result<(), ApiError> {
        gone(self.call(Method::DELETE, &path_of(&["slack", "triggers", id]), None).await)
    }
}

fn gone(answer: Result<Value, ApiError>) -> Result<(), ApiError> {
    match answer {
        Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
        Err(error) => Err(error),
    }
}
