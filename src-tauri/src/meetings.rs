use std::{sync::PoisonError, time::Duration};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::oneshot;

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

/// agentd holds the question for up to 25 seconds, until a message asks for a recording.
const CLAIMS_WITHIN: Duration = Duration::from_secs(30);

/// What the user does with the recordings of this computer.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RecordingAction {
    Overview {},
    KeepLocal { on: bool },
    Open { id: String },
    Remove { id: String },
    Stop { id: String },
    Mute { id: String, on: bool },
    Local { id: String, on: bool },
    WriteReport { id: String },
    RemoveProfile { id: String },
}

impl Client {
    pub async fn recordings(&self, action: RecordingAction) -> Result<Value, ApiError> {
        self.records_here()?;
        let path = |tail: &[&str]| path_of(&[&["meetings"][..], tail].concat());
        let (method, route, body) = match action {
            RecordingAction::Overview {} => (Method::GET, path(&[]), None),
            RecordingAction::KeepLocal { on } => (Method::PUT, path(&["settings"]), Some(json!({ "keepLocal": on }))),
            RecordingAction::Open { id } => (Method::GET, path(&[&id]), None),
            RecordingAction::Remove { id } => (Method::DELETE, path(&[&id]), None),
            RecordingAction::Stop { id } => (Method::POST, path(&[&id, "stop"]), Some(json!({}))),
            RecordingAction::Mute { id, on } => (Method::POST, path(&[&id, "mute"]), Some(json!({ "muted": on }))),
            RecordingAction::Local { id, on } => (Method::POST, path(&[&id, "local"]), Some(json!({ "local": on }))),
            RecordingAction::WriteReport { id } => (Method::POST, path(&[&id, "report"]), Some(json!({}))),
            RecordingAction::RemoveProfile { id } => (Method::DELETE, path(&["profiles", &id]), None),
        };
        self.call(method, &route, body).await
    }

    /// Waits until agentd wants a recording, or until it has waited long enough.
    /// A later question ends an earlier one, because a page that was loaded again can no longer hear the answer to its own.
    pub async fn claim_recording(&self) -> Result<Value, ApiError> {
        self.records_here()?;
        let (latest, replaced) = oneshot::channel();
        *self.claiming.lock().unwrap_or_else(PoisonError::into_inner) = Some(latest);
        tokio::select! {
            answer = self.call_within(CLAIMS_WITHIN, Method::POST, "/v1/meetings/recorder/claim", Some(json!({}))) => answer,
            _ = replaced => Ok(json!({ "start": null })),
        }
    }

    fn records_here(&self) -> Result<(), ApiError> {
        if self.sessions.is_home() { Err(ApiError::Refused("Recording a meeting needs a Bot on this computer.".into())) } else { Ok(()) }
    }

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
