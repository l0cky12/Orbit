use std::sync::OnceLock;

use serde::Serialize;
use serde_json::Value;
use tokio::{
    sync::{Notify, watch},
    time::sleep,
};

use crate::{
    agentd::{ApiError, Client, Link},
    question_card::PendingCards,
    sse::{RETRY, read_stream},
};

/// A history comes in parts of at least this many events, and its end in a smaller one.
const HISTORY_PART: usize = 2_000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Update {
    Opening {
        last_seq: u64,
    },
    Events {
        events: Vec<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        live: Option<LiveEvents>,
    },
    Disconnected,
    Cleared,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveEvents {
    session_id: String,
    after: u64,
}

pub async fn follow(client: &Client, bot: &str, mut emit: impl FnMut(Update)) {
    let mut changes = client.sessions.watch();
    let mut opened = false;
    let mut new_session = false;
    loop {
        let session = client.sessions.get(bot);
        // A stale session for a removed Bot would make moved() complete on every iteration.
        if client.sessions.was_removed(bot) {
            // The page loads its other chats after this one, so it has to hear that there is nothing to wait for.
            if !opened {
                emit(Update::Opening { last_seq: 0 });
            }
            return;
        }
        let Some(session) = session else {
            if !opened {
                emit(Update::Opening { last_seq: 0 });
                opened = true;
            }
            moved(client, bot, None, &mut changes).await;
            new_session = true;
            continue;
        };
        let fresh = std::mem::take(&mut new_session);
        tokio::select! {
            () = follow_session(client, &session, &mut opened, Some(fresh), &mut emit) => return,
            () = moved(client, bot, Some(&session), &mut changes) => {
                emit(Update::Cleared);
                if client.sessions.was_removed(bot) {
                    return;
                }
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
        if let Update::Events { events, .. } = &update {
            for event in events {
                cards.note(event);
                last = event["kind"] == "turn_ended" && cards.is_empty();
            }
        }
        emit(update);
        if last {
            ended.notify_one();
            client.list_run_end(session);
        }
    };
    tokio::select! {
        () = follow_session(client, session, &mut opened, None, &mut watch_for_the_end) => {}
        () = ended.notified() => {}
    }
}

async fn moved(client: &Client, bot: &str, from: Option<&str>, changes: &mut watch::Receiver<()>) {
    while client.sessions.get(bot).as_deref() == from && !client.sessions.was_removed(bot) {
        if changes.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

async fn follow_session(client: &Client, session: &str, opened: &mut bool, fresh_bot: Option<bool>, emit: &mut impl FnMut(Update)) {
    let mut link = client.link();
    let mut after = 0;
    let mut fresh = fresh_bot == Some(true);
    while link.wait_for(|link| matches!(link, Link::Connected(_))).await.is_ok() {
        let answer = read_events(client, session, opened, &mut after, fresh_bot.is_some(), fresh, emit).await;
        match answer {
            Err(ApiError::Missing(_)) if !*opened => {
                emit(Update::Opening { last_seq: 0 });
                *opened = true;
            }
            Err(_) if !*opened && fresh_bot.is_some() => emit(Update::Disconnected),
            _ => {}
        }
        fresh = false;
        sleep(RETRY).await;
    }
}

async fn read_events(
    client: &Client,
    session: &str,
    opened: &mut bool,
    after: &mut u64,
    bot: bool,
    fresh: bool,
    emit: &mut impl FnMut(Update),
) -> Result<(), ApiError> {
    let opening = if *opened {
        None
    } else {
        let last_seq = client.last_seq(session).await?;
        emit(Update::Opening { last_seq });
        *opened = true;
        Some(last_seq)
    };
    let answer = client.stream(session, *after).await?;
    // A newly linked conversation can already contain the message this window just sent.
    // On reconnect, everything already recorded when the stream opens is catch-up.
    let boundary = OnceLock::new();
    if let Some(after) = if fresh { Some(0) } else { opening } {
        let _ = boundary.set(after);
    }
    let live = || boundary.get().filter(|_| bot).map(|after| LiveEvents { session_id: session.to_owned(), after: *after });
    let mut held: Vec<Value> = Vec::new();
    let reading = read_stream(answer, |received| {
        held.extend(received.iter().filter_map(|data| serde_json::from_str::<Value>(data).ok()));
        let Some(last) = held.last().and_then(|event| event["seq"].as_u64()) else { return };
        // The page shows a history once it is complete, and gets there sooner without an update for each network chunk.
        if opening.is_some_and(|end| last < end) && held.len() < HISTORY_PART {
            return;
        }
        *after = last;
        emit(Update::Events { events: std::mem::take(&mut held), live: live() });
    });
    // Chat events must not wait for this request. Until it answers, they count as catch-up.
    let find_boundary = async {
        if bot
            && boundary.get().is_none()
            && let Ok(after) = client.last_seq(session).await
        {
            let _ = boundary.set(after);
        }
        std::future::pending::<()>().await;
    };
    tokio::select! {
        _ = reading => {}
        () = find_boundary => {}
    }
    if let Some(last) = held.last().and_then(|event| event["seq"].as_u64()) {
        *after = last;
        emit(Update::Events { events: held, live: live() });
    }
    if bot {
        emit(Update::Disconnected);
    }
    Ok(())
}
