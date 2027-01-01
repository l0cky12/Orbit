//! Sync has no client or daemon selection of its own. A damaged sync enrollment
//! must never stop a local workspace from opening.
use super::{ANSWER_WITHIN, Connection, Device, Method, Sha256, Value, http_client, json, origin, read_private, write_settings};
use serde::{Deserialize, Serialize};
use sha2::Digest;
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
pub(super) struct Enrollment {
    server: String,
    device: Device,
    session: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Theme {
    Light,
    Dark,
    System,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Density {
    Cozy,
    Compact,
}
#[derive(Debug, Deserialize, Serialize)]
enum Accent {
    #[serde(rename = "Bot color")]
    Bot,
    Red,
    Orange,
    Amber,
    Green,
    Teal,
    Blue,
    Purple,
    Pink,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Appearance {
    theme: Theme,
    density: Density,
    accent: Accent,
    spelling: bool,
    word_wrap: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    revision: u64,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    appearance: Option<Appearance>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct History {
    revision: u64,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    ciphertext: Option<String>,
}

fn sync_device_id(token: &str) -> String {
    Sha256::digest(token.as_bytes())[..8].iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Connection {
    pub(super) fn sync_device(&self) -> Result<Option<Enrollment>, String> {
        let enrollment: Option<Enrollment> = read_private(&self.file.with_file_name("home-sync.json")).map_err(|e| e.to_string())?;
        if let Some(record) = &enrollment
            && (!record.device.token.starts_with("os_")
                || !record.device.valid()
                || origin(&record.server)? != record.server
                || Uuid::parse_str(&record.session).is_err())
        {
            return Err("Invalid Home sync settings.".into());
        }
        Ok(enrollment)
    }

    pub(super) async fn save_sync_device(&self, server: String, device: Device) -> Result<(), String> {
        let record = Enrollment { server, device, session: Uuid::new_v4().to_string() };
        let text = serde_json::to_string(&record).map_err(|e| e.to_string())?;
        if let Err(error) = write_settings(&self.file.with_file_name("home-sync.json"), &text) {
            record.device.revoke(&record.server).await;
            return Err(error.to_string());
        }
        Ok(())
    }

    pub fn sync_status(&self) -> Result<Value, String> {
        let Some(record) = self.sync_device()? else { return Ok(Value::Null) };
        let account = &record.device.account;
        let digest = Sha256::digest(format!("{}\0{}", record.server, account.id));
        let key: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        let device_id = sync_device_id(&record.device.token);
        Ok(json!({"deviceId":device_id,"session":record.session, "server":record.server, "email":account.email, "key":key}))
    }

    fn enrolled(&self, session: &str) -> Result<Enrollment, String> {
        self.sync_device()?.filter(|e| self.local_daemon.is_some() && e.session == session).ok_or_else(|| "disconnected".into())
    }

    /// Keep the original for recovery. Never move a valid session, a directory
    /// or a symlink, even if the page is working from an old error message.
    pub async fn repair_sync(&self) -> Result<(), String> {
        let _guard = self.enrollment.lock().await;
        let path = self.file.with_file_name("home-sync.json");
        if self.local_daemon.is_none() || self.sync_device().is_ok() || !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err("Only a damaged sync enrollment can be set aside.".into());
        }
        let backup = path.with_file_name(format!("home-sync.unreadable-{}", Uuid::new_v4()));
        std::fs::rename(path, backup).map_err(|e| e.to_string())
    }

    pub async fn disconnect_sync(&self, session: &str) -> Result<(), String> {
        let _guard = self.enrollment.lock().await;
        let record = self.enrolled(session)?;
        std::fs::remove_file(self.file.with_file_name("home-sync.json")).map_err(|e| e.to_string())?;
        record.device.revoke(&record.server).await;
        Ok(())
    }

    pub async fn sync(&self, session: &str, snapshot: Option<Snapshot>) -> Result<Snapshot, String> {
        self.exchange(session, "/v1/home/sync", snapshot).await
    }

    pub async fn history(&self, session: &str, change: Option<History>) -> Result<History, String> {
        self.exchange(session, "/v1/home/sync/history", change).await
    }

    async fn exchange<T: Serialize + serde::de::DeserializeOwned>(
        &self,
        session: &str,
        path: &str,
        snapshot: Option<T>,
    ) -> Result<T, String> {
        let record = self.enrolled(session)?;
        let endpoint = record.device.endpoint(&record.server);
        let http = http_client();
        let send = async |request: reqwest::RequestBuilder| -> Result<reqwest::Response, String> {
            let response = request.timeout(ANSWER_WITHIN).send().await.map_err(|_| "offline")?;
            match response.status().as_u16() {
                200 => Ok(response),
                401 | 403 => Err("expired".into()),
                404 => Err("unsupported".into()),
                409 => Err("conflict".into()),
                _ => Err("offline".into()),
            }
        };
        let account: Value = send(endpoint.request(&http, Method::GET, "/v1/home/account")?).await?.json().await.map_err(|_| "offline")?;
        if account["account"]["id"] != record.device.account.id {
            return Err("expired".into());
        }
        self.enrolled(session)?;
        let request = match snapshot {
            Some(body) => endpoint.request(&http, Method::PUT, path)?.json(&body),
            None => endpoint.request(&http, Method::GET, path)?,
        };
        let result = send(request).await?.json().await.map_err(|_| "unsupported")?;
        self.enrolled(session)?;
        Ok(result)
    }
}
