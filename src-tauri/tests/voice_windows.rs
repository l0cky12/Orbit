#![cfg(windows)]

use std::sync::Arc;

use orbit_desktop::{
    agentd::{Client, Link},
    store::Sessions,
    voice::{Check, Engine, Voice, downloads::Catalog},
};
use tokio::sync::watch;

#[tokio::test]
async fn windows_reports_missing_recording_support_without_starting_a_program() {
    let home = tempfile::tempdir().unwrap();
    let (_, link) = watch::channel(Link::Connecting);
    let client = Arc::new(Client::new(link, Sessions::open(home.path().join("sessions.json")).unwrap()));
    let voice = Voice::new(home.path().join("models"), Catalog::of_the_page(), vec![], client);
    assert_eq!(voice.microphones().await.unwrap_err(), "Dictation is unavailable on Windows.");
    assert_eq!(voice.start_test(1, &[]).await.unwrap_err(), "Dictation is unavailable on Windows.");
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/inference", server.local_addr().unwrap());
    for id in [2, 3] {
        let engine = Engine::Server { address: address.clone(), model: "small".into() };
        let refused = voice.start_call(id, engine, &[], |_| panic!("a refused call emitted an event"), |_| {}).await.unwrap_err();
        assert_eq!(refused, "Dictation is unavailable on Windows.");
    }
    for address in
        ["https://api.openai.com/v1/audio/transcriptions", "http://192.168.1.4:8080/", "http://localhost.example.com/", "file:///tmp"]
    {
        let engine = Engine::Server { address: address.into(), model: "small".into() };
        let Check::Missing(reason) = voice.status(&engine).await.engine else { panic!("accepted {address}") };
        assert!(reason.contains("Use an http address on this computer"));
        assert!(voice.start(1, engine, &[], |_| {}).await.unwrap_err().contains("Use an http address on this computer"));
    }
}
