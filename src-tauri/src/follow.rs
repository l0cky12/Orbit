use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tokio::{
    sync::{Notify, watch},
    time::{sleep, timeout},
};

use crate::{
    agentd::{ApiError, Client, Link},
    question_card::PendingCards,
    sse::Parser,
};

const RETRY: Duration = Duration::from_millis(500);
const SILENT_FOR: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Update {
    Opening { last_seq: u64 },
    Events { events: Vec<Value> },
    Cleared,
}

pub async fn follow(client: &Client, bot: &str, mut emit: impl FnMut(Update)) {
    let mut changes = client.sessions.watch();
    let mut opened = false;
    loop {
        let Some(session) = client.sessions.get(bot) else {
            if !opened {
                emit(Update::Opening { last_seq: 0 });
                opened = true;
            }
            moved(client, bot, None, &mut changes).await;
            continue;
        };
        tokio::select! {
            () = follow_session(client, &session, &mut opened, &mut emit) => return,
            () = moved(client, bot, Some(&session), &mut changes) => {
                emit(Update::Cleared);
                opened = false;
            }
        }
    }
}

pub async fn follow_run(client: &Client, session: &str, mut emit: impl FnMut(Update)) {
    let ended = Notify::new();
    let mut opened = false;
    let mut cards = PendingCards::default();
    let mut watch_for_the_end = |update: Update| {
        let mut last = false;
        if let Update::Events { events } = &update {
            for event in events {
                cards.note(event);
                last = event["kind"] == "turn_ended" && cards.is_empty();
            }
        }
        emit(update);
        if last {
            ended.notify_one();
        }
    };
    tokio::select! {
        () = follow_session(client, session, &mut opened, &mut watch_for_the_end) => {}
        () = ended.notified() => {}
    }
}

async fn moved(client: &Client, bot: &str, from: Option<&str>, changes: &mut watch::Receiver<()>) {
    while client.sessions.get(bot).as_deref() == from {
        if changes.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

async fn follow_session(client: &Client, session: &str, opened: &mut bool, emit: &mut impl FnMut(Update)) {
    let mut link = client.link();
    let mut after = 0;
    while link.wait_for(|link| matches!(link, Link::Connected(_))).await.is_ok() {
        if let Err(ApiError::Missing(_)) = read_events(client, session, opened, &mut after, emit).await
            && !*opened
        {
            emit(Update::Opening { last_seq: 0 });
            *opened = true;
        }
        sleep(RETRY).await;
    }
}

async fn read_events(
    client: &Client,
    session: &str,
    opened: &mut bool,
    after: &mut u64,
    emit: &mut impl FnMut(Update),
) -> Result<(), ApiError> {
    if !*opened {
        let last_seq = client.last_seq(session).await?;
        emit(Update::Opening { last_seq });
        *opened = true;
    }
    let mut answer = client.stream(session, *after).await?;
    let mut parser = Parser::default();
    while let Ok(Some(chunk)) = timeout(SILENT_FOR, answer.chunk()).await.unwrap_or(Ok(None)) {
        let events: Vec<Value> = parser.feed(&chunk).iter().filter_map(|data| serde_json::from_str(data).ok()).collect();
        let Some(last) = events.last().and_then(|event| event["seq"].as_u64()) else { continue };
        *after = last;
        emit(Update::Events { events });
    }
    Ok(())
}
