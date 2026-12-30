import { useStore } from "../../lib/store";
import { useEffect } from "react";
import { activeRun } from "../../core/routines";
import type { Bot, Routine, Suggestion } from "../../core/types";
import { sourceNames, troubleWith } from "../../core/voice/voices";
import { sendMessage, toggleRoutine } from "../../ui/actions";
import { findVoices, useFound, useVoiceOf } from "../../ui/bot-voices";
import { useCapture } from "../../ui/capture";
import { isNative } from "../../native/bridge";
import { botComputers, mode, useView, useWorld, view } from "../../ui/session";
import { cssVars } from "../Avatar";
import { openBotSettings } from "../bot-settings/BotSettings";
import { askRoutine } from "../dialogs/bot-dialogs";
import { openComputer } from "../dialogs/computer";
import { Icon } from "../Icon";
import { useOpenMeetings } from "../meetings/Meetings";
import { outcomeLabels } from "../routines/outcome-labels";
import { openMenu, type Anchor } from "../../ui/overlay-state";
import { startRoutine } from "../routines/RoutineSetup";
import { confirmDeleteRoutine, openRoutines } from "../routines/Routines";
import { Switch } from "../Switch";
import { ActivityLog, Pending } from "./ActivityLog";
import { Section } from "./Section";
import { openVoiceMenu } from "./VoicePicker";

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
  const toggle = () => routine.restrictedRead && !routine.on ? openRoutines(bot.id, routine.id) : void toggleRoutine(bot.id, routine);
  const schedule = routine.when.replace(/^Every day at /, "Every day around ");
  const state = localTrigger ? "Paused · Event trigger" : routine.on ? schedule : "Paused";
  const menu = (anchor: Anchor) => openMenu(anchor, [
    ...(!localTrigger ? [{ label: routine.on ? "Pause" : "Resume", icon: routine.on ? "pause" : "playOutline", run: toggle } as const] : []),
    { label: "Edit", icon: "chatOutline", run: () => startRoutine(bot.id, routine) },
    "-",
    { label: "Delete", icon: "trash", danger: true, run: () => confirmDeleteRoutine(bot.id, routine) },
  ], { width: 200, className: "routine-options" });
  return (
    <div className="routine" data-routine={routine.id} onContextMenu={(event) => {
      event.preventDefault();
      menu({ x: event.clientX, y: event.clientY });
    }}>
      <button className="routine-menu" aria-label="Routine options" title={routine.title} aria-haspopup="menu" onClick={event => menu(event.currentTarget)}>
        <Icon name="clock" size={18} />
      </button>
      <button
        className="routine-text"
        data-action={run ? "open-run" : "edit-routine"}
        data-routine={routine.id}
        onClick={() => run ? openRoutines(bot.id, routine.id) : askRoutine(bot.id, routine)}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            menu(event.currentTarget);
          }
        }}
      >
        <b>{routine.title}</b>
        <small>{run ? outcomeLabels[run.outcome] : state}</small>
      </button>
      {!localTrigger && <Switch
        on={routine.on}
        label={routine.title}
        onToggle={toggle}
        data={{ "data-action": "toggle-routine", "data-routine": routine.id }}
      />}
    </div>
  );
}

function Suggestions({ bot, hidden }: { bot: Bot; hidden: boolean }) {
  const openMeetings = useOpenMeetings(bot);
  const suggestions = bot.suggestions.filter(({ label }) => !bot.routines.length || label !== "Create a routine");
  if (hidden || !suggestions.length) return null;
  const use = ({ label }: Suggestion) => {
    if (label === "Create a routine") return startRoutine(bot.id);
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
        <span>
          {suggestions.some(({ label }) => label === "Create a routine") && (
            <button data-action="add-routine" onClick={() => askRoutine(bot.id)}>Add</button>
          )}
          <button data-action="hide-suggestions" onClick={hide}>Hide</button>
        </span>
      }
    >
      {suggestions.map((suggestion) => (
        <button key={suggestion.label} className="panel-card action" data-action="use-suggestion" onClick={() => use(suggestion)}>
          <Icon name={suggestion.icon} size={19} />
          <span>{suggestion.label}</span>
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
  useEffect(() => {
    findVoices();
        window.addEventListener("focus", findVoices);
    return () => window.removeEventListener("focus", findVoices);
  }, []);
  return (
    <Section id="voice" data-key="voice" title="Voice chat">
      <div className="panel-card settings">
        <div className="setting">
          <span>Voice</span>
          <button
            className="select voice-select" data-action="voice-menu" aria-haspopup="dialog" aria-describedby={trouble ? "voice-trouble" : undefined}
            aria-label={`Voice: ${voice.name}, ${sourceNames[voice.source]}, speed ${voice.speed.toFixed(1)}`} onClick={(event) => openVoiceMenu(event.currentTarget, bot)}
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

export function Activity({ bot }: { bot: Bot }) {
  const hidden = useView((v) => v.hiddenSuggestions.includes(bot.id));
  const quiet = useCapture((c) => c.quiet);
  const place = useStore(botComputers, ({ places }) => places[bot.id]);
  const editAbout = () => openBotSettings(bot, "profile");
  const suggested = !hidden && bot.suggestions.some(({ label }) => label === "Create a routine");
  return (
    <>
      <Tasks bot={bot} />
      {!quiet && <Pending bot={bot} />}
      <div className="extras">
        {(bot.routines.length > 0 || (!quiet && !suggested)) && (
          <details className="disclose">
            <summary><Icon name="chevronRight" size={15} />Routines</summary>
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
          </details>
        )}
        <details className="disclose">
          <summary><Icon name="chevronRight" size={15} />More details</summary>
          {!quiet && <ActivityLog key={bot.id} bot={bot} />}
          {bot.about && (
            <Section
              id="about"
              data-key="about"
              title="About"
              aside={
                !quiet && (
                  <button data-action="manage" onClick={editAbout}>
                    Edit
                  </button>
                )
              }
            >
              <p className="about" id="about" data-action="edit-about" onClick={editAbout}>
                {bot.about}
              </p>
            </Section>
          )}
          <Suggestions bot={bot} hidden={hidden} />
          <Section id="computer" data-key="computer" title="Computer">
            <button className="panel-card computer" data-action="open-computer" onClick={() => openComputer(bot.id)}>
              <span>
                <b>Bot's computer</b>
                <small>{place ? `On ${place.box}, in the cloud` : bot.computer.state === "awake" ? `Simulated: ${bot.computer.label}` : "Asleep"}</small>
              </span>
              <ComputerThumb bot={bot} />
            </button>
          </Section>
          <VoiceSettings bot={bot} />
        </details>
      </div>
    </>
  );
}
