use std::time::Duration;

use base64::{Engine as _, prelude::BASE64_STANDARD};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    agentd::{ApiError, Client, path_of, understood},
    providers::KeyStatus,
};

/// agentd gives a provider three minutes, so its reason arrives before this limit.
const TEXT_WITHIN: Duration = Duration::from_secs(200);

#[derive(Debug, Deserialize, Serialize)]
pub struct SpeechProvider {
    pub id: String,
    pub name: String,
    pub model: String,
    pub key: Option<KeyStatus>,
}

#[derive(Deserialize)]
struct SpeechProviders {
    providers: Vec<SpeechProvider>,
}

#[derive(Deserialize)]
struct Transcript {
    text: String,
}

impl Client {
    pub async fn speech_providers(&self) -> Result<Vec<SpeechProvider>, ApiError> {
        let answer: SpeechProviders = understood(self.call(Method::GET, "/v1/speech-providers", None).await?)?;
        Ok(answer.providers)
    }

    pub async fn save_speech_key(&self, provider: &str, value: &str) -> Result<SpeechProvider, ApiError> {
        understood(self.call(Method::PUT, &key_path(provider), Some(json!({ "value": value }))).await?)
    }

    pub async fn delete_speech_key(&self, provider: &str) -> Result<SpeechProvider, ApiError> {
        understood(self.call(Method::DELETE, &key_path(provider), None).await?)
    }

    pub(crate) async fn transcribe(&self, provider: &str, wav: &[u8]) -> Result<String, ApiError> {
        let asked = json!({ "provider": provider, "sound": BASE64_STANDARD.encode(wav) });
        let answer: Transcript = understood(self.call_within(TEXT_WITHIN, Method::POST, "/v1/transcriptions", Some(asked)).await?)?;
        Ok(answer.text)
    }
}

fn key_path(provider: &str) -> String {
    path_of(&["speech-providers", provider, "key"])
}
