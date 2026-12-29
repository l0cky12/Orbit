import { useEffect } from "react";
import { activeRun } from "../../core/routines";
import type { Bot, Routine, Suggestion } from "../../core/types";
import { sourceNames, troubleWith } from "../../core/voice/voices";
import { sendMessage, toggleRoutine } from "../../ui/actions";
import { findVoices, useFound, useVoiceOf } from "../../ui/bot-voices";
import { useCapture } from "../../ui/capture";
import { isNative } from "../../native/bridge";
import { mode, useView, useWorld, view } from "../../ui/session";
import { cssVars } from "../Avatar";
import { askRoutine, openManage } from "../dialogs/bot-dialogs";
import { openComputer } from "../dialogs/computer";
import { Icon } from "../Icon";
import { useOpenMeetings } from "../meetings/Meetings";
import { outcomeLabels } from "../routines/outcome-labels";
import { openRoutines } from "../routines/Routines";
import { Switch } from "../Switch";
import { ActivityLog } from "./ActivityLog";
import { Section } from "./Section";
import { openVoiceMenu, pickerLook, VoicePicker } from "./VoicePicker";

function Tasks({ bot }: { bot: Bot }) {
  const { tasks } = bot;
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
  const localTrigger = mode.kind === "home" && !!routine.event;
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
        <small>{run ? outcomeLabels[run.outcome] : localTrigger ? "Paused · Event trigger" : routine.when}</small>
      </button>
      {!localTrigger && <Switch
        on={routine.on}
        label={routine.title}
        onToggle={() => void toggleRoutine(bot.id, routine)}
        data={{ "data-action": "toggle-routine", "data-routine": routine.id }}
      />}
    </div>
  );
}

function Suggestions({ bot }: { bot: Bot }) {
  const hidden = useView((v) => v.hiddenSuggestions.includes(bot.id));
  const openMeetings = useOpenMeetings(bot);
  if (hidden || !bot.suggestions.length) return null;
  const use = ({ label }: Suggestion) => {
    if (label === "Create a routine") return askRoutine(bot.id);
    if (label === "Add to meeting") return openMeetings();
    return sendMessage(label);
  };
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
  const voice = useVoiceOf(bot);
  const found = useFound();
  // The browser preview says so when Play is pressed.
  const trouble = voice.source === "system" && !isNative ? null : troubleWith(voice, found);
  const choosing = useView((v) => v.choosingVoice);
  useEffect(() => {
    findVoices();
        window.addEventListener("focus", findVoices);
    return () => window.removeEventListener("focus", findVoices);
  }, []);
  const open = (anchor: HTMLElement) => (pickerLook === "panel" ? view.set({ choosingVoice: true }) : openVoiceMenu(anchor, bot));
  return (
    <Section id="voice" data-key="voice" title="Voice chat">
      <div className="panel-card settings">
        <div className="setting">
          <span>Voice</span>
          <button
            className="select voice-select" data-action="voice-menu" aria-haspopup="dialog" aria-expanded={choosing} aria-describedby={trouble ? "voice-trouble" : undefined}
            aria-label={`Voice: ${voice.name}, ${sourceNames[voice.source]}, speed ${voice.speed.toFixed(1)}`} onClick={(event) => open(event.currentTarget)}
          >
            <span>{voice.speed === 1 ? voice.name : `${voice.name} ${voice.speed.toFixed(1)}x`}</span>
            <Icon name="chevronDown" size={13} />
          </button>
        </div>
        {trouble && <p className="voice-lost" id="voice-trouble">{trouble} Choose another voice.</p>}
      </div>
    </Section>
  );
}

function VoicePage({ bot }: { bot: Bot }) {
  const back = () => view.set({ choosingVoice: false });
  useEffect(() => back, []);
  return (
    <section className="voice-page" aria-label={`Voice of ${bot.name}`} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); back(); } }}>
      <header>
        <button className="round" data-action="voice-back" aria-label="Back to Activity" autoFocus onClick={back}><Icon name="chevronDown" size={16} /></button>
        <h3>Voice</h3>
      </header>
      <VoicePicker botId={bot.id} look="panel" />
    </section>
  );
}

export function Activity({ bot }: { bot: Bot }) {
  const quiet = useCapture((c) => c.quiet);
  const manage = () => openManage(bot.id);
  const choosing = useView((v) => v.choosingVoice);
  if (choosing) return <VoicePage key={bot.id} bot={bot} />;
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
