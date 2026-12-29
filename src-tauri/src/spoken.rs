use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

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

    pub async fn speech(&self, provider: PlaybackProvider, voice: &str, text: &str) -> Result<Vec<u8>, ApiError> {
        self.sound("/v1/voice/speech", json!({ "provider": provider, "voice": voice, "text": text })).await
    }

    /// agentd keeps the sound, so only the first request for a voice costs anything.
    pub async fn voice_sample(&self, provider: PlaybackProvider, voice: &str) -> Result<Vec<u8>, ApiError> {
        self.sound("/v1/voice/sample", json!({ "provider": provider, "voice": voice })).await
    }

    async fn sound(&self, path: &str, asked: Value) -> Result<Vec<u8>, ApiError> {
        Ok(self.answer_within(SPOKEN_WITHIN, Method::POST, path, Some(asked)).await?.bytes().await?.into())
    }

    /// The voices of each account, by provider.
    pub async fn hosted_voices(&self) -> Result<Value, ApiError> {
        Ok(self.call(Method::GET, "/v1/voice/voices", None).await?["voices"].take())
    }
}
