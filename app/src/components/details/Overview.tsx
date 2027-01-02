import { useEffect } from "react";
import type { Bot, LibraryItem, Routine, Suggestion } from "../../core/types";
import { sourceNames, troubleWith } from "../../core/voice/voices";
import type { IconName } from "../../lib/icon-paths";
import { useStore } from "../../lib/store";
import { isNative } from "../../native/bridge";
import { sendMessage } from "../../ui/actions";
import { findVoices, useFound, useVoiceOf } from "../../ui/bot-voices";
import { useCapture } from "../../ui/capture";
import { botComputers, useView, useWorld, view } from "../../ui/session";
import type { Tab } from "../../ui/state";
import { cssVars } from "../Avatar";
import { askRoutine } from "../dialogs/bot-dialogs";
import { openComputer } from "../dialogs/computer";
import { openFile } from "../dialogs/file";
import { openWorkspaceFile } from "../dialogs/workspace-file";
import { Icon } from "../Icon";
import { useOpenMeetings } from "../meetings/Meetings";
import { startRoutine } from "../routines/RoutineSetup";
import { ActivityLog, Pending } from "./ActivityLog";
import { hasThumbnail } from "./document-preview";
import type { Row } from "./groups";
import { Hero } from "./Hero";
import { useWorkspaceFiles } from "./Library";
import { LibraryThumb, useThumbnail } from "./LibraryThumb";
import { openPage } from "./navigate";
import { dayAndTime, nextRun } from "./routine-words";
import { Section } from "./Section";
import { useSkillRows } from "./skill-rows";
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

function ComputerCard({ bot }: { bot: Bot }) {
  const place = useStore(botComputers, ({ places }) => places[bot.id]);
  const awake = !!place || bot.computer.state === "awake";
  const note = place ? `On ${place.box}` : bot.computer.state === "awake" ? `Simulated: ${bot.computer.label}` : "Asleep";
  return (
    <button className="panel-card computer" data-section="computer" data-action="open-computer" onClick={() => openComputer(bot.id)}>
      <span className="nav-row">
        <Icon name="window" size={18} />
        <span>
          <b>{place || !isNative ? "Cloud computer" : "Computer"}</b>
          <small>{note}</small>
        </span>
        <em>Open</em>
      </span>
      <span className={awake ? "computer-thumb is-awake" : "computer-thumb"} style={cssVars({ "--tone": `var(--bot-${bot.color})` })} aria-hidden="true">
        {awake ? <><i /><i /></> : <Icon name="moon" size={24} />}
      </span>
    </button>
  );
}

function FileTile({ item, open }: { item: Row; open: () => void }) {
  const { ref, preview } = useThumbnail(item);
  return (
    <button ref={ref} className="file-tile" data-action="open-recent-file" title={item.name} aria-label={`Open ${item.name}`} onClick={open}>
      <LibraryThumb item={item} src={preview?.src} />
    </button>
  );
}

const NO_FILES: readonly LibraryItem[] = [];
const TILES = 4;
const tilesOf = <T extends Row>(items: readonly T[]) => items.filter(({ type, scene }) => scene || (isNative && hasThumbnail(type))).slice(0, TILES);

function LibraryCard({ bot }: { bot: Bot }) {
  const samples = useWorld((world) => world.library[bot.id] ?? NO_FILES);
  const { items } = useWorkspaceFiles();
  const count = isNative ? items?.length : samples.length;
  return (
    <div className="panel-card" data-section="library">
      <NavRow
        page="library" icon="page" title="Library" note={count === 0 ? "Files show up here" : "Pictures, pages and files"}
        aside={count ? `${count.toLocaleString()} ${count === 1 ? "file" : "files"}` : ""}
      />
      {!!count && (
        <div className="file-tiles">
          {isNative
            ? tilesOf(items ?? []).map((item) => <FileTile key={item.path} item={item} open={() => openWorkspaceFile(item)} />)
            : tilesOf(samples).map((item) => <FileTile key={item.name} item={item} open={() => openFile(item)} />)}
        </div>
      )}
    </div>
  );
}

interface NavRowProps {
  page: Tab;
  icon: IconName;
  title: string;
  note: string;
  aside?: string;
}

const NavRow = ({ page, icon, title, note, aside }: NavRowProps) => (
  <button className="nav-row nav-open" data-action="set-tab" data-tab={page} onClick={() => openPage(page)}>
    <Icon name={icon} size={18} />
    <span>
      <b>{title}</b>
      <small>{note}</small>
    </span>
    {aside && <em>{aside}</em>}
    <Icon name="chevronRight" size={14} />
  </button>
);

function nextNote(routines: readonly Routine[]) {
  if (!routines.length) return "Work it does on a schedule";
  const [next] = routines.flatMap((routine) => nextRun(routine) ?? []).sort((a, b) => a.getTime() - b.getTime());
  return next ? `Next: ${dayAndTime(next)}` : routines.some(({ on }) => on) ? "Starts on events" : "All paused";
}

function Abilities({ bot }: { bot: Bot }) {
  const { rows } = useSkillRows(bot.id);
  const on = bot.routines.filter((routine) => routine.on).length;
  const known = (rows ?? []).filter((row) => row.on);
  return (
    <div className="panel-card">
      <NavRow page="routines" icon="again" title="Routines" note={nextNote(bot.routines)} aside={bot.routines.length ? `${on} on` : ""} />
      <NavRow page="skills" icon="star" title="Skills" note={known.slice(0, 2).map(({ skill }) => skill.name).join(", ") || "Things it knows how to do"} aside={known.length ? `${known.length} on` : ""} />
      <NavRow page="browser" icon="globe" title="Browser" note="Watch the page it has open" />
    </div>
  );
}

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

export function Overview({ bot }: { bot: Bot }) {
  const hidden = useView((v) => v.hiddenSuggestions.includes(bot.id));
  const quiet = useCapture((c) => c.quiet);
  return (
    <div className="overview">
      <Hero key={bot.id} bot={bot} />
      <Tasks bot={bot} />
      {!quiet && <Pending bot={bot} />}
      <ComputerCard bot={bot} />
      <LibraryCard bot={bot} />
      <Abilities bot={bot} />
      <details className="disclose">
        <summary><Icon name="chevronRight" size={15} />More details</summary>
        {!quiet && <ActivityLog key={bot.id} bot={bot} />}
        <Suggestions bot={bot} hidden={hidden} />
        <VoiceSettings bot={bot} />
      </details>
    </div>
  );
}
