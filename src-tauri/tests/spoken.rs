mod stand_in;

use serde_json::json;
use skydocked_desktop::{
    agentd::ApiError,
    spoken::{PlaybackProvider, Preparation, Transcript},
};
use stand_in::Daemon;

#[tokio::test]
async fn lists_adds_and_removes_shared_words() {
    let daemon = Daemon::answering(|line| match line {
        "GET /v1/dictionary" => (200, json!({ "words": ["Skydocked"] })),
        "POST /v1/dictionary" => (201, json!({ "words": ["Skydocked", "C# / .NET"] })),
        "DELETE /v1/dictionary/C%23%20%2F%20.NET" => (200, json!({ "removed": true })),
        _ => (400, json!({ "error": "not expected" })),
    })
    .await;

    assert_eq!(daemon.client.dictionary().await.unwrap(), ["Skydocked"]);
    assert_eq!(daemon.client.add_words(&["C# / .NET".into()]).await.unwrap(), ["Skydocked", "C# / .NET"]);
    daemon.client.remove_word("C# / .NET").await.unwrap();
    assert_eq!(daemon.asked()[1].1, json!({ "words": ["C# / .NET"] }));
}

#[tokio::test]
async fn sends_only_text_for_cleanup() {
    let daemon = Daemon::answering(|_| (200, json!({ "text": "Meet at 4." }))).await;
    let spoken = Transcript {
        transcript: "meet at 3 scratch that 4".into(),
        draft: "Hi. ".into(),
        words: vec!["Skydocked".into()],
        cue: "scratch that".into(),
        instructions: None,
        selection: None,
    };

    assert_eq!(daemon.client.clean_transcript(&spoken).await.unwrap(), "Meet at 4.");
    let sent = json!({ "transcript": "meet at 3 scratch that 4", "draft": "Hi. ", "words": ["Skydocked"], "cue": "scratch that" });
    assert_eq!(daemon.asked(), [("POST /v1/voice/cleanup".into(), sent)]);
}

#[tokio::test]
async fn prepares_a_cleanup_with_only_the_choices_of_the_user() {
    let daemon = Daemon::answering(|_| (200, json!({ "ok": true }))).await;
    daemon.client.prepare_cleanup(&Preparation { instructions: Some("Write in French.".into()), selection: None }).await.unwrap();
    assert_eq!(daemon.asked(), [("POST /v1/voice/cleanup/prepare".into(), json!({ "instructions": "Write in French." }))]);
}

#[tokio::test]
async fn gives_the_audio_or_the_reason_there_is_none() {
    let daemon = Daemon::answering(|_| (200, json!("samples"))).await;
    assert_eq!(daemon.client.speech(PlaybackProvider::Xai, "rex", "Hello").await.unwrap(), b"samples");
    assert_eq!(daemon.client.voice_sample(PlaybackProvider::Deepgram, "aura-2-draco-en").await.unwrap(), b"samples");
    assert_eq!(
        daemon.asked(),
        [
            ("POST /v1/voice/speech".into(), json!({ "provider": "xai", "voice": "rex", "text": "Hello" })),
            ("POST /v1/voice/sample".into(), json!({ "provider": "deepgram", "voice": "aura-2-draco-en" })),
        ]
    );

    let daemon = Daemon::answering(|_| (502, json!({ "error": "Add a Gemini key first." }))).await;
    let refusal = daemon.client.speech(PlaybackProvider::Gemini, "Kore", "Hello").await;
    assert!(matches!(refusal, Err(ApiError::Refused(why)) if why == "Add a Gemini key first."));
}
