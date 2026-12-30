use std::{collections::BTreeMap, time::Duration};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::Mutex;

use crate::agentd::{ApiError, Client, path_of, understood};

/// Longer than the 45 seconds that agentd gives a connector, so that its answer arrives.
const SENT_WITHIN: Duration = Duration::from_secs(60);

/// A new page must see any pending save from the previous page before it reconciles its local edits.
static IN_ORDER: Mutex<()> = Mutex::const_new(());

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "service", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Draft {
    Gmail {
        account: String,
        to: String,
        cc: String,
        bcc: String,
        subject: String,
        body: String,
        thread_id: String,
    },
    Slack {
        #[serde(skip_serializing_if = "Option::is_none")]
        workspace: Option<String>,
        target: String,
        thread_ts: String,
        body: String,
    },
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DraftState {
    Pending,
    Sending,
    Sent,
    Discarded,
    Failed,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct DraftWorkspace {
    pub id: String,
    pub name: String,
    pub host: String,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct SlackChannel {
    pub id: String,
    pub name: String,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlackDelivery {
    pub workspace: DraftWorkspace,
    pub channel: SlackChannel,
    pub message_ts: Option<String>,
    pub url: String,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftCard {
    pub id: String,
    pub draft: Draft,
    pub state: DraftState,
    pub revision: u64,
    pub error: Option<String>,
    pub unconfirmed: bool,
    pub sent_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub follow_up: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slack_workspaces: Option<Vec<DraftWorkspace>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slack_delivery: Option<SlackDelivery>,
}

#[derive(Deserialize)]
struct Answer {
    card: DraftCard,
}

impl Client {
    pub async fn follow_up_draft_card(&self, id: &str, action: serde_json::Value) -> Result<DraftCard, ApiError> {
        let path = path_of(&["draft-cards", id, "follow-up"]);
        Ok(understood::<Answer>(self.call_within(SENT_WITHIN, Method::POST, &path, Some(action)).await?)?.card)
    }

    pub async fn draft_card(&self, id: &str) -> Result<DraftCard, ApiError> {
        let _turn = IN_ORDER.lock().await;
        Ok(understood::<Answer>(self.call(Method::GET, &path_of(&["draft-cards", id]), None).await?)?.card)
    }

    pub async fn save_draft_card(&self, id: &str, changes: &BTreeMap<String, String>, revision: u64) -> Result<DraftCard, ApiError> {
        let _turn = IN_ORDER.lock().await;
        let body = json!({ "changes": changes, "revision": revision });
        Ok(understood::<Answer>(self.call(Method::PATCH, &path_of(&["draft-cards", id]), Some(body)).await?)?.card)
    }

    pub async fn send_draft_card(&self, id: &str, draft: &Draft, revision: u64) -> Result<DraftCard, ApiError> {
        let body = json!({ "draft": draft, "revision": revision });
        let path = path_of(&["draft-cards", id, "send"]);
        Ok(understood::<Answer>(self.call_within(SENT_WITHIN, Method::POST, &path, Some(body)).await?)?.card)
    }

    pub async fn review_draft_card(&self, id: &str, draft: &Draft, revision: u64) -> Result<DraftCard, ApiError> {
        let body = json!({ "draft": draft, "revision": revision });
        let path = path_of(&["draft-cards", id, "review"]);
        Ok(understood::<Answer>(self.call_within(SENT_WITHIN, Method::POST, &path, Some(body)).await?)?.card)
    }

    pub async fn discard_draft_card(&self, id: &str, revision: u64) -> Result<DraftCard, ApiError> {
        let path = path_of(&["draft-cards", id, "discard"]);
        Ok(understood::<Answer>(self.call(Method::POST, &path, Some(json!({ "revision": revision }))).await?)?.card)
    }
}
