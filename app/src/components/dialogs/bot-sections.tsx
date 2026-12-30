import { useEffect } from "react";
import type { Bot } from "../../core/types";
import { useStore } from "../../lib/store";
import { isNative } from "../../native/bridge";
import { useVoiceOf } from "../../ui/bot-voices";
import { library } from "../../ui/library";
import { openDialog } from "../../ui/overlay-state";
import { botComputers, useWorld } from "../../ui/session";
import { skills, useBotSkills } from "../../ui/skills";
import { Icon } from "../Icon";
import { LibraryNotice } from "../details/LibraryNotice";
import { VoicePicker } from "../details/VoicePicker";
import { openSkills } from "./apps";
import { openComputer } from "./computer";
import { openFile } from "./file";
import { openSettings } from "./settings";
import { openWorkspaceFile } from "./workspace-file";

export function Devices({ bot, meetings }: { bot: Bot; meetings: () => void }) {
  const place = useStore(botComputers, ({ places }) => places[bot.id]);
  const current = useWorld(world => world.bots.find(each => each.id === bot.id));
  const voice = useVoiceOf(current ?? bot);
  return <>
    <div className="bot-heading">Devices<button type="button" onClick={() => openSettings("boxes")}>Add</button></div>
    <button type="button" className="bot-card" onClick={() => openComputer(bot.id)}>
      <span>Bot’s computer<small>{place ? place.box : bot.computer.state === "awake" ? `Simulated: ${bot.computer.label}` : "Asleep"}</small></span>
      <Icon name="window" size={24} />
    </button>
    <div className="bot-heading">Meetings</div>
    <button type="button" className="bot-card" onClick={meetings}>Google Meet<Icon name="calendar" size={18} /></button>
    <div className="bot-heading">Voice chat</div>
    <div className="bot-card">Voice
      <button type="button" className="pill is-quiet" aria-haspopup="dialog" onClick={() => openDialog({
        className: "dialog-voices", title: `Voice of ${bot.name}`, body: <div className="voices-asked"><VoicePicker botId={bot.id} /></div>,
      })}>{voice.name} ▾</button>
    </div>
  </>;
}

function References({ bot }: { bot: Bot }) {
  const files = useWorld(world => world.library[bot.id]);
  const state = useStore(library, value => value);
  useEffect(() => {
    if (isNative) library.requestRefresh();
  }, []);
  return <div className="bot-list">
    {isNative ? <LibraryNotice {...state} onRetry={() => void library.refresh()}>
      {items => items.slice(0, 5).map(item =>
        <button type="button" key={item.path} onClick={() => openWorkspaceFile(item)}>{item.path}</button>)}
    </LibraryNotice> : files?.length ? files.slice(0, 5).map((item, index) =>
      <button type="button" key={index} onClick={() => openFile(item)}>{item.name}</button>) : <p>No references yet</p>}
  </div>;
}

export function Knowledge({ bot }: { bot: Bot }) {
  const { list, trouble } = useBotSkills(bot.id);
  useEffect(() => { void skills.load(); }, []);
  const available = list?.skills ?? [];
  return <>
    <div className="bot-heading">Skills<button type="button" onClick={() => openSkills()}>Manage skills</button></div>
    <div className="bot-list">
      {available.slice(0, 5).map(skill =>
        <button type="button" key={skill.slug} onClick={() => openSkills(skill)}>
          <Icon name="page" size={18} />
          <span>{skill.name}<small>{skill.description}</small></span>
        </button>)}
      {!available.length && <p>{trouble || (list ? "No skills yet" : "Loading skills…")}</p>}
    </div>
    {available.length > 5 && <button type="button" className="bot-more" onClick={() => openSkills()}>View all {available.length} skills</button>}
    <div className="bot-heading">References · {isNative ? "Shared workspace" : "Library"} (up to 5)</div>
    <References bot={bot} />
  </>;
}
