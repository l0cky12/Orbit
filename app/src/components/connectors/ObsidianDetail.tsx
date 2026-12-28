import { obsidianSkills } from "../../core/skills/obsidian";
import obsidianLogo from "../../assets/obsidian.svg";
import { openDialog } from "../../ui/overlay-state";
import { skills, useSkills } from "../../ui/skills";
import { Row, Section } from "../dialogs/setting-rows";

function ObsidianDetail() {
  const { list, changingObsidian, trouble } = useSkills();
  return (
    <div className="obsidian-detail scrolls">
      <Row label="Obsidian" note="Work with local vaults, notes, Bases and Canvas."
        lead={<img src={obsidianLogo} width="48" alt="" />}>
        <button className="pill is-solid" disabled={!list || changingObsidian || list.obsidian}
          onClick={() => void skills.setObsidian(true)}>
          {changingObsidian ? "Adding…" : list?.obsidian ? "Added" : "Add"}
        </button>
      </Row>
      {trouble && <p role="alert">{trouble}</p>}
      <Section title={`Skills (${obsidianSkills.length})`}>
        {obsidianSkills.map(([name, note]) => <Row key={name} label={name} note={note}>{null}</Row>)}
      </Section>
    </div>
  );
}

export const openObsidian = () => openDialog({ label: "Obsidian", className: "dialog-wide", body: <ObsidianDetail /> });
