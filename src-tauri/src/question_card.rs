use std::collections::HashSet;

use reqwest::Method;
use serde_json::Value;

use crate::agentd::{ApiError, Client, path_of};

impl Client {
    /// `id` names a Bot, or the session of a routine's run. agentd checks the settlement.
    pub async fn settle_question_card(&self, id: &str, is_run: bool, call_id: &str, settlement: Value) -> Result<(), ApiError> {
        let session = if is_run { id.to_owned() } else { self.session_of(id)? };
        self.call(Method::POST, &path_of(&["sessions", &session, "question-cards", call_id]), Some(settlement)).await.map(drop)
    }
}

/// The cards of a session that wait for an answer. Each answer starts one more turn.
#[derive(Default)]
pub(crate) struct PendingCards {
    asked: HashSet<String>,
    shown: HashSet<String>,
}

impl PendingCards {
    pub fn note(&mut self, event: &Value) {
        let call_id = || event["callId"].as_str().unwrap_or_default().to_owned();
        match event["kind"].as_str() {
            Some("tool_call") if event["tool"] == "ask_question" => drop(self.asked.insert(call_id())),
            Some("tool_result") if event["status"] == "ok" && self.asked.contains(&call_id()) => drop(self.shown.insert(call_id())),
            Some("turn_started") => drop(self.shown.remove(event["card"]["callId"].as_str().unwrap_or_default())),
            _ => {}
        }
    }

    pub fn is_empty(&self) -> bool {
        self.shown.is_empty()
    }
}
