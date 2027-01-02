use std::{sync::PoisonError, time::Duration};

use reqwest::Method;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::oneshot;

use crate::agentd::{ApiError, Client, path_of};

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
}
