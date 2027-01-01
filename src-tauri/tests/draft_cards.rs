use std::{collections::BTreeMap, fs, path::Path, sync::Mutex, time::Duration};

use skydocked_desktop::{
    agentd::{ApiError, Client, Launch, Link, Message, supervise},
    draft_cards::{Draft, DraftState},
    follow::{Update, follow},
    store::Sessions,
};
use serde_json::Value;
use tokio::{sync::watch, time::timeout};

const SOON: Duration = Duration::from_secs(20);
const CALL: &str = r##"call draft_external_message {"slack":{"target":"#team","body":"Standup moved to ten."}}"##;

async fn made_card(client: &Client, bot: &str) -> String {
    let made = Mutex::new(None);
    let look = follow(client, bot, |update| {
        let Update::Events { events, .. } = update else { return };
        let output = events.iter().find(|event| event["kind"] == "tool_result").and_then(|event| event["output"].as_str());
        if let Some(output) = output {
            let answer: Value = serde_json::from_str(output).unwrap();
            *made.lock().unwrap() = answer["draftCard"].as_str().map(str::to_owned);
        }
    });
    let done = async {
        while made.lock().unwrap().is_none() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(SOON, async {
        tokio::select! { () = look => {}, () = done => {} }
    })
    .await
    .unwrap();
    made.into_inner().unwrap().unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_draft_card_is_edited_sent_and_discarded_through_agentd() {
    let home = tempfile::tempdir().unwrap();
    fs::create_dir(home.path().join("agentd")).unwrap();
    fs::write(home.path().join("agentd/config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
    let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
    assert!(built.is_file(), "build agentd first: npm run build");

    let (link, linked) = watch::channel(Link::Connecting);
    let (quit, quitting) = watch::channel(false);
    let launch = Some(Launch::at(built));
    let supervisor = tokio::spawn(supervise(home.path().join("agentd"), launch, home.path().join("agentd.log"), link, quitting));
    timeout(SOON, linked.clone().wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
    let client = Client::new(linked, Sessions::open(home.path().join("sessions.json")).unwrap());

    client.send("juno", "Juno", &Message { turn_id: "turn-1", text: CALL, selection: None, instructions: "", skill: None }).await.unwrap();
    let id = made_card(&client, "juno").await;
    let card = client.draft_card(&id).await.unwrap();
    assert_eq!((card.state, card.revision), (DraftState::Pending, 0));

    let edited =
        Draft::Slack { workspace: None, target: "#team".into(), thread_ts: String::new(), body: "Standup moved to eleven.".into() };
    let changes = BTreeMap::from([("body".to_owned(), "Standup moved to eleven.".to_owned())]);
    let saved = client.save_draft_card(&id, &changes, card.revision).await.unwrap();
    assert_eq!(saved.draft, edited);

    assert!(matches!(client.send_draft_card(&id, &edited, 0).await, Err(ApiError::Busy(reason)) if reason.contains("another device")));

    assert!(
        matches!(client.review_draft_card(&id, &edited, saved.revision).await, Err(ApiError::Refused(reason)) if reason.contains("Slack posting is unavailable"))
    );

    assert!(matches!(client.save_draft_card(&id, &changes, 0).await, Err(ApiError::Busy(_))));
    assert!(matches!(client.discard_draft_card(&id, 0).await, Err(ApiError::Busy(_))));
    assert_eq!(client.discard_draft_card(&id, saved.revision).await.unwrap().state, DraftState::Discarded);
    assert!(matches!(client.draft_card("nope").await, Err(ApiError::Missing(_))));

    quit.send_replace(true);
    timeout(SOON, supervisor).await.unwrap().unwrap();
}
