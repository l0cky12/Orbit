import { obsidianSkills } from "../../core/skills/obsidian";
import obsidianLogo from "../../assets/obsidian.svg";
import { closeDialog } from "../../ui/overlay-state";
import { skills, useSkills } from "../../ui/skills";
import { Row, Section } from "../dialogs/setting-rows";
import { AppDetail, openAppDetail } from "./AppDetail";

function ObsidianDetail({ manage }: { manage: () => void }) {
  const { list, changingObsidian, trouble } = useSkills();
  return (
    <AppDetail label="Obsidian" note="Work with local vaults, notes, Bases and Canvas."
      lead={<img src={obsidianLogo} width="48" alt="" />}
      action={list?.obsidian ? (
        <button className="pill is-solid" onClick={() => { closeDialog(); manage(); }}>Manage</button>
      ) : (
        <button className="pill is-solid" disabled={!list || changingObsidian} onClick={() => void skills.setObsidian(true)}>
          {changingObsidian ? "Adding…" : "Add"}
        </button>
      )}>
      {trouble && <p role="alert">{trouble}</p>}
      <Section title={`Skills (${obsidianSkills.length})`}>
        {obsidianSkills.map(([name, note]) => <Row key={name} label={name} note={note}>{null}</Row>)}
      </Section>
    </AppDetail>
  );
}

export const openObsidian = (manage: () => void) => openAppDetail("Obsidian", <ObsidianDetail manage={manage} />);
