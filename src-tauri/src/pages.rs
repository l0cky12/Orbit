use reqwest::Method;
use serde::{Deserialize, Serialize};
use url::form_urlencoded;

use crate::agentd::{ApiError, Client, path_of, understood};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub id: String,
    pub version: u32,
    pub title: String,
    pub updated_at: String,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    pub path: String,
    pub url: String,
    pub tailscale_url: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Page {
    #[serde(flatten)]
    pub shown: Revision,
    pub latest: u32,
    pub html: String,
    pub revisions: Vec<Revision>,
    pub share: Option<Share>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PageFile {
    pub name: String,
    pub r#type: String,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Markdown,
    Html,
}

#[derive(Deserialize)]
struct Shared {
    share: Option<Share>,
}

fn with_query(path: &str, version: Option<u32>, name: &str, value: &str) -> String {
    let mut query = form_urlencoded::Serializer::new(String::new());
    query.append_pair(name, value);
    if let Some(version) = version {
        query.append_pair("version", &version.to_string());
    }
    format!("{path}?{}", query.finish())
}

impl Client {
    /// The newest version, unless `version` names an older one.
    pub async fn page(&self, id: &str, version: Option<u32>, theme: Theme) -> Result<Page, ApiError> {
        let theme = match theme {
            Theme::Light => "light",
            Theme::Dark => "dark",
        };
        understood(self.call(Method::GET, &with_query(&path_of(&["pages", id]), version, "theme", theme), None).await?)
    }

    pub async fn export_page(&self, id: &str, version: u32, format: Format) -> Result<PageFile, ApiError> {
        let format = match format {
            Format::Markdown => "markdown",
            Format::Html => "html",
        };
        understood(self.call(Method::GET, &with_query(&path_of(&["pages", id, "export"]), Some(version), "format", format), None).await?)
    }

    pub async fn share_page(&self, id: &str, is_shared: bool) -> Result<Option<Share>, ApiError> {
        let method = if is_shared { Method::PUT } else { Method::DELETE };
        Ok(understood::<Shared>(self.call(method, &path_of(&["pages", id, "share"]), None).await?)?.share)
    }
}
