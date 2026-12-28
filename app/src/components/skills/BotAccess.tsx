import { useState, type KeyboardEvent } from "react";
import { pickBot, whoCan } from "../../core/skills/access";
import type { Access } from "../../core/skills/types";
import { openMenu } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { keepTabInside } from "../overlays/keep-tab-inside";
import { Switch } from "../Switch";
import "./access.css";

/** Undefined when the skills behind one button have different Bots. */
type Bots = Access["bots"] | undefined;

const STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (keepTabInside(event)) return event.preventDefault();
  const step = STEPS[event.key];
  if (!step) return;
  const rows = [...event.currentTarget.querySelectorAll("button")];
  rows.at((rows.findIndex((row) => row === document.activeElement) + step) % rows.length)?.focus();
  event.preventDefault();
}

/** Stays open, so that the user can pick several Bots. */
function BotList({ start, onPick }: { start: Bots; onPick: (bots: Access["bots"]) => void }) {
  const all = useWorld((state) => state.bots);
  const [bots, setBots] = useState(start);
  const pick = (next: Access["bots"]) => {
    setBots(next);
    onPick(next);
  };
  return (
    <div className="access-list scrolls" onKeyDown={moveFocus}>
      <button type="button" className="menu-item" aria-pressed={bots === null} onClick={() => pick(null)}>
        <span>All Bots</span>
        {bots === null && <Icon name="check" size={15} />}
      </button>
      {all.map((bot) => {
        const has = !!bots?.includes(bot.id);
        return (
          <button type="button" key={bot.id} className="menu-item" data-bot={bot.id} aria-pressed={has} onClick={() => pick(pickBot(bots, bot.id, all))}>
            <Avatar bot={bot} size="24px" />
            <span><bdi>{bot.name}</bdi></span>
            {has && <Icon name="check" size={15} />}
          </button>
        );
      })}
    </div>
  );
}

export function BotPicker({ title, bots, onPick, disabled }: { title: string; bots: Bots; onPick: (bots: Access["bots"]) => void; disabled?: boolean }) {
  const label = whoCan(bots, useWorld((state) => state.bots));
  return (
    <button type="button" className="access-pill" aria-haspopup="dialog" aria-label={`${title}: ${label}`} disabled={disabled}
      onClick={({ currentTarget }) => openMenu(currentTarget, [{ body: <BotList start={bots} onPick={onPick} /> }], { side: "end", width: 220, focus: "first", dialogLabel: title })}>
      <span><bdi>{label}</bdi></span>
      <Icon name="chevronDown" size={14} />
    </button>
  );
}

interface AccessBarProps {
  readonly name: string;
  readonly bots: Bots;
  readonly on: boolean;
  readonly onChange: (change: Partial<Access>) => void;
}

/** One switch and one Bot menu for a whole group of skills. */
export const AccessBar = ({ name, bots, on, onChange }: AccessBarProps) => (
  <div className="access-bar" data-on={on}>
    <b>Bot access</b>
    <BotPicker title={`Who can use ${name}`} bots={bots} onPick={(next) => onChange({ bots: next })} />
    <Switch large on={on} label={name} onToggle={() => onChange({ enabled: !on })} />
  </div>
);
