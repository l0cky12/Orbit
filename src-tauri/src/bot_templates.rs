use std::time::Duration;

use reqwest::{Client, StatusCode, header::CONTENT_TYPE, redirect::Policy};
use serde_json::Value;

const LIMIT: usize = 64 * 1024;
const UNAVAILABLE: &str = "Could not download the template. Check your connection and try Add bot again.";
const CHANGED: &str = "This template is unavailable. Refresh the catalog and try Add bot again.";

fn address(id: &str) -> Result<String, String> {
    if id.len() > 80 || !id.split('-').all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())) {
        return Err(CHANGED.into());
    }
    Ok(format!("https://www.skydocked.com/v1/bots/{id}.json"))
}

pub(crate) async fn download(id: &str) -> Result<Value, String> {
    let url = address(id)?;
    let client = Client::builder().redirect(Policy::none()).timeout(Duration::from_secs(10)).build().map_err(|_| UNAVAILABLE)?;
    let response = client.get(url).send().await.map_err(|_| UNAVAILABLE)?;
    read_record(response).await
}

async fn read_record(mut response: reqwest::Response) -> Result<Value, String> {
    let mime = response.headers().get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or_default();
    if response.status() != StatusCode::OK
        || !mime.split(';').next().is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(CHANGED.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if chunk.len() > LIMIT - bytes.len() {
            return Err(CHANGED.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| CHANGED.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_can_only_name_a_catalog_entry() {
        assert_eq!(address("new-bot-2").unwrap(), "https://www.skydocked.com/v1/bots/new-bot-2.json");
        for id in ["", "-new", "a--b", "a-", "../other", "a?from=x", "https://other", "a%2fb", &"a".repeat(81)] {
            assert!(address(id).is_err());
        }
    }

    #[tokio::test]
    async fn only_bounded_json_responses_are_accepted() {
        let response = |status: u16, mime: &str, body: &str| {
            tauri::http::Response::builder().status(status).header(CONTENT_TYPE, mime).body(body.to_owned()).unwrap().into()
        };
        let json = "application/json; charset=utf-8";
        assert!(read_record(response(200, json, "{}")).await.is_ok());
        assert!(read_record(response(302, json, "{}")).await.is_err());
        assert!(read_record(response(404, json, "{}")).await.is_err());
        assert!(read_record(response(200, "text/html", "{}")).await.is_err());
        assert!(read_record(response(200, json, "{")).await.is_err());
        assert!(read_record(response(200, json, &format!("{}0", " ".repeat(LIMIT)))).await.is_err());
    }

    #[tokio::test]
    #[ignore = "requires the live catalog"]
    async fn published_record() {
        let record = download("researchy").await.unwrap();
        assert_eq!(record["id"], "researchy");
        assert_eq!(record["schemaVersion"], 1);
    }
}
