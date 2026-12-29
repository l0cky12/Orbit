use reqwest::Method;
use serde::{Deserialize, Serialize};
use url::form_urlencoded;

use crate::agentd::{ApiError, Client, understood};

const LIMIT: usize = 20;
/// agentd refuses a request line and headers over 16 KiB.
const SESSIONS_PER_REQUEST: usize = 100;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub bot_id: String,
    pub seq: u64,
    /// Every second part is a match.
    pub snippet: Vec<String>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Found {
    pub hits: Vec<Hit>,
    pub total: u64,
}

#[derive(Deserialize)]
struct Answer {
    hits: Vec<AnswerHit>,
    total: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnswerHit {
    session_id: String,
    seq: u64,
    snippet: Vec<String>,
    /// The closest match has the lowest rank.
    rank: f64,
}

impl Client {
    /// Searches the conversation that each Bot has now. agentd also keeps the ones from before a reset.
    pub async fn search_messages(&self, query: &str, bots: &[String]) -> Result<Found, ApiError> {
        let sessions: Vec<_> = bots.iter().filter_map(|bot| Some((self.sessions.get(bot)?, bot))).collect();
        let (mut ranked, mut total) = (Vec::new(), 0);
        for batch in sessions.chunks(SESSIONS_PER_REQUEST) {
            let filter = form_urlencoded::Serializer::new(String::new())
                .append_pair("query", query)
                .append_pair("limit", &LIMIT.to_string())
                .extend_pairs(batch.iter().map(|(session, _)| ("session", session)))
                .finish();
            let answer: Answer = understood(self.call(Method::GET, &format!("/v1/search?{filter}"), None).await?)?;
            ranked.extend(answer.hits);
            total += answer.total;
        }
        ranked.sort_by(|a, b| a.rank.total_cmp(&b.rank).then(b.seq.cmp(&a.seq)));
        ranked.truncate(LIMIT);
        let bot_of = |id: &str| sessions.iter().find(|(session, _)| session == id).map(|(_, bot)| (*bot).clone());
        let hits = ranked
            .into_iter()
            .filter_map(|AnswerHit { session_id, seq, snippet, .. }| Some(Hit { bot_id: bot_of(&session_id)?, seq, snippet }));
        Ok(Found { hits: hits.collect(), total })
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path, time::Duration};

    use tokio::{sync::watch, time::timeout};

    use super::*;
    use crate::{
        agentd::{Launch, Link, Message, supervise},
        store::Sessions,
    };

    #[tokio::test(flavor = "multi_thread")]
    async fn finds_messages_of_current_conversations_only() {
        let main = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/main.js");
        assert!(main.is_file(), "build agentd first: npm run build");
        let home = tempfile::tempdir().unwrap();
        let agentd = home.path().join("agentd");
        fs::create_dir(&agentd).unwrap();
        fs::write(agentd.join("config.json"), r#"{"port":0,"provider":{"kind":"fake"}}"#).unwrap();
        let (link, mut linked) = watch::channel(Link::Connecting);
        let (quit, quitting) = watch::channel(false);
        let client = Client::new(linked.clone(), Sessions::open(home.path().join("sessions.json")).unwrap());
        let supervisor = tokio::spawn(supervise(agentd, Some(Launch::at(main)), home.path().join("agentd.log"), link, quitting));
        // Starting agentd takes several times longer on a busy Windows computer.
        let soon = Duration::from_secs(if cfg!(windows) { 60 } else { 20 });
        timeout(soon, linked.wait_for(|link| matches!(link, Link::Connected(_)))).await.unwrap().unwrap();

        let bots = ["pip".to_owned(), "fern".to_owned(), "new".to_owned()];
        assert_eq!(client.search_messages("tide", &bots).await.unwrap(), Found::default());
        let message = |turn_id, text| Message { turn_id, text, selection: None, instructions: "", skill: None };
        client.send("pip", "Pip", &message("turn-1", "low tide & x=y")).await.unwrap();
        client.send("fern", "Fern", &message("turn-2", "high tide")).await.unwrap();

        assert_eq!(client.search_messages("tide", &bots).await.unwrap().total, 2);
        let found = client.search_messages("tide & x=y", &bots).await.unwrap();
        assert_eq!((found.total, found.hits[0].bot_id.as_str()), (1, "pip"));
        assert_eq!(found.hits[0].snippet.concat(), "low tide & x=y");

        let mut crowd = bots.to_vec();
        for id in 0..400 {
            let bot = format!("idle-{id}");
            client.sessions.set(&bot, &format!("00000000-0000-4000-8000-{id:012}")).unwrap();
            crowd.insert(1, bot);
        }
        let ranked = client.search_messages("tide", &crowd).await.unwrap();
        let order: Vec<_> = ranked.hits.iter().map(|hit| hit.bot_id.as_str()).collect();
        assert_eq!((ranked.total, order), (2, vec!["fern", "pip"]), "the shorter message is the closer match");

        client.forget("pip").await.unwrap();
        let left = client.search_messages("tide", &bots).await.unwrap();
        assert_eq!((left.total, left.hits[0].bot_id.as_str()), (1, "fern"));
        quit.send_replace(true);
        supervisor.await.unwrap();
    }
}
