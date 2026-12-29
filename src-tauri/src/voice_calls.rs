//! Voice calls in agentd. The page speaks the answers and sends what was heard. The words of a call never enter the chat.

use reqwest::Method;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::time::sleep;

use crate::{
    agentd::{ApiError, Client, VoiceCall, path_of},
    providers::Selection,
    sse::{RETRY, read_stream},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCall {
    pub bot_id: String,
    pub bot_name: String,
    pub instructions: String,
    pub voice_call: VoiceCall,
    pub selection: Option<Selection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub turn_id: String,
    pub text: String,
    pub heard: Option<String>,
    #[serde(default)]
    pub joins: bool,
    #[serde(default)]
    pub aside: bool,
}

impl Client {
    pub async fn open_voice_call(&self, call: &NewCall) -> Result<String, ApiError> {
        self.open_session(&call.bot_id, &call.bot_name).await?;
        let session = self.session_of(&call.bot_id)?;
        let mut body = json!({ "voiceCall": call.voice_call, "persona": { "id": call.bot_id, "instructions": call.instructions } });
        if let Some(selection) = &call.selection {
            body["selection"] = json!(selection);
        }
        let opened = self.call(Method::POST, &path_of(&["sessions", &session, "voice-calls"]), Some(body)).await?;
        let id = opened["callId"].as_str().ok_or_else(|| ApiError::Refused("agentd returned a call without an id".into()))?;
        Ok(id.to_owned())
    }

    /// Never sends a turn twice, because it could already have started an action.
    pub async fn take_call_turn(&self, call: &str, turn: &Turn) -> Result<(), ApiError> {
        let mut body = json!({ "turnId": turn.turn_id, "text": turn.text, "joins": turn.joins });
        if let Some(heard) = &turn.heard {
            body["heard"] = json!(heard);
        }
        if turn.aside {
            body["aside"] = json!(true);
        }
        self.call(Method::POST, &path_of(&["voice-calls", call, "turns"]), Some(body)).await.map(drop)
    }

    pub async fn end_voice_call(&self, call: &str) -> Result<(), ApiError> {
        match self.call(Method::POST, &path_of(&["voice-calls", call, "end"]), Some(json!({}))).await {
            Err(ApiError::Missing(_)) => Ok(()),
            answer => answer.map(drop),
        }
    }

    pub async fn call_report(&self, call: &str) -> Result<Value, ApiError> {
        self.call(Method::GET, &path_of(&["voice-calls", call, "report"]), None).await
    }

    /// Gives each update once, also across a lost connection, until agentd says that the call is over.
    pub async fn follow_voice_call(&self, call: &str, mut emit: impl FnMut(Value) -> bool) {
        let mut after = 0;
        let mut listening = true;
        while listening {
            match self.open(&format!("{}?after={after}", path_of(&["voice-calls", call, "stream"]))).await {
                Ok(answer) => {
                    read_stream(answer, |received| {
                        for update in received.iter().filter_map(|data| serde_json::from_str::<Value>(data).ok()) {
                            after = update["n"].as_u64().unwrap_or(after);
                            listening = listening && emit(update);
                        }
                    })
                    .await;
                }
                Err(ApiError::Missing(_)) => {
                    emit(json!({ "kind": "over" }));
                    return;
                }
                Err(_) => {}
            }
            sleep(RETRY).await;
        }
    }
}
