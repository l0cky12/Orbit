use std::{collections::HashMap, time::Duration};

use futures_util::FutureExt;
use reqwest::Method;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use tokio::time::{Instant, sleep_until};

use crate::{
    agentd::{ApiError, Client, Decision, Link, path_of, understood},
    triggers::{Condition, Source},
};

/// agentd has no stream of routines, so a run that starts on its schedule is seen by asking.
const REFRESH: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Schedule {
    Cron {
        expression: String,
        /// agentd uses its own timezone when none is sent.
        #[serde(skip_serializing_if = "Option::is_none")]
        timezone: Option<String>,
    },
    Interval {
        every_seconds: u64,
    },
    /// An outside event starts the routine instead of the clock.
    Event {
        source: Source,
        #[serde(default)]
        filter: Vec<Condition>,
        #[serde(default)]
        cooldown_seconds: u32,
        #[serde(default = "usual_runs_per_hour")]
        max_runs_per_hour: u32,
    },
}

fn usual_runs_per_hour() -> u32 {
    10
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineChange {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_updated_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule: Option<Schedule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_alerts: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineHealth {
    pub incident: Option<String>,
    pub checked_at: Option<String>,
    pub blocked_by: Option<String>,
    pub skipped: u64,
    pub through: u64,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health: Option<RoutineHealth>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub bot_id: Option<String>,
    pub title: String,
    pub prompt: String,
    pub schedule: Schedule,
    pub paused: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub restricted_read: bool,
    #[serde(default)]
    pub change_alerts: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison_value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_run_at: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Running,
    WaitingApproval,
    Completed,
    Stopped,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    Schedule,
    Manual,
    Event,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub routine_id: String,
    pub session_id: String,
    pub started_at: String,
    pub outcome: Outcome,
    pub trigger: Trigger,
    pub reason: String,
    /// An agentd from before this field leaves it out.
    #[serde(default)]
    pub reply: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alert_generation: Option<String>,
}

/// Every routine that agentd has, and their latest runs with the newest first.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Listing {
    pub routines: Vec<Routine>,
    pub runs: Vec<Run>,
}

const MAX_HISTORIES_PER_REQUEST: usize = 16;

fn histories_path(routines: &[Routine]) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    for routine in routines.iter().take(MAX_HISTORIES_PER_REQUEST) {
        query.append_pair("routine", &routine.id);
    }
    format!("/v1/routine-runs?{}", query.finish())
}

impl Client {
    async fn list<T: DeserializeOwned>(&self, path: &str, field: &str) -> Result<Vec<T>, ApiError> {
        understood(self.call(Method::GET, path, None).await?[field].take())
    }

    async fn owned_routines(&self) -> Result<(Vec<Routine>, bool), ApiError> {
        let _not_while_one_is_made = self.opening.lock().await;
        let mut answer = self.call(Method::GET, "/v1/routines?capabilities=1", None).await?;
        let mut routines: Vec<Routine> = understood(answer["routines"].take())?;
        let forgotten = self.sessions.forgotten_routines();
        routines.retain(|routine| !forgotten.contains(&routine.id));
        if !self.sessions.is_home() {
            let mut missing = Vec::new();
            for routine in &mut routines {
                if routine.bot_id.is_none() {
                    routine.bot_id = self.sessions.bot_of(&routine.id);
                    if answer["restoreOwners"] == true
                        && let Some(bot) = &routine.bot_id
                    {
                        missing.push(json!({ "routineId": routine.id, "botId": bot }));
                    }
                }
            }
            for owners in missing.chunks(200) {
                // A move to Skydocked Home can pause writes. Keep the listing and retry missing owners on the next refresh.
                if self.call(Method::POST, "/v1/routine-owners", Some(json!(owners))).await.is_err() {
                    break;
                }
            }
        }
        Ok((routines, answer["batchHistories"] == true))
    }

