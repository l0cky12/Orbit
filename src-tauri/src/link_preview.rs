use reqwest::Method;
use serde::{Deserialize, Serialize};
use url::form_urlencoded;

use crate::agentd::{ApiError, Client, understood};

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct LinkPreview {
    pub url: String,
    pub domain: String,
    pub title: String,
    pub description: String,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
pub struct PreviewAnswer {
    pub url: String,
    pub preview: Option<LinkPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl Client {
    pub async fn link_preview(&self, url: &str) -> Result<PreviewAnswer, ApiError> {
        let query = form_urlencoded::Serializer::new(String::new()).append_pair("url", url).finish();
        understood(self.call(Method::GET, &format!("/v1/link-preview?{query}"), None).await?)
    }
}
