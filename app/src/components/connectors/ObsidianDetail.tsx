import { useEffect } from "react";
import { obsidianSkills } from "../../core/skills/obsidian";
import type { AccessChange } from "../../core/skills/types";
import obsidianLogo from "../../assets/obsidian.svg";
import { pulledSkills, skills, usePulledSkills, useSkills } from "../../ui/skills";
import { Row, Section } from "../dialogs/setting-rows";
import { AccessBar } from "../skills/BotAccess";
import { Switch } from "../Switch";
import { AppDetail, openAppDetail, type OpenAppDetail } from "./AppDetail";
import { UninstallApp } from "./UninstallApp";

const change = (request: AccessChange) => void pulledSkills.change(request);

async function setConnected(connected: boolean) {
  await skills.setObsidian(connected);
  await pulledSkills.load();
}

function ConnectButton() {
  const { list, changingObsidian } = useSkills();
  if (list?.obsidian) return (
    <UninstallApp label="Obsidian" disabled={!!changingObsidian} submit={async () => {
      await setConnected(false);
      const { list, trouble } = skills.get();
      if (list?.obsidian) throw new Error(trouble ?? "Obsidian is still connected.");
    }}>
      Skydocked removes the bundled Obsidian skills from Bots on this computer. Your Obsidian vaults and files stay in place.
    </UninstallApp>
  );
  return (
    <button className="pill is-solid" aria-label="Connect Obsidian"
      disabled={!list || changingObsidian} onClick={() => void setConnected(true)}>
      Connect
    </button>
  );
}

/** Connect turns all the skills on, so the page opens too, where the user can turn them off again. */
export function ObsidianButton({ openDetail = openAppDetail }: { openDetail?: OpenAppDetail }) {
  const { list, changingObsidian } = useSkills();
  const onClick = () => {
    openObsidian(openDetail);
    if (!list?.obsidian) void setConnected(true);
  };
  return (
    <button className="pill is-quiet" aria-label={list?.obsidian ? "Manage Obsidian" : "Connect Obsidian"} disabled={!list || changingObsidian} onClick={onClick}>
      {list?.obsidian ? "Manage" : "Connect"}
    </button>
  );
}

function ObsidianDetail() {
  const own = useSkills();
  const pulled = usePulledSkills();
  const trouble = own.trouble ?? pulled.trouble;
  useEffect(() => void pulledSkills.load(), []);
  const access = own.list?.obsidian ? pulled.list?.groups?.obsidian : undefined;
  return (
    <AppDetail appId="obsidian" label="Obsidian" note="Skills for notes, Bases and Canvas." lead={<img src={obsidianLogo} width="48" alt="" />} action={<ConnectButton />}>
      <p className="obsidian-about">
        Connecting turns on seven skills. It does not link a vault or give your Bots new files to read. Four of the skills also need a separate program.
      </p>
      {trouble && <p role="alert">{trouble}</p>}
      {access && (
        <AccessBar name="Obsidian skills" bots={access.bots} on={access.enabled} onChange={(next) => change({ kind: "group", group: "obsidian", ...next })} />
      )}
      <Section title="Permissions">
        <Row label="No separate app actions" note="Each skill uses the permissions of the tools it calls.">{null}</Row>
      </Section>
      <Section title="Skills">
        {obsidianSkills.map(([slug, note, program]) => {
          const enabled = pulled.list?.obsidian.find((skill) => skill.slug === slug)?.enabled !== false;
          return (
            <Row key={slug} label={slug} note={<>{note}{program && <><br />Needs {program}.</>}</>}>
              {access && <Switch large on={access.enabled && enabled} disabled={!access.enabled} label={slug} onToggle={() => change({ kind: "obsidian", slug, enabled: !enabled })} />}
            </Row>
          );
        })}
      </Section>
    </AppDetail>
  );
}

export const openObsidian = (open: OpenAppDetail = openAppDetail) => open("Obsidian", <ObsidianDetail />);
