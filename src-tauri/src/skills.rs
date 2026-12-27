use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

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

impl Client {
    pub async fn set_obsidian_skills(&self, installed: bool) -> Result<(), ApiError> {
        self.call(Method::PUT, "/v1/skill-bundles/obsidian", Some(json!({ "installed": installed }))).await?;
        Ok(())
    }

    pub async fn skills(&self) -> Result<SkillList, ApiError> {
        understood(self.call(Method::GET, "/v1/skills", None).await?)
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
