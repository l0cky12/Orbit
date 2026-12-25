use std::time::Duration;

use reqwest::Method;
use serde::Deserialize;
use serde_json::json;

use crate::agentd::{ApiError, Client, understood};

const SAVE_LIMIT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct Saved {
    path: String,
}

impl Client {
    /// Saves a file for a message in the workspace and returns its path there. The data is Base64.
    pub async fn save_attachment(&self, name: &str, data: &str) -> Result<String, ApiError> {
        let body = json!({ "name": name, "data": data });
        let saved: Saved = understood(self.call_within(SAVE_LIMIT, Method::POST, "/v1/attachments", Some(body)).await?)?;
        Ok(saved.path)
    }
}
