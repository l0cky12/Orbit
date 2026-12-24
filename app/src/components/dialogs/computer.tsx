import { useEffect, useState } from "react";
import { isNative, shell } from "../../native/bridge";
import { useDesktopStatus } from "../../native/desktop";
import { copyDiagnostics } from "../../ui/actions";
import { openDialog } from "../../ui/overlay-state";
import { core } from "../../ui/session";
import { describeComputer, readDiagnostics, type Diagnostics } from "./computer-status";
import { Fact, Section } from "./setting-rows";

interface Check {
  readonly at: Date;
  readonly diagnostics: Diagnostics;
}

function LiveStatus() {
  const agentd = useDesktopStatus()?.agentd ?? null;
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const [copying, setCopying] = useState(false);

  const refresh = async () => {
    setChecking(true);
    const diagnostics = await readDiagnostics(shell.collectDiagnostics);
    setCheck({ at: new Date(), diagnostics });
    setChecking(false);
  };
  useEffect(() => {
    void refresh();
  }, []);

  const copy = () => {
    setCopying(true);
    void copyDiagnostics().finally(() => setCopying(false));
  };

  if (!check) return <p className="computer-note" role="status">Checking this computer</p>;
  const view = describeComputer(agentd, check.diagnostics, check.at);
  return (
    <>
      <div className="computer-health" data-health={view.health} role="status">
        <i />
        <span>
          <b>{view.headline}</b>
          {view.detail && <small>{view.detail}</small>}
        </span>
      </div>
      {view.problem && <p className="computer-trouble" role="alert">{view.problem}</p>}
      {view.groups.map(({ title, facts }) => (
        <Section key={title} title={title}>
          {facts.map((fact) => <Fact key={fact.label} {...fact} />)}
        </Section>
      ))}
      <footer className="computer-bar">
        <small>Checked at {check.at.toLocaleTimeString()}</small>
        <button className="pill is-quiet" data-action="copy-diagnostics" disabled={copying} onClick={copy}>Copy Redacted Diagnostics</button>
        <button className="pill is-solid" data-action="refresh-computer" disabled={checking} onClick={() => void refresh()}>Refresh</button>
      </footer>
    </>
  );
}

export function openComputer(botId: string) {
  const bot = core.snapshot().bots.find(({ id }) => id === botId);
  if (!bot) return;
  openDialog({
    className: "dialog-computer",
    title: `${bot.name}'s computer`,
    body: (
      <div className="computer-view">
        {isNative ? (
          <LiveStatus />
        ) : (
          <p className="computer-note" role="status">Live status needs the desktop app. This browser preview cannot see the computer or agentd.</p>
        )}
      </div>
    ),
  });
}
