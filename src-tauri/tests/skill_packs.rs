mod stand_in;

use skydocked_desktop::skills::PackAction;
use serde_json::{Value, json};
use stand_in::Daemon;

#[tokio::test]
async fn the_desktop_sends_only_the_reviewed_choices_to_the_pack_routes() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/skills?allBots=1" => (200, json!({"skills":[],"broken":[]})),
        "POST /v1/skill-packs/preview" => (200, json!({"source":"Review quotes."})),
        _ => (200, json!({"catalogs":[],"downloads":[],"problems":[]})),
    })
    .await;
    let client = &daemon.client;
    client.skills().await.unwrap();
    let preview = json!({"repository":"team/catalog","packId":"editing","version":"v","skillId":"quotes"});
    let download = json!({"kind":"download","repository":"team/catalog","packId":"editing","previous":null,"version":"v","skills":["quotes"],"bots":null});
    let access = json!({"kind":"access","repository":"team/catalog","packId":"editing","previous":"r","skills":["quotes"],"bots":["ada"]});
    let remove = json!({"kind":"remove","repository":"team/catalog","packId":"editing","previous":"s"});
    let action = |value| serde_json::from_value::<PackAction>(value).unwrap();
    client.act_on_skill_packs(action(json!({"kind":"list"}))).await.unwrap();
    client.act_on_skill_packs(action(json!({"kind":"refresh"}))).await.unwrap();
    let mut request = preview.clone();
    request["kind"] = json!("preview");
    let shown = client.act_on_skill_packs(action(request)).await.unwrap();
    assert_eq!(shown["source"], "Review quotes.");
    for decision in [&download, &access, &remove] {
        client.act_on_skill_packs(action(decision.clone())).await.unwrap();
    }
    let expected = [
        ("GET /v1/skills?allBots=1", Value::Null),
        ("GET /v1/skill-packs", Value::Null),
        ("POST /v1/skill-packs/refresh", json!({})),
        ("POST /v1/skill-packs/preview", preview),
        ("POST /v1/skill-packs/decision", download),
        ("POST /v1/skill-packs/decision", access),
        ("POST /v1/skill-packs/decision", remove),
    ];
    assert_eq!(daemon.asked(), expected.map(|(line, body)| (line.to_owned(), body)));
}
