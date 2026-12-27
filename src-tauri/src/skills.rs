use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agentd::{ApiError, Client, path_of, understood};

/// A pull reads every file of every skill, which is slow on a busy disk.
const PULL_WITHIN: Duration = Duration::from_secs(45);

/// What the skills page changes. agentd checks the sizes and the slug.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkillText {
    pub name: String,
    pub description: String,
    pub instructions: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct SkillList {
    skills: Vec<Summary>,
    broken: Vec<Broken>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Summary {
    slug: String,
    name: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pack: Option<PackAccess>,
}

#[derive(Debug, Deserialize, Serialize)]
struct PackAccess {
    repository: String,
    id: String,
    bots: PackBots,
}

/// Only an explicit null grants access to every bot. A missing field is an error.
#[derive(Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum PackBots {
    All,
    Selected(Vec<String>),
}

#[derive(Debug, Deserialize, Serialize)]
struct Broken {
    folder: String,
    problem: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Skill {
    slug: String,
    name: String,
    description: String,
    instructions: String,
    files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PulledSkills {
    skills: Vec<PulledSkill>,
    broken: Vec<BrokenPulled>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PulledSkill {
    id: String,
    slug: String,
    name: String,
    description: String,
    provider: String,
    folder: String,
    state: PulledState,
    is_update: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum PulledState {
    Pending,
    Approved,
    Rejected,
}

/// Everything that a Bot can read of a skill, cut where agentd cuts it for a Bot.
#[derive(Debug, Deserialize, Serialize)]
pub struct SkillReview {
    source: String,
    files: Vec<HelperText>,
}

#[derive(Debug, Deserialize, Serialize)]
struct HelperText {
    name: String,
    text: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct BrokenPulled {
    folder: String,
    problem: String,
    provider: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SkillDecision {
    Approve,
    Reject,
}

/// The page can name a catalog entry. Only the daemon decides which GitHub files it may read.
#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum PackAction {
    List {},
    Refresh {},
    Preview { repository: String, pack_id: String, version: String, skill_id: String },
    Download { repository: String, pack_id: String, previous: Option<String>, version: String, skills: Vec<String>, bots: PackBots },
    Access { repository: String, pack_id: String, previous: String, skills: Vec<String>, bots: PackBots },
    Remove { repository: String, pack_id: String, previous: String },
}

impl Client {
    pub async fn act_on_skill_packs(&self, action: PackAction) -> Result<Value, ApiError> {
        match action {
            PackAction::List {} => self.call(Method::GET, "/v1/skill-packs", None).await,
            PackAction::Refresh {} => self.call_within(PULL_WITHIN, Method::POST, "/v1/skill-packs/refresh", Some(json!({}))).await,
            PackAction::Preview { repository, pack_id, version, skill_id } => {
                let body = json!({ "repository": repository, "packId": pack_id, "version": version, "skillId": skill_id });
                self.call_within(PULL_WITHIN, Method::POST, "/v1/skill-packs/preview", Some(body)).await
            }
            PackAction::Download { .. } | PackAction::Access { .. } | PackAction::Remove { .. } => {
                self.call_within(Duration::from_secs(120), Method::POST, "/v1/skill-packs/decision", Some(json!(action))).await
            }
        }
    }

    pub async fn skills(&self) -> Result<SkillList, ApiError> {
        understood(self.call(Method::GET, "/v1/skills?allBots=1", None).await?)
    }

    pub async fn skill(&self, slug: &str) -> Result<Skill, ApiError> {
        understood(self.call(Method::GET, &path_of(&["skills", slug]), None).await?)
    }

    /// agentd refuses a slug that a skill already has.
    pub async fn create_skill(&self, slug: &str, text: &SkillText) -> Result<Skill, ApiError> {
        let SkillText { name, description, instructions } = text;
        let draft = json!({ "slug": slug, "name": name, "description": description, "instructions": instructions });
        understood(self.call(Method::POST, "/v1/skills", Some(draft)).await?)
    }

    pub async fn save_skill(&self, slug: &str, text: &SkillText) -> Result<Skill, ApiError> {
        understood(self.call(Method::PUT, &path_of(&["skills", slug]), Some(json!(text))).await?)
    }

    pub async fn delete_skill(&self, slug: &str) -> Result<(), ApiError> {
        match self.call(Method::DELETE, &path_of(&["skills", slug]), None).await {
            Ok(_) | Err(ApiError::Missing(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub async fn pulled_skills(&self) -> Result<PulledSkills, ApiError> {
        understood(self.call_within(PULL_WITHIN, Method::GET, "/v1/pulled-skills", None).await?)
    }

    pub async fn refresh_pulled_skills(&self) -> Result<PulledSkills, ApiError> {
        understood(self.call_within(PULL_WITHIN, Method::POST, "/v1/pulled-skills/refresh", None).await?)
    }

    pub async fn pulled_skill(&self, id: &str) -> Result<SkillReview, ApiError> {
        understood(self.call(Method::GET, &path_of(&["pulled-skills", id]), None).await?)
    }

    pub async fn decide_pulled_skill(&self, id: &str, decision: SkillDecision) -> Result<PulledSkills, ApiError> {
        let body = json!({ "decision": decision });
        understood(self.call(Method::POST, &path_of(&["pulled-skills", id, "decision"]), Some(body)).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, to_value};

    #[test]
    fn pack_actions_keep_the_reviewed_selection_and_version() {
        let entry = json!({"repository":"team/catalog","packId":"editing"});
        for action in [
            json!({"kind":"list"}),
            json!({"kind":"refresh"}),
            json!({"kind":"preview","repository":"team/catalog","packId":"editing","version":"v","skillId":"quotes"}),
            json!({"kind":"download","repository":"team/catalog","packId":"editing","version":"v","previous":null,"skills":["quotes"],"bots":null}),
            json!({"kind":"access","repository":"team/catalog","packId":"editing","previous":"r","skills":["quotes"],"bots":["ada"]}),
            json!({"kind":"remove","repository":"team/catalog","packId":"editing","previous":"r"}),
        ] {
            let decoded = from_value::<PackAction>(action.clone()).unwrap();
            assert_eq!(to_value(decoded).unwrap(), action);
        }
        assert!(from_value::<PackAction>(entry).is_err());
    }

    #[test]
    fn a_missing_selection_cannot_turn_into_all_bots() {
        let mut change = json!({"kind":"access","repository":"team/catalog","packId":"editing","previous":"r","skills":["quotes"]});
        assert!(from_value::<PackAction>(change.clone()).is_err());
        change["bots"] = json!("all");
        assert!(from_value::<PackAction>(change.clone()).is_err());
        change["bots"] = json!(["ada"]);
        change["path"] = json!("other-file");
        assert!(from_value::<PackAction>(change).is_err());
    }

    #[test]
    fn the_picker_receives_bot_ids_without_changing_ordinary_skills() {
        let list = json!({"skills":[
            {"slug":"mine","name":"Mine","description":"Local"},
            {"slug":"editing-quotes","name":"Quotes","description":"Use for quotes","provider":"Editing",
             "pack":{"repository":"team/catalog","id":"editing","bots":["ada"]}},
            {"slug":"editing-dates","name":"Dates","description":"Use for dates","provider":"Editing",
             "pack":{"repository":"team/catalog","id":"editing","bots":null}}
        ], "broken":[]});
        assert_eq!(to_value(from_value::<SkillList>(list.clone()).unwrap()).unwrap(), list);
    }
}
