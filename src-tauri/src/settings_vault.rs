use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agentd::{ApiError, Client, path_of, understood};

/// The keyring can ask the user to unlock it, and a provider can take a while to check a key.
const ANSWERED_WITHIN: Duration = Duration::from_secs(120);

/// Only the fields named here reach the WebView, whatever else agentd answers.
#[derive(Debug, Deserialize, Serialize)]
pub struct VaultOverview {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    locked: Option<bool>,
    entries: Vec<Entry>,
    presets: Vec<Preset>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    title: String,
    updated_at: String,
    last_used: Option<Use>,
    is_weak: bool,
    #[serde(flatten)]
    details: Details,
}

#[derive(Debug, Deserialize, Serialize)]
struct Use {
    by: String,
    at: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "category", rename_all = "snake_case", rename_all_fields = "camelCase")]
enum Details {
    ApiKey { provider: Option<String> },
    Login { url: String, username: String, has_totp: bool },
    Contact { email: String, phone: String, shipping: Box<Option<Address>>, billing: Box<Option<Address>> },
    Card { last4: String, cardholder: String, expiry: String, billing_zip: String },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Address {
    street: String,
    street2: String,
    city: String,
    region: String,
    postal_code: String,
    country: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preset {
    id: String,
    label: String,
    key_name: String,
    keys_page: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct KeyTest {
    result: KeyResult,
    message: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum KeyResult {
    Works,
    Refused,
    Unknown,
}

/// It has no `Debug`, so nothing can log the code.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginCode {
    code: String,
    seconds_left: u32,
    period: u32,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ImportPreview {
    source: String,
    rows: Vec<ImportRow>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportRow {
    index: u32,
    title: String,
    detail: String,
    status: RowStatus,
    note: String,
    is_suggested: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum RowStatus {
    New,
    Changed,
    Duplicate,
    Skipped,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Saved {
    added: u32,
    updated: u32,
    unchanged: u32,
}

#[derive(Deserialize, Serialize)]
struct Backup {
    bundle: String,
}

/// agentd checks what the page sends and refuses a field it does not know, so an entry passes as it is.
impl Client {
    pub async fn vault(&self) -> Result<VaultOverview, ApiError> {
        understood(self.ask_vault(Method::GET, &[], None).await?)
    }

    pub async fn set_vault_lock(&self, locked: bool) -> Result<(), ApiError> {
        self.ask_vault(Method::PUT, &["lock"], Some(json!({ "locked": locked }))).await.map(drop)
    }

    pub async fn add_vault_entry(&self, entry: Value) -> Result<(), ApiError> {
        self.ask_vault(Method::POST, &["entries"], Some(entry)).await.map(drop)
    }

    pub async fn update_vault_entry(&self, id: &str, change: Value) -> Result<(), ApiError> {
        self.ask_vault(Method::PATCH, &["entries", id], Some(change)).await.map(drop)
    }

    pub async fn delete_vault_entry(&self, id: &str) -> Result<(), ApiError> {
        match self.ask_vault(Method::DELETE, &["entries", id], None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub async fn test_vault_key(&self, id: &str) -> Result<KeyTest, ApiError> {
        understood(self.ask_vault(Method::POST, &["entries", id, "test"], Some(json!({}))).await?)
    }

    pub async fn vault_code(&self, id: &str) -> Result<LoginCode, ApiError> {
        understood(self.ask_vault(Method::GET, &["entries", id, "code"], None).await?)
    }

    pub async fn preview_vault_import(&self, text: &str) -> Result<ImportPreview, ApiError> {
        understood(self.ask_vault(Method::POST, &["import", "preview"], Some(json!({ "text": text }))).await?)
    }

    pub async fn import_to_vault(&self, text: &str, rows: &[u32], replace: &[u32]) -> Result<Saved, ApiError> {
        understood(self.ask_vault(Method::POST, &["import"], Some(json!({ "text": text, "rows": rows, "replace": replace }))).await?)
    }

    pub async fn back_up_vault(&self, passphrase: &str) -> Result<String, ApiError> {
        Ok(understood::<Backup>(self.ask_vault(Method::POST, &["backup"], Some(json!({ "passphrase": passphrase }))).await?)?.bundle)
    }

    pub async fn restore_vault(&self, bundle: &str, passphrase: &str) -> Result<Saved, ApiError> {
        understood(self.ask_vault(Method::POST, &["restore"], Some(json!({ "bundle": bundle, "passphrase": passphrase }))).await?)
    }

    async fn ask_vault(&self, method: Method, path: &[&str], body: Option<Value>) -> Result<Value, ApiError> {
        self.call_within(ANSWERED_WITHIN, method, &path_of(&[&["vault"], path].concat()), body).await
    }
}

/// Apply the same response projections as the local Vault. Never relay a raw
/// response, including on writes where the desktop does not use the result.
fn home_answer(action: &str, value: Value) -> Result<Value, ApiError> {
    fn project<T: serde::de::DeserializeOwned + Serialize>(value: Value) -> Result<Value, ApiError> {
        let invalid = || ApiError::Refused("Home returned an invalid Vault response. Update your Home server.".into());
        let answer: T = serde_json::from_value(value).map_err(|_| invalid())?;
        serde_json::to_value(answer).map_err(|_| invalid())
    }
    #[derive(Deserialize, Serialize)]
    struct Status {
        initialized: bool,
    }
    #[derive(Deserialize, Serialize)]
    struct Grant {
        session: uuid::Uuid,
    }
    match action {
        "status" => project::<Status>(value),
        "unlock" => project::<Grant>(value),
        "list" => project::<VaultOverview>(value),
        "test" => project::<KeyTest>(value),
        "code" => project::<LoginCode>(value),
        "preview" => project::<ImportPreview>(value),
        "import" | "restore" => project::<Saved>(value),
        "backup" => project::<Backup>(value),
        "add" | "update" | "remove" | "lock" => Ok(Value::Null),
        _ => Err(ApiError::Refused("Unknown Home Vault operation.".into())),
    }
}

impl Client {
    pub async fn home_vault(&self, input: Value) -> Result<Value, ApiError> {
        let action = input["action"].as_str().unwrap_or_default().to_owned();
        let value = self
            .call_within(
                ANSWERED_WITHIN,
                Method::POST,
                "/v1/home/vault",
                Some(json!({ "client": self.vault_client.to_string(), "input": input })),
            )
            .await?;
        home_answer(&action, value)
    }
}

#[test]
fn home_vault_drops_unknown_fields_and_never_echoes_invalid_answers() {
    let answer = json!({"entries": [], "presets": [], "password": "synthetic"});
    assert_eq!(home_answer("list", answer).unwrap(), json!({"entries": [], "presets": []}));
    let bad = home_answer("unlock", json!({"session": "synthetic"})).unwrap_err();
    assert!(!bad.into_message().contains("synthetic"));
}
