use std::time::Duration;

use reqwest::Method;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{
    agentd::{ApiError, Client, path_of},
    providers::Selection,
};

/// Fly.io restarts the machine when it may sleep again.
const CLOUD_ANSWERS_WITHIN: Duration = Duration::from_secs(120);

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bot {
    id: String,
    name: String,
    about: Option<String>,
    instructions: String,
    selection: Option<Selection>,
}

/// Each variant is one fixed route of agentd, so the page names no path and no method.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Action {
    SyncAgents { bots: Vec<Bot> },
    SyncSettings { shown: Value, done: Vec<Value> },
    BringBack { bot: String },
    ListRooms {},
    ReadRoom { room: String },
    CreateRoom { title: String, members: Vec<String> },
    UpdateRoom { room: String, title: Option<String>, members: Option<Vec<String>>, reply_mode: Option<String> },
    SetSpeaker { room: String, speaker: Option<String> },
    DeleteRoom { room: String },
    PostToRoom { room: String, text: String, id: Option<String> },
    StopRoom { room: String },
    ListSubagents { agent: String },
    StopSubagent { id: String },
}

fn subagents_of(agent: &str) -> String {
    let mut url = url::Url::parse("http://127.0.0.1/v1/subagents").expect("the address is fixed");
    url.query_pairs_mut().append_pair("agent", agent);
    format!("{}?{}", url.path(), url.query().unwrap_or_default())
}

impl Client {
    pub async fn multi_agent(&self, action: Action) -> Result<Value, ApiError> {
        let nothing = || Some(json!({}));
        match action {
            Action::SyncAgents { bots } => self.sync_agents(&bots).await,
            Action::SyncSettings { shown, done } => {
                self.call(Method::POST, &path_of(&["desktop", "settings"]), Some(json!({ "shown": shown, "done": done }))).await
            }
            Action::BringBack { bot } => {
                self.call_within(CLOUD_ANSWERS_WITHIN, Method::DELETE, &path_of(&["desktop", "bots", &bot, "computer"]), None).await
            }
            Action::ListRooms {} => self.call(Method::GET, &path_of(&["rooms"]), None).await,
            Action::ReadRoom { room } => self.call(Method::GET, &path_of(&["rooms", &room]), None).await,
            Action::CreateRoom { title, members } => {
                self.call(Method::POST, &path_of(&["rooms"]), Some(json!({ "title": title, "members": members }))).await
            }
            Action::UpdateRoom { room, title, members, reply_mode } => {
                let change: Map<String, Value> =
                    [("title", title.map(Value::from)), ("members", members.map(Value::from)), ("replyMode", reply_mode.map(Value::from))]
                        .into_iter()
                        .filter_map(|(field, value)| Some((field.to_owned(), value?)))
                        .collect();
                self.call(Method::PATCH, &path_of(&["rooms", &room]), Some(change.into())).await
            }
            Action::SetSpeaker { room, speaker } => {
                self.call(Method::PATCH, &path_of(&["rooms", &room]), Some(json!({ "speaker": speaker }))).await
            }
            Action::DeleteRoom { room } => self.call(Method::DELETE, &path_of(&["rooms", &room]), None).await,
            Action::PostToRoom { room, text, id } => {
                let mut message = json!({ "text": text });
                if let Some(id) = id {
                    message["id"] = id.into();
                }
                self.call(Method::POST, &path_of(&["rooms", &room, "messages"]), Some(message)).await
            }
            Action::StopRoom { room } => self.call(Method::POST, &path_of(&["rooms", &room, "stop"]), nothing()).await,
            Action::ListSubagents { agent } => self.call(Method::GET, &subagents_of(&agent), None).await,
            Action::StopSubagent { id } => self.call(Method::POST, &path_of(&["subagents", &id, "stop"]), nothing()).await,
        }
    }

    /// Holds the lock of `open_session` from the first session to the answer, so a Bot that is deleted or reset meanwhile
    /// waits, and is not given a new session by this sync.
    async fn sync_agents(&self, bots: &[Bot]) -> Result<Value, ApiError> {
        if self.sessions.is_home() {
            return Err(ApiError::Refused("Save bots through your Skydocked Home profile.".into()));
        }
        let _one_at_a_time = self.opening.lock().await;
        let mut repaired = false;
        loop {
            let mut agents = Vec::new();
            for Bot { id, name, about, instructions, selection } in bots {
                let session = match self.sessions.get(id) {
                    Some(session) => session,
                    None => self.create_session(id, name).await?,
                };
                let mut agent =
                    json!({ "id": id, "name": name, "instructions": instructions, "selection": selection, "sessionId": session });
                if let Some(about) = about {
                    agent["about"] = json!(about);
                }
                agents.push(agent);
            }
            match self.call(Method::PUT, &path_of(&["agents"]), Some(json!({ "agents": agents }))).await {
                Err(ApiError::Missing(_)) if !repaired => {
                    repaired = true;
                    self.replace_unknown_sessions(bots).await?;
                }
                Ok(reply) => {
                    if let Some(created) = reply["created"].as_array() {
                        for bot in created {
                            let (Some(id), Some(session)) = (bot["id"].as_str(), bot["sessionId"].as_str()) else {
                                return Err(ApiError::Refused("The new Bot has no chat.".into()));
                            };
                            self.sessions.set(id, session)?;
                        }
                    }
                    return Ok(reply);
                }
                Err(error) => return Err(error),
            }
        }
    }

    async fn replace_unknown_sessions(&self, bots: &[Bot]) -> Result<(), ApiError> {
        for Bot { id, name, .. } in bots {
            let Some(session) = self.sessions.get(id) else { continue };
            match self.last_seq(&session).await {
                Err(ApiError::Missing(_)) => drop(self.create_session(id, name).await?),
                answer => drop(answer?),
            }
        }
        Ok(())
    }
}
