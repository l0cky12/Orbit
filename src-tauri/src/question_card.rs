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
pub(crate) struct PendingCards(HashSet<String>);

impl PendingCards {
    pub fn note(&mut self, event: &Value) {
        let id = |call: &Value| call["callId"].as_str().unwrap_or_default().to_owned();
        match event["kind"].as_str() {
            Some("tool_call") if event["tool"] == "ask_question" => drop(self.0.insert(id(event))),
            Some("tool_result") if event["status"] != "ok" => drop(self.0.remove(&id(event))),
            Some("turn_started") => drop(self.0.remove(&id(&event["card"]))),
            _ => {}
        }
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}
