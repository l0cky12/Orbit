use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agentd::{ApiError, Client, path_of};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Eyes {
    pixels: String,
    x: u8,
    y: u8,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AvatarPose {
    x: u16,
    y: u8,
    gaze_x: i8,
    gaze_y: i8,
    eye_rows: u8,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum AvatarFrame {
    Still(String),
    HdStill {
        hd: bool,
        still: String,
    },
    HdAnimated {
        hd: bool,
        background: String,
        body: String,
        poses: Vec<AvatarPose>,
        reaction: Vec<AvatarPose>,
        #[serde(skip_serializing_if = "Option::is_none")]
        eyes: Option<Eyes>,
    },
    Animated {
        background: String,
        body: String,
        poses: Vec<AvatarPose>,
        #[serde(skip_serializing_if = "Option::is_none")]
        eyes: Option<Eyes>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Join {
    link: String,
    consent: bool,
    signed_in: bool,
    use_model: bool,
    replies: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    avatar_frame: Option<AvatarFrame>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GuestEntry {
    Assisted,
    Manual,
    Automatic,
    AutomaticChrome,
    Integrated,
    IntegratedAssisted,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TabAction {
    Preview,
    PopOut,
    Dock,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Decision {
    Cancel {},
    Notes {
        token: String,
        code: String,
        #[serde(rename = "useModel")]
        use_model: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        manual: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        entry: Option<GuestEntry>,
        #[serde(rename = "avatarFrame", skip_serializing_if = "Option::is_none")]
        avatar_frame: Option<AvatarFrame>,
    },
    Replies {
        token: String,
        code: String,
        #[serde(rename = "useModel")]
        use_model: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        manual: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        entry: Option<GuestEntry>,
        #[serde(rename = "avatarFrame", skip_serializing_if = "Option::is_none")]
        avatar_frame: Option<AvatarFrame>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Overview {},
    SignIn {},
    Disconnect {},
    Join { options: Join },
    Decide { id: String, choice: Decision },
    PrivateTab { id: String, action: TabAction },
    Leave { id: String },
    Mute { id: String, muted: bool },
    SkipSummary { id: String },
    Notes { id: String },
    Remove { id: String },
}

impl Client {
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
            Action::Decide { id, choice } => (Method::POST, path(&[&id, "decide"]), Some(json!(choice))),
            Action::PrivateTab { id, action } => (Method::POST, path(&[&id, "private-tab"]), Some(json!({ "action": action }))),
            Action::Leave { id } => (Method::POST, path(&[&id, "leave"]), Some(json!({}))),
            Action::Mute { id, muted } => (Method::POST, path(&[&id, "mute"]), Some(json!({ "muted": muted }))),
            Action::SkipSummary { id } => (Method::POST, path(&[&id, "skip-summary"]), Some(json!({}))),
            Action::Notes { id } => (Method::GET, path(&["notes", &id]), None),
            Action::Remove { id } => (Method::DELETE, path(&["notes", &id]), None),
        };
        self.call(method, &route, body).await
    }
}
