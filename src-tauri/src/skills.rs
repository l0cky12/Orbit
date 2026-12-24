use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::agentd::{ApiError, Client, path_of, understood};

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
}

impl Client {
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
}
