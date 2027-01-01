use std::{fs, path::Path, time::Duration};

use skydocked_desktop::{
    agentd::{Client, Launch, Link, supervise},
    link_preview::PreviewAnswer,
    store::Sessions,
};
use tokio::{sync::watch, time::timeout};

const SOON: Duration = Duration::from_secs(20);

#[tokio::test(flavor = "multi_thread")]
async fn a_link_preview_is_asked_of_agentd_which_refuses_a_local_address() {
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

    let answer = client.link_preview("http://127.0.0.1:9/private?a=1&b=2").await.unwrap();
    assert_eq!(
        answer,
        PreviewAnswer { url: "http://127.0.0.1:9/private?a=1&b=2".into(), preview: None, reason: Some("blocked_address".into()) }
    );

    quit.send_replace(true);
    timeout(SOON, supervisor).await.unwrap().unwrap();
}
