use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agentd::{ApiError, Client, path_of};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Join {
    link: String,
    consent: bool,
    signed_in: bool,
    use_model: bool,
    replies: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    avatar_frame: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GuestEntry {
    Assisted,
    Manual,
    Automatic,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Decision {
    Cancel {},
    Notes {
        token: String,
        code: String,
        #[serde(rename = "useModel")]
        use_model: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        manual: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        entry: Option<GuestEntry>,
        #[serde(rename = "avatarFrame", skip_serializing_if = "Option::is_none")]
        avatar_frame: Option<String>,
    },
    Replies {
        token: String,
        code: String,
        #[serde(rename = "useModel")]
        use_model: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        manual: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        entry: Option<GuestEntry>,
        #[serde(rename = "avatarFrame", skip_serializing_if = "Option::is_none")]
        avatar_frame: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Overview {},
    SignIn {},
    Disconnect {},
    Join { options: Join },
    Decide { id: String, choice: Decision },
    Leave { id: String },
    Mute { id: String, muted: bool },
    SkipSummary { id: String },
    Notes { id: String },
    Remove { id: String },
}

impl Client {
    pub async fn meeting(&self, bot: &str, action: Action) -> Result<Value, ApiError> {
        if self.sessions.is_home() {
            return Err(ApiError::Refused("Google Meet needs a Bot on this computer.".into()));
        }
        let path = |tail: &[&str]| path_of(&[&["meetings", "bots", bot][..], tail].concat());
        let (method, route, body) = match action {
            Action::Overview {} => (Method::GET, path(&[]), None),
            Action::SignIn {} => (Method::POST, path(&["sign-in"]), Some(json!({}))),
            Action::Disconnect {} => (Method::DELETE, path(&["profile"]), None),
            Action::Join { options } => (Method::POST, path(&["join"]), Some(json!(options))),
            Action::Decide { id, choice } => (Method::POST, path(&[&id, "decide"]), Some(json!(choice))),
            Action::Leave { id } => (Method::POST, path(&[&id, "leave"]), Some(json!({}))),
            Action::Mute { id, muted } => (Method::POST, path(&[&id, "mute"]), Some(json!({ "muted": muted }))),
            Action::SkipSummary { id } => (Method::POST, path(&[&id, "skip-summary"]), Some(json!({}))),
            Action::Notes { id } => (Method::GET, path(&["notes", &id]), None),
            Action::Remove { id } => (Method::DELETE, path(&["notes", &id]), None),
        };
        self.call(method, &route, body).await
    }
}
