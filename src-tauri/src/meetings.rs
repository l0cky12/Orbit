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
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Overview {},
    SignIn {},
    Disconnect {},
    Join { options: Join },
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
            Action::Leave { id } => (Method::POST, path(&[&id, "leave"]), Some(json!({}))),
            Action::Mute { id, muted } => (Method::POST, path(&[&id, "mute"]), Some(json!({ "muted": muted }))),
            Action::SkipSummary { id } => (Method::POST, path(&[&id, "skip-summary"]), Some(json!({}))),
            Action::Notes { id } => (Method::GET, path(&["notes", &id]), None),
            Action::Remove { id } => (Method::DELETE, path(&["notes", &id]), None),
        };
        self.call(method, &route, body).await
    }
}
