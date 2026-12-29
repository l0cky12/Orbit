use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    agentd::{ApiError, Client, path_of, understood},
    routines::{Routine, Schedule},
};

const SETTINGS: &str = "/v1/routines/suggestions/settings";

#[derive(Deserialize, Serialize)]
pub struct Settings {
    enabled: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Starter,
    Repeat,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Service {
    Tasks,
    Calendar,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Approval {
    Ask,
    Allow,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    id: String,
    kind: Kind,
    title: String,
    prompt: String,
    schedule: Schedule,
    #[serde(flatten)]
    read: ReadDetails,
    expires_at: String,
}

#[derive(Deserialize, Serialize)]
struct ReadDetails {
    service: Service,
    account: String,
    source: String,
    limit: u32,
    timezone: String,
    tool: String,
    provider: String,
    model: String,
    approval: Approval,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
enum Access {
    Unavailable { reason: String },
    Current { read: ReadDetails },
    Changed { read: ReadDetails, review: String },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadAccess {
    updated_at: String,
    #[serde(flatten)]
    access: Access,
}

#[derive(Deserialize, Serialize)]
pub struct Suggested {
    suggestion: Option<Offer>,
    #[serde(default)]
    eligible: bool,
    #[serde(default)]
    counted: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionDraft {
    #[serde(default)]
    change_alerts: bool,
    title: String,
    prompt: String,
    schedule: Schedule,
}

impl Client {
    pub async fn routine_read_access(&self, id: &str, review: Option<&str>) -> Result<ReadAccess, ApiError> {
        let path = path_of(&["routines", id, "read-access"]);
        if let Some(review) = review {
            let answer = self.call(Method::POST, &path, Some(json!({ "review": review }))).await?;
            self.routines_changed.notify_one();
            understood(answer)
        } else {
            understood(self.call(Method::GET, &path, None).await?)
        }
    }

    pub async fn routine_suggestion_settings(&self) -> Result<Option<Settings>, ApiError> {
        match self.call(Method::GET, SETTINGS, None).await {
            Ok(answer) => understood(answer).map(Some),
            Err(ApiError::Missing(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub async fn set_routine_suggestion_settings(&self, enabled: bool, reset_dismissals: bool) -> Result<Settings, ApiError> {
        let mut body = json!({ "enabled": enabled });
        if reset_dismissals {
            body["resetDismissals"] = json!(true);
        }
        understood(self.call(Method::PUT, SETTINGS, Some(body)).await?)
    }

    fn check_suggestion_session(&self, bot: &str, session: &str) -> Result<(), ApiError> {
        if self.session_of(bot).as_deref().ok() == Some(session) {
            return Ok(());
        }
        Err(ApiError::Missing("This bot's conversation has changed. The suggestion is no longer available.".into()))
    }

    pub async fn suggest_routine(
        &self,
        bot: &str,
        session: &str,
        turn: &str,
        timezone: &str,
        count: bool,
    ) -> Result<Option<Suggested>, ApiError> {
        self.check_suggestion_session(bot, session)?;
        let path = path_of(&["sessions", session, "routine-suggestions"]);
        let mut body = json!({ "botId": bot, "turnId": turn, "timezone": timezone });
        if count {
            body["count"] = json!(true);
        }
        match self.call(Method::POST, &path, Some(body)).await {
            Ok(answer) => understood(answer).map(Some),
            Err(ApiError::Missing(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub async fn dismiss_routine_suggestion(&self, bot: &str, session: &str, id: &str) -> Result<(), ApiError> {
        self.check_suggestion_session(bot, session)?;
        let path = path_of(&["sessions", session, "routine-suggestions", id, "dismiss"]);
        self.call(Method::POST, &path, Some(json!({}))).await.map(drop)
    }

    pub async fn create_suggested_routine(&self, bot: &str, session: &str, id: &str, draft: &SuggestionDraft) -> Result<String, ApiError> {
        let _same_session = self.opening.lock().await;
        self.check_suggestion_session(bot, session)?;
        if matches!(draft.schedule, Schedule::Event { .. }) {
            return Err(ApiError::Refused("Choose a timed schedule for this suggestion.".into()));
        }
        let path = path_of(&["sessions", session, "routine-suggestions", id, "create"]);
        let mut body = json!(draft);
        body["botId"] = json!(bot);
        let made: Routine = understood(self.call(Method::POST, &path, Some(body)).await?)?;
        self.bind_created_routine(bot, made).await
    }
}
