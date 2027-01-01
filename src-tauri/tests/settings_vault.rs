mod stand_in;

use serde_json::{Value, json};
use stand_in::{Daemon, TOKEN};

fn entry(id: &str, details: Value) -> Value {
    let mut entry = json!({ "id": id, "title": id, "updatedAt": "2026-12-25T10:00:00.000Z", "lastUsed": null, "isWeak": false });
    entry.as_object_mut().unwrap().extend(details.as_object().unwrap().clone());
    entry
}

fn overview() -> Value {
    let address =
        json!({ "street": "1 Main St", "street2": "", "city": "Springfield", "region": "IL", "postalCode": "62701", "country": "US" });
    json!({
        "entries": [
            entry("OPENAI_API_KEY", json!({ "category": "api_key", "provider": "openai", "lastUsed": { "by": "Scout", "at": "2026-12-25T10:00:00.000Z" } })),
            entry("GitHub", json!({ "category": "login", "url": "https://github.com", "username": "ana", "hasTotp": true })),
            entry("Ana", json!({ "category": "contact", "email": "ana@example.com", "phone": "", "shipping": address, "billing": null })),
            entry("Visa", json!({ "category": "card", "last4": "4242", "cardholder": "Ana", "expiry": "08/29", "billingZip": "62701" })),
        ],
        "presets": [{ "id": "openai", "label": "OpenAI", "keyName": "OPENAI_API_KEY", "keysPage": "https://platform.openai.com/api-keys" }],
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overview_keeps_every_category_and_drops_a_field_that_skydocked_does_not_know() {
    let mut answer = overview();
    answer["entries"][1]["password"] = json!("dummy-password");
    let daemon = Daemon::answering(move |_| (200, answer.clone())).await;
    assert_eq!(serde_json::to_value(daemon.client.vault().await.unwrap()).unwrap(), overview());
    assert_eq!(daemon.asked(), [("GET /v1/vault".to_owned(), Value::Null)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn each_action_asks_its_own_route() {
    let rows = json!([{ "index": 0, "title": "A_KEY", "detail": "", "status": "new", "note": "", "isSuggested": true }]);
    let preview = json!({ "source": "env", "rows": rows });
    let saved = json!({ "added": 1, "updated": 0, "unchanged": 0 });
    let code = json!({ "code": "123456", "secondsLeft": 12, "period": 30 });
    let test = json!({ "result": "works", "message": "OpenAI accepted this key." });
    let answers = [preview.clone(), saved.clone(), code.clone(), test.clone()];
    let daemon = Daemon::answering(move |line| {
        let [preview, saved, code, test] = &answers;
        match line {
            line if line.ends_with("/preview") => (200, preview.clone()),
            line if line.ends_with("/import") || line.ends_with("/restore") => (200, saved.clone()),
            line if line.ends_with("/code") => (200, code.clone()),
            line if line.ends_with("/test") => (200, test.clone()),
            line if line.ends_with("/backup") => (200, json!({ "bundle": "sealed" })),
            _ => (200, json!({})),
        }
    })
    .await;
    let client = &daemon.client;
    let key = json!({ "category": "api_key", "name": "A_KEY", "value": "dummy-value" });
    client.set_vault_lock(true).await.unwrap();
    client.add_vault_entry(key.clone()).await.unwrap();
    client.update_vault_entry("one", json!({ "value": "dummy-other" })).await.unwrap();
    client.delete_vault_entry("one").await.unwrap();
    assert_eq!(serde_json::to_value(client.test_vault_key("one").await.unwrap()).unwrap(), test);
    assert_eq!(serde_json::to_value(client.vault_code("one").await.unwrap()).unwrap(), code);
    assert_eq!(serde_json::to_value(client.preview_vault_import("A_KEY=1").await.unwrap()).unwrap(), preview);
    assert_eq!(serde_json::to_value(client.import_to_vault("A_KEY=1", &[0, 2], &[2]).await.unwrap()).unwrap(), saved);
    assert_eq!(client.back_up_vault("a passphrase").await.unwrap(), "sealed");
    assert_eq!(serde_json::to_value(client.restore_vault("sealed", "a passphrase").await.unwrap()).unwrap(), saved);
    let asked = [
        ("PUT /v1/vault/lock", json!({ "locked": true })),
        ("POST /v1/vault/entries", key),
        ("PATCH /v1/vault/entries/one", json!({ "value": "dummy-other" })),
        ("DELETE /v1/vault/entries/one", Value::Null),
        ("POST /v1/vault/entries/one/test", json!({})),
        ("GET /v1/vault/entries/one/code", Value::Null),
        ("POST /v1/vault/import/preview", json!({ "text": "A_KEY=1" })),
        ("POST /v1/vault/import", json!({ "text": "A_KEY=1", "rows": [0, 2], "replace": [2] })),
        ("POST /v1/vault/backup", json!({ "passphrase": "a passphrase" })),
        ("POST /v1/vault/restore", json!({ "bundle": "sealed", "passphrase": "a passphrase" })),
    ];
    assert_eq!(daemon.asked(), asked.map(|(line, body)| (line.to_owned(), body)));
    assert!(daemon.requests.lock().unwrap().iter().all(|request| request.authorization == format!("Bearer {TOKEN}")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_passphrase_gives_the_reason_of_agentd_and_a_deleted_entry_stays_deleted() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/vault/restore" => (400, json!({ "error": "This passphrase does not open the backup. Nothing was changed." })),
        _ => (404, json!({ "error": "This entry is no longer in the Vault." })),
    })
    .await;
    let refused = daemon.client.restore_vault("sealed", "wrong").await.err().unwrap();
    assert_eq!(serde_json::to_value(refused).unwrap()["message"], "This passphrase does not open the backup. Nothing was changed.");
    daemon.client.delete_vault_entry("gone").await.unwrap();
}
