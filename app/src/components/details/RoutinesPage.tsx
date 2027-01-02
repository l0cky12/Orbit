import { useState } from "react";
import { activeRun } from "../../core/routines";
import type { Bot, Routine } from "../../core/types";
import { troubleOf } from "../../native/bridge";
import { toggleRoutine } from "../../ui/actions";
import { openMenu, toast, type Anchor } from "../../ui/overlay-state";
import { mode, useItems, useView, useWorld } from "../../ui/session";
import { askRoutine } from "../dialogs/bot-dialogs";
import { Icon } from "../Icon";
import { startChange } from "../routines/change-in-chat";
import { confirmDeleteRoutine, openRoutines } from "../routines/Routines";
import { runNow } from "../routines/run-now";
import { Switch } from "../Switch";
import { lastRun, lastText, nextText } from "./routine-words";

function RoutineCard({ bot, routine }: { bot: Bot; routine: Routine }) {
  const runs = useWorld((world) => world.runs);
  const [starting, setStarting] = useState(false);
  const active = activeRun(runs, routine.id);
  const last = lastRun(runs, routine.id);
  const lastItems = useItems(last?.id ?? "");
  const awaited = useView((v) => v.startedRuns?.some(({ runId }) => runId === active?.id) ?? false);
  const elsewhere = mode.kind === "home" && !!routine.event;
  const waits = active?.outcome === "waiting_approval";
  const busy = starting || active?.outcome === "running";
  const toggle = () => (routine.restrictedRead && !routine.on ? openRoutines(bot.id, routine.id) : void toggleRoutine(bot.id, routine));
  const history = () => openRoutines(bot.id, routine.id, active?.id);
  const change = () => startChange(bot, routine);
  const run = async () => {
    if (waits) return history();
    if (busy) return;
    setStarting(true);
    try {
      if (await runNow(runs, bot.id, routine.id) === "busy") toast("This routine is already running");
    } catch (error) {
      toast(troubleOf(error));
    } finally {
      setStarting(false);
    }
  };
  const menu = (anchor: Anchor) => openMenu(anchor, [
    ...(!elsewhere ? [{ label: routine.on ? "Pause" : "Resume", icon: routine.on ? "pause" : "playOutline", run: toggle } as const] : []),
    { label: "Change", icon: "chatOutline", run: change },
    { label: "Edit", icon: "edit", run: () => askRoutine(bot.id, routine) },
    { label: "Run history", icon: "clock", run: history },
    "-",
    { label: "Delete", icon: "trash", danger: true, run: () => confirmDeleteRoutine(bot.id, routine) },
  ], { width: 200, className: "routine-options" });
  return (
    <article className="panel-card routine" data-routine={routine.id} aria-label={routine.title} onContextMenu={(event) => {
      event.preventDefault();
      menu({ x: event.clientX, y: event.clientY });
    }}>
      <header>
        <button
          className="routine-text"
          data-action={active ? "open-run" : "edit-routine"}
          data-routine={routine.id}
          onClick={() => active ? history() : askRoutine(bot.id, routine)}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              menu(event.currentTarget);
            }
          }}
        >
          <b>{routine.title}</b>
          <small>{routine.when}</small>
        </button>
        {!elsewhere && <Switch
          on={routine.on}
          label={routine.title}
          onToggle={toggle}
          data={{ "data-action": "toggle-routine", "data-routine": routine.id }}
        />}
      </header>
      <dl>
        <dt>Next run</dt><dd>{nextText(routine, elsewhere)}</dd>
        <dt>Last run</dt><dd title={lastText(last, lastItems)}>{lastText(last, lastItems)}</dd>
      </dl>
      <footer>
        <button className="pill" data-action="run-now" aria-disabled={busy} onClick={() => void run()}>
          {waits ? "Needs your answer" : busy ? "Running…" : "Run now"}
        </button>
        <button className="pill" data-action="change-routine" onClick={change}>Change</button>
        <button className="round routine-menu" aria-label={`More for ${routine.title}`} title="More" aria-haspopup="menu" onClick={(event) => menu(event.currentTarget)}>
          <Icon name="more" size={17} />
        </button>
      </footer>
      <small className="routine-status" role="status">{busy && awaited && "The result will show up in the chat."}</small>
    </article>
  );
}

export function RoutinesPage({ bot }: { bot: Bot }) {
  return (
    <div className="routine-cards" data-section="routines">
      <p className="lead">{`Work ${bot.name} does by itself, at a time you choose.`}</p>
      {bot.routines.map((routine) => <RoutineCard key={routine.id} bot={bot} routine={routine} />)}
      <div className="page-actions">
        <button className="pill" data-action="add-routine" onClick={() => askRoutine(bot.id)}>
          <Icon name="plus" size={15} />New routine
        </button>
        {bot.routines.length > 0 && <button className="pill" data-action="open-routines" onClick={() => openRoutines(bot.id)}>Run history</button>}
      </div>
    </div>
  );
}
