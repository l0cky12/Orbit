use std::{collections::BTreeMap, time::Duration};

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
    #[serde(skip_serializing_if = "Option::is_none")]
    obsidian: Option<bool>,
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
    /// The only Bots that may use a provider or Obsidian skill.
    #[serde(skip_serializing_if = "Option::is_none")]
    bots: Option<Vec<String>>,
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

/// An agentd from before the switches sends only the first two fields.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PulledSkills {
    skills: Vec<PulledSkill>,
    broken: Vec<BrokenPulled>,
    #[serde(skip_serializing_if = "Option::is_none")]
    groups: Option<BTreeMap<String, Access>>,
    #[serde(default)]
    obsidian: Vec<ObsidianSkill>,
    #[serde(default)]
    is_sorting: bool,
}

#[derive(Debug, Deserialize, Serialize)]
struct Access {
    enabled: bool,
    bots: PackBots,
}

#[derive(Debug, Deserialize, Serialize)]
struct ObsidianSkill {
    slug: String,
    #[serde(flatten)]
    access: Access,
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
    #[serde(flatten)]
    sorted: Option<Sorted>,
}

#[derive(Debug, Deserialize, Serialize)]
struct Sorted {
    summary: String,
    category: String,
    others: Vec<String>,
    #[serde(flatten)]
    access: Access,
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

    pub async fn set_obsidian_skills(&self, installed: bool) -> Result<(), ApiError> {
        self.call(Method::PUT, "/v1/skill-bundles/obsidian", Some(json!({ "installed": installed }))).await?;
        Ok(())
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

    /// agentd checks what the change names.
    pub async fn change_skill_access(&self, change: Value) -> Result<PulledSkills, ApiError> {
        understood(self.call(Method::POST, "/v1/pulled-skills/access", Some(change)).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, to_value};

    #[test]
    fn a_missing_selection_cannot_turn_into_all_bots() {
        assert!(from_value::<PackAction>(json!({"repository":"team/catalog","packId":"editing"})).is_err());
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
             "pack":{"repository":"team/catalog","id":"editing","bots":null}},
            {"slug":"review","name":"Review","description":"Use for changes","provider":"Claude Code","bots":["ada"]}
        ], "broken":[]});
        assert_eq!(to_value(from_value::<SkillList>(list.clone()).unwrap()).unwrap(), list);
    }

    #[test]
    fn an_older_agentd_lists_its_skills_without_switches() {
        let old = json!({"skills":[{"id":"1","slug":"review","name":"Review","description":"Use for changes","provider":"Claude Code",
            "folder":"/skills/review","state":"pending","isUpdate":false}],"broken":[]});
        let list = to_value(from_value::<PulledSkills>(old).unwrap()).unwrap();
        assert_eq!(list["skills"][0]["slug"], "review");
        assert!(list.get("groups").is_none() && list["skills"][0].get("enabled").is_none());
    }
}
