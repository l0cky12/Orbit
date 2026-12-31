use std::{fs, path::Path, time::Duration};

use serde_json::json;
use skydocked_desktop::{
    agentd::{ApiError, Client, Launch, Link, supervise},
    browser::{BrowserAction, BrowserView, SiteLogin, SiteLogins},
    store::Sessions,
};
use stand_in::Daemon;
use tokio::{
    sync::{mpsc, watch},
    time::timeout,
};

mod stand_in;

const SOON: Duration = Duration::from_secs(20);

fn page(title: &str) -> BrowserView {
    BrowserView::Page {
        page: "A1".into(),
        url: "https://shop.example/".into(),
        title: title.into(),
        can_go_back: true,
        can_go_forward: false,
        image: "/9j/".into(),
        width: 1280.0,
        height: 900.0,
    }
}

#[tokio::test]
async fn follows_the_live_view_and_starts_again_when_it_ends() {
    let shown = json!({
        "kind": "page", "page": "A1", "url": "https://shop.example/", "title": "Shop",
        "canGoBack": true, "canGoForward": false, "image": "/9j/", "width": 1280, "height": 900,
    });
    let daemon = Daemon::answering(move |line| match line {
        "GET /v1/browser/bots/bot%2F1/stream" => (200, json!(format!(": ping\n\nevent: view\ndata: {shown}\n\n"))),
        _ => (404, json!({ "error": "there is no such endpoint" })),
    })
    .await;
    let (views, mut seen) = mpsc::unbounded_channel();
    let first_four = async {
        let mut all = Vec::new();
        while all.len() < 4 {
            all.push(seen.recv().await.unwrap());
        }
        all
    };
    tokio::select! {
        () = daemon.client.follow_browser("bot/1", |view| views.send(view).unwrap()) => panic!("the view ended"),
        all = timeout(SOON, first_four) => assert_eq!(all.unwrap(), [page("Shop"), BrowserView::Waiting, page("Shop"), BrowserView::Waiting]),
    }
}

#[tokio::test]
async fn sends_what_the_person_does_for_the_page_that_the_person_sees() {
    let daemon = Daemon::answering(|line| match line {
        "POST /v1/browser/bots/pip/actions" => (200, json!({ "done": true })),
        _ => (409, json!({ "error": "the browser shows another page now, so nothing was done" })),
    })
    .await;
    let client = &daemon.client;
    client.act_in_browser("pip", None, &BrowserAction::Open { url: "https://shop.example/".into() }).await.unwrap();
    client.act_in_browser("pip", Some("A1"), &BrowserAction::Back).await.unwrap();
    client.act_in_browser("pip", Some("A1"), &BrowserAction::Scroll { x: 1.5, y: 2.0, delta_x: 0.0, delta_y: -40.0 }).await.unwrap();
    let path = "POST /v1/browser/bots/pip/actions".to_owned();
    assert_eq!(
        daemon.asked(),
        [
            (path.clone(), json!({ "page": null, "action": { "kind": "open", "url": "https://shop.example/" } })),
            (path.clone(), json!({ "page": "A1", "action": { "kind": "back" } })),
            (path, json!({ "page": "A1", "action": { "kind": "scroll", "x": 1.5, "y": 2.0, "deltaX": 0.0, "deltaY": -40.0 } })),
        ]
    );
    let refused = client.act_in_browser("marlow", Some("A1"), &BrowserAction::Reload).await;
    assert!(matches!(refused, Err(ApiError::Busy(why)) if why.contains("another page")));
}

#[tokio::test]
async fn lists_saves_and_deletes_the_logins_for_websites() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/browser/logins" => (200, json!({ "store": "secret-service", "logins": [{ "site": "shop.example", "username": "ada" }] })),
        "PUT /v1/browser/logins/https:%2F%2Fshop.example%2Flogin" => (200, json!({ "site": "shop.example" })),
        "DELETE /v1/browser/logins/shop.example:8443" => (200, json!({ "removed": true })),
        _ => (404, json!({ "error": "there is no login for this site" })),
    })
    .await;
    let client = &daemon.client;
    let logins = vec![SiteLogin { site: "shop.example".into(), username: "ada".into() }];
    assert_eq!(client.site_logins().await.unwrap(), SiteLogins { store: "secret-service".into(), logins });
    client.save_site_login("https://shop.example/login", "ada", "a long password").await.unwrap();
    assert_eq!(daemon.asked()[1].1, json!({ "username": "ada", "password": "a long password" }));
    client.delete_site_login("shop.example:8443").await.unwrap();
    assert!(matches!(client.delete_site_login("other.example").await, Err(ApiError::Missing(_))));
}

#[tokio::test(flavor = "multi_thread")]
async fn agentd_itself_understands_the_requests() {
    let home = tempfile::tempdir().unwrap();
    fs::create_dir(home.path().join("agentd")).unwrap();
    let config = r#"{"port":0,"provider":{"kind":"fake"},"browser":{"path":"/there/is/no/chromium"}}"#;
    fs::write(home.path().join("agentd/config.json"), config).unwrap();
    let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
    assert!(built.is_file(), "build agentd first: npm run build");

    let (link, linked) = watch::channel(Link::Connecting);
    let (quit, quitting) = watch::channel(false);
    let launch = Some(Launch::at(built));
    let supervisor = tokio::spawn(supervise(home.path().join("agentd"), launch, home.path().join("agentd.log"), link, quitting));
    timeout(SOON, linked.clone().wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();
    let client = Client::new(linked, Sessions::open(home.path().join("sessions.json")).unwrap());

    let (views, mut seen) = mpsc::unbounded_channel();
    tokio::select! {
        () = client.follow_browser("pip", |view| views.send(view).unwrap()) => panic!("the view ended"),
        first = timeout(SOON, seen.recv()) => assert_eq!(first.unwrap(), Some(BrowserView::Missing)),
    }
    for action in [
        BrowserAction::Open { url: "https://shop.example/".into() },
        BrowserAction::Reload,
        BrowserAction::Click { x: 1.0, y: 2.0, count: 2 },
        BrowserAction::Scroll { x: 1.0, y: 2.0, delta_x: 0.0, delta_y: 120.0 },
        BrowserAction::Text { text: "é".into() },
        BrowserAction::Key { key: "Enter".into() },
    ] {
        let refused = client.act_in_browser("pip", None, &action).await;
        assert!(matches!(&refused, Err(ApiError::Busy(why)) if why.contains("no Chromium")), "{action:?}: {refused:?}");
    }

    quit.send_replace(true);
    timeout(SOON, supervisor).await.unwrap().unwrap();
}

#[tokio::test]
async fn looks_at_the_browser_setup_and_starts_it_only_when_asked() {
    let daemon = Daemon::answering(|_| (200, json!({ "state": "missing" }))).await;
    for (install, expected, body) in [(false, "GET", json!(null)), (true, "POST", json!({}))] {
        assert_eq!(daemon.client.browser_setup(install).await.unwrap(), json!({ "state": "missing" }));
        assert_eq!(daemon.asked().last(), Some(&(format!("{expected} /v1/browser/setup"), body)));
    }
}
