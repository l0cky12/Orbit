use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    agentd::{ApiError, Client, path_of, understood},
    providers::Selection,
};

const CLEANED_WITHIN: Duration = Duration::from_secs(60);
const SPOKEN_WITHIN: Duration = Duration::from_secs(90);

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Transcript {
    pub transcript: String,
    pub draft: String,
    pub words: Vec<String>,
    pub cue: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selection: Option<Selection>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackProvider {
    Xai,
    Gemini,
    Elevenlabs,
    Deepgram,
}

impl Client {
    pub async fn dictionary(&self) -> Result<Vec<String>, ApiError> {
        understood(self.call(Method::GET, "/v1/dictionary", None).await?["words"].take())
    }

    pub async fn add_words(&self, words: &[String]) -> Result<Vec<String>, ApiError> {
        understood(self.call(Method::POST, "/v1/dictionary", Some(json!({ "words": words }))).await?["words"].take())
    }

    pub async fn remove_word(&self, word: &str) -> Result<(), ApiError> {
        self.call(Method::DELETE, &path_of(&["dictionary", word]), None).await.map(drop)
    }

    pub async fn clean_transcript(&self, spoken: &Transcript) -> Result<String, ApiError> {
        let answer = self.call_within(CLEANED_WITHIN, Method::POST, "/v1/voice/cleanup", Some(json!(spoken))).await;
        understood(answer?["text"].take())
    }

    pub async fn speech(&self, provider: PlaybackProvider, text: &str) -> Result<Vec<u8>, ApiError> {
        let asked = json!({ "provider": provider, "text": text });
        let answer = self.answer_within(SPOKEN_WITHIN, Method::POST, "/v1/voice/speech", Some(asked)).await?;
        Ok(answer.bytes().await?.into())
    }

    /// Gives whole 16-bit samples as they arrive. It ends early when nobody takes them any more.
    pub async fn stream_speech(&self, provider: PlaybackProvider, text: &str, mut part: impl FnMut(Vec<u8>) -> bool) -> Result<(), ApiError> {
        let asked = json!({ "provider": provider, "text": text });
        let mut answer = self.answer_within(SPOKEN_WITHIN, Method::POST, "/v1/voice/speech?stream=1", Some(asked)).await?;
        let mut waiting = Vec::new();
        while let Some(chunk) = answer.chunk().await? {
            waiting.extend_from_slice(&chunk);
            let rest = waiting.split_off(waiting.len() & !1);
            if !waiting.is_empty() && !part(std::mem::replace(&mut waiting, rest)) {
                return Ok(());
            }
        }
        if waiting.is_empty() { Ok(()) } else { Err(ApiError::Refused("The voice sent an incomplete sound.".into())) }
    }
}
