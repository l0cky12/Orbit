use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::sleep;

use crate::{
    agentd::{ApiError, Client, Link, path_of, understood},
    sse::{RETRY, read_stream},
};

/// Longer than any limit in src/browser/person.ts, so that the answer of agentd arrives first.
const ACTION_WITHIN: Duration = Duration::from_secs(50);
/// The keychain of the desktop can ask to be unlocked first.
const LOGINS_WITHIN: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BrowserView {
    Waiting,
    Missing,
    Closed,
    Page { page: String, url: String, title: String, can_go_back: bool, can_go_forward: bool, image: String, width: f64, height: f64 },
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BrowserAction {
    Open { url: String },
    Back,
    Forward,
    Reload,
    Click { x: f64, y: f64, count: u8 },
    Scroll { x: f64, y: f64, delta_x: f64, delta_y: f64 },
    Text { text: String },
    Key { key: String },
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct SiteLogin {
    pub site: String,
    pub username: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct SiteLogins {
    pub store: String,
    pub logins: Vec<SiteLogin>,
}

impl Client {
    pub async fn follow_browser(&self, bot: &str, mut emit: impl FnMut(BrowserView)) {
        let mut link = self.link();
        while link.wait_for(|link| matches!(link, Link::Connected(_))).await.is_ok() {
            let _ = self.read_views(bot, &mut emit).await;
            emit(BrowserView::Waiting);
            sleep(RETRY).await;
        }
    }

    async fn read_views(&self, bot: &str, emit: &mut impl FnMut(BrowserView)) -> Result<(), ApiError> {
        let answer = self.open(&path_of(&["browser", "bots", bot, "stream"])).await?;
        read_stream(answer, |views| {
            // Only the newest picture matters.
            if let Some(view) = views.iter().rev().find_map(|data| serde_json::from_str(data).ok()) {
                emit(view);
            }
        })
        .await;
        Ok(())
    }

    pub async fn act_in_browser(&self, bot: &str, page: Option<&str>, action: &BrowserAction) -> Result<(), ApiError> {
        let path = path_of(&["browser", "bots", bot, "actions"]);
        self.call_within(ACTION_WITHIN, Method::POST, &path, Some(json!({ "page": page, "action": action }))).await.map(drop)
    }

    /// How far the browser of the Bots is, after starting its installation if `install` asks for it.
    pub async fn browser_setup(&self, install: bool) -> Result<Value, ApiError> {
        let (method, body) = if install { (Method::POST, Some(json!({}))) } else { (Method::GET, None) };
        self.call(method, "/v1/browser/setup", body).await
    }

    pub async fn site_logins(&self) -> Result<SiteLogins, ApiError> {
        understood(self.call_within(LOGINS_WITHIN, Method::GET, "/v1/browser/logins", None).await?)
    }

    pub async fn save_site_login(&self, site: &str, username: &str, password: &str) -> Result<(), ApiError> {
        let body = json!({ "username": username, "password": password });
        self.call_within(LOGINS_WITHIN, Method::PUT, &login_path(site), Some(body)).await.map(drop)
    }

    pub async fn delete_site_login(&self, site: &str) -> Result<(), ApiError> {
        self.call_within(LOGINS_WITHIN, Method::DELETE, &login_path(site), None).await.map(drop)
    }
}

fn login_path(site: &str) -> String {
    path_of(&["browser", "logins", site])
}