    pub async fn routines(&self) -> Result<Listing, ApiError> {
        let mut listing = Listing { routines: Vec::new(), runs: Vec::new() };
        let (routines, batch) = self.owned_routines().await?;
        let mut remaining = routines.into_iter();
        while batch && remaining.len() > 1 {
            let path = histories_path(remaining.as_slice());
            let mut histories: HashMap<String, Vec<Run>> = match self.call(Method::GET, &path, None).await {
                Ok(mut answer) => understood(answer["histories"].take())?,
                // The daemon may have restarted on an older version since the list request.
                Err(ApiError::Missing(_)) => break,
                Err(error) => return Err(error),
            };
            for routine in remaining.by_ref().take(MAX_HISTORIES_PER_REQUEST) {
                // A deletion between requests omits the key. An empty history still has one.
                if let Some(runs) = histories.remove(&routine.id) {
                    listing.runs.extend(runs);
                    listing.routines.push(routine);
                }
            }
        }
        for routine in remaining {
            match self.list(&path_of(&["routines", &routine.id, "runs"]), "runs").await {
                Ok(runs) => {
                    listing.runs.extend(runs);
                    listing.routines.push(routine);
                }
                Err(ApiError::Missing(_)) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(listing)
    }

    /// Set before the window can follow the run, so an end cannot arrive before it is known.
    fn note_lone_run(&self, listing: &Listing) {
        let mut going = listing.runs.iter().filter(|run| matches!(run.outcome, Outcome::Running | Outcome::WaitingApproval));
        let lone = going.next().filter(|run| run.trigger == Trigger::Manual && going.next().is_none());
        *self.lone_run.lock().unwrap() = lone.map(|run| run.session_id.clone());
    }

    /// The only run that the list shows as going is listed again at once when it ends, and once. The refresh keeps its time.
    /// Several runs going at once, a run that was not asked for, and a replayed end wait for the refresh.
    pub(crate) fn list_run_end(&self, session: &str) {
        if self.lone_run.lock().unwrap().take_if(|lone| lone == session).is_some() {
            self.run_ended.notify_one();
        }
    }

    pub async fn follow_routines(&self, mut emit: impl FnMut(Listing)) {
        let mut link = self.link();
        let mut last = None;
        let mut kept = None;
        while link.wait_for(|link| matches!(link, Link::Connected(_))).await.is_ok() {
            match self.routines().await {
                Ok(listing) if last.as_ref() != Some(&listing) => {
                    self.note_lone_run(&listing);
                    emit(listing.clone());
                    last = Some(listing);
                }
                Ok(_) => {}
                Err(error) => crate::journal::error("the routines could not be read", &format!("{error:?}")),
            }
            let now = Instant::now();
            let due = kept.take().filter(|due| *due > now).unwrap_or(now + REFRESH);
            tokio::select! {
                biased;
                () = self.routines_changed.notified() => drop(self.run_ended.notified().now_or_never()),
                () = self.run_ended.notified() => kept = Some(due),
                () = sleep_until(due) => {}
            }
        }
    }

    pub async fn create_routine(&self, bot: &str, routine: &RoutineChange) -> Result<String, ApiError> {
        let _one_at_a_time = self.opening.lock().await;
        let mut body = json!(routine);
        if self.sessions.is_home() {
            self.session_of(bot)?;
        }
        body["botId"] = json!(bot);
        let created = match self.call(Method::POST, "/v1/routines", Some(body)).await {
            // A new desktop bot may still be syncing. The next listing will restore its recorded owner.
            Err(ApiError::Missing(_)) if !self.sessions.is_home() => self.call(Method::POST, "/v1/routines", Some(json!(routine))).await?,
            other => other?,
        };
        let made: Routine = understood(created)?;
        self.bind_created_routine(bot, made).await
    }

    pub(crate) async fn bind_created_routine(&self, bot: &str, made: Routine) -> Result<String, ApiError> {
        if let Err(error) = self.sessions.set_routine(&made.id, bot) {
            self.call(Method::DELETE, &path_of(&["routines", &made.id]), None).await?;
            return Err(error.into());
        }
        self.routines_changed.notify_one();
        Ok(made.id)
    }

    pub async fn review_skipped(&self, routine: &str, through: u64) -> Result<(), ApiError> {
        self.call(Method::POST, &path_of(&["routines", routine, "review-skipped"]), Some(json!({ "through": through }))).await?;
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn update_routine(&self, routine: &str, change: &RoutineChange) -> Result<(), ApiError> {
        self.call(Method::PATCH, &path_of(&["routines", routine]), Some(json!(change))).await?;
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn delete_routine(&self, routine: &str, base_updated_at: Option<&str>) -> Result<(), ApiError> {
        let mut path = path_of(&["routines", routine]);
        if let Some(base) = base_updated_at {
            path.push('?');
            path.push_str(&url::form_urlencoded::Serializer::new(String::new()).append_pair("baseUpdatedAt", base).finish());
        }
        match self.call(Method::DELETE, &path, None).await {
            Ok(_) | Err(ApiError::Missing(_)) => self.sessions.routine_deleted(routine)?,
            Err(error) => return Err(error),
        }
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn run_routine(&self, routine: &str) -> Result<Run, ApiError> {
        let run = understood(self.call(Method::POST, &path_of(&["routines", routine, "run"]), None).await?)?;
        self.routines_changed.notify_one();
        Ok(run)
    }

    pub async fn stop_run(&self, session: &str, turn_id: &str) -> Result<(), ApiError> {
        self.stop_in(session, turn_id).await?;
        self.routines_changed.notify_one();
        Ok(())
    }

    pub async fn decide_run(&self, session: &str, call_id: &str, decision: Decision) -> Result<(), ApiError> {
        self.decide_in(session, call_id, decision).await?;
        self.routines_changed.notify_one();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_run_keeps_how_it_started_and_why_it_ended() {
        let answer = json!({
            "id": "turn-1", "routineId": "r1", "trigger": "schedule", "scheduledFor": "2030-01-01T10:05:00.000Z",
            "startedAt": "2030-01-01T10:05:00.000Z", "sessionId": "s1", "outcome": "failed", "reason": "model call failed", "reply": "Tide is high",
        });
        let run: Run = serde_json::from_value(answer).unwrap();
        assert_eq!((run.trigger, run.reason.as_str(), run.reply.as_str()), (Trigger::Schedule, "model call failed", "Tide is high"));
        assert_eq!(serde_json::to_value(&run).unwrap()["trigger"], "schedule");
    }

    #[test]
    fn a_run_from_an_older_agentd_has_no_reply() {
        let answer = json!({
            "id": "turn-1", "routineId": "r1", "trigger": "manual", "scheduledFor": null,
            "startedAt": "2030-01-01T10:05:00.000Z", "sessionId": "s1", "outcome": "running", "reason": "",
        });
        let run: Run = serde_json::from_value(answer).unwrap();
        assert_eq!((run.trigger, run.reply.as_str()), (Trigger::Manual, ""));
    }

    #[test]
    fn a_run_that_an_event_started_says_so() {
        let answer = json!({
            "id": "turn-1", "routineId": "r1", "trigger": "event", "scheduledFor": null,
            "startedAt": "2030-01-01T10:05:00.000Z", "sessionId": "s1", "outcome": "running", "reason": "",
        });
        let run: Run = serde_json::from_value(answer).unwrap();
        assert_eq!(run.trigger, Trigger::Event);
        assert_eq!(serde_json::to_value(&run).unwrap()["trigger"], "event");
    }

    #[test]
    fn an_event_schedule_goes_to_agentd_as_it_came_in_and_keeps_its_defaults() {
        let schedule = json!({
            "kind": "event",
            "source": { "kind": "github", "repository": "owner/name", "topics": ["pull_request", "ci_failure"] },
            "filter": [{ "path": "branch", "op": "is_not", "value": "main" }],
            "cooldownSeconds": 60,
            "maxRunsPerHour": 5,
        });
        let read: Schedule = serde_json::from_value(schedule.clone()).unwrap();
        assert_eq!(serde_json::to_value(&read).unwrap(), schedule);

        let plain: Schedule = serde_json::from_value(json!({ "kind": "event", "source": { "kind": "webhook" } })).unwrap();
        assert_eq!(
            serde_json::to_value(&plain).unwrap(),
            json!({ "kind": "event", "source": { "kind": "webhook", "signing": "standard" }, "filter": [], "cooldownSeconds": 0, "maxRunsPerHour": 10 }),
        );
    }

    #[test]
    fn a_schedule_that_agentd_does_not_know_is_refused_instead_of_guessed() {
        assert!(serde_json::from_value::<Schedule>(json!({ "kind": "event", "source": { "kind": "slack" } })).is_err());
        assert!(
            serde_json::from_value::<Schedule>(
                json!({ "kind": "event", "source": { "kind": "github", "repository": "a/b", "topics": ["star"] } })
            )
            .is_err()
        );
    }
}
