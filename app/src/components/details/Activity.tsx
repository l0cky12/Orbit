import { activeRun } from "../../core/routines";
import type { Bot, Item, Routine, Suggestion, Task } from "../../core/types";
import { sendMessage } from "../../ui/actions";
import { useCapture } from "../../ui/capture";
import { core, useItems, useView, useWorld, view } from "../../ui/session";
import { cssVars } from "../Avatar";
import { askRoutine, openManage } from "../dialogs/bot-dialogs";
import { openComputer } from "../dialogs/computer";
import { Icon } from "../Icon";
import { outcomeLabels } from "../routines/outcome-labels";
import { openRoutines } from "../routines/Routines";
import { Switch } from "../Switch";
import { openLanguageMenu, openVoiceMenu } from "./menus";
import { ActivityLog } from "./ActivityLog";
import { Section } from "./Section";

function runningTask(items: readonly Item[]): Task | undefined {
  const tool = items.findLast((item) => item.kind === "tool" && item.state === "running");
  if (tool?.kind !== "tool") return undefined;
  return {
    title: tool.title,
    step: tool.steps.find((step) => step.active)?.label ?? "Finishing",
    progress: tool.steps.filter((step) => step.done).length / Math.max(1, tool.steps.length),
  };
}

function Tasks({ bot }: { bot: Bot }) {
  const running = runningTask(useItems(bot.id));
  const tasks = running ? [running, ...bot.tasks] : bot.tasks;
  if (!tasks.length) return null;
  return (
    <Section id="tasks" data-key="tasks" title="Working on">
      <div className="panel-card">
        {tasks.map(({ title, step, progress }) => (
          <div className="task" key={title}>
            <div>
              <b>{title}</b>
              <small>{`${Math.round(progress * 100)}%`}</small>
            </div>
            <small>{step}</small>
            <div className="meter">
              <i style={{ width: `${progress * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function RoutineRow({ bot, routine }: { bot: Bot; routine: Routine }) {
  const run = useWorld((world) => activeRun(world.runs, routine.id));
  return (
    <div className="routine" data-routine={routine.id}>
      <Icon name="clock" size={16} />
      <button
        className="routine-text"
        data-action={run ? "open-run" : "edit-routine"}
        data-routine={routine.id}
        onClick={() => (run ? openRoutines(bot.id, routine.id) : askRoutine(bot.id, routine))}
      >
        <b>{routine.title}</b>
        <small>{run ? outcomeLabels[run.outcome] : routine.when}</small>
      </button>
      <Switch
        on={routine.on}
        label={routine.title}
        onToggle={() => core.saveRoutine({ botId: bot.id, routine: { ...routine, on: !routine.on } })}
        data={{ "data-action": "toggle-routine", "data-routine": routine.id }}
      />
    </div>
  );
}

function Suggestions({ bot }: { bot: Bot }) {
  const hidden = useView((v) => v.hiddenSuggestions.includes(bot.id));
  if (hidden || !bot.suggestions.length) return null;
  const use = ({ label }: Suggestion) => (label === "Create a routine" ? askRoutine(bot.id) : sendMessage(label));
  const hide = () => view.set({ hiddenSuggestions: [...view.get().hiddenSuggestions, bot.id] });
  return (
    <Section
      id="suggested"
      data-key="suggested"
      title="Suggested"
      aside={
        <button data-action="hide-suggestions" onClick={hide}>
          Hide
        </button>
      }
    >
      {bot.suggestions.map((suggestion) => (
        <button key={suggestion.label} className="panel-card action" data-action="use-suggestion" onClick={() => use(suggestion)}>
          <Icon name={suggestion.icon} size={19} />
          <span>{suggestion.label}</span>
          {suggestion.icon === "clock" && <Icon name="chevronRight" size={14} />}
        </button>
      ))}
    </Section>
  );
}

const ComputerThumb = ({ bot }: { bot: Bot }) =>
  bot.computer.state === "awake" ? (
    <span className="computer-thumb is-awake" style={cssVars({ "--tone": `var(--bot-${bot.color})` })}>
      <i />
      <i />
    </span>
  ) : (
    <span className="computer-thumb">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="12" />
        <path d="M6.5 12h4M13.5 12h4" />
      </svg>
      <em>z</em>
    </span>
  );

function VoiceSettings({ bot }: { bot: Bot }) {
  const hideLanguage = useCapture((c) => c.hideLanguage);
  const { name, speed } = bot.voice;
  return (
    <Section id="voice" data-key="voice" title="Voice chat">
      <div className="panel-card settings">
        <div className="setting">
          <span>Voice</span>
          <button className="select" data-action="voice-menu" aria-haspopup="menu" onClick={(event) => openVoiceMenu(event.currentTarget, bot.id)}>
            {speed === 1 ? name : `${name} ${speed.toFixed(1)}x`}
            <Icon name="chevronDown" size={13} />
          </button>
        </div>
        {!hideLanguage && (
          <div className="setting">
            <span>Language</span>
            <button className="select" data-action="language-menu" aria-haspopup="menu" onClick={(event) => openLanguageMenu(event.currentTarget, bot)}>
              {bot.language}
              <Icon name="chevronDown" size={13} />
            </button>
          </div>
        )}
      </div>
    </Section>
  );
}

export function Activity({ bot }: { bot: Bot }) {
  const quiet = useCapture((c) => c.quiet);
  const manage = () => openManage(bot.id);
  return (
    <>
      {bot.about && (
        <Section
          id="about"
          data-key="about"
          title="About"
          aside={
            !quiet && (
              <button data-action="manage" onClick={manage}>
                Edit
              </button>
            )
          }
        >
          <p className="about" id="about" data-action="edit-about" onClick={manage}>
            {bot.about}
          </p>
        </Section>
      )}
      <Tasks bot={bot} />
      {(bot.routines.length > 0 || !quiet) && (
        <Section
          id="routines"
          data-key="routines"
          title="Routines"
          aside={
            !quiet && (
              <span>
                {bot.routines.length > 0 && (
                  <button data-action="open-routines" onClick={() => openRoutines(bot.id)}>
                    View all
                  </button>
                )}
                <button data-action="add-routine" onClick={() => askRoutine(bot.id)}>
                  Add
                </button>
              </span>
            )
          }
        >
          {bot.routines.length > 0 && (
            <div className="panel-card">
              {bot.routines.map((routine) => (
                <RoutineRow key={routine.id} bot={bot} routine={routine} />
              ))}
            </div>
          )}
        </Section>
      )}
      {!quiet && <ActivityLog key={bot.id} bot={bot} />}
      <Suggestions bot={bot} />
      <Section id="computer" data-key="computer" title="Computer">
        <button className="panel-card computer" data-action="open-computer" onClick={() => openComputer(bot.id)}>
          <span>
            <b>Bot's computer</b>
            <small>{bot.computer.state === "awake" ? `Simulated: ${bot.computer.label}` : "Asleep"}</small>
          </span>
          <ComputerThumb bot={bot} />
        </button>
      </Section>
      <VoiceSettings bot={bot} />
    </>
  );
}
