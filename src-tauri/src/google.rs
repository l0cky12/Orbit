use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    agentd::{ApiError, Client, path_of, understood},
    connectors::sign_in_page,
};

/// The last removal of an account waits for Google to revoke its sign-in.
const REMOVED_WITHIN: Duration = Duration::from_secs(30);

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
pub struct GoogleOverview {
    configured: bool,
    services: Vec<Service>,
    login: Option<SignIn>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Service {
    id: String,
    label: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    configured: Option<bool>,
    accounts: Vec<Account>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Account {
    id: String,
    email: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    nickname: Option<String>,
    problem: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
struct SignIn {
    attempt: Option<String>,
    service: String,
    account: Option<String>,
    state: SignInState,
    #[serde(deserialize_with = "sign_in_page")]
    url: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum SignInState {
    Pending,
    Failed,
}

/// Which AI providers may receive the Google data of this profile. Separate from the Google sign-ins.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleSharing {
    recipients: Vec<Recipient>,
    default_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    share_on_connect: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Recipient {
    id: String,
    label: String,
    allowed: bool,
}

impl GoogleOverview {
    pub fn sign_in_url(&self) -> Option<&str> {
        self.login.as_ref()?.url.as_deref()
    }
}

impl Client {
    pub async fn google(&self) -> Result<GoogleOverview, ApiError> {
        understood(self.call(Method::GET, "/v1/google", None).await?)
    }

    pub async fn google_sharing(&self) -> Result<GoogleSharing, ApiError> {
        understood(self.call(Method::GET, "/v1/google/sharing", None).await?)
    }

    pub async fn set_google_sharing(&self, recipient: &str, allowed: bool) -> Result<GoogleSharing, ApiError> {
        understood(self.call(Method::PUT, "/v1/google/sharing", Some(json!({ "recipient": recipient, "allowed": allowed }))).await?)
    }

    pub async fn start_google_login(
        &self,
        service: &str,
        account: Option<&str>,
        attempt: &str,
        share_with: Option<&str>,
    ) -> Result<GoogleOverview, ApiError> {
        let mut body = json!({ "service": service, "attempt": attempt });
        if let Some(account) = account {
            body["account"] = json!(account);
        }
        if let Some(recipient) = share_with {
            body["shareWith"] = json!(recipient);
        }
        understood(self.call(Method::POST, "/v1/google/login", Some(body)).await?)
    }

    pub async fn cancel_google_login(&self, attempt: Option<&str>) -> Result<GoogleOverview, ApiError> {
        let body = attempt.map_or_else(|| json!({}), |id| json!({ "attempt": id }));
        understood(self.call(Method::POST, "/v1/google/login/cancel", Some(body)).await?)
    }

    pub async fn rename_google_account(&self, account: &str, nickname: &str) -> Result<GoogleOverview, ApiError> {
        understood(
            self.call(Method::PUT, &path_of(&["google", "accounts", account, "nickname"]), Some(json!({ "nickname": nickname }))).await?,
        )
    }

    pub async fn set_google_default(&self, service: &str, account: &str) -> Result<GoogleOverview, ApiError> {
        understood(self.call(Method::PUT, &path_of(&["google", service, "default"]), Some(json!({ "account": account }))).await?)
    }

    pub async fn uninstall_google_app(&self, service: &str) -> Result<GoogleOverview, ApiError> {
        understood(self.call_within(REMOVED_WITHIN, Method::DELETE, &path_of(&["google", service]), None).await?)
    }

    pub async fn remove_google_account(&self, service: &str, account: &str) -> Result<(), ApiError> {
        match self.call_within(REMOVED_WITHIN, Method::DELETE, &path_of(&["google", service, "accounts", account]), None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }
}
