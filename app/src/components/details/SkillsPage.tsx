import { pickBot } from "../../core/skills/access";
import type { PulledSkill } from "../../core/skills/types";
import type { Bot } from "../../core/types";
import { toast } from "../../ui/overlay-state";
import { core, useWorld } from "../../ui/session";
import { pulledSkills } from "../../ui/skills";
import { openSkills } from "../dialogs/apps";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { useSkillRows } from "./skill-rows";

async function setSkill({ slug, bots }: PulledSkill, botId: string, on: boolean) {
  const all = core.snapshot().bots;
  const next = on ? pickBot(bots, botId, all) : (bots ?? all.map(({ id }) => id)).filter((id) => id !== botId);
  await pulledSkills.change({ kind: "skill", slug, bots: next });
  const { trouble } = pulledSkills.get();
  if (trouble) toast(trouble);
}

export function SkillsPage({ bot }: { bot: Bot }) {
  const { rows, trouble, changing } = useSkillRows(bot.id);
  const several = useWorld(({ bots }) => bots.length > 1);
  return (
    <div className="skill-list" data-section="skills">
      <p className="lead">{`Things ${bot.name} knows how to do. It picks the right one by itself.`}</p>
      {!rows && !trouble && <p className="lead" role="status">Loading skills</p>}
      {trouble && <p className="lead" role="alert">{trouble}</p>}
      {rows?.length === 0 && <p className="lead">{`${bot.name} has no skills yet.`}</p>}
      {!!rows?.length && (
        <div className="panel-card">
          {rows.map(({ skill, choice, on }) => (
            <div className="nav-row" key={`${choice ? "pulled" : "own"}-${skill.slug}`} data-skill={skill.slug}>
              <button className="nav-open" data-action="open-skill" onClick={() => openSkills(skill)}>
                <span>
                  <b>{skill.name}</b>
                  <small>{choice?.summary || skill.description}</small>
                </span>
              </button>
              {choice && several && (
                <Switch
                  on={on} label={skill.name} disabled={changing}
                  onToggle={() => void setSkill(choice, bot.id, !on)}
                  data={{ "data-action": "toggle-skill" }}
                />
              )}
            </div>
          ))}
        </div>
      )}
      <div className="page-actions">
        <button className="pill" data-action="manage-skills" onClick={() => openSkills()}>
          <Icon name="star" size={15} />Manage skills
        </button>
      </div>
    </div>
  );
}
