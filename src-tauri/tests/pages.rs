use std::{fs, path::Path, time::Duration};

use reqwest::Method;
use serde_json::{Value, json};
use skydocked_desktop::{
    agentd::{ApiError, Client, Launch, Link, supervise},
    pages::{Format, Theme},
    store::Sessions,
};
use tokio::{sync::watch, time::timeout};

const SOON: Duration = Duration::from_secs(20);

#[tokio::test(flavor = "multi_thread")]
async fn a_page_that_a_bot_wrote_is_opened_exported_and_shared() {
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

    assert!(matches!(client.page("page_none", None, Theme::Dark).await, Err(ApiError::Missing(_))));

    let read = |name: &str| fs::read_to_string(home.path().join("agentd").join(name)).unwrap();
    let address = serde_json::from_str::<Value>(&read("endpoint.json")).unwrap()["url"].as_str().unwrap().to_owned();
    let token = read("token");
    let ask = async |method: Method, path: &str, body: Value| -> Value {
        let request = reqwest::Client::new().request(method, format!("{address}{path}")).bearer_auth(token.trim()).json(&body);
        request.send().await.unwrap().json().await.unwrap()
    };
    let session = ask(Method::POST, "/v1/sessions", json!({})).await["id"].as_str().unwrap().to_owned();
    let message = json!({ "text": r#"call write_page {"title":"Plan","content":"Buy **tea**"}"# });
    ask(Method::POST, &format!("/v1/sessions/{session}/messages"), message).await;
    let id = timeout(SOON, async {
        loop {
            let listed = ask(Method::GET, "/v1/pages", json!({})).await;
            if let Some(id) = listed["pages"][0]["id"].as_str() {
                break id.to_owned();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    let page = client.page(&id, Some(1), Theme::Dark).await.unwrap();
    assert_eq!((page.shown.version, page.latest, page.revisions.len(), page.share), (1, 1, 1, None));
    assert!(page.html.contains("<strong>tea</strong>") && page.html.contains(r#"data-theme="dark""#));
    let file = client.export_page(&id, 1, Format::Markdown).await.unwrap();
    assert_eq!((file.name.as_str(), file.text.as_str()), ("plan-v1.md", "Buy **tea**"));
    assert!(client.share_page(&id, true).await.unwrap().unwrap().url.starts_with("http://127.0.0.1:"));
    assert_eq!(client.share_page(&id, false).await.unwrap(), None);

    quit.send_replace(true);
    timeout(SOON, supervisor).await.unwrap().unwrap();
}
