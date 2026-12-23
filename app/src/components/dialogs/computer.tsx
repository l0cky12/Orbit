import { useState } from "react";
import type { IconName } from "../../lib/icon-paths";
import { openDialog } from "../../ui/overlay-state";
import { core, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";

const LINES = [62, 88, 74, 40, 81, 55, 68];
const DOCK: readonly IconName[] = ["globe", "terminal", "page", "mail"];

function Computer({ botId }: { botId: string }) {
  const bot = useWorld((world) => world.bots.find(({ id }) => id === botId));
  const [control, setControl] = useState(false);
  if (!bot) return null;
  const { computer } = bot;
  const awake = computer.state === "awake";
  return (
    <>
      <div className="desk" data-awake={awake}>
        <div className="desk-window">
          <header>
            <i />
            <i />
            <i />
            <span>{computer.state === "awake" ? computer.label : "Terminal"}</span>
          </header>
          <div>
            {LINES.map((width) => (
              <i key={width} style={{ width: `${width}%` }} />
            ))}
          </div>
        </div>
        <p className="desk-label">Simulated screen. No computer is running.</p>
        <div className="desk-sleep">
          <Avatar bot={bot} size="72px" state="sleeping" />
          <b>Asleep</b>
          <button className="pill is-solid" data-wake="" onClick={() => core.wakeComputer(botId)}>
            Wake up
          </button>
        </div>
      </div>
      <footer className="desk-bar">
        <span className="desk-dock">
          {DOCK.map((name) => (
            <i key={name}>
              <Icon name={name} size={16} />
            </i>
          ))}
        </span>
        <span className="desk-state">{!awake ? "Asleep" : control ? "You have control (simulated)" : "Watching"}</span>
        <button className="pill is-solid" data-control="" disabled={!awake} onClick={() => setControl(!control)}>
          {control ? "Give back control" : "Take control"}
        </button>
      </footer>
    </>
  );
}

export function openComputer(botId: string) {
  const bot = core.snapshot().bots.find(({ id }) => id === botId);
  if (bot) openDialog({ className: "dialog-computer", label: `${bot.name}'s computer`, body: <Computer botId={botId} /> });
}
