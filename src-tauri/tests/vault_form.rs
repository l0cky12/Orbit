mod stand_in;

use std::collections::HashMap;

use serde_json::json;
use skydocked_desktop::agentd::ApiError;
use stand_in::Daemon;

#[tokio::test]
async fn sends_the_values_to_their_form_and_dismisses_it_without_any() {
    let daemon =
        Daemon::answering(
            |line| {
                if line.contains("closed") { (409, json!({ "error": "This form is closed." })) } else { (200, json!({})) }
            },
        )
        .await;
    let values = HashMap::from([("api_key".to_owned(), "sk-dummy-0123456789".to_owned())]);

    daemon.client.answer_vault_form("s1", "call/1", Some(values)).await.unwrap();
    daemon.client.answer_vault_form("s1", "call/1", None).await.unwrap();
    let refused = daemon.client.answer_vault_form("s1", "closed", None).await;

    assert!(matches!(refused, Err(ApiError::Busy(message)) if message == "This form is closed."));
    let expected = [
        ("POST /v1/sessions/s1/vault-forms/call%2F1".to_owned(), json!({ "values": { "api_key": "sk-dummy-0123456789" } })),
        ("POST /v1/sessions/s1/vault-forms/call%2F1/dismiss".to_owned(), json!({})),
        ("POST /v1/sessions/s1/vault-forms/closed/dismiss".to_owned(), json!({})),
    ];
    assert_eq!(daemon.asked(), expected);
}
