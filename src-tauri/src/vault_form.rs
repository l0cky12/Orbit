use std::{collections::HashMap, time::Duration};

use reqwest::Method;
use serde_json::json;

use crate::agentd::{ApiError, Client, path_of};

/// agentd waits up to a minute while its user unlocks the keyring.
const SAVE_WITHIN: Duration = Duration::from_secs(70);

impl Client {
    pub async fn answer_vault_form(&self, session: &str, call_id: &str, values: Option<HashMap<String, String>>) -> Result<(), ApiError> {
        let form = ["sessions", session, "vault-forms", call_id];
        let (path, body) = match values {
            Some(values) => (path_of(&form), json!({ "values": values })),
            None => (path_of(&[&form[..], &["dismiss"]].concat()), json!({})),
        };
        self.call_within(SAVE_WITHIN, Method::POST, &path, Some(body)).await?;
        self.routines_changed.notify_one();
        Ok(())
    }
}
